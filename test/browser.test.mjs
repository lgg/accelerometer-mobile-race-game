import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRace} from '../src/engine.mjs';
import {motionFilter,MOTION_TICK,SENSOR_STALE,requestVibration} from '../src/motion.mjs';
import * as protocol from '../src/protocol.mjs';
import * as network from '../src/network.mjs';
import {makeBrowser,fakeClock,fakeTransport} from './browser-harness.mjs';
const source=readFileSync(new URL('../src/app.mjs',import.meta.url),'utf8');
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const modules={createRace,motionFilter,MOTION_TICK,SENSOR_STALE,requestVibration,...protocol,...network};
async function setup(capacity=8){const clock=fakeClock(),transport=fakeTransport(clock),host=makeBrowser(source,html,modules,clock,transport);host.go('host');host.get('max-players').value=String(capacity);await host.submit();clock.advance(10);const room=host.get('invite-code').value;assert(room.startsWith('mr-r-'));return {clock,transport,host,room};}
async function join({clock,transport,room},mobile=true){const b=makeBrowser(source,html,modules,clock,transport,{mobile});b.go('join');b.get('room-code').value=room;await b.submit();clock.advance(50);return b;}
test('host waits for round-trip registration, mobile remains motion-only, two players join',async()=>{
  const s=await setup();s.transport.rules.drop=(side,m)=>side==='phone'&&m.type==='heartbeat';
  const phone=await join(s);assert(s.host.get('start').disabled);assert(phone.get('boost').hidden);assert(phone.get('connection-status').textContent.includes('confirming'));
  s.transport.rules.drop=()=>false;s.clock.advance(2200);assert.equal(phone.get('connection-status').textContent,'Connected to host');assert(!s.host.get('start').disabled);
  const desktop=await join(s,false);assert.equal(desktop.get('connection-status').textContent,'Connected to host');assert(!desktop.get('boost').hidden);
  assert(s.host.get('race-status').textContent.includes('2 players'));
  phone.go('home');desktop.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});
test('lost welcome and temporary broker outage preserve player score and allow reconnect',async()=>{
  const s=await setup();let lost=true;s.transport.rules.drop=(side,m)=>{if(side==='host'&&m.type==='welcome'&&lost){lost=false;return true;}return false;};
  const phone=await join(s,false);s.clock.advance(2200);assert.equal(phone.get('connection-status').textContent,'Connected to host');
  s.host.get('start').onclick();s.clock.advance(3500);assert(!phone.get('boost').disabled);phone.get('boost').onclick();s.clock.advance(300);
  const lane=()=>s.host.get('lanes').children[0].children[0].children[1].textContent;
  assert.equal(lane(),'2 / 100');s.transport.peers[1].outage();s.clock.advance(6000);assert.equal(phone.get('connection-status').textContent,'Connected to host');assert.equal(lane(),'2 / 100');assert(!phone.get('boost').disabled);phone.get('boost').onclick();s.clock.advance(300);assert.equal(lane(),'4 / 100');
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});
test('host disconnect and duplicate retry preserve one slot; stale lobby reservations expire',async()=>{
  const s=await setup();const phone=await join(s);s.clock.advance(1200);assert.equal(phone.get('connection-status').textContent,'Connected to host');
  s.transport.peers[0].outage();s.clock.advance(7000);assert.equal(phone.get('connection-status').textContent,'Connected to host');assert(s.host.get('race-status').textContent.includes('1 player ready'));
  s.transport.peers[1].outage();s.transport.peers[1].destroy();s.clock.advance(65000);assert.equal(s.host.get('lanes').children.length,0);phone.go('home');assert(s.host.get('start').disabled);s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});
test('missing host stops after bounded attempts and leaving clears pending timers',async()=>{
  const s=await setup();s.host.go('home');const phone=await join(s);s.clock.advance(200000);assert(phone.get('connection-status').textContent.includes('retry limit'));phone.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});
test('late hello from previous attempt does not replace active connection',async()=>{
  const s=await setup();const sent=[];s.transport.rules.drop=(side,m)=>{if(side==='phone'&&m.type==='hello')sent.push(m);return false;};
  const phone=await join(s);s.transport.peers[1].outage();s.clock.advance(7000);assert.equal(phone.get('connection-status').textContent,'Connected to host');assert(sent.length>=2);
  const peer=s.transport.peers[1],rogue=peer.connect(s.room);let reject;rogue.on('open',()=>rogue.send(sent[0]));rogue.on('data',m=>{if(m.type==='reject')reject=m.reason;});s.clock.advance(100);assert(reject.includes('Outdated'));assert.equal(phone.get('connection-status').textContent,'Connected to host');assert(s.host.get('race-status').textContent.includes('1 player ready'));
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});

test('explicit leave immediately frees capacity and closed host does not trigger retries',async()=>{
  const s=await setup();const phone=await join(s);const other=await join(s);assert(s.host.get('race-status').textContent.includes('2 players'));
  phone.go('home');s.clock.advance(20);assert(s.host.get('race-status').textContent.includes('1 player ready'));assert.equal(s.host.get('lanes').children.length,1);
  s.host.go('home');s.clock.advance(20);assert(other.get('connection-status').textContent.includes('Host closed'));const count=s.transport.pairs.length;s.clock.advance(180000);assert.equal(s.transport.pairs.length,count);other.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});

test('initial broker failures retry both room creation and joining',async()=>{
  const clock=fakeClock(),transport=fakeTransport(clock),host=makeBrowser(source,html,modules,clock,transport);
  transport.rules.failSignaling=2;host.go('host');await host.submit();clock.advance(1000);
  assert(!host.get('setup').hidden);assert(host.get('submit').disabled);clock.advance(15000);
  assert(!host.get('game').hidden);const room=host.get('invite-code').value;assert(room.startsWith('mr-r-'));
  transport.rules.failSignaling=2;const phone=await join({clock,transport,room});clock.advance(15000);
  assert.equal(phone.get('connection-status').textContent,'Connected to host');
  phone.go('home');host.go('home');clock.advance(10);assert.equal(clock.count,0);
});
test('silent packet loss and foreground resume cannot score until fresh challenge reply',async()=>{
  const s=await setup();const phone=await join(s,false);s.host.get('start').onclick();s.clock.advance(3500);
  assert(!phone.get('boost').disabled,'initial race is active');
  phone.document.visibilityState='hidden';phone.listeners.get('visibilitychange')();assert(phone.get('boost').disabled,'hidden');
  s.transport.rules.drop=(side,m)=>side==='host'&&m.type==='state'&&typeof m.sync==='string';
  phone.document.visibilityState='visible';phone.listeners.get('visibilitychange')();s.clock.advance(2000);
  assert(phone.get('boost').disabled,'blocked until challenge response');assert(phone.get('connection-status').textContent.includes('Checking'),'checking status');
  s.transport.rules.drop=()=>false;s.clock.advance(2500);assert(!phone.get('boost').disabled,'fresh reply enables movement');assert.equal(phone.get('connection-status').textContent,'Connected to host');
  s.transport.rules.drop=()=>true;s.clock.advance(22000);assert(phone.get('boost').disabled,'silent outage disables movement');assert(phone.get('connection-status').textContent!=='Connected to host','not connected during outage');
  s.transport.rules.drop=()=>false;s.clock.advance(5000);assert.equal(phone.get('connection-status').textContent,'Connected to host');assert(!phone.get('boost').disabled,'recovered scoring');
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});
test('online event revalidates the host and never enables movement while offline',async()=>{
  const s=await setup();const phone=await join(s,false);s.host.get('start').onclick();s.clock.advance(3500);
  phone.listeners.get('offline')();s.clock.advance(1000);assert(phone.get('boost').disabled);assert(phone.get('connection-status').textContent.includes('offline'));
  phone.listeners.get('online')();assert(phone.get('boost').disabled);s.clock.advance(100);assert(!phone.get('boost').disabled);
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});
test('old state and welcome cannot roll score or liveness backwards',async()=>{
  const s=await setup();const captured=[];s.transport.rules.drop=(side,m)=>{if(side==='host'&&(m.type==='state'||m.type==='welcome'))captured.push(m);return false;};
  const phone=await join(s,false);s.host.get('start').onclick();s.clock.advance(3500);phone.get('boost').onclick();s.clock.advance(300);const lane=()=>phone.get('lanes').children[0].children[0].children[1].textContent;
  assert.equal(lane(),'2 / 100');const old=captured.find(m=>m.state.phase==='running'&&m.state.players[0].score===0);
  s.transport.pairs[0].c.emit('data',old);assert.equal(lane(),'2 / 100');
  s.transport.pairs[0].c.emit('data',captured[0]);assert.equal(lane(),'2 / 100');
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});
test('capacity rejection is terminal even when the network service disconnects later',async()=>{
  const s=await setup(4),phones=[];for(let i=0;i<5;i++)phones.push(await join(s));
  assert(s.host.get('race-status').textContent.includes('4 players'));assert(phones[4].get('connection-status').textContent.includes('Room is full'));assert(phones[4].get('retry-connection').hidden);
  const count=s.transport.pairs.length;s.transport.peers[5].outage();s.clock.advance(200000);assert.equal(s.transport.pairs.length,count);assert(phones[4].get('connection-status').textContent.includes('Room is full'));
  phones.forEach(p=>p.go('home'));s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});

test('explicit offline does not burn channel retries and online rejoins with same score',async()=>{
  const s=await setup();const phone=await join(s,false);s.host.get('start').onclick();s.clock.advance(3500);
  phone.get('boost').onclick();s.clock.advance(300);const lane=()=>s.host.get('lanes').children[0].children[0].children[1].textContent;
  assert.equal(lane(),'2 / 100');const attempts=s.transport.pairs.length;
  phone.listeners.get('offline')();s.transport.peers[1].outage();s.clock.advance(35000);
  assert.equal(s.transport.pairs.length,attempts);assert(phone.get('boost').disabled);assert(phone.get('connection-status').textContent.includes('offline'));
  phone.listeners.get('online')();s.clock.advance(10000);assert.equal(phone.get('connection-status').textContent,'Connected to host');assert.equal(lane(),'2 / 100');assert(!phone.get('boost').disabled);
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});
test('wrong player identity cannot confirm a new registration and abandoned lobby slot is freed',async()=>{
  const s=await setup();const peer=s.transport.relay({room:s.room,host:false});s.clock.advance(2);
  const c=peer.connect(s.room);c.on('open',()=>c.send({type:'hello',token:'a'.repeat(32),name:'Unconfirmed',version:modules.PROTOCOL_VERSION,attempt:1}));
  c.on('data',msg=>{if(msg.type==='welcome')c.send({type:'heartbeat',id:'f'.repeat(32)});});
  s.clock.advance(100);assert(s.host.get('start').disabled);assert.equal(s.host.get('lanes').children.length,1);
  c.close();s.clock.advance(100);assert.equal(s.host.get('lanes').children.length,0);assert(s.host.get('start').disabled);
  peer.destroy();s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});

test('ordinary WebRTC room uses lifecycle adapter and joins after transient initial signaling failure',async()=>{
  const clock=fakeClock(),transport=fakeTransport(clock),host=makeBrowser(source,html,modules,clock,transport);
  transport.rules.failSignaling=1;host.go('host');host.get('compat').checked=false;await host.submit();clock.advance(10000);
  const room=host.get('invite-code').value;assert(room.startsWith('mr-')&&!room.startsWith('mr-r-'));
  const phone=await join({clock,transport,room});clock.advance(1000);assert.equal(phone.get('connection-status').textContent,'Connected to host');
  transport.peers.at(-1).outage();clock.advance(7000);assert.equal(phone.get('connection-status').textContent,'Connected to host');
  phone.go('home');host.go('home');clock.advance(400);assert.equal(clock.count,0);
});

test('synchronous channel close during first hello is retried and releases timers',async()=>{
  const s=await setup();let closed=false;s.transport.rules.closeOnSend=(side,m)=>{if(!closed&&side==='phone'&&m.type==='hello'){closed=true;return true;}return false;};
  const phone=await join(s);s.clock.advance(5000);assert(closed);assert.equal(phone.get('connection-status').textContent,'Connected to host');assert(s.host.get('race-status').textContent.includes('1 player ready'));
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});

test('manual retry after exhausted channel retries rejoins same room without duplicate player',async()=>{
  const s=await setup();const phone=await join(s,false);const initialLane=s.host.get('lanes').children[0];const first=s.transport.pairs[0].c;const initial=s.transport.peers[1];const sent=[];s.transport.rules.drop=(side,m)=>{if(side==='phone'&&m.type==='hello')sent.push(m);return side==='host'&&m.type==='welcome'||side==='host'&&m.type==='state';};
  initial.outage();s.clock.advance(50000);assert(!phone.get('retry-connection').hidden);assert(initial.destroyed);assert(phone.get('boost').disabled);
  const old=s.transport.peers.at(-1);s.transport.rules.drop=(side,m)=>{if(side==='phone'&&m.type==='hello')sent.push(m);return false;};
  phone.get('retry-connection').onclick();s.clock.advance(1000);assert.equal(phone.get('connection-status').textContent,'Connected to host');assert(phone.get('retry-connection').hidden);
  assert(sent.length>1);assert.equal(sent[0].token,sent.at(-1).token);assert(sent.at(-1).attempt>sent[0].attempt);assert(s.host.get('race-status').textContent.includes('1 player ready'));assert.equal(s.host.get('lanes').children[0],initialLane);
  old.emit('error',{type:'relay-init'});first.emit('close');s.clock.advance(100);assert.equal(phone.get('connection-status').textContent,'Connected to host');
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});
test('synchronous close on confirmation cannot render a false connected status',async()=>{
  const s=await setup();let count=0;s.transport.rules.closeOnSend=(side,m)=>side==='phone'&&m.type==='heartbeat'&&++count===2;
  const phone=await join(s,false);assert(phone.get('connection-status').textContent!=='Connected to host');assert(phone.get('boost').disabled);
  s.clock.advance(3000);assert.equal(phone.get('connection-status').textContent,'Connected to host');
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});
test('rematch retains unexpired reservation and permits same player to reconnect',async()=>{
  const s=await setup();const phone=await join(s,false);const other=await join(s,false);s.host.get('start').onclick();s.clock.advance(3500);
  other.get('boost').onclick();s.clock.advance(300);
  phone.listeners.get('offline')();s.transport.peers[1].outage();s.clock.advance(1000);
  // Finish quickly by scoring the connected controller.
  for(let i=0;i<50;i++){other.get('boost').onclick();s.clock.advance(160);}
  assert(!s.host.get('again').hidden);s.host.get('again').onclick();s.clock.advance(300);
  assert.equal(s.host.get('lanes').children.length,2);phone.listeners.get('online')();s.clock.advance(6000);assert.equal(phone.get('connection-status').textContent,'Connected to host');assert(s.host.get('race-status').textContent.includes('2 players'));
  phone.go('home');other.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});

test('signaling exhaustion before first open is manually recoverable without leaving game',async()=>{
  const s=await setup();s.transport.rules.failSignaling=100;const phone=await join(s);s.clock.advance(70000);
  assert(!phone.get('retry-connection').hidden);assert(!phone.get('game').hidden);assert(phone.get('boost').disabled);
  const old=s.transport.peers.at(-1);assert(old.destroyed);s.transport.rules.failSignaling=0;
  phone.get('retry-connection').onclick();s.clock.advance(1000);assert.equal(phone.get('connection-status').textContent,'Connected to host');assert(phone.get('retry-connection').hidden);
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});
test('offline host cannot start a race using stale player state',async()=>{
  const s=await setup();const phone=await join(s);assert(!s.host.get('start').disabled);
  s.host.listeners.get('offline')();s.host.get('start').onclick();s.clock.advance(100);assert(s.host.get('start').disabled);assert.equal(s.host.get('race-title').textContent,'Waiting for racers');
  s.host.listeners.get('online')();s.clock.advance(100);assert(!s.host.get('start').disabled);
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});

test('host retry exhaustion can restore same room and permit new player without resetting UI',async()=>{
  const s=await setup();const old=s.transport.peers[0];s.transport.rules.failSignaling=100;old.outage();s.clock.advance(70000);
  assert(!s.host.get('retry-host').hidden);assert.equal(s.host.get('invite-code').value,s.room);
  s.transport.rules.failSignaling=0;s.host.get('retry-host').onclick();s.clock.advance(10000);
  assert(s.host.get('retry-host').hidden);assert.equal(s.host.get('invite-code').value,s.room);
  const phone=await join(s);assert.equal(phone.get('connection-status').textContent,'Connected to host');
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});
test('destroyed host peer can be recreated with same room; late old events are ignored',async()=>{
  const s=await setup();const old=s.transport.peers[0];old.destroy();old.emit('error',{type:'relay-network'});assert(!s.host.get('retry-host').hidden);
  s.host.get('retry-host').onclick();s.clock.advance(1000);assert(s.host.get('retry-host').hidden);assert.equal(s.host.get('invite-code').value,s.room);assert(s.transport.peers[1]!==old);
  old.emit('error',{type:'relay-init'});old.emit('disconnected');assert(s.host.get('retry-host').hidden);
  const phone=await join(s);assert.equal(phone.get('connection-status').textContent,'Connected to host');
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});

test('available sensor auto-enables without a click and earns points in live race',async()=>{
  const s=await setup();const phone=makeBrowser(source,html,modules,s.clock,s.transport,{mobile:true,motionApi:{}});phone.go('join');phone.get('room-code').value=s.room;await phone.submit();s.clock.advance(50);
  const feed=()=>phone.listeners.get('devicemotion')({accelerationIncludingGravity:{x:6*Math.sin(s.clock.time/75),y:0,z:9.81}});feed();assert(phone.get('motion').hidden);assert(phone.get('motion-alert').hidden);
  s.host.get('start').onclick();for(let i=0;i<240;i++){s.clock.advance(20);feed();}
  assert(Number(s.host.get('lanes').children[0].children[0].children[1].textContent.split(' / ')[0])>0);
  phone.go('home');s.host.go('home');s.clock.advance(10);assert(!phone.listeners.has('devicemotion'));assert.equal(s.clock.count,0);
});
test('permission prompt appears only after no readings and disappears on grant or late data',async()=>{
  const s=await setup();let requests=0;const phone=makeBrowser(source,html,modules,s.clock,s.transport,{mobile:true,motionApi:{requestPermission:async()=>{requests++;return 'granted';}}});phone.go('join');phone.get('room-code').value=s.room;await phone.submit();s.clock.advance(2300);
  assert(!phone.get('motion').hidden);assert(!phone.get('motion-alert').hidden);assert.equal(requests,0);
  await phone.get('motion').onclick();assert.equal(requests,1);phone.listeners.get('devicemotion')({acceleration:{x:0,y:0,z:0}});assert(phone.get('motion').hidden);assert(phone.get('motion-alert').hidden);
  s.clock.advance(2400);assert(!phone.get('motion-alert').hidden);phone.listeners.get('devicemotion')({acceleration:{x:0,y:0,z:0}});assert(phone.get('motion-alert').hidden);
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});
test('mobile vibration test and start cue invoke supported browser API',async()=>{
  const s=await setup(),patterns=[];const phone=makeBrowser(source,html,modules,s.clock,s.transport,{mobile:true,motionApi:{},vibrate:pattern=>{patterns.push(pattern);return true;}});phone.go('join');phone.get('room-code').value=s.room;await phone.submit();s.clock.advance(50);
  assert(!phone.get('test-vibration').hidden);phone.get('test-vibration').onclick();assert.equal(patterns.length,1);assert(phone.get('vibration-status').textContent.includes('accepted'));
  s.host.get('start').onclick();s.clock.advance(3500);assert(patterns.includes(180));phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});

test('already-granted motion permission never requests permission when valid samples arrive',async()=>{
  const s=await setup();let requests=0;const phone=makeBrowser(source,html,modules,s.clock,s.transport,{mobile:true,motionApi:{requestPermission:async()=>{requests++;return 'granted';}}});phone.go('join');phone.get('room-code').value=s.room;await phone.submit();s.clock.advance(50);
  for(let i=0;i<150;i++){s.clock.advance(20);phone.listeners.get('devicemotion')({accelerationIncludingGravity:{x:0,y:0,z:9.81}});}
  assert.equal(requests,0);assert(phone.get('motion').hidden);assert(phone.get('motion-alert').hidden);
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});
test('motion permission denial preserves a visible retry and never enables unavailable sensor',async()=>{
  const s=await setup();const phone=makeBrowser(source,html,modules,s.clock,s.transport,{mobile:true,motionApi:{requestPermission:async()=> 'denied'}});phone.go('join');phone.get('room-code').value=s.room;await phone.submit();s.clock.advance(2300);
  await phone.get('motion').onclick();assert(!phone.get('motion').hidden);assert(!phone.get('motion-alert').hidden);assert(phone.get('motion-alert-text').textContent.includes('denied'));
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});

test('short code connects to same room and long invitation remains valid',async()=>{
  const s=await setup();await Promise.resolve();const code=s.host.get('short-code').value;assert(/^\d{4} \d{4}$/.test(code));assert(s.host.get('invite-link').value.includes(s.room));
  const phone=makeBrowser(source,html,modules,s.clock,s.transport,{mobile:true});phone.go('join');phone.get('room-code').value=code.replace(' ','');await phone.submit();s.clock.advance(50);assert.equal(phone.get('connection-status').textContent,'Connected to host');assert(!phone.get('test-vibration').hidden);phone.get('test-vibration').onclick();assert(phone.get('vibration-status').textContent.includes('unavailable'));
  const long=await join(s,false);assert.equal(long.get('connection-status').textContent,'Connected to host');
  phone.go('home');long.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});

test('result banner distinguishes winner and loser and clears on rematch',async()=>{
  const s=await setup();const first=await join(s,false),second=await join(s,false);
  assert(first.get('race-result').hidden);assert(second.get('race-result').hidden);
  s.host.get('start').onclick();s.clock.advance(3500);
  for(let i=0;i<50;i++){first.get('boost').onclick();s.clock.advance(160);}
  assert(!first.get('race-result').hidden);assert.equal(first.get('result-title').textContent,'You win!');assert.equal(first.get('race-result').dataset.outcome,'winner');assert.equal(first.get('controller-title').textContent,'Race complete');
  assert(!second.get('race-result').hidden);assert.equal(second.get('result-title').textContent,'Good luck next time!');assert.equal(second.get('race-result').dataset.outcome,'loser');assert.equal(s.host.get('race-result').dataset.outcome,'winner');
  s.host.get('again').onclick();s.clock.advance(300);assert(first.get('race-result').hidden);assert(second.get('race-result').hidden);assert(s.host.get('race-result').hidden);
  first.go('home');second.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});
test('timeout without a winner is neutral, not a defeat',async()=>{
  const s=await setup();const phone=await join(s,false);s.host.get('start').onclick();s.clock.advance(64000);
  assert(!phone.get('race-result').hidden);assert.equal(phone.get('race-result').dataset.outcome,'neutral');assert.equal(phone.get('result-title').textContent,'Round over!');
  phone.go('home');s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});
test('blank names assigned by host remain distinct through reconnection',async()=>{
  const s=await setup();const phones=[];
  for(const name of ['','   ']){const phone=makeBrowser(source,html,modules,s.clock,s.transport,{mobile:false});phone.go('join');phone.get('room-code').value=s.room;phone.get('nickname').value=name;await phone.submit();s.clock.advance(50);phones.push(phone);}
  const names=()=>s.host.get('lanes').children.map(l=>l.children[0].children[0].textContent);
  const original=names();assert.equal(original.length,2);assert(original[0]!==original[1]);assert(original.every(n=>n!=='Racer'));
  s.transport.peers[1].outage();s.clock.advance(10000);assert.equal(phones[0].get('connection-status').textContent,'Connected to host');assert.equal(names().join('|'),original.join('|'));
  phones.forEach(p=>p.go('home'));s.host.go('home');s.clock.advance(10);assert.equal(s.clock.count,0);
});

test('host capacity choices admit exactly the selected number of racers',async()=>{
  for(const capacity of [4,8,12,16]){
    const s=await setup(capacity),phones=[];for(let i=0;i<capacity;i++)phones.push(await join(s,false));
    assert.equal(s.host.get('lanes').children.length,capacity);assert(s.host.get('race-status').textContent.includes(capacity+'/'+capacity+' slots occupied'));
    assert(phones.every(p=>p.get('connection-status').textContent==='Connected to host'));assert.equal(s.host.get('lanes').dataset.compact,String(capacity>8));
    const extra=await join(s,false);assert(extra.get('connection-status').textContent.includes('Room is full'));
    phones[0].go('home');s.clock.advance(100);const replacement=await join(s,false);assert.equal(replacement.get('connection-status').textContent,'Connected to host');assert.equal(s.host.get('lanes').children.length,capacity);
    phones.slice(1).forEach(p=>p.go('home'));replacement.go('home');extra.go('home');s.host.go('home');s.clock.advance(20);assert.equal(s.clock.count,0);
  }
});
test('sixteen racers score concurrently, reconnect in a full room and receive final result',async()=>{
  const s=await setup(16),phones=[];for(let i=0;i<16;i++)phones.push(await join(s,false));
  s.host.get('start').onclick();s.clock.advance(3500);
  for(let i=0;i<5;i++){for(const phone of phones)phone.get('boost').onclick();s.clock.advance(200);}
  const scores=()=>s.host.get('lanes').children.map(l=>l.children[0].children[1].textContent);
  assert(scores().every(x=>x==='10 / 100'));s.transport.peers[1].outage();s.clock.advance(6000);assert.equal(phones[0].get('connection-status').textContent,'Connected to host');assert(scores().every(x=>x==='10 / 100'));
  for(let i=0;i<45;i++){phones[0].get('boost').onclick();s.clock.advance(160);}
  s.clock.advance(500);assert.equal(phones[0].get('result-title').textContent,'You win!');assert(phones.slice(1).every(p=>p.get('race-result').dataset.outcome==='loser'));
  phones.forEach(p=>p.go('home'));s.host.go('home');s.clock.advance(20);assert.equal(s.clock.count,0);
});

test('sixteen-player ordinary WebRTC room accepts its full roster and reconnects',async()=>{
  const clock=fakeClock(),transport=fakeTransport(clock),host=makeBrowser(source,html,modules,clock,transport);
  host.go('host');host.get('compat').checked=false;host.get('max-players').value='16';await host.submit();clock.advance(10);
  const room=host.get('invite-code').value;assert(room.startsWith('mr-')&&!room.startsWith('mr-r-'));
  const s={clock,transport,host,room},phones=[];for(let i=0;i<16;i++)phones.push(await join(s,false));
  assert(phones.every(p=>p.get('connection-status').textContent==='Connected to host'));assert.equal(host.get('lanes').children.length,16);
  const extra=await join(s,false);assert(extra.get('connection-status').textContent.includes('Room is full'));
  transport.peers[1].outage();clock.advance(7000);assert.equal(phones[0].get('connection-status').textContent,'Connected to host');assert.equal(host.get('lanes').children.length,16);
  phones.forEach(p=>p.go('home'));extra.go('home');host.go('home');clock.advance(400);assert.equal(clock.count,0);
});

test('large-room controller identifies its own track, resets compact mode on exit and validates room size',async()=>{
  const s=await setup(16),phones=[];for(let i=0;i<16;i++)phones.push(await join(s,i===15));const last=phones[15];
  assert.equal(last.get('lanes').dataset.compact,'true');assert.equal(last.get('lanes').children.filter(l=>l.dataset.self==='true').length,1);assert.equal(last.get('lanes').children[15].dataset.self,'true');
  assert(s.host.get('lanes').children.every(l=>l.dataset.self==='false'));
  last.go('home');last.go('join');last.get('room-code').value=s.room;await last.submit();assert.equal(last.get('lanes').dataset.compact,'false');s.clock.advance(100);assert.equal(last.get('lanes').dataset.compact,'true');
  phones.forEach(p=>p.go('home'));s.host.go('home');s.clock.advance(20);assert.equal(s.clock.count,0);
});
test('old protocol and invalid host capacity fail cleanly',async()=>{
  const s=await setup(16);const peer=s.transport.relay({room:s.room,host:false});s.clock.advance(10);const c=peer.connect(s.room);let rejected='';c.on('open',()=>c.send({type:'hello',token:'f'.repeat(32),name:'Old',version:modules.PROTOCOL_VERSION-1,attempt:1}));c.on('data',m=>{if(m.type==='reject')rejected=m.reason;});s.clock.advance(100);assert(rejected.includes('Incompatible game version'));assert.equal(s.host.get('lanes').children.length,0);peer.destroy();s.host.go('home');s.clock.advance(20);assert.equal(s.clock.count,0);
  const clock=fakeClock(),transport=fakeTransport(clock),host=makeBrowser(source,html,modules,clock,transport);host.go('host');host.get('max-players').value='17';await host.submit();assert(host.get('setup-status').textContent.includes('supported room size'));assert.equal(transport.peers.length,0);assert.equal(clock.count,0);
});

test('sixteen simultaneous joins and host outage restore full roster and scores',async()=>{
  const s=await setup(16),phones=[];
  for(let i=0;i<16;i++){const phone=makeBrowser(source,html,modules,s.clock,s.transport,{mobile:false});phone.go('join');phone.get('room-code').value=s.room;phone.get('nickname').value='';phones.push(phone);}
  await Promise.all(phones.map(p=>p.submit()));s.clock.advance(500);
  assert(phones.every(p=>p.get('connection-status').textContent==='Connected to host'));assert.equal(s.host.get('lanes').children.length,16);
  const roster=()=>s.host.get('lanes').children.map(l=>l.children[0].children[0].textContent.replace(' · offline','')).join('|');
  const original=roster();assert.equal(new Set(original.split('|')).size,16);
  s.host.get('start').onclick();s.clock.advance(3500);
  for(const p of phones)p.get('boost').onclick();s.clock.advance(500);
  s.transport.peers[0].outage();s.clock.advance(10000);
  assert(phones.every(p=>p.get('connection-status').textContent==='Connected to host'));assert.equal(roster(),original);assert(s.host.get('lanes').children.every(l=>l.children[0].children[1].textContent==='2 / 100'));
  s.host.go('home');s.clock.advance(100);assert(phones.every(p=>p.get('connection-status').textContent.includes('Host closed the room')));
  phones.forEach(p=>p.go('home'));s.clock.advance(20);assert.equal(s.clock.count,0);
});

test('replacement of an unconfirmed registration does not reserve a ghost lobby slot',async()=>{
  const s=await setup(4),phones=[];for(let i=0;i<3;i++)phones.push(await join(s,false));
  const peer=s.transport.relay({room:s.room,host:false});s.clock.advance(10);const token='a'.repeat(32);
  function open(attempt){const c=peer.connect(s.room);c.on('open',()=>c.send({type:'hello',token,name:'Pending',version:modules.PROTOCOL_VERSION,attempt}));s.clock.advance(50);return c;}
  const first=open(1),second=open(2);assert(!first.open);assert(second.open);assert.equal(s.host.get('lanes').children.length,4);
  second.close();s.clock.advance(100);assert.equal(s.host.get('lanes').children.length,3);
  const replacement=await join(s,false);assert.equal(replacement.get('connection-status').textContent,'Connected to host');assert.equal(s.host.get('lanes').children.length,4);
  peer.destroy();phones.forEach(p=>p.go('home'));replacement.go('home');s.host.go('home');s.clock.advance(20);assert.equal(s.clock.count,0);
});
test('confirmed player pending reconnection is preserved across rematch',async()=>{
  const s=await setup(4),first=await join(s,false),second=await join(s,false);
  const names=()=>s.host.get('lanes').children.map(l=>l.children[0].children[0].textContent.replace(' · offline','')).join('|');
  const original=names();s.host.get('start').onclick();s.clock.advance(3500);
  for(let i=0;i<50;i++){first.get('boost').onclick();s.clock.advance(160);}
  assert(!s.host.get('again').hidden);
  s.transport.rules.drop=(side,m)=>side==='phone'&&m.type==='heartbeat';
  s.transport.peers[1].outage();s.clock.advance(5000);assert(first.get('connection-status').textContent.includes('confirming'),first.get('connection-status').textContent);
  s.host.get('again').onclick();s.clock.advance(500);assert.equal(names(),original);assert.equal(s.host.get('lanes').children.length,2);
  s.transport.rules.drop=()=>false;s.clock.advance(2500);assert.equal(first.get('connection-status').textContent,'Connected to host');assert.equal(names(),original);
  first.go('home');second.go('home');s.host.go('home');s.clock.advance(20);assert.equal(s.clock.count,0);
});
test('unconfirmed reconnect attempts cannot extend the original reservation indefinitely',async()=>{
  const s=await setup(4),peer=s.transport.relay({room:s.room,host:false});s.clock.advance(10);const token='b'.repeat(32);let id;
  function open(attempt,confirm){const c=peer.connect(s.room);c.on('open',()=>c.send({type:'hello',token,name:'Reserved',version:modules.PROTOCOL_VERSION,attempt}));c.on('data',m=>{if(m.type==='welcome'){id=m.id;if(confirm)c.send({type:'heartbeat',id});}});s.clock.advance(50);return c;}
  const first=open(1,true);assert(id);first.close();s.clock.advance(50000);const pending=open(2,false);assert(pending.open);s.clock.advance(5000);pending.close();const last=open(3,false);assert(last.open);
  s.clock.advance(6000);assert(!last.open);assert.equal(s.host.get('lanes').children.length,0);
  peer.destroy();s.host.go('home');s.clock.advance(20);assert.equal(s.clock.count,0);
});

test('direct WebRTC explicit leave frees capacity and host close reaches remaining players',async()=>{
  const clock=fakeClock(),transport=fakeTransport(clock),host=makeBrowser(source,html,modules,clock,transport);
  host.go('host');host.get('compat').checked=false;host.get('max-players').value='4';await host.submit();clock.advance(10);
  const s={clock,transport,host,room:host.get('invite-code').value},phones=[];for(let i=0;i<4;i++)phones.push(await join(s,false));
  phones[0].go('home');clock.advance(50);assert.equal(host.get('lanes').children.length,3);
  const replacement=await join(s,false);assert.equal(replacement.get('connection-status').textContent,'Connected to host');
  host.go('home');clock.advance(400);assert([...phones.slice(1),replacement].every(p=>p.get('connection-status').textContent.includes('Host closed the room')));
  phones.slice(1).forEach(p=>p.go('home'));replacement.go('home');clock.advance(400);assert.equal(clock.count,0);
});

test('synchronous channel close during foreground challenge cannot leave an obsolete resume timer',async()=>{
  const s=await setup(),phone=await join(s,false);let once=true;
  s.transport.rules.closeOnSend=(side,m)=>{if(once&&side==='phone'&&m.type==='heartbeat'&&m.sync){once=false;return true;}return false;};
  phone.document.visibilityState='hidden';phone.listeners.get('visibilitychange')();phone.document.visibilityState='visible';phone.listeners.get('visibilitychange')();
  s.clock.advance(8000);assert(!once);assert.equal(phone.get('connection-status').textContent,'Connected to host');
  const attempts=s.transport.pairs.length;s.clock.advance(10000);assert.equal(s.transport.pairs.length,attempts);phone.go('home');s.host.go('home');s.clock.advance(20);assert.equal(s.clock.count,0);
});

test('unconfirmed initial handshake cannot extend its deadline by replacing the channel',async()=>{
  const s=await setup(4),phones=[];for(let i=0;i<3;i++)phones.push(await join(s,false));
  const peer=s.transport.relay({room:s.room,host:false});s.clock.advance(10);const token='9'.repeat(32);
  function open(attempt){const c=peer.connect(s.room);c.on('open',()=>c.send({type:'hello',token,name:'Pending',version:modules.PROTOCOL_VERSION,attempt}));s.clock.advance(50);return c;}
  const first=open(1);s.clock.advance(8000);const second=open(2);assert(!first.open&&second.open);s.clock.advance(7100);assert(!second.open);assert.equal(s.host.get('lanes').children.length,3);
  const replacement=await join(s,false);assert.equal(replacement.get('connection-status').textContent,'Connected to host');
  peer.destroy();phones.forEach(p=>p.go('home'));replacement.go('home');s.host.go('home');s.clock.advance(20);assert.equal(s.clock.count,0);
});
test('pending registrations receive welcome retries but no periodic state traffic',async()=>{
  const s=await setup(16),phone=await join(s,false),peer=s.transport.relay({room:s.room,host:false});s.clock.advance(10);const received=[];
  const c=peer.connect(s.room);c.on('open',()=>c.send({type:'hello',token:'8'.repeat(32),name:'Pending',version:modules.PROTOCOL_VERSION,attempt:1}));c.on('data',m=>received.push(m));s.clock.advance(3000);
  assert(received.some(m=>m.type==='welcome'));assert(!received.some(m=>m.type==='state'));
  c.send({type:'heartbeat',id:received.find(m=>m.type==='welcome').id});s.clock.advance(1500);assert(received.some(m=>m.type==='state'));assert(s.host.get('race-status').textContent.includes('2 players'));
  peer.destroy();phone.go('home');s.host.go('home');s.clock.advance(20);assert.equal(s.clock.count,0);
});

test('fatal signaling while offline exposes same-room retry when network returns',async()=>{
  const s=await setup(4),phone=await join(s,false);const original=s.host.get('lanes').children[0];
  phone.listeners.get('offline')();const old=s.transport.peers[1];old.destroy();old.emit('error',{type:'invalid-key'});s.clock.advance(1000);
  phone.listeners.get('online')();assert(!phone.get('retry-connection').hidden);assert(phone.get('connection-status').textContent.includes('service stopped'));
  phone.get('retry-connection').onclick();s.clock.advance(5000);assert.equal(phone.get('connection-status').textContent,'Connected to host');assert.equal(s.host.get('lanes').children[0],original);
  phone.go('home');s.host.go('home');s.clock.advance(20);assert.equal(s.clock.count,0);
});
test('newer state delivered inside confirmation heartbeat cannot be overwritten by older welcome',async()=>{
  const s=await setup(4);let confirmed=null,injected=false,beats=0;
  s.transport.rules.drop=(side,m)=>{if(side==='host'&&m.type==='welcome'&&m.state.players.some(p=>p.id===m.id&&p.connected))confirmed=m;return false;};
  s.transport.rules.closeOnSend=(side,m)=>{
    if(side==='phone'&&m.type==='heartbeat'&&++beats===2&&confirmed){
      injected=true;const state={...confirmed.state,players:[...confirmed.state.players,{id:'f'.repeat(32),name:'New racer',color:'blue',bot:false,connected:true,score:0}]};
      s.transport.pairs[0].c.emit('data',{...confirmed,type:'state',revision:confirmed.revision+100,state});
    }return false;
  };
  const phone=await join(s,false);assert(injected);assert.equal(phone.get('lanes').children.length,2);assert(phone.get('lanes').children.some(l=>l.children[0].children[0].textContent==='New racer'));
  phone.go('home');s.host.go('home');s.clock.advance(20);assert.equal(s.clock.count,0);
});
test('duplicate channel open cannot postpone initial registration timeout',async()=>{
  const s=await setup(4),peer=s.transport.relay({room:s.room,host:false});s.clock.advance(10);const c=peer.connect(s.room);s.clock.advance(20);
  s.clock.advance(8000);s.transport.pairs[0].h.emit('open');s.clock.advance(2100);assert(!c.open);
  peer.destroy();s.host.go('home');s.clock.advance(20);assert.equal(s.clock.count,0);
});
