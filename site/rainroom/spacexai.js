import {T,group,add,flat,rod,cyl,panel,paint,ink,mat} from './kit.js'
// Original wordmark paths, viewBox 1294 x 158
// https://commons.wikimedia.org/wiki/File:SpaceXAI_logo.svg
import {launch} from './launch.js'
import paths from './art/spacexai.json'
export function spacexai(base,batch){
 launch(base,batch,paths)
 const depot=group(base,'SpacexAI',21,0,-11.68)
 const steel=0x444952, bone=0xb9b9b6
 flat(depot,0,.06,0,5.98,.12,3.08,0x55555a)
 flat(depot,0,.88,0,4.92,1.6,2.65,ink)
 flat(depot,0,1.7,0,5.23,.15,2.96,steel)
 flat(depot,0,1.79,0,5.13,.06,2.89,0x818289)
 for(const x of [-2.36,.89,2.36]){
  flat(depot,x,.88,1.36,.123,1.58,.19,bone)
  flat(depot,x,.28,1.36,.15,.38,.22,steel)
 }
 for(let i=0;i<19;i++){
  flat(depot,-.72,.18+i*.074,1.341,3.04,.068,.03,i%4?0x53575e:0x4a4e55)
 }
 for(let i=0;i<7;i++)flat(depot,-2.03+i*.439,1.115,1.37,.38,.13,.031,i===4?0xe4e0cd:0x15171a)
 flat(depot,1.62,.75,1.35,.96,1.31,.04,steel)
 flat(depot,1.62,.928,1.38,.81,.78,.03,0xb1c0c3)
 flat(depot,1.62,.94,1.4,.03,.81,.03,ink)
 flat(depot,1.94,.64,1.42,.04,.28,.03,ink)
 for(const x of [-1.97,-.71,.54,1.84])flat(depot,x,1.6,1.494,.94,.042,.014,0xd5edf7)
 // A glazed flight-control room gives the wordmark a sightline from the loop.
 for(let i=0;i<3;i++){
  const y=2.32+i*.895
  flat(depot,0,y,-.21,5.4,.91,2.23,ink)
  for(let j=0;j<10;j++){
   const x=-2.35+.52*j
   flat(depot,x,y,.921,.495,.67,.052,(i+j)%4?0x434e5c:0xa4a7a7)
   flat(depot,x,y+.21,.96,.464,.035,.02,0xe1dbc6)
   flat(depot,x,y-.12,.96,.5,.028,.02,ink)
  }
  for(let j=0;j<4;j++){
   flat(depot,-2.707,y,.575-.52*j,.036,.67,.482,(i+j)%3?0x41434a:0x888c94)
  }
  flat(depot,0,y+.43,-.175,5.58,.114,2.42,0x27292e)
  flat(depot,0,y+.48,-.175,5.6,.022,2.44,0x818289)
 }
 for(const x of [-1.98,1.98]){
  rod(depot,[x,4.59,-1.05],[x,5.62,.27+x*.37],.047,ink)
  flat(depot,x,5.1,.27+x*.37,.084,1.22,.084,ink)
 }
 const sign=group(depot,'SpacexAI • roof neon',0,5.34,.57)
 sign.rotation.set(-.29,-.35,0,'YXZ')
 sign.scale.setScalar(1.18)
 flat(sign,0,0,0,4.73,.878,.111,ink)
 flat(sign,0,0,.057,4.65,.798,.016,0x18232e)
 const face=paint(1550,276,c=>{
  c.translate(128,43)
  c.shadowColor='#80dcff';c.fillStyle='#e5faff'
  for(const blur of [56,21,6]){
   c.shadowBlur=blur
   for(const d of paths)c.fill(new Path2D(d),'evenodd')
  }
 },true)
 panel(sign,0,0,.068,4.6,.79,face,'SpaceXAI wordmark')
 const lettering=paint(640,128,c=>{
  c.font='bold 98px Arial, sans-serif';c.textAlign='center'
  c.shadowBlur=14;c.shadowColor='#8cccfa';c.fillStyle='#d3edff'
  c.fillText('SpacexAI',320,101)
 },true)
 panel(depot,-.72,.663,1.379,2.39,.478,lettering,'SpacexAI • shutter')
 // Offset parabolic reflector with a three-strut feed horn.
 cyl(depot,-1.76,5.07,-1.32,.13,1,ink)
 const dish=group(depot,'Downlink',-1.76,5.46,-1.32)
 dish.rotation.set(.45,-.45,.66)
 const lathe=new T.LatheGeometry(Array.from({length:13},(_,i)=>new T.Vector2(i*.071,i*i*.0021)),32)
 const shell=mat(0x9da4ab).clone();shell.side=T.DoubleSide
 add(dish,new T.Mesh(lathe,shell))
 const rim=add(dish,new T.Mesh(new T.TorusGeometry(.854,.025,6,40),mat(ink)),0,.305,0)
 rim.rotation.x=Math.PI/2
 for(let i=0;i<3;i++)rod(dish,[.8*Math.sin(i*2.094),.28,.8*Math.cos(i*2.094)],[0,.85,0],.014,ink)
 cyl(dish,0,.86,0,.068,.18,steel)
 flat(depot,1.4,4.77,-.67,1.08,.36,.64,ink)
 for(let i=0;i<10;i++)flat(depot,.965+.098*i,4.96,-.67,.069,.035,.59,0x777a81)
 batch(sign);batch(depot)
}
