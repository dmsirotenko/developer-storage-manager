import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { components, files, locate } from "../core/filesystem.js";
import { errorCode, UsageError } from "../utils/common.js";
import { type Config, configSchema, defaults } from "./schema.js";

const metric = z.strictObject({
  containerId: z.string(),
  beforeAvailableBytes: z.int().nullable(),
  afterAvailableBytes: z.int().nullable(),
  observedDeltaBytes: z.int().nullable(),
});
const outcome = z.strictObject({
  id: z.string(),
  status: z.enum(["success", "failed", "cancelled", "skipped"]),
  estimatedBytes: z.int().nullable(),
  error: z.string().optional(),
  changed: z.boolean().nullable(),
});
export const recordSchema = z.strictObject({
  schemaVersion: z.literal(1),
  timestamp: z.iso.datetime(),
  planId: z.string(),
  actions: z.array(outcome),
  metrics: z.array(metric),
  cancelled: z.boolean(),
});
export type HistoryRecord = z.infer<typeof recordSchema>;
export interface Store {
  path: string;
  config(): Promise<Config>;
  init(): Promise<void>;
  history(): Promise<HistoryRecord[]>;
  append(record: HistoryRecord, limit: number): Promise<void>;
  load(path: string): Promise<unknown>;
  save(path: string, data: unknown): Promise<void>;
}

export async function loadJson(path: string) {
  try {
    const found = await locate(files, path);
    if (found?.entry.kind !== "file" || found.path !== path || found.entry.links !== 1)
      throw Error();
    return JSON.parse((await files.read(path, 8 * 1024 * 1024)).toString()) as unknown;
  } catch (e) {
    if (errorCode(e) === "ENOENT") throw e;
    throw new UsageError("Invalid or unreadable JSON file");
  }
}
async function writeNew(path: string, data: unknown, makeDirs = false) {
  const parent = dirname(path);
  const temporary = join(parent, `.dsm-${randomUUID()}`);
  let created = false;
  try {
    for (const p of components(parent)) {
      if (makeDirs)
        try {
          await fs.mkdir(p, { mode: 0o700 });
        } catch (e) {
          if (errorCode(e) !== "EEXIST") throw e;
        }
      if ((await files.stat(p)).kind !== "dir") throw Error();
    }
    if ((await files.real(parent)) !== parent) throw Error();
    const f = await fs.open(temporary, "wx", 0o600);
    created = true;
    try {
      await f.writeFile(`${JSON.stringify(data, null, 2)}\n`);
      await f.sync();
    } finally {
      await f.close();
    }
    // A hard link publishes the complete file atomically with no overwrite race.
    await fs.link(temporary, path);
  } catch {
    throw new UsageError(
      "Cannot create file. Check permissions, parent directories and existing files.",
    );
  } finally {
    if (created) await fs.unlink(temporary);
  }
}
export function storage(home: string, override?: string): Store {
  const path = override
    ? resolve(override)
    : join(home, "Library/Application Support/developer-storage-manager/config.json");
  const history = join(dirname(path), "history");
  async function names() {
    try {
      const found = await locate(files, history);
      if (found?.entry.kind !== "dir" || found.path !== history) throw Error();
      return (await files.list(history))
        .filter((n) => /^dsm-\d{13}-[a-f0-9-]{36}\.json$/.test(n))
        .reverse();
    } catch (e) {
      if (errorCode(e) === "ENOENT") return [];
      throw new UsageError("Cannot read history directory");
    }
  }
  return {
    path,
    async config() {
      try {
        return configSchema.parse(await loadJson(path));
      } catch (e) {
        if (!override && errorCode(e) === "ENOENT") return defaults;
        throw new UsageError(
          "Invalid configuration. Check schema version, paths, thresholds and permissions.",
        );
      }
    },
    init: () => writeNew(path, defaults, true),
    async history() {
      return Promise.all(
        (await names()).map(async (n) => recordSchema.parse(await loadJson(join(history, n)))),
      );
    },
    async append(record, limit) {
      await writeNew(
        join(history, `dsm-${Date.parse(record.timestamp)}-${randomUUID()}.json`),
        recordSchema.parse(record),
        true,
      );
      for (const n of (await names()).slice(limit)) {
        const old = join(history, n);
        if (recordSchema.safeParse(await loadJson(old)).success) await fs.unlink(old);
      }
    },
    load: (p) =>
      loadJson(resolve(p)).catch(() => {
        throw new UsageError("Unable to read plan");
      }),
    save: (p, data) => writeNew(resolve(p), data),
  };
}
