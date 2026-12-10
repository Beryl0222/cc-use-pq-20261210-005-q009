import { contains, findEdition, interval, use, type Edition, type Film, type Interval, type Policy, type Room, type Use } from "../rights/catalogue.js";
import { distinct, fields, id, integer, list, obj, order } from "../rights/check.js";
import { readChoicePlan, readRequestPlan, type AccessPlan } from "./access.js";

export interface Option {
  id: string;
  room: string;
  start: number;
  /** Optional per-slot combo configuration (accessibility joint candidates). */
  plan?: AccessPlan;
}

export interface Request {
  id: string;
  film: string;
  edition: string;
  track: string;
  use: Use;
  seats: number;
  received: number;
  priority: number;
  window: Interval;
  choices: Option[];
  /** Present for accessibility joint candidates with ordered output combos. */
  plan?: AccessPlan;
}

export interface Booking extends Interval {
  id: string;
  room: string;
  /** Device groups already committed to this confirmed session (equipment loans). */
  devices?: string[];
}

export interface Programme {
  requests: Request[];
  bookings: Booking[];
}

function readChoice(value: unknown, requestDefaults: { edition: string; track: string }): Option {
  const source = obj(value, "screening choice");
  fields(source, ["id", "room", "start", "combos", "arrangements", "routes", "access", "accessibility", "joint",
    "edition", "mode", "output", "track", "tracks", "group", "device", "deviceGroup", "equipment"], "screening choice");
  const option: Option = {
    id: id(source.id, "choice id"),
    room: id(source.room, "room"),
    start: integer(source.start, "start minute", 0, 999999),
  };
  const plan = readChoicePlan(source, { edition: requestDefaults.edition, tracks: [requestDefaults.track] });
  if (plan) option.plan = plan;
  return option;
}

function readRequest(value: unknown): Request {
  const source = obj(value, "screening request");
  fields(source, ["id", "film", "edition", "track", "use", "seats", "received", "priority",
    "earliest", "latest", "choices", "access", "accessibility", "joint", "accessPlan", "inclusive",
    "combos", "arrangements", "routes", "configs"], "screening request");
  const edition = id(source.edition, "edition");
  const plan = readRequestPlan(source);
  const declaredTrack = source.track === undefined || source.track === null ? undefined : id(source.track, "track");
  const track = declaredTrack ?? plan?.required[0] ?? plan?.combos[0]?.tracks[0] ?? "main";
  const choices = list(source.choices, "choices", 1, 30, value => readChoice(value, { edition, track }));
  distinct(choices.map(choice => choice.id), "choice id within request");
  distinct(choices.map(choice => choice.room + "/" + choice.start), "room and start within request");
  const request: Request = {
    id: id(source.id, "request id"),
    film: id(source.film, "film"),
    edition,
    track,
    use: use(source.use),
    seats: integer(source.seats, "request seats", 1, 10000),
    received: integer(source.received, "request receipt"),
    priority: integer(source.priority, "priority", 1, 5),
    window: interval(source.earliest, source.latest),
    choices,
  };
  if (plan) request.plan = plan;
  return request;
}

function readBooking(value: unknown, rooms: Set<string>): Booking {
  const source = obj(value, "confirmed booking");
  fields(source, ["id", "room", "begin", "end", "device", "devices"], "confirmed booking");
  const room = id(source.room, "booking room");
  if (!rooms.has(room)) throw new Error("booking room is unregistered");
  const devices: string[] = [];
  if (source.device !== undefined) devices.push(id(source.device, "booking device"));
  if (source.devices !== undefined) {
    devices.push(...list(source.devices, "booking devices", 1, 16, item => id(item, "booking device")));
  }
  distinct(devices, "booking device within booking");
  return {
    id: id(source.id, "booking id"),
    room,
    ...interval(source.begin, source.end),
    ...(devices.length ? { devices } : {}),
  };
}

export function readProgramme(value: unknown, policy: Policy): Programme {
  const source = obj(value, "programme");
  fields(source, ["requests", "bookings"], "programme");
  const rooms = new Set(policy.rooms.map(room => room.id));
  const requests = list(source.requests, "requests", 0, 2500, readRequest);
  const bookings = list(source.bookings, "bookings", 0, 5000, value => readBooking(value, rooms));
  distinct(requests.map(request => request.id), "request");
  distinct(bookings.map(booking => booking.id), "booking");
  bookings.sort((a, b) => a.begin - b.begin || order(a.room, b.room) || order(a.id, b.id));
  return { requests, bookings };
}

export function requestOrder(a: Request, b: Request) {
  return b.priority - a.priority || a.received - b.received || order(a.id, b.id);
}

export interface Slot extends Interval {
  room: Room;
  film: Film;
  edition: Edition;
}

export type SlotCheck =
  | { ok: true; slot: Slot }
  | { ok: false; code: string };

export function resolveSlot(policy: Policy, request: Request, option: Option): SlotCheck {
  const material = findEdition(policy, request.film, request.edition);
  if (!material) return { ok: false, code: "edition_unknown" };
  const room = policy.rooms.find(row => row.id === option.room);
  if (!room) return { ok: false, code: "room_unknown" };
  if (!room.tracks.includes(request.track) || !material.edition.tracks.includes(request.track)) {
    return { ok: false, code: "track_unavailable" };
  }
  if (request.seats > room.capacity) return { ok: false, code: "room_capacity" };
  const time = { begin: option.start, end: option.start + material.edition.runtime };
  if (!contains(request.window, time)) return { ok: false, code: "outside_window" };
  return { ok: true, slot: { ...material, ...time, room } };
}
