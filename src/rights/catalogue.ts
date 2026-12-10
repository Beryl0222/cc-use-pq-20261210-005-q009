import { distinct,fields,id,integer,list,obj,order,words } from "./check.js";

export interface Room {
  id:string;
  district:string;
  capacity:number;
  tracks:string[];
}
export interface Edition {
  id:string;
  runtime:number;
  tracks:string[];
}
export interface Film {
  id:string;
  title:string;
  holders:string[];
  editions:Edition[];
}
/** A device group catalogued in the policy directory (the handover flow is the primary confirmation source). */
export interface PolicyDeviceGroup {
  group:string;
  room:string|null;
  outputs:string[];
}
export interface Policy {
  festival:string;
  partners:string[];
  rooms:Room[];
  films:Film[];
  devices:PolicyDeviceGroup[];
}
export interface Interval { begin:number; end:number }

function keys(value:unknown,name:string,min:number,max:number) {
  const all=list(value,name,min,max,item=>id(item,name));
  distinct(all,name);
  return all.sort(order);
}

function edition(value:unknown):Edition {
  const source=obj(value,"edition");
  fields(source,["id","runtime","tracks"],"edition");
  return {id:id(source.id,"edition"),runtime:integer(source.runtime,"runtime",1,300),
    tracks:keys(source.tracks,"edition track",1,12)};
}

function film(value:unknown, partners:Set<string>):Film {
  const source=obj(value,"film");
  fields(source,["id","title","holders","editions"],"film");
  const holders=keys(source.holders,"holder",1,16);
  if (holders.some(holder=>!partners.has(holder))) throw new Error("film has unregistered holder");
  const editions=list(source.editions,"editions",1,24,edition);
  distinct(editions.map(row=>row.id),"edition");
  return {id:id(source.id,"film"),title:words(source.title,"title"),holders,
    editions:editions.sort((a,b)=>order(a.id,b.id))};
}

function room(value:unknown):Room {
  const source=obj(value,"room");
  fields(source,["id","district","capacity","tracks"],"room");
  return {id:id(source.id,"room"),district:id(source.district,"district"),
    capacity:integer(source.capacity,"capacity",1,10000),tracks:keys(source.tracks,"room track",1,16)};
}

function deviceGroup(value:unknown, rooms:Set<string>):PolicyDeviceGroup {
  const source=obj(value,"device group");
  fields(source,["id","group","groupId","room","roomId","tracks","outputs","outputTracks","streams","note","label"],"device group");
  const groupValue=source.group ?? source.id ?? source.groupId;
  const group=id(groupValue,"device group");
  const roomValue=source.room ?? source.roomId;
  const room=roomValue===undefined||roomValue===null||roomValue===""?null:id(roomValue,"device room");
  if (room && !rooms.has(room)) throw new Error("device group room is unregistered");
  const rawOutputs=source.outputs ?? source.outputTracks ?? source.tracks ?? source.streams;
  const outputs=Array.isArray(rawOutputs)
    ? list(rawOutputs,"device output tracks",1,16,item=>id(item,"device output track"))
    : String(rawOutputs ?? "").split(/[|;,]/).map(part=>part.trim()).filter(Boolean)
      .map(part=>id(part,"device output track"));
  distinct(outputs,"device output tracks");
  if (!outputs.length) throw new Error("device group lists no output track");
  return {group,room,outputs};
}

export function readPolicy(value:unknown):Policy {
  const source=obj(value,"policy");
  fields(source,["festival","partners","rooms","films","devices","deviceGroups","equipment","groups"],"policy");
  const partners=keys(source.partners,"partner",1,120);
  const known=new Set(partners);
  const rooms=list(source.rooms,"rooms",1,50,room);
  const roomIds=new Set(rooms.map(row=>row.id));
  const films=list(source.films,"films",1,250,item=>film(item,known));
  distinct(rooms.map(row=>row.id),"room");
  distinct(films.map(row=>row.id),"film");
  const deviceRaw=source.devices ?? source.deviceGroups ?? source.equipment ?? source.groups;
  const devices=deviceRaw===undefined?[]:list(deviceRaw,"policy devices",0,200,item=>deviceGroup(item,roomIds));
  distinct(devices.map(row=>row.group),"policy device group");
  return {festival:id(source.festival,"festival"),partners,rooms:rooms.sort((a,b)=>order(a.id,b.id)),
    films:films.sort((a,b)=>order(a.id,b.id)),devices:devices.sort((a,b)=>order(a.group,b.group))};
}

export function interval(begin:unknown,end:unknown):Interval {
  const first=integer(begin,"begin minute",0,999999);
  return {begin:first,end:integer(end,"end minute",first+1)};
}

export function intersects(a:Interval,b:Interval) {
  return a.begin<b.end&&b.begin<a.end;
}

export function contains(outer:Interval,inner:Interval) {
  return outer.begin<=inner.begin&&outer.end>=inner.end;
}

export type Use="lesson"|"public";
export function use(value:unknown):Use {
  if (value!=="lesson"&&value!=="public") throw new Error("unrecognized screening use");
  return value;
}

export function findEdition(policy:Policy,work:string,variant:string) {
  const film=policy.films.find(row=>row.id===work);
  const edition=film?.editions.find(row=>row.id===variant);
  return film&&edition?{film,edition}:null;
}
