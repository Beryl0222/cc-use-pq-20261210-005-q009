// Generates the synthetic accessibility joint-screening example under
// examples/accessibility/. Run after `npm run build`:
//   node scripts/generate-access-example.mjs
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pack, readChunks } from "../dist/src/exchange/delivery.js";
import { handoverFor } from "../dist/src/exchange/handover.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "examples", "accessibility");
await mkdir(root, { recursive: true });
const write = (name, value) => writeFile(join(root, name), typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n");

const policy = {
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

const grant = (key, partner, opts = {}) => [
  "GRANT", key, "1", "Reeds", opts.edition ?? "Full", "River",
  opts.track ?? "main", "public", String(opts.begin ?? 100), String(opts.end ?? 190),
  String(opts.seats ?? 60), String(opts.count ?? (partner === "North" ? 5 : 3)),
  opts.note ?? "Community screening",
];

const north = pack({ partner: "NorthStudio", id: "NorthRights", received: 40 }, [
  grant("MainFull", "North", { note: "主轨全片授权" }),
  grant("CaptionHalf", "North", { track: "caption", begin: 125, end: 140, count: 2, note: "辅助轨许可只覆盖后半段" }),
  grant("EmbeddedClear", "North", { edition: "Embedded", note: "带内嵌辅助内容的备用版本授权" }),
  grant("CaptionNext", "North", { track: "caption", begin: 140, end: 200, count: 2, note: "后续场次辅助轨全段" }),
]);
const city = pack({ partner: "CityUnit", id: "CityRights", received: 45 }, [
  grant("CityMain", "City", { note: "City main track" }),
  grant("CityCaptionHalf", "City", { track: "caption", begin: 125, end: 140, count: 2, note: "City caption half" }),
  grant("CityEmbedded", "City", { edition: "Embedded", note: "City embedded backup" }),
  grant("CityCaptionNext", "City", { track: "caption", begin: 140, end: 200, count: 2, note: "City caption next" }),
]);
const receipts = Buffer.concat([north, city]);

const equipmentRows = [
  ["DEVICE", "DevSplit01", "1", "DG-Split-01", "Gallery", "main|caption", "分路设备组到场并确认实际输出双轨"],
];
if (process.env.ACCESS_EXAMPLE_LOAN === "1") {
  // Simulate the group being lent to an adjacent session in another room:
  // [105,135) overlaps the Morning slot [110,140) while Gallery stays empty.
  equipmentRows.push(["LOAN", "LoanAdj01", "1", "DG-Split-01", "105", "135", "AdjacentSession", "设备借给相邻场次"]);
}
const equipment = pack({ partner: "AccessTech", id: "DeviceConfirm", received: 50 }, equipmentRows);

const programme = {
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
};

const manifest = { sources: [
  { label: "Intake", file: "receipts.csv", handover: "handover.json" },
  { label: "Equipment", file: "equipment.csv", handover: "equipment-handover.json" },
] };

await write("policy.json", policy);
await write("programme.json", programme);
await write("manifest.json", manifest);
await writeFile(join(root, "receipts.csv"), receipts);
await writeFile(join(root, "equipment.csv"), equipment);
await write("handover.json", { schema: "screening-handover/1", ...handoverFor(readChunks("Intake", [receipts]), 55) });
await write("equipment-handover.json", {
  schema: "screening-handover/1", ...handoverFor(readChunks("Equipment", [equipment]), 55),
});
console.log("wrote example to", root);
