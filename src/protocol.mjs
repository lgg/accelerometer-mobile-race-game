export const ROOM_SIZES=Object.freeze([4,8,12,16]),DEFAULT_ROOM_SIZE=8,MAX_PLAYERS=16,MAX_ROOM_CHANNELS=MAX_PLAYERS*3;
export const RACER_COLORS=Object.freeze(["mint","blue","pink","gold","violet","orange","cyan","lime","red","indigo","teal","rose","amber","sky","lavender","olive"]);
const phases=new Set(["lobby","countdown","running","finished"]),colors=new Set(RACER_COLORS);
export function parseInvite(input){
  if(typeof input!=="string")return "";
  let value=input.trim();
  if(/^https?:\/\//i.test(value)){const query=value.split("#")[0].split("?")[1]||"";const match=query.match(/(?:^|&)room=(mr-(?:r-)?[a-f0-9]{32})(?:&|$)/i);value=match?.[1]||"";}
  value=value.toLowerCase();return /^mr-(?:r-)?[a-f0-9]{32}$/.test(value)?value:"";
}
export function validateState(state){
  if(!state||!phases.has(state.phase)||!Number.isSafeInteger(state.round)||state.round<0||![60,100,150].includes(state.target)||![30,45,60].includes(state.seconds)||!Number.isFinite(state.remaining)||state.remaining<0||state.remaining>(state.phase==="countdown"?3000:state.phase==="running"?state.seconds*1000:0)||!Number.isInteger(state.maxPlayers)||state.maxPlayers<1||state.maxPlayers>MAX_PLAYERS||!Array.isArray(state.players)||state.players.length>state.maxPlayers)return false;
  if(!Array.from(state.players).every(p=>p&&typeof p.id==="string"&&p.id.length>0&&p.id.length<=80&&typeof p.name==="string"&&p.name.length>0&&p.name.length<=24&&colors.has(p.color)&&typeof p.connected==="boolean"&&typeof p.bot==="boolean"&&Number.isSafeInteger(p.score)&&p.score>=0&&p.score<=state.target&&(!["lobby","countdown"].includes(state.phase)||p.score===0)&&(!p.bot||p.connected)))return false;
  return new Set(state.players.map(p=>p.id)).size===state.players.length&&new Set(state.players.map(p=>p.color)).size===state.players.length&&(state.winner===null||(state.phase==="finished"&&state.players.some(p=>p.id===state.winner&&p.score>0)));
}
export function acceptState(previous,next){
  if(!previous)return true;
  if(next.maxPlayers!==previous.maxPlayers||next.target!==previous.target||next.seconds!==previous.seconds||next.round<previous.round)return false;
  if(next.round>previous.round)return true;
  const rank={countdown:0,running:1,finished:2,lobby:3};
  if(rank[next.phase]<rank[previous.phase])return false;
  if(next.phase===previous.phase&&["running","countdown"].includes(next.phase)&&next.remaining>previous.remaining)return false;
  if(previous.phase!=="lobby"&&next.phase!=="lobby"){
    const roster=new Map(previous.players.map(p=>[p.id,p]));
    if(next.players.length!==roster.size||next.players.some(p=>{const old=roster.get(p.id);return !old||p.name!==old.name||p.color!==old.color||p.bot!==old.bot||p.score<old.score||previous.phase==="finished"&&p.score!==old.score;}))return false;
    if(previous.phase==="finished"&&next.winner!==previous.winner)return false;
  }
  return true;
}

export function parseShortCode(value){if(typeof value!=="string"||!/^[0-9\s-]+$/.test(value))return "";const digits=value.replace(/[\s-]/g,"");return /^\d{8}$/.test(digits)?digits:"";}
export function formatShortCode(value){const digits=parseShortCode(value);return digits?digits.slice(0,4)+" "+digits.slice(4):"";}
export function newShortCode(webcrypto=globalThis.crypto){const a=new Uint32Array(1);do{webcrypto.getRandomValues(a);}while(a[0]>=4200000000);return String(a[0]%100000000).padStart(8,"0");}
