import { z } from "zod";
import { inScope } from "../core/filesystem.js";
import type { Provider } from "../types/index.js";
import { parsePlist } from "../utils/plist.js";

export const system: Provider = {
  id: "system",
  category: "system",
  description: "APFS roles, snapshots and shared space (inventory only)",
  async scan(ctx) {
    const volumes = ctx.disks.volumes.filter((v) => inScope(ctx, v));
    const roles = Map.groupBy(
      volumes.flatMap((v) => v.roles.map((role) => ({ role, device: v.device }))),
      (entry) => entry.role,
    );
    if (roles.size) {
      const labels = [...roles].map(
        ([role, entries]) => `${role} (${entries.map((entry) => entry.device).join(", ")})`,
      );
      ctx.note(`Protected APFS volumes · ${labels.join(" · ")}`);
    }
    for (const v of volumes) {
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
