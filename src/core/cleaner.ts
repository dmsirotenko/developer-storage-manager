import type { HistoryRecord } from "../config/store.js";
import type { Context, Selection, Volume } from "../types/index.js";
import { measure } from "./filesystem.js";

import { preconditions, removeTree, sameVolume, unexpected } from "./safety.js";
import { fingerprint, scan } from "./scanner.js";

async function revalidate(ctx: Context, original: Selection) {
  const { host } = ctx;
  const current = { ...ctx, disks: await host.disks() };
  const found = await scan(current, [original.provider]);
  const item = found.selections.get(original.candidate.id);
  if (
    !item ||
    !sameVolume(original.volume, item.volume) ||
    item.candidate.fingerprint !== original.candidate.fingerprint ||
    item.rule.kind !== original.rule.kind
  )
    return;
  const { candidate: c, rule, volume } = item;
  const entry = await host.fs.stat(c.path);
  const m = await measure(current, c.path, entry, { capture: rule.kind === "remove" });
  if (m.partial || fingerprint(volume, entry, m.digest, rule) !== c.fingerprint) return;
  if (rule.kind === "remove") {
    if (
      m.unsafe ||
      [...m.manifest.keys()].some((p) => unexpected(p, c.providerId, rule.risk === "review"))
    )
      return;
    // Finder aliases carry FinderInfo. Reject the entire tree if metadata is ambiguous.
    const attrs = await host.run("/usr/bin/xattr", ["-rs", c.path]);
    if (attrs.code || attrs.warning || /com\.apple\.(FinderInfo|ResourceFork)/.test(attrs.out))
      return;
  }
  if (await preconditions(current, c.providerId, c.path, rule, volume, entry)) return;
  const fresh = await host.disks();
  if (!fresh.volumes.some((v) => sameVolume(volume, v))) return;
  const last = await host.fs.stat(c.path);
  if (
    last.stamp !== entry.stamp ||
    last.ino !== entry.ino ||
    last.dev !== entry.dev ||
    last.kind !== entry.kind
  )
    return;
  return { item, manifest: m.manifest };
}

export async function execute(
  ctx: Context,
  selections: Selection[],
  planId: string,
): Promise<HistoryRecord> {
  const { host } = ctx;
  const result: HistoryRecord = {
    schemaVersion: 1,
    planId,
    timestamp: new Date(host.now()).toISOString(),
    actions: [],
    metrics: [],
    cancelled: false,
  };
  const containers = new Map<string, Volume>();
  for (const s of selections)
    if (!containers.has(s.volume.containerId)) containers.set(s.volume.containerId, s.volume);
  const before = await host.disks();
  const reading = (d: typeof before, v: Volume) =>
    d.volumes.find((other) => sameVolume(v, other))?.availableBytes ?? null;
  for (const v of containers.values())
    result.metrics.push({
      containerId: v.containerId,
      beforeAvailableBytes: reading(before, v),
      afterAvailableBytes: null,
      observedDeltaBytes: null,
    });
  for (const selection of selections) {
    const c = selection.candidate;
    const action: HistoryRecord["actions"][number] = {
      id: c.id,
      estimatedBytes: c.estimatedReclaimableBytes,
      status: "skipped",
      changed: false,
    };
    result.actions.push(action);
    try {
      host.signal.throwIfAborted();
      const ready = await revalidate(
        { ...ctx, scope: { ...ctx.scope, providers: [selection.provider.id] } },
        selection,
      );
      if (
        !ready ||
        ctx.config.disabledProviders.includes(c.providerId) ||
        reading(before, selection.volume) === null
      ) {
        action.error = "Coverage, identity or preconditions changed";
        continue;
      }
      host.signal.throwIfAborted();
      const { provider, rule } = ready.item;
      if (rule.kind === "remove")
        await removeTree(ctx, ready.item, ready.manifest, () => {
          action.changed = true;
        });
      else {
        if (!provider.native) throw Error();
        action.changed = null;
        action.changed = (await provider.native(rule.kind, c.path, ctx)) || null;
        if (!action.changed) throw Error();
      }
      action.status = "success";
    } catch {
      action.status = host.signal.aborted ? "cancelled" : "failed";
      action.error = host.signal.aborted
        ? "Cancelled. Check for partial changes."
        : "Validation or operation failed. Check for partial changes.";
    }
  }
  result.cancelled = host.signal.aborted;
  try {
    const after = await host.disks();
    for (const m of result.metrics) {
      const v = containers.get(m.containerId);
      if (!v) continue;
      m.afterAvailableBytes = reading(after, v);
      if (m.beforeAvailableBytes !== null && m.afterAvailableBytes !== null)
        m.observedDeltaBytes = m.afterAvailableBytes - m.beforeAvailableBytes;
    }
  } catch {
    /* Cancellation or disconnection leaves after readings unknown. */
  }
  return result;
}
