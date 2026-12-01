import test from 'node:test';
import assert from 'node:assert/strict';
import {createRace} from '../src/engine.mjs';
import {validateState,parseInvite,acceptState} from '../src/protocol.mjs';
test('invite parsing accepts room codes and copied links, rejects malformed input',()=>{const code='mr-'+'a'.repeat(32);assert.equal(parseInvite(code.toUpperCase()),code);assert.equal(parseInvite('https://example.test/game/?room='+code),code);assert.equal(parseInvite('https://example.test/'), '');assert.equal(parseInvite(null),'');assert.equal(parseInvite('mr-abc'),'');});
test('snapshot contract matches engine and rejects bad state',()=>{const r=createRace();r.add('a','A');let s=r.snapshot(0);assert(validateState(s));assert(!validateState({...s,players:[null]}));assert(!validateState({...s,players:[s.players[0],{...s.players[0],id:'b'}]}));assert(!validateState({...s,remaining:100}));assert(!validateState({...s,winner:'a'}));assert(!validateState({...s,players:[{...s.players[0],score:1.5}]}));r.start(0);assert(validateState(r.snapshot(0)));r.tick(3000);assert(validateState(r.snapshot(3000)));r.tick(48000);assert(validateState(r.snapshot(48000)));});
test('round ordering permits skipped rounds and rematches but rejects rollback',()=>{const r=createRace();r.add('a','A');const lobby=r.snapshot(0);r.start(0);const countdown=r.snapshot(0);r.tick(3000);const running=r.snapshot(3000);assert(acceptState(lobby,countdown));assert(acceptState(countdown,running));assert(!acceptState(running,countdown));assert(!acceptState(r.snapshot(5000),running));r.tick(48000);const finished=r.snapshot(48000);r.reset();const reset=r.snapshot(48000);assert(acceptState(finished,reset));assert(!acceptState(reset,finished));r.start(50000);assert(acceptState(reset,r.snapshot(50000)));assert(!acceptState(r.snapshot(50000),running));});

test('relay invites select the compatibility transport',()=>{const code='mr-r-'+'a'.repeat(32);assert.equal(parseInvite(code),code);assert.equal(parseInvite('https://example.test/?room='+code),code);assert.equal(parseInvite('mr-r-bad'),'');});

import {parseShortCode,formatShortCode,newShortCode} from '../src/protocol.mjs';
test('short codes preserve leading zeros and accept optional separators',()=>{assert.equal(parseShortCode('0012 3456'),'00123456');assert.equal(parseShortCode('0012-3456'),'00123456');assert.equal(parseShortCode('00123456'),'00123456');assert.equal(parseShortCode('1234567'),'');assert.equal(parseShortCode('1234a5678'),'');assert.equal(formatShortCode('00123456'),'0012 3456');assert.equal(newShortCode({getRandomValues(a){a[0]=42;return a;}}),'00000042');});

test('large room snapshot validates capacity, palette and immutable room size',()=>{
  const r=createRace({maxPlayers:16});for(let i=0;i<16;i++)r.add('id'+i,'');const state=r.snapshot(0);assert(validateState(state));assert(!validateState({...state,maxPlayers:8}));assert(!validateState({...state,maxPlayers:17}));assert(!validateState({...state,players:[...state.players,{...state.players[0],id:'extra'}]}));assert(!validateState({...state,players:state.players.map((p,i)=>i===15?{...p,color:state.players[0].color}:p)}));assert(!acceptState(state,{...state,maxPlayers:12}));
});

test('room rules cannot change across snapshots or rounds',()=>{const r=createRace({maxPlayers:16}),s=r.snapshot(0);assert(!acceptState(s,{...s,target:60,round:1}));assert(!acceptState(s,{...s,seconds:30}));assert(acceptState(s,{...s,round:1}));});

test('invalid sparse arrays, impossible phase scores and disconnected bots are rejected',()=>{
  const r=createRace();r.add('a','A');const s=r.snapshot(0);assert(!validateState({...s,players:Array(1)}));assert(!validateState({...s,players:[{...s.players[0],score:2}]}));assert(!validateState({...s,players:[{...s.players[0],bot:true,connected:false}]}));assert(!validateState({...s,phase:'finished',winner:'a'}));
});
test('same round cannot roll back a score, replace racer identity or change a finished result',()=>{
  const r=createRace();r.add('a','A');r.add('b','B');r.start(0);r.tick(3000);r.move('a',1,3000,4);const s=r.snapshot(3000);const players=s.players;
  assert(!acceptState(s,{...s,players:[{...players[0],score:0},players[1]]}));
  assert(!acceptState(s,{...s,players:[{...players[0],name:'New'},players[1]]}));
  assert(!acceptState(s,{...s,players:[players[0]]}));
  assert(acceptState(s,{...s,players:[{...players[0],connected:false},players[1]]}));
  r.tick(48000);const finished=r.snapshot(48000);assert(!acceptState(finished,{...finished,winner:null}));assert(!acceptState(finished,{...finished,players:[{...players[0],score:5},players[1]]}));r.reset();assert(acceptState(finished,r.snapshot(48000)));
});
