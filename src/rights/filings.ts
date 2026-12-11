import type { Entry, Origin } from "../exchange/delivery.js";
import { id,integer,words } from "./check.js";
import { interval,use,type Interval,type Use } from "./catalogue.js";

interface Revision {
  key:string;
  version:number;
  received:number;
  origin:Origin;
}

export interface Grant extends Revision,Interval {
  kind:"grant";
  film:string;
  edition:string;
  district:string;
  track:string;
  use:Use;
  seats:number;
  allowance:number;
  note:string;
}

export interface Hold extends Revision,Interval {
  kind:"hold";
  film:string;
  edition:string;
  district:string;
  use:Use;
  note:string;
}

/** Confirms one actual output track and the equipment group rendering it. */
export interface Route extends Revision,Interval {
  kind:"route";
  film:string;
  edition:string;
  district:string;
  track:string;
  equipment:string;
  mode:"split"|"embedded";
  note:string;
}

export interface Cancel extends Revision {
  kind:"cancel";
  target:"grant"|"hold"|"route";
  reason:string;
}

export type Filing=Grant|Hold|Route|Cancel;

export function filing(item:Entry,received:number):Filing {
  const [kind,key,version,...cells]=item.cells;
  const base={key:id(key,"filing id"),version:integer(version,"version",1,99999),origin:item.origin,received};
  if (kind==="GRANT"&&cells.length===10) {
    const [film,edition,district,track,purpose,begin,end,seats,allowance,note]=cells;
    return {...base,kind:"grant",film:id(film,"film"),edition:id(edition,"edition"),district:id(district,"district"),
      track:id(track,"track"),use:use(purpose),...interval(begin,end),seats:integer(seats,"seats",1,10000),
      allowance:integer(allowance,"allowance",1,999),note:words(note,"reason")};
  }
  if (kind==="HOLD"&&cells.length===7) {
    const [film,edition,district,purpose,begin,end,note]=cells;
    return {...base,kind:"hold",film:id(film,"film"),edition:id(edition,"edition"),district:id(district,"district"),
      use:use(purpose),...interval(begin,end),note:words(note,"reason")};
  }
  if (kind==="ROUTE"&&cells.length===9) {
    const [film,edition,district,track,equipment,mode,begin,end,note]=cells;
    if (mode!=="split"&&mode!=="embedded") throw new Error("unrecognized route mode");
    return {...base,kind:"route",film:id(film,"film"),edition:id(edition,"edition"),district:id(district,"district"),
      track:id(track,"track"),equipment:id(equipment,"equipment"),mode,...interval(begin,end),note:words(note,"route note")};
  }
  if (kind==="CANCEL"&&cells.length===2) {
    const [target,reason]=cells;
    if (target!=="grant"&&target!=="hold"&&target!=="route") throw new Error("unrecognized cancellation target");
    return {...base,kind:"cancel",target,reason:words(reason,"reason")};
  }
  throw new Error("unrecognized filing shape");
}

export function reference(row:Filing) {
  return [row.origin.partner,row.kind==="cancel"?row.target:row.kind,row.key].join("/");
}

export function scope(row:Grant|Hold|Route) {
  return row.kind==="route"
    ? [row.film,row.edition,row.district,row.track,row.equipment,row.mode].join("/")
    : [row.film,row.edition,row.district,row.use].join("/");
}
