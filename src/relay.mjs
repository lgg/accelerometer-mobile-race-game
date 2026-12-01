export const RELAY_URL="wss://broker.emqx.io:8084/mqtt";
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
const unhex=s=>Uint8Array.from(s.match(/../g)||[],v=>parseInt(v,16));
const idPattern=/^[a-f0-9]{32}$/;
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
export function createRelayPeer({room,host,mqtt,webcrypto=globalThis.crypto,url=RELAY_URL}){
  const peer=new Emitter();peer.destroyed=false;peer.disconnected=true;peer.transport="relay";
  const random=()=>hex(webcrypto.getRandomValues(new Uint8Array(16)));
  const endpoint=host?"host":random();peer.id=host?room:endpoint;
  const connections=new Map(),retired=new Set();let client,cipher,subscribed=false,rx=Promise.resolve(),tx=Promise.resolve(),incoming=0,queued=0,epoch=0,connecting=false,connectTimer=null,closing=false,graceTimer=null;
  const destination=id=>cipher.topic+"/"+id;
  function notifyError(type){if(!peer.destroyed)peer.emit("error",{type});}
  function send(to,packet){
    if(!subscribed||queued>=128)return;
    const generation=epoch;queued++;tx=tx.then(async()=>{if(peer.destroyed||generation!==epoch||!subscribed||!client?.connected)return;
      const topic=destination(to),payload=await cipher.seal(packet,topic);
      if(!peer.destroyed&&generation===epoch&&subscribed&&client?.connected)client.publish(topic,payload,{qos:packet.kind!=="data"||["hello","welcome","reject","leave","room-closed"].includes(packet.data?.type)?1:0,retain:false});
    }).catch(()=>notifyError("relay-send")).finally(()=>{queued--;});
  }
  function newConnection(remote,channel){
    const c=new Emitter();c.peer=remote;c.transport="relay";c.open=false;c.channel=channel;c.tx=0;c.rx=0;c.closed=false;c.stage="created";c.openAttempts=0;c.lastReceived="none";
    const key=remote+":"+channel;connections.set(key,c);
    c.send=data=>{if(c.open&&!c.closed)send(remote,{kind:"data",from:endpoint,channel,seq:++c.tx,data});};
    c.close=(remoteClose=false)=>{if(c.closed)return;c.closed=true;c.open=false;c.stage=remoteClose?"remote closed":"closed";if(c.openTimer)clearInterval(c.openTimer);connections.delete(key);retired.add(key);if(retired.size>256)retired.delete(retired.values().next().value);
      if(!remoteClose)send(remote,{kind:"close",from:endpoint,channel,seq:++c.tx});c.emit("close");};
    c.activate=()=>{if(!c.closed&&!c.open){c.open=true;c.stage="channel open";if(c.openTimer)clearInterval(c.openTimer);c.emit("open");}};
    return c;
  }
  async function receive(topic,payload,generation){
    if(peer.destroyed||generation!==epoch||!subscribed||topic!==destination(endpoint)||payload.length>24000)return;
    const msg=await cipher.open(payload.toString(),topic);
    if(peer.destroyed||generation!==epoch||!subscribed||!msg||typeof msg.channel!=="string"||!idPattern.test(msg.channel)||typeof msg.from!=="string"||!(host?idPattern.test(msg.from):msg.from==="host")||!Number.isSafeInteger(msg.seq)||msg.seq<0)return;
    const key=msg.from+":"+msg.channel;let c=connections.get(key);
    if(host&&msg.kind==="open"&&msg.seq===0){
      if(retired.has(key))return;
      if(!c){if(connections.size>=12)return;c=newConnection(msg.from,msg.channel);peer.emit("connection",c);if(c.closed)return;c.activate();}
      send(msg.from,{kind:"accept",from:endpoint,channel:msg.channel,seq:0});return;
    }
    if(!c||c.closed){if(host&&msg.kind==="close"&&msg.seq>0){retired.add(key);if(retired.size>256)retired.delete(retired.values().next().value);}return;}
    c.lastReceived=msg.kind==="data"?String(msg.data?.type||"data").slice(0,24):msg.kind;
    if(!host&&msg.kind==="accept"&&msg.seq===0){c.activate();return;}
    if(msg.seq<=c.rx)return;c.rx=msg.seq;
    if(msg.kind==="data"&&c.open)c.emit("data",msg.data);
    if(msg.kind==="close")c.close(true);
  }
  peer.connect=(id)=>{if(host||id!==room||peer.disconnected||peer.destroyed||closing)return null;
    const c=newConnection("host",random());
    const open=()=>{if(c.closed||c.open)return;c.stage="awaiting host";c.openAttempts++;send("host",{kind:"open",from:endpoint,channel:c.channel,seq:0});c.emit("diagnostic");};open();c.openTimer=setInterval(open,1500);
    return c;
  };
  function invalidate(){
    epoch++;subscribed=false;connecting=false;peer.disconnected=true;clearTimeout(connectTimer);connectTimer=null;
    for(const c of [...connections.values()])c.close(true);
  }
  function openBroker(){
    if(peer.destroyed||closing||connecting||subscribed||!cipher)return;
    const previous=client;client=null;invalidate();try{previous?.end(true);}catch{}
    const generation=epoch;connecting=true;
    const current=()=>!peer.destroyed&&generation===epoch;
    function failed(reason){if(!current())return;if(closing){peer.destroy();return;}const old=client;client=null;invalidate();try{old?.end(true);}catch{}notifyError(reason);peer.emit("disconnected");}
    try{client=mqtt.connect(url,{clientId:"mr-"+random().slice(0,20),clean:true,keepalive:20,reconnectPeriod:0,connectTimeout:12000,protocolVersion:4,queueQoSZero:false,resubscribe:false});}
    catch{failed("relay-connect");return;}
    connectTimer=setTimeout(()=>failed("relay-subscription-timeout"),15000);
    client.on("connect",()=>{if(!current())return;client.subscribe(destination(endpoint),{qos:1},(err,granted)=>{
      if(!current()||!client?.connected)return;
      if(err||!granted?.length||granted.some(g=>g.qos===128)){failed("relay-subscription");return;}
      clearTimeout(connectTimer);connectTimer=null;connecting=false;subscribed=true;peer.disconnected=false;peer.emit("open",peer.id);
    });});
    client.on("message",(topic,payload)=>{if(!current()||incoming>=64)return;incoming++;rx=rx.then(()=>receive(topic,payload,generation)).catch(()=>{}).finally(()=>{incoming--;});});
    client.on("close",()=>failed("relay-closed"));
    client.on("error",()=>failed("relay-network"));
  }
  Object.defineProperty(peer,"connecting",{get:()=>connecting});
  peer.reconnect=()=>openBroker();
  peer.destroy=()=>{if(peer.destroyed)return;peer.destroyed=true;clearTimeout(graceTimer);const old=client;client=null;invalidate();try{old?.end(true);}catch{}};
  peer.flushAndDestroy=()=>{if(peer.destroyed||closing)return;closing=true;graceTimer=setTimeout(()=>peer.destroy(),1500);tx.then(()=>{if(peer.destroyed)return;try{if(client?.connected)client.end(false,{},()=>peer.destroy());else peer.destroy();}catch{peer.destroy();}}).catch(()=>peer.destroy());};
  Promise.resolve().then(async()=>{
    cipher=await makeRoomCipher(room,webcrypto);if(!peer.destroyed&&!closing)openBroker();
  }).catch(()=>notifyError("relay-init"));
  return peer;
}
