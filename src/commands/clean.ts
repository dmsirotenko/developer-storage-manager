import { confirm, isCancel, multiselect } from "@clack/prompts";
import type { HistoryRecord, Store } from "../config/store.js";
import { execute } from "../core/cleaner.js";
import { authorize, type Plan, planFor, select, totals } from "../core/planner.js";
import { plain, type terminal } from "../reporters/terminal.js";
import type { Context, Scan } from "../types/index.js";
import { UsageError } from "../utils/common.js";
export type Options = {
  safe?: boolean;
  target?: string[];
  apply?: boolean;
  dryRun?: boolean;
  interactive?: boolean;
  yes?: boolean;
  outputPlan?: string;
  plan?: string;
  verbose?: boolean;
  json?: boolean;
  config?: string;
  binary?: boolean;
  color?: boolean;
};
export class Cancelled extends Error {}
export function checkOptions(o: Options, tty: boolean) {
  const modes = [o.safe, o.target, o.interactive, o.plan].filter(Boolean).length;
  if (modes > 1 || (!modes && o.apply))
    throw new UsageError("Choose one of --safe, --target, --interactive or --plan for apply");
  if (o.apply && (o.dryRun || o.outputPlan))
    throw new UsageError("Apply conflicts with --dry-run and --output-plan");
  if (!tty && (o.interactive || (o.apply && !o.yes)))
    throw new UsageError(
      "Non-interactive apply requires --yes. Interactive mode requires a terminal.",
    );
}
export async function clean(
  ctx: Context,
  scan: Scan,
  options: Options,
  tty: boolean,
  store: Store,
  printer: ReturnType<typeof terminal>,
  write: (s: string) => void,
  plan?: Plan,
) {
  const { host } = ctx;
  let ids = options.target;
  if (options.interactive) {
    const choices = [...scan.selections.values()].map(({ candidate: c }) => ({
      value: c.id,
      label: plain(`${c.risk} ${c.path} · ${c.label}`),
    }));
    if (choices.length) {
      const response = await multiselect({
        message: "Select maintenance actions",
        options: choices,
        signal: host.signal,
      });
      if (isCancel(response)) throw new Cancelled();
      ids = response;
    } else ids = [];
  }
  if (ids?.length) {
    const blocked = scan.candidates.filter((c) => ids.includes(c.id) && c.readiness !== "ready");
    if (blocked.length)
      throw new UsageError(
        `Ineligible selection. ${blocked.map((c) => `${c.id} ${c.reason}`).join(" · ")}`,
      );
  }
  const selected = select(scan, ids, plan);
  const saved = plan ?? planFor(ctx.scope, selected, host.now());
  const candidates = selected.map((s) => s.candidate);
  const summary = { planId: saved.planId, candidates, totalsByVolumeAndRisk: totals(candidates) };
  if (!options.apply) {
    if (options.outputPlan) await store.save(options.outputPlan, saved);
    return {
      result: { ...summary, dryRun: true, actions: [], metrics: [] },
      text: `Preview only. No cleanup performed.\n${printer.candidates(candidates)}`,
    };
  }
  authorize(selected, tty, !!options.yes, !!options.interactive);
  if (tty && selected.length) {
    write(printer.candidates(candidates));
    async function ask(message: string) {
      const answer = await confirm({ message, initialValue: false, signal: host.signal });
      if (isCancel(answer) || !answer) throw new Cancelled();
    }
    await ask("Apply this selection permanently? There is no rollback.");
    for (const c of candidates)
      if (c.risk === "review") await ask(plain(`Approve ${c.label} at ${c.path} [${c.id}]?`));
  }
  host.signal.throwIfAborted();
  const record: HistoryRecord = await execute(ctx, selected, saved.planId);
  const errors: string[] = [];
  try {
    await store.append(record, ctx.config.historyRetention);
  } catch {
    errors.push("Could not save complete history");
  }
  if (record.actions.some((a) => a.status !== "success"))
    errors.push("Some actions did not complete");
  if (record.metrics.some((m) => m.observedDeltaBytes === null))
    errors.push("Free-space comparison incomplete");
  return {
    result: { ...summary, ...record, dryRun: false },
    text: printer.history([record]),
    errors,
    cancelled: record.cancelled,
  };
}
