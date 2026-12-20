import { join } from "node:path";
import { z } from "zod";
import type { Container, Disks, Files, Runner, Volume } from "../types/index.js";
import { bytes, pool, UsageError, validPath } from "../utils/common.js";
import { parsePlist } from "../utils/plist.js";

const object = z.record(z.string(), z.unknown());
const records = z.array(object);
function decode(raw: string) {
  if (!raw.includes("<plist")) return {} as Record<string, unknown>;
  try {
    return object.parse(parsePlist(raw, { bigint: true }));
  } catch {
    return {} as Record<string, unknown>;
  }
}
function id(value: unknown) {
  return typeof value === "string" && /^[a-zA-Z0-9._-]+$/.test(value) ? value : undefined;
}
export function parseAPFS(raw: string) {
  const containers = new Map<string, Container>();
  const volumes = new Map<string, Volume>();
  const gaps: string[] = [];
  for (const c of records.safeParse(decode(raw).Containers).data ?? []) {
    const key = id(c.APFSContainerUUID) ?? id(c.ContainerReference);
    if (!key) {
      gaps.push("Unknown APFS container identity");
      continue;
    }
    const capacityBytes = bytes(c.CapacityCeiling),
      freeBytes = bytes(c.CapacityFree);
    const allocatedBytes =
      capacityBytes === null || freeBytes === null ? null : bytes(capacityBytes - freeBytes);
    if (allocatedBytes === null) gaps.push(`Incomplete capacity for ${key}`);
    containers.set(key, { id: key, capacityBytes, freeBytes, allocatedBytes });
    for (const v of records.safeParse(c.Volumes).data ?? []) {
      const device = id(v.DeviceIdentifier);
      if (!device) {
        gaps.push("Unknown APFS device");
        continue;
      }
      volumes.set(device, {
        id: id(v.APFSVolumeUUID) ?? device,
        device,
        containerId: key,
        mount: null,
        dev: null,
        internal: null,
        roles: z.array(z.string()).safeParse(v.Roles).data ?? [],
        allocatedBytes: bytes(v.CapacityInUse),
        availableBytes: null,
        verified: false,
      });
    }
  }
  if (!containers.size || !volumes.size) gaps.push("APFS inventory unavailable or incomplete");
  return { containers: [...containers.values()], volumes: [...volumes.values()], coverage: gaps };
}

export function parseDf(raw: string) {
  const m = /^\/dev\/(disk\d+(?:s\d+)*)\s+(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s/m.exec(raw);
  if (!m) return;
  return {
    device: String(m[1]),
    capacity: bytes(Number(m[2]) * 1024),
    allocated: bytes(Number(m[3]) * 1024),
    available: bytes(Number(m[4]) * 1024),
  };
}
const data = "/System/Volumes/Data";
export async function discover(fs: Files, run: Runner): Promise<Disks> {
  const disk = "/usr/sbin/diskutil";
  const apfs = await run(disk, ["apfs", "list", "-plist"]);
  const d = parseAPFS(apfs.code ? "" : apfs.out);
  const lookups = new Set([data, ...d.volumes.map((v) => v.device)]);
  try {
    for (const name of await fs.list("/Volumes")) {
      const path = join("/Volumes", name);
      if (validPath(path) && (await fs.stat(path)).kind === "dir") lookups.add(path);
    }
  } catch {
    d.coverage.push("Limited mounted volume visibility");
  }
  const details = await pool([...lookups], 4, async (key) => {
    const res = await run(disk, ["info", "-plist", key]);
    const info = decode(res.code ? "" : res.out);
    const mount =
      typeof info.MountPoint === "string" ? info.MountPoint : key.startsWith("/") ? key : null;
    if (!mount || (!validPath(mount) && mount !== "/")) return { key, info };
    try {
      const s = await fs.stat(mount);
      if (s.kind !== "dir") return { key, info };
      const df = await run("/bin/df", ["-kP", mount]);
      return { key, info, mount, dev: s.dev, reading: df.code ? undefined : parseDf(df.out) };
    } catch {
      return { key, info };
    }
  });
  for (const { key, info, mount, dev, reading } of details) {
    const device = id(info.DeviceIdentifier) ?? reading?.device;
    if (mount && reading && reading.device !== device)
      d.coverage.push("Device identity changed during inventory");
    if (mount && key.startsWith("/") && mount !== key) continue;
    if (!device) {
      d.coverage.push(`Missing disk information for ${key}`);
      continue;
    }
    let v = d.volumes.find((v) => v.device === device);
    if (!v) {
      const containerId = id(info.APFSContainerReference) ?? device;
      if (!d.containers.some((c) => c.id === containerId)) {
        const capacityBytes = bytes(info.APFSContainerSize) ?? reading?.capacity ?? null;
        const freeBytes = bytes(info.APFSContainerFree) ?? reading?.available ?? null;
        d.containers.push({
          id: containerId,
          capacityBytes,
          freeBytes,
          allocatedBytes:
            freeBytes !== null && capacityBytes !== null ? bytes(capacityBytes - freeBytes) : null,
        });
      }
      v = {
        device,
        id: id(info.VolumeUUID) ?? device,
        containerId,
        allocatedBytes: bytes(info.CapacityInUse) ?? reading?.allocated ?? null,
        roles: [],
        mount: null,
        dev: null,
        internal: null,
        availableBytes: null,
        verified: false,
      };
      d.volumes.push(v);
    }
    if (typeof info.Internal === "boolean") v.internal = info.Internal;
    if (!mount || !dev) continue;
    if (mount === data) v.internal ??= true;
    v.mount = mount;
    v.dev = dev;
    v.availableBytes = reading?.available ?? null;
    v.verified =
      !!info.VolumeUUID &&
      v.id === info.VolumeUUID &&
      info.MountPoint === mount &&
      reading?.device === device;
    if (v.availableBytes === null) d.coverage.push(`Available bytes unknown for ${device}`);
  }
  return d;
}
export function selectDisk(d: Disks, key?: string) {
  if (!key) return d;
  const volumes = d.volumes.filter((v) => [v.device, v.id, v.mount].includes(key));
  if (volumes.length !== 1) throw new UsageError("Unknown or ambiguous volume");
  return {
    ...d,
    volumes,
    containers: d.containers.filter((c) => volumes.some((v) => v.containerId === c.id)),
  };
}
