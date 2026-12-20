import { join } from "node:path";
import { applicationProcess } from "../core/process.js";
import { electronApps } from "../core/safety.js";
import type { Discovery, Provider } from "../types/index.js";

// Use the actual directory entry. Probing every spelling on case-insensitive
// volumes produces aliases that fail the exact canonical-path safety checks.
async function registeredNames(ctx: Discovery, parent: string, names: string[]) {
  return (await ctx.list(ctx.home("Library", parent))).filter((name) => names.includes(name));
}

const browser = applicationProcess(
  /^(?:(?:Google )?Chrome(?: Canary| Beta| Dev| for Testing)?|Chromium)(?: Helper(?: \([^)]+\))?)?$/i,
  /^chrome_crashpad_handler$/i,
);
function electronProcess(app: string) {
  const aliases =
    app === "Steam"
      ? "Steam|steam_osx|steamwebhelper"
      : app === "Figma"
        ? "Figma|FigmaAgent|figma_agent"
        : app;
  return applicationProcess(
    new RegExp(`^(?:${aliases})(?: Helper| Updater|-updater)?(?: \\([^)]+\\))?$`, "i"),
    /^(?:Electron(?: Helper(?: \([^)]+\))?)?|ShipIt)$/i,
  );
}

export const chrome: Provider = {
  id: "chrome",
  category: "applications",
  description: "Chrome and Canary per-profile HTTP, code, GPU and media caches",
  async scan(ctx) {
    for (const app of ["Chrome", "Chrome Canary"]) {
      const root = ctx.home("Library/Caches/Google", app);
      await ctx.add(root, {
        label: app,
        reason: "Only registered cache directories are disposable. Preserve other profile data.",
      });
      for (const profile of await ctx.list(root)) {
        if (!/^(Default|Profile \d+)$/.test(profile)) continue;
        for (const sub of ["Cache", "Code Cache", "Media Cache", "GPUCache"]) {
          await ctx.add(join(root, profile, sub), {
            label: `${app} ${profile} ${sub}`,
            reason: "Regenerable browser cache",
            effect: "Pages may load more slowly while content is downloaded again.",
            rule: { kind: "remove", risk: "safe", processes: browser },
          });
        }
      }
    }
  },
};
export const electron: Provider = {
  id: "electron",
  category: "applications",
  description: "Known Notion, Figma, Bruno, Spotify, Steam and Codex caches",
  async scan(ctx) {
    for (const parent of ["Caches", "Application Support"]) {
      for (const directory of await registeredNames(ctx, parent, electronApps)) {
        const app = directory === "bruno" ? "Bruno" : directory;
        const root = ctx.home("Library", parent, directory);
        await ctx.add(root, {
          label: `${app} ${parent}`,
          reason: "Preserve user state, sessions, offline data and settings.",
        });
        for (const name of [
          "Cache",
          "Code Cache",
          "GPUCache",
          "DawnGraphiteCache",
          "DawnWebGPUCache",
        ]) {
          await ctx.add(join(root, name), {
            label: `${app} ${name}`,
            reason: "Named regenerable application cache",
            effect: "Application may recompile or download content after restart.",
            rule: {
              kind: "remove",
              risk: "safe",
              processes: electronProcess(app),
            },
          });
        }
      }
    }
    const runtimes = ctx.home(".cache/codex-runtimes");
    await ctx.add(runtimes, {
      label: "Codex runtimes",
      reason: "Runtime installations may be active.",
    });
    for (const name of await ctx.list(runtimes))
      await ctx.add(join(runtimes, name), {
        label: `Codex runtime ${name}`,
        reason: "Preserve installed versions.",
      });
  },
};
export const logs: Provider = {
  id: "logs",
  category: "applications",
  description: "Diagnostic and application logs (inventory)",
  async scan(ctx) {
    await ctx.add(ctx.home("Library/Logs"), {
      label: "User logs",
      reason: "May contain diagnostic history or active logs. Age alone is insufficient.",
    });
    for (const app of await registeredNames(ctx, "Logs", [
      ...electronApps,
      "JetBrains",
      "Google",
      "Homebrew",
    ]))
      await ctx.add(ctx.home("Library/Logs", app), {
        label: `${app} logs`,
        reason: "Rotation and active use unverified.",
      });
  },
};
export const miscellaneous: Provider = {
  id: "misc",
  category: "applications",
  description: "Updater, build caches, wallpapers, Downloads and optional Trash (inventory)",
  async scan(ctx) {
    const typescript = await registeredNames(ctx, "Caches", ["typescript", "TypeScript"]);
    for (const path of [
      "Library/Caches/node-gyp",
      ".cache/node-gyp",
      ...typescript.map((name) => join("Library/Caches", name)),
      "Library/Caches/bruno-updater",
      "Library/Caches/notion-updater",
      "Library/Application Support/com.apple.wallpaper",
      "Downloads",
      ...(ctx.scope.includeTrash ? [".Trash"] : []),
    ]) {
      await ctx.add(ctx.home(path), {
        label: path,
        reason: "Inventory only. Verify ownership and use manually.",
      });
    }
  },
};
