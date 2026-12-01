import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {makeRoomCipher} from '../src/relay.mjs';
import {RACER_COLORS,validateState} from '../src/protocol.mjs';
test('relay encryption round trip and topic binding',async()=>{const room='mr-r-'+'a'.repeat(32);const a=await makeRoomCipher(room,webcrypto),b=await makeRoomCipher(room,webcrypto);assert.equal(a.topic,b.topic);assert(!a.topic.includes(room));const msg={kind:'data',data:{name:'Alice'}};const payload=await a.seal(msg,a.topic+'/host');assert(!payload.includes('Alice'));assert.deepEqual(await b.open(payload,b.topic+'/host'),msg);assert.equal(await b.open(payload,b.topic+'/other'),null);const other=await makeRoomCipher('mr-r-'+'b'.repeat(32),webcrypto);assert.equal(await other.open(payload,a.topic+'/host'),null);assert.equal(await b.open('malformed',b.topic+'/host'),null);});

import {createRelayPeer} from '../src/relay.mjs';
test('relay recovers from dropped open, accept and welcome without duplicate connection',async()=>{
  const room='mr-r-'+'c'.repeat(32),cipher=await makeRoomCipher(room,webcrypto);
  const clients=[];let openLost=true,acceptLost=true,welcomeLost=true,hostConn,phoneConn,registrations=0,received=[];
  class Client{
    constructor(){this.handlers=new Map();this.connected=false;}
    on(n,fn){if(!this.handlers.has(n))this.handlers.set(n,[]);this.handlers.get(n).push(fn);}
    emit(n,...args){for(const fn of this.handlers.get(n)||[])fn(...args);}
    subscribe(topic,opts,cb){this.topic=topic;cb(null,[{qos:1}]);}
    async publish(topic,payload,opts){
      const packet=await cipher.open(payload,topic);
      assert.equal(opts.retain,false);
      if(packet.kind==='open'&&openLost){openLost=false;return;}
      if(packet.kind==='accept'&&acceptLost){acceptLost=false;return;}
      if(packet.data?.type==='welcome'&&welcomeLost){welcomeLost=false;return;}
      for(const client of clients)if(client.connected&&client.topic===topic)client.emit('message',topic,payload);
    }
    end(){this.connected=false;this.emit('close');}
  }
  const mqtt={connect(){const client=new Client();clients.push(client);queueMicrotask(()=>{client.connected=true;client.emit('connect');});return client;}};
  const host=createRelayPeer({room,host:true,mqtt,webcrypto}),phone=createRelayPeer({room,host:false,mqtt,webcrypto});
  const wait=async predicate=>{const deadline=Date.now()+10000;while(!predicate()){if(Date.now()>deadline)throw Error('timed out waiting for relay');await new Promise(resolve=>setTimeout(resolve,20));}};
  try{
    host.on('connection',c=>{hostConn=c;registrations++;c.on('data',msg=>{if(msg.type==='hello'){c.send({type:'welcome'});c.send({type:'state',id:'a'.repeat(32)});}});});
    await wait(()=>!host.disconnected&&!phone.disconnected);
    phoneConn=phone.connect(room);phoneConn.on('open',()=>phoneConn.send({type:'hello'}));phoneConn.on('data',msg=>received.push(msg));
    await wait(()=>received.some(msg=>msg.type==='state'));
    assert.equal(registrations,1);assert(hostConn.open&&phoneConn.open);
    assert(!received.some(msg=>msg.type==='welcome'));
    phoneConn.send({type:'hello'});
    await wait(()=>received.some(msg=>msg.type==='welcome'));
    phoneConn.close();await wait(()=>!hostConn.open);
  }finally{host.destroy();phone.destroy();}
});

test('broker restart uses fresh clients, ignores stale socket callbacks and reconnects two players',async()=>{
  const room='mr-r-'+'d'.repeat(32),clients=[],links=[],received=[];
  class Client{
    constructor(options){this.options=options;this.handlers=new Map();this.connected=false;}
    on(n,fn){if(!this.handlers.has(n))this.handlers.set(n,[]);this.handlers.get(n).push(fn);}
    emit(n,...args){for(const fn of this.handlers.get(n)||[])fn(...args);}
    subscribe(topic,opts,cb){this.topic=topic;cb(null,[{qos:1}]);}
    publish(topic,payload){for(const c of clients)if(c.connected&&c.topic===topic)c.emit('message',topic,payload);}
    end(){this.connected=false;this.emit('close');}
  }
  const mqtt={connect(url,options){const c=new Client(options);clients.push(c);queueMicrotask(()=>{c.connected=true;c.emit('connect');});return c;}};
  const host=createRelayPeer({room,host:true,mqtt,webcrypto}),phones=[0,1].map(()=>createRelayPeer({room,host:false,mqtt,webcrypto}));
  const wait=async predicate=>{const deadline=Date.now()+5000;while(!predicate()){if(Date.now()>deadline)throw Error('timed out waiting for relay');await new Promise(resolve=>setTimeout(resolve,10));}};
  try{
    host.on('connection',c=>{links.push(c);c.on('data',msg=>{received.push(msg);c.send({type:'echo',value:msg.value});});});
    await wait(()=>!host.disconnected&&phones.every(p=>!p.disconnected));
    const hostTopic=(await makeRoomCipher(room,webcrypto)).topic+'/host',old=clients.find(c=>c.topic===hostTopic);
    const initial=phones.map(p=>p.connect(room));await wait(()=>initial.every(c=>c.open));
    initial[0].send({value:1});initial[1].send({value:2});await wait(()=>received.length===2);
    old.connected=false;old.emit('close');assert(host.disconnected);assert(links.every(c=>!c.open));
    host.reconnect();host.reconnect();await wait(()=>!host.disconnected);assert.equal(clients.length,4);
    const replacement=clients.find(c=>c.connected&&c.topic===hostTopic);assert.notEqual(replacement,old);assert.notEqual(replacement.options.clientId,old.options.clientId);
    old.emit('connect');old.emit('error',Error('stale callback'));assert(!host.disconnected);
    initial.forEach(c=>c.close());const next=phones.map(p=>p.connect(room));await wait(()=>next.every(c=>c.open));
    next[0].send({value:3});next[1].send({value:4});await wait(()=>received.length===4);assert.deepEqual(received.map(m=>m.value).sort(),[1,2,3,4]);
    assert.equal(links.filter(c=>c.open).length,2);
  }finally{host.destroy();phones.forEach(p=>p.destroy());}
});

test('close arriving before open prevents ghost channel',async()=>{
  const room='mr-r-'+'e'.repeat(32),cipher=await makeRoomCipher(room,webcrypto),topic=cipher.topic+'/host';
  let client,created=0;const responses=[];
  const mqtt={connect(){client={connected:true,events:new Map(),on(n,fn){this.events.set(n,fn);},subscribe(t,opts,cb){cb(null,[{qos:1}]);},end(){this.connected=false;},async publish(t,payload,opts,cb){responses.push(await cipher.open(payload,t));cb?.();}};queueMicrotask(()=>client.events.get('connect')());return client;}};
  const host=createRelayPeer({room,host:true,mqtt,webcrypto});
  const wait=async predicate=>{const deadline=Date.now()+3000;while(!predicate()){if(Date.now()>deadline)throw Error('timed out');await new Promise(resolve=>setTimeout(resolve,10));}};
  try{
    host.on('connection',()=>created++);await wait(()=>!host.disconnected);
    const from='a'.repeat(32),channel='b'.repeat(32),deliver=async packet=>client.events.get('message')(topic,await cipher.seal(packet,topic));
    await deliver({kind:'close',from,channel,seq:1});await deliver({kind:'open',from,channel,seq:0});
    await deliver({kind:'open',from,channel:'c'.repeat(32),seq:0});await wait(()=>created>0);
    assert.equal(created,1);await wait(()=>responses.some(p=>p?.kind==="close"&&p.channel===channel));assert(responses.some(p=>p?.kind==="close"&&p.channel===channel));
  }finally{host.destroy();}
});

test('graceful exit flushes encrypted leave before shutting down broker connection',async()=>{
  const room='mr-r-'+'f'.repeat(32),clients=[];let received=false;
  class Client{
    constructor(){this.handlers=new Map();this.connected=false;}
    on(n,fn){if(!this.handlers.has(n))this.handlers.set(n,[]);this.handlers.get(n).push(fn);}
    emit(n,...args){for(const fn of this.handlers.get(n)||[])fn(...args);}
    subscribe(topic,opts,cb){this.topic=topic;cb(null,[{qos:1}]);}
    publish(topic,payload,opts){assert.equal(opts.retain,false);for(const c of clients)if(c.connected&&c.topic===topic)c.emit('message',topic,payload);}
    end(force,opts,callback){this.connected=false;this.emit('close');callback?.();}
  }
  const mqtt={connect(){const client=new Client();clients.push(client);queueMicrotask(()=>{client.connected=true;client.emit('connect');});return client;}};
  const host=createRelayPeer({room,host:true,mqtt,webcrypto}),phone=createRelayPeer({room,host:false,mqtt,webcrypto});
  const wait=async predicate=>{const deadline=Date.now()+3000;while(!predicate()){if(Date.now()>deadline)throw Error('timed out');await new Promise(resolve=>setTimeout(resolve,10));}};
  try{
    host.on('connection',c=>c.on('data',msg=>{if(msg.type==='leave')received=true;}));
    await wait(()=>!host.disconnected&&!phone.disconnected);const c=phone.connect(room);await wait(()=>c.open);
    c.send({type:'leave'});phone.flushAndDestroy();await wait(()=>phone.destroyed&&received);assert(!c.open);assert.equal(clients.filter(c=>c.connected).length,1);
  }finally{host.destroy();phone.destroy();}
});

import {acceptRelayPacket} from '../src/relay.mjs';
test('reordered reliable controls survive newer volatile data; duplicates do not',()=>{
  const c={received:new Map()};const packet=(type,seq)=>({kind:'data',seq,data:{type}});
  assert(acceptRelayPacket(c,packet('state',20)));assert(acceptRelayPacket(c,packet('welcome',10)));assert(!acceptRelayPacket(c,packet('welcome',10)));
  assert(!acceptRelayPacket(c,packet('state',19)));assert(acceptRelayPacket(c,packet('heartbeat',30)));assert(acceptRelayPacket(c,packet('leave',25)));
  assert(acceptRelayPacket(c,{kind:'close',seq:24}));assert(!acceptRelayPacket(c,{kind:'close',seq:24}));
  assert(acceptRelayPacket(c,{kind:'data',seq:18,data:{type:'state',sync:'challenge'}}));
  assert(!acceptRelayPacket(c,{kind:'unknown',seq:99}));assert(!acceptRelayPacket(c,packet('move',0)));
});

test('reliable backlog forces a clean reconnect and does not grow without bound',async()=>{
  const room='mr-r-'+'1'.repeat(32),clients=[];
  class Client{
    constructor(){this.handlers=new Map();this.connected=false;this.publishes=0;}
    on(n,fn){if(!this.handlers.has(n))this.handlers.set(n,[]);this.handlers.get(n).push(fn);}
    emit(n,...args){for(const fn of this.handlers.get(n)||[])fn(...args);}
    subscribe(topic,opts,cb){this.topic=topic;cb(null,[{qos:1}]);}
    publish(topic,payload,opts,callback){this.publishes++;for(const c of clients)if(c.connected&&c.topic===topic)c.emit('message',topic,payload);if(!this.blockAck)callback?.();}
    end(){this.connected=false;this.emit('close');}
  }
  const mqtt={connect(){const client=new Client();clients.push(client);queueMicrotask(()=>{client.connected=true;client.emit('connect');});return client;}};
  const host=createRelayPeer({room,host:true,mqtt,webcrypto}),phone=createRelayPeer({room,host:false,mqtt,webcrypto});
  const wait=async predicate=>{const deadline=Date.now()+5000;while(!predicate()){if(Date.now()>deadline)throw Error('timed out');await new Promise(resolve=>setTimeout(resolve,10));}};
  try{
    await wait(()=>!host.disconnected&&!phone.disconnected);const c=phone.connect(room);await wait(()=>c.open);
    const old=clients.find(c=>c.topic.endsWith('/'+phone.id));old.blockAck=true;
    for(let i=0;i<64;i++)assert.equal(c.send({type:'hello',n:i}),true);
    assert.equal(c.send({type:'hello',n:64}),false);assert(phone.disconnected);assert(!c.open);
    phone.reconnect();await wait(()=>!phone.disconnected);assert.equal(clients.length,3);const next=phone.connect(room);await wait(()=>next.open);
    assert(next.send({type:'hello',n:65}));
  }finally{host.destroy();phone.destroy();}
});

test('oldest unacknowledged packet times out despite newer acknowledgements',async()=>{
  const room='mr-r-'+'2'.repeat(32),clients=[];let time=0,timerId=0;const timers=new Map();
  const ackClock={now:()=>time,setTimeout(fn,delay){timers.set(++timerId,{fn,at:time+delay});return timerId;},clearTimeout(id){timers.delete(id);}};
  const advance=ms=>{time+=ms;for(const [id,t] of [...timers])if(t.at<=time){timers.delete(id);t.fn();}};
  class Client{
    constructor(){this.handlers=new Map();this.connected=false;this.publishes=0;}
    on(n,fn){if(!this.handlers.has(n))this.handlers.set(n,[]);this.handlers.get(n).push(fn);}
    emit(n,...args){for(const fn of this.handlers.get(n)||[])fn(...args);}
    subscribe(topic,opts,cb){this.topic=topic;cb(null,[{qos:1}]);}
    publish(topic,payload,opts,callback){this.publishes++;for(const c of clients)if(c.connected&&c.topic===topic)c.emit('message',topic,payload);if(!this.skipNext)callback?.();else this.skipNext=false;}
    end(){this.connected=false;this.emit('close');}
  }
  const mqtt={connect(){const client=new Client();clients.push(client);queueMicrotask(()=>{client.connected=true;client.emit('connect');});return client;}};
  const host=createRelayPeer({room,host:true,mqtt,webcrypto,ackClock}),phone=createRelayPeer({room,host:false,mqtt,webcrypto,ackClock});
  const wait=async predicate=>{const deadline=Date.now()+5000;while(!predicate()){if(Date.now()>deadline)throw Error('timed out');await new Promise(resolve=>setTimeout(resolve,10));}};
  try{
    await wait(()=>!host.disconnected&&!phone.disconnected);const c=phone.connect(room);await wait(()=>c.open);const old=clients.find(c=>c.topic.endsWith('/'+phone.id));
    const count=old.publishes;old.skipNext=true;assert(c.send({type:'hello',n:1}));await wait(()=>old.publishes===count+1);
    advance(10000);assert(c.send({type:'hello',n:2}));await wait(()=>old.publishes===count+2);assert(!phone.disconnected);
    advance(9999);assert(!phone.disconnected);advance(1);assert(phone.disconnected);assert(!c.open);
    phone.reconnect();await wait(()=>!phone.disconnected);const next=phone.connect(room);await wait(()=>next.open);assert(next.send({type:'hello',n:3}));
  }finally{host.destroy();phone.destroy();}
});

import {startRoomDirectory,lookupRoomCode} from '../src/relay.mjs';
function directoryBroker(){
  const clients=[];let dropped=0;const rules={drop:()=>false};
  class Client{
    constructor(){this.connected=false;this.handlers=new Map();this.topics=new Set();clients.push(this);}
    on(n,fn){if(!this.handlers.has(n))this.handlers.set(n,[]);this.handlers.get(n).push(fn);}
    emit(n,...args){for(const f of this.handlers.get(n)||[])f(...args);}
    subscribe(topic,opts,cb){this.topics.add(topic);cb(null,[{qos:1}]);}
    publish(topic,payload,opts,cb){assert.equal(opts.retain,false);if(rules.drop(topic)){dropped++;return;}for(const c of clients)if(c.connected&&c.topics.has(topic))c.emit('message',topic,payload);cb?.();}
    end(){this.connected=false;this.topics.clear();this.emit('close');}
  }
  return {clients,rules,get dropped(){return dropped;},connect(){const c=new Client();queueMicrotask(()=>{c.connected=true;c.emit('connect');});return c;}};
}
async function waitDirectory(predicate){const end=Date.now()+3000;while(!predicate()){if(Date.now()>end)throw Error('directory timed out');await new Promise(r=>setTimeout(r,10));}}
test('live directory resolves short code to long ID, retries lost reply and unregisters on exit',async()=>{
  const mqtt=directoryBroker(),room='mr-r-'+'a'.repeat(32);let ready=false;
  const stop=startRoomDirectory({code:'00123456',room,mqtt,webcrypto,onStatus:s=>ready=s==='ready'});
  try{await waitDirectory(()=>ready);let first=true;mqtt.rules.drop=topic=>{if(first&&topic.includes('/directory-reply/')){first=false;return true;}return false;};
    const lookup=lookupRoomCode({code:'00123456',mqtt,webcrypto,timeout:4000});assert.equal(await lookup.promise,room);assert.equal(mqtt.dropped,1);
    stop();const expired=lookupRoomCode({code:'00123456',mqtt,webcrypto,timeout:100});let failed=false;try{await expired.promise;}catch(e){failed=e.message.includes('not found');}assert(failed);assert(mqtt.clients.every(c=>!c.connected));
  }finally{stop();}
});
test('directory refuses observed collisions and accepts direct WebRTC room IDs',async()=>{
  const mqtt=directoryBroker();let a=false,b=false;const room='mr-'+'b'.repeat(32);
  const stopA=startRoomDirectory({code:'12345678',room,mqtt,webcrypto,onStatus:s=>a=s==='ready'}),stopB=startRoomDirectory({code:'12345678',room:'mr-r-'+'c'.repeat(32),mqtt,webcrypto,onStatus:s=>b=s==='ready'});
  try{await waitDirectory(()=>a&&b);const collision=lookupRoomCode({code:'12345678',mqtt,webcrypto,timeout:4000});let failed=false;try{await collision.promise;}catch(e){failed=e.message.includes('More than one');}assert(failed);stopB();const lookup=lookupRoomCode({code:'12345678',mqtt,webcrypto,timeout:4000});assert.equal(await lookup.promise,room);
  }finally{stopA();stopB();}
});
test('directory cancellation and inactive host never leave a lookup client alive',async()=>{
  const mqtt=directoryBroker();let ready=false;const stop=startRoomDirectory({code:'87654321',room:'mr-r-'+'d'.repeat(32),mqtt,webcrypto,isAvailable:()=>false,onStatus:s=>ready=s==='ready'});
  try{await waitDirectory(()=>ready);const lookup=lookupRoomCode({code:'87654321',mqtt,webcrypto,timeout:4000});const outcome=lookup.promise.then(()=>false,e=>e.message.includes('cancelled'));lookup.cancel();assert(await outcome);const absent=lookupRoomCode({code:'87654321',mqtt,webcrypto,timeout:100});let failed=false;try{await absent.promise;}catch(e){failed=e.message.includes('not found');}assert(failed);
  }finally{stop();}assert(mqtt.clients.every(c=>!c.connected));
});

test('maximum-size encrypted room snapshot stays within relay packet limit',async()=>{
  const room='mr-r-'+'e'.repeat(32),cipher=await makeRoomCipher(room,webcrypto);
  const state={phase:'running',round:Number.MAX_SAFE_INTEGER,target:150,seconds:60,maxPlayers:16,winner:null,remaining:60000,players:RACER_COLORS.map((color,i)=>({id:i.toString(16).padStart(32,'0'),name:'\u0001'.repeat(24),color,bot:false,connected:true,score:149}))};assert(validateState(state));
  const packet={kind:'data',from:'host',channel:'f'.repeat(32),seq:100,data:{type:'state',id:state.players[0].id,state,revision:100,sync:null}};
  const topic=cipher.topic+'/client',payload=await cipher.seal(packet,topic);assert(payload.length<24000);assert.deepEqual(await cipher.open(payload,topic),packet);
});

test('sixteen concurrent relay channels exchange race traffic and reconnect without disturbing others',async()=>{
  const mqtt=directoryBroker(),room='mr-r-'+'f'.repeat(32),host=createRelayPeer({room,host:true,mqtt,webcrypto});
  const peers=Array.from({length:16},()=>createRelayPeer({room,host:false,mqtt,webcrypto}));
  const channels=new Map(),received=new Map();let moves=0;
  host.on('connection',c=>{channels.set(c.peer,c);c.on('data',msg=>{if(msg.type==='move')moves++;});c.on('close',()=>channels.delete(c.peer));});
  try{
    await waitDirectory(()=>!host.disconnected&&peers.every(p=>!p.disconnected));
    const conns=peers.map(p=>{const c=p.connect(room);c.on('data',m=>{if(m.type==='state')received.set(p.id,m.revision);});return c;});
    await waitDirectory(()=>conns.every(c=>c.open)&&channels.size===16);
    const state={players:Array.from({length:16},(_,i)=>({id:i.toString(16).padStart(32,'0'),name:'Racer '+i,score:10}))};
    for(let revision=1;revision<=5;revision++){
      for(const c of channels.values())assert(c.send({type:'state',revision,state}));
      for(const c of conns)assert(c.send({type:'move',round:1,points:2}));
      await waitDirectory(()=>moves===revision*16&&received.size===16&&[...received.values()].every(v=>v===revision));
    }
    const previous=conns[0];previous.close();await waitDirectory(()=>channels.size===15);
    const replacement=peers[0].connect(room);replacement.on('data',m=>{if(m.type==='state')received.set(peers[0].id,m.revision);});
    await waitDirectory(()=>replacement.open&&channels.size===16);assert(conns.slice(1).every(c=>c.open));
    for(const c of channels.values())assert(c.send({type:'state',revision:6,state}));
    await waitDirectory(()=>[...received.values()].every(v=>v===6));
  }finally{for(const peer of peers)peer.destroy();host.destroy();}
  assert(mqtt.clients.every(c=>!c.connected));
});

test('slow relay coalesces stale snapshots without dropping synchronization or phase transitions',async()=>{
  const mqtt=directoryBroker(),room='mr-r-'+'9'.repeat(32),host=createRelayPeer({room,host:true,mqtt,webcrypto}),phone=createRelayPeer({room,host:false,mqtt,webcrypto});
  let hostConn;const received=[];host.on('connection',c=>{hostConn=c;});
  try{
    await waitDirectory(()=>!host.disconnected&&!phone.disconnected);const c=phone.connect(room);c.on('data',m=>received.push(m));await waitDirectory(()=>c.open&&hostConn?.open);
    const send=(revision,phase='running',sync=null)=>hostConn.send({type:'state',revision,sync,state:{round:1,phase}});
    for(let i=1;i<=300;i++)assert(send(i));
    assert(send(301,'running','challenge'));for(let i=302;i<=500;i++)assert(send(i));
    assert(send(501,'finished'));assert(send(502,'lobby'));
    await waitDirectory(()=>received.some(m=>m.revision===502));
    assert.deepEqual(received.map(m=>m.revision),[300,301,500,501,502]);assert.equal(received[1].sync,'challenge');assert(!host.disconnected);
    for(let i=503;i<=800;i++)assert(send(i,'lobby'));hostConn.close();
    await waitDirectory(()=>!c.open);assert(!received.some(m=>m.revision>=503));
  }finally{host.destroy();phone.destroy();}
});

test('blocked MQTT volatile write callbacks cannot accumulate an unlimited queue',async()=>{
  const mqtt=directoryBroker(),room='mr-r-'+'8'.repeat(32),host=createRelayPeer({room,host:true,mqtt,webcrypto}),phone=createRelayPeer({room,host:false,mqtt,webcrypto});
  let hostConn;host.on('connection',c=>{hostConn=c;});const received=[];
  try{
    await waitDirectory(()=>!host.disconnected&&!phone.disconnected);const c=phone.connect(room);c.on('data',m=>received.push(m));await waitDirectory(()=>c.open&&hostConn?.open);
    const brokerHost=mqtt.clients.find(x=>[...x.topics].some(t=>t.endsWith('/host'))),original=brokerHost.publish.bind(brokerHost),callbacks=[];
    brokerHost.publish=(topic,payload,opts,cb)=>original(topic,payload,opts,opts.qos===0?()=>callbacks.push(cb):cb);
    for(let i=0;i<96;i++)assert(hostConn.send({type:'state',sync:'challenge',revision:i+1,state:{round:1,phase:'running'}}));
    await waitDirectory(()=>callbacks.length===96);assert.equal(hostConn.send({type:'state',sync:'challenge',revision:97,state:{round:1,phase:'running'}}),false);
    assert(hostConn.send({type:'welcome',revision:98}));await waitDirectory(()=>received.some(m=>m.revision===98));
    callbacks.splice(0).forEach(cb=>cb());assert(hostConn.send({type:'state',sync:'challenge',revision:99,state:{round:1,phase:'running'}}));
    await waitDirectory(()=>received.some(m=>m.revision===99));assert(!host.disconnected);
  }finally{host.destroy();phone.destroy();}
});

test('uncompleted volatile MQTT writes time out and recover even when control messages succeed',async()=>{
  const mqtt=directoryBroker(),room='mr-r-'+'7'.repeat(32);let time=0,timerId=0;const timers=new Map();
  const ackClock={now:()=>time,setTimeout(fn,delay){timers.set(++timerId,{fn,at:time+delay});return timerId;},clearTimeout(id){timers.delete(id);}};
  const advance=ms=>{time+=ms;for(const [id,t] of [...timers])if(t.at<=time){timers.delete(id);t.fn();}};
  const host=createRelayPeer({room,host:true,mqtt,webcrypto,ackClock}),phone=createRelayPeer({room,host:false,mqtt,webcrypto,ackClock});
  let hostConn;const received=[];host.on('connection',c=>{hostConn=c;});
  try{
    await waitDirectory(()=>!host.disconnected&&!phone.disconnected);const c=phone.connect(room);c.on('data',m=>received.push(m));await waitDirectory(()=>c.open&&hostConn?.open&&timers.size===0);
    const brokerHost=mqtt.clients.find(x=>[...x.topics].some(t=>t.endsWith('/host'))),original=brokerHost.publish.bind(brokerHost);
    brokerHost.publish=(topic,payload,opts,cb)=>original(topic,payload,opts,opts.qos===0?undefined:cb);
    assert(hostConn.send({type:'state',revision:1,state:{round:1,phase:'running'}}));await waitDirectory(()=>received.some(m=>m.revision===1));
    advance(10000);assert(hostConn.send({type:'welcome',revision:2}));await waitDirectory(()=>received.some(m=>m.revision===2));
    advance(9999);assert(!host.disconnected);advance(1);assert(host.disconnected);assert(!hostConn.open);
    host.reconnect();await waitDirectory(()=>!host.disconnected);assert(mqtt.clients.every(c=>c!==brokerHost||!c.connected));
  }finally{host.destroy();phone.destroy();}assert.equal(timers.size,0);
});
