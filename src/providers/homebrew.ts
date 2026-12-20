import { join } from "node:path";
import type { Context, Provider } from "../types/index.js";
import { hash, validPath } from "../utils/common.js";

const bins = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"];
async function locate(ctx: Context) {
  for (const bin of bins) {
    const probe = (args: string[]) => ctx.host.run(bin, args, { readOnly: true });
    const prefix = await probe(["--prefix"]);
    if (prefix.code || !validPath(prefix.out) || join(prefix.out, "bin/brew") !== bin) continue;
    const cache = await probe(["--cache"]);
    if (cache.code || !validPath(cache.out)) continue;
    return { bin, prefix: prefix.out, cache: cache.out, probe };
  }
}
export const homebrew: Provider = {
  id: "homebrew",
  category: "development",
  description: "Cellar, download cache and Homebrew cleanup previews (review)",
  async scan(ctx) {
    const found = await locate(ctx);
    const cache =
      ctx.host.env.HOMEBREW_CACHE ?? found?.cache ?? ctx.home("Library/Caches/Homebrew");
    const cellar = found ? join(found.prefix, "Cellar") : undefined;
    for (const root of cellar ? [cellar] : ["/opt/homebrew/Cellar", "/usr/local/Cellar"])
      await ctx.add(root, {
        label: "Homebrew Cellar",
        reason: "Installed formulae. Never delete manually.",
      });
    if (
      !found ||
      !cellar ||
      cache !== found.cache ||
      !(await ctx.inspect(cellar)) ||
      !(await ctx.inspect(cache))
    ) {
      await ctx.add(cache, {
        label: "Homebrew cache",
        reason: "No verified local Homebrew preview for this location.",
      });
      return;
    }
    const { probe, prefix } = found;
    const help = await probe(["cleanup", "--help"]);
    const auto = await probe(["autoremove", "--help"]);
    if (!auto.code && auto.out.includes("--dry-run")) {
      const preview = await probe(["autoremove", "--dry-run"]);
      if (!preview.code)
        ctx.note(
          preview.out.trim()
            ? "Homebrew autoremove produced a preview. Review it manually with brew autoremove --dry-run."
            : "Homebrew autoremove reported no output.",
        );
    }
    for (const kind of ["brew-clean", "brew-all"] as const) {
      const all = kind === "brew-all";
      const supported =
        !help.code && help.out.includes("--dry-run") && (!all || help.out.includes("--prune"));
      const preview = supported
        ? await probe(["cleanup", "--dry-run", ...(all ? ["--prune=all"] : [])])
        : undefined;
      const blocked =
        !preview || preview.code || preview.warning || !preview.out.trim()
          ? "No verified non-empty Homebrew preview"
          : undefined;
      await ctx.add(cache, {
        label: all ? "brew cleanup --prune=all" : "brew cleanup",
        reason: all
          ? "Prune all eligible downloads and old versions"
          : "Prune old installed versions and stale downloads",
        effect:
          "Permanent. May require rebuilding or reinstalling formulae. Inspect brew cleanup --dry-run first.",
        rule: {
          kind,
          risk: "review",
          processes: /(?:^|\/)brew(?:\.rb)?$|Homebrew\/Library\/Homebrew|ruby/im,
          related: [prefix, cellar],
          evidence: hash(preview?.out, prefix),
          blocked,
        },
      });
    }
  },
  async native(kind, path, ctx) {
    if (kind !== "brew-clean" && kind !== "brew-all") return false;
    const found = await locate(ctx);
    if (!found || found.cache !== path) return false;
    return (
      (
        await ctx.host.run(
          found.bin,
          ["cleanup", ...(kind === "brew-all" ? ["--prune=all"] : [])],
          {
            writeRoots: [
              path,
              join(found.prefix, "Cellar"),
              join(found.prefix, "var/homebrew/locks"),
            ],
          },
        )
      ).code === 0
    );
  },
};
