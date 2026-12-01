import test from 'node:test';
import assert from 'node:assert/strict';
import {CONNECT_TIMEOUT,REGISTER_TIMEOUT,MAX_ATTEMPTS,iceConfig,readTurn,monitorConnection,registrationState,createWebRtcPeer} from '../src/network.mjs';
test('negotiation and registration use separate timeouts',()=>{assert.equal(CONNECT_TIMEOUT,45000);assert.equal(REGISTER_TIMEOUT,10000);assert.equal(MAX_ATTEMPTS,3);});
test('direct, automatic and custom relay config',()=>{assert.equal(iceConfig('direct').iceServers.length,1);assert.equal(iceConfig().iceServers.length,2);const turn=readTurn('turns:example.test:443?transport=tcp','u','p');assert.equal(iceConfig('relay',turn).iceTransportPolicy,'relay');assert.equal(iceConfig('relay',turn).iceServers[2],turn);assert.equal(readTurn('','',''),null);assert.throws(()=>readTurn('https://example.test','u','p'));});
test('diagnostics redact address and report candidate type',()=>{const events={},handlers={};const pc={iceConnectionState:'checking',iceGatheringState:'gathering',signalingState:'stable',addEventListener(n,f){events[n]=f},removeEventListener(n){delete events[n]}};const conn={peerConnection:pc,on(n,f){handlers[n]=f}};let msg='';monitorConnection(conn,s=>msg=s);events.icecandidate({candidate:{type:'relay',candidate:'192.0.2.1'}});assert(msg.includes('relay'));assert(!msg.includes('192.0.2.1'));handlers.close();assert.equal(Object.keys(events).length,0);});

test('registration requires matching identity and an explicit connected snapshot',()=>{const id='a'.repeat(32),message={type:'welcome',id,state:{players:[{id,connected:false,bot:false}]}};assert.equal(registrationState(message).confirmed,false);assert.equal(registrationState(message,'b'.repeat(32)),null);assert.equal(registrationState({...message,state:{players:[]}}),null);message.state.players[0].connected=true;assert.equal(registrationState(message,id).confirmed,true);});

import {fakeClock} from './browser-harness.mjs';
function signalingFixture(){
  const clock=fakeClock(),instances=[];
  class Peer{
    constructor(id,options){this.id=id;this.options=options;this.open=false;this.disconnected=false;this.destroyed=false;this.events=new Map();this.connectCalls=0;instances.push(this);}
    on(n,fn){if(!this.events.has(n))this.events.set(n,[]);this.events.get(n).push(fn);}
    emit(n,...args){for(const fn of this.events.get(n)||[])fn(...args);}
    ready(){this.open=true;this.disconnected=false;this.emit('open',this.id);}
    disconnect(){if(this.disconnected)return;this.open=false;this.disconnected=true;this.emit('disconnected');}
    destroy(){if(this.destroyed)return;this.disconnect();this.destroyed=true;this.emit('close');}
    reconnect(){this.disconnected=false;this.open=false;}
    connect(){this.connectCalls++;return {ok:true};}
  }
  const peer=createWebRtcPeer(Peer,'room',{}, {setTimer:clock.timeout,clearTimer:clock.clear});
  return {peer,clock,instances};
}
test('PeerJS initial abort creates a fresh peer rather than reconnecting destroyed object',()=>{
  const {peer,clock,instances}=signalingFixture();let disconnects=0;peer.on('disconnected',()=>disconnects++);clock.advance(0);
  assert(peer.connecting);assert.equal(peer.connect('remote'),null);const old=instances[0];
  old.emit('error',{type:'network'});old.destroy();assert.equal(disconnects,1);assert(peer.disconnected);
  peer.reconnect();assert.equal(instances.length,2);old.ready();assert(peer.connecting);
  instances[1].ready();assert(!peer.disconnected);assert(peer.connect('remote').ok);
  peer.destroy();assert.equal(clock.count,0);
});
test('PeerJS reconnect waits for signaling open and preserves existing peer object',()=>{
  const {peer,clock,instances}=signalingFixture();clock.advance(0);const inner=instances[0];inner.ready();inner.disconnect();peer.reconnect();
  assert(!inner.disconnected);assert(peer.connecting);assert.equal(peer.connect('remote'),null);assert.equal(inner.connectCalls,0);
  inner.ready();assert(peer.connect('remote').ok);assert.equal(instances.length,1);peer.destroy();assert.equal(clock.count,0);
});
test('hung signaling attempt expires, stale callbacks ignored and retry succeeds',()=>{
  const {peer,clock,instances}=signalingFixture();const errors=[];peer.on('error',e=>errors.push(e.type));clock.advance(15000);
  assert.equal(errors[0],'signaling-open-timeout');assert(instances[0].destroyed);assert(peer.disconnected&&!peer.connecting);
  peer.reconnect();instances[0].ready();assert(peer.connecting);instances[1].ready();assert(!peer.disconnected);
  peer.destroy();assert.equal(clock.count,0);
});
test('fatal signaling error terminates rather than endlessly recreating peer',()=>{
  const {peer,clock,instances}=signalingFixture();const errors=[];peer.on('error',e=>errors.push(e.type));clock.advance(0);instances[0].emit('error',{type:'invalid-key'});
  assert(peer.destroyed);assert.equal(errors[0],'invalid-key');peer.reconnect();assert.equal(instances.length,1);assert.equal(clock.count,0);
});

test('PeerJS disconnect before first open recreates peer even when not destroyed',()=>{
  const {peer,clock,instances}=signalingFixture();clock.advance(0);const old=instances[0];old.disconnect();assert(!old.destroyed);peer.reconnect();assert.equal(instances.length,2);assert(old.destroyed);instances[1].ready();assert(peer.connect('remote').ok);peer.destroy();assert.equal(clock.count,0);
});

test('hung signaling reconnect does not destroy an established PeerJS object',()=>{
  const {peer,clock,instances}=signalingFixture();clock.advance(0);const inner=instances[0];inner.ready();inner.disconnect();peer.reconnect();clock.advance(15000);
  assert(peer.disconnected&&!peer.connecting);assert(!inner.destroyed);assert(inner.disconnected);
  peer.reconnect();assert.equal(instances.length,1);inner.ready();assert(peer.connect('remote').ok);peer.destroy();assert.equal(clock.count,0);
});

test('explicit diagnostic disposal works before open or without close event',()=>{
  const events=new Map(),handlers={};const pc={addEventListener(n,f){events.set(n,f)},removeEventListener(n){events.delete(n)}};
  const conn={peerConnection:pc,on(n,f){handlers[n]=f}};const snapshot=monitorConnection(conn,()=>{});
  assert(events.size>0);snapshot.dispose();assert.equal(events.size,0);snapshot.dispose();handlers.close();assert.equal(events.size,0);
});

test('late open callback outside a signaling attempt cannot revive timed-out peer',()=>{
  const {peer,clock,instances}=signalingFixture();clock.advance(0);const inner=instances[0];inner.ready();inner.disconnect();peer.reconnect();clock.advance(15000);
  assert(peer.disconnected&&!peer.connecting);inner.ready();assert(peer.disconnected);assert.equal(peer.connect('remote'),null);inner.disconnect();peer.reconnect();inner.ready();assert(!peer.disconnected);peer.destroy();assert.equal(clock.count,0);
});
