import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { compute, issue, verify } from "../src/reports/archive.js";
import { evidence } from "../src/reports/evidence.js";
import { inspectIntake } from "../src/reports/intake.js";
import { compare } from "../src/reports/changes.js";
import { readChunks } from "../src/exchange/delivery.js";
import { readEquipment } from "../src/rights/equipment.js";
import { readPolicy } from "../src/rights/catalogue.js";
import {
  accessFixture, accessPolicy, canonicalProgramme, deviceRow, loanRow, northRightsRows,
} from "./access-fixtures.js";

const run = promisify(execFile);
const cli = (args: string[]) => run(process.execPath, ["dist/src/cli.js", ...args]);

test("joint candidate: split fails on the half-window caption licence, embedded backup wins", async t => {
  const work = await accessFixture();
  t.after(work.close);

  const report = await compute(work.inputs, 100);
  const [joint, next] = report.screenings;

  assert.equal(joint.id, "AccessJoint");
  assert.equal(joint.outcome, "allocated");
  assert.equal(joint.selected, "Morning");
  assert.equal(joint.joint, true);
  assert.equal(joint.selectedCombo, "EmbeddedBackup");
  assert.equal(joint.selectedMode, "embedded");
  assert.equal(joint.usedEdition, "Embedded");
  assert.deepEqual(joint.selectedTracks, ["main"]);
  assert.equal(joint.selectedGroup, undefined);

  const attempt = joint.attempts[0];
  assert.equal(attempt.code, "available");
  assert.equal(attempt.end, 140);
  assert.equal(attempt.selectedCombo, "EmbeddedBackup");
  assert.equal(attempt.combos?.length, 2);

  const [split, backup] = attempt.combos!;
  assert.equal(split.combo, "SplitDual");
  assert.equal(split.mode, "split");
  assert.equal(split.code, "rights_missing");
  assert.equal(split.end, 140);
  assert.equal(split.device?.group, "DG-Split-01");
  assert.equal(split.device?.room, "Gallery");
  assert.deepEqual(split.device?.outputs, ["main", "caption"]);

  const caption = split.outputs!.find(row => row.track === "caption")!;
  assert.deepEqual(caption.holders.map(row => `${row.holder}:${row.reason}`).sort(),
    ["CityUnit:window", "NorthStudio:window"]);
  const northCaption = caption.holders.find(row => row.holder === "NorthStudio")!;
  const cityCaption = caption.holders.find(row => row.holder === "CityUnit")!;
  assert.equal(northCaption.candidates[0].reference, "NorthStudio/grant/CaptionHalf");
  assert.equal(cityCaption.candidates[0].reference, "CityUnit/grant/CityCaptionHalf");
  const main = split.outputs!.find(row => row.track === "main")!;
  assert.ok(main.holders.every(row => row.reason === "covered"));

  assert.equal(backup.combo, "EmbeddedBackup");
  assert.equal(backup.code, "available");
  assert.equal(backup.edition, "Embedded");
  assert.deepEqual(backup.tracks, ["main"]);
  assert.deepEqual(
    backup.outputs![0].holders.map(row => row.selected?.reference).sort(),
    ["CityUnit/grant/CityEmbedded", "NorthStudio/grant/EmbeddedClear"]);

  const refs = new Map(report.usage.map(row => [row.reference, row.count]));
  assert.equal(refs.get("NorthStudio/grant/EmbeddedClear"), 1);
  assert.equal(refs.get("CityUnit/grant/CityEmbedded"), 1);
  // The half-window caption materials are never selected by any winner.
  assert.equal(refs.has("NorthStudio/grant/CaptionHalf"), false);
  assert.equal(refs.has("CityUnit/grant/CityCaptionHalf"), false);
  // The split main grant is inspected for AccessJoint but only consumed once,
  // by the later NextJoint that actually uses the split combo.
  assert.equal(refs.get("NorthStudio/grant/MainFull"), 1);
  assert.equal(refs.get("CityUnit/grant/CityMain"), 1);
  assert.equal(refs.get("NorthStudio/grant/CaptionNext"), 1);
  assert.equal(refs.get("CityUnit/grant/CityCaptionNext"), 1);

  // The following programme can use the device group the failed combo did not lock.
  assert.equal(next.id, "NextJoint");
  assert.equal(next.outcome, "allocated");
  assert.equal(next.selected, "Afternoon");
  assert.equal(next.selectedCombo, "SplitDual");
  assert.equal(next.selectedMode, "split");
  assert.equal(next.usedEdition, "Full");
  assert.deepEqual(next.selectedTracks, ["main", "caption"]);
  assert.equal(next.selectedGroup, "DG-Split-01");
  assert.deepEqual(report.deviceUsage, [
    { group: "DG-Split-01", count: 1, minutes: 30, requests: ["NextJoint"] },
  ]);
  assert.deepEqual(report.summary.modes, { single: 0, split: 1, embedded: 1 });
  assert.deepEqual(report.summary.counts, { allocated: 2, refused: 0, received_later: 0 });

  assert.equal(report.equipment.groups.length, 1);
  assert.equal(report.equipment.groups[0].group, "DG-Split-01");
  assert.deepEqual(report.equipment.groups[0].outputs, ["main", "caption"]);
  assert.equal(report.devices.groups[0].group, "DG-Split-01");

  // Arbitrary read width (1 byte) reproduces the exact same decision document.
  const narrow = await compute({ ...work.inputs, width: 1 }, 100);
  assert.deepEqual(narrow, report);
});

test("evidence cites the device confirmation and every reviewed output grant; intake traces deliveries", async t => {
  const work = await accessFixture();
  t.after(work.close);
  const target = work.local("access.json");
  const issued = await issue(work.inputs, 100, target);
  assert.equal((await verify(target, { ...work.inputs, width: 2 })).verified, true);

  const citation = await evidence(target, work.inputs.manifest, "AccessJoint");
  assert.equal(citation.checksum, issued.checksum);
  assert.equal(citation.decision.selectedCombo, "EmbeddedBackup");
  const texts = citation.records.map(row => row.text);
  // 1 device confirmation + MainFull/CaptionHalf/CaptionNext/EmbeddedClear and
  // the four CityUnit rows reviewed across the split and embedded combos.
  assert.equal(citation.records.length, 9);
  assert.ok(texts.some(text => text.startsWith("DEVICE,") && text.includes("DG-Split-01") && text.includes("main|caption")));
  assert.ok(texts.some(text => text.includes("CaptionHalf") && text.includes("后半段")));
  assert.ok(texts.some(text => text.includes("EmbeddedClear")));
  assert.ok(texts.some(text => text.includes("CityEmbedded")));
  assert.ok(texts.some(text => text.includes("CaptionNext")));
  for (const record of citation.records) {
    const bytes = record.file === "Equipment" ? work.equipmentBytes : work.receiptBytes;
    assert.equal(record.text, bytes.subarray(record.start, record.end).toString("utf8"));
  }

  const tech = await inspectIntake(target, "AccessTech", "DeviceConfirm");
  assert.equal(tech.receipts.length, 1);
  assert.equal(tech.receipts[0].status, "received");
  assert.ok(tech.filings.some(row => row.ref === "AccessTech/device/DevSplit01" && row.outcome === "applied"));
  const jointTech = tech.screenings.find(row => row.request === "AccessJoint")!;
  const splitUsage = jointTech.usages[0].combos?.find(row => row.combo === "SplitDual")!;
  assert.ok(splitUsage.devices?.some(device =>
    device.group === "DG-Split-01" && device.reference === "DevSplit01" && device.role === "confirmation"));
  const nextTech = tech.screenings.find(row => row.request === "NextJoint")!;
  assert.ok(nextTech.usages[0].combos?.some(row =>
    row.combo === "SplitDual" && row.devices?.some(device => device.group === "DG-Split-01" && device.role === "confirmation")));

  const north = await inspectIntake(target, "NorthStudio", "NorthRights");
  const jointNorth = north.screenings.find(row => row.request === "AccessJoint")!;
  const combos = jointNorth.usages[0].combos!;
  const split = combos.find(row => row.combo === "SplitDual")!;
  assert.ok(split.reviewed.includes("NorthStudio/grant/MainFull"));
  assert.ok(split.reviewed.includes("NorthStudio/grant/CaptionHalf"));
  const backup = combos.find(row => row.combo === "EmbeddedBackup")!;
  assert.deepEqual(backup.selected, ["NorthStudio/grant/EmbeddedClear"]);
});

test("device lent to an adjacent session from the programme blocks split even when the room is free", async t => {
  const programme = canonicalProgramme({
    bookings: [{ id: "AdjacentLoan", room: "EastHall", begin: 105, end: 135, devices: ["DG-Split-01"] }],
  });
  const work = await accessFixture({ programme });
  t.after(work.close);
  const report = await compute(work.inputs, 100);

  const joint = report.screenings[0];
  assert.equal(joint.outcome, "allocated");
  assert.equal(joint.selectedCombo, "EmbeddedBackup");
  const split = joint.attempts[0].combos![0];
  assert.equal(split.code, "device_busy");
  assert.equal(split.device?.group, "DG-Split-01");
  assert.equal(split.deviceConflicts?.[0].id, "AdjacentLoan");
  assert.equal(split.deviceConflicts?.[0].source, "booking");
  assert.equal(joint.selectedGroup, undefined);

  const next = report.screenings[1];
  assert.equal(next.outcome, "allocated");
  assert.equal(next.selectedCombo, "SplitDual");
  assert.deepEqual(report.deviceUsage, [
    { group: "DG-Split-01", count: 1, minutes: 30, requests: ["NextJoint"] },
  ]);
});

test("LOAN booklet rows and byte-granular chunk reads feed citable device conflicts", async t => {
  const work = await accessFixture({ equipmentRows: [deviceRow(), loanRow()] });
  t.after(work.close);

  const whole = readChunks("Equipment", [work.equipmentBytes]);
  const byteByByte = readChunks("Equipment", Array.from(work.equipmentBytes, byte => Buffer.from([byte])));
  const catalogue = readPolicy(accessPolicy);
  const fromWhole = readEquipment(catalogue, whole.deliveries);
  const fromBytes = readEquipment(catalogue, byteByByte.deliveries);
  assert.deepEqual(fromBytes, fromWhole);
  assert.equal(fromWhole.groups[0].outputs.join("|"), "main|caption");
  assert.equal(fromWhole.loans.length, 1);
  assert.equal(fromWhole.loans[0].group, "DG-Split-01");
  assert.deepEqual([fromWhole.loans[0].begin, fromWhole.loans[0].end], [105, 135]);

  const report = await compute(work.inputs, 100);
  const split = report.screenings[0].attempts[0].combos![0];
  assert.equal(split.code, "device_busy");
  assert.equal(split.deviceConflicts?.[0].source, "loan");
  assert.equal(split.deviceConflicts?.[0].origin?.delivery, "DeviceConfirm");

  const target = work.local("loan.json");
  await issue(work.inputs, 100, target);
  const citation = await evidence(target, work.inputs.manifest, "AccessJoint");
  assert.ok(citation.records.some(record => record.text.startsWith("LOAN,") && record.text.includes("LoanAdj01")));
});

test("a room registering both tracks or a group confirming only main cannot approve split", async t => {
  const work = await accessFixture({ equipmentRows: [deviceRow({ outputs: "main" })] });
  t.after(work.close);
  const report = await compute(work.inputs, 100);
  const joint = report.screenings[0];
  assert.equal(joint.selectedCombo, "EmbeddedBackup");
  const split = joint.attempts[0].combos![0];
  assert.equal(split.code, "device_outputs");
  assert.deepEqual(split.missingTracks, ["caption"]);
  assert.deepEqual(split.device?.outputs, ["main"]);
});

test("both combos failing refuses the slot without consuming licences or locking devices", async t => {
  const programme = canonicalProgramme() as unknown as {
    requests: { access: { combos: Record<string, unknown>[] } }[];
  };
  programme.requests[0].access.combos[1] = {
    id: "EmbeddedBackup", mode: "embedded", edition: "Teaser", tracks: ["main"], embedded: ["caption"],
  };
  const work = await accessFixture({ programme: programme as unknown as Record<string, unknown> });
  t.after(work.close);
  const report = await compute(work.inputs, 100);

  const joint = report.screenings[0];
  assert.equal(joint.outcome, "refused");
  assert.equal(joint.selected, undefined);
  const attempt = joint.attempts[0];
  assert.equal(attempt.code, "rights_missing");
  assert.deepEqual(attempt.combos!.map(combo => combo.code), ["rights_missing", "rights_missing"]);
  const backup = attempt.combos![1];
  assert.equal(backup.edition, "Teaser");
  assert.deepEqual(backup.outputs![0].holders.map(holder => holder.reason), ["missing", "missing"]);

  const refs = new Map(report.usage.map(row => [row.reference, row.count]));
  assert.equal(refs.has("NorthStudio/grant/EmbeddedClear"), false);
  assert.equal(refs.has("CityUnit/grant/CityEmbedded"), false);
  assert.equal(refs.has("NorthStudio/grant/CaptionHalf"), false);

  assert.equal(report.screenings[1].outcome, "allocated");
  assert.deepEqual(report.deviceUsage.map(row => row.requests), [["NextJoint"]]);
  assert.deepEqual(report.summary.affectedRequests, [
    { code: "rights_missing", requests: ["AccessJoint"] },
  ]);
});

test("ordinary single-track requests keep the legacy decision shape and rules", async t => {
  const programme = {
    requests: [{
      id: "Plain", film: "Reeds", edition: "Full", track: "main", use: "public", seats: 15,
      received: 74, priority: 3, earliest: 80, latest: 200,
      choices: [{ id: "Morning", room: "Gallery", start: 110 }, { id: "Afternoon", room: "Gallery", start: 149 }],
    }],
    bookings: [],
  };
  const work = await accessFixture({ programme });
  t.after(work.close);
  const report = await compute(work.inputs, 100);
  const decision = report.screenings[0];
  assert.equal(decision.outcome, "allocated");
  assert.equal(decision.selected, "Morning");
  assert.equal(decision.joint, undefined);
  assert.equal(decision.selectedCombo, undefined);
  assert.equal(Object.hasOwn(decision.attempts[0], "combos"), false);
  assert.equal(decision.attempts[0].code, "available");
  assert.ok(report.usage.some(row => row.reference === "NorthStudio/grant/MainFull" && row.count === 1));
  assert.ok(!report.usage.some(row => row.reference.includes("Caption")));
  assert.deepEqual(report.summary.modes, { single: 1, split: 0, embedded: 0 });
});

test("compare stays valid for joint decisions and reports no drift for the same sealed archive", async t => {
  const work = await accessFixture();
  t.after(work.close);
  const target = work.local("access.json");
  await issue(work.inputs, 100, target);
  const change = await compare(target, target);
  assert.deepEqual(change.screenings, []);
  assert.deepEqual(change.licenceUsage, []);
  assert.deepEqual(change.deviceUsage, []);
  assert.deepEqual(change.intake, []);
});

test("CLI preview and evidence expose the chosen combo, fallback reason and raw records", async t => {
  const work = await accessFixture();
  t.after(work.close);
  const common = ["--policy", work.inputs.policy, "--programme", work.inputs.programme, "--manifest", work.inputs.manifest];
  const preview = JSON.parse((await cli(["preview", ...common, "--cutoff", "100", "--width", "3"])).stdout);
  const joint = preview.screenings.find((row: { id: string }) => row.id === "AccessJoint");
  assert.equal(joint.selectedCombo, "EmbeddedBackup");
  assert.equal(joint.selectedMode, "embedded");
  assert.equal(joint.usedEdition, "Embedded");
  assert.equal(joint.attempts[0].combos[0].code, "rights_missing");
  assert.equal(joint.attempts[0].combos[0].outputs[1].holders[0].reason, "window");
  assert.equal(preview.equipment.groups[0].group, "DG-Split-01");

  const target = work.local("cli-access.json");
  await cli(["issue", ...common, "--cutoff", "100", "--output", target, "--width", "4"]);
  const shown = JSON.parse((await cli(["evidence", "--report", target, "--manifest", work.inputs.manifest,
    "--request", "AccessJoint"])).stdout);
  assert.equal(shown.decision.selectedCombo, "EmbeddedBackup");
  assert.ok(shown.records.some((row: { text: string }) => row.text.startsWith("DEVICE,")));
  assert.ok(shown.records.some((row: { text: string }) => row.text.includes("CaptionHalf")));
  const intakeOut = JSON.parse((await cli(["intake", "--report", target, "--partner", "AccessTech",
    "--delivery", "DeviceConfirm"])).stdout);
  assert.equal(intakeOut.findings[0].state, "consistent");
  assert.ok(intakeOut.screenings.length >= 2);
});

test("device rows coexist with grant rows inside one sealed rights booklet", async t => {
  const work = await accessFixture({
    receiptRows: [...northRightsRows(), deviceRow({ key: "DevMixed", group: "DG-Mixed" })],
  });
  t.after(work.close);
  const target = work.local("mixed.json");
  await issue(work.inputs, 100, target);
  const report = await compute(work.inputs, 100);
  const groups = report.equipment.groups.map(group => group.group);
  assert.ok(groups.includes("DG-Split-01")); // separate Equipment source
  assert.ok(groups.includes("DG-Mixed"));    // mixed into NorthStudio/NorthRights booklet
  const north = await inspectIntake(target, "NorthStudio", "NorthRights");
  assert.ok(north.filings.some(row => row.ref === "NorthStudio/device/DevMixed" && row.outcome === "applied"));
  assert.ok(north.filings.some(row => row.ref === "NorthStudio/grant/CaptionHalf" && row.outcome === "applied"));
});

test("policy-catalog device groups satisfy confirmation when no equipment exchange rows exist", async t => {
  const programme = canonicalProgramme() as unknown as {
    requests: { access: { combos: { group?: string }[] } }[];
  };
  programme.requests[0].access.combos[0].group = "DG-Policy";
  programme.requests[1].access.combos[0].group = "DG-Policy";
  const work = await accessFixture({ programme: programme as unknown as Record<string, unknown>, equipmentRows: [] });
  t.after(work.close);
  await work.json("policy.json", {
    ...work.policy,
    devices: [{ group: "DG-Policy", room: "Gallery", outputs: ["main", "caption"] }],
  });
  const report = await compute(work.inputs, 100);
  const joint = report.screenings[0];
  assert.equal(joint.selectedCombo, "EmbeddedBackup");
  const split = joint.attempts[0].combos![0];
  assert.equal(split.code, "rights_missing"); // catalog device checks pass; caption window still blocks
  assert.equal(split.device?.group, "DG-Policy");
  assert.equal(split.device?.origin, undefined);
  assert.equal(report.screenings[1].selectedGroup, "DG-Policy");
  assert.deepEqual(report.deviceUsage.map(row => row.group), ["DG-Policy"]);
});
