import { distinct, id, integer, list, obj, words } from "../rights/check.js";

/**
 * Accessibility joint screening plan.
 *
 * A joint candidate must deliver the main language track AND auxiliary content
 * at the same time. It is realised through an ordered list of combos tried
 * inside each candidate slot:
 *   - "split"    : separate split-route device group outputs every listed track;
 *   - "embedded" : a backup edition with the auxiliary content embedded, so the
 *                  combo projects a single (often `main`) output;
 *   - "single"   : an ordinary one-track programme (the legacy path).
 *
 * The first combo whose slot, room, device and every output licence check
 * passes is selected. Unselected combos never commit licences or devices.
 */

export type ComboMode = "single" | "split" | "embedded";

export interface Combo {
  id: string;
  mode: ComboMode;
  /** Film id; defaults to the request film (the backup is another edition). */
  film?: string;
  edition: string;
  /** Actual output tracks; each one needs every co-holder's valid grant. */
  tracks: string[];
  /** Auxiliary tracks baked into an embedded edition (descriptive/provenance). */
  embedded: string[];
  /** Confirmed device group for device-backed output (split or otherwise). */
  group?: string;
  label?: string;
}

export interface AccessPlan {
  /** Tracks the joint candidate promises to deliver (advertised requirement). */
  required: string[];
  combos: Combo[];
}

const MODE_ALIASES: Record<string, ComboMode> = {
  single: "single", plain: "single", normal: "single", ordinary: "single",
  "单轨": "single", "普通": "single", "常规": "single",
  split: "split", "split-stream": "split", splitstream: "split", "split_stream": "split",
  separate: "split", separated: "split", device: "split", devices: "split", dual: "split",
  "分路": "split", "分路设备": "split", "分路输出": "split", "独立输出": "split", "多路": "split",
  embedded: "embedded", embed: "embedded", integrated: "embedded", "built-in": "embedded",
  builtin: "embedded", backup: "embedded", fallback: "embedded", inclusive: "embedded",
  "内嵌": "embedded", "内置": "embedded", "内嵌辅助": "embedded", "备用": "embedded",
  "备用版本": "embedded",
};

function normalizeMode(value: unknown, hints: { group?: string; trackCount: number; embedded: string[] }): ComboMode {
  if (value === undefined || value === null || value === "") {
    if (hints.embedded.length) return "embedded";
    if (hints.group && hints.trackCount > 1) return "split";
    return hints.group ? "split" : "single";
  }
  const token = String(value).trim().toLowerCase();
  const mapped = MODE_ALIASES[token] ?? MODE_ALIASES[String(value).trim()];
  if (!mapped) throw new Error("unrecognized combo output mode " + String(value));
  return mapped;
}

function firstKey(source: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) if (source[key] !== undefined) return source[key];
  return undefined;
}

function readTrackList(value: unknown, name: string): string[] {
  if (value === undefined) return [];
  if (typeof value === "string") {
    return value.split(/[|;,]/).map(part => part.trim()).filter(Boolean).map(part => id(part, name));
  }
  return list(value, name, 1, 16, item => id(item, name));
}

export interface ComboDefaults {
  edition: string;
  tracks: string[];
}

export function readCombo(value: unknown, defaults: ComboDefaults): Combo {
  const source = obj(value, "screening combo");
  const comboId = id(firstKey(source, ["id", "combo", "comboId", "key", "name"]), "combo id");
  const labelValue = firstKey(source, ["label", "title", "description", "note"]);
  const label = labelValue === undefined ? undefined : words(labelValue, "combo label", 120);
  const editionValue = firstKey(source, ["edition", "editionId", "version", "variant"]);
  const edition = id(editionValue === undefined ? defaults.edition : editionValue, "combo edition");
  const filmValue = firstKey(source, ["film", "filmId", "work"]);
  const film = filmValue === undefined ? undefined : id(filmValue, "combo film");
  const singleTrack = firstKey(source, ["track"]);
  let tracks = readTrackList(firstKey(source, ["tracks", "outputs", "outputTracks", "streams", "channels", "audioTracks"]), "combo track");
  if (!tracks.length && singleTrack !== undefined) tracks = [id(singleTrack, "combo track")];
  if (!tracks.length) tracks = [...defaults.tracks];
  distinct(tracks, "combo output track");
  const embedded = readTrackList(firstKey(source, ["embedded", "embeddedTracks", "builtIn", "builtInTracks", "auxiliary", "auxTracks", "caption"]), "embedded track");
  distinct(embedded, "embedded track");
  const groupValue = firstKey(source, ["group", "groupid", "groupId", "deviceGroup", "device", "equipment", "gear", "deviceGroupId"]);
  const group = groupValue === undefined || groupValue === null || groupValue === ""
    ? undefined : id(groupValue, "device group");
  const mode = normalizeMode(firstKey(source, ["mode", "output", "method", "route", "kind", "type", "outputMode", "delivery"]),
    { group, trackCount: tracks.length, embedded });
  return { id: comboId, mode, edition, tracks, embedded, ...(film ? { film } : {}), ...(group ? { group } : {}), ...(label ? { label } : {}) };
}

function comboArray(raw: unknown): unknown[] | null {
  if (raw === undefined || raw === null) return null;
  if (Array.isArray(raw)) return raw;
  const source = obj(raw, "access plan");
  for (const key of ["combos", "arrangements", "routes", "options", "configs", "variants", "plans"]) {
    if (Array.isArray(source[key])) return source[key] as unknown[];
  }
  if (source.id !== undefined || source.edition !== undefined || source.mode !== undefined ||
    source.tracks !== undefined || source.outputs !== undefined || source.group !== undefined) {
    return [raw];
  }
  return null;
}

export function readAccessPlan(raw: unknown, defaults: ComboDefaults): AccessPlan | undefined {
  const items = comboArray(raw);
  if (!items || !items.length) return undefined;
  const combos = list(items, "access combos", 1, 12, item => readCombo(item, defaults));
  distinct(combos.map(combo => combo.id), "combo id within request");
  const requiredRaw = typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? firstKey(raw as Record<string, unknown>, ["required", "needs", "requiredTracks", "tracks", "outputs"])
    : undefined;
  let required = readTrackList(requiredRaw, "required output track");
  if (!required.length) required = [...new Set(combos.flatMap(combo => combo.tracks))];
  distinct(required, "required output track");
  return { required, combos };
}

/** Reads the optional joint plan attached directly to a request object. */
export function readRequestPlan(source: Record<string, unknown>): AccessPlan | undefined {
  const defaults: ComboDefaults = {
    edition: id(source.edition ?? "Full", "request edition"),
    tracks: [source.track === undefined || source.track === null ? "main" : id(source.track, "request track")],
  };
  const nested = firstKey(source, ["access", "accessibility", "joint", "accessPlan", "inclusive"]);
  return readAccessPlan(nested, defaults) ??
    readAccessPlan(firstKey(source, ["combos", "arrangements", "routes", "configs"]), defaults);
}

/** Reads a plan or a single configuration carried by one candidate slot. */
export function readChoicePlan(source: Record<string, unknown>, requestDefaults: ComboDefaults): AccessPlan | undefined {
  const nested = firstKey(source, ["combos", "arrangements", "routes", "access", "accessibility", "joint"]);
  if (nested !== undefined) return readAccessPlan(nested, requestDefaults);
  const hasConfig = ["edition", "mode", "output", "track", "tracks", "group", "device", "deviceGroup", "equipment"]
    .some(key => source[key] !== undefined);
  if (!hasConfig) return undefined;
  const combo = readCombo(source, requestDefaults);
  return { required: [...combo.tracks], combos: [combo] };
}

/** Stable ordering rank for the blocking stage of a combo. */
export const COMBO_CODE_RANK: Record<string, number> = {
  edition_unknown: 0,
  room_unknown: 1,
  track_unavailable: 2,
  room_capacity: 3,
  outside_window: 4,
  room_busy: 5,
  device_required: 6,
  device_unconfirmed: 7,
  device_room: 8,
  device_outputs: 9,
  device_busy: 10,
  held: 11,
  rights_missing: 12,
  available: 13,
};

export function aggregateComboCode(codes: readonly string[]): string {
  const known = codes.filter(code => code !== "available");
  const pool = known.length ? known : [...codes];
  return pool.slice().sort((a, b) => (COMBO_CODE_RANK[a] ?? 99) - (COMBO_CODE_RANK[b] ?? 99) || (a < b ? -1 : a > b ? 1 : 0))[0]
    ?? "rights_missing";
}

/** Re-exported for callers that build integer fields in fixtures. */
export { integer };
