import { join } from "node:path";
import semver from "semver";
import { z } from "zod";
import type { Discovery, Provider } from "../types/index.js";
import { hash, overlaps } from "../utils/common.js";

const code =
  /visual studio code|code helper|\/code(?: - insiders)?$|code-insiders|vscode|extensionhost/im;
const token = z.string().regex(/^[a-z0-9_-]+$/i);
const version = z.string().refine((v) => semver.valid(v) === v);
const manifest = z.object({
  publisher: token,
  name: token,
  version,
  __metadata: z.object({ targetPlatform: token.optional() }).optional(),
});
const registered = z.array(
  z.object({
    identifier: z.object({ id: z.string().regex(/^[a-z0-9_-]+\.[a-z0-9_-]+$/i) }),
    version,
    metadata: z.object({ targetPlatform: token.optional() }).optional(),
    relativeLocation: z.string().optional(),
  }),
);
async function json(ctx: Discovery, p: string) {
  const data = await ctx.read(p);
  if (!data) return;
  try {
    return JSON.parse(data.toString()) as unknown;
  } catch {
    return;
  }
}
async function registrations(ctx: Discovery, root: string, support: string) {
  const profiles = join(support, "User/profiles");
  const files = [join(root, "extensions.json")];
  if (ctx.config.excludedPaths.some((p) => overlaps(p, profiles) || overlaps(p, root))) return;
  const names = await ctx.list(profiles);
  // Missing profile registries, including redirected ones, cannot prove non-use.
  if (!names.length) {
    const parent = await ctx.list(join(support, "User"));
    if (parent.includes("profiles") && !(await ctx.inspect(profiles))) return;
  }
  for (const name of names) {
    if (name === ".DS_Store") continue;
    files.push(join(profiles, name, "extensions.json"));
  }
  const active: z.infer<typeof registered> = [];
  for (const path of files) {
    const data = registered.safeParse(await json(ctx, path));
    if (!data.success) return;
    active.push(...data.data);
  }
  return active;
}
async function extensions(ctx: Discovery, root: string, support?: string) {
  const names = await ctx.list(root);
  if (!names.length) return;
  const active = support ? await registrations(ctx, root, support) : undefined;
  const obsolete = z
    .record(z.string(), z.boolean())
    .safeParse(await json(ctx, join(root, ".obsolete"))).data;
  for (const name of names) {
    const path = join(root, name);
    if ((await ctx.inspect(path))?.kind !== "dir") continue;
    const pkg = manifest.safeParse(await json(ctx, join(path, "package.json"))).data;
    const unknown = {
      label: "Unrecognized extension",
      reason: "Unverified package identity. Preserve this directory.",
    };
    if (!pkg) {
      await ctx.add(path, unknown);
      continue;
    }
    const key = `${pkg.publisher}.${pkg.name}`.toLowerCase();
    const platform = pkg.__metadata?.targetPlatform;
    const tag = `${key}-${pkg.version}${platform && platform !== "universal" ? `-${platform}` : ""}`;
    if (name.toLowerCase() !== tag) {
      await ctx.add(path, unknown);
      continue;
    }
    const label = `${key} ${pkg.version}${platform ? ` ${platform}` : ""}`;
    const versions = active?.filter((row) => row.identifier.id.toLowerCase() === key);
    if (
      versions?.some((row) => row.version === pkg.version) ||
      active?.some((row) => row.relativeLocation === name)
    ) {
      await ctx.add(path, {
        label,
        reason: "Registered extension. Preserve all referenced versions.",
      });
      continue;
    }
    const newer = versions?.some(
      (row) =>
        semver.gt(row.version, pkg.version) &&
        (row.metadata?.targetPlatform ?? "universal") === (platform ?? "universal"),
    );
    const blocked = !active
      ? "Unknown registration or profile coverage"
      : !newer
        ? "No verified newer registration for this platform"
        : !obsolete?.[tag]
          ? "VS Code did not mark this version obsolete"
          : undefined;
    await ctx.add(path, {
      label,
      reason: "Restart VS Code first to let it reconcile extensions.",
      effect: "Removes this extension version permanently. Reinstall if needed.",
      rule: {
        kind: "remove",
        risk: "review",
        processes: code,
        blocked,
        evidence: hash(active, obsolete),
      },
    });
  }
}
export const vscode: Provider = {
  id: "vscode",
  category: "development",
  description: "Extension registrations, obsolete versions (review) and isolated caches",
  async scan(ctx) {
    for (const insiders of [false, true]) {
      const name = insiders ? "Code - Insiders" : "Code";
      const support = ctx.home("Library/Application Support", name);
      await extensions(
        ctx,
        ctx.home(insiders ? ".vscode-insiders" : ".vscode", "extensions"),
        support,
      );
      await ctx.add(support, {
        label: name,
        reason: "Application data including settings, backups, profiles and local history",
      });
      for (const cache of [
        "Cache",
        "Code Cache",
        "GPUCache",
        "CachedData",
        "CachedExtensionVSIXs",
      ]) {
        await ctx.add(join(support, cache), {
          label: `${name} ${cache}`,
          reason: "Regenerable editor cache",
          effect: "Rebuild on launch or download extension packages again.",
          rule: { kind: "remove", risk: "safe", processes: code },
        });
      }
      await ctx.add(join(support, "logs"), {
        label: `${name} logs`,
        reason: "Diagnostic records. Rotation and active use are uncertain.",
      });
    }
    for (const root of ctx.config.extensionRoots) await extensions(ctx, root);
  },
};
