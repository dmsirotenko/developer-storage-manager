import { createHash } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import type { Context, Entry, Files, Volume } from "../types/index.js";
import { bytes, errorCode, pathKey, validPath, within } from "../utils/common.js";

export const files: Files = {
  async stat(p) {
    const s = await fs.lstat(p, { bigint: true });
    return {
      dev: String(s.dev),
      ino: String(s.ino),
      kind: s.isDirectory()
        ? "dir"
        : s.isFile()
          ? "file"
          : s.isSymbolicLink()
            ? "link"
            : s.isSocket()
              ? "socket"
              : "other",
      size: Number(s.size),
      blocks: Number(s.blocks),
      modified: Number(s.mtimeMs),
      stamp: [s.ctimeNs, s.mtimeNs, s.mode, s.uid, s.size, s.nlink].join(":"),
      links: Number(s.nlink),
      uid: Number(s.uid),
      mode: Number(s.mode),
    };
  },
  list: async (p) => (await fs.readdir(p)).sort(),
  real: fs.realpath,
  link: (p) => fs.readlink(p),
  async read(p, max = 4 * 1024 * 1024) {
    const f = await fs.open(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const s = await f.stat();
      if (!s.isFile() || s.size > max) throw Error("Not a bounded regular file");
      const data = Buffer.alloc(s.size);
      let offset = 0;
      while (offset < s.size) {
        const { bytesRead } = await f.read(data, offset, s.size - offset, null);
        if (!bytesRead) throw Error("File changed");
        offset += bytesRead;
      }
      return data;
    } finally {
      await f.close();
    }
  },
  unlink: fs.unlink,
  rmdir: fs.rmdir,
};
export function excluded(ctx: Context, p: string) {
  return ctx.config.excludedPaths.some((root) => within(pathKey(root), pathKey(p)));
}
export function inScope(ctx: Context, v: Volume) {
  const s = ctx.scope.volume;
  return s ? [v.id, v.device, v.mount].includes(s) : v.internal === true;
}
export function volumeAt(ctx: Context, s: Entry) {
  return ctx.disks.volumes.find((v) => v.dev === s.dev && inScope(ctx, v));
}
export function components(p: string) {
  if (!validPath(p)) throw Error("Invalid path");
  let current = "";
  return p
    .slice(1)
    .split("/")
    .map((part) => {
      current += `/${part}`;
      return current;
    });
}
// Stop at the first link. Even a read through an intermediate link could leave the scope.
export async function locate(fs: Files, p: string) {
  for (const path of components(p)) {
    const entry = await fs.stat(path);
    if (entry.kind === "link" || path === p) return { entry, path };
    if (entry.kind !== "dir") return;
  }
}
export const identity = (e: Entry) => `${e.dev}:${e.ino}`;
function denied(code: string) {
  return code === "EACCES" || code === "EPERM";
}
export function trashAccessGap(ctx: Context, path: string, issues: string[]) {
  if (path === join(ctx.host.home, ".Trash") && issues.some(denied))
    return "macOS denied access to Trash (~/.Trash). Its size could not be fully measured.";
}

export type Manifest = Map<string, Entry>;
export async function measure(
  ctx: Context,
  root: string,
  initial: Entry,
  options: {
    capture?: boolean;
    reject?: (path: string) => boolean;
    large?: (path: string, size: number) => void;
    link?: (path: string, target: string) => void;
  } = {},
) {
  const { fs, signal } = ctx.host;
  const seen = new Set<string>();
  const manifest: Manifest = new Map();
  const digest = createHash("sha256");
  let allocated = 0,
    logical = 0,
    unavailable = false,
    partial = false,
    unsafe = false;
  const issues = new Set<string>();
  function gap(why: string) {
    partial = true;
    issues.add(why);
  }
  async function visit(p: string, e: Entry): Promise<void> {
    signal.throwIfAborted();
    if (e.dev !== initial.dev) {
      gap("mount boundary");
      return;
    }
    if (options.reject?.(p)) unsafe = true;
    if (options.capture) manifest.set(p, e);
    digest.update(JSON.stringify([p, identity(e), e.stamp]));
    if (e.kind === "link") {
      unsafe = true;
      if (options.link) options.link(p, await fs.link(p));
      return;
    }
    if (e.kind === "other" || e.kind === "socket") {
      unsafe = true;
      return;
    }
    if (e.links > 1 && e.kind === "file") {
      unsafe = true;
      if (seen.has(identity(e))) return;
      seen.add(identity(e));
    }
    if (e.uid !== ctx.host.uid || (e.mode & 0o002) !== 0) unsafe = true;
    allocated += e.blocks * 512;
    logical += e.size;
    if (e.kind === "file") {
      if (e.size >= ctx.config.thresholds.largeFileBytes) options.large?.(p, e.size);
      return;
    }
    if ((await fs.real(p)) !== p) {
      gap("redirected path");
      return;
    }
    const check = await fs.stat(p);
    if (check.kind !== "dir" || identity(check) !== identity(e)) {
      gap("directory replaced");
      return;
    }
    const names = await fs.list(p);
    for (const name of names) {
      const child = join(p, name);
      if (excluded(ctx, child)) {
        gap("excluded subtree");
        continue;
      }
      try {
        await visit(child, await fs.stat(child));
      } catch (err) {
        signal.throwIfAborted();
        gap(errorCode(err));
      }
    }
    if ((await fs.stat(p)).stamp !== e.stamp) gap("directory changed");
  }
  try {
    await visit(root, initial);
  } catch (err) {
    signal.throwIfAborted();
    // A denied root listing reveals only the directory inode, not a useful size.
    unavailable = denied(errorCode(err));
    gap(errorCode(err));
  }
  if (bytes(allocated) === null || bytes(logical) === null) gap("size outside safe integer range");
  return {
    allocated: unavailable || (partial && allocated === 0) ? null : bytes(allocated),
    logical: unavailable || (partial && logical === 0) ? null : bytes(logical),
    partial,
    unsafe,
    issues: [...issues],
    digest: digest.digest("hex"),
    manifest,
  };
}
