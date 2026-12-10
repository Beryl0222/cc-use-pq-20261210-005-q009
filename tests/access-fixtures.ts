import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pack, readChunks } from "../src/exchange/delivery.js";
import { handoverFor } from "../src/exchange/handover.js";
import type { DeskInputs } from "../src/reports/archive.js";

/**
 * Synthetic accessibility joint-screening scenario for the task
 * "pq-20261210-005-009" follow-up:
 *
 *  - AccessJoint needs main + caption at the same time in Gallery.
 *  - Preferred combo SplitDual uses device group DG-Split-01, confirmed by the
 *    AccessTech handover booklet as present in Gallery with main|caption outputs.
 *  - The main track is fully licensed; the caption grant only covers the last
 *    half of the 30-minute slot ([125,140) inside [110,140)).
 *  - Backup combo EmbeddedBackup uses edition Reeds/Embedded whose auxiliary
 *    content is embedded; that edition has full grants from both co-holders.
 *  - NextJoint follows in priority order and reuses DG-Split-01 at [145,175),
 *    proving an unselected combo never locks equipment.
 */

export const accessPolicy = {
  festival: "AccessLantern",
  partners: ["NorthStudio", "CityUnit", "GuestArchive", "AccessTech"],
  rooms: [
    { id: "Gallery", district: "River", capacity: 60, tracks: ["main", "caption"] },
    { id: "SmallHall", district: "River", capacity: 18, tracks: ["main"] },
    { id: "EastHall", district: "East", capacity: 80, tracks: ["caption", "main"] },
  ],
  films: [
    {
      id: "Reeds", title: "Reeds and canals", holders: ["NorthStudio", "CityUnit"],
      editions: [
        { id: "Full", runtime: 30, tracks: ["main", "caption"] },
        { id: "Embedded", runtime: 30, tracks: ["main"] },
        { id: "Teaser", runtime: 8, tracks: ["main"] },
      ],
    },
    { id: "Chalk", title: "Road chalk", holders: ["GuestArchive"],
      editions: [{ id: "Full", runtime: 25, tracks: ["main"] }] },
  ],
};

export function mainGrant(key: string, partner: "North" | "City", opts: {
  edition?: string; track?: string; begin?: number; end?: number; seats?: number; count?: number; note?: string;
} = {}) {
  const prefix = partner === "North" ? "" : "City";
  return ["GRANT", key, "1", "Reeds", opts.edition ?? "Full", "River",
    opts.track ?? "main", "public", String(opts.begin ?? 100), String(opts.end ?? 190),
    String(opts.seats ?? 60), String(opts.count ?? (partner === "North" ? 5 : 3)),
    opts.note ?? (partner === "North" ? "Community screening" : "City co-holder grant")] as string[];
}

export const northRightsRows = () => [
  mainGrant("MainFull", "North", { note: "主轨全片授权" }),
  mainGrant("CaptionHalf", "North", { track: "caption", begin: 125, end: 140, count: 2, note: "辅助轨许可只覆盖后半段" }),
  mainGrant("EmbeddedClear", "North", { edition: "Embedded", note: "带内嵌辅助内容的备用版本授权" }),
  mainGrant("CaptionNext", "North", { track: "caption", begin: 140, end: 200, count: 2, note: "后续场次辅助轨全段" }),
];

export const cityRightsRows = () => [
  mainGrant("CityMain", "City", { note: "City main track" }),
  mainGrant("CityCaptionHalf", "City", { track: "caption", begin: 125, end: 140, count: 2, note: "City caption half" }),
  mainGrant("CityEmbedded", "City", { edition: "Embedded", note: "City embedded backup" }),
  mainGrant("CityCaptionNext", "City", { track: "caption", begin: 140, end: 200, count: 2, note: "City caption next" }),
];

export const deviceRow = (overrides: Partial<{
  key: string; version: string; group: string; room: string; outputs: string; note: string;
}> = {}) => ["DEVICE",
  overrides.key ?? "DevSplit01", overrides.version ?? "1", overrides.group ?? "DG-Split-01",
  overrides.room ?? "Gallery", overrides.outputs ?? "main|caption", overrides.note ?? "分路设备组到场并确认实际输出双轨"];

export const loanRow = (overrides: Partial<{
  key: string; version: string; group: string; begin: string; end: string; session: string; note: string;
}> = {}) => ["LOAN",
  overrides.key ?? "LoanAdj01", overrides.version ?? "1", overrides.group ?? "DG-Split-01",
  overrides.begin ?? "105", overrides.end ?? "135", overrides.session ?? "AdjacentSession",
  overrides.note ?? "设备借给相邻场次"];

export function canonicalProgramme(overrides: Record<string, unknown> = {}) {
  return {
    requests: [
      {
        id: "AccessJoint", film: "Reeds", edition: "Full", track: "main", use: "public", seats: 30,
        received: 70, priority: 5, earliest: 100, latest: 200,
        choices: [{ id: "Morning", room: "Gallery", start: 110 }],
        access: {
          required: ["main", "caption"],
          combos: [
            { id: "SplitDual", mode: "split", edition: "Full", tracks: ["main", "caption"],
              group: "DG-Split-01", label: "首选分路设备组合" },
            { id: "EmbeddedBackup", mode: "embedded", edition: "Embedded", tracks: ["main"],
              embedded: ["caption"], label: "带内嵌辅助内容的备用版本" },
          ],
        },
      },
      {
        id: "NextJoint", film: "Reeds", edition: "Full", track: "main", use: "public", seats: 30,
        received: 71, priority: 4, earliest: 100, latest: 200,
        choices: [{ id: "Afternoon", room: "Gallery", start: 145 }],
        access: {
          combos: [
            { id: "SplitDual", mode: "split", edition: "Full", tracks: ["main", "caption"], group: "DG-Split-01" },
          ],
        },
      },
    ],
    bookings: [],
    ...overrides,
  };
}

export interface AccessWork {
  directory: string;
  local: (name: string) => string;
  json: (name: string, value: unknown) => Promise<void>;
  inputs: DeskInputs;
  policy: typeof accessPolicy;
  programme: unknown;
  receiptBytes: Buffer;
  equipmentBytes: Buffer;
  close: () => Promise<void>;
}

export async function accessFixture(options: {
  programme?: unknown;
  receiptRows?: string[][];
  cityRows?: string[][];
  equipmentRows?: string[][];
  equipmentPartner?: string;
  width?: number;
  handoverAt?: number;
} = {}): Promise<AccessWork> {
  const directory = await mkdtemp(join(tmpdir(), "access-desk-"));
  const local = (name: string) => join(directory, name);
  const json = async (name: string, value: unknown) => writeFile(local(name), JSON.stringify(value) + "\n");

  const northBytes = pack({ partner: "NorthStudio", id: "NorthRights", received: 40 },
    options.receiptRows ?? northRightsRows(), "\n");
  const cityBytes = pack({ partner: "CityUnit", id: "CityRights", received: 45 },
    options.cityRows ?? cityRightsRows(), "\n");
  const receiptBytes = Buffer.concat([northBytes, cityBytes]);
  const equipmentBytes = pack({ partner: options.equipmentPartner ?? "AccessTech", id: "DeviceConfirm", received: 50 },
    options.equipmentRows ?? [deviceRow()], "\n");

  const manifest = { sources: [
    { label: "Intake", file: "receipts.csv", handover: "handover.json" },
    { label: "Equipment", file: "equipment.csv", handover: "equipment-handover.json" },
  ] };

  await Promise.all([
    json("policy.json", accessPolicy),
    json("programme.json", options.programme ?? canonicalProgramme()),
    json("manifest.json", manifest),
    writeFile(local("receipts.csv"), receiptBytes),
    writeFile(local("equipment.csv"), equipmentBytes),
  ]);
  const issuedAt = options.handoverAt ?? 55;
  await json("handover.json", { schema: "screening-handover/1", ...handoverFor(readChunks("Intake", [receiptBytes]), issuedAt) });
  await json("equipment-handover.json",
    { schema: "screening-handover/1", ...handoverFor(readChunks("Equipment", [equipmentBytes]), issuedAt) });

  return {
    directory, local, json, policy: accessPolicy,
    programme: options.programme ?? canonicalProgramme(),
    receiptBytes, equipmentBytes,
    inputs: {
      policy: local("policy.json"), programme: local("programme.json"), manifest: local("manifest.json"),
      width: options.width ?? 8192,
    },
    close: () => rm(directory, { recursive: true, force: true }),
  };
}
