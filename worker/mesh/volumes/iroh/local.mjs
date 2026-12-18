import {initSync,open} from "./probe.js"
import wasm from "./probe_bg.wasm"
initSync({module:wasm})
export class Hello {
  async fetch(request) {
    const url = new URL(request.url)
    if(url.pathname==="/open") {
      this.probe=await open()
      await this.probe.online()
      return new Response(this.probe.id())
    }
    if(!this.probe) return new Response("lost probe",{status:409})
    try{
      const result=await (url.pathname==='/listen'?this.probe.listen(url.searchParams.get("pin")):this.probe.send(url.searchParams.get("pin")))
      return new Response(result)
    }finally{await this.probe.close()}
  }
}
export default {async fetch(r,env){
  const a=env.HELLO.get(env.HELLO.newUniqueId()), b=env.HELLO.get(env.HELLO.newUniqueId())
  const call=(stub,path)=>stub.fetch("https://probe.local/"+path).then(res=>res.text())
  const [aid,bid]=await Promise.all([call(a,"open"),call(b,"open")])
  return Response.json(await Promise.all([call(a,"listen?pin="+bid),call(b,"send?pin="+aid)]))
}}
