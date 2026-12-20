import * as fs from "node:fs/promises";
import { join } from "node:path";
import { build } from "plist";
import { expect, it } from "vitest";
import { stats } from "../../src/commands/stats.js";
import { storage } from "../../src/config/store.js";
import { discover, selectDisk } from "../../src/core/disk.js";
import { checkActivity, runner } from "../../src/core/process.js";
import { terminal } from "../../src/reporters/terminal.js";
import type { Runner } from "../../src/types/index.js";
import { fixture } from "../fixtures/host.js";

it("runs a fake executable with literal arguments, cancellation and filtered environment", async () => {
  const { root, home, controller } = await fixture();
  const command = join(root, "fake tool");
  await fs.writeFile(
    command,
    "#!/usr/bin/env node\nconsole.log(JSON.stringify([process.argv.slice(2),process.env.HOME,process.env.GIT_OPTIONAL_LOCKS,process.env.HOMEBREW_NO_ANALYTICS,process.env.npm_lifecycle_event]))",
    { mode: 0o700 },
  );
  const args = ["$HOME", "; echo unsafe", "*", "unicode é\nline"];
  const run = runner(controller.signal, home);
  const result = await run(command, args);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toEqual([args, home, "0", "1", null]);
  controller.abort();
  await expect(run(command, args)).rejects.toThrow();
});
it("requires both process and open file checks without warnings", async () => {
  let active = false,
    warning = false,
    open = false;
  const run: Runner = async (bin) =>
    bin === "/bin/ps"
      ? { out: active ? "dart" : "other", code: 0, warning: false }
      : { out: open ? "p333" : "", code: open ? 0 : 1, warning };
  const check = () => checkActivity(run)(/dart/, "/mock", false);
  expect(await check()).toBe("idle");
  warning = true;
  expect(await check()).toBe("unknown");
  warning = false;
  open = true;
  expect(await check()).toBe("open");
  open = false;
  active = true;
  expect(await check()).toBe("running");
});
it.each([true, false])(
  "handles shared container discovery and restricted diskutil (available %s)",
  async (available) => {
    const { host, home } = await fixture();
    const data = "/System/Volumes/Data",
      ext = "/Volumes/External Drive";
    const info = (device: string, mount: string, internal: boolean) =>
      build({
        MountPoint: mount,
        DeviceIdentifier: device,
        VolumeUUID: `${device}-uuid`,
        Internal: internal,
      });
    const stat = await host.fs.stat(home);
    host.fs.stat = async (p) => ({ ...stat, dev: p === ext ? "3" : "2" });
    host.fs.list = async (p) => (p === "/Volumes" ? ["External Drive"] : []);
    host.run = async (bin, args) => {
      const path = args.at(-1);
      const external = path === ext || path === "disk7s1";
      const ok = (out: string) => ({ code: 0, warning: false, out });
      if (bin === "/bin/df")
        return ok(`/dev/${external ? "disk7s1" : "disk3s5"} 1024 800 200 80% ${path}`);
      if (!available) return { code: 1, warning: true, out: "" };
      if (args[0] === "apfs")
        return ok(
          build({
            Containers: [
              {
                ContainerReference: "disk3",
                CapacityCeiling: 1100000,
                CapacityFree: 100000,
                Volumes: [{ DeviceIdentifier: "disk3s5", APFSVolumeUUID: "disk3s5-uuid" }],
              },
            ],
          }),
        );
      return ok(external ? info("disk7s1", ext, false) : info("disk3s5", data, true));
    };
    const result = await discover(host.fs, host.run);
    expect(result.volumes).toHaveLength(2);
    const selected = selectDisk(result, data);
    expect(selected.volumes[0]).toMatchObject({
      verified: available,
      availableBytes: 204800,
      internal: true,
    });
    if (available) expect(selected.containers[0]?.freeBytes).toBe(100000);
    expect(Boolean(result.coverage.length)).toBe(!available);
    expect(() => selectDisk(result, "bad")).toThrow();
  },
);
it("limits quick stats to disks, provides detailed inventory and plain output on demand", async () => {
  const { ctx, write, path, host } = await fixture();
  await write("Library/Caches/mock/cache");
  await fs.symlink(path("Library"), path("shortcut"));
  ctx.config.thresholds.largeFileBytes = 1;
  expect((await stats(ctx, false)).inventory).toEqual([]);
  const report = await stats(ctx, true);
  expect(report.links).toHaveLength(1);
  expect(report.largeFiles).toHaveLength(1);
  expect(terminal(false, false).stats(report)).not.toContain("\u001b");
  host.fs.list = async () => {
    throw Error();
  };
  expect((await stats(ctx, true)).coverage.length).toBeGreaterThan(0);
});
it("creates restricted state atomically, enforces retention and rejects invalid overrides", async () => {
  const { host, home, root, cli } = await fixture();
  const config = join(root, "settings/config.json");
  const store = storage(home, config);
  expect((await cli(["config", "show", "--config", config])).exit).toBe(2);
  expect((await cli(["config", "init", "--config", config])).exit).toBe(0);
  expect((await fs.stat(config)).mode & 0o777).toBe(0o600);
  await expect(store.init()).rejects.toThrow();
  expect((await store.config()).historyRetention).toBe(100);
  for (const i of [1, 2])
    await store.append(
      {
        schemaVersion: 1,
        cancelled: false,
        timestamp: new Date(host.now() + i).toISOString(),
        planId: String(i),
        actions: [],
        metrics: [],
      },
      1,
    );
  expect((await store.history()).map((h) => h.planId)).toEqual(["2"]);
  await fs.writeFile(config, "{}");
  await expect(store.config()).rejects.toThrow();
  const link = join(root, "redirect");
  await fs.symlink(home, link);
  await expect(store.save(join(link, "test.json"), {})).rejects.toThrow();
});
