import type { stats } from "../commands/stats.js";
import type { HistoryRecord } from "../config/store.js";
import type { Candidate, Container, Disks, Provider, ProviderResult } from "../types/index.js";
import { findings, type ScanView } from "./findings.js";
import { layout, plain } from "./layout.js";

export { plain } from "./layout.js";

export function terminal(color: boolean, binary: boolean, width = 80) {
  const ui = layout(color, binary, width);
  const { ink, amount, size, table, heading, columns } = ui;
  const reports = findings(ui);
  function usage(container: Container) {
    const { capacityBytes: capacity, allocatedBytes: used } = container;
    if (!capacity || used === null || used > capacity) return ink.dim("Unknown");
    const ratio = used / capacity;
    const percent = `${Math.round(ratio * 100)}%`;
    const tone = ratio >= 0.95 ? ink.red : ratio >= 0.85 ? ink.yellow : ink.cyan;
    if (columns < 76) return tone(percent);
    const filled = Math.round(10 * ratio);
    return `${tone("█".repeat(filled)) + ink.dim("░".repeat(10 - filled))} ${tone(percent.padStart(4))}`;
  }
  function disks(d: Disks, focus?: Set<string>) {
    const volumes = d.volumes.filter((v) => !focus || focus.has(v.id));
    const containers = d.containers.filter(
      (c) => !focus || volumes.some((v) => v.containerId === c.id),
    );
    if (!volumes.length && !containers.length) return "";
    function short(id: string) {
      const prefix = id.slice(0, 8);
      return plain(containers.some((c) => c.id !== id && c.id.startsWith(prefix)) ? id : prefix);
    }
    const containerRows = containers.map((c) => {
      const disk = volumes.find((v) => v.containerId === c.id)?.internal;
      const location = disk == null ? "Unknown" : disk ? "Internal" : ink.magenta("External");
      return [
        short(c.id),
        location,
        usage(c),
        amount(c.capacityBytes),
        amount(c.allocatedBytes),
        ink.bold(amount(c.freeBytes)),
      ];
    });
    const volumeRows = volumes.map((v) => [
      ink.bold(plain(v.device)),
      short(v.containerId),
      plain(v.mount ?? (v.roles.join(", ") || "Unmounted")),
      amount(v.allocatedBytes),
      ink.bold(amount(v.availableBytes)),
    ]);
    return (
      heading("Storage") +
      "\n" +
      table(
        ["Container", "Disk", "Used", "Capacity", "Allocated", "Free"],
        containerRows,
        [2, 3, 4, 5],
      ) +
      "\n" +
      table(["Device", "Container", "Mount / role", "Allocated", "Available"], volumeRows, [3, 4])
    );
  }
  function scan(
    d: Disks,
    items: Candidate[],
    providers: ProviderResult[],
    view: ScanView,
    blockers?: ReadonlyMap<string, string>,
  ) {
    const focus =
      view === "verbose" || !items.length ? undefined : new Set(items.map((c) => c.volumeId));
    const storage = disks(d, focus);
    const details = providers
      .filter((p) => view === "verbose" || p.providerId !== "system" || !items.length)
      .flatMap((p) => p.details);
    return (
      (storage ? `${storage}\n` : "") +
      (details.length && !items.length && view !== "summary"
        ? ""
        : reports.scan(items, d, view, blockers)) +
      (details.length && view !== "summary"
        ? `\n${heading("Provider notes")}\n${details.map((s) => ui.paragraph(plain(s))).join("")}`
        : "")
    );
  }
  function history(records: HistoryRecord[]) {
    const tone = {
      success: ink.green,
      failed: ink.red,
      skipped: ink.yellow,
      cancelled: ink.yellow,
    };
    function delta(n: number | null) {
      if (n === null || n === 0) return amount(n);
      return n > 0 ? ink.green(`+${size(n)}`) : ink.red(size(n));
    }
    if (!records.length) return "No apply attempts.\n";
    const entries = records
      .map(
        (r) =>
          heading(plain(r.timestamp)) +
          "\n" +
          ink.dim(`Plan ${plain(r.planId)}`) +
          "\n" +
          table(
            ["Target", "Result", "Estimate", "Details"],
            r.actions.map((a) => [
              plain(a.id),
              tone[a.status](a.status.toUpperCase()),
              amount(a.estimatedBytes),
              plain(a.error ?? ""),
            ]),
            [2],
          ) +
          table(
            ["Container", "Before", "After", "Observed delta"],
            r.metrics.map((m) => [
              plain(m.containerId),
              amount(m.beforeAvailableBytes),
              amount(m.afterAvailableBytes),
              delta(m.observedDeltaBytes),
            ]),
            [1, 2, 3],
          ),
      )
      .join("\n");
    return entries + ui.paragraph(ink.dim("Concurrent writes can affect the observed delta."), "");
  }
  function statsReport(d: Awaited<ReturnType<typeof stats>>) {
    return (
      disks(d) +
      (d.inventory.length
        ? `\n${heading("Directory inventory")}\n${table(
            ["Allocated", "Logical", "Coverage", "Path"],
            d.inventory.map((i) => [
              ink.bold(amount(i.allocatedBytes)),
              amount(i.logicalBytes),
              i.status === "complete" ? ink.dim("complete") : ink.red(plain(i.status)),
              plain(i.path),
            ]),
            [0, 1],
          )}`
        : "") +
      (d.links.length
        ? `\n${heading("Symbolic links · targets excluded")}\n${d.links.map((l) => `  ${plain(l.path)}${ink.dim(` → ${plain(l.target)}`)}\n`).join("")}`
        : "") +
      (d.largeFiles.length
        ? `\n${heading("Large files · logical size")}\n${table(
            ["Size", "Path"],
            d.largeFiles.map((l) => [amount(l.logicalBytes), plain(l.path)]),
            [0],
          )}`
        : "")
    );
  }
  return {
    disks,
    scan,
    candidates: reports.candidates,
    history,
    stats: statsReport,
    preview: `${ink.bold(ink.cyan("Preview only"))} · No cleanup performed.\n\n`,
    choice: (c: Candidate) =>
      `${ui.risk[c.risk](c.risk.toUpperCase())}  ${ink.bold(amount(c.estimatedReclaimableBytes))} estimated  ${plain(c.label)} · ${plain(c.path)}`,
    error: (msg: string) => `${ink.bold(ink.red("Error"))}  ${plain(msg)}`,
    warning: (msg: string) => `${ink.yellow("Warning")}  ${plain(msg)}`,
    providers: (providers: Provider[]) =>
      table(
        ["Provider", "Category", "Capabilities"],
        providers.map((p) => [ink.cyan(plain(p.id)), plain(p.category), plain(p.description)]),
        [],
        [null, null, Math.max(columns - 29, 22)],
      ),
  };
}
