import type { Origin } from "../exchange/delivery.js";
import { findEdition, intersects, type Interval, type Policy, type PolicyDeviceGroup } from "../rights/catalogue.js";
import { order } from "../rights/check.js";
import type { DeviceGroupRecord, DeviceLoanRecord } from "../rights/equipment.js";
import type { Registry } from "../rights/register.js";
import { LicenceDesk, type HolderResult, type HoldEvidence } from "./licences.js";
import { aggregateComboCode, type Combo, type ComboMode } from "./access.js";
import { requestOrder, resolveSlot, type Booking, type Option, type Programme, type Request, type Slot } from "./requests.js";

interface Occupancy extends Interval {
  id: string;
  kind: "existing" | "allocated";
}

export interface Attempt {
  choice: string;
  room: string;
  begin: number;
  end?: number;
  code: string;
  holds?: HoldEvidence[];
  holders?: HolderResult[];
  conflicts?: Occupancy[];
  /** Present for accessibility joint candidates: one result per ordered combo. */
  combos?: ComboAttempt[];
  /** Combo id selected on this choice (access path). */
  selectedCombo?: string;
}

export interface Decision {
  id: string;
  film: string;
  edition: string;
  track: string;
  outcome: "allocated" | "refused" | "received_later";
  selected?: string;
  attempts: Attempt[];
  /** Accessibility joint candidate markers for the selected realisation. */
  joint?: boolean;
  selectedCombo?: string;
  selectedMode?: ComboMode;
  usedEdition?: string;
  selectedTracks?: string[];
  selectedGroup?: string;
}

export interface DeviceConflict extends Interval {
  id: string;
  group: string;
  source: "booking" | "loan" | "allocated";
  session?: string | null;
  origin?: Origin;
}

export interface DeviceEvidence {
  group: string;
  key: string;
  version: number;
  room: string | null;
  outputs: string[];
  origin?: Origin;
}

type DeviceGroupInfo = DeviceGroupRecord | PolicyDeviceGroup;

export interface ComboTrackResult {
  track: string;
  holders: HolderResult[];
}

export interface ComboAttempt {
  combo: string;
  label?: string;
  mode: ComboMode;
  film: string;
  edition: string;
  tracks: string[];
  embedded: string[];
  group?: string;
  begin: number;
  end?: number;
  code: string;
  missingTrack?: string;
  missingTracks?: string[];
  conflicts?: Occupancy[];
  device?: DeviceEvidence;
  deviceConflicts?: DeviceConflict[];
  holds?: HoldEvidence[];
  outputs?: ComboTrackResult[];
}

export interface DeviceUsageRow {
  group: string;
  count: number;
  minutes: number;
  requests: string[];
}

class Occupied {
  private readonly rooms = new Map<string, Occupancy[]>();

  constructor(bookings: readonly Booking[]) {
    for (const booking of bookings) {
      this.add(booking.room, { id: booking.id, kind: "existing", begin: booking.begin, end: booking.end });
    }
  }

  add(room: string, visit: Occupancy) {
    const list = this.rooms.get(room) ?? [];
    list.push(visit);
    this.rooms.set(room, list);
  }

  conflicts(room: string, visit: Interval) {
    return (this.rooms.get(room) ?? []).filter(row => intersects(row, visit))
      .sort((a, b) => a.begin - b.begin || a.end - b.end || order(a.kind, b.kind) || order(a.id, b.id));
  }
}

class DeviceOccupied {
  private readonly visits = new Map<string, DeviceConflict[]>();
  private readonly groups = new Map<string, DeviceGroupInfo>();

  constructor(groups: readonly DeviceGroupInfo[], bookings: readonly Booking[], loans: readonly DeviceLoanRecord[]) {
    for (const group of groups) this.groups.set(group.group, group);
    for (const booking of bookings) {
      for (const group of booking.devices ?? []) {
        this.add({ id: booking.id, group, begin: booking.begin, end: booking.end, source: "booking" });
      }
    }
    for (const loan of loans) {
      this.add({ id: loan.key, group: loan.group, begin: loan.begin, end: loan.end, source: "loan",
        session: loan.session, origin: loan.origin });
    }
  }

  groupRecord(group: string): DeviceGroupInfo | undefined {
    return this.groups.get(group);
  }

  add(visit: DeviceConflict) {
    const list = this.visits.get(visit.group) ?? [];
    list.push(visit);
    this.visits.set(visit.group, list);
  }

  conflicts(group: string, visit: Interval): DeviceConflict[] {
    return (this.visits.get(group) ?? []).filter(row => intersects(row, visit))
      .sort((a, b) => a.begin - b.begin || a.end - b.end || order(a.source, b.source) || order(a.id, b.id));
  }

  usage(): DeviceUsageRow[] {
    const rows = new Map<string, DeviceUsageRow>();
    for (const [group, visits] of this.visits) {
      const allocated = visits.filter(visit => visit.source === "allocated");
      if (!allocated.length) continue;
      const requests = allocated.map(visit => visit.id).sort(order);
      rows.set(group, {
        group,
        count: allocated.length,
        minutes: allocated.reduce((sum, visit) => sum + (visit.end - visit.begin), 0),
        requests: [...new Set(requests)],
      });
    }
    return [...rows.values()].sort((a, b) => order(a.group, b.group));
  }
}

function deviceEvidence(record: DeviceGroupInfo): DeviceEvidence {
  const csv = "origin" in record ? record : undefined;
  return {
    group: record.group,
    key: csv?.key ?? record.group,
    version: csv?.version ?? 1,
    room: record.room,
    outputs: [...record.outputs],
    ...(csv ? { origin: csv.origin } : {}),
  };
}

/** Legacy single-track evaluation; its report shape is unchanged. */
function inspect(policy: Policy, occupied: Occupied, desk: LicenceDesk, request: Request, option: Option): Attempt {
  const base = { choice: option.id, room: option.room, begin: option.start };
  const result = resolveSlot(policy, request, option);
  if (!result.ok) return { ...base, code: result.code };
  const slot = result.slot;
  const conflicts = occupied.conflicts(slot.room.id, slot);
  const { holds, holders } = desk.inspect(request, slot);
  const code = conflicts.length ? "room_busy" : holds.length ? "held" :
    holders.some(row => row.reason !== "covered") ? "rights_missing" : "available";
  return { ...base, end: slot.end, code, conflicts, holds, holders };
}

/** Evaluates one accessibility combo inside one candidate slot. Nothing is committed. */
export function inspectCombo(policy: Policy, occupied: Occupied, devices: DeviceOccupied, desk: LicenceDesk,
  request: Request, option: Option, combo: Combo): ComboAttempt {
  const base: ComboAttempt = {
    combo: combo.id, ...(combo.label ? { label: combo.label } : {}), mode: combo.mode,
    film: combo.film ?? request.film, edition: combo.edition, tracks: [...combo.tracks],
    embedded: [...combo.embedded], begin: option.start, code: "",
    ...(combo.group ? { group: combo.group } : {}),
  };
  const material = findEdition(policy, base.film, combo.edition);
  if (!material) return { ...base, code: "edition_unknown" };
  const room = policy.rooms.find(row => row.id === option.room);
  if (!room) return { ...base, code: "room_unknown" };
  const missingRoomTrack = combo.tracks.find(track => !room.tracks.includes(track));
  if (missingRoomTrack) return { ...base, code: "track_unavailable", missingTrack: missingRoomTrack };
  const missingEditionTrack = combo.tracks.find(track => !material.edition.tracks.includes(track));
  if (missingEditionTrack) return { ...base, code: "track_unavailable", missingTrack: missingEditionTrack };
  if (request.seats > room.capacity) return { ...base, code: "room_capacity" };
  const slot: Slot = { ...material, room, begin: option.start, end: option.start + material.edition.runtime };
  if (!containsWindow(request.window, slot)) return { ...base, code: "outside_window", end: slot.end };

  const conflicts = occupied.conflicts(room.id, slot);
  if (conflicts.length) return { ...base, end: slot.end, code: "room_busy", conflicts };

  if (combo.group) {
    const group = devices.groupRecord(combo.group);
    if (!group) return { ...base, end: slot.end, code: "device_unconfirmed" };
    const evidence = deviceEvidence(group);
    if (group.room && group.room !== room.id) {
      return { ...base, end: slot.end, code: "device_room", device: evidence };
    }
    const missingTracks = combo.tracks.filter(track => !group.outputs.includes(track));
    if (missingTracks.length) {
      return { ...base, end: slot.end, code: "device_outputs", device: evidence, missingTracks };
    }
    const deviceConflicts = devices.conflicts(combo.group, slot);
    if (deviceConflicts.length) {
      return { ...base, end: slot.end, code: "device_busy", device: evidence, deviceConflicts };
    }
  } else if (combo.mode === "split") {
    // A split output without a confirmed device group cannot deliver both tracks.
    return { ...base, end: slot.end, code: "device_required" };
  }

  const { holds, outputs } = desk.inspectTracks(
    { film: base.film, edition: combo.edition, district: room.district, use: request.use, seats: request.seats },
    slot, combo.tracks);
  const deviceProof = combo.group ? { device: deviceEvidence(devices.groupRecord(combo.group)!) } : {};
  if (holds.length) return { ...base, end: slot.end, code: "held", ...deviceProof, holds, outputs };
  if (outputs.some(row => row.holders.some(holder => holder.reason !== "covered"))) {
    return { ...base, end: slot.end, code: "rights_missing", ...deviceProof, holds, outputs };
  }
  return {
    ...base, end: slot.end, code: "available", holds, outputs,
    ...(combo.group ? { device: deviceEvidence(devices.groupRecord(combo.group)!) } : {}),
  };
}

function containsWindow(outer: Interval, inner: Interval) {
  return outer.begin <= inner.begin && outer.end >= inner.end;
}

export function allocate(policy: Policy, programme: Programme, registry: Registry, cutoff: number) {
  const occupied = new Occupied(programme.bookings);
  const deviceGroups: DeviceGroupInfo[] = [...policy.devices, ...registry.equipment.groups];
  const devices = new DeviceOccupied(deviceGroups, programme.bookings, registry.equipment.loans);
  const desk = new LicenceDesk(registry);
  const decisions: Decision[] = [];
  for (const request of programme.requests.slice().sort(requestOrder)) {
    const decision: Decision = { id: request.id, film: request.film, edition: request.edition,
      track: request.track, outcome: "refused", attempts: [] };
    decisions.push(decision);
    if (request.received > cutoff) {
      decision.outcome = "received_later";
      continue;
    }
    for (const option of request.choices) {
      const plan = option.plan ?? request.plan;
      if (!plan) {
        const attempt = inspect(policy, occupied, desk, request, option);
        decision.attempts.push(attempt);
        if (attempt.code !== "available") continue;
        if (!attempt.holders || attempt.end === undefined) throw new Error("incomplete approved option");
        desk.commit(attempt.holders);
        occupied.add(attempt.room, { id: request.id, kind: "allocated", begin: attempt.begin, end: attempt.end });
        decision.outcome = "allocated";
        decision.selected = option.id;
        break;
      }

      decision.joint = true;
      const results = plan.combos.map(combo => inspectCombo(policy, occupied, devices, desk, request, option, combo));
      const winner = results.find(result => result.code === "available");
      const attempt: Attempt = { choice: option.id, room: option.room, begin: option.start, code: "", combos: results };
      decision.attempts.push(attempt);
      if (!winner || winner.end === undefined) {
        attempt.code = aggregateComboCode(results.map(result => result.code));
        continue;
      }
      const holderRows = winner.outputs?.flatMap(output => output.holders) ?? [];
      if (!holderRows.length) throw new Error("incomplete approved combo");
      desk.commit(holderRows);
      occupied.add(option.room, { id: request.id, kind: "allocated", begin: option.start, end: winner.end });
      if (winner.group) {
        devices.add({ id: request.id, group: winner.group, begin: option.start, end: winner.end, source: "allocated" });
      }
      attempt.code = "available";
      attempt.end = winner.end;
      attempt.selectedCombo = winner.combo;
      decision.outcome = "allocated";
      decision.selected = option.id;
      decision.selectedCombo = winner.combo;
      decision.selectedMode = winner.mode;
      decision.usedEdition = winner.edition;
      decision.selectedTracks = winner.tracks;
      if (winner.group) decision.selectedGroup = winner.group;
      break;
    }
  }
  return { decisions, usage: desk.usage(), deviceUsage: devices.usage() };
}
