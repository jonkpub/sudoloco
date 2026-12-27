// Opt-in owner-side signaling only; no daemon state, PAM or service authority.
import {randomBytes, sign, createPrivateKey} from "node:crypto";
import {open} from "node:fs/promises";
import {constants} from "node:fs";
import WebSocket from "ws";
import {pathToFileURL} from "node:url";
const ID=/^[A-Za-z0-9_-]{1,64}$/, PEER=/^[0-9a-f]{64}$/;
function check(ok){if(!ok)throw Error("invalid signaling configuration or response");}
export function config(value){
  const url=new URL(value.url);
  check(url.protocol==="https:"&&!url.username&&!url.password&&url.pathname==="/"&&!url.search&&!url.hash);
  check(ID.test(value.id)&&ID.test(value.registryId)&&ID.test(value.hostId)&&PEER.test(value.expectedPeer));
  check(["host","client"].includes(value.role)&&value.privateKey?.asymmetricKeyType==="ed25519");
  check(value.role!=="host"||value.id===value.hostId);
  return {...value,url:url.origin};
}
export async function readKey(path) {
  const f=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {const s=await f.stat();check(s.isFile()&&s.uid===process.getuid()&&s.nlink===1&&(s.mode&0o077)===0&&s.size<8192);
    return createPrivateKey(await f.readFile());} finally {await f.close();}
}
export function headers(c,path,method,body){
  const stamp=String(Math.floor(Date.now()/1000)),nonce=randomBytes(16).toString("base64url");
  const bytes=JSON.stringify(["iroh-discovery-v1",c.registryId,method,path,c.id,stamp,nonce,body]);
  return {"x-discovery-id":c.id,"x-discovery-time":stamp,"x-discovery-nonce":nonce,
    "x-discovery-signature":sign(null,Buffer.from(bytes),c.privateKey).toString("base64url"),"content-type":"application/json"};
}
const exact=(v,keys)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export async function request(c,path,fetcher=fetch){
  check(c.role==="client"&&["/v1/discover","/v1/wake"].includes(path));
  const res=await fetcher(c.url+path,{method:"POST",headers:headers(c,path,"POST","{}"),body:"{}",redirect:"error",signal:AbortSignal.timeout(5000)});
  if(res.status===429)return {throttled:true};
  check(res.ok);
  const v=await res.json();
  if(path==="/v1/discover"){
    check(exact(v,["host_id","peer","connected"])&&v.host_id===c.hostId&&v.peer===c.expectedPeer&&typeof v.connected==="boolean");
  }else{
    check(exact(v,["delivered"])&&v.delivered===true||
      exact(v,["delivered","offline","retry_after"])&&v.delivered===false&&v.offline===true&&(v.retry_after===null||Number.isInteger(v.retry_after)&&v.retry_after>=0&&v.retry_after<=120));
  }
  return v;
}
// Closed-control-session retries only. No probes/timers while connected. Each
// attempt has a generation fence, and closes/error events coalesce.
export class Supervisor {
  constructor(c,{socket=(url,options)=>new WebSocket(url,options),set=setTimeout,clear=clearTimeout,now=Date.now,jitter=()=>Math.floor(Math.random()*1000),event=()=>{}}={}){
    Object.assign(this,{c,socket,set,clear,now,jitter,event,gen:0,tries:0,start:null,timer:null,ws:null,stopped:false});
  }
  connect(){
    if(this.stopped||this.ws||this.timer!==null)return;
    const g=++this.gen;
    const ws=this.socket(this.c.url.replace(/^https:/,"wss:")+"/v1/connect",{headers:headers(this.c,"/v1/connect","GET",""),followRedirects:false,handshakeTimeout:5000,maxPayload:4096});
    this.ws=ws;let connected=false;
    const fail=()=>{
      if(g!==this.gen||this.ws!==ws||this.stopped)return;
      this.ws=null;
      try{ws.terminate();}catch{}
      this.event({type:"control-disconnected"});this.retry();
    };
    ws.on("error",fail);ws.on("close",code=>{
      if(g!==this.gen||this.ws!==ws)return;
      if(code===1008){this.stop();this.event({type:"control-revoked"});return;}
      fail();
    });
    ws.on("message",raw=>{
      if(g!==this.gen||this.ws!==ws||this.stopped)return;
      let v;try{v=JSON.parse(raw.toString());}catch{return fail();}
      if(!connected){
        if(!exact(v,["type"])||v.type!=="connected")return fail();
        connected=true;this.tries=0;this.start=null;this.event({type:"control-connected"});return;
      }
      if(this.c.role==="host"&&exact(v,["type","client_id","peer"])&&v.type==="wake"&&ID.test(v.client_id)&&PEER.test(v.peer)){
        // Advisory metadata only: never call a privileged service or dial this peer.
        this.event({type:"wake-observed"});return;
      }
      if(this.c.role==="client"&&exact(v,["type","host_id","peer"])&&v.type==="host-connected"&&v.host_id===this.c.hostId&&v.peer===this.c.expectedPeer){
        this.event({type:"pinned-host-present",peer:v.peer});return;
      }
      if(this.c.role==="client"&&exact(v,["type","host_id","offline","retry_after"])&&v.type==="host-disconnected"&&v.host_id===this.c.hostId&&v.offline===true&&(v.retry_after===null||Number.isInteger(v.retry_after)&&v.retry_after>=0&&v.retry_after<=120)){
        this.event({type:"host-offline",retry_after:v.retry_after});return;
      }
      fail();
    });
  }
  retry(){
    if(this.stopped||this.timer!==null)return;
    this.start??=this.now();
    const delay=Math.min(30000,2000*2**this.tries)+this.jitter(),g=this.gen;
    if(this.tries>=5||this.now()+delay-this.start>=120000){this.event({type:"control-offline"});return;}
    this.tries++;
    this.timer=this.set(()=>{this.timer=null;if(g===this.gen&&!this.stopped)this.connect();},delay);
  }
  stop(){this.stopped=true;this.gen++;if(this.timer!==null){this.clear(this.timer);this.timer=null;}const ws=this.ws;this.ws=null;try{ws?.terminate();}catch{}}
}
// Wake calls are only explicit owner action. No 429 busy loop, no periodic
// wake, and no signal is forwarded to a service; signed direct dial remains
// the existing application's responsibility.
export class WakeGate {
  constructor({now=Date.now,send}){this.now=now;this.send=send;this.next=0;this.pending=false;}
  async wake(){
    if(this.pending||this.now()<this.next)return {throttled:true};
    this.pending=true;this.next=this.now()+15000;
    try{const r=await this.send();if(r.retry_after!=null)this.next=Math.max(this.next,this.now()+1000*r.retry_after);return r;}
    finally{this.pending=false;}
  }
}
async function main(){
  const [action,role,url,registryId,id,hostId,expectedPeer,keyPath]=process.argv.slice(2);
  check(process.argv.length===10);
  const c=config({role,url,registryId,id,hostId,expectedPeer,privateKey:await readKey(keyPath)});
  if(action==="discover"||action==="wake"){const r=await request(c,"/v1/"+action);console.log(JSON.stringify(r));return;}
  check(action==="watch");
  const supervisor=new Supervisor(c,{event:v=>console.log(JSON.stringify(v))});
  process.once("SIGINT",()=>supervisor.stop());process.once("SIGTERM",()=>supervisor.stop());supervisor.connect();
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{console.error("signaling request failed");process.exitCode=1;});
