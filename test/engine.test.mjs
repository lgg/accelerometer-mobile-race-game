import test from 'node:test';
import assert from 'node:assert/strict';
import {createRace} from '../src/engine.mjs';
import {motionFilter,isMobileDevice,requestVibration} from '../src/motion.mjs';
test('lobby capacity, names and unique colors',()=>{const r=createRace();for(let i=0;i<4;i++)assert(r.add(String(i),'x'.repeat(30)));assert(!r.add('5','x'));assert(!r.add('0','x'));assert.equal(new Set(r.snapshot(0).players.map(p=>p.color)).size,4);assert.equal(r.snapshot(0).players[0].name.length,24);r.connection('0',false);assert(r.add('5','new'));});
test('countdown, round guard, rate limit, winner, rematch',()=>{const r=createRace({target:60});r.add('a','A');assert(r.start(0));assert(!r.start(0));assert(!r.move('a',1,1000));r.tick(3000);assert(!r.move('a',0,3000));assert(!r.move('unknown',1,3000));assert(!r.move('a',1,NaN));assert(r.move('a',1,3000));assert(!r.move('a',1,3010));for(let i=1;i<30;i++)assert(r.move('a',1,3000+i*120));assert.equal(r.snapshot(7000).winner,'a');assert(!r.move('a',1,8000));assert(r.reset());assert(r.start(9000));r.tick(12000);assert(!r.move('a',1,12000));assert(r.move('a',2,12000));});
test('timeout, tie and reconnect',()=>{const r=createRace({seconds:30});r.add('a','A');r.add('b','B');r.start(0);r.tick(3000);r.move('a',1,3000);r.move('b',1,3000);r.connection('a',false);assert(!r.move('a',1,3200));r.connection('a',true);r.tick(33000);assert.equal(r.snapshot(33000).winner,null);r.reset();r.start(40000);r.tick(43000);r.move('a',2,43000);r.tick(73000);assert.equal(r.snapshot(73000).winner,'a');});
test('bots and last human disconnect',()=>{const r=createRace({random:()=>0});r.add('a','A');r.add('bot','Bot',{bot:true});r.start(0);r.tick(3000);assert.equal(r.snapshot(3000).players[1].score,2);assert(!r.move('bot',1,3200));r.connection('a',false);assert.equal(r.snapshot(3200).phase,'finished');assert.equal(r.snapshot(3200).winner,null);});
test('continuous motion scores while sustained and stronger motion scores more',()=>{function run(x){const f=motionFilter();let points=0;for(let t=0;t<=3000;t+=20){f.sample({acceleration:{x,y:0,z:0}},t);if(t%200===0)points+=f.take(t);}return points;}assert.equal(run(0),0);assert(run(5)>0);assert(run(14)>run(5));});

test('invalid clocks and premature moves cannot mutate a race',()=>{const r=createRace();assert(!r.add('','A'));assert(!r.add('a'.repeat(81),'A'));assert(r.add('a','A'));assert(!r.start(NaN));assert(r.start(0));r.tick(NaN);assert.equal(r.snapshot(0).phase,'countdown');r.tick(3000);assert(!r.move('a',1,2999));assert(!r.move('a',1,Infinity));assert(r.move('a',1,3000));});
test('all humans leave during countdown; bot cannot win an abandoned race',()=>{const r=createRace({random:()=>0});r.add('a','A');r.add('b','B',{bot:true});r.start(0);r.connection('a',false);assert.equal(r.snapshot(1000).phase,'finished');assert.equal(r.snapshot(1000).winner,null);assert(r.reset());assert(!r.start(2000));});
test('sensor invalid readings, stationary gravity, and pause reset',()=>{const f=motionFilter();assert(!f.sample(null,0).available);assert(!f.sample({acceleration:{x:1e300,y:0,z:0}},0).available);assert(!f.sample({acceleration:{x:9,y:0,z:0}},NaN).available);for(let t=0;t<1000;t+=20){f.sample({accelerationIncludingGravity:{x:0,y:0,z:9.8}},t);assert.equal(f.take(t),0);}assert(f.sample({acceleration:{x:15,y:0,z:0}},1000).available);f.sample({acceleration:{x:0,y:0,z:0}},3000);assert.equal(f.take(3000),0);});
test('host validates and applies variable movement score',()=>{const r=createRace();r.add('a','A');r.start(0);r.tick(3000);assert(!r.move('a',1,3000,5));assert(!r.move('a',1,3000,0));assert(!r.move('a',1,3000,1.5));assert(r.move('a',1,3000,1));assert(r.move('a',1,3160,4));assert.equal(r.snapshot(3160).players[0].score,5);});
test('mobile detection includes iPad desktop UA but not touch Windows desktop',()=>{assert(isMobileDevice({userAgent:'Android'}));assert(isMobileDevice({userAgent:'iPhone'}));assert(isMobileDevice({platform:'MacIntel',maxTouchPoints:5}));assert(!isMobileDevice({platform:'Win32',maxTouchPoints:10}));});

test('pending network players cannot start or move; temporary outage preserves score and round',()=>{const r=createRace({allowReconnect:true});assert(r.add('a','A',{connected:false}));assert(!r.start(0));assert(r.connection('a',true));assert(r.start(0));r.tick(3000);assert(r.move('a',1,3000,4));assert(r.connection('a',false,{preserve:true}));assert.equal(r.snapshot(4000).phase,'running');assert(!r.move('a',1,4000,4));assert(r.connection('a',true));assert.equal(r.snapshot(4000).players[0].score,4);assert(r.move('a',1,4000,4));});
test('offline reservations occupy lobby slots until explicitly released',()=>{const r=createRace({maxPlayers:1,allowReconnect:true});assert(r.add('a','A',{connected:false}));assert(!r.add('b','B'));assert(r.removeOffline('a'));assert(r.add('b','B'));assert(!r.removeOffline('b'));});

test('rematch retains reserved offline players but drops expired offline players',()=>{
  const race=createRace({allowReconnect:true});race.add('one','One');race.add('two','Two');race.add('three','Three');
  race.start(0);race.tick(3000);race.move('one',1,3000,4);race.connection('two',false,{preserve:true});race.connection('three',false,{preserve:true});race.tick(48000);
  assert(race.reset({preserveOffline:new Set(['two'])}));const state=race.snapshot(48000);assert.equal(state.phase,'lobby');assert.equal(state.players.length,2);assert.equal(state.players.find(p=>p.id==='two').connected,false);assert.equal(state.players.find(p=>p.id==='one').score,0);assert(race.connection('two',true));
});

test('motion score is comparable across sensor rates with identical physical trace',()=>{
  function run(step){const f=motionFilter();let next=0,score=0;for(let t=0;t<=10000;t++){if(t>=next){f.sample({accelerationIncludingGravity:{x:4*Math.sin(t/1000*2*Math.PI*2),y:0,z:9.81},acceleration:{x:100,y:0,z:0}},t);next+=step;}if(t%200===0)score+=f.take(t);}return score;}
  const values=[10,16.67,33.33,50,80].map(run);assert(Math.min(...values)>=35,"movement must score at every frequency");assert(Math.max(...values)-Math.min(...values)<=4,"rate spread "+values.join(","));
});
test('motion scoring never catches up stale samples or emits more than four per tick',()=>{const f=motionFilter();for(let t=0;t<=1000;t+=20)f.sample({acceleration:{x:20,y:0,z:0}},t);assert.equal(f.take(1000),4);assert.equal(f.take(1001),0);assert.equal(f.take(1500),0);f.sample({acceleration:{x:20,y:0,z:0}},1600);assert.equal(f.take(1600),0);});
test('vibration distinguishes browser support and request outcome, not physical hardware',()=>{assert.equal(requestVibration({},100),"unsupported");assert.equal(requestVibration({vibrate:()=>false},100),"blocked");assert.equal(requestVibration({vibrate:()=>true},100),"accepted");assert.equal(requestVibration({vibrate:()=>{throw Error("blocked")}},100),"blocked");assert.equal(requestVibration({vibrate:()=>{throw Error("should not run")}},100,false),"hidden");});

test('equivalent motion axes and signs produce the same score; gravity takes precedence over OS linear filter',()=>{
  function run(axis,sign,linear){const f=motionFilter();let score=0;for(let t=0;t<=10000;t+=20){const x=sign*5*Math.sin(t/80),g={x:0,y:0,z:9.81};g[axis]+=x;f.sample({accelerationIncludingGravity:g,acceleration:{x:linear,y:0,z:0}},t);if(t%200===0)score+=f.take(t);}return score;}
  const values=[run('x',1,0),run('x',-1,100),run('y',1,4)];assert.equal(values[0],values[1]);assert.equal(values[0],values[2]);assert(values[0]>0);
});
test('irregular sensor cadence does not multiply points',()=>{
  function run(steps){let i=0,next=0,score=0;const f=motionFilter();for(let t=0;t<=10000;t++){if(t>=next){f.sample({accelerationIncludingGravity:{x:6*Math.sin(t/1000*Math.PI*4),y:0,z:9.81}},t);next+=steps[i++%steps.length];}if(t%200===0)score+=f.take(t);}return score;}
  assert(Math.abs(run([20])-run([12,48,16,24,36,64]))<=6);
});

import {RACER_NAMES,randomRacerName} from '../src/engine.mjs';
test('blank nicknames select distinct racing names without changing explicit names',()=>{
  const r=createRace({random:()=>0});assert(r.add('a',''));assert(r.add('b','   '));assert(r.add('c','Custom'));assert(r.add('d','Racer'));
  const names=r.snapshot(0).players.map(p=>p.name);assert.equal(names[0],RACER_NAMES[0]);assert.equal(names[1],RACER_NAMES[1]);assert.equal(names[2],'Custom');assert.equal(names[3],'Racer');assert(RACER_NAMES.every(n=>n.length<=24));assert.equal(randomRacerName([RACER_NAMES[0].toLowerCase()],()=>0),RACER_NAMES[1]);
  r.connection('a',false,{preserve:true});r.connection('a',true);assert.equal(r.snapshot(0).players[0].name,names[0]);
});

test('all supported capacities use unique colors and preserve full-room reservations',()=>{
  for(const maxPlayers of [4,8,12,16]){const r=createRace({maxPlayers,allowReconnect:true});for(let i=0;i<maxPlayers;i++)assert(r.add('id'+i,''));const state=r.snapshot(0);assert.equal(state.maxPlayers,maxPlayers);assert.equal(new Set(state.players.map(p=>p.color)).size,maxPlayers);assert.equal(new Set(state.players.map(p=>p.name)).size,maxPlayers);assert(!r.add('extra',''));r.connection('id0',false,{preserve:true});assert(!r.add('extra',''));assert(r.connection('id0',true));assert(r.start(0));r.tick(3000);for(let i=0;i<maxPlayers;i++)assert(r.move('id'+i,1,3000,4));assert(r.snapshot(3000).players.every(p=>p.score===4));}
  assert.throws(()=>createRace({maxPlayers:17}));
});
