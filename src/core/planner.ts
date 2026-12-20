import { z } from "zod";
import { type Scope, scopeSchema } from "../config/schema.js";
import type { Candidate, Scan, Selection } from "../types/index.js";
import { bytes, day, hash, overlaps, UsageError } from "../utils/common.js";

export function totals(candidates: Candidate[], byProvider = false) {
  const groups = new Map<
    string,
    {
      volumeId: string;
      providerId?: string;
      risk: string;
      count: number;
      estimatedBytes: number | null;
      unknown: number;
      blocked: number;
      overlap: number;
    }
  >();
  const seen = new Set<string>();
  for (const c of [...candidates].sort((a, b) => a.path.length - b.path.length)) {
    const providerId = byProvider ? c.providerId : undefined;
    const key = JSON.stringify([c.volumeId, c.risk, providerId]);
    const row = groups.get(key) ?? {
      volumeId: c.volumeId,
      providerId,
      risk: c.risk,
      count: 0,
      estimatedBytes: 0,
      unknown: 0,
      blocked: 0,
      overlap: 0,
    };
    groups.set(key, row);
    row.count++;
    if (c.readiness !== "ready" || c.risk === "protected") row.blocked++;
    else if ([...seen].some((path) => overlaps(path, c.path))) row.overlap++;
    else if (c.estimatedReclaimableBytes === null) row.unknown++;
    else {
      seen.add(c.path);
      row.estimatedBytes =
        row.estimatedBytes === null
          ? null
          : bytes(row.estimatedBytes + c.estimatedReclaimableBytes);
    }
  }
  return [...groups.values()];
}
const planSchema = z.strictObject({
  schemaVersion: z.literal(1),
  createdAt: z.iso.datetime(),
  scope: scopeSchema,
  actions: z.array(
    z.strictObject({
      id: z.string(),
      risk: z.enum(["safe", "review"]),
      volumeId: z.string(),
      fingerprint: z.string(),
    }),
  ),
  planId: z.string(),
});
export type Plan = z.infer<typeof planSchema>;
export function planFor(scope: Scope, selected: Selection[], time: number): Plan {
  const actions = selected.map(({ candidate: c }) => ({
    id: c.id,
    risk: c.risk,
    volumeId: c.volumeId,
    fingerprint: c.fingerprint,
  }));
  const createdAt = new Date(time).toISOString();
  return planSchema.parse({
    schemaVersion: 1,
    createdAt,
    scope,
    actions,
    planId: hash(createdAt, scopeSchema.parse(scope), actions),
  });
}
export function readPlan(value: unknown, now: number) {
  const parsed = planSchema.safeParse(value);
  if (!parsed.success) throw new UsageError("Invalid plan format");
  const p = parsed.data;
  const age = now - Date.parse(p.createdAt);
  if (age < 0 || age > day || hash(p.createdAt, p.scope, p.actions) !== p.planId)
    throw new UsageError("Expired or edited plan");
  return p;
}
export function select(scan: Scan, ids?: string[], plan?: Plan) {
  const targets = plan ? plan.actions.map((a) => a.id) : ids;
  const chosen: Selection[] = [];
  for (const id of new Set(targets ?? [...scan.selections.keys()])) {
    const item = scan.selections.get(id);
    if (item?.candidate.readiness !== "ready" || item.candidate.risk === "protected")
      throw new UsageError("Unknown, protected, changed or blocked target");
    if (!targets && item.candidate.risk !== "safe") continue;
    if (chosen.some((s) => overlaps(s.candidate.path, item.candidate.path)))
      throw new UsageError("Overlapping or mutually exclusive actions");
    chosen.push(item);
  }
  if (plan && planFor(plan.scope, chosen, Date.parse(plan.createdAt)).planId !== plan.planId)
    throw new UsageError("Plan does not match current scan");
  return chosen;
}
export function authorize(selected: Selection[], tty: boolean, yes: boolean, interactive: boolean) {
  if (!tty && (interactive || !yes || selected.some((s) => s.candidate.risk !== "safe")))
    throw new UsageError("Non-interactive apply requires --yes and only explicit safe actions");
}
