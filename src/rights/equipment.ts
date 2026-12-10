import type { Delivery, Entry, Origin } from "../exchange/delivery.js";
import { distinct, id, integer, order, words } from "./check.js";
import type { Policy } from "./catalogue.js";

/**
 * Equipment handed over through the same sealed-booklet flow as rights filings.
 *
 * Body row grammars (all inside an OPEN/CLOSE delivery, UTF-8 CSV):
 *   DEVICE,<key>,<version>,<group>,<room>,<outputs>,<note>
 *     Confirmation that device group <group> is at registered room <room> and
 *     really outputs the tracks listed in <outputs> ("main|caption").
 *   LOAN,<key>,<version>,<group>,<begin>,<end>,<session>,<note>
 *     A device group lent to / occupied by another session over [begin,end).
 *   CANCEL,<key>,<version>,device|loan,<reason>
 *     Withdraws the latest confirmation or loan carrying <key>.
 *
 * Rows are only read from fully sealed, valid deliveries, so arbitrary chunk
 * splits (including a split inside a UTF-8 character) cannot influence a
 * decision: a partial read can never register equipment.
 */

export const DEVICE_KINDS = new Set(["DEVICE", "EQUIP", "EQUIPMENT", "GEAR", "DEVICE_GROUP", "DEVICEGROUP", "COMBO"]);
export const LOAN_KINDS = new Set(["LOAN", "LEND", "LOAN_RECORD", "DEVICE_LOAN", "EQUIP_LOAN", "BUSY", "OCCUPY"]);
const EQUIPMENT_CANCEL_TARGETS = new Set(["device", "devices", "equipment", "group", "loan", "loans", "lend"]);

export interface DeviceGroupRecord {
  kind: "device";
  group: string;
  key: string;
  version: number;
  room: string | null;
  outputs: string[];
  note: string;
  received: number;
  origin: Origin;
}

export interface DeviceLoanRecord {
  kind: "loan";
  group: string;
  key: string;
  version: number;
  begin: number;
  end: number;
  session: string | null;
  note: string;
  received: number;
  origin: Origin;
}

export type EquipmentFact = DeviceGroupRecord | DeviceLoanRecord;

export interface EquipmentDecision {
  ref: string | null;
  received: number;
  origin: Origin;
  outcome: "applied" | "revised" | "stale" | "gap" | "cancelled" | "missing_target" | "refused";
  detail?: string;
  prior?: Origin;
}

export interface EquipmentRegistry {
  /** Latest live confirmation per device group, sorted by group id. */
  groups: DeviceGroupRecord[];
  /** Live loan intervals (revision state per material key applied). */
  loans: DeviceLoanRecord[];
  decisions: EquipmentDecision[];
}

/** True for CSV body rows owned by the equipment exchange (so rights parsing skips them). */
export function equipmentRowKind(cells: readonly string[]): "device" | "loan" | "cancel" | null {
  const kind = cells[0];
  if (typeof kind !== "string" || !kind) return null;
  const upper = kind.toUpperCase();
  if (upper === "CANCEL" && cells.length >= 4 && EQUIPMENT_CANCEL_TARGETS.has(cells[3]?.toLowerCase())) {
    return "cancel";
  }
  // Loan/occupancy vocabulary is checked first so DEVICE_LOAN/EQUIP_LOAN map to loans.
  if (LOAN_KINDS.has(upper) || /(^|[_-])(LOAN|LEND|BUSY|OCCUP(Y|IED))([_-]|$)/.test(upper)) return "loan";
  if (DEVICE_KINDS.has(upper) || /^(DEVICE|EQUIP|GEAR|GROUP|COMBO)([_-]|$)/.test(upper)) return "device";
  return null;
}

function readOutputs(value: string): string[] {
  const parts = value.split(/[|;,]/).map(part => part.trim()).filter(Boolean);
  const outputs = parts.map(part => id(part, "device output track"));
  distinct(outputs, "device output tracks");
  if (!outputs.length) throw new Error("device confirmation lists no output track");
  return outputs;
}

export function equipmentRef(origin: Origin, cls: "device" | "loan", key: string): string {
  return [origin.partner, cls, key].join("/");
}

function factRef(fact: EquipmentFact): string {
  return equipmentRef(fact.origin, fact.kind === "device" ? "device" : "loan", fact.key);
}

function parseDevice(entry: Entry, minute: number, rooms: Set<string>): DeviceGroupRecord {
  const cells = entry.cells;
  const origin = entry.origin;
  if (cells.length === 7) {
    const [, key, version, group, room, outputs, note] = cells;
    const roomId = id(room, "device room");
    if (!rooms.has(roomId)) throw new Error("device room is unregistered");
    return {
      kind: "device", key: id(key, "device material"), version: integer(version, "device version", 1, 99999),
      group: id(group, "device group"), room: roomId, outputs: readOutputs(outputs),
      note: words(note, "device note"), received: minute, origin,
    };
  }
  if (cells.length === 6) {
    // Either DEVICE,key,version,group,outputs,note (room omitted) or
    // DEVICE,key,version,group,room,outputs (note omitted).
    const [, key, version, group, fourth, fifth] = cells;
    const base = {
      key: id(key, "device material"), version: integer(version, "device version", 1, 99999),
      group: id(group, "device group"), received: minute, origin,
    };
    if (rooms.has(fourth)) {
      return { ...base, kind: "device", room: id(fourth, "device room"), outputs: readOutputs(fifth), note: "" };
    }
    return { ...base, kind: "device", room: null, outputs: readOutputs(fourth), note: words(fifth, "device note") };
  }
  if (cells.length === 5) {
    const [, key, version, group, outputs] = cells;
    return {
      kind: "device", key: id(key, "device material"), version: integer(version, "device version", 1, 99999),
      group: id(group, "device group"), room: null, outputs: readOutputs(outputs), note: "", received: minute, origin,
    };
  }
  throw new Error("unrecognized device confirmation shape");
}

function parseLoan(entry: Entry, minute: number): DeviceLoanRecord {
  const cells = entry.cells;
  const origin = entry.origin;
  const base = {
    key: id(cells[1] ?? "", "loan material"), version: integer(cells[2] ?? "0", "loan version", 1, 99999),
    group: id(cells[3] ?? "", "device group"), received: minute, origin,
  };
  if (cells.length === 8) {
    const [, , , , begin, end, session, note] = cells;
    const first = integer(begin, "loan begin minute", 0, 999999);
    return { ...base, kind: "loan", begin: first, end: integer(end, "loan end minute", first + 1, 1_000_000),
      session: id(session, "loan session"), note: words(note, "loan note") };
  }
  if (cells.length === 7) {
    const [, , , , begin, end, note] = cells;
    const first = integer(begin, "loan begin minute", 0, 999999);
    return { ...base, kind: "loan", begin: first, end: integer(end, "loan end minute", first + 1, 1_000_000),
      session: null, note: words(note, "loan note") };
  }
  if (cells.length === 6) {
    const [, , , , begin, end] = cells;
    const first = integer(begin, "loan begin minute", 0, 999999);
    return { ...base, kind: "loan", begin: first, end: integer(end, "loan end minute", first + 1, 1_000_000),
      session: null, note: "" };
  }
  throw new Error("unrecognized device loan shape");
}

type EquipmentEvent =
  | { type: "fact"; fact: EquipmentFact }
  | { type: "cancel"; ref: string; received: number; origin: Origin; reason: string };

interface EquipmentState {
  last: EquipmentFact;
  live: EquipmentFact | null;
}

export function readEquipment(policy: Policy, deliveries: readonly Delivery[]): EquipmentRegistry {
  const rooms = new Set(policy.rooms.map(room => room.id));
  const events: EquipmentEvent[] = [];
  const decisions: EquipmentDecision[] = [];

  for (const delivery of deliveries) {
    const minute = delivery.header!.received;
    for (const entry of delivery.entries) {
      const cells = entry.cells;
      const recognized = equipmentRowKind(cells);
      if (!recognized) continue;
      const origin = entry.origin;
      if (recognized === "cancel") {
        try {
          const target = cells[3]!.toLowerCase();
          const cls: "device" | "loan" = target === "loan" || target === "lend" ? "loan" : "device";
          const key = id(cells[1], "cancel material");
          integer(cells[2], "cancel version", 1, 99999);
          const reason = words(cells[4] ?? "Equipment cancellation", "cancel reason");
          events.push({ type: "cancel", ref: equipmentRef(origin, cls, key), received: minute, origin, reason });
        } catch (error) {
          decisions.push({ ref: null, received: minute, origin, outcome: "refused",
            detail: error instanceof Error ? error.message : String(error) });
        }
        continue;
      }
      try {
        events.push({ type: "fact", fact: recognized === "device" ? parseDevice(entry, minute, rooms) : parseLoan(entry, minute) });
      } catch (error) {
        decisions.push({
          ref: null, received: minute, origin, outcome: "refused",
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  events.sort((a, b) => {
    const aReceived = a.type === "fact" ? a.fact.received : a.received;
    const bReceived = b.type === "fact" ? b.fact.received : b.received;
    if (aReceived !== bReceived) return aReceived - bReceived;
    const aOrigin = a.type === "fact" ? a.fact.origin : a.origin;
    const bOrigin = b.type === "fact" ? b.fact.origin : b.origin;
    return order(aOrigin.file, bOrigin.file) || aOrigin.start - bOrigin.start;
  });

  const state = new Map<string, EquipmentState>();
  for (const event of events) {
    if (event.type === "cancel") {
      const current = state.get(event.ref);
      if (!current?.live) {
        decisions.push({ ref: event.ref, received: event.received, origin: event.origin,
          outcome: "missing_target", detail: event.reason });
        continue;
      }
      decisions.push({ ref: event.ref, received: event.received, origin: event.origin, outcome: "cancelled",
        prior: current.live.origin, detail: event.reason });
      current.live = null;
      continue;
    }
    const fact = event.fact;
    const ref = factRef(fact);
    const before = state.get(ref);
    const detailBase = { ref, received: fact.received, origin: fact.origin, ...(before ? { prior: before.last.origin } : {}) };
    if (before && fact.version <= before.last.version) {
      decisions.push({ ...detailBase, outcome: "stale" });
      continue;
    }
    if (fact.version !== (before?.last.version ?? 0) + 1) {
      decisions.push({ ...detailBase, outcome: "gap", detail: "equipment revision is not continuous" });
      continue;
    }
    decisions.push({ ...detailBase, outcome: before ? "revised" : "applied" });
    state.set(ref, { last: fact, live: fact });
  }

  const live = [...state.values()].map(row => row.live).filter((row): row is EquipmentFact => !!row);
  const groupsById = new Map<string, DeviceGroupRecord>();
  const loans: DeviceLoanRecord[] = [];
  for (const fact of live) {
    if (fact.kind === "loan") {
      loans.push(fact);
      continue;
    }
    const prior = groupsById.get(fact.group);
    if (!prior || fact.version > prior.version ||
      (fact.version === prior.version && fact.received >= prior.received)) {
      groupsById.set(fact.group, fact);
    }
  }
  const groups = [...groupsById.values()].sort((a, b) => order(a.group, b.group));
  loans.sort((a, b) => a.begin - b.begin || a.end - b.end || order(a.group, b.group) || order(a.key, b.key));
  decisions.sort((a, b) => a.received - b.received || order(a.origin.file, b.origin.file) || a.origin.start - b.origin.start);
  return { groups, loans, decisions };
}
