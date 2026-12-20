import * as fs from "node:fs/promises";
import { expect, it } from "vitest";
import { checkActivity } from "../../src/core/process.js";
import { scan } from "../../src/core/scanner.js";
import { dockerDesktop } from "../../src/providers/docker.js";
import { gradle } from "../../src/providers/gradle.js";
import { homebrew } from "../../src/providers/homebrew.js";
import { npm, nvm } from "../../src/providers/npm.js";
import { projects } from "../../src/providers/projects.js";
import { fixture } from "../fixtures/host.js";

const ok = (out = "") => ({ code: 0, warning: false, out });

it("probes npm offline without running maintenance and rejects unattended reviews", async () => {
  const { host, write, ctx, path, cli } = await fixture();
  for (const p of ["_cacache/content-v2/package", "_logs/log", "_npx/install"])
    await write(`.npm/${p}`);
  await write(".nvm/versions/node/v24.1.0/bin/node");
  await write(".nvm/alias/default", "24.1.0");
  const calls: string[] = [];
  host.run = async (_bin, args, options) => {
    calls.push(args.join(" "));
    if (!options?.readOnly) return ok();
    return ok(
      args[0] === "config"
        ? path(".npm")
        : args[0] === "cache"
          ? "npm cache clean, npm cache verify"
          : "11.0.0",
    );
  };
  const result = await scan(ctx, [npm, nvm]);
  expect(calls).toEqual(["config get cache", "cache --help", "--version"]);
  expect(result.selections.size).toBe(2);
  expect(result.candidates.some((c) => c.label.includes("default"))).toBe(true);
  const id = [...result.selections.keys()][0] as string;
  expect((await cli(["clean", "--target", id, "--yes", "--apply"], [npm])).exit).toBe(2);
  expect(calls).not.toContain("cache verify");
  await npm.native?.("npm-clean", path(".npm/_cacache"), ctx);
  expect(calls.at(-1)).toBe("cache clean --force");
  let ps = "/opt/pnpm/tools/node\n/opt/npm-check-updates";
  host.activity = checkActivity(async (bin) =>
    bin === "/bin/ps" ? ok(ps) : { code: 1, warning: false, out: "" },
  );
  expect((await scan(ctx, [npm])).selections.size).toBe(2);
  for (ps of ["npm run dev", "npx tsc", "/bin/pnpm", "yarn install", "/bin/npm-cli.js"]) {
    expect((await scan(ctx, [npm])).selections.size).toBe(0);
  }
});
it("uses only Homebrew previews and does not parse localized reclaim estimates", async () => {
  const { host, ctx, dir, path } = await fixture();
  const cache = await dir("Library/Caches/Homebrew");
  await dir("brew/Cellar");
  const stat = host.fs.stat;
  host.fs.stat = (p) =>
    stat(p.startsWith("/opt") ? p.replace(/^\/opt(?:\/homebrew)?/, path("brew")) : p);
  const list = host.fs.list;
  host.fs.list = (p) =>
    list(p.startsWith("/opt") ? p.replace(/^\/opt\/homebrew/, path("brew")) : p);
  const real = host.fs.real;
  host.fs.real = async (p) => (p.startsWith("/opt") ? p : real(p));
  const calls: string[] = [];
  host.run = async (_bin, args, options) => {
    if (!options?.readOnly) throw Error();
    calls.push(args.join(" "));
    return ok(
      args[0] === "--prefix"
        ? "/opt/homebrew"
        : args[0] === "--cache"
          ? cache
          : args.includes("--help")
            ? "--dry-run --prune=all"
            : "Would free 12,3 GB",
    );
  };
  const result = await scan(ctx, [homebrew]);
  expect(calls).toContain("cleanup --dry-run --prune=all");
  expect(calls).toContain("autoremove --dry-run");
  expect(calls).not.toContain("cleanup");
  expect(result.candidates.filter((c) => c.risk === "review")).toHaveLength(2);
  expect(result.candidates.every((c) => c.estimatedReclaimableBytes === null)).toBe(true);
});
it("limits Gradle actions to old rotated inactive logs", async () => {
  const { ctx, write } = await fixture();
  const path = ".gradle/daemon/8.9/daemon-122.out.log";
  await write(path);
  const old = await write(`${path}.1`);
  await fs.utimes(old, 0, 0);
  await write(".gradle/caches/modules-2/modules");
  await write(".gradle/wrapper/dists/gradle-8.9/bin");
  const data = await scan(ctx, [gradle]);
  expect([...data.selections.values()].map((s) => s.candidate.path)).toEqual([old]);
});
it.each(["ssh://production", "tcp://remote:1234", "unix:///tmp/untrusted"])(
  "never connects to %s",
  async (endpoint) => {
    const { host, ctx, dir } = await fixture();
    await dir("Library/Application Support/Docker Desktop");
    const calls: string[] = [];
    host.run = async (_, args) => {
      calls.push(args[0] ?? "");
      return ok(args[1] === "show" ? "desktop-linux" : endpoint);
    };
    const result = await scan(ctx, [dockerDesktop]);
    expect(calls).toEqual(["context", "context"]);
    expect(result.selections.size).toBe(0);
  },
);
it("keeps Docker virtual sizes separate and pins the local endpoint", async () => {
  const { host, ctx, dir, write } = await fixture();
  await dir("Library/Application Support/Docker Desktop");
  await write("Library/Containers/com.docker.docker/Data/vms/0/data/Docker.raw");
  const socket = await write(".docker/run/docker.sock");
  const stat = host.fs.stat;
  host.fs.stat = async (p) => (p === socket ? { ...(await stat(p)), kind: "socket" } : stat(p));
  const calls: string[][] = [];
  host.run = async (_, args, opts) => {
    calls.push(args);
    if (args[0] === "context") return ok(args[1] === "show" ? "desktop-linux" : `unix://${socket}`);
    if (args[2] === "info") return ok("Docker Desktop|abc-123");
    if (args.includes("--help")) return ok("--format --force --filter");
    if (opts?.input === "y\n") return ok("Total reclaimed space");
    return ok(JSON.stringify({ Type: "Images", TotalCount: 3, Active: 2, Size: "22GB" }));
  };
  const data = await scan(ctx, [dockerDesktop]);
  expect(data.selections.size).toBe(2);
  expect(
    data.candidates
      .filter((c) => c.risk === "review")
      .every((c) => c.reason.includes("22GB virtual") && c.estimatedReclaimableBytes === null),
  ).toBe(true);
  expect(calls.every((c) => !c.includes("prune") || c.includes("--help"))).toBe(true);
  expect(await dockerDesktop.native?.("docker-build", "", ctx)).toBe(true);
  expect(calls.at(-1)).toEqual([
    "--host",
    `unix://${socket}`,
    "builder",
    "prune",
    "--filter",
    "until=168h",
  ]);
});
it.each(["tracked", "untracked", "ignored", "unknown"])(
  "requires project opt-in and Git proof for %s outputs",
  async (mode) => {
    const { host, ctx, dir, write } = await fixture();
    const root = await dir("work");
    ctx.config.projectRoots = [root, root];
    for (const p of [
      "pyproject.toml",
      "uv.lock",
      "app.py",
      "__pycache__/app.cpython-313.pyc",
      "package.json",
      "node_modules/pkg/package.json",
      "dist/notes.txt",
      "vendor/pkg/package.json",
      "vendor/pkg/.next/file",
    ])
      await write(`work/${p}`);
    const calls: string[][] = [];
    host.run = async (_, args) => {
      calls.push(args);
      if (mode === "unknown" || (mode === "untracked" && args.includes("check-ignore")))
        return { ...ok(), code: 1 };
      return ok(args.includes("--error-unmatch") ? "uv.lock" : mode === "tracked" ? "tracked" : "");
    };
    expect((await scan(ctx, [projects])).candidates).toHaveLength(0);
    ctx.scope.includeProjects = true;
    const data = await scan(ctx, [projects]);
    expect(data.candidates).toHaveLength(2);
    expect(data.selections.size).toBe(mode === "ignored" ? 1 : 0);
    expect(calls.every((c) => c.includes("ls-files") || c.includes("check-ignore"))).toBe(true);
    ctx.config.excludedPaths = [root];
    expect((await scan(ctx, [projects])).candidates).toHaveLength(0);
  },
);
