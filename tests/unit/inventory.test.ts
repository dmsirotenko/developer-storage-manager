import * as fs from "node:fs/promises";
import { join } from "node:path";
import { build } from "plist";
import { expect, it } from "vitest";
import { checkActivity } from "../../src/core/process.js";
import { registry } from "../../src/core/registry.js";
import { scan } from "../../src/core/scanner.js";
import { android } from "../../src/providers/mobile.js";
import { system } from "../../src/providers/system.js";
import { fixture } from "../fixtures/host.js";

it("attributes SDK and AVD links only on explicitly selected external storage", async () => {
  const { host, ctx, dir, root, path, disks } = await fixture();
  const mount = join(root, "External Drive");
  await dir("Library/Android");
  await dir(".android");
  for (const [name, source] of [
    ["SDK", "Library/Android/SDK"],
    ["AVD", ".android/avd"],
  ] as const) {
    const dest = join(mount, name);
    await fs.mkdir(dest, { recursive: true });
    await fs.writeFile(join(dest, "image"), "fixture");
    await fs.symlink(dest, path(source));
  }
  const stat = host.fs.stat;
  host.fs.stat = async (p) =>
    p.startsWith(mount) ? { ...(await stat(p)), dev: "external-dev" } : stat(p);
  const source = disks.volumes[0];
  if (!source) throw Error();
  disks.volumes.push({
    ...source,
    internal: false,
    dev: "external-dev",
    mount,
    device: "disk7s1",
    containerId: "other",
    id: "external",
  });
  const internal = await scan(ctx, [android]);
  expect(internal.candidates).toHaveLength(2);
  expect(
    internal.candidates.every((c) => c.allocatedBytes === 0 && c.volumeId === "internal"),
  ).toBe(true);
  ctx.scope.volume = mount;
  const external = await scan(ctx, [android]);
  expect(external.candidates).toHaveLength(2);
  expect(
    external.candidates.every(
      (c) => c.volumeId === "external" && c.risk === "protected" && c.allocatedBytes,
    ),
  ).toBe(true);
  expect((await fs.lstat(path(".android/avd"))).isSymbolicLink()).toBe(true);
});
it("restricts Electron and Chrome to named cache locations and preserves state", async () => {
  const { write, ctx } = await fixture();
  for (const p of [
    "Application Support/Notion/Cache/index",
    "Application Support/Notion/Local Storage/Cache/content",
    "Application Support/Figma/GPUCache/Sessions/state",
    "Caches/Google/Chrome/Default/Cache/content",
    "Caches/Google/Chrome Canary/Profile 2/Code Cache/data",
    "Caches/Google/Chrome/Default/IndexedDB/data",
    "Caches/Unknown/Cache/file",
  ])
    await write(`Library/${p}`);
  ctx.scope.category = "applications";
  const data = await scan(ctx, registry);
  expect(data.selections.size).toBe(3);
  expect(data.candidates.every((c) => !c.path.includes("Unknown"))).toBe(true);
  ctx.host.activity = async () => "running";
  expect((await scan(ctx, registry)).selections.size).toBe(0);
});
it("attributes Chromium helpers to their app and keeps ambiguous helpers blocked", async () => {
  const { ctx, write, host } = await fixture();
  for (const root of [
    "Application Support/Notion",
    "Application Support/Code",
    "Caches/Google/Chrome/Default",
  ])
    await write(`Library/${root}/Cache/item`);
  ctx.scope.providers = ["electron", "chrome", "vscode"];
  let commands = "";
  let open = false;
  host.activity = checkActivity(async (bin) =>
    bin === "/bin/ps"
      ? { out: commands, code: 0, warning: false }
      : { out: open ? "p123" : "", code: open ? 0 : 1, warning: false },
  );
  async function blocked(ps: string, reason = "running") {
    commands = ps;
    const { candidates, blockers } = await scan(ctx, registry);
    const caches = candidates.filter((c) => c.risk === "safe");
    expect(caches).toHaveLength(3);
    const denied = caches.filter((c) => c.readiness === "blocked");
    expect(denied.every((c) => c.reason.includes(reason))).toBe(true);
    expect(denied.every((c) => blockers.get(c.id)?.includes(reason))).toBe(true);
    expect(blockers.size).toBe(denied.length);
    return denied.map((c) => c.providerId).sort();
  }
  const helper = "Contents/Frameworks/Electron Framework.framework/Helpers/chrome_crashpad_handler";
  expect(
    await blocked(`/Applications/Visual Studio Code.app/${helper}\n/Notion/test\nCodexBar`),
  ).toEqual(["vscode"]);
  expect(await blocked(`/Applications/Notion.app/${helper}`)).toEqual(["electron"]);
  expect(await blocked("Google Chrome Canary Helper (GPU)\nNotion Helper (Renderer)")).toEqual([
    "chrome",
    "electron",
  ]);
  expect(await blocked("Electron")).toEqual(["electron", "vscode"]);
  expect(await blocked("ShipIt")).toEqual(["electron", "vscode"]);
  expect(await blocked("Code - Insiders Helper (Plugin)")).toEqual(["vscode"]);
  expect(await blocked("", "Could not verify")).toHaveLength(3);
  open = true;
  expect(await blocked("other", "still open")).toHaveLength(3);
});
it("measures the actual Bruno and TypeScript entries once on case-insensitive volumes", async () => {
  const { write, host, ctx, path } = await fixture();
  for (const name of ["Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache"])
    await write(`Library/Application Support/bruno/${name}/index`);
  await write("Library/Logs/bruno/app.log");
  await write("Library/Caches/typescript/index");
  const { stat, real } = host.fs;
  const canonical = (p: string) =>
    p.replace("/Bruno", "/bruno").replace("/TypeScript", "/typescript");
  host.fs.stat = (p) => stat(canonical(p));
  host.fs.real = (p) => real(canonical(p));
  ctx.scope.providers = ["electron", "logs", "misc"];
  const data = await scan(ctx, registry);
  expect(data.providerResults.flatMap((p) => p.errors)).toEqual([]);
  expect(data.candidates.filter((c) => /typescript/i.test(c.path)).map((c) => c.path)).toEqual([
    path("Library/Caches/typescript"),
  ]);
  expect(data.candidates.filter((c) => c.path.includes("/bruno"))).toHaveLength(7);
  expect(data.selections.size).toBe(5);
  host.fs.real = async (p) => (p.endsWith("/bruno") ? path("elsewhere") : real(p));
  const redirected = await scan(ctx, registry);
  expect(redirected.providerResults.flatMap((p) => p.errors).join(" ")).toContain(
    "redirected path",
  );
  expect(redirected.selections.size).toBe(0);
});
it("keeps archives, Pub global state and simulators report-only", async () => {
  const { write, ctx } = await fixture();
  const derived = `Library/Developer/Xcode/DerivedData/Example-${"a".repeat(28)}`;
  for (const p of [
    `${derived}/info.plist`,
    `${derived}/Index.noindex/index`,
    `${derived}/Build/Products/binary`,
    "Library/Developer/Xcode/Archives/private",
    "Library/Developer/CoreSimulator/devices",
    ".pub-cache/global_packages/bin",
    "Library/Caches/CocoaPods/download",
  ])
    await write(p);
  ctx.scope.providers = ["xcode", "pub", "cocoapods"];
  const data = await scan(ctx, registry);
  expect(data.selections.size).toBe(1);
  expect(data.candidates.filter((c) => c.risk === "review").map((c) => c.label)).toEqual([
    expect.stringContaining("Index.noindex"),
  ]);
});
it("reports snapshots separately without exposing names or adding to estimates", async () => {
  const { host, ctx } = await fixture();
  host.run = async (_, args) => {
    expect(args).toEqual(["apfs", "listSnapshots", "-plist", "disk2s1"]);
    return { code: 0, out: build({ Snapshots: [{ SnapshotName: "sensitive" }] }), warning: false };
  };
  const volume = ctx.disks.volumes[0];
  if (!volume) throw Error();
  ctx.disks.volumes.push({
    ...volume,
    device: "disk2s2",
    id: "extra",
    mount: null,
    roles: ["Data", "Recovery"],
  });
  const data = await scan(ctx, [system]);
  const notes = data.providerResults[0]?.details.join(" ");
  expect(notes).toContain("Data (disk2s1, disk2s2)");
  expect(notes).toContain("Recovery (disk2s2)");
  expect(notes).not.toContain(volume.containerId);
  expect(data.providerResults[0]?.details.join(" ")).toContain("1 APFS snapshots");
  expect(JSON.stringify(data)).not.toContain("sensitive");
  expect(data.selections.size).toBe(0);
});
