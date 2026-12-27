import {test} from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {generateKeyPairSync} from "node:crypto";
import {config,request,Supervisor,WakeGate} from "./sidecar.mjs";
const key=generateKeyPairSync("ed25519").privateKey;
const peer="a".repeat(64);
const c=config({url:"https://example.invalid",registryId:"test",id:"client",hostId:"host",role:"client",expectedPeer:peer,privateKey:key});
test("only pinned discovery and no command or payload routes",async()=>{
  assert.throws(()=>config({...c,url:"https://example.invalid/path"}));
  const fake=async(url,opts)=>{assert.equal(url,"https://example.invalid/v1/discover");assert.equal(opts.body,"{}");return Response.json({host_id:"host",peer,connected:true});};
  assert.equal((await request(c,"/v1/discover",fake)).peer,peer);
  await assert.rejects(request(c,"/v1/discover",async()=>Response.json({host_id:"host",peer:"b".repeat(64),connected:true})));
  await assert.rejects(request(c,"/mcp",fake));
});
test("supervisor healthy idle, coalesced close, stale generation fencing, bounded retries",()=>{
  let time=0,events=[],socks=[],timers=new Map(),id=0;
  const s=new Supervisor(c,{socket:()=>{let w=new EventEmitter();w.terminate=()=>{};socks.push(w);return w;},now:()=>time,jitter:()=>0,set:(f,d)=>{timers.set(++id,{f,d});return id;},clear:i=>timers.delete(i),event:e=>events.push(e.type)});
  const step=()=>{let [i,{f,d}]=timers.entries().next().value;timers.delete(i);time+=d;f();};
  s.connect();socks[0].emit("message",JSON.stringify({type:"connected"}));assert.equal(timers.size,0);
  socks[0].emit("close",1000);socks[0].emit("error",Error());assert.equal(timers.size,1);step();
  socks[0].emit("message",JSON.stringify({type:"connected"}));assert.equal(events.filter(x=>x==="control-connected").length,1);
  socks[1].emit("message",JSON.stringify({type:"connected"}));assert.equal(timers.size,0);
  socks[1].emit("message",JSON.stringify({type:"host-connected",host_id:"host",peer:"b".repeat(64)}));assert.equal(timers.size,1);
  for(let i=0;i<5;i++){assert.equal(timers.size,1);step();socks.at(-1).emit("close",1000);}
  assert.equal(timers.size,0);assert.equal(events.at(-1),"control-offline");
  s.stop();assert.equal(timers.size,0);
});
test("wake gate coalesces attempts and respects 15-second Worker budget",async()=>{
  let now=0,calls=0;
  const gate=new WakeGate({now:()=>now,send:async()=>{calls++;return {throttled:true};}});
  await Promise.all([gate.wake(),gate.wake()]);assert.equal(calls,1);
  now=14999;await gate.wake();assert.equal(calls,1);now=15000;await gate.wake();assert.equal(calls,2);
});
