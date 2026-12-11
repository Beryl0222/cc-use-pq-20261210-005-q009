import { findEdition, intersects, type Interval, type Policy } from "../rights/catalogue.js";
import { order } from "../rights/check.js";
import type { Registry } from "../rights/register.js";
import { LicenceDesk, type HolderResult, type HoldEvidence, type OutputMode, type RouteEvidence } from "./licences.js";
import { requestOrder, resolveSlot, type Booking, type Loan, type Programme, type Request, type Slot } from "./requests.js";

interface Occupancy extends Interval {
  id: string;
  kind: "existing" | "allocated";
}

interface DeviceUse extends Interval {
  id: string;
}

/** One concrete delivery of a candidate: a plain track, a split rig or an embedded backup. */
export interface Plan {
  mode: "single" | OutputMode;
  edition: string;
  track: string;
}

export interface Attempt {
  choice: string;
  room: string;
  begin: number;
  end?: number;
  mode?: "single" | OutputMode;
  edition?: string;
  main?: string;
  aux?: string;
  device?: string;
  code: string;
  holds?: HoldEvidence[];
  holders?: HolderResult[];
  routes?: RouteEvidence[];
  conflicts?: Occupancy[];
  candidates?: string[];
}

export interface Decision {
  id: string;
  film: string;
  edition: string;
  track: string;
  aux?: string;
  outcome: "allocated" | "refused" | "received_later";
  selected?: string;
  /** Why the selected choice runs as it does, including any fallback from split output. */
  note?: string;
  attempts: Attempt[];
}

class Occupied {
  private readonly rooms = new Map<string, Occupancy[]>();
  private readonly devices = new Map<string, DeviceUse[]>();

  constructor(bookings: readonly Booking[], loans: readonly Loan[] = []) {
    for (const booking of bookings) {
      this.add(booking.room, { id: booking.id, kind: "existing", begin: booking.begin, end: booking.end });
    }
    for (const loan of loans) {
      this.lend(loan.equipment, { id: loan.id, begin: loan.begin, end: loan.end });
    }
  }

  add(room: string, visit: Occupancy) {
    const list = this.rooms.get(room) ?? [];
    list.push(visit);
    this.rooms.set(room, list);
  }

  lend(device: string, visit: DeviceUse) {
    const list = this.devices.get(device) ?? [];
    list.push(visit);
    this.devices.set(device, list);
  }

  conflicts(room: string, visit: Interval) {
    return (this.rooms.get(room) ?? []).filter(row => intersects(row, visit))
      .sort((a, b) => a.begin - b.begin || a.end - b.end || order(a.kind, b.kind) || order(a.id, b.id));
  }

  borrowed(device: string, visit: Interval) {
    return (this.devices.get(device) ?? []).filter(row => intersects(row, visit))
      .sort((a, b) => a.begin - b.begin || a.end - b.end || order(a.id, b.id));
  }
}

/** Candidate plans in attempt order: a plain track, preferred split output, then the embedded backup. */
function plans(request: Request): Plan[] {
  if (!request.aux) return [{ mode: "single", edition: request.edition, track: request.track }];
  const split: Plan = { mode: "split", edition: request.edition, track: request.track };
  if (!request.aux.backup) return [split];
  return [split, { mode: "embedded", edition: request.aux.backup, track: request.track }];
}

/** The actual output tracks a plan must license and wire. */
function outputs(request: Request, plan: Plan) {
  if (!request.aux) return [plan.track];
  if (plan.mode === "embedded") return [plan.track];
  return [plan.track, request.aux.track];
}

interface Wiring {
  code: string;
  candidates?: string[];
  devices?: string[];
  routes?: RouteEvidence[];
}

/**
 * Chooses confirmed equipment groups for each output track. A split programme
 * needs a group for every separate track; the embedded backup needs one group
 * for its combined track. An unconfirmed or loaned-out group cannot be used,
 * even when the room itself is free.
 */
function wire(desk: LicenceDesk, occupied: Occupied, slot: Slot, request: Request, plan: Plan): Wiring {
  const wanted = outputs(request, plan);
  if (plan.mode === "single") return { code: "available", candidates: [], devices: [], routes: [] };
  const devices: string[] = [];
  const routes: RouteEvidence[] = [];
  const candidates: string[] = [];
  for (const track of wanted) {
    const confirmed = desk.confirmed(slot, plan.mode, track);
    candidates.push(...confirmed.map(row => row.device));
    const free = confirmed.find(row => !occupied.borrowed(row.device, slot).length);
    if (!free) {
      return { code: confirmed.length ? "device_busy" : "route_unconfirmed", candidates };
    }
    devices.push(free.device);
    routes.push(...free.evidence);
  }
  return { code: "available", candidates, devices: [...new Set(devices)], routes };
}

export function allocate(policy: Policy, programme: Programme, registry: Registry, cutoff: number) {
  const occupied = new Occupied(programme.bookings, programme.loans);
  const desk = new LicenceDesk(registry, policy);
  const decisions: Decision[] = [];
  for (const request of programme.requests.slice().sort(requestOrder)) {
    const decision: Decision = { id: request.id, film: request.film, edition: request.edition,
      track: request.track, ...(request.aux ? { aux: request.aux.track } : {}), outcome: "refused", attempts: [] };
    decisions.push(decision);
    if (request.received > cutoff) {
      decision.outcome = "received_later";
      continue;
    }
    search: for (const option of request.choices) {
      for (const plan of plans(request)) {
        const attempt: Attempt = { choice: option.id, room: option.room, begin: option.start,
          code: "pending", mode: plan.mode, edition: plan.edition, main: request.track,
          ...(request.aux ? { aux: request.aux.track } : {}) };
        decision.attempts.push(attempt);
        const material = findEdition(policy, request.film, plan.edition);
        if (!material) { attempt.code = plan.mode === "embedded" ? "backup_unknown" : "edition_unknown"; continue; }
        if (plan.mode === "embedded" &&
          (!request.aux || !material.edition.tracks.includes(plan.track) ||
            !material.edition.embedded.includes(request.aux.track))) {
          attempt.code = "backup_not_embedded"; continue;
        }
        const check = resolveSlot(policy, request, option, plan.edition, plan.track);
        if (!check.ok) { attempt.code = check.code; continue; }
        const slot = check.slot;
        attempt.end = slot.end;
        if (plan.mode === "split" && request.aux &&
          (!material.edition.tracks.includes(request.aux.track) || !slot.room.tracks.includes(request.aux.track))) {
          attempt.code = "track_unavailable"; continue;
        }
        const conflicts = occupied.conflicts(slot.room.id, slot);
        const { holds, holders } = desk.inspect(request, slot, plan.edition, outputs(request, plan));
        attempt.holds = holds;
        attempt.holders = holders;
        if (conflicts.length) { attempt.code = "room_busy"; attempt.conflicts = conflicts; continue; }
        if (holds.length) { attempt.code = "held"; continue; }
        if (holders.some(row => row.reason !== "covered")) { attempt.code = "rights_missing"; continue; }
        const wiring = wire(desk, occupied, slot, request, plan);
        attempt.candidates = wiring.candidates;
        if (wiring.code !== "available") { attempt.code = wiring.code; continue; }
        attempt.code = "available";
        if (wiring.devices?.length) attempt.device = wiring.devices.join("+");
        attempt.routes = wiring.routes;
        desk.commit(holders);
        occupied.add(slot.room.id, { id: request.id, kind: "allocated", begin: slot.begin, end: slot.end });
        for (const device of new Set(wiring.devices)) {
          occupied.lend(device, { id: request.id, begin: slot.begin, end: slot.end });
        }
        decision.outcome = "allocated";
        decision.selected = option.id;
        decision.note = plan.mode === "embedded" ? "split output unavailable; embedded backup used"
          : request.aux ? "split output" : undefined;
        if (!decision.note) delete decision.note;
        break search;
      }
    }
  }
  return { decisions, usage: desk.usage() };
}
