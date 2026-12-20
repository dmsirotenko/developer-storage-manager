import { join } from "node:path";
import { excluded, locate, measure, trashAccessGap, volumeAt } from "../core/filesystem.js";
import type { Context } from "../types/index.js";
import { errorCode, pool, unique, validPath } from "../utils/common.js";

export async function stats(ctx: Context, verbose: boolean) {
  const { host, config, scope, disks } = ctx;
  const coverage = [...disks.coverage];
  const inventory: {
    path: string;
    volumeId: string;
    allocatedBytes: number | null;
    logicalBytes: number | null;
    status: string;
  }[] = [];
  const links: { path: string; target: string; allocatedBytes: 0 }[] = [];
  const largeFiles: { path: string; logicalBytes: number; volumeId: string }[] = [];
  if (verbose) {
    const roots = unique(
      [
        "",
        "Library",
        "Library/Caches",
        "Library/Application Support",
        "Library/Containers",
        "Library/Group Containers",
        "Library/Logs",
      ]
        .map((s) => join(host.home, s))
        .concat(
          ["/Applications", "/opt/homebrew", "/usr/local/Homebrew"],
          config.additionalApplicationRoots,
          scope.includeProjects ? config.projectRoots : [],
        ),
    );
    const reported = new Set<string>();
    for (const root of roots) {
      if (!validPath(root) || excluded(ctx, root)) continue;
      try {
        const found = await locate(host.fs, root);
        if (!found || !volumeAt(ctx, found.entry)) continue;
        const volume = volumeAt(ctx, found.entry);
        if (!volume) continue;
        const link = (path: string, target: string) => {
          if (!reported.has(path)) links.push({ path, target, allocatedBytes: 0 });
          reported.add(path);
        };
        if (found.entry.kind === "link") {
          link(found.path, await host.fs.link(found.path));
          continue;
        }
        if (found.entry.kind !== "dir") continue;
        await pool(await host.fs.list(root), config.concurrency, async (name) => {
          const path = join(root, name);
          if (excluded(ctx, path)) return;
          try {
            const s = await host.fs.stat(path);
            if (s.dev !== volume.dev) return;
            const m = await measure(ctx, path, s, {
              link,
              large: (p, logicalBytes) => {
                if (!reported.has(p))
                  largeFiles.push({ path: p, logicalBytes, volumeId: volume.id });
                reported.add(p);
              },
            });
            if (m.partial)
              coverage.push(
                trashAccessGap(ctx, path, m.issues) ??
                  `Incomplete ${path} (${m.issues.join(", ")})`,
              );
            inventory.push({
              path,
              volumeId: volume.id,
              allocatedBytes: m.allocated,
              logicalBytes: m.logical,
              status: m.partial ? "partial" : "complete",
            });
          } catch (e) {
            host.signal.throwIfAborted();
            coverage.push(trashAccessGap(ctx, path, [errorCode(e)]) ?? `Unable to measure ${path}`);
          }
        });
      } catch (e) {
        host.signal.throwIfAborted();
        if (errorCode(e) !== "ENOENT") coverage.push(`Unable to inventory ${root}`);
      }
    }
  }
  return {
    ...disks,
    coverage: unique(coverage),
    inventory: inventory.sort((a, b) => (b.allocatedBytes ?? -1) - (a.allocatedBytes ?? -1)),
    links,
    largeFiles,
  };
}
