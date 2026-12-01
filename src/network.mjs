export const CONNECT_TIMEOUT=45000, REGISTER_TIMEOUT=10000, MAX_ATTEMPTS=3;
export const STARTUP_TIMEOUT=65000, RESUME_TIMEOUT=5000, PROTOCOL_VERSION=5;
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
  const dispose=()=>{if(closed)return;closed=true;for(const [name,fn] of handlers)pc.removeEventListener(name,fn);};
  conn.on("open",update);conn.on("close",dispose);snapshot.dispose=dispose;update();
  return snapshot;
}

export function createWebRtcPeer(Peer,id,options,{setTimer=(fn,ms)=>setTimeout(fn,ms),clearTimer=id=>clearTimeout(id)}={}){
  const events=new Map();let inner=null,timer=null,attempt=0,connecting=true,disconnected=true,destroyed=false,opened=false,innerEverOpened=false;
  const peer={get connecting(){return connecting;},get disconnected(){return disconnected;},get destroyed(){return destroyed;},get id(){return inner?.id;},
    on(name,fn){if(!events.has(name))events.set(name,[]);events.get(name).push(fn);return peer;},
    connect(remote,opts){if(destroyed||connecting||disconnected||!opened||!inner?.open)return null;return inner.connect(remote,opts);},
    reconnect(){if(!destroyed&&!connecting&&disconnected)start();},
    destroy(){if(destroyed)return;destroyed=true;connecting=false;disconnected=true;clearTimer(timer);timer=null;const old=inner;inner=null;try{old?.destroy();}catch{}}
  };
  function emit(name,...args){for(const fn of events.get(name)||[])fn(...args);}
  function start(){
    if(destroyed)return;
    const generation=++attempt;connecting=true;disconnected=true;opened=false;
    const current=()=>!destroyed&&generation===attempt;
    const fail=reason=>{if(!current()||!connecting)return;connecting=false;disconnected=true;opened=false;clearTimer(timer);timer=null;const old=inner;let preserved=false;if(old&&innerEverOpened&&!old.destroyed){try{old.disconnect();preserved=old.disconnected&&!old.destroyed;}catch{}}if(!preserved){inner=null;innerEverOpened=false;try{old?.destroy();}catch{}}emit("error",{type:reason});emit("disconnected");};
    clearTimer(timer);timer=setTimer(()=>fail("signaling-open-timeout"),15000);
    if(inner&&innerEverOpened&&!inner.destroyed&&inner.disconnected){
      try{inner.reconnect();return;}catch{const old=inner;inner=null;try{old.destroy();}catch{}}
    }
    const previous=inner;inner=null;innerEverOpened=false;try{previous?.destroy();}catch{}
    let candidate;try{candidate=new Peer(id,options);}catch{fail("signaling-create");return;}inner=candidate;
    const valid=()=>!destroyed&&inner===candidate;
    candidate.on("open",value=>{if(!valid()||!connecting)return;clearTimer(timer);timer=null;connecting=false;disconnected=false;opened=true;innerEverOpened=true;emit("open",value);});
    candidate.on("connection",c=>{if(valid()&&opened&&!disconnected)emit("connection",c);else try{c.close();}catch{}});
    candidate.on("disconnected",()=>{if(!valid()||disconnected&&!connecting)return;clearTimer(timer);timer=null;connecting=false;disconnected=true;opened=false;emit("disconnected");});
    candidate.on("close",()=>{if(!valid())return;inner=null;clearTimer(timer);timer=null;const notify=!disconnected||connecting;connecting=false;disconnected=true;opened=false;if(notify)emit("disconnected");});
    candidate.on("error",error=>{if(!valid())return;const type=error?.type||"signaling-error";if(["invalid-id","invalid-key","browser-incompatible","unavailable-id"].includes(type)){peer.destroy();emit("error",{type});return;}emit("error",{type});});
  }
  // Start after application handlers are attached, including synchronous constructor failure.
  timer=setTimer(()=>{timer=null;start();},0);
  return peer;
}
