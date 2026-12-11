import assert from "node:assert/strict";
import { test } from "node:test";
import { readChunks } from "../src/exchange/delivery.js";
import { readPolicy } from "../src/rights/catalogue.js";
import { replay } from "../src/rights/register.js";
import { allocate } from "../src/screening/allocate.js";
import { readProgramme } from "../src/screening/requests.js";
import { deskSummary } from "../src/screening/summary.js";
import { choice, delivery, grant, policy, request, route } from "./fixtures.js";

const access = {
  ...policy,
  rooms: [
    { id: "Gallery", district: "River", capacity: 60, tracks: ["main", "caption"],
      equipment: ["MainRig", "CaptionRig", "SpareRig"] },
    { id: "SmallHall", district: "River", capacity: 18, tracks: ["main"], equipment: [] },
  ],
  equipment: [
    { id: "MainRig", tracks: ["main"] },
    { id: "CaptionRig", tracks: ["caption"] },
    { id: "SpareRig", tracks: ["main", "caption"] },
  ],
  films: [
    { id: "Reeds", title: "Reeds and canals", holders: ["NorthStudio", "CityUnit"],
      editions: [
        { id: "Full", runtime: 30, tracks: ["main", "caption"], embedded: [] },
        { id: "Open", runtime: 30, tracks: ["main", "caption"], embedded: ["caption"] },
        { id: "Silent", runtime: 30, tracks: ["main", "caption"], embedded: [] },
        { id: "Teaser", runtime: 8, tracks: ["main"], embedded: [] },
      ] },
    { id: "Chalk", title: "Road chalk", holders: ["GuestArchive"],
      editions: [{ id: "Full", runtime: 25, tracks: ["main"], embedded: [] }] },
  ],
};

const catalogue = readPolicy(access);
const source = (name: string, ...bytes: Buffer[]) => readChunks(name, bytes);
const north = (id: string, received: number, rows: string[][]) => delivery("NorthStudio", id, received, rows);

function splitProgramme(extra: Record<string, unknown> = {}, backup = "Open") {
  return readProgramme({ requests: [
    request("Accessible", { aux: { track: "caption", ...(backup ? { backup } : {}) },
      choices: [choice("Slot", 110)] }),
  ], bookings: [], ...extra }, catalogue);
}

function scope(rows: string[][]) {
  const city = delivery("CityUnit", "CityOriginal", 45, [
    grant("CityFull"), grant("CityCaption", 1, { track: "caption" }),
    grant("CityOpen", 1, { edition: "Open" }), grant("CityOpenCaption", 1, { edition: "Open", track: "caption" }),
  ]);
  return replay(catalogue, [source("Intake", north("Grants", 40, rows), city)], 100);
}

const mainGrant = () => grant("RiverMain", 1, { track: "main" });
const captionGrant = () => grant("RiverCaption", 1, { track: "caption" });
const openGrant = () => grant("RiverOpenMain", 1, { edition: "Open", track: "main" });
const mainRoute = () => route("MainPath", 1, { track: "main", equipment: "MainRig" });
const captionRoute = () => route("CaptionPath", 1, { track: "caption", equipment: "CaptionRig" });
const embeddedRoute = () => route("EmbeddedPath", 1, { edition: "Open", track: "main",
  equipment: "SpareRig", mode: "embedded" });

test("split output confirms one device and licence for each actual output track", () => {
  const program = splitProgramme();
  const missing = allocate(catalogue, program, scope([mainGrant(), captionGrant()]), 100);
  assert.equal(missing.decisions[0].outcome, "refused");
  assert.equal(missing.decisions[0].attempts[0].code, "route_unconfirmed");
  assert.deepEqual(missing.decisions[0].attempts[0].candidates, []);

  const ready = allocate(catalogue, program, scope([mainGrant(), captionGrant(), mainRoute(), captionRoute()]), 100);
  assert.equal(ready.decisions[0].outcome, "allocated");
  const chosen = ready.decisions[0].attempts[0];
  assert.equal(chosen.code, "available");
  assert.equal(chosen.mode, "split");
  assert.equal(chosen.device, "MainRig+CaptionRig");
  assert.deepEqual(chosen.holders?.map(row => [row.holder, row.track, row.reason]), [
    ["CityUnit", "main", "covered"], ["CityUnit", "caption", "covered"],
    ["NorthStudio", "main", "covered"], ["NorthStudio", "caption", "covered"],
  ]);
  assert.deepEqual(chosen.routes?.map(row => [row.track, row.device]),
    [["main", "MainRig"], ["caption", "CaptionRig"]]);
  assert.deepEqual(ready.usage.map(row => [row.reference, row.count]), [
    ["CityUnit/grant/CityCaption", 1],
    ["CityUnit/grant/CityFull", 1],
    ["NorthStudio/grant/RiverCaption", 1],
    ["NorthStudio/grant/RiverMain", 1],
  ]);
});

test("a playable main track alone cannot carry auxiliary content into a room", () => {
  const attempt = allocate(catalogue, splitProgramme(),
    scope([mainGrant(), mainRoute(), captionRoute()]), 100).decisions[0].attempts[0];
  assert.equal(attempt.code, "rights_missing");
  assert.deepEqual(attempt.holders?.map(row => [row.holder, row.track, row.reason]), [
    ["CityUnit", "main", "covered"], ["CityUnit", "caption", "covered"],
    ["NorthStudio", "main", "covered"], ["NorthStudio", "caption", "missing"],
  ]);
});

test("a room listing both tracks is not a confirmation of any device", () => {
  const attempt = allocate(catalogue, splitProgramme(), scope([mainGrant(), captionGrant()]), 100)
    .decisions[0].attempts[0];
  assert.equal(attempt.code, "route_unconfirmed");
  assert.ok(attempt.holders?.every(row => row.reason === "covered"));
});

test("the embedded backup is attempted only when split wiring cannot be confirmed", () => {
  const rows = [mainGrant(), captionGrant(), openGrant(), mainRoute(), embeddedRoute()];
  const answer = allocate(catalogue, splitProgramme(), scope(rows), 100);
  const attempts = answer.decisions[0].attempts;
  assert.deepEqual(attempts.map(row => [row.mode, row.code]),
    [["split", "route_unconfirmed"], ["embedded", "available"]]);
  assert.equal(answer.decisions[0].selected, "Slot");
  assert.match(answer.decisions[0].note ?? "", /embedded backup/);
  assert.equal(attempts[1].edition, "Open");
  assert.equal(attempts[1].device, "SpareRig");
  assert.deepEqual(attempts[1].routes?.map(row => [row.mode, row.device]), [["embedded", "SpareRig"]]);
});

test("an embedded backup authorises the edition it actually plays, not the split edition", () => {
  // No grant for the "Open" edition, so the split edition's licences cannot stand in.
  const rows = [mainGrant(), captionGrant(), mainRoute(), captionRoute(), embeddedRoute()];
  const answer = allocate(catalogue, splitProgramme(), scope(rows), 100);
  const attempts = answer.decisions[0].attempts;
  // Split wiring is available here, so no backup is reached unless the split itself fails.
  assert.equal(attempts[0].code, "available");
  const backup = allocate(catalogue, splitProgramme({ loans: [
    { id: "Neighbour", equipment: "MainRig", begin: 100, end: 140 },
    { id: "Neighbour2", equipment: "CaptionRig", begin: 100, end: 140 },
  ] }), scope(rows), 100).decisions[0].attempts[1];
  assert.equal(backup.mode, "embedded");
  assert.equal(backup.code, "rights_missing");
  assert.ok(backup.holders?.some(row => row.holder === "NorthStudio" && row.reason === "missing"));
});

test("the backup runs on a free rig and consumes only that edition's licence", () => {
  const program = readProgramme({ requests: [
    request("Accessible", { aux: { track: "caption", backup: "Open" }, choices: [choice("First", 110)] }),
  ], bookings: [], loans: [
    { id: "Neighbour", equipment: "MainRig", begin: 100, end: 140 },
    { id: "Neighbour2", equipment: "CaptionRig", begin: 100, end: 140 },
  ] }, catalogue);
  const answer = allocate(catalogue, program, scope([
    mainGrant(), captionGrant(), openGrant(), mainRoute(), captionRoute(), embeddedRoute(),
  ]), 100);
  const [split, embedded] = answer.decisions[0].attempts;
  assert.equal(split.code, "device_busy");
  assert.equal(embedded.code, "available");
  assert.equal(embedded.edition, "Open");
  assert.equal(embedded.device, "SpareRig");
  assert.equal(answer.usage.find(row => row.reference === "NorthStudio/grant/RiverMain"), undefined);
  assert.equal(answer.usage.find(row => row.reference === "NorthStudio/grant/RiverOpenMain")?.count, 1);
});

test("a device lent to a neighbouring session is unavailable even when the room is free", () => {
  const program = readProgramme({ requests: [
    request("Accessible", { aux: { track: "caption" }, choices: [choice("Slot", 110)] }),
  ], bookings: [], loans: [{ id: "Borrowed", equipment: "CaptionRig", begin: 100, end: 130 }] }, catalogue);
  const answer = allocate(catalogue, program, scope([
    mainGrant(), captionGrant(), mainRoute(), captionRoute(),
  ]), 100);
  const [split] = answer.decisions[0].attempts;
  assert.equal(split.code, "device_busy");
  assert.deepEqual(split.candidates, ["MainRig", "CaptionRig"]);
});

test("an unselected choice reserves neither room nor equipment", () => {
  const program = readProgramme({ requests: [
    request("Accessible", { aux: { track: "caption" },
      choices: [choice("Unused", 110, "SmallHall"), choice("Used", 160)] }),
    request("After", { priority: 2, choices: [choice("Reuse", 110)] }),
  ], bookings: [] }, catalogue);
  const routes = scope([mainGrant(), captionGrant(), mainRoute(), captionRoute()]);
  const answer = allocate(catalogue, program, routes, 100);
  const first = answer.decisions.find(row => row.id === "Accessible")!;
  assert.equal(first.attempts[0].code, "track_unavailable");
  assert.equal(first.selected, "Used");
  const after = answer.decisions.find(row => row.id === "After")!;
  assert.equal(after.outcome, "allocated");
  assert.equal(after.attempts[0].mode, "single");
  assert.equal(after.attempts[0].conflicts, undefined);
  assert.equal(answer.usage.find(row => row.reference === "NorthStudio/grant/RiverMain")?.count, 2);
});

test("an embedded backup that does not embed the auxiliary track is refused", () => {
  const program = readProgramme({ requests: [
    request("Accessible", { aux: { track: "caption", backup: "Silent" }, choices: [choice("Slot", 110)] }),
  ], bookings: [] }, catalogue);
  const answer = allocate(catalogue, program, scope([
    mainGrant(), captionGrant(), openGrant(), mainRoute(), embeddedRoute(), embeddedRoute(),
    route("SilentPath", 1, { edition: "Silent", track: "main", equipment: "SpareRig", mode: "embedded" }),
  ]), 100);
  assert.equal(answer.decisions[0].outcome, "refused");
  assert.deepEqual(answer.decisions[0].attempts.map(row => [row.mode, row.code]),
    [["split", "route_unconfirmed"], ["embedded", "backup_not_embedded"]]);
});

test("ordinary single-track programmes keep their original behaviour and summary shape", () => {
  const program = readProgramme({ requests: [request("Plain", { choices: [choice("Slot", 110)] })],
    bookings: [] }, catalogue);
  const answer = allocate(catalogue, program, scope([mainGrant()]), 100);
  assert.equal(answer.decisions[0].outcome, "allocated");
  assert.equal(answer.decisions[0].attempts[0].mode, "single");
  assert.equal(answer.decisions[0].attempts[0].device, undefined);
  assert.equal(answer.decisions[0].note, undefined);
  const summary = deskSummary(answer.decisions);
  assert.deepEqual(summary.rooms, [{ room: "Gallery", screenings: 1, minutes: 30 }]);
  assert.deepEqual(summary.equipment, []);
});

test("one multi-track rig may carry both split outputs", () => {
  const answer = allocate(catalogue, splitProgramme(), scope([
    mainGrant(), captionGrant(),
    route("SpareMain", 1, { track: "main", equipment: "SpareRig" }),
    route("SpareCaption", 1, { track: "caption", equipment: "SpareRig" }),
  ]), 100);
  const chosen = answer.decisions[0].attempts[0];
  assert.equal(chosen.code, "available");
  assert.equal(chosen.device, "SpareRig");
  assert.deepEqual(chosen.routes?.map(row => row.track), ["main", "caption"]);
  assert.deepEqual(deskSummary(answer.decisions).equipment,
    [{ device: "SpareRig", screenings: 1, minutes: 30 }]);
});

test("an unclosed delivery cannot confirm an output route", () => {
  const material = delivery("NorthStudio", "Truncated", 40, [mainRoute(), captionRoute()]);
  const open = material.lastIndexOf("CLOSE");
  const cut = material.subarray(0, open);
  const city = delivery("CityUnit", "CityOriginal", 45, [
    grant("CityFull"), grant("CityCaption", 1, { track: "caption" }),
  ]);
  const grants = delivery("NorthStudio", "Grants", 41, [mainGrant(), captionGrant()]);
  const registry = replay(catalogue, [readChunks("Intake", [grants, cut, city])], 100);
  assert.ok(registry.sources.some(row => row.status === "unclosed"));
  assert.equal(registry.grants.length, 4);
  assert.deepEqual(registry.routes, []);
  const attempt = allocate(catalogue, splitProgramme(), registry, 100).decisions[0].attempts[0];
  assert.equal(attempt.code, "route_unconfirmed");
});

test("after a successful backup the rigs not spent on it stay available to the next programme", () => {
  const program = readProgramme({ requests: [
    request("Accessible", { aux: { track: "caption", backup: "Open" }, choices: [choice("First", 110)] }),
    request("Next", { priority: 2, aux: { track: "caption" }, choices: [choice("Follow", 141)] }),
  ], bookings: [], loans: [
    { id: "Neighbour", equipment: "MainRig", begin: 100, end: 140 },
    { id: "Neighbour2", equipment: "CaptionRig", begin: 100, end: 140 },
  ] }, catalogue);
  const answer = allocate(catalogue, program, scope([
    mainGrant(), captionGrant(), openGrant(), grant("RiverMain", 2, { track: "main", begin: 140 }),
    grant("RiverCaption", 2, { track: "caption", begin: 140 }),
    mainRoute(), captionRoute(), embeddedRoute(),
    route("MainPathLate", 1, { track: "main", equipment: "MainRig", begin: 140, end: 230 }),
    route("CaptionPathLate", 1, { track: "caption", equipment: "CaptionRig", begin: 140, end: 230 }),
  ]), 100);
  const first = answer.decisions.find(row => row.id === "Accessible")!;
  const next = answer.decisions.find(row => row.id === "Next")!;
  assert.equal(first.attempts[1].mode, "embedded");
  assert.equal(first.attempts[1].code, "available");
  assert.equal(first.attempts[1].device, "SpareRig");
  // The backup spent SpareRig only; MainRig and CaptionRig are free by 141.
  assert.equal(next.outcome, "allocated");
  assert.equal(next.attempts[0].mode, "split");
  assert.equal(next.attempts[0].device, "MainRig+CaptionRig");
});

test("a registered technician party may confirm output but not grant rights", () => {
  const programme = splitProgramme();
  const rigs = delivery("GuestArchive", "Venue", 46, [
    route("MainPath", 1, { track: "main", equipment: "MainRig" }),
    route("CaptionPath", 1, { track: "caption", equipment: "CaptionRig" }),
    grant("Intruding", 1, { track: "main" }),
  ]);
  const grants = delivery("NorthStudio", "Grants", 40, [mainGrant(), captionGrant()]);
  const city = delivery("CityUnit", "CityOriginal", 45,
    [grant("CityFull"), grant("CityCaption", 1, { track: "caption" })]);
  const registry = replay(catalogue, [readChunks("Intake", [grants, city, rigs])], 100);
  assert.ok(registry.decisions.some(row => row.outcome === "refused" &&
    row.detail === "partner cannot file for this edition"));
  assert.deepEqual(registry.routes.map(row => row.key), ["CaptionPath", "MainPath"]);
  assert.equal(allocate(catalogue, programme, registry, 100).decisions[0].outcome, "allocated");
});

test("output confirmations outside their slot or for another edition do not count", () => {
  const answer = allocate(catalogue, splitProgramme(), scope([
    mainGrant(), captionGrant(),
    route("MainEarly", 1, { track: "main", equipment: "MainRig", end: 100 }),
    route("CaptionOtherEdition", 1, { edition: "Open", track: "caption", equipment: "CaptionRig" }),
  ]), 100);
  const attempt = answer.decisions[0].attempts[0];
  assert.equal(attempt.code, "route_unconfirmed");
  assert.deepEqual(attempt.candidates, []);
});

test("revisions and cancellations of an output confirmation are honoured", () => {
  const base = [source("Intake",
    north("Grants", 40, [mainGrant(), captionGrant()]),
    delivery("CityUnit", "CityOriginal", 45,
      [grant("CityFull"), grant("CityCaption", 1, { track: "caption" })]),
    north("Rigs", 60, [
      route("MainPath", 1, { track: "main", equipment: "MainRig" }),
      route("CaptionPath", 1, { track: "caption", equipment: "CaptionRig" }),
    ]))];
  const live = replay(catalogue, base, 100);
  assert.deepEqual(live.routes.map(row => row.key), ["CaptionPath", "MainPath"]);
  const undone = replay(catalogue, [...base, source("Undo",
    north("UndoCaption", 70, [
      route("CaptionPath", 2, { track: "caption", equipment: "CaptionRig" }),
      ["CANCEL", "CaptionPath", "3", "route", "Rig withdrawn"],
    ]))], 100);
  assert.deepEqual(undone.routes.map(row => row.key), ["MainPath"]);
  assert.equal(allocate(catalogue, splitProgramme(), undone, 100).decisions[0].attempts[0].code,
    "route_unconfirmed");
});
