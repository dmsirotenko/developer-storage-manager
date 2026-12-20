import { dirname, join } from "node:path";
import semver from "semver";
import type { Discovery, Provider } from "../types/index.js";
import { hash, validPath } from "../utils/common.js";

const npmBin = join(dirname(process.execPath), "npm");
const settings = {
  npm_config_offline: "true",
  npm_config_update_notifier: "false",
  npm_config_logs_max: "0",
  npm_config_ignore_scripts: "true",
  npm_config_audit: "false",
  npm_config_fund: "false",
};
async function discover(ctx: Discovery) {
  const probe = (args: string[]) => ctx.host.run(npmBin, args, { readOnly: true, env: settings });
  const result = await probe(["config", "get", "cache"]);
  const override = ctx.host.env.npm_config_cache ?? ctx.host.env.NPM_CONFIG_CACHE;
  const cache = override ?? (!result.code && validPath(result.out) ? result.out : ctx.home(".npm"));
  if (!validPath(cache)) return;
  const help = await probe(["cache", "--help"]);
  const version = await probe(["--version"]);
  const supported =
    !version.code &&
    semver.valid(version.out) &&
    semver.satisfies(version.out, ">=10 <13") &&
    !help.code &&
    !result.code &&
    result.out === cache &&
    /cache verify/.test(help.out) &&
    /cache clean/.test(help.out);
  return { cache, supported, evidence: hash(cache, version.out, help.out) };
}
export const npm: Provider = {
  id: "npm",
  category: "development",
  description: "npm caches, offline verification and full cache cleaning (review)",
  async scan(ctx) {
    const found = await discover(ctx);
    if (!found) return ctx.warn("Invalid npm cache override");
    const { cache, supported, evidence } = found;
    for (const name of ["_npx", "_logs"])
      await ctx.add(join(cache, name), {
        label: `npm ${name}`,
        reason: "Separate execution or diagnostic data. Preserve by default.",
      });
    const path = join(cache, "_cacache");
    if (!(await ctx.inspect(path))) return;
    const entries = await ctx.list(path);
    const known = entries.every((n) => /^(?:(?:content|index)-v\d+|tmp|_lastverified)$/.test(n));
    for (const kind of ["npm-verify", "npm-clean"] as const) {
      const verify = kind === "npm-verify";
      await ctx.add(path, {
        label: verify ? "npm cache verify" : "npm cache clean --force",
        reason: verify
          ? "Offline integrity check and garbage collection"
          : "Clear the package content cache via npm",
        effect: verify
          ? "Unreferenced data may be permanently removed."
          : "Redownload packages. Offline installs may fail.",
        rule: {
          kind,
          risk: "review",
          processes: /^(?:.*\/)?(?:npm|npx|yarn(?:pkg)?|pnpm|pnpx)(?:-cli)?(?:\.[cm]?js)?(?:\s|$)/i,
          evidence,
          blocked: !supported || !known ? "Unverified npm capabilities or cache layout" : undefined,
        },
      });
    }
  },
  async native(kind, path, ctx) {
    if (kind !== "npm-verify" && kind !== "npm-clean") return false;
    const args = kind === "npm-verify" ? ["cache", "verify"] : ["cache", "clean", "--force"];
    const result = await ctx.host.run(npmBin, args, {
      env: { ...settings, npm_config_cache: dirname(path) },
      writeRoots: [path],
    });
    return result.code === 0;
  },
};
export const nvm: Provider = {
  id: "nvm",
  category: "development",
  description: "Node installations, active and default versions, downloads (inventory)",
  async scan(ctx) {
    const root = ctx.host.env.NVM_DIR ?? ctx.home(".nvm");
    if (!validPath(root)) return ctx.warn("Invalid NVM_DIR");
    const alias = (await ctx.read(join(root, "alias/default")))?.toString().trim();
    const versions = join(root, "versions/node");
    for (const version of await ctx.list(versions)) {
      const path = join(versions, version);
      const active =
        join(path, "bin") === ctx.host.env.NVM_BIN || join(path, "bin/node") === process.execPath;
      const current = alias === version || `v${alias}` === version;
      await ctx.add(path, {
        label: `Node ${version}${active ? " (active)" : ""}${current ? " (default)" : ""}`,
        reason:
          "Shell-dependent installation. Check project requirements before using nvm uninstall.",
      });
    }
    await ctx.add(join(root, ".cache"), {
      label: "nvm downloads",
      reason: "Downloaded runtimes may support offline installation.",
    });
  },
};
