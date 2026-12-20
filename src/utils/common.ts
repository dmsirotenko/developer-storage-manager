import { createHash } from "node:crypto";
import { isAbsolute, normalize } from "node:path";

export class UsageError extends Error {}
export const hash = (...values: unknown[]) =>
  createHash("sha256").update(JSON.stringify(values)).digest("hex");
export const day = 86_400_000;
export function bytes(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
export function formatBytes(n: number | null, binary = false) {
  if (n === null) return "Unknown";
  let i = 0,
    value = Math.abs(n);
  const base = binary ? 1024 : 1000;
  while (value >= base && i < 5) {
    value /= base;
    i++;
  }
  return (
    (n < 0 ? "-" : "") +
    value.toFixed(i ? 2 : 0) +
    " " +
    (binary ? ["B", "KiB", "MiB", "GiB", "TiB", "PiB"] : ["B", "kB", "MB", "GB", "TB", "PB"])[i]
  );
}
export function validPath(p: string) {
  return (
    isAbsolute(p) && p !== "/" && normalize(p) === p && !p.endsWith("/") && !/[\0*?[\]]/.test(p)
  );
}
export function within(parent: string, child: string) {
  return parent === child || child.startsWith(parent === "/" ? "/" : `${parent}/`);
}
export const pathKey = (p: string) => p.normalize("NFD").toLowerCase();
export const overlaps = (a: string, b: string) =>
  within(pathKey(a), pathKey(b)) || within(pathKey(b), pathKey(a));
export const errorCode = (e: unknown) =>
  e instanceof Error && "code" in e ? String(e.code) : "unavailable";
export function unique<T>(xs: T[]) {
  return [...new Set(xs)];
}
export async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>) {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(items.length, limit) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await fn(items[index] as T);
      }
    }),
  );
  return results;
}
