import * as fs from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { execute } from "../../src/core/cleaner.js";
import { select } from "../../src/core/planner.js";
import { scan } from "../../src/core/scanner.js";
import { miscellaneous } from "../../src/providers/applications.js";
import { fake, fixture } from "../fixtures/host.js";

const target = ".dartServer/.analysis-driver";
it("keeps stats, scans, previews and invalid apply requests read-only", async () => {
  const { cli, write, home } = await fixture();
  await write(`${target}/file`);
  for (const args of [
    ["stats"],
    ["scan"],
    ["clean"],
    ["clean", "--safe", "--dry-run"],
    ["config", "show"],
    ["history"],
  ])
    expect((await cli(args)).exit).toBe(0);
  for (const args of [
    ["clean", "--apply"],
    ["clean", "--safe", "--apply"],
    ["clean", "--interactive"],
    ["clean", "--apply", "--dry-run", "--yes", "--safe"],
    ["clean", "--target", "/"],
    ["scan", "--risk", "bad"],
  ])
    expect((await cli(args)).exit).toBe(2);
  expect((await cli(["stats"], [], "linux")).stderr).toContain("macOS");
  expect(await fs.readdir(home)).toEqual([".dartServer"]);
});
it.each(["EPERM", "EACCES"])(
  "keeps Trash optional and reports denied inventory honestly (%s)",
  async (code) => {
    const { host, cli, write, path } = await fixture();
    await write(".Trash/item");
    await write("Downloads/file");
    const trash = path(".Trash");
    const { stat, list } = host.fs;
    let probed = false;
    host.fs.stat = async (p) => {
      if (p === trash) probed = true;
      return stat(p);
    };
    const basic = await cli(["scan"], [miscellaneous]);
    expect(basic.exit).toBe(0);
    expect(basic.envelope.scope.includeTrash).toBe(false);
    expect((await cli(["clean", "--dry-run"], [miscellaneous])).exit).toBe(0);
    expect(probed).toBe(false);
    expect((await cli(["clean", "--include-trash"], [miscellaneous])).exit).toBe(2);
    const scanTrash = () => cli(["scan", "--include-trash"], [miscellaneous]);
    const allowed = await scanTrash();
    expect(allowed.exit).toBe(0);
    expect(allowed.envelope.scope.includeTrash).toBe(true);
    expect(allowed.envelope.result).toMatchObject({
      candidates: expect.arrayContaining([
        expect.objectContaining({ path: trash, risk: "protected", measurementStatus: "complete" }),
      ]),
    });
    host.fs.list = async (p) => {
      if (p === trash) throw Object.assign(Error(), { code });
      return list(p);
    };
    const denied = await scanTrash();
    expect(denied.exit).toBe(3);
    expect(denied.envelope.partial).toBe(true);
    expect(denied.envelope.errors).toEqual([expect.stringContaining("denied access to Trash")]);
    const missing = { path: trash, allocatedBytes: null, logicalBytes: null };
    expect(denied.envelope.result).toMatchObject({
      candidates: expect.arrayContaining([
        expect.objectContaining({ ...missing, measurementStatus: "unavailable" }),
        expect.objectContaining({ path: path("Downloads"), measurementStatus: "complete" }),
      ]),
    });
    const stats = await cli(["stats", "--verbose"]);
    expect(stats.exit).toBe(3);
    expect(stats.envelope.result).toMatchObject({
      inventory: expect.arrayContaining([expect.objectContaining(missing)]),
    });
    host.fs.stat = async (p) => {
      if (p === trash) throw Object.assign(Error(), { code });
      return stat(p);
    };
    expect((await scanTrash()).envelope.errors).toEqual(denied.envelope.errors);
  },
);
it("applies only the verified fixture plan, stores a private history, refuses overwrite", async () => {
  const { root, write, cli } = await fixture();
  const plan = join(root, "selected.json");
  const file = await write(`${target}/x`);
  const other = await write(".dartServer/state");
  const args = ["clean", "--dry-run", "--safe", "--output-plan", plan];
  expect((await cli(args)).exit).toBe(0);
  expect((await fs.stat(plan)).mode & 0o777).toBe(0o600);
  expect((await cli(args)).exit).toBe(2);
  const applied = await cli(["clean", "--plan", plan, "--apply", "--yes"]);
  expect(applied.exit, applied.stderr).toBe(0);
  await expect(fs.stat(file)).rejects.toThrow();
  expect(await fs.readFile(other, "utf8")).toBe("fixture");
  expect((await cli(["history"])).envelope.result).toMatchObject([
    { actions: [{ status: "success" }], metrics: [{ observedDeltaBytes: 0 }] },
  ]);
  expect((await cli(["clean", "--plan", plan, "--apply", "--yes"])).exit).toBe(2);
});
it.each(["link", "replacement", "disconnect", "remount", "busy", "alias", "abort"])(
  "fails closed on %s",
  async (change) => {
    const { ctx, host, controller, write, path } = await fixture();
    const file = await write(`${target}/file`);
    const items = select(await scan(ctx, [fake]));
    const other = await write("private/keep");
    if (change === "link") {
      await fs.rename(path(target), path("moved"));
      await fs.symlink(path("private"), path(target));
    }
    if (change === "replacement") {
      await fs.rename(file, `${file}2`);
      await fs.writeFile(file, "new");
    }
    if (change === "busy") host.activity = async () => "running";
    if (change === "alias")
      host.run = async () => ({ code: 0, out: "com.apple.FinderInfo", warning: false });
    if (change === "disconnect" || change === "remount")
      host.disks = async () => ({
        ...ctx.disks,
        volumes:
          change === "disconnect"
            ? []
            : ctx.disks.volumes.map((v) => ({ ...v, device: "disk99s3" })),
      });
    if (change === "abort") controller.abort();
    const record = await execute(ctx, items, "fixture");
    expect(record.actions[0]?.changed).toBe(false);
    expect(record.actions[0]?.status).not.toBe("success");
    expect(await fs.readFile(other, "utf8")).toBe("fixture");
  },
);
it("isolates provider errors without leaking tool output", async () => {
  const { cli, write } = await fixture();
  await write(`${target}/file`);
  const run = await cli(
    ["scan"],
    [
      fake,
      {
        ...fake,
        id: "broken",
        async scan() {
          throw Error("sensitive");
        },
      },
    ],
  );
  expect(run.exit).toBe(3);
  expect(run.stdout + run.stderr).not.toContain("sensitive");
  expect(run.envelope.result).toMatchObject({ candidates: [{ providerId: "dart" }] });
});

it("produces one valid JSON report for the entire catalog and repeatable provider filters", async () => {
  const { registry } = await import("../../src/core/registry.js");
  const { cli, write } = await fixture();
  await write(`${target}/x`);
  await write("Library/Application Support/Code/Code Cache/cache");
  const all = await cli(["scan", "--no-color"], registry);
  expect(all.exit, all.stderr).toBe(0);
  expect(all.stdout.trim().split("\n")).toHaveLength(1);
  expect(all.stdout).not.toContain("\u001b");
  const pair = await cli(
    ["scan", "--provider", "vscode", "--provider", "dart", "--risk", "safe"],
    registry,
  );
  expect(pair.exit, pair.stderr).toBe(0);
  expect(pair.envelope.result).toMatchObject({
    providerResults: [{ providerId: "vscode" }, { providerId: "dart" }],
  });
  expect((await cli(["scan", "--provider", "unknown"], registry)).exit).toBe(2);
});
