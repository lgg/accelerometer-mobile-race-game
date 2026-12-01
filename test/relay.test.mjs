import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {makeRoomCipher} from '../src/relay.mjs';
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
