import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {makeRoomCipher} from '../src/relay.mjs';
test('relay encryption round trip and topic binding',async()=>{const room='mr-r-'+'a'.repeat(32);const a=await makeRoomCipher(room,webcrypto),b=await makeRoomCipher(room,webcrypto);assert.equal(a.topic,b.topic);assert(!a.topic.includes(room));const msg={kind:'data',data:{name:'Alice'}};const payload=await a.seal(msg,a.topic+'/host');assert(!payload.includes('Alice'));assert.deepEqual(await b.open(payload,b.topic+'/host'),msg);assert.equal(await b.open(payload,b.topic+'/other'),null);const other=await makeRoomCipher('mr-r-'+'b'.repeat(32),webcrypto);assert.equal(await other.open(payload,a.topic+'/host'),null);assert.equal(await b.open('malformed',b.topic+'/host'),null);});
