import {T,add,group,flat,mat,ink,paint,panel,cyl,rod} from './kit.js'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'

// Batch static architecture by finish, leaving the train and traffic independent.
function combine(root){
 const batches=new Map()
 root.updateMatrixWorld(true)
 root.traverse(o=>{
  if(!o.isMesh)return
  const g=o.geometry.clone().applyMatrix4(o.matrixWorld)
  if(!batches.has(o.material))batches.set(o.material,[])
  batches.get(o.material).push(g)
 })
 root.clear()
 for(const [m,parts] of batches){
  add(root,new T.Mesh(mergeGeometries(parts),m),0,0,0,'Ward details')
  parts.forEach(g=>g.dispose())
 }
}
export function outskirts(city,maps,haze){
 const belt=group(city,'Outer wards')
 let seed=902
 const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296)
 flat(belt,0,-12.24,0,164,.2,164,0x24252a,'City floor')
 haze.side=T.DoubleSide
 for(const [r,y,h] of [[30,.5,9],[18,-.56,7],[11.9,-1.56,4.5],[8,-3.25,5]]){
  add(belt,new T.Mesh(new T.CylinderGeometry(r,r,h,128,1,true),haze),0,y,-2,'Rain banks')
 }
 const signs=['旅館','珈琲','東口','映画','温泉','書店'].map((s,i)=>paint(96,256,(c,w,h)=>{
  c.fillStyle='#19191d';c.fillRect(0,0,w,h)
  c.strokeStyle=c.fillStyle=['#b3caca','#d8b3a7','#cdc9bd'][i%3];c.lineWidth=3;c.strokeRect(4,4,88,248)
  c.font='bold 69px Hiragino Sans, sans-serif';c.textAlign='center'
  c.fillText(s[0],48,102);c.fillText(s[1],48,204)
 }))
 function block(p,x,z,w,d,y,i){
  const a=group(p,'Block',x,y,z),h=y+12.2
  const m=maps[i%9]
  flat(a,0,-h/2,0,w,h,d,m)
  flat(a,0,0,0,w+.1,.12,d+.1,ink)
  flat(a,0,.07,0,w,.04,d,0x67676b)
  flat(a,-w*.18,.22,0,w*.42,.3,d*.56,0x25252a)
  switch(i%5){
   case 0: // residential galleries
    for(let j=1;j<h/.58;j++){
     flat(a,0,-j*.58,0,w+.26,.09,d+.26,ink)
     flat(a,0,.055-j*.58,0,w+.25,.025,d+.25,0x838185)
    }break
   case 1:
    for(let k=-2;k<=2;k++)flat(a,k*w*.225,-h/2,d/2,.069,h,.13,0x121216)
    flat(a,w*.45,-h*.5,d/2,.026,h,.151,0xbfc5ca);break
   case 2:
    for(let k=0;k<3;k++){
     flat(a,0,.55+k,0,w*(.8-k*.18),1,d*(.8-k*.18),maps[(i+1)%9])
     flat(a,0,1+k,0,w*(.82-k*.18),.065,d*(.82-k*.18),ink)
    }break
   case 3:
    cyl(a,0,.66,0,w*.235,1.22,0x39393b)
    for(const y of [.22,.98,1.28])cyl(a,0,y,0,w*.25,.065,ink)
    break
   case 4:
    flat(a,0,.87,0,.035,1.65,.035,ink)
    flat(a,0,1.7,0,.08,.08,.08,0xffa09a)
  }
  if(i%3===1 && i%5!==0)panel(a,-w*.34,-1.33,d/2+.084,.68,1.96,signs[Math.floor(rand()*6)])
  return a
 }
 // Stagger the rings past the last original towers, keeping the central view clear.
 for(const [r,n,start] of [[66,96,1.01],[46,72,1.07],[29,48,1.11],[16,32,1.44]]){
  const row=group(belt,'Ward '+r)
  for(let i=0;i<n;i++){
   const a=2*Math.PI*i/n
   if(Math.min(a,2*Math.PI-a)<start)continue
   const l=r+rand()*2,w=2*Math.PI*r/n*(.57+rand()*.32)
   const y=r===16?-4+rand()*6:r===29?rand()*10-2:rand()*8+1
   const x=Math.sin(a)*l,z=-2-Math.cos(a)*l
   if((Math.abs(x)<34&&z>-11&&z<-1)||(Math.abs(x)<14&&z<16&&z>-3))continue
   block(row,x,z,w,w*.85,y,i).rotation.y=-a+rand()*.45-.22
  }
  combine(row)
 }
 for(const side of [-1,1]){
  const p=group(belt,side<0?'West station':'East station')
  for(const x of [10,19.5,23,26.5]){
   // Keep the maintenance yard clear behind the launch gantry.
   const z=side>0&&(x===19.5||x===23)?-19.15:-17.6
   block(p,side*x,z,2.85,3,-3+rand()*6,Math.round(x))
  }
  for(const x of [16,20,24,28])block(p,side*x,.2,3.28,3,-3+rand()*7,Math.round(x/4)).rotation.y=Math.PI
  combine(p)
 }
 // Lattice broadcast mast with two observation decks.
 const west=group(belt,'West broadcast')
 const mast=group(west,'Mast',-23,-3,-15.6)
 for(const j of [-1,1])for(const k of [-1,1]){
  const pt=(i,flip=1)=>[j*(1.55-.14*i)*flip,i,k*(1.55-.14*i)]
  rod(mast,pt(0),pt(10),.063,ink)
  for(let i=0;i<10;i++){
   rod(mast,pt(i),pt(i+1,-1),.026,0x19191d)
   rod(mast,pt(i),pt(i,-1),.027,ink)
  }
 }
 for(const [y,r] of [[6,1.26],[9.7,.62]]){
  cyl(mast,0,y,0,r,.53,ink);cyl(mast,0,y,0,r+.01,.19,0xb9b5ac)
 }
 cyl(mast,0,11,0,.063,2.4,ink);cyl(mast,0,12.24,0,.084,.14,0xff8184)
 flat(west,-23,-7.55,-15.6,3.5,9.1,3.5,maps[2])
 flat(west,-23,-3,-15.6,3.6,.15,3.6,ink)
 combine(west)
}
