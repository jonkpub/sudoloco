// Opt-in browser presence adapter; never calls a SudoLoco privileged lane.
// A caller supplies a dedicated non-extractable control key and paired pin.
import {browserConfig,openBrowserSocket,browserEvent} from "./signaling-client.mjs";
export class BrowserPresence {
 constructor(config,{emit=()=>{},set=setTimeout,clear=clearTimeout,now=Date.now,jitter=()=>Math.floor(Math.random()*1000),open=openBrowserSocket,handshakeMs=10000}={}){
   Object.assign(this,{config:browserConfig(config),emit,set,clear,now,jitter,open,handshakeMs,epoch:0,attempts:0,started:null,timer:null,handshakeTimer:null,aborter:null,socket:null,connecting:false,stopped:false});
 }
 async start(){
   if(this.stopped||this.connecting||this.socket||this.timer!==null)return;
   const epoch=++this.epoch;this.connecting=true;
   const aborter=typeof AbortController==="function"?new AbortController():null;
   this.aborter=aborter;
   let socket;
   try{socket=await this.open(this.config,{signal:aborter?.signal});}catch(err){
     if(this.aborter===aborter)this.aborter=null;
     if(epoch!==this.epoch||this.stopped)return;
     this.connecting=false;
     if(err?.status===401||err?.status===403){this.stop();this.emit({type:"control-revoked"});return;}
     this.retry();return;
   }
   if(this.aborter===aborter)this.aborter=null;
   if(epoch!==this.epoch||this.stopped){socket.close();return;}
   this.connecting=false;this.socket=socket;let ready=false;
   const clearHandshake=()=>{if(this.handshakeTimer!==null){this.clear(this.handshakeTimer);this.handshakeTimer=null;}};
   this.handshakeTimer=this.set(()=>{
     this.handshakeTimer=null;
     if(epoch!==this.epoch||this.socket!==socket||this.stopped||ready)return;
     this.socket=null;try{socket.close();}catch{}
     this.emit({type:"control-disconnected"});this.retry();
   },this.handshakeMs);
   socket.addEventListener("error",()=>{/* handled by close or handshake timeout */});
   socket.addEventListener("message",e=>{
     if(epoch!==this.epoch||this.socket!==socket||this.stopped)return;
     try{const event=browserEvent(this.config,e.data);
       if(!ready){if(event.type!=="connected"||socket.protocol!=="iroh-discovery-v1")throw Error("invalid handshake");ready=true;clearHandshake();this.attempts=0;this.started=null;}
       else if(event.type==="connected")throw Error("duplicate handshake");
       this.emit(event);
     }catch{this.stop();this.emit({type:"invalid-control-event"});}
   });
   socket.addEventListener("close",event=>{
     if(epoch!==this.epoch||this.socket!==socket||this.stopped)return;
     clearHandshake();this.socket=null;
     if(event.code===1008){this.stop();this.emit({type:"control-revoked"});return;}
     this.emit({type:"control-disconnected"});this.retry();
   });
 }
 retry(){
   if(this.stopped||this.timer!==null)return;
   this.started??=this.now();
   const delay=Math.max(16000,Math.min(30000,2000*2**this.attempts)+this.jitter()),epoch=this.epoch;
   if(this.attempts>=5||this.now()+delay-this.started>=120000){this.emit({type:"control-offline"});return;}
   this.attempts++;
   this.timer=this.set(()=>{this.timer=null;if(epoch===this.epoch&&!this.stopped)this.start();},delay);
 }
 stop(){
   this.stopped=true;this.epoch++;
   if(this.timer!==null){this.clear(this.timer);this.timer=null;}
   if(this.handshakeTimer!==null){this.clear(this.handshakeTimer);this.handshakeTimer=null;}
   const a=this.aborter;this.aborter=null;try{a?.abort();}catch{}
   const s=this.socket;this.socket=null;this.connecting=false;try{s?.close();}catch{}
 }
}
