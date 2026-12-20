import { build, buildBinary } from "plist";
import { expect, it, vi } from "vitest";
import { registry } from "../../src/core/registry.js";
import { scan } from "../../src/core/scanner.js";
import { olderRelease } from "../../src/providers/jetbrains.js";
import { vscode } from "../../src/providers/vscode.js";
import { parsePlist } from "../../src/utils/plist.js";
import { fixture } from "../fixtures/host.js";

async function historical() {
  const f = await fixture();
  const { host, write } = f;
  const sizes = new Map<string, number>();
  const meta: Record<string, boolean> = {};
  for (let i = 1; i <= 9; i++) {
    const tag = `openai.chatgpt-1.0.${i}`;
    const dir = `.vscode/extensions/${tag}`;
    await write(
      `${dir}/package.json`,
      JSON.stringify({ name: "chatgpt", publisher: "openai", version: `1.0.${i}` }),
    );
    sizes.set(await write(`${dir}/binary`), 1.1);
    if (i < 9) meta[tag] = true;
  }
  await write(".vscode/extensions/.obsolete", JSON.stringify(meta));
  await write(
    ".vscode/extensions/extensions.json",
    JSON.stringify([{ identifier: { id: "openai.chatgpt" }, version: "1.0.9" }]),
  );
  sizes.set(await write(".dartServer/.analysis-driver/.hidden"), 3.3);
  const ide = "Library/Caches/Google/AndroidStudio";
  sizes.set(await write(`${ide}2024.2/caches/index.bin`), 6.9);
  await write(`${ide}2024.2/LocalHistory/state`);
  await write(`${ide}2025.1/caches/index.bin`);
  await write(
    "Applications/Android Studio.app/Contents/Info.plist",
    build({
      CFBundleIdentifier: "com.google.android.studio",
      JVMOptions: { Properties: { "idea.paths.selector": "AndroidStudio2025.1" } },
    }),
  );
  const stat = host.fs.stat;
  const list = host.fs.list;
  host.fs.list = async (p) => (p === "/Applications" ? [] : list(p));
  host.fs.stat = async (path) => {
    const s = await stat(
      path === "/Applications"
        ? f.path("Applications")
        : path.replace(/^\/Applications\//, `${f.path("Applications/")}/`),
    );
    const size = sizes.get(path);
    return size ? { ...s, blocks: Math.round((size * 1024 ** 3) / 512) } : s;
  };
  return f;
}
it("reproduces historic estimates while preserving active versions, history and unrelated hidden data", async () => {
  const { ctx } = await historical();
  ctx.scope.providers = ["dart", "vscode", "jetbrains"];
  const data = await scan(ctx, registry);
  const eligible = [...data.selections.values()].map((s) => s.candidate);
  const codex = eligible.filter((c) => c.providerId === "vscode");
  expect(codex).toHaveLength(8);
  expect(codex.reduce((a, b) => a + (b.estimatedReclaimableBytes ?? 0), 0) / 1024 ** 3).toBeCloseTo(
    8.8,
    1,
  );
  expect(data.candidates.find((c) => c.label.includes("1.0.9"))?.risk).toBe("protected");
  expect(data.candidates.find((c) => c.path.endsWith("LocalHistory"))?.risk).toBe("protected");
  expect(
    eligible.find((c) => c.providerId === "jetbrains")?.estimatedReclaimableBytes,
  ).toBeGreaterThan(6.8 * 1024 ** 3);
  expect(eligible.find((c) => c.providerId === "dart")).toMatchObject({
    risk: "safe",
    recommended: true,
  });
});
it("accepts padded XML and binary plists but blocks malformed app metadata without stderr", async () => {
  const { ctx, write } = await historical();
  ctx.scope.providers = ["jetbrains"];
  const bundle = { CFBundleIdentifier: "org.example.unrelated" };
  const xml = build(bundle);
  const target = "Applications/Example.app/Contents/Info.plist";
  const errors = vi.spyOn(console, "error");
  const warnings = vi.spyOn(console, "warn");
  try {
    await write(target, `${xml}\n\0\0`);
    expect((await scan(ctx, registry)).selections.size).toBe(1);
    expect(parsePlist(Buffer.from(buildBinary(bundle)))).toEqual(bundle);
    for (const suffix of ["extra", "\0extra", "<plist/>"]) {
      await write(target, xml + suffix);
      expect((await scan(ctx, registry)).selections.size).toBe(0);
    }
    expect(errors).not.toHaveBeenCalled();
    expect(warnings).not.toHaveBeenCalled();
  } finally {
    errors.mockRestore();
    warnings.mockRestore();
  }
});
it("respects active profiles and blocks unknown coverage", async () => {
  const { ctx, write } = await historical();
  const p = "Library/Application Support/Code/User/profiles/custom/extensions.json";
  await write(p, JSON.stringify([{ identifier: { id: "openai.chatgpt" }, version: "1.0.2" }]));
  expect((await scan(ctx, [vscode])).selections.size).toBe(7);
  await write(p, "invalid");
  expect((await scan(ctx, [vscode])).selections.size).toBe(0);
});
it("uses numeric release series and separates channels", () => {
  expect(olderRelease("AndroidStudio2025.9", ["AndroidStudio2025.10"])).toBe(true);
  expect(olderRelease("AndroidStudio2025.1", ["AndroidStudioPreview2026.1"])).toBe(false);
  expect(olderRelease("DataGrip2024.2", ["DataGrip2024.2", "DataGrip2025.2"])).toBe(false);
});
