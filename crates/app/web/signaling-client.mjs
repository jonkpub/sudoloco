// Browser-only metadata client. Owner supplies a dedicated non-extractable
// Ed25519 CryptoKey, a locally enrolled peer pin and exact HTTPS origins.
const protocol="iroh-discovery-v1";
const id=/^[A-Za-z0-9_-]{1,64}$/, peer=/^[0-9a-f]{64}$/, token=/^[A-Za-z0-9_-]{43}$/;
const b64=x=>btoa(String.fromCharCode(...new Uint8Array(x))).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
const exact=(v,keys)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const check=v=>{if(!v)throw Error("invalid signaling state");};
export function browserConfig(c){
 const u=new URL(c.url), o=new URL(c.origin);
 check(u.protocol==="https:"&&u.origin===c.url&&o.protocol==="https:"&&o.origin===c.origin);
 check(id.test(c.id)&&id.test(c.registryId)&&id.test(c.hostId)&&peer.test(c.expectedPeer));
 check(c.key?.type==="private"&&c.key.algorithm?.name==="Ed25519"&&c.key.extractable===false);
 return {...c};
}
export async function signedPost(c,path,fetcher=fetch,signal){
 check(["/v1/ticket","/v1/discover","/v1/wake"].includes(path));
 const body=JSON.stringify(path==="/v1/ticket"?{origin:c.origin}:{});
 const stamp=String(Math.floor(Date.now()/1000)),nonce=b64(crypto.getRandomValues(new Uint8Array(16)));
 const bytes=new TextEncoder().encode(JSON.stringify([protocol,c.registryId,"POST",path,c.id,stamp,nonce,body]));
 const signature=b64(await crypto.subtle.sign("Ed25519",c.key,bytes));
 const timeout=AbortSignal.timeout(5000);
 const reqSignal=signal&&typeof AbortSignal.any==="function"?AbortSignal.any([timeout,signal]):(signal??timeout);
 const r=await fetcher(c.url+path,{method:"POST",body,headers:{"content-type":"application/json","x-discovery-id":c.id,"x-discovery-time":stamp,"x-discovery-nonce":nonce,"x-discovery-signature":signature},mode:"cors",credentials:"omit",redirect:"error",cache:"no-store",signal:reqSignal});
 if(!r.ok){const err=Error("signaling denied");err.status=r.status;throw err;}
 const v=await r.json();
 if(path==="/v1/ticket")check(exact(v,["ticket","expires_in"])&&token.test(v.ticket)&&v.expires_in===15);
 if(path==="/v1/discover")check(exact(v,["host_id","peer","connected"])&&v.host_id===c.hostId&&v.peer===c.expectedPeer&&typeof v.connected==="boolean");
 return v;
}
export async function openBrowserSocket(c,{fetcher=fetch,Socket=WebSocket,signal}={}){
 const {ticket}=await signedPost(c,"/v1/ticket",fetcher,signal);
 // Browser constructor has exactly URL and protocols. Never place a ticket in URL,
 // storage, logs, telemetry, or application frames.
 return new Socket(c.url.replace(/^https:/,"wss:")+"/v1/connect",[protocol,"ticket."+ticket]);
}
export function browserEvent(c,raw){
 const v=JSON.parse(raw);
 if(exact(v,["type"])&&v.type==="connected")return {type:"connected"};
 if(exact(v,["type","host_id","peer"])&&v.type==="host-connected"&&v.host_id===c.hostId&&v.peer===c.expectedPeer)return v;
 if(exact(v,["type","host_id","offline","retry_after"])&&v.type==="host-disconnected"&&v.host_id===c.hostId&&v.offline===true&&(v.retry_after===null||Number.isInteger(v.retry_after)&&v.retry_after>=0&&v.retry_after<=120))return v;
 throw Error("invalid signaling event");
}
