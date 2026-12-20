import { basename, dirname, relative } from "node:path";
import type { Context, Entry, Rule, Selection, Volume } from "../types/index.js";
import { overlaps, pathKey, validPath, within } from "../utils/common.js";
import { components, excluded, identity, inScope, type Manifest } from "./filesystem.js";

export const electronApps = ["Notion", "Figma", "Bruno", "bruno", "Spotify", "Steam", "Codex"];
const chrome =
  /^Library\/Caches\/Google\/Chrome(?: Canary)?\/(?:Default|Profile \d+)\/(Cache|Code Cache|GPUCache|Media Cache)$/;
const code =
  /^Library\/Application Support\/Code(?: - Insiders)?\/(Cache|Code Cache|GPUCache|CachedData|CachedExtensionVSIXs)$/;
const electron =
  /^Library\/(Caches|Application Support)\/([^/]+)\/(Cache|Code Cache|GPUCache|DawnGraphiteCache|DawnWebGPUCache)$/;
export const ideVersion =
  /^(AndroidStudio(?:Preview)?|IntelliJIdea|IdeaIC|DataGrip|WebStorm|GoLand|PyCharm(?:CE)?|CLion|Rider|PhpStorm|RubyMine|RustRover|Aqua|DataSpell)\d{4}\.\d+(?:\.\d+)?$/;
export const rotatedLog = /^daemon-\d+\.out\.log\.\d+(?:\.gz)?$/;
const extension =
  /^\.vscode(?:-insiders)?\/extensions\/[a-z0-9_-]+\.[a-z0-9_-]+-\d+\.\d+\.\d+[a-z0-9.+-]*$/i;

export function protectedPath(ctx: Context, p: string) {
  const home = ctx.host.home;
  if (
    !validPath(p) ||
    within(pathKey(p), pathKey(home)) ||
    ["/System", "/private/var", "/Library", "/opt/homebrew/Cellar", "/usr/local/Cellar"].some((x) =>
      within(pathKey(x), pathKey(p)),
    )
  )
    return true;
  const key = pathKey(relative(home, p));
  if (
    [
      "library",
      "library/application support",
      "library/caches",
      ".gradle",
      ".android",
      ".npm",
    ].includes(key)
  )
    return true;
  return [
    ".ssh",
    ".codex",
    ".claude",
    ".docker",
    ".android",
    "library/keychains",
    "library/preferences",
    "library/mobile documents",
    "library/containers",
    "library/group containers",
    "library/developer/xcode/archives",
  ].some((part) => within(part, key));
}
export function allowed(ctx: Context, provider: string, p: string, rule: Rule) {
  const home = ctx.host.home;
  const rel = relative(home, p);
  if (protectedPath(ctx, p) || ctx.config.excludedPaths.some((x) => overlaps(p, x))) return false;
  if (rule.kind !== "remove") {
    if (rule.risk !== "review") return false;
    if (provider === "npm" && rule.kind.startsWith("npm-")) return rel === ".npm/_cacache";
    if (provider === "homebrew" && rule.kind.startsWith("brew-"))
      return rel === "Library/Caches/Homebrew";
    return (
      provider === "docker" &&
      rule.kind.startsWith("docker-") &&
      rel === "Library/Application Support/Docker Desktop"
    );
  }
  if (!rule.processes) return false;
  if (provider === "dart") return rel === ".dartServer/.analysis-driver";
  if (provider === "vscode" && code.test(rel)) return true;
  if (provider === "chrome") return chrome.test(rel);
  if (provider === "electron") return electronApps.includes(electron.exec(rel)?.[2] ?? "");
  if (provider === "gradle")
    return /^\.gradle\/daemon\/\d+(?:\.\d+){1,2}\/[^/]+$/.test(rel) && rotatedLog.test(basename(p));
  if (rule.risk !== "review") return false;
  switch (provider) {
    case "vscode":
      return extension.test(rel);
    case "jetbrains":
      return (
        /^Library\/Caches\/(Google|JetBrains)\/[^/]+\/(caches|index|indices)$/.test(rel) &&
        ideVersion.test(basename(dirname(p)))
      );
    case "swiftpm":
      return rel === "Library/Caches/org.swift.swiftpm/manifests";
    case "xcode":
      return /^Library\/Developer\/Xcode\/DerivedData\/[^/]+-[a-z]{28}\/(Build\/Intermediates.noindex|Index.noindex)$/.test(
        rel,
      );
    case "projects":
      return (
        ctx.scope.includeProjects &&
        ctx.config.projectRoots.some((root) => within(root, dirname(p))) &&
        [".pytest_cache", "__pycache__"].includes(basename(p))
      );
    default:
      return false;
  }
}

export async function safeLocation(ctx: Context, path: string, v: Volume, file = false) {
  const { fs } = ctx.host;
  if (
    !v.verified ||
    !v.mount ||
    !v.dev ||
    !inScope(ctx, v) ||
    path === v.mount ||
    excluded(ctx, path) ||
    !validPath(path)
  )
    return false;
  if (v.mount !== "/System/Volumes/Data" && !within(v.mount, path)) return false;
  if (ctx.disks.volumes.some((other) => other.mount === path)) return false;
  let onVolume = false;
  for (const p of components(path)) {
    const s = await fs.stat(p);
    if (s.kind !== (p === path && file ? "file" : "dir")) return false;
    if (onVolume && s.dev !== v.dev) return false;
    if (s.dev === v.dev) onVolume = true;
    if ((s.mode & 0o002) !== 0 && !(s.mode & 0o1000)) return false;
  }
  return onVolume && (await fs.real(path)) === path;
}

export function sameVolume(a: Volume, b: Volume) {
  return (
    a.verified &&
    b.verified &&
    a.id === b.id &&
    a.mount === b.mount &&
    a.device === b.device &&
    a.dev === b.dev &&
    a.containerId === b.containerId &&
    a.internal === b.internal
  );
}
export async function preconditions(
  ctx: Context,
  provider: string,
  path: string,
  rule: Rule,
  v: Volume,
  entry: Entry,
) {
  if (rule.blocked) return rule.blocked;
  if (
    !allowed(ctx, provider, path, rule) ||
    !(await safeLocation(ctx, path, v, provider === "gradle"))
  )
    return "Path, permissions or volume identity not verified";
  for (const other of rule.related ?? []) {
    if (
      !validPath(other) ||
      ctx.config.excludedPaths.some((x) => overlaps(x, other)) ||
      !(await safeLocation(ctx, other, v, provider === "docker"))
    )
      return "Related tool scope not verified";
  }
  if (rule.processes) {
    const activity = await ctx.host.activity(rule.processes, path, entry.kind === "file");
    if (activity === "running") return "Related application or tool is running";
    if (activity === "open") return "Files are still open";
    if (activity !== "idle") return "Could not verify shutdown and open files";
  }
  return;
}

const sensitive =
  /^(?:\.git|\.hg|\.svn|\.ssh|\.env(?:\..*)?|\.npmrc|\.netrc|\.codex|\.claude|credentials|auth\.json|gradle\.properties|keychains?|LocalHistory|Backups|Sessions?|Local Storage|IndexedDB|Session Storage|Service Worker|WebStorage|Cookies|Preferences|User|workspaceStorage|globalStorage|.*\.(?:alias|webloc|db|sqlite3?|keychain|pem|p12|kdbx|docx?|xlsx?|pdf|pages|numbers|key|bak))$/i;
export function unexpected(p: string, provider: string, reviewedExtension = false) {
  const name = basename(p);
  return (
    !validPath(p) ||
    sensitive.test(name) ||
    (!(provider === "vscode" && reviewedExtension) &&
      /\.(?:py|ts|tsx|js|dart|rs|java|kt|swift|go|sh|c|cpp|hpp|rb|php)$/i.test(name))
  );
}

// A manifest is captured from a fresh measurement. Validate ancestors and leaf inode again
// for each unlink. Directory timestamps change as their children are removed.
export async function removeTree(
  ctx: Context,
  selection: Selection,
  manifest: Manifest,
  changed: () => void,
) {
  const { fs, signal } = ctx.host;
  const root = selection.candidate.path;
  if (
    !manifest.has(root) ||
    selection.rule.kind !== "remove" ||
    !allowed(ctx, selection.provider.id, root, selection.rule)
  )
    throw Error("Invalid removal scope");
  const modified = new Set<string>();
  const initial = manifest.get(root);
  if (!initial || initial.dev !== selection.volume.dev) throw Error("Unexpected volume");
  for (const [path, expected] of [...manifest].reverse()) {
    signal.throwIfAborted();
    if (!within(root, path) || excluded(ctx, path) || !["file", "dir"].includes(expected.kind))
      throw Error("Unexpected entry");
    for (const part of components(path)) {
      const actual = await fs.stat(part);
      const before = manifest.get(part);
      if (
        (part !== path && actual.kind !== "dir") ||
        (before &&
          (identity(before) !== identity(actual) ||
            before.kind !== actual.kind ||
            before.uid !== actual.uid ||
            before.mode !== actual.mode ||
            (!modified.has(part) && actual.stamp !== before.stamp)))
      )
        throw Error("Tree changed");
    }
    if ((await fs.real(path)) !== path) throw Error("Redirected path");
    signal.throwIfAborted();
    if (expected.kind === "dir") await fs.rmdir(path);
    else await fs.unlink(path);
    modified.add(dirname(path));
    changed();
  }
}
