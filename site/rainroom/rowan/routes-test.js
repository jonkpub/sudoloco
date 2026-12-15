import assert from 'node:assert/strict'
import {residents,routeAt,paths} from '../footpaths.js'
const coverage=new Set()
let maxStep=0,closest=Infinity
for(let f=0;f<24*160;f++){
 const walkers=[]
 for(const [id,p,start,v] of residents){
  const at=t=>routeAt(id,p,start,v,t)
  const [x,z,a,d]=at(f/24),[x0,z0,a0,d0]=at((f-1)/24)
  const step=Math.hypot(x-x0,z-z0)
  maxStep=Math.max(maxStep,step)
  assert(d>=d0 && step<.07 && Math.cos(a-a0)>.9,`abrupt movement on ${id}, frame ${f}`)
  assert(p===paths.south?z>=-3.6&&z<=-2.4:z>=-10.2&&z<=-9||z<-10.2&&Math.abs(Math.abs(Math.abs(x)-15)-2.55)<=.45)
  if(p===paths.shop&&x>12&&z<-10.2)coverage.add(id)
  for(const [u,w] of walkers)closest=Math.min(closest,Math.hypot(x-u,z-w))
  walkers.push([x,z])
 }
}
assert.equal(coverage.size,10)
assert(closest>.30)
console.log({maxStep,closest,cornerTurns:coverage.size})
