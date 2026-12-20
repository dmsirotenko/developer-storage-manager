import { join } from "node:path";
import { rotatedLog } from "../core/safety.js";
import type { Provider } from "../types/index.js";
import { day, validPath } from "../utils/common.js";

export const gradle: Provider = {
  id: "gradle",
  category: "development",
  description: "Version caches, wrappers, native files and inactive rotated logs",
  async scan(ctx) {
    const root = ctx.host.env.GRADLE_USER_HOME ?? ctx.home(".gradle");
    if (!validPath(root)) return ctx.warn("Ignoring invalid GRADLE_USER_HOME");
    const reason = "Use Gradle retention policies. Version age does not establish disuse.";
    for (const name of ["caches", "wrapper/dists", "daemon", "native"]) {
      const path = join(root, name);
      await ctx.add(path, { label: `Gradle ${name}`, reason });
      if (name === "native") continue;
      for (const child of await ctx.list(path)) {
        if (name === "caches" && !/^(?:\d+(?:\.\d+)+|modules-2|build-cache-\d+)$/.test(child))
          continue;
        const version = join(path, child);
        await ctx.add(version, { label: `Gradle ${name} ${child}`, reason });
        if (name !== "daemon") continue;
        for (const file of await ctx.list(version)) {
          if (!rotatedLog.test(file)) continue;
          const log = join(version, file);
          const stat = await ctx.inspect(log);
          if (
            stat?.kind !== "file" ||
            ctx.host.now() - stat.modified < ctx.config.thresholds.oldLogDays * day
          )
            continue;
          await ctx.add(log, {
            label: "Rotated Gradle daemon log",
            reason: "Closed rotation older than the retention threshold",
            effect: "Diagnostic history permanently removed.",
            rule: { kind: "remove", risk: "safe", processes: /gradle|java|studio/i },
          });
        }
      }
    }
  },
};
