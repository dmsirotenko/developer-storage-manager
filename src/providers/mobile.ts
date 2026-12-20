import { dirname, join, resolve } from "node:path";
import { excluded, locate } from "../core/filesystem.js";
import type { Discovery, Provider } from "../types/index.js";
import { unique, validPath } from "../utils/common.js";

export const pub: Provider = {
  id: "pub",
  category: "development",
  description: "Pub dependencies, CLI executables and global packages (inventory)",
  async scan(ctx) {
    const cache = ctx.host.env.PUB_CACHE ?? ctx.home(".pub-cache");
    if (!validPath(cache)) return ctx.warn("Invalid PUB_CACHE");
    for (const name of ["bin", "global_packages", "hosted", "git", "hosted-hashes"]) {
      const global = ["bin", "global_packages"].includes(name);
      await ctx.add(join(cache, name), {
        label: `Dart Pub ${name}`,
        reason: global
          ? "Installed global tools. Preserve executables and activation state."
          : "Full Pub cleaning may break offline builds and global tools.",
      });
    }
  },
};
export const swiftpm: Provider = {
  id: "swiftpm",
  category: "development",
  description: "SwiftPM cache inventory and isolated manifest cache (review)",
  async scan(ctx) {
    const root = ctx.home("Library/Caches/org.swift.swiftpm");
    await ctx.add(root, {
      label: "Swift Package Manager",
      reason: "Repositories and dependency data may be needed offline.",
    });
    await ctx.add(join(root, "manifests"), {
      label: "SwiftPM manifests",
      reason: "Generated package manifest cache",
      effect: "Manifests must be evaluated again.",
      rule: { kind: "remove", risk: "review", processes: /swift|xcode|sourcekit/i },
    });
  },
};
export const xcode: Provider = {
  id: "xcode",
  category: "development",
  description:
    "DerivedData intermediates and indexes (review), Archives and simulators (inventory)",
  async scan(ctx) {
    const root = ctx.home("Library/Developer/Xcode/DerivedData");
    await ctx.add(root, {
      label: "Xcode DerivedData",
      reason: "Build products and custom artifacts may be needed.",
    });
    for (const name of await ctx.list(root)) {
      if (!/^.+-[a-z]{28}$/.test(name)) continue;
      const path = join(root, name);
      if ((await ctx.inspect(join(path, "info.plist")))?.kind !== "file") continue;
      for (const sub of ["Build/Intermediates.noindex", "Index.noindex"]) {
        await ctx.add(join(path, sub), {
          label: `${name} ${sub}`,
          reason: "Generated Xcode intermediates or indexes",
          effect: "Xcode may recompile or reindex on the next build.",
          rule: {
            kind: "remove",
            risk: "review",
            processes: /xcode|swift|clang|sourcekit|xcbuild/i,
          },
        });
      }
    }
    for (const name of ["Xcode/Archives", "CoreSimulator", "Xcode/iOS DeviceSupport"]) {
      await ctx.add(ctx.home("Library/Developer", name), {
        label: name,
        reason: "Archives, device data and simulators are protected. Manage in Xcode.",
      });
    }
  },
};
export const cocoapods: Provider = {
  id: "cocoapods",
  category: "development",
  description: "CocoaPods cache inventory",
  async scan(ctx) {
    await ctx.add(ctx.home("Library/Caches/CocoaPods"), {
      label: "CocoaPods",
      reason: "Preserve offline dependencies. Review manually with CocoaPods.",
    });
  },
};
async function androidRoot(ctx: Discovery, source: string, kind: string) {
  if (!validPath(source) || excluded(ctx, source)) return;
  let path = source;
  const entry = await ctx.inspect(source);
  // Resolve only a final SDK/AVD link, as a distinct inventory root on an explicitly selected disk.
  if (!entry && ctx.scope.volume) {
    const found = await locate(ctx.host.fs, source).catch(() => undefined);
    if (found?.entry.kind !== "link" || found.path !== source) return;
    path = resolve(dirname(source), await ctx.host.fs.link(source));
    if (!validPath(path) || excluded(ctx, path) || !(await ctx.inspect(path))) return;
  }
  const sdk = kind === "Android SDK";
  const reason = sdk
    ? "Review installed components in SDK Manager. No uninstalls."
    : "Use Android Device Manager. Virtual devices may contain user data.";
  await ctx.add(path, { label: kind, reason });
  if (sdk)
    for (const child of ["system-images", "ndk", "platforms", "build-tools"])
      await ctx.add(join(path, child), { label: `Android ${child}`, reason });
}
export const android: Provider = {
  id: "android",
  category: "development",
  description: "SDK, NDK, system images and virtual devices (inventory)",
  async scan(ctx) {
    const env = ctx.host.env;
    const sdk = env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT;
    const names = await ctx.list(ctx.home("Library/Android"));
    const fallback = ctx.home(
      "Library/Android",
      names.find((n) => n.toLowerCase() === "sdk") ?? "sdk",
    );
    for (const p of unique([
      sdk ?? fallback,
      ...(sdk || names.length ? [] : [ctx.home("Library/Android/SDK")]),
    ]))
      await androidRoot(ctx, p, "Android SDK");
    await androidRoot(
      ctx,
      env.ANDROID_AVD_HOME ?? join(env.ANDROID_USER_HOME ?? ctx.home(".android"), "avd"),
      "Android AVD",
    );
  },
};
