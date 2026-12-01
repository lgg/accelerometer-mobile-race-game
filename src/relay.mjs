import {MAX_ROOM_CHANNELS} from './protocol.mjs?v=1.1.3';
export const RELAY_URL="wss://broker.emqx.io:8084/mqtt";
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
const unhex=s=>Uint8Array.from(s.match(/../g)||[],v=>parseInt(v,16));
const idPattern=/^[a-f0-9]{32}$/;
const dataStreams=new Set(["hello","welcome","reject","leave","room-closed","state","heartbeat","move"]);
export function acceptRelayPacket(connection,packet){
  if(!Number.isSafeInteger(packet?.seq)||packet.seq<1)return false;
  if(packet.kind!=="data"&&packet.kind!=="close")return false;
  const stream=packet.kind==="close"?"close":packet.data?.type==="state"&&typeof packet.data.sync==="string"?"sync":dataStreams.has(packet.data?.type)?packet.data.type:"data";
  const previous=connection.received.get(stream)||0;
  if(packet.seq<=previous)return false;
  connection.received.set(stream,packet.seq);return true;
}
class Emitter{
  constructor(){this.events=new Map();}
  on(name,fn){if(!this.events.has(name))this.events.set(name,[]);this.events.get(name).push(fn);return this;}
  emit(name,...args){for(const fn of this.events.get(name)||[])fn(...args);}
}
export async function makeRoomCipher(room,webcrypto=globalThis.crypto){
  if(!/^mr-r-[a-f0-9]{32}$/.test(room))throw Error("Invalid relay room");
  if(!webcrypto?.subtle)throw Error("Compatibility mode requires HTTPS and Web Crypto.");
  const enc=new TextEncoder(),dec=new TextDecoder();
  const hash=s=>webcrypto.subtle.digest("SHA-256",enc.encode(s));
  const topic="motionrace/demo/v1/"+hex(await hash("topic:"+room));
  const key=await webcrypto.subtle.importKey("raw",await hash("key:"+room),{name:"AES-GCM"},false,["encrypt","decrypt"]);
  return {topic,async seal(message,destination){
    const iv=webcrypto.getRandomValues(new Uint8Array(12));
    const data=await webcrypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode(destination)},key,enc.encode(JSON.stringify(message)));
    return hex(iv)+":"+hex(data);
  },async open(payload,destination){
    if(typeof payload!=="string"||payload.length>24000||!/^([a-f0-9]{24}):([a-f0-9]{32,})$/.test(payload))return null;
    const [iv,body]=payload.split(":");if(body.length%2)return null;
    try{const data=await webcrypto.subtle.decrypt({name:"AES-GCM",iv:unhex(iv),additionalData:enc.encode(destination)},key,unhex(body));return JSON.parse(dec.decode(data));}catch{return null;}
  }};
}
export function createRelayPeer({room,host,mqtt,webcrypto=globalThis.crypto,url=RELAY_URL,ackClock={now:()=>performance.now(),setTimeout:(fn,delay)=>setTimeout(fn,delay),clearTimeout:id=>clearTimeout(id)}}){
  const peer=new Emitter();peer.destroyed=false;peer.disconnected=true;peer.transport="relay";
  const random=()=>hex(webcrypto.getRandomValues(new Uint8Array(16)));
  const endpoint=host?"host":random();peer.id=host?room:endpoint;
  const connections=new Map(),retired=new Set(),pendingSnapshots=new Map();let client,cipher,subscribed=false,rx=Promise.resolve(),tx=Promise.resolve(),incoming=0,queued=0,volatilePending=new Map(),reliablePending=new Map(),ackSequence=0,epoch=0,connecting=false,connectTimer=null,closing=false,graceTimer=null,brokerFailure=null,ackTimer=null;
  const destination=id=>cipher.topic+"/"+id;
  function notifyError(type){if(!peer.destroyed)peer.emit("error",{type});}
  function send(to,packet){
    const reliable=packet.kind!=="data"||["hello","welcome","reject","leave","room-closed"].includes(packet.data?.type);
    if(!subscribed||!client?.connected)return false;
    const snapshot=host&&packet.kind==="data"&&packet.data?.type==="state"&&packet.data.sync==null&&Number.isSafeInteger(packet.data.state?.round)&&typeof packet.data.state.phase==="string";
    const snapshotKey=snapshot?to+":"+packet.channel:null,previous=snapshot?pendingSnapshots.get(snapshotKey):null;
    if(previous&&previous.packet.data.state.round===packet.data.state.round&&previous.packet.data.state.phase===packet.data.state.phase){previous.packet=packet;return true;}
    if(!snapshot)pendingSnapshots.delete(to+":"+packet.channel);
    if(queued>=(host?(reliable?256:192):(reliable?128:96))||!reliable&&volatilePending.size>=(host?96:32))return false;
    if(reliable&&reliablePending.size>=(host?128:64)){brokerFailure?.("relay-ack-backlog");return false;}
    const generation=epoch,ackId=++ackSequence,slot={packet};queued++;if(snapshot)pendingSnapshots.set(snapshotKey,slot);
    (reliable?reliablePending:volatilePending).set(ackId,ackClock.now());armAckWatch(generation);
    let completed=false;const complete=error=>{
      if(completed||generation!==epoch)return;completed=true;
      (reliable?reliablePending:volatilePending).delete(ackId);armAckWatch(generation);
      if(error)brokerFailure?.("relay-publish");
    };
    tx=tx.then(async()=>{
      if(snapshot&&pendingSnapshots.get(snapshotKey)===slot)pendingSnapshots.delete(snapshotKey);
      if(peer.destroyed||generation!==epoch||!subscribed||!client?.connected||snapshot&&!connections.has(snapshotKey)){complete();return;}
      const topic=destination(to),payload=await cipher.seal(slot.packet,topic);
      if(!peer.destroyed&&generation===epoch&&subscribed&&client?.connected)client.publish(topic,payload,{qos:reliable?1:0,retain:false},complete);
      else complete();
    }).catch(()=>{if(generation===epoch){complete();brokerFailure?.("relay-send");}}).finally(()=>{if(generation===epoch)queued--;});return true;
  }
  function newConnection(remote,channel){
    const c=new Emitter();c.peer=remote;c.transport="relay";c.open=false;c.channel=channel;c.tx=0;c.received=new Map();c.closed=false;c.stage="created";c.openAttempts=0;c.lastReceived="none";
    const key=remote+":"+channel;connections.set(key,c);
    c.send=data=>c.open&&!c.closed?send(remote,{kind:"data",from:endpoint,channel,seq:++c.tx,data}):false;
    c.close=(remoteClose=false)=>{if(c.closed)return;c.closed=true;c.open=false;c.stage=remoteClose?"remote closed":"closed";if(c.openTimer)clearInterval(c.openTimer);connections.delete(key);pendingSnapshots.delete(key);retired.add(key);if(retired.size>256)retired.delete(retired.values().next().value);
      if(!remoteClose)send(remote,{kind:"close",from:endpoint,channel,seq:++c.tx});c.emit("close");};
    c.activate=()=>{if(!c.closed&&!c.open){c.open=true;c.stage="channel open";if(c.openTimer)clearInterval(c.openTimer);c.emit("open");}};
    return c;
  }
  async function receive(topic,payload,generation){
    if(peer.destroyed||generation!==epoch||!subscribed||topic!==destination(endpoint)||payload.length>24000)return;
    const msg=await cipher.open(payload.toString(),topic);
    if(peer.destroyed||generation!==epoch||!subscribed||!msg||typeof msg.channel!=="string"||!idPattern.test(msg.channel)||typeof msg.from!=="string"||!(host?idPattern.test(msg.from):msg.from==="host")||!Number.isSafeInteger(msg.seq)||msg.seq<0)return;
    const key=msg.from+":"+msg.channel;let c=connections.get(key);
    if(closing)return;
    if(host&&msg.kind==="open"&&msg.seq===0){
      if(retired.has(key)){send(msg.from,{kind:"close",from:endpoint,channel:msg.channel,seq:1});return;}
      if(!c){if(connections.size>=MAX_ROOM_CHANNELS)return;c=newConnection(msg.from,msg.channel);peer.emit("connection",c);if(c.closed)return;c.activate();}
      send(msg.from,{kind:"accept",from:endpoint,channel:msg.channel,seq:0});return;
    }
    if(!c||c.closed){if(host&&msg.kind==="close"&&msg.seq>0){retired.add(key);if(retired.size>256)retired.delete(retired.values().next().value);}return;}
    c.lastReceived=msg.kind==="data"?String(msg.data?.type||"data").slice(0,24):msg.kind;
    if(!host&&msg.kind==="accept"&&msg.seq===0){c.activate();return;}
    if(!acceptRelayPacket(c,msg))return;
    if(msg.kind==="data"&&c.open)c.emit("data",msg.data);
    if(msg.kind==="close")c.close(true);
  }
  peer.connect=(id)=>{if(host||id!==room||peer.disconnected||peer.destroyed||closing)return null;
    const c=newConnection("host",random());
    const open=()=>{if(c.closed||c.open)return;c.stage="awaiting host";c.openAttempts++;send("host",{kind:"open",from:endpoint,channel:c.channel,seq:0});if(!c.closed)c.emit("diagnostic");};c.openTimer=setInterval(open,1500);open();
    return c.closed?null:c;
  };
  function armAckWatch(generation){
    ackClock.clearTimeout(ackTimer);ackTimer=null;if(closing||!reliablePending.size&&!volatilePending.size)return;
    const reliableAt=reliablePending.values().next().value??Infinity,volatileAt=volatilePending.values().next().value??Infinity,oldest=Math.min(reliableAt,volatileAt);
    ackTimer=ackClock.setTimeout(()=>{if(generation===epoch&&(reliablePending.size||volatilePending.size))brokerFailure?.(reliableAt<=volatileAt?"relay-ack-timeout":"relay-write-timeout");},Math.max(0,20000-(ackClock.now()-oldest)));
  }
  function invalidate(){
    epoch++;pendingSnapshots.clear();reliablePending.clear();queued=0;volatilePending.clear();incoming=0;tx=Promise.resolve();rx=Promise.resolve();brokerFailure=null;ackClock.clearTimeout(ackTimer);ackTimer=null;subscribed=false;connecting=false;peer.disconnected=true;clearTimeout(connectTimer);connectTimer=null;
    for(const c of [...connections.values()])c.close(true);
  }
  function openBroker(){
    if(peer.destroyed||closing||connecting||subscribed||!cipher)return;
    const previous=client;client=null;invalidate();try{previous?.end(true);}catch{}
    const generation=epoch;connecting=true;
    const current=()=>!peer.destroyed&&generation===epoch;
    function failed(reason){if(!current())return;if(closing){peer.destroy();return;}const old=client;client=null;invalidate();try{old?.end(true);}catch{}notifyError(reason);peer.emit("disconnected");}
    brokerFailure=failed;
    try{client=mqtt.connect(url,{clientId:"mr-"+random().slice(0,20),clean:true,keepalive:20,reconnectPeriod:0,connectTimeout:12000,protocolVersion:4,queueQoSZero:false,resubscribe:false});}
    catch{failed("relay-connect");return;}
    connectTimer=setTimeout(()=>failed("relay-subscription-timeout"),15000);
    client.on("connect",()=>{if(!current()||subscribed)return;try{client.subscribe(destination(endpoint),{qos:1},(err,granted)=>{
      if(!current()||subscribed||!client?.connected)return;
      if(err||!granted?.length||granted.some(g=>g.qos===128)){failed("relay-subscription");return;}
      clearTimeout(connectTimer);connectTimer=null;connecting=false;subscribed=true;peer.disconnected=false;peer.emit("open",peer.id);
    });}catch{failed("relay-subscription");}});
    client.on("message",(topic,payload)=>{if(!current()||!payload||payload.length>24000||incoming>=(host?256:64))return;incoming++;rx=rx.then(()=>receive(topic,payload,generation)).catch(()=>{}).finally(()=>{if(generation===epoch)incoming--;});});
    client.on("close",()=>failed("relay-closed"));
    client.on("error",()=>failed("relay-network"));
  }
  Object.defineProperty(peer,"connecting",{get:()=>connecting});
  peer.reconnect=()=>openBroker();
  peer.destroy=()=>{if(peer.destroyed)return;peer.destroyed=true;clearTimeout(graceTimer);const old=client;client=null;invalidate();try{old?.end(true);}catch{}};
  peer.flushAndDestroy=()=>{if(peer.destroyed||closing)return;closing=true;ackClock.clearTimeout(ackTimer);ackTimer=null;graceTimer=setTimeout(()=>peer.destroy(),1500);tx.then(()=>{if(peer.destroyed)return;try{if(client?.connected)client.end(false,{},()=>peer.destroy());else peer.destroy();}catch{peer.destroy();}}).catch(()=>peer.destroy());};
  Promise.resolve().then(async()=>{
    cipher=await makeRoomCipher(room,webcrypto);if(!peer.destroyed&&!closing)openBroker();
  }).catch(()=>notifyError("relay-init"));
  return peer;
}

const directoryCode=/^\d{8}$/,directoryRoom=/^mr-(?:r-)?[a-f0-9]{32}$/;
async function directoryCipher(code,webcrypto){if(!directoryCode.test(code))throw Error("Invalid short code");const digest=hex(await webcrypto.subtle.digest("SHA-256",new TextEncoder().encode("motionrace:directory:v1:"+code)));return makeRoomCipher("mr-r-"+digest.slice(0,32),webcrypto);}
const directoryOptions=id=>({clientId:"mrd-"+id,clean:true,keepalive:20,reconnectPeriod:3000,connectTimeout:10000,protocolVersion:4,queueQoSZero:false,resubscribe:false});
// Live request/reply only. Short codes are convenience capabilities, not private 128-bit invitations.
export function startRoomDirectory({code,room,mqtt,webcrypto=globalThis.crypto,url=RELAY_URL,onStatus=()=>{},isAvailable=()=>true}){
  let closed=false,client=null,ready=false,epoch=0,busy=0,cipher;const seen=new Map();
  const status=value=>{if(!closed)onStatus(value);};
  function stop(){if(closed)return;closed=true;ready=false;epoch++;try{client?.end(true);}catch{}}
  status("connecting");
  Promise.resolve().then(async()=>{
    if(!directoryRoom.test(room))throw Error("Invalid room");
    cipher=await directoryCipher(code,webcrypto);if(closed)return;
    const topic=cipher.topic+"/directory-request";
    client=mqtt.connect(url,directoryOptions(hex(webcrypto.getRandomValues(new Uint8Array(12)))));
    client.on("connect",()=>{const gen=++epoch;ready=false;try{client.subscribe(topic,{qos:1},(err,granted)=>{if(closed||epoch!==gen||!client.connected)return;ready=!err&&Boolean(granted?.length)&&granted.every(g=>g.qos!==128);status(ready?"ready":"unavailable");});}catch{status("unavailable");}});
    const lost=()=>{epoch++;ready=false;status("unavailable");};client.on("close",lost);client.on("error",lost);
    client.on("message",(incoming,payload)=>{
      if(closed||!ready||!isAvailable()||incoming!==topic||!payload||payload.length>64||busy>=8)return;
      const nonce=payload.toString();if(!idPattern.test(nonce))return;const t=Date.now();
      for(const [key,at] of seen)if(t-at>10000)seen.delete(key);
      if(seen.has(nonce)&&t-seen.get(nonce)<600||!seen.has(nonce)&&seen.size>=64)return;seen.set(nonce,t);busy++;const gen=epoch,dest=cipher.topic+"/directory-reply/"+nonce;
      cipher.seal({room,nonce},dest).then(body=>{if(!closed&&ready&&epoch===gen&&client.connected&&isAvailable())client.publish(dest,body,{qos:0,retain:false});}).catch(()=>{}).finally(()=>{busy--;});
    });
  }).catch(()=>status("unavailable"));
  return stop;
}
export function lookupRoomCode({code,mqtt,webcrypto=globalThis.crypto,url=RELAY_URL,timeout=10000}){
  let client=null,closed=false,timer=null,repeat=null,settle=null,finish,processing=0;const matches=new Set();
  const promise=new Promise((resolve,reject)=>{
    finish=(error,room)=>{if(closed)return;closed=true;clearTimeout(timer);clearTimeout(settle);clearInterval(repeat);try{client?.end(true);}catch{}if(error)reject(Error(error));else resolve(room);};
    timer=setTimeout(()=>finish("Room code not found. Check the code or use the invite link."),timeout);
    Promise.resolve().then(async()=>{
      const cipher=await directoryCipher(code,webcrypto);if(closed)return;
      const nonce=hex(webcrypto.getRandomValues(new Uint8Array(16))),topic=cipher.topic+"/directory-request",reply=cipher.topic+"/directory-reply/"+nonce;
      client=mqtt.connect(url,{...directoryOptions(hex(webcrypto.getRandomValues(new Uint8Array(12)))),reconnectPeriod:0});
      const request=()=>{if(!closed&&client.connected)try{client.publish(topic,nonce,{qos:0,retain:false});}catch{}};
      client.on("message",(incoming,payload)=>{
        if(closed||incoming!==reply||!payload||payload.length>2048||processing>=8)return;processing++;
        cipher.open(payload.toString(),reply).then(msg=>{
          if(closed||msg?.nonce!==nonce||typeof msg.room!=="string"||!directoryRoom.test(msg.room))return;matches.add(msg.room);
          if(matches.size>1){finish("More than one room uses this code. Use the invite link or QR.");return;}
          if(settle===null)settle=setTimeout(()=>finish(null,[...matches][0]),900);
        }).catch(()=>{}).finally(()=>processing--);
      });
      client.on("connect",()=>{if(closed)return;try{client.subscribe(reply,{qos:1},(err,granted)=>{if(closed)return;if(err||!granted?.length||granted.some(g=>g.qos===128)){finish("Room code lookup unavailable. Use the invite link.");return;}request();clearInterval(repeat);repeat=setInterval(request,750);});}catch{finish("Room code lookup unavailable. Use the invite link.");}});
      client.on("error",()=>finish("Room code lookup unavailable. Use the invite link."));client.on("close",()=>finish("Room code lookup disconnected. Use the invite link."));
    }).catch(()=>finish("Room code lookup unavailable. Use the invite link."));
  });
  return {promise,cancel:()=>finish?.("Room code lookup cancelled.")};
}
