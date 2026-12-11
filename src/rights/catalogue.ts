import { distinct,fields,id,integer,list,obj,order,words } from "./check.js";

export interface Room {
  id:string;
  district:string;
  capacity:number;
  tracks:string[];
  equipment:string[];
}
export interface Edition {
  id:string;
  runtime:number;
  tracks:string[];
  embedded:string[];
}
export interface Film {
  id:string;
  title:string;
  holders:string[];
  editions:Edition[];
}
/** Named playback/split device groups a room can host. */
export interface Equipment {
  id:string;
  tracks:string[];
}
export interface Policy {
  festival:string;
  partners:string[];
  rooms:Room[];
  equipment:Equipment[];
  films:Film[];
}
export interface Interval { begin:number; end:number }

function keys(value:unknown,name:string,min:number,max:number) {
  const all=list(value,name,min,max,item=>id(item,name));
  distinct(all,name);
  return all.sort(order);
}

function edition(value:unknown):Edition {
  const source=obj(value,"edition");
  fields(source,["id","runtime","tracks","embedded"],"edition");
  const tracks=keys(source.tracks,"edition track",1,12);
  const embedded=source.embedded===undefined?[]:keys(source.embedded,"embedded track",0,12);
  if (embedded.some(track=>!tracks.includes(track))) throw new Error("embedded track is not on the edition");
  return {id:id(source.id,"edition"),runtime:integer(source.runtime,"runtime",1,300),tracks,embedded};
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

function room(value:unknown, equipment:Set<string>):Room {
  const source=obj(value,"room");
  fields(source,["id","district","capacity","tracks","equipment"],"room");
  const devices=source.equipment===undefined?[]:keys(source.equipment,"room equipment",0,16);
  if (devices.some(device=>!equipment.has(device))) throw new Error("room lists unregistered equipment");
  return {id:id(source.id,"room"),district:id(source.district,"district"),
    capacity:integer(source.capacity,"capacity",1,10000),tracks:keys(source.tracks,"room track",1,16),equipment:devices};
}

function device(value:unknown):Equipment {
  const source=obj(value,"equipment");
  fields(source,["id","tracks"],"equipment");
  return {id:id(source.id,"equipment"),tracks:keys(source.tracks,"equipment track",1,16)};
}

export function readPolicy(value:unknown):Policy {
  const source=obj(value,"policy");
  fields(source,["festival","partners","rooms","equipment","films"],"policy");
  const partners=keys(source.partners,"partner",1,120);
  const known=new Set(partners);
  const equipment=source.equipment===undefined?[]:list(source.equipment,"equipment",0,40,device);
  distinct(equipment.map(row=>row.id),"equipment");
  const devices=new Set(equipment.map(row=>row.id));
  const rooms=list(source.rooms,"rooms",1,50,item=>room(item,devices));
  const films=list(source.films,"films",1,250,item=>film(item,known));
  distinct(rooms.map(row=>row.id),"room");
  distinct(films.map(row=>row.id),"film");
  return {festival:id(source.festival,"festival"),partners,
    rooms:rooms.sort((a,b)=>order(a.id,b.id)),
    equipment:equipment.sort((a,b)=>order(a.id,b.id)),
    films:films.sort((a,b)=>order(a.id,b.id))};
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
