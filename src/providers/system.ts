import { z } from "zod";
import { inScope } from "../core/filesystem.js";
import type { Provider } from "../types/index.js";
import { parsePlist } from "../utils/plist.js";

export const system: Provider = {
  id: "system",
  category: "system",
  description: "APFS roles, snapshots and shared space (inventory only)",
  async scan(ctx) {
    for (const v of ctx.disks.volumes) {
      if (!inScope(ctx, v)) continue;
      if (v.roles.length)
        ctx.note(
          `${v.device} · ${v.roles.join(", ")} · protected shared container ${v.containerId}`,
        );
      if (
        !v.mount ||
        !v.roles.some((r) => r === "System" || r === "Data") ||
        !/^disk\d+s\d+$/.test(v.device)
      )
        continue;
      const result = await ctx.host.run("/usr/sbin/diskutil", [
        "apfs",
        "listSnapshots",
        "-plist",
        v.device,
      ]);
      if (result.code) {
        ctx.warn(`Snapshot count unavailable on ${v.device}`);
        continue;
      }
      try {
        const { Snapshots } = z
          .object({ Snapshots: z.array(z.unknown()) })
          .parse(parsePlist(result.out));
        ctx.note(`${v.device} · ${Snapshots.length} APFS snapshots, excluded from estimates`);
      } catch {
        ctx.warn(`Unknown snapshot format on ${v.device}`);
      }
    }
  },
};
