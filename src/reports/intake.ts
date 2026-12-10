import { order } from "../rights/check.js";
import { fingerprint, readSeal, type Report } from "./archive.js";

function receiptIdentities(report: Report) {
  const groups = new Map<string, Report["deliveries"]>();
  for (const row of report.deliveries) {
    if (!row.partner || !row.delivery) continue;
    const key = row.partner + "/" + row.delivery;
    const receipts = groups.get(key) ?? [];
    receipts.push(row);
    groups.set(key, receipts);
  }
  return groups;
}

export function intakeChanges(before: Report, after: Report) {
  const oldReceipts = receiptIdentities(before);
  const currentReceipts = receiptIdentities(after);
  const keys = [...new Set([...oldReceipts.keys(), ...currentReceipts.keys()])].sort(order);
  return keys.flatMap(key => {
    const previous = oldReceipts.get(key) ?? [];
    const latest = currentReceipts.get(key) ?? [];
    if (fingerprint(previous) === fingerprint(latest)) return [];
    const summary = (rows: Report["deliveries"]) => rows.map(row => ({
      state: row.status, file: row.file, sha: row.sha, begin: row.start, end: row.end,
    }));
    return [{ receipt: key, previous: summary(previous), latest: summary(latest) }];
  });
}

function findReceipt(report: Report, partner: string, delivery: string) {
  const receipts = report.deliveries.filter(row => row.partner === partner && row.delivery === delivery);
  const findings = report.handovers.flatMap(file => file.findings
    .filter(row => row.partner === partner && row.delivery === delivery)
    .map(row => ({ file: file.file, attached: file.attached, ...row })));
  return { receipts, findings };
}

function listFilings(report: Report, partner: string, delivery: string) {
  return report.filings.filter(row => row.origin.partner === partner && row.origin.delivery === delivery)
    .sort((a, b) => a.received - b.received || order(a.origin.file, b.origin.file) || a.origin.start - b.origin.start);
}

function matchesOrigin(origin: { partner: string; delivery: string }, partner: string, delivery: string) {
  return origin.partner === partner && origin.delivery === delivery;
}

function collectAttemptUsage(attempt: Report["screenings"][number]["attempts"][number],
  screening: Report["screenings"][number], partner: string, delivery: string) {
  const matches = (origin: { partner: string; delivery: string }) => matchesOrigin(origin, partner, delivery);
  const holds = (attempt.holds ?? []).filter(row => matches(row.origin)).map(row => row.reference);
  const reviewed = (attempt.holders ?? []).flatMap(row =>
    row.candidates.filter(item => matches(item.origin)).map(item => item.reference));
  const selected = screening.selected === attempt.choice
    ? (attempt.holders ?? []).flatMap(row =>
      row.selected && matches(row.selected.origin) ? [row.selected.reference] : [])
    : [];

  const combos = [];
  for (const combo of attempt.combos ?? []) {
    const comboHolds = (combo.holds ?? []).filter(row => matches(row.origin)).map(row => row.reference);
    const comboReviewed = (combo.outputs ?? []).flatMap(output => output.holders)
      .flatMap(holder => holder.candidates.filter(item => matches(item.origin)).map(item => item.reference));
    const comboSelected = screening.selected === attempt.choice && screening.selectedCombo === combo.combo
      ? (combo.outputs ?? []).flatMap(output => output.holders)
        .flatMap(holder => holder.selected && matches(holder.selected.origin) ? [holder.selected.reference] : [])
      : [];
    const devices = [];
    if (combo.device?.origin && matches(combo.device.origin)) {
      devices.push({ group: combo.device.group, reference: combo.device.key, role: "confirmation" });
    }
    for (const conflict of combo.deviceConflicts ?? []) {
      if (conflict.origin && matches(conflict.origin)) {
        devices.push({ group: conflict.group, reference: conflict.id, role: "loan" });
      }
    }
    if (comboHolds.length || comboReviewed.length || comboSelected.length || devices.length) {
      combos.push({
        combo: combo.combo, mode: combo.mode, state: combo.code,
        holds: comboHolds, reviewed: comboReviewed, selected: comboSelected, devices,
      });
    }
  }

  if (holds.length || reviewed.length || selected.length || combos.length) {
    return {
      choice: attempt.choice, state: attempt.code, holds, reviewed, selected,
      ...(combos.length ? { combos } : {}),
    };
  }
  return null;
}

function affectedScreenings(report: Report, partner: string, delivery: string) {
  const results = [];
  for (const screening of report.screenings) {
    const usages = [];
    for (const attempt of screening.attempts) {
      const usage = collectAttemptUsage(attempt, screening, partner, delivery);
      if (usage) usages.push(usage);
    }
    if (usages.length) results.push({ request: screening.id, outcome: screening.outcome, usages });
  }
  return results;
}

export async function inspectIntake(path: string, partner: string, delivery: string) {
  const { checksum, report } = await readSeal(path);
  const { receipts, findings } = findReceipt(report, partner, delivery);
  if (!receipts.length && !findings.length) throw new Error("receipt absent from report");
  return {
    checksum,
    partner,
    delivery,
    cutoff: report.cutoff,
    receipts,
    findings,
    filings: listFilings(report, partner, delivery),
    screenings: affectedScreenings(report, partner, delivery),
  };
}
