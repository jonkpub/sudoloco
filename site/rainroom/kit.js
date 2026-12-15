import * as T from 'three'
import front from './art/open.webp'
import back from './art/closed.png'
export {T}
export const ink=0x101012, milk=0xfffaee, shade=0xd6d3ca,white=0xfffdf6
export const scene=new T.Scene(),camera=new T.PerspectiveCamera(42,1,.007,200)
scene.background=new T.Color(milk)
let seed=555
export const rnd=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296)
export const add=(parent,obj,x=0,y=0,z=0,name='')=>{parent.add(obj);obj.position.set(x,y,z);obj.name=name;return obj}
export const group=(p,n,x,y,z)=>add(p,new T.Group(),x,y,z,n)
const mats=new Map()
export function mat(c){if(c?.isMaterial)return c;if(!mats.has(c))mats.set(c,new T.MeshBasicMaterial({color:c}));return mats.get(c)}
const cube=new T.BoxGeometry(),plane=new T.PlaneGeometry(),cylinder=new T.CylinderGeometry(1,1,1,36),sphere=new T.SphereGeometry(1,28,16)
function part(p,g,m,x,y,z,w,h,d,n){let a=add(p,new T.Mesh(g,Array.isArray(m)?m:mat(m)),x,y,z,n);a.scale.set(w,h,d);return a}
export const flat=(p,x,y,z,w,h,d,c,n)=>part(p,cube,c,x,y,z,w,h,d,n)
export function panel(p,x,y,z,w,h,c,n){return part(p,plane,c,x,y,z,w,h,1,n)}
export const cyl=(p,x,y,z,r,h,c,n)=>part(p,cylinder,c,x,y,z,r,h,r,n)
export const ball=(p,x,y,z,a,b,d,c,n)=>part(p,sphere,c,x,y,z,a,b,d,n)
const edges=new T.EdgesGeometry(cube), lineMat=new T.LineBasicMaterial({color:ink})
export function box(p,x,y,z,w,h,d,c=milk,n='',t=.009){
 const a=flat(p,x,y,z,w,h,d,[mat(c===milk?shade:c),mat(c===milk?0xe6e2d9:c),mat(c),mat(c===milk?0xbdbab3:c),mat(c),mat(c)],n)
 if(!t)return a
 if(t<.004){a.add(new T.LineSegments(edges,lineMat));return a}
 for(const i of [-1,1])for(const j of [-1,1]){
 flat(p,x,y+i*h/2,z+j*d/2,w+t,t,t,ink)
 flat(p,x+i*w/2,y,z+j*d/2,t,h,t,ink)
 flat(p,x+i*w/2,y+j*h/2,z,t,t,d,ink)}
 return a
}
const cache=new Map()
export function slab(p,x,y,z,w,h,d,r,col,n=''){
 const id=[w,h,d,r].join()
 if(!cache.has(id)){
 const s=new T.Shape(),a=w/2,b=d/2
 s.moveTo(-a+r,-b);s.lineTo(a-r,-b);s.absarc(a-r,-b+r,r,-Math.PI/2,0);s.lineTo(a,b-r);s.absarc(a-r,b-r,r,0,Math.PI/2);s.lineTo(-a+r,b);s.absarc(-a+r,b-r,r,Math.PI/2,Math.PI);s.lineTo(-a,-b+r);s.absarc(-a+r,-b+r,r,Math.PI,1.5*Math.PI)
 let g=new T.ExtrudeGeometry(s,{depth:h,bevelEnabled:false,curveSegments:7});g.rotateX(-Math.PI/2);g.translate(0,-h/2,0);cache.set(id,g)}
 return add(p,new T.Mesh(cache.get(id),mat(col)),x,y,z,n)
}
export function rod(p,a,b,r,c){let v=new T.Vector3(...a),d=new T.Vector3(...b).sub(v),m=v.addScaledVector(d,.5),o=cyl(p,...m,r,d.length(),c);o.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),d.normalize());return o}
export function paint(w,h,draw,trans=false){
 const c=document.createElement('canvas');c.width=w;c.height=h;draw(c.getContext('2d'),w,h)
 const map=new T.CanvasTexture(c);map.colorSpace=T.SRGBColorSpace;map.anisotropy=4
 return new T.MeshBasicMaterial({map,transparent:trans,depthWrite:!trans})
}
export function top(p,x,y,z,w,d,m,n){let o=panel(p,x,y,z,w,d,m,n);o.rotation.x=-Math.PI/2;return o}
export function shadow(p,x,y,z,w,d,alpha=.16){
 let m=paint(128,128,(q)=>{q.fillStyle='rgba(24,22,18,'+alpha+')';q.beginPath();q.roundRect(2,2,124,124,13);q.fill()},true)
 return top(p,x,y,z,w,d,m,'Contact shadow')
}
export const images=[front,back].map(url=>{let i=new Image();i.src=url;return i})
export const loaded=Promise.all(images.map(i=>i.decode()))
// Sample the user-provided artwork over the surfaces using scanline UV coordinates.
export function atlas(id,points,w,h,r=0){
 return paint(w,h,q=>{
 q.beginPath();q.roundRect(0,0,w,h,r);q.clip()
 const [a,b,c,d]=points
 for(let j=0;j<h;j++){
 let v=j/h, x=a[0]+(d[0]-a[0])*v, X=b[0]+(c[0]-b[0])*v
 let y=a[1]+(d[1]-a[1])*v,Y=b[1]+(c[1]-b[1])*v
 q.setTransform(1,0,0,1,0,j)
 q.drawImage(images[id],x,(y+Y)/2,X-x,Math.max(.8,(d[1]-a[1])/h),0,0,w,1)
 }
 },!!r)
}
