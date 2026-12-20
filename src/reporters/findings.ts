import { totals } from "../core/planner.js";
import type { Candidate, Disks } from "../types/index.js";
import { type Layout, plain } from "./layout.js";

export type ScanView = "standard" | "summary" | "verbose";
type Total = ReturnType<typeof totals>[number];
type Group = "safe" | "review" | "blocked" | "protected";

function group(item: Candidate): Group {
  if (item.risk === "protected") return "protected";
  return item.readiness === "ready" ? item.risk : "blocked";
}
function priority(a: Candidate, b: Candidate) {
  return (
    (b.estimatedReclaimableBytes ?? -1) - (a.estimatedReclaimableBytes ?? -1) ||
    (b.allocatedBytes ?? -1) - (a.allocatedBytes ?? -1) ||
    a.label.localeCompare(b.label)
  );
}

export function findings(ui: Layout) {
  const { ink, size, heading, risk, columns, table, paragraph } = ui;
  const device = (id: string, disks?: Disks) =>
    plain(disks?.volumes.find((v) => v.id === id)?.device ?? id);
  const color = { ...risk, blocked: ink.red };

  function savings(rows: Total[], kind: "safe" | "review") {
    const t = rows.find((r) => r.risk === kind);
    if (!t || t.count === t.blocked) return ink.dim("—");
    if (t.estimatedBytes === null || t.unknown === t.count - t.blocked)
      return risk[kind]("Unknown");
    return risk[kind](size(t.estimatedBytes) + (t.unknown ? " + ?" : ""));
  }
  function summary(items: Candidate[], disks?: Disks) {
    const providers = totals(items, true);
    let text = "";
    for (const [volume, rows] of Map.groupBy(totals(items), (r) => r.volumeId)) {
      const byProvider = Map.groupBy(
        providers.filter((r) => r.volumeId === volume),
        (r) => r.providerId,
      );
      function row(label: string, values: Total[]) {
        const count = values.reduce((n, v) => n + v.count, 0);
        const protectedCount = values.find((v) => v.risk === "protected")?.count ?? 0;
        const blocked = values.reduce((n, v) => n + v.blocked, 0) - protectedCount;
        const ready = count - blocked - protectedCount;
        return [
          label,
          savings(values, "safe"),
          savings(values, "review"),
          ready || ink.dim("—"),
          blocked ? ink.red(blocked) : ink.dim("—"),
          protectedCount ? ink.gray(protectedCount) : ink.dim("—"),
        ];
      }
      const body = [...byProvider]
        .sort(([a], [b]) => (a ?? "").localeCompare(b ?? ""))
        .map(([id, values]) => row(plain(id ?? ""), values));
      if (body.length > 1) body.unshift(row(ink.bold("Total"), rows));
      text += `${heading("Estimated savings")}  ${ink.bold(device(volume, disks))}\n`;
      text += table(
        ["Provider", risk.safe("SAFE"), risk.review("REVIEW"), "Ready", "Blocked", "Protected"],
        body,
        [1, 2, 3, 4, 5],
      );
      const notes = rows.flatMap((t) => [
        ...(t.unknown
          ? [`${t.unknown} unknown ${t.risk.toUpperCase()} estimate${t.unknown === 1 ? "" : "s"}`]
          : []),
        ...(t.overlap
          ? [`${t.overlap} overlapping estimate${t.overlap === 1 ? "" : "s"} excluded`]
          : []),
      ]);
      if (notes.length) text += paragraph(ink.dim(notes.join(" · ")));
    }
    return (
      text + paragraph(ink.dim("Actual disk space recovered may differ from the estimates."), "")
    );
  }

  function blockedSummary(items: Candidate[], blockers?: ReadonlyMap<string, string>) {
    const byReason = Map.groupBy(items, (item) => blockers?.get(item.id) ?? item.reason);
    let text = `\n${ink.bold(ink.red("BLOCKED"))}  ${items.length}\n`;
    const digits = String(items.length).length;
    for (const [reason, group] of [...byReason].sort(
      (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
    )) {
      const counts = [...Map.groupBy(group, (item) => item.providerId)].sort(([a], [b]) =>
        a.localeCompare(b),
      );
      const providers = counts.map(([id, entries]) =>
        counts.length === 1 ? plain(id) : `${plain(id)} ×${entries.length}`,
      );
      text += paragraph(
        `${ink.red(group.length)}  ${plain(reason)} ${ink.dim(`· ${providers.join(", ")}`)}`,
        " ".repeat(2 + digits - String(group.length).length),
      );
    }
    return text;
  }

  function entries(
    items: Candidate[],
    disks: Disks | undefined,
    view: "compact" | "full" | "plan",
  ) {
    const shared =
      view === "compact" || items.length < 2
        ? []
        : (items[0]?.preconditions ?? []).filter((p) =>
            items.every((c) => c.preconditions.includes(p)),
          );
    const requirements = shared.length
      ? paragraph(ink.dim(`Required for all · ${plain(shared.join(" · "))}`))
      : "";
    return requirements + items.map((c) => item(c, disks, view, shared)).join("");
  }

  function item(
    c: Candidate,
    disks: Disks | undefined,
    view: "compact" | "full" | "plan",
    shared: string[],
  ) {
    const plan = view === "plan";
    const key = group(c);
    const paint = color[key];
    const label = plain(c.label);
    const id = plain(c.id);
    const volume = device(c.volumeId, disks);
    const amount = size(c.allocatedBytes).padStart(10);
    const prefix = plan ? `${risk[c.risk](c.risk.toUpperCase())}  ` : "";
    const line =
      amount.length + label.length + volume.length + id.length + 8 + (plan ? c.risk.length + 2 : 0);
    const indent = columns < 65 ? "    " : "              ";
    const status =
      key === "blocked"
        ? `${c.risk.toUpperCase()} · `
        : plan || key === "protected"
          ? `${c.readiness} · `
          : "";
    const measured = c.measurementStatus === "complete" ? "" : `${ink.red(c.measurementStatus)} · `;
    const estimate = `Est. ${size(c.estimatedReclaimableBytes)}`;
    const lead = `${paint(c.recommended ? ink.bold(amount) : amount)}  ${prefix}${ink.bold(label)}`;
    const ref = ink.dim(`${volume}  ${id}`);
    let text = `  ${lead}${line > columns ? `\n${indent}` : "  "}${ref}\n`;
    text += paragraph(`${status}${measured}${paint(estimate)} · ${plain(c.reason)}`, indent);
    if (view !== "compact") {
      text += `${indent + ink.cyan(plain(c.path))}\n`;
      if (c.consequences.length) text += paragraph(plain(c.consequences.join(" ")), indent);
      const specific = c.preconditions.filter((p) => !shared.includes(p));
      if (specific.length) text += paragraph(ink.dim(plain(specific.join(" · "))), indent);
      text += "\n";
    }
    return text;
  }
  function scan(
    items: Candidate[],
    disks: Disks,
    view: ScanView,
    blockers?: ReadonlyMap<string, string>,
  ) {
    if (!items.length) return "No matching items.\n";
    let text = summary(items, disks);
    if (view === "summary") return text;
    const groups = Map.groupBy(items, group);
    const limits = { safe: 5, review: 5, blocked: 0, protected: groups.size === 1 ? 3 : 0 };
    let hidden = 0;
    for (const key of ["safe", "review", "blocked", "protected"] as const) {
      const all = groups.get(key);
      if (!all) continue;
      const visible = all.sort(priority).slice(0, view === "verbose" ? all.length : limits[key]);
      hidden += all.length - visible.length;
      if (key === "blocked" && view === "standard") text += blockedSummary(all, blockers);
      if (!visible.length) continue;
      const title = key.toUpperCase() + (key === "safe" || key === "review" ? " · ready" : "");
      const count =
        visible.length < all.length ? `${visible.length} of ${all.length}` : String(all.length);
      text += `\n${ink.bold(color[key](title))}  ${count}${ink.dim("  ·  size on disk")}\n`;
      text += entries(visible, disks, view === "verbose" ? "full" : "compact");
    }
    if (hidden)
      text += `\n${paragraph(`Use ${ink.cyan("scan --verbose")} for ${ink.bold(hidden)} more finding${hidden === 1 ? "" : "s"} and full paths.`, "")}`;
    return text;
  }

  // Always show the entire selected plan, in execution order, before confirmation.
  function candidates(items: Candidate[], disks?: Disks) {
    if (!items.length) return "No matching items.\n";
    return (
      summary(items, disks) +
      "\n" +
      heading("Selected actions") +
      ink.dim("  ·  size on disk") +
      "\n" +
      entries(items, disks, "plan")
    );
  }
  return { scan, candidates };
}
