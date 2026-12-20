import Table from "cli-table3";
import pc from "picocolors";
import type { stats } from "../commands/stats.js";
import type { HistoryRecord } from "../config/store.js";
import { totals } from "../core/planner.js";
import type { Candidate, Disks, Provider } from "../types/index.js";
import { formatBytes } from "../utils/common.js";

export function plain(s: string) {
  return s.replace(/[\p{Cc}\p{Cf}]/gu, (c) => JSON.stringify(c).slice(1, -1).replace(c, "?"));
}
export function terminal(color: boolean, binary: boolean) {
  const colors = pc.createColors(color);
  const size = (n: number | null) => formatBytes(n, binary);
  function table(head: string[], rows: (string | number)[][]) {
    if (!rows.length) return "";
    const t = new Table({
      head: head.map((h) => colors.bold(h)),
      style: { head: [], border: [], compact: true },
    });
    for (const row of rows) t.push(row.map((v) => plain(String(v))));
    return `${t.toString()}\n`;
  }
  function disks(d: Disks) {
    return (
      table(
        ["Container", "Capacity", "Allocated", "Free"],
        d.containers.map((c) => [
          c.id,
          size(c.capacityBytes),
          size(c.allocatedBytes),
          size(c.freeBytes),
        ]),
      ) +
      table(
        ["Device", "Volume", "Mount / roles", "Disk", "Allocated", "Available"],
        d.volumes.map((v) => [
          v.device,
          v.id,
          v.mount ?? (v.roles.join(", ") || "Unmounted"),
          v.internal === null ? "Unknown" : v.internal ? "Internal" : "External",
          size(v.allocatedBytes),
          size(v.availableBytes),
        ]),
      )
    );
  }
  function candidates(items: Candidate[]) {
    if (!items.length) return "No matching items.\n";
    let text = "";
    for (const c of items) {
      text +=
        colors.bold(plain(c.label)) +
        "  " +
        c.id +
        "  " +
        c.risk.toUpperCase() +
        " / " +
        c.readiness +
        (c.recommended ? " · above threshold" : "") +
        "\n";
      text +=
        "  " +
        plain(c.path) +
        "  [" +
        c.volumeId +
        "]\n  " +
        size(c.allocatedBytes) +
        " " +
        c.measurementStatus +
        " · estimated " +
        size(c.estimatedReclaimableBytes) +
        "\n";
      text += `  ${plain([c.reason, ...c.consequences, ...c.preconditions].join(" · "))}\n`;
    }
    for (const byProvider of [true, false])
      text += table(
        ["Provider", "Volume", "Risk", "Items", "Blocked", "Unknown", "Overlap", "Estimate"],
        totals(items, byProvider).map((t) => [
          t.providerId ?? "All",
          t.volumeId,
          t.risk,
          t.count,
          t.blocked,
          t.unknown,
          t.overlap,
          size(t.estimatedBytes),
        ]),
      );
    return `${text}Estimates can differ from physical space recovered.\n`;
  }
  function history(records: HistoryRecord[]) {
    return (
      records
        .map(
          (r) =>
            r.timestamp +
            "  Plan " +
            r.planId +
            "\n" +
            table(
              ["Target", "Result", "Estimate", "Details"],
              r.actions.map((a) => [a.id, a.status, size(a.estimatedBytes), a.error ?? ""]),
            ) +
            table(
              ["Container", "Before", "After", "Observed delta"],
              r.metrics.map((m) => [
                m.containerId,
                size(m.beforeAvailableBytes),
                size(m.afterAvailableBytes),
                size(m.observedDeltaBytes),
              ]),
            ) +
            "Concurrent writes can affect the observed delta.\n",
        )
        .join("") || "No apply attempts.\n"
    );
  }
  return {
    disks,
    candidates,
    history,
    stats: (d: Awaited<ReturnType<typeof stats>>) =>
      disks(d) +
      table(
        ["Path", "Allocated", "Logical", "Coverage"],
        d.inventory.map((i) => [i.path, size(i.allocatedBytes), size(i.logicalBytes), i.status]),
      ) +
      table(
        ["Link", "Target (excluded)"],
        d.links.map((l) => [l.path, l.target]),
      ) +
      table(
        ["Large file", "Logical"],
        d.largeFiles.map((l) => [l.path, size(l.logicalBytes)]),
      ),
    providers: (providers: Provider[]) =>
      table(
        ["Provider", "Category", "Capabilities"],
        providers.map((p) => [p.id, p.category, p.description]),
      ),
  };
}
