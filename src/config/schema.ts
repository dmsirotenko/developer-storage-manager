import { z } from "zod";
import { validPath } from "../utils/common.js";

const path = z.string().refine(validPath);
const paths = z.array(path).default([]);
const count = (value: number) => z.int().nonnegative().default(value);
export const configSchema = z.strictObject({
  schemaVersion: z.literal(1),
  projectRoots: paths,
  additionalApplicationRoots: paths,
  excludedPaths: paths,
  extensionRoots: paths,
  disabledProviders: z.array(z.string().regex(/^[a-z][a-z0-9-]*$/)).default([]),
  thresholds: z
    .strictObject({
      minCandidateBytes: count(104857600),
      largeFileBytes: count(524288000),
      oldLogDays: count(30),
      staleProjectDays: count(60),
      dartCacheRecommendationBytes: count(1073741824),
    })
    .prefault({}),
  concurrency: z.int().min(1).max(16).default(4),
  historyRetention: z.int().min(1).max(10000).default(100),
});
export type Config = z.infer<typeof configSchema>;
export const defaults = configSchema.parse({ schemaVersion: 1 });
export const scopeSchema = z.strictObject({
  volume: z.string().min(1).optional(),
  providers: z.array(z.string()).default([]),
  category: z.enum(["development", "projects", "applications", "system"]).optional(),
  risk: z.enum(["safe", "review", "protected"]).optional(),
  includeProjects: z.boolean().default(false),
});
export type Scope = z.infer<typeof scopeSchema>;
export const envelopeSchema = z.strictObject({
  schemaVersion: z.literal(1),
  command: z.string(),
  timestamp: z.iso.datetime(),
  scope: z.record(z.string(), z.unknown()),
  result: z.unknown(),
  warnings: z.array(z.string()),
  errors: z.array(z.string()),
  partial: z.boolean(),
});
export type Envelope = z.infer<typeof envelopeSchema>;
