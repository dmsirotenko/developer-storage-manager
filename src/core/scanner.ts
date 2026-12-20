import { join } from "node:path";
import type {
  Candidate,
  Context,
  Discovery,
  Entry,
  Finding,
  Provider,
  ProviderResult,
  Scan,
  Selection,
  Volume,
} from "../types/index.js";
import { errorCode, hash, pool, UsageError, validPath, within } from "../utils/common.js";
import {
  excluded,
  identity,
  inScope,
  locate,
  measure,
  trashAccessGap,
  volumeAt,
} from "./filesystem.js";
import { preconditions, unexpected } from "./safety.js";

export async function scan(ctx: Context, registry: Provider[]): Promise<Scan> {
  const { config, scope, host } = ctx;
  for (const id of scope.providers) {
    if (!registry.some((p) => p.id === id)) throw new UsageError(`Unknown provider ${id}`);
  }
  const selections = new Map<string, Selection>();
  const candidates = new Map<string, Candidate>();
  const blockers = new Map<string, string>();
  const enabled = registry.filter(
    (p) =>
      !config.disabledProviders.includes(p.id) &&
      (!scope.providers.length || scope.providers.includes(p.id)) &&
      (!scope.category || scope.category === p.category) &&
      (p.category !== "projects" || scope.includeProjects),
  );
  const providerResults = await pool(enabled, config.concurrency, async (provider) => {
    const result: ProviderResult = {
      providerId: provider.id,
      status: "unavailable",
      count: 0,
      details: [],
      warnings: [],
      errors: [],
    };
    const gap = (msg: string) => {
      if (result.errors.length < 20) result.errors.push(msg);
    };
    const warn = (msg: string) => {
      if (result.warnings.length < 20) result.warnings.push(msg);
    };
    const put = (item: Candidate, blocker?: string) => {
      if (scope.risk && scope.risk !== item.risk) return;
      if (!candidates.has(item.id)) result.count++;
      candidates.set(item.id, item);
      if (blocker) blockers.set(item.id, blocker);
      else blockers.delete(item.id);
    };
    let detected = false;
    const inspect = async (p: string): Promise<Entry | undefined> => {
      host.signal.throwIfAborted();
      if (!validPath(p) || excluded(ctx, p)) return;
      // Do not even probe configured paths under unrelated mounted volumes.
      if (
        p.startsWith("/Volumes/") &&
        !ctx.disks.volumes.some(
          (v) => v.mount && v.mount !== "/" && within(v.mount, p) && inScope(ctx, v),
        )
      )
        return;
      try {
        const found = await locate(host.fs, p);
        if (!found) return;
        const { entry, path } = found;
        const volume = volumeAt(ctx, entry);
        if (!volume) return;
        detected = true;
        if (entry.kind === "link") {
          const target = await host.fs.link(path);
          put({
            id: `${provider.id}-${hash(volume.id, path).slice(0, 24)}`,
            providerId: provider.id,
            category: provider.category,
            label: "Symbolic link",
            path,
            volumeId: volume.id,
            allocatedBytes: 0,
            logicalBytes: 0,
            estimatedReclaimableBytes: null,
            measurementSource: "lstat",
            measurementStatus: "complete",
            confidence: "high",
            risk: "protected",
            readiness: "blocked",
            reason: `Link to ${target} (target excluded)`,
            consequences: [],
            preconditions: [],
            fingerprint: hash(entry, target),
          });
          return;
        }
        return entry;
      } catch (e) {
        host.signal.throwIfAborted();
        const code = errorCode(e);
        if (code !== "ENOENT")
          gap(trashAccessGap(ctx, p, [code]) ?? `Cannot inspect ${p} (${code})`);
      }
    };
    const add = async (path: string, f: Finding) => {
      const entry = await inspect(path);
      if (!entry) return;
      const volume = volumeAt(ctx, entry);
      if (!volume) return;
      const rule = f.rule;
      const m = await measure(ctx, path, entry, {
        reject: rule ? (p) => unexpected(p, provider.id, rule.risk === "review") : undefined,
      });
      if (m.partial)
        gap(
          trashAccessGap(ctx, path, m.issues) ??
            `Incomplete measurement at ${path} (${m.issues.join(", ")})`,
        );
      let block = rule?.blocked;
      if (rule && !block) {
        if (m.partial) block = "Incomplete coverage";
        else if ((rule.kind === "remove" || rule.kind.startsWith("npm-")) && m.unsafe)
          block = "Linked, sensitive, unowned or unexpected content";
        else
          try {
            block = await preconditions(ctx, provider.id, path, rule, volume, entry);
          } catch {
            host.signal.throwIfAborted();
            block = "Cannot verify preconditions";
          }
      }
      const id = `${provider.id}-${hash(volume.id, path, rule?.kind).slice(0, 24)}`;
      const candidate: Candidate = {
        id,
        providerId: provider.id,
        category: provider.category,
        label: f.label,
        path,
        volumeId: volume.id,
        allocatedBytes: m.allocated,
        logicalBytes: m.logical,
        estimatedReclaimableBytes:
          rule?.kind === "remove" && !block && f.estimate !== false ? m.allocated : null,
        measurementSource: "lstat.blocks × 512",
        measurementStatus: m.partial
          ? m.allocated === null
            ? "unavailable"
            : "partial"
          : "complete",
        confidence: m.partial || m.unsafe ? "low" : "medium",
        risk: rule?.risk ?? "protected",
        readiness: rule && !block ? "ready" : "blocked",
        reason: block ? `${f.reason.replace(/\.$/, "")}. ${block}` : f.reason,
        consequences: rule
          ? [f.effect ?? "Permanent removal. Rebuilding may require downloads."]
          : [],
        preconditions: rule
          ? [
              "Verify scope and identity",
              ...(rule.processes ? ["Close related tools and files"] : []),
            ]
          : [],
        recommended:
          !!rule &&
          !block &&
          m.allocated !== null &&
          m.allocated >=
            (provider.id === "dart"
              ? config.thresholds.dartCacheRecommendationBytes
              : config.thresholds.minCandidateBytes),
        modifiedAt: new Date(entry.modified).toISOString(),
        fingerprint: fingerprint(volume, entry, m.digest, rule),
      };
      put(candidate, block);
      if (rule && !block && (!scope.risk || scope.risk === rule.risk))
        selections.set(id, { candidate, rule, provider, volume });
    };
    const discovery: Discovery = {
      ...ctx,
      home: (...parts) => join(host.home, ...parts),
      inspect,
      add,
      gap,
      note: (msg) => result.details.push(msg),
      warn,
      async list(path) {
        if ((await inspect(path))?.kind !== "dir") return [];
        try {
          return (await host.fs.list(path)).filter((n) => !excluded(ctx, join(path, n)));
        } catch {
          gap(`Cannot list ${path}`);
          return [];
        }
      },
      async read(path) {
        if ((await inspect(path))?.kind !== "file") return;
        try {
          return await host.fs.read(path);
        } catch {
          gap(`Cannot read metadata at ${path}`);
          return;
        }
      },
    };
    try {
      result.status = (await provider.detect?.(discovery)) ?? "available";
      if (result.status === "available") await provider.scan(discovery);
      if (
        !provider.detect &&
        !detected &&
        !result.count &&
        !result.warnings.length &&
        !result.details.length
      )
        result.status = "unavailable";
    } catch {
      host.signal.throwIfAborted();
      gap("Provider failed");
    }
    if (result.errors.length) {
      result.status = "error";
      for (const [id, s] of selections)
        if (s.provider === provider) {
          s.candidate.readiness = "blocked";
          s.candidate.recommended = false;
          s.candidate.estimatedReclaimableBytes = null;
          const reason = "Incomplete provider coverage";
          s.candidate.reason += `. ${reason}`;
          blockers.set(id, reason);
          selections.delete(id);
        }
    }
    return result;
  });
  return {
    candidates: [...candidates.values()].sort((a, b) => a.id.localeCompare(b.id)),
    selections,
    blockers,
    providerResults,
  };
}
export function fingerprint(volume: Volume, entry: Entry, digest: string, rule: Finding["rule"]) {
  return hash(
    volume.id,
    volume.containerId,
    volume.device,
    volume.mount,
    volume.internal,
    identity(entry),
    digest,
    rule?.risk,
    rule?.evidence,
    rule?.related,
  );
}
