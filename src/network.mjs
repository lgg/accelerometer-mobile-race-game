export const CONNECT_TIMEOUT=45000, REGISTER_TIMEOUT=10000, MAX_ATTEMPTS=3;
export const STARTUP_TIMEOUT=65000, RESUME_TIMEOUT=5000, PROTOCOL_VERSION=3;
export const RECONNECT_GRACE=60000, HEARTBEAT_INTERVAL=2000, HOST_STALE=25000, CLIENT_STALE=18000;
export function registrationState(message,playerId=null){
  if(!message||!["welcome","state"].includes(message.type)||typeof message.id!=="string"||! /^[a-f0-9]{32}$/.test(message.id)||(playerId!==null&&message.id!==playerId)||!Array.isArray(message.state?.players))return null;
  const player=message.state.players.find(p=>p?.id===message.id&&!p.bot);return player?{id:message.id,confirmed:player.connected===true}:null;
}
export function iceConfig(mode="auto",custom=null){
  const iceServers=[{urls:["stun:stun.l.google.com:19302","stun:stun.cloudflare.com:3478"]}];
  if(mode!=="direct")iceServers.push({urls:["turn:eu-0.turn.peerjs.com:3478","turn:us-0.turn.peerjs.com:3478"],username:"peerjs",credential:"peerjsp"});
  if(custom)iceServers.push(custom);
  return {iceServers,iceTransportPolicy:mode==="relay"?"relay":"all",sdpSemantics:"unified-plan"};
}
export function readTurn(url,username,credential){
  url=url.trim();
  if(!url&&!username&&!credential)return null;
  if(!/^turns?:[^\s/?#]+(?::\d+)?(?:\?transport=(?:udp|tcp))?$/i.test(url)||!username||!credential)throw Error("Enter a TURN/TURNS URL, username and password.");
  return {urls:url,username,credential};
}
export function monitorConnection(conn,report){
  if(conn.transport==="relay"){const status=()=>["Encrypted WebSocket relay",conn.stage||"awaiting host","open requests "+(conn.openAttempts||0),"last RX "+(conn.lastReceived||"none")].join(" · ");report(status());conn.on("open",()=>report(status()));conn.on("diagnostic",()=>report(status()));return status;}
  const pc=conn.peerConnection;if(!pc)return ()=>"Peer connection not created yet";
  const types=new Set();let error="",closed=false;
  const snapshot=()=>["ICE "+(pc.iceConnectionState||"unknown"),"gathering "+(pc.iceGatheringState||"unknown"),"signaling "+(pc.signalingState||"unknown"),"channel "+(conn.dataChannel?.readyState||"pending"),"candidates "+([...types].join(", ")||"none"),error].filter(Boolean).join(" · ");
  const update=()=>{if(!closed)report(snapshot());};
  const candidate=e=>{if(e.candidate){const t=e.candidate.type||e.candidate.candidate?.match(/ typ (host|srflx|prflx|relay)\b/)?.[1];if(t)types.add(t);}update();};
  const failure=e=>{error="ICE error "+(Number.isFinite(e.errorCode)?e.errorCode:"unknown");update();};
  const handlers=[["icecandidate",candidate],["icecandidateerror",failure],["iceconnectionstatechange",update],["icegatheringstatechange",update],["connectionstatechange",update],["signalingstatechange",update]];
  for(const [name,fn] of handlers)pc.addEventListener(name,fn);
  conn.on("open",update);conn.on("close",()=>{closed=true;for(const [name,fn] of handlers)pc.removeEventListener(name,fn);});update();
  return snapshot;
}
