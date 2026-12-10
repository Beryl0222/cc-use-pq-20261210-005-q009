import type { Origin } from "../exchange/delivery.js";
import { contains, intersects, type Use } from "../rights/catalogue.js";
import { order } from "../rights/check.js";
import { reference, type Grant, type Hold } from "../rights/filings.js";
import type { Registry } from "../rights/register.js";
import type { Request, Slot } from "./requests.js";

export interface GrantEvidence {
  holder: string;
  reference: string;
  version: number;
  allowance: number;
  used: number;
  origin: Origin;
}

export interface HoldEvidence {
  reference: string;
  version: number;
  origin: Origin;
}

export interface HolderResult {
  holder: string;
  reason: "covered" | "missing" | "window" | "seats" | "exhausted";
  candidates: GrantEvidence[];
  selected?: GrantEvidence;
}

function key(film: string, edition: string, district: string, purpose: string) {
  return [film, edition, district, purpose].join("/");
}

function group<T extends Grant | Hold>(rows: readonly T[]) {
  const result = new Map<string, T[]>();
  for (const row of rows) {
    const location = key(row.film, row.edition, row.district, row.use);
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

export class LicenceDesk {
  private readonly grants: Map<string, Grant[]>;
  private readonly holds: Map<string, Hold[]>;
  private readonly usages = new Map<string, number>();

  constructor(registry: Registry) {
    this.grants = group(registry.grants);
    this.holds = group(registry.holds);
  }

  private evidence(row: Grant): GrantEvidence {
    const ref = reference(row);
    return {
      holder: row.origin.partner,
      reference: ref,
      version: row.version,
      allowance: row.allowance,
      used: this.usages.get(ref) ?? 0,
      origin: row.origin,
    };
  }

  private holder(rows: Grant[], holder: string, slot: Slot, film: string, edition: string,
    track: string, seats: number, requestUse: Use): HolderResult {
    const scoped = rows.filter(row => row.origin.partner === holder && row.track === track &&
      row.film === film && row.edition === edition && row.use === requestUse);
    const covering = scoped.filter(row => contains(row, slot));
    const seating = covering.filter(row => row.seats >= seats).sort(grantOrder);
    const viable = seating.map(row => this.evidence(row));
    const selected = viable.find(row => row.used < row.allowance);
    const reason = selected ? "covered" : !scoped.length ? "missing" : !covering.length ? "window" :
      !seating.length ? "seats" : "exhausted";
    return { holder, reason, candidates: (viable.length ? viable : covering.length ?
      covering.map(row => this.evidence(row)) : scoped.map(row => this.evidence(row))),
      ...(selected ? { selected } : {}) };
  }

  private holdEvidence(location: string, slot: Slot): HoldEvidence[] {
    return (this.holds.get(location) ?? []).filter(row => intersects(row, slot))
      .map(row => ({ reference: reference(row), version: row.version, origin: row.origin }))
      .sort((a, b) => order(a.reference, b.reference));
  }

  inspect(request: Request, slot: Slot) {
    const location = key(request.film, request.edition, slot.room.district, request.use);
    const available = this.grants.get(location) ?? [];
    const holds = this.holdEvidence(location, slot);
    const holders = slot.film.holders.map(holder =>
      this.holder(available, holder, slot, request.film, request.edition, request.track, request.seats, request.use));
    return { holds, holders };
  }

  /**
   * Inspects every output track of one combo against the combo's own edition
   * and slot. Holds are edition/scope specific; every track needs every
   * co-holder covered. Nothing is consumed here.
   */
  inspectTracks(spec: { film: string; edition: string; district: string; use: Use; seats: number },
    slot: Slot, tracks: readonly string[]) {
    const location = key(spec.film, spec.edition, spec.district, spec.use);
    const available = this.grants.get(location) ?? [];
    const holds = this.holdEvidence(location, slot);
    const outputs = tracks.map(track => ({
      track,
      holders: slot.film.holders.map(holder =>
        this.holder(available, holder, slot, spec.film, spec.edition, track, spec.seats, spec.use)),
    }));
    return { holds, outputs };
  }

  commit(holders: HolderResult[]) {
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
