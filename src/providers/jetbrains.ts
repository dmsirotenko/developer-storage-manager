import { join } from "node:path";
import { parse } from "plist";
import { z } from "zod";
import { ideVersion } from "../core/safety.js";
import type { Discovery, Provider } from "../types/index.js";
import { hash, overlaps } from "../utils/common.js";

const productInfo = z.object({ dataDirectoryName: z.string().regex(ideVersion) });
const productPattern =
  /android studio|jetbrains|intellij|datagrip|webstorm|goland|pycharm|clion|rider|phpstorm|rubymine|rustrover|aqua|dataspell/i;
const bundle = z.object({
  CFBundleIdentifier: z.string(),
  JVMOptions: z.object({ Properties: z.record(z.string(), z.unknown()) }).optional(),
});
async function inventory(ctx: Discovery) {
  const installed = new Set<string>();
  let complete = true;
  const roots = [
    "/Applications",
    ctx.home("Applications"),
    ...ctx.config.additionalApplicationRoots,
  ];
  for (const root of roots) {
    if (ctx.config.excludedPaths.some((p) => overlaps(p, root))) complete = false;
    if (!(await ctx.inspect(root))) {
      if (root !== ctx.home("Applications")) complete = false;
      continue;
    }
    const names = await ctx.list(root);
    for (const name of names.filter((n) => n.endsWith(".app"))) {
      const contents = join(root, name, "Contents");
      const meta = await ctx.read(join(contents, "Info.plist"));
      let info: z.infer<typeof bundle> | undefined;
      try {
        info = meta
          ? bundle.safeParse(
              parse(meta.subarray(0, 6).toString() === "bplist" ? meta : meta.toString()),
            ).data
          : undefined;
      } catch {
        info = undefined;
      }
      if (!info) {
        complete = false;
        continue;
      }
      if (
        !productPattern.test(name) &&
        !/^com\.(jetbrains|google\.android\.studio)/.test(info.CFBundleIdentifier)
      )
        continue;
      let selector = info.JVMOptions?.Properties["idea.paths.selector"];
      const product = await ctx.read(join(contents, "Resources/product-info.json"));
      if (product)
        try {
          selector = productInfo.parse(JSON.parse(product.toString())).dataDirectoryName;
        } catch {
          complete = false;
        }
      if (typeof selector === "string" && ideVersion.test(selector)) {
        installed.add(selector);
        ctx.note(`Installed ${selector} in ${root}`);
      } else complete = false;
    }
  }
  return { complete, installed: [...installed].sort() };
}
export function olderRelease(name: string, installed: string[]) {
  const parts = (value: string) => /^(\D+)(\d{4})\.(\d+)(?:\.(\d+))?$/.exec(value);
  const current = parts(name);
  if (!current || !ideVersion.test(name) || installed.includes(name)) return false;
  return installed.some((target) => {
    const other = parts(target);
    if (!other || other[1] !== current[1]) return false;
    for (const i of [2, 3, 4]) {
      const diff = Number(other[i] ?? 0) - Number(current[i] ?? 0);
      if (diff) return diff > 0;
    }
    return false;
  });
}
export const jetbrains: Provider = {
  id: "jetbrains",
  category: "development",
  description: "Android Studio and JetBrains version inventory, stale indexes (review)",
  async scan(ctx) {
    let applications = ctx.config.additionalApplicationRoots.length
      ? await inventory(ctx)
      : undefined;
    for (const vendor of ["Google", "JetBrains"]) {
      for (const type of ["Caches", "Application Support"]) {
        const root = ctx.home("Library", type, vendor);
        for (const name of await ctx.list(root)) {
          if (vendor === "Google" && !name.startsWith("AndroidStudio")) continue;
          const path = join(root, name);
          if (type === "Application Support") {
            await ctx.add(path, {
              label: `${name} settings and plugins`,
              reason: "Preserve configuration, scratches and licenses",
            });
            continue;
          }
          applications ??= await inventory(ctx);
          const current = applications.installed.includes(name);
          const stale = applications.complete && olderRelease(name, applications.installed);
          await ctx.add(path, {
            label: `${name} cache inventory`,
            reason: current
              ? "Installed IDE. Use Invalidate Caches with Local History preserved."
              : stale
                ? "Older release. Preserve LocalHistory and review individual caches."
                : "Incomplete inventory or unknown release. Review manually.",
          });
          await ctx.add(join(path, "LocalHistory"), {
            label: `${name} Local History`,
            reason: "Local changes may be irreplaceable",
          });
          if (!ideVersion.test(name) || current) continue;
          for (const sub of ["caches", "index", "indices"]) {
            await ctx.add(join(path, sub), {
              label: `${name} ${sub}`,
              reason: "IDE-generated indexes. Keep all other state.",
              effect: "Permanent removal. IDE may need to reindex.",
              rule: {
                kind: "remove",
                risk: "review",
                processes:
                  /studio|java|jetbrains|idea|pycharm|clion|datagrip|webstorm|goland|rider|rustrover/i,
                blocked: stale
                  ? undefined
                  : "No confirmed newer installation with complete inventory",
                evidence: hash(applications),
              },
            });
          }
        }
      }
    }
  },
};
