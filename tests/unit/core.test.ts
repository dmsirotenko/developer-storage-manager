import * as fs from "node:fs/promises";
import { build } from "plist";
import { expect, it } from "vitest";
import { configSchema } from "../../src/config/schema.js";
import { parseAPFS, parseDf } from "../../src/core/disk.js";
import { measure } from "../../src/core/filesystem.js";
import { authorize, planFor, readPlan, select, totals } from "../../src/core/planner.js";
import { allowed } from "../../src/core/safety.js";
import { scan } from "../../src/core/scanner.js";
import { day, formatBytes, validPath, within } from "../../src/utils/common.js";
import { fake, fixture } from "../fixtures/host.js";

it("distinguishes decimal and binary sizes, protects integer accounting", () => {
  expect(formatBytes(1e9)).toBe("1.00 GB");
  expect(formatBytes(1024 ** 3, true)).toBe("1.00 GiB");
  expect(formatBytes(null)).toBe("Unknown");
  expect(parseDf("/dev/disk10s4 30 15 15 50% /Volumes/Two Words")?.available).toBe(15360);
  expect(parseDf("/dev/disk10s4 9007199254740992 15 15 50% /")?.capacity).toBeNull();
});
it("does not sum shared capacity, duplicate containers or snapshots", () => {
  const c: import("plist").PlistValue = {
    ContainerReference: "disk5",
    CapacityCeiling: 1000,
    CapacityFree: 150,
    Volumes: [
      { DeviceIdentifier: "disk5s1", CapacityInUse: 300, Snapshots: [{ Size: 500 }] },
      { DeviceIdentifier: "disk5s2", CapacityInUse: 500 },
    ],
  };
  const d = parseAPFS(build({ Containers: [c, c, { ContainerReference: "disk6" }] }));
  expect(d.containers).toEqual([
    { id: "disk5", capacityBytes: 1000, freeBytes: 150, allocatedBytes: 850 },
    { id: "disk6", capacityBytes: null, allocatedBytes: null, freeBytes: null },
  ]);
  expect(d.volumes).toHaveLength(2);
  expect(parseAPFS("bad plist").coverage.length).toBeGreaterThan(0);
});
it("rejects invalid configuration, traversal and prefix confusion", () => {
  for (const p of ["", "/", "./test", "/abc/..", "/x/*", "/abc//test"]) {
    expect(validPath(p)).toBe(false);
    expect(configSchema.safeParse({ schemaVersion: 1, projectRoots: [p] }).success).toBe(false);
  }
  expect(within("/foo", "/foobar")).toBe(false);
  expect(within("/foo", "/foo/a")).toBe(true);
});
it("measures allocated blocks once per inode, skips links, handles sparse and unusual names", async () => {
  const { ctx, path, write, host } = await fixture();
  const name = await write("dir/.файл\n with spaces");
  await fs.truncate(name, 1 << 25);
  await fs.link(name, path("dir/b"));
  await fs.symlink(path("dir"), path("dir/c"));
  const root = path("dir");
  const e = await host.fs.stat(root);
  const m = await measure(ctx, root, e);
  expect(m.logical).toBe((1 << 25) + e.size);
  expect(m.allocated).toBe(((await host.fs.stat(name)).blocks + e.blocks) * 512);
  expect(m.unsafe).toBe(true);
  host.fs.list = async () => {
    throw Object.assign(Error(), { code: "EACCES" });
  };
  expect(await measure(ctx, root, e)).toMatchObject({ partial: true, issues: ["EACCES"] });
});
it("binds plan identity and scope, deduplicates, rejects edits, stale targets and overlaps", async () => {
  const { ctx, write } = await fixture();
  const file = await write(".dartServer/.analysis-driver/a");
  const data = await scan(ctx, [fake]);
  const items = select(data);
  const item = items[0];
  if (!item) throw Error();
  const c = item.candidate;
  const plan = planFor(ctx.scope, items, 0);
  expect(readPlan(JSON.parse(JSON.stringify(plan)), 1)).toEqual(plan);
  expect(() => readPlan(plan, day + 1)).toThrow();
  expect(() => readPlan({ ...plan, actions: [] }, 1)).toThrow();
  expect(() => readPlan({ ...plan, command: "bad" }, 1)).toThrow();
  expect(select(data, [c.id, c.id])).toHaveLength(1);
  const nested = { ...c, path: file, id: "nested", risk: "review" as const };
  data.selections.set("nested", { ...item, candidate: nested });
  expect(() => select(data, [c.id, "nested"])).toThrow();
  expect(() => authorize(select(data, ["nested"]), false, true, false)).toThrow();
  expect(totals([c, nested])[1]?.overlap).toBe(1);
  await fs.writeFile(file, "changed");
  const again = await scan(ctx, [fake]);
  expect(again.candidates[0]?.id).toBe(c.id);
  expect(() => select(again, undefined, plan)).toThrow();
});
it("never grants filesystem authority to broad targets or another provider", async () => {
  const { ctx, path } = await fixture();
  for (const p of [
    "/",
    "/System",
    "/private/var",
    path(""),
    path(".ssh"),
    path("Library"),
    path(".codex"),
    path(".dartServer/../.ssh"),
    path(".gradle"),
    path("x/*"),
  ]) {
    expect(allowed(ctx, "dart", p, { kind: "remove", risk: "safe", processes: /dart/ })).toBe(
      false,
    );
  }
});

it("rejects unsafe JSON measurements and estimates on blocked findings", async () => {
  const { candidateSchema } = await import("../../src/reporters/json.js");
  const { ctx, write } = await fixture();
  await write(".dartServer/.analysis-driver/item");
  const [item] = (await scan(ctx, [fake])).candidates;
  expect(candidateSchema.safeParse(item).success).toBe(true);
  expect(
    candidateSchema.safeParse({ ...item, readiness: "blocked", estimatedReclaimableBytes: 100 })
      .success,
  ).toBe(false);
  expect(
    candidateSchema.safeParse({ ...item, allocatedBytes: Number.MAX_SAFE_INTEGER + 1 }).success,
  ).toBe(false);
});
it.each([
  "note.pdf",
  "main.ts",
  "data.sqlite",
  "auth.json",
  ".git/HEAD",
  "LocalHistory/entry",
  "Session Storage/db",
])("blocks unexpected sensitive cache contents (%s)", async (name) => {
  const { ctx, write } = await fixture();
  await write(`.dartServer/.analysis-driver/${name}`);
  const data = await scan(ctx, [fake]);
  expect(data.selections.size).toBe(0);
  expect(data.candidates[0]?.estimatedReclaimableBytes).toBeNull();
});
