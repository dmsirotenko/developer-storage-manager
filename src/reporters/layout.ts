import { stripVTControlCharacters } from "node:util";
import Table from "cli-table3";
import { wrapAnsi } from "fast-wrap-ansi";
import pc from "picocolors";
import { formatBytes } from "../utils/common.js";

// Escape filesystem and tool data before adding our own ANSI styling.
export function plain(s: string) {
  return s.replace(/[\p{Cc}\p{Cf}]/gu, (c) => JSON.stringify(c).slice(1, -1).replace(c, "?"));
}

export function layout(color: boolean, binary: boolean, width: number) {
  const ink = pc.createColors(color);
  const size = (n: number | null) => formatBytes(n, binary);
  const heading = (title: string) => ink.bold(ink.cyan(title));
  const risk = { safe: ink.green, review: ink.yellow, protected: ink.gray };
  const amount = (n: number | null) => (n === null ? ink.dim("Unknown") : size(n));
  const columns = Math.max(40, Math.min(width || 80, 120));
  function paragraph(text: string, indent = "  ") {
    return `${indent + wrapAnsi(text, columns - indent.length).replaceAll("\n", `\n${indent}`)}\n`;
  }
  function table(
    head: string[],
    rows: (string | number)[][],
    right: number[] = [],
    widths: (number | null)[] = [],
  ) {
    if (!rows.length) return "";
    const t = new Table({
      head: head.map((h) => ink.bold(h)),
      colAligns: head.map((_, i) => (right.includes(i) ? "right" : "left")),
      colWidths: widths,
      wordWrap: true,
      chars: {
        top: "",
        "top-mid": "",
        "top-left": "",
        "top-right": "",
        bottom: "",
        "bottom-mid": "",
        "bottom-left": "",
        "bottom-right": "",
        left: "",
        "left-mid": "",
        mid: "",
        "mid-mid": "",
        right: "",
        "right-mid": "",
        middle: "",
      },
      style: { head: [], border: [], compact: true },
    });
    for (const row of rows) t.push(row);
    const lines = t
      .toString()
      .split("\n")
      .map((line) => line.trimEnd());
    if (lines.some((line) => stripVTControlCharacters(line).length > columns)) {
      // Keep the first field (usually a path or ID) intact for copying.
      return rows
        .map(([name, ...values]) => {
          const fields = values.flatMap((v, i) =>
            v === "" || stripVTControlCharacters(String(v)) === "—" ? [] : [`${head[i + 1]} ${v}`],
          );
          return `  ${ink.dim(head[0])}  ${name}\n${fields.length ? paragraph(fields.join("  ·  "), "    ") : ""}`;
        })
        .join("");
    }
    return `${lines.join("\n")}\n`;
  }
  return { ink, heading, risk, size, amount, columns, table, paragraph };
}
export type Layout = ReturnType<typeof layout>;
