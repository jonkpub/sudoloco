import {T,group,flat,panel,paint,top,ink} from './kit.js'

// A projected tube outline following the handwritten mark at https://anoma.ly/icon-512.png
const mark='M77 328Q67 323 78 301Q102 288 210 264Q326 97 369 52Q390 49 406 78Q395 128 359 236Q418 227 434 227Q443 233 438 253L350 265L312 371Q299 381 290 378Q289 317 284 296L223 302L111 459Q100 465 104 436Q143 363 180 309Q117 317 77 328ZM258 254L326 242L365 110ZM278 275Q300 275 302 284L305 319L318 269Z'
export function ruin(base,batch){
 const o=group(base,'anomoly • skeletal frontage',-9,0,-10.18)
 let seed=4268
 const r=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296)
 const palette=[0x38373e,0x191c28,0x62636b,0x43474d,0x767780,0x292d35]
 const stone=()=>palette[Math.floor(r()*palette.length)]
 const block=(...args)=>flat(o,...args)
 const bar=(x,y,z,w,h,a=0,c=ink)=>{const m=block(x,y,z,w,h,w,c);m.rotation.z=a;return m}
 // Return wall in shadow. Interrupted floor edges leave the rear joists visible.
 block(0,.05,-1.45,5.988,.12,2.91,0x191a21)
 block(0,1.54,-2.81,5.958,3.08,.15,0x23232e)
 for(let i=0;i<29;i++){
  const x=-2.87+i*.204,h=.15+r()*.41+.41*Math.cos(i*.42)
  block(x,3.08+h/2,-2.809,.205,h,.159,stone())
 }
 for(let s of [-1,1]){
  block(s*2.904,1.01,-1.48,.153,2.02,2.846,0x383844)
  block(s*2.90,1.07,-.087,.166,2.13,.201,ink)
  block(s*2.90,1.07,.017,.136,2.13,.018,0x55565c)
  block(s*2.16,1.863,-1.51,1.44,.167,2.8,0x575965)
  block(s*2.22,1.77,-1.51,1.31,.044,2.8,ink)
  for(let l=0;l<3;l++){
   const x=s*(2.87-l*.51)
   for(let k=0;k<3;k++)bar(x+.047*k,2.149+r()*.24,-.12,.019,.896,r()*.33-.17,0x625053)
  }
  for(let j=0;j<8;j++){
   const z=-2.47+.315*j
   const h=(s===1?2.52:1.69)+r()*.481-j*.255
   block(s*2.905,1.945+h*.5,z,.145,h,.311,stone())
   block(s*2.905,1.95+h,z,.167,.065,.316,0xb3afb3)
   block(s*(1.55-r()*.264),1.88,z,.639,.154,.316,stone()).rotation.z=r()*.48-.24
  }
  for(let k=0;k<4;k++){
   let x=s*(.399+k*.643)
   block(x,1.41,-2.692,.463,.93,.05,ink)
   for(let j=0;j<8;j++)block(x,1.03+j*.108,-2.63,.421,.024,.015,0x555968)
  }
 }
 block(.11,1.863,-2.265,3.176,.17,1.09,0x454959)
 block(.86,1.86,-1.397,1.366,.146,1.266,0x646774).rotation.z=.341
 block(-.512,1.15,-.805,2.1,.135,.931,0x727279).rotation.z=.776
 block(-.512,1.05,-.776,2.12,.076,.94,0x242633).rotation.z=.776
 block(-1.411,2.797,-2.034,2.72,.14,.186,0x3f4455).rotation.z=-.536
 for(let i=0;i<4;i++){
  const x=-2.724+i*1.631
  block(x,2.146,-2.59,.163,4.292,.16,0x161722)
  block(x,2.146,-2.493,.085,4.292,.028,0x605965)
  for(let k=0;k<3;k++)bar(x-.06+.06*k,4.34,-2.586,.014,.416+r()*.312,.37*r()-.185,0x9d8480)
 }
 for(let i=0;i<19;i++){
  const x=.67+r()*.85
  block(x,2.2,-1.32,.011,.018,.936+r()*.58,i%2?0x735452:ink).rotation.x=r()*.86-.21
 }
 for(let j=0;j<115;j++){
  const x=r()*5.606-2.803,z=-r()*2.473,w=.05+r()**2*.42
  const y=z<-.87?.26*(1+Math.cos(x*3)):.115
  const rubble=block(x,y+.195*w,z,w,.58*w,.663*w,stone())
  rubble.rotation.set(r()-.5,r()*3,r()-.55)
 }
 // A few courses of the old shopfront remain either side of the entrance.
 for(let s of [-1,1])for(let i=0;i<10;i++){
  const x=s*(2.782-i*.189)
  for(let j=0;j<(10-i)*.87+r()*1.8;j++)
   block(x+(j%2===1?.052:0),.16+.114*j,-.101,.184,.107,.16,stone())
 }
 // Bent metal frame and unsleeved hanging wires.
 bar(-1.93,1.014,-.08,.084,2.021,-.07)
 bar(2.21,.73,-.09,.078,1.405,.173)
 for(let j=0;j<3;j++){
  const line=new T.CatmullRomCurve3([[-2.91,2.232,-.13],[-1.23,1.711-.4*j,-.27],[.63,1.08-.241*j,-.296],[2.90,2.11,-.09]].map(a=>new T.Vector3(...a)))
  o.add(new T.Mesh(new T.TubeGeometry(line,20,.011,4,false),new T.MeshBasicMaterial({color:ink})))
 }
 // A single surviving corner pier carries the sign by its upper left lug.
 block(-2.755,2.11,-.17,.45,4.22,.54,0x484852)
 block(-2.755,2.11,.11,.41,4.2,.032,0x73727a)
 block(-2.93,3.02,-.82,.18,2.03,1.28,0x34333b)
 for(let i=0;i<10;i++){
  const n=i<3?6:Math.max(0,5-i+Math.floor(r()*3))
  for(let j=0;j<n;j++)block(-2.87+j*.209,2.12+i*.195,-.11,.201,.182,.25,stone())
 }
 for(let i=0;i<5;i++)bar(-2.9+.074*i,4.27,-.13,.019,.38+r()*.61,r()*.38-.19,0x534441)
 block(-2.18,3.99,-.09,1.53,.17,.48,ink)
 block(-2.18,3.99,.16,1.46,.092,.025,0x636470)
 block(-2.46,3.72,.19,.43,.23,.16,ink)
 for(let j=0;j<12;j++)block(-2.76,.32+j*.263,.133,.39,.012,.015,0x34353a)
 const pivot=group(o,'anomoly hinge',-2.46,3.72,.308)
 pivot.rotation.order='ZXY';pivot.rotation.set(-.23,0,-.618)
 const sign=group(pivot,'Buckled lightbox',2.21,-.363,0)
 flat(sign,0,0,0,4.63,.94,.116,0x080911)
 flat(sign,0,0,.058,4.59,.928,.016,0x33343e)
 flat(sign,-2.21,.363,.089,.078,.078,.056,0x77777b)
 const lead=new T.CatmullRomCurve3([[1.72,.45,-.09],[1.89,.82,-.09],[2.09,.71,-.09],[2.49,.48,-.09],[2.61,-.12,-.08],[2.86,-.38,-.07]].map(p=>new T.Vector3(...p)))
 sign.add(new T.Mesh(new T.TubeGeometry(lead,24,.017,6,false),new T.MeshBasicMaterial({color:ink})))
 const cuts=[0,321]
 const backing=paint(1536,320,(q,w,h)=>{
   q.fillStyle='#1b1010';q.fillRect(0,0,w,h)
   q.strokeStyle='#331c1c';q.lineWidth=6
   for(let y=32;y<h;y+=36){q.beginPath();q.moveTo(8,y);q.lineTo(w-8,y);q.stroke()}
 })
 panel(sign,0,0,.067,4.576,.921,backing,'Cracked enamel')
 const tube=paint(1536,320,(q,w,h)=>{
   q.lineJoin='round';q.lineCap='round'
   q.shadowBlur=21;q.strokeStyle=q.shadowColor='#ff2116';q.lineWidth=6
   q.beginPath();q.roundRect(13,13,w-26,h-26,19);q.stroke()
   q.save();q.translate(15,2);q.scale(.614,.614)
   q.shadowColor='#ff0802';q.lineWidth=10;q.fillStyle='#d6140b'
   let path=new Path2D(mark)
   q.fill(path,'evenodd');q.stroke(path);q.strokeStyle='#ffad8e';q.lineWidth=6;q.stroke(path);q.restore()
   q.font='bold 288px Helvetica Neue, Arial, sans-serif';q.textAlign='left'
   let x=317
   for(const [j,l] of [...'nomoly'].entries()){
    q.save();q.translate(x,234);q.rotate(j===4?.162:0)
    let c=j===3?'#c01a0d':'#ff170b'
    q.shadowColor=c;q.shadowBlur=23;q.strokeStyle=c;q.lineWidth=12
    q.strokeText(l,0,0);q.strokeText(l,0,0)
    q.strokeStyle=j===3?'#e84025':'#ffab91';q.lineWidth=5;q.strokeText(l,0,0)
    q.restore()
    x+=q.measureText(l).width+16;cuts.push(Math.round(x-8))
   }
   q.shadowBlur=0;q.fillStyle='#1b1010'
   for(let [x,y,d] of [[0,77,77],[491,0,93],[1400,269,172],[712,278,115],[330,105,49],[1138,79,49],[922,212,62]])
    q.fillRect(x,y,d,26)
   q.strokeStyle='#0d0303';q.lineWidth=6
   q.beginPath();q.moveTo(1132,0);q.lineTo(1154,70);q.lineTo(1124,107);q.lineTo(1178,172);q.stroke()
 })
 // Independent neon circuits preserve the same continuous cracked graphic.
 cuts[cuts.length-1]=1536
 for(let i=0;i<7;i++){
  const x=cuts[i],w=cuts[i+1]-x
  const section=paint(w,320,c=>c.drawImage(tube.map.image,x,0,w,320,0,0,w,320),true)
  panel(sign,4.576*((x+w/2)/1536-.5),0,.068,4.576*w/1536,.921,section,'anomoly circuit '+i)
 }
 tube.map.dispose();tube.dispose()
 const bloom=paint(256,96,(q,w,h)=>{
   q.scale(1,h/w)
   const a=q.createRadialGradient(128,128,0,128,128,128)
   a.addColorStop(0,'#ff16084d');a.addColorStop(1,'#ff160800')
   q.fillStyle=a;q.fillRect(0,0,w,w)
 },true)
 bloom.blending=T.AdditiveBlending
 panel(sign,0,0,.083,6.25,2.26,bloom,'anomoly aura')
 top(o,-.189,.116,.69,4.03,1.04,bloom.clone(),'anomoly spill')
 batch(o)
}
