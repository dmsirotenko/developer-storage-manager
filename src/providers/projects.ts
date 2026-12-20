import { basename, join } from "node:path";
import { protectedPath } from "../core/safety.js";
import type { Discovery, Provider } from "../types/index.js";
import { day, hash, within } from "../utils/common.js";

const generated = [
  "node_modules",
  ".next",
  ".nuxt",
  ".turbo",
  ".vite",
  ".astro",
  ".dart_tool",
  "build",
  ".gradle",
  "dist",
  "coverage",
  ".pytest_cache",
  "__pycache__",
  "target",
  "Pods",
  "DerivedData",
];
const skip = new Set([
  ...generated,
  ".git",
  ".hg",
  ".svn",
  "vendor",
  ".venv",
  "venv",
  ".idea",
  ".yarn",
  ".pnpm-store",
  ".cache",
  "out",
]);
const manifests = [
  "package.json",
  "pubspec.yaml",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
  "Cargo.toml",
  "pyproject.toml",
];
const locks = [
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "pubspec.lock",
  "gradle.lockfile",
  "Cargo.lock",
  "poetry.lock",
  "uv.lock",
];
const gitFlags = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.untrackedCache=false",
];
async function vcs(ctx: Discovery, root: string, target: string, manifest: string, lock?: string) {
  if (!lock) return "Missing lockfile or reproduction evidence";
  const git = (args: string[]) =>
    ctx.host.run("/usr/bin/git", ["-C", root, ...gitFlags, ...args], {
      readOnly: true,
      env: {
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_NO_LAZY_FETCH: "1",
      },
    });
  const tracked = await git(["ls-files", "-z", "--", target]);
  if (tracked.code || tracked.warning) return "Unknown Git status";
  if (tracked.out) return "Contains tracked files";
  const ignored = await git(["check-ignore", "-q", "--", `${target}/`]);
  if (ignored.code || ignored.warning) return "Not a confirmed ignored output";
  const source = await git(["ls-files", "--error-unmatch", "--", manifest, lock]);
  if (source.code || !source.out) return "Unverified manifest or lockfile";
  const changes = await git([
    "ls-files",
    "--modified",
    "--deleted",
    "--others",
    "--exclude-standard",
    "-z",
    "--",
    target,
    manifest,
    lock,
  ]);
  if (changes.code || changes.warning || changes.out) return "Dirty or unknown generated output";
  return;
}
async function knownPython(ctx: Discovery, path: string) {
  const names = await ctx.list(path);
  if (!names.length) return false;
  if (basename(path) === "__pycache__") {
    for (const name of names) {
      const m = /^([a-zA-Z0-9_]+)\.(?:cpython|pypy)-\d+(?:\.opt-\d+)?\.pyc$/.exec(name);
      if (
        !m ||
        (await ctx.inspect(join(path, name)))?.kind !== "file" ||
        (await ctx.inspect(join(path, "..", `${m[1]}.py`)))?.kind !== "file"
      )
        return false;
    }
    return true;
  }
  if (!names.includes("CACHEDIR.TAG") || !names.includes("v")) return false;
  const expected: Record<string, string[]> = {
    "": ["CACHEDIR.TAG", "README.md", ".gitignore", "v"],
    v: ["cache"],
    "v/cache": ["nodeids", "lastfailed", "stepwise"],
  };
  for (const [dir, allowed] of Object.entries(expected)) {
    for (const name of await ctx.list(join(path, dir))) {
      const child = join(dir, name);
      if (
        !allowed.includes(name) ||
        (await ctx.inspect(join(path, child)))?.kind !== (child in expected ? "dir" : "file")
      )
        return false;
    }
  }
  return true;
}
async function project(ctx: Discovery, root: string, names: string[]) {
  const outputs = new Map<string, [string, string, string | undefined]>();
  const manifest = manifests.find((n) => names.includes(n));
  if (!manifest) return;
  for (const file of manifests) {
    if (!names.includes(file) || (await ctx.inspect(join(root, file)))?.kind !== "file") continue;
    let items: string[] = [],
      restore = "Rebuild with the project toolchain.";
    let lock = locks.find((n) => names.includes(n));
    if (file === "package.json") {
      items = ["node_modules", ".next", ".nuxt", ".turbo", ".vite", ".astro", "coverage"];
      lock = locks.slice(0, 3).find((n) => names.includes(n));
      restore =
        lock === "package-lock.json"
          ? "Restore with npm ci."
          : lock === "yarn.lock"
            ? "Restore with yarn install."
            : lock
              ? "Restore with pnpm install."
              : "Restore dependencies and rebuild.";
    } else if (file === "pubspec.yaml") {
      items = [".dart_tool", "coverage"];
      if (names.includes("android") || names.includes("ios") || names.includes(".metadata"))
        items.push("build", "android/.gradle");
      restore = "Run flutter pub get and rebuild.";
    } else if (file === "pyproject.toml") {
      items = [".pytest_cache", "__pycache__"];
      lock = ["poetry.lock", "uv.lock"].find((n) => names.includes(n));
      restore = "Run Python or pytest to regenerate.";
    } else if (file === "Cargo.toml") items = ["target"];
    else items = [".gradle", "build"];
    if (names.includes("dist") && ["package.json", "pyproject.toml"].includes(file)) {
      const entries = await ctx.list(join(root, "dist"));
      if (entries.some((n) => /\.(js|mjs|whl|tar\.gz|map)$/.test(n))) items.push("dist");
    }
    for (const item of items) outputs.set(item, [file, restore, lock]);
  }
  for (const [name, [file, restore, lock]] of outputs) {
    const path = join(root, name);
    const entry = await ctx.inspect(path);
    if (entry?.kind !== "dir") continue;
    const source = await ctx.inspect(join(root, file));
    const proof = lock ? await ctx.inspect(join(root, lock)) : undefined;
    const problem = await vcs(ctx, root, name, file, proof?.kind === "file" ? lock : undefined);
    const python = [".pytest_cache", "__pycache__"].includes(name);
    const recognized = python && (await knownPython(ctx, path));
    const blocked =
      problem ?? (!recognized ? "Output may contain user edits or custom files" : undefined);
    const stale = ctx.host.now() - entry.modified >= ctx.config.thresholds.staleProjectDays * day;
    await ctx.add(path, {
      label: `${basename(root)} / ${name}`,
      reason:
        (stale
          ? "Older project output. Age alone does not establish disuse. "
          : "Project output. ") + restore,
      effect: `Permanent removal. ${restore}`,
      rule: {
        kind: "remove",
        risk: "review",
        blocked,
        processes: /python|pytest|code helper|pycharm|cursor|java|flutter|dart|gradle|cargo|xcode/i,
        evidence: hash(source?.stamp, proof?.stamp),
      },
    });
  }
}
export const projects: Provider = {
  id: "projects",
  category: "projects",
  description: "Opt-in project artifacts. Review restricted to proven ignored Python caches.",
  async scan(ctx) {
    const visited = new Set<string>();
    async function walk(path: string, dev: string) {
      ctx.host.signal.throwIfAborted();
      if (visited.has(path) || protectedPath(ctx, path)) return;
      visited.add(path);
      const names = await ctx.list(path);
      await project(ctx, path, names);
      for (const name of names) {
        if (skip.has(name) || name.startsWith(".") || name.endsWith(".app")) continue;
        const child = join(path, name);
        const entry = await ctx.inspect(child);
        if (entry?.kind === "dir" && entry.dev === dev) await walk(child, dev);
      }
    }
    if (!ctx.scope.includeProjects) return;
    for (const root of ctx.config.projectRoots) {
      if (
        protectedPath(ctx, root) ||
        within(root, ctx.host.home) ||
        root.split("/").some((n) => skip.has(n))
      ) {
        ctx.warn("Skipped broad, generated or protected project root");
        continue;
      }
      const entry = await ctx.inspect(root);
      if (entry?.kind === "dir") await walk(root, entry.dev);
    }
  },
};
