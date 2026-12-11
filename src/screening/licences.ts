import type { Origin } from "../exchange/delivery.js";
import { contains, intersects, type Policy } from "../rights/catalogue.js";
import { order } from "../rights/check.js";
import { reference, type Grant, type Hold, type Route } from "../rights/filings.js";
import type { Registry } from "../rights/register.js";
import type { Request, Slot } from "./requests.js";

export type Mode = "single" | "split" | "embedded";
export type OutputMode = Exclude<Mode, "single">;

export interface GrantEvidence {
  holder: string;
  reference: string;
  version: number;
  allowance: number;
  used: number;
  origin: Origin;
  /** The output track this particular grant authorises. */
  track: string;
  begin: number;
  end: number;
}

export interface HoldEvidence {
  reference: string;
  version: number;
  origin: Origin;
}

export interface HolderResult {
  holder: string;
  track: string;
  reason: "covered" | "missing" | "window" | "seats" | "exhausted";
  candidates: GrantEvidence[];
  selected?: GrantEvidence;
}

export interface RouteEvidence {
  mode: OutputMode;
  track: string;
  device: string;
  reference: string;
  version: number;
  origin: Origin;
}

export interface DeviceGroup {
  device: string;
  evidence: RouteEvidence[];
}

function place(film: string, edition: string, district: string, purpose: string) {
  return [film, edition, district, purpose].join("/");
}

function group<T extends Grant | Hold>(rows: readonly T[]) {
  const result = new Map<string, T[]>();
  for (const row of rows) {
    const location = place(row.film, row.edition, row.district, row.use);
    const current = result.get(location) ?? [];
    current.push(row);
    result.set(location, current);
  }
  return result;
}

function routePlace(row: Route) {
  return [row.film, row.edition, row.district, row.track, row.equipment, row.mode].join("/");
}

function routeGroup(rows: readonly Route[]) {
  const result = new Map<string, Route[]>();
  for (const row of rows) {
    const location = routePlace(row);
    const current = result.get(location) ?? [];
    current.push(row);
    result.set(location, current);
  }
  return result;
}

function grantOrder(a: Grant, b: Grant) {
  return a.end - b.end || b.begin - a.begin || a.seats - b.seats ||
    order(reference(a), reference(b));
}

function routeEvidence(row: Route): RouteEvidence {
  return { mode: row.mode, track: row.track, device: row.equipment,
    reference: reference(row), version: row.version, origin: row.origin };
}

export class LicenceDesk {
  private readonly grants: Map<string, Grant[]>;
  private readonly holds: Map<string, Hold[]>;
  private readonly routes: Map<string, Route[]>;
  private readonly usages = new Map<string, number>();

  constructor(registry: Registry, private readonly policy: Policy) {
    this.grants = group(registry.grants);
    this.holds = group(registry.holds);
    this.routes = routeGroup(registry.routes);
  }

  private evidence(row: Grant, track: string): GrantEvidence {
    const ref = reference(row);
    return {
      holder: row.origin.partner,
      reference: ref,
      version: row.version,
      allowance: row.allowance,
      used: this.usages.get(ref) ?? 0,
      origin: row.origin,
      track,
      begin: row.begin,
      end: row.end,
    };
  }

  /**
   * A licence names one track. When a programme also carries auxiliary content
   * each output track is inspected on its own, so a playable main track or a
   * room that happens to list both tracks cannot stand in for the other.
   */
  private holder(rows: Grant[], holder: string, slot: Slot, request: Request, track: string): HolderResult {
    const scoped = rows.filter(row => row.origin.partner === holder && row.track === track);
    const covering = scoped.filter(row => contains(row, slot));
    const seating = covering.filter(row => row.seats >= request.seats).sort(grantOrder);
    const viable = seating.map(row => this.evidence(row, track));
    const selected = viable.find(row => row.used < row.allowance);
    const reason = selected ? "covered" : !scoped.length ? "missing" : !covering.length ? "window" :
      !seating.length ? "seats" : "exhausted";
    return { holder, track, reason, candidates: viable.length ? viable : covering.length ?
      covering.map(row => this.evidence(row, track)) : scoped.map(row => this.evidence(row, track)),
      ...(selected ? { selected } : {}) };
  }

  inspect(request: Request, slot: Slot, edition: string, tracks: readonly string[]) {
    const location = place(request.film, edition, slot.room.district, request.use);
    const available = this.grants.get(location) ?? [];
    const holds = (this.holds.get(location) ?? []).filter(row => intersects(row, slot))
      .map(row => ({ reference: reference(row), version: row.version, origin: row.origin }))
      .sort((a, b) => order(a.reference, b.reference));
    const holders = slot.film.holders.flatMap(holder =>
      tracks.map(track => this.holder(available, holder, slot, request, track)));
    return { holds, holders };
  }

  /** Equipment groups registered, hosted by the room and able to render the track. */
  supporting(slot: Slot, track: string) {
    return this.policy.equipment
      .filter(row => row.tracks.includes(track) && slot.room.equipment.includes(row.id))
      .map(row => row.id).sort(order);
  }

  /**
   * Confirmed equipment groups for an actual output track, read from the
   * handover filings that fall inside this slot. Nothing is inferred from the
   * room's track list alone.
   */
  confirmed(slot: Slot, mode: OutputMode, track: string): DeviceGroup[] {
    const found = new Map<string, RouteEvidence[]>();
    for (const device of this.supporting(slot, track)) {
      const key = [slot.film.id, slot.edition.id, slot.room.district, track, device, mode].join("/");
      const evidence = (this.routes.get(key) ?? []).filter(row => contains(row, slot)).map(routeEvidence);
      if (evidence.length) found.set(device, evidence);
    }
    return [...found].map(([device, evidence]) => ({ device, evidence }))
      .sort((a, b) => order(a.device, b.device));
  }

  commit(holders: readonly HolderResult[]) {
    const selected = holders.map(row => row.selected);
    if (selected.some(row => !row || (this.usages.get(row.reference) ?? 0) !== row.used ||
      row.used >= row.allowance)) {
      throw new Error("licence accounting changed before commitment");
    }
    for (const row of selected) {
      this.usages.set(row!.reference, row!.used + 1);
    }
  }

  usage() {
    return [...this.usages].sort(([a], [b]) => order(a, b))
      .map(([reference, count]) => ({ reference, count }));
  }
}
