import { z } from "zod";
import { type Envelope, envelopeSchema } from "../config/schema.js";
import { recordSchema } from "../config/store.js";
import type { Candidate } from "../types/index.js";

const count = z.int().nonnegative();
const bytes = count.nullable();
const strings = z.array(z.string());
const risk = z.enum(["safe", "review", "protected"]);
export const candidateSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z][a-z0-9-]*-[a-f0-9]{24}$/),
    providerId: z.string(),
    category: z.enum(["development", "applications", "projects", "system"]),
    path: z.string(),
    label: z.string(),
    volumeId: z.string(),
    allocatedBytes: bytes,
    logicalBytes: bytes,
    estimatedReclaimableBytes: bytes,
    measurementSource: z.string(),
    measurementStatus: z.enum(["complete", "partial", "unavailable"]),
    confidence: z.enum(["high", "medium", "low"]),
    risk,
    readiness: z.enum(["ready", "blocked", "unknown"]),
    reason: z.string(),
    consequences: strings,
    preconditions: strings,
    recommended: z.boolean().optional(),
    modifiedAt: z.iso.datetime().optional(),
    fingerprint: z.hash("sha256"),
  })
  .refine(
    (c) =>
      (c.risk !== "protected" && c.readiness === "ready") || c.estimatedReclaimableBytes === null,
  ) satisfies z.ZodType<Candidate>;
const totals = z.array(
  z.strictObject({
    volumeId: z.string(),
    providerId: z.string().optional(),
    risk,
    count,
    estimatedBytes: bytes,
    unknown: count,
    blocked: count,
    overlap: count,
  }),
);
const disks = {
  containers: z.array(
    z.strictObject({
      id: z.string(),
      capacityBytes: bytes,
      allocatedBytes: bytes,
      freeBytes: bytes,
    }),
  ),
  volumes: z.array(
    z.strictObject({
      id: z.string(),
      device: z.string(),
      containerId: z.string(),
      mount: z.string().nullable(),
      dev: z.string().nullable(),
      internal: z.boolean().nullable(),
      roles: strings,
      allocatedBytes: bytes,
      availableBytes: bytes,
      verified: z.boolean(),
    }),
  ),
  coverage: strings,
};
const candidates = { candidates: z.array(candidateSchema), totalsByVolumeAndRisk: totals };
const responses: Record<string, z.ZodType> = {
  stats: z.strictObject({
    ...disks,
    inventory: z.array(
      z.strictObject({
        path: z.string(),
        volumeId: z.string(),
        allocatedBytes: bytes,
        logicalBytes: bytes,
        status: z.enum(["complete", "partial"]),
      }),
    ),
    links: z.array(
      z.strictObject({ path: z.string(), target: z.string(), allocatedBytes: z.literal(0) }),
    ),
    largeFiles: z.array(
      z.strictObject({ path: z.string(), logicalBytes: count, volumeId: z.string() }),
    ),
  }),
  scan: z.strictObject({
    ...disks,
    ...candidates,
    totalsByProviderAndRisk: totals,
    providerResults: z.array(
      z.strictObject({
        providerId: z.string(),
        status: z.enum(["available", "unavailable", "unsupported", "error"]),
        count,
        details: strings,
        warnings: strings,
        errors: strings,
      }),
    ),
  }),
  clean: z.discriminatedUnion("dryRun", [
    z.strictObject({
      ...candidates,
      dryRun: z.literal(true),
      planId: z.hash("sha256"),
      actions: z.tuple([]),
      metrics: z.tuple([]),
    }),
    recordSchema.extend({ ...candidates, dryRun: z.literal(false) }),
  ]),
  history: z.array(recordSchema),
};
export function jsonDocument(envelope: Envelope) {
  const document = envelopeSchema.parse(envelope);
  const schema = responses[document.command];
  if (document.result !== null && schema) document.result = schema.parse(document.result);
  return `${JSON.stringify(document)}\n`;
}
