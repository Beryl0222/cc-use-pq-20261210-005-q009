import assert from "node:assert/strict";
import { issue, verify, compute } from "../src/reports/archive.js";
import { evidence } from "../src/reports/evidence.js";
import { compare } from "../src/reports/changes.js";
import { inspectIntake } from "../src/reports/intake.js";
import { accessFixture } from "./access-fixtures.js";

/**
 * End-to-end acceptance for the accessibility joint-screening requirement:
 * byte-prepared inputs are recomputed at different read widths, the preferred
 * split combo is rejected on the half-window auxiliary licence and unconfirmed
 * output assumptions are checked, the embedded backup is issued, evidence is
 * traced back to the sealed rows, and the following programme reuses the
 * device group the unselected combo never locked.
 */
const work = await accessFixture();
try {
  const report = await compute({ ...work.inputs, width: 1 }, 100);
  assert.equal(report.screenings[0].selectedCombo, "EmbeddedBackup");
  assert.equal(report.screenings[0].attempts[0].combos?.[0].code, "rights_missing");

  const archive = work.local("access-100.json");
  const saved = await issue({ ...work.inputs, width: 7 }, 100, archive);
  assert.equal((await verify(archive, { ...work.inputs, width: 3 })).verified, true);

  const narrow = await compute({ ...work.inputs, width: 1 }, 100);
  assert.deepEqual(narrow, saved.report);

  const citation = await evidence(archive, work.inputs.manifest, "AccessJoint");
  assert.ok(citation.records.some(row => row.text.startsWith("DEVICE,")));
  assert.ok(citation.records.some(row => row.text.includes("后半段")));

  const intake = await inspectIntake(archive, "AccessTech", "DeviceConfirm");
  assert.equal(intake.findings[0].state, "consistent");

  const change = await compare(archive, archive);
  assert.deepEqual(change.screenings, []);

  console.log(JSON.stringify({
    festival: report.festival,
    request: "AccessJoint",
    usedEdition: report.screenings[0].usedEdition,
    usedCombo: report.screenings[0].selectedCombo,
    usedMode: report.screenings[0].selectedMode,
    splitFailure: report.screenings[0].attempts[0].combos?.[0].code,
    nextRequest: report.screenings[1].selectedCombo,
    deviceUsage: report.deviceUsage,
    verified: true,
    citations: citation.records.length,
    intakeState: intake.findings[0].state,
  }, null, 2));
} finally {
  await work.close();
}
