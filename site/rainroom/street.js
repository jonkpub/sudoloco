import {ruin} from './ruin.js'
import {spacexai} from './spacexai.js'
import {T, ink, scene, add, flat, top, panel, group, paint, cyl, rod, slab} from './kit.js'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'

// The district uses a separate seed so the skyline can change independently.
let seed = 8163
function rand(){ seed=(Math.imul(seed,1664525)+1013904223)>>>0; return seed/4294967296 }
const lamp=0xfff9e9
const width=64
const neon=['#a8c2c2','#c7bcaa','#ce9ca6','#c2c1c0']
const names=['キオスク','深夜食堂','そば処  空','ラジオ  88','月 の 喫 茶 店','地下鉄  東口','映 画 館','ホ テ ル']
function rect(c,col,...args){ c.fillStyle=col;c.fillRect(...args) }
function pen(c,col,weight,...points){
 c.strokeStyle=col;c.lineWidth=weight;c.beginPath();c.moveTo(...points[0]);for(let i=1;i<points.length;i++)c.lineTo(...points[i]);c.stroke()
}
function haze(c,x,y,w,h,color){
 c.save();c.translate(x,y);c.scale(w,h)
 const ramp=c.createRadialGradient(0,0,0,0,0,1);ramp.addColorStop(0,color);ramp.addColorStop(1,'#fff0')
 rect(c,ramp,-1,-1,2,2);c.restore()
}
// Convert the hard-edged, flat inks to vertex colors. This keeps street furniture
// and wheels independently editable in source without thousands of draw calls.
function batch(root){
 const parts=[];root.updateMatrixWorld(true)
 const inv=root.matrixWorld.clone().invert()
 for(const o of [...root.children]){
  if(!o.isMesh||o.material.map||o.material.transparent) continue
  const g=o.geometry.index?o.geometry.toNonIndexed():o.geometry.clone()
  g.applyMatrix4(new T.Matrix4().multiplyMatrices(inv,o.matrixWorld))
  g.deleteAttribute('uv');g.deleteAttribute('normal')
  const color=new Float32Array(g.attributes.position.count*3)
  for(let i=0;i<color.length;i+=3)o.material.color.toArray(color,i)
  g.setAttribute('color',new T.BufferAttribute(color,3));parts.push(g)
  root.remove(o)
 }
 if(parts.length)add(root,new T.Mesh(mergeGeometries(parts),new T.MeshBasicMaterial({vertexColors:true})),0,0,0,'Ink solids')
 parts.forEach(g=>g.dispose())
}
function asphalt(){
 return paint(4096,640,(c,w,h)=>{
 const g=c.createLinearGradient(0,0,0,h)
 for(const [p,v] of [[0,'#121316'],[.15,'#303034'],[.29,'#222327'],[.5,'#343438'],[.75,'#24262b'],[.92,'#414346'],[1,'#151518']])g.addColorStop(p,v)
 rect(c,g,0,0,w,h)
 for(let i=0;i<15000;i++){const x=rand()*w,y=rand()*h;rect(c,rand()<.55?'#0002':'#fff1',x,y,rand()*37,rand()*1.8)}
 const X=x=>w*(x/width+.5)
 for(let i=0;i<8;i++){
  const x=X(i*6-21),a=neon[i%4]
  haze(c,x,-45,208,490,a+'61')
  for(let j=0;j<950;j++){
   const y=rand()**2*520
   c.globalAlpha=.45*(1-y/520)*rand()
   rect(c,a,x+(rand()-.5)*130,y,rand()*48+1,rand()*3)
  }c.globalAlpha=1
 }
 for(let i=0;i<840;i++){
  const x=rand()*w,y=rand()*h
  c.strokeStyle='#f5f5ff40';c.lineWidth=.7;c.beginPath();c.ellipse(x,y,rand()*8,rand()*3,0,0,Math.PI*2);c.stroke()
 }
 for(let u=12;u<w;u+=140){
  if(Math.abs(u-X(-1.85))>145&&Math.abs(Math.abs((u+36)*width/w-32)-15)>3.2)rect(c,'#dddacbbb',u,h*.5,72,7)
 }
 rect(c,'#e9ead9b5',0,h-19,w,5)
 for(const [l,r] of [[-32,-17.1],[-12.9,12.9],[17.1,32]])rect(c,'#e9ead9b5',X(l),13,X(r)-X(l),5)
 for(const center of [-15,15]){
  for(const side of [-1,1]){
   for(let i=0;i<11;i++)rect(c,'#eeecdfb4',X(center+side*2.87-.45),45+i*51,58,23)
  }
  for(let i=0;i<8;i++)rect(c,'#eeecdfb4',X(center-1.97+i*.5),23,16,85)
 }
 for(let i=0;i<12;i++)rect(c,'#eeecdfd4',X(-2.85),34+i*49,X(2)-X(0),24)
 rect(c,'#eeecdfce',X(-3.31),h*.54,10,h*.4)
 rect(c,'#eeecdfce',X(-.52),h*.06,10,h*.4)
 for(const [x,dir] of [[-5.7,1],[2.5,-1],[9.88,-1],[-9.6,1]]){
  c.save();c.translate(X(x),dir===1?480:160);c.scale(dir,dir)
  pen(c,'#edece1c0',14,[-54,0],[45,0]);pen(c,'#edece1c0',12,[12,-22],[49,0],[12,22]);c.restore()
 }
 for(let i=0;i<22000;i++)rect(c,'#0b0b152b',rand()*w,rand()*h,2+rand()*6,rand()*2)
 for(let i=0;i<22;i++){
  const x=rand()*w,y=rand()>.5?55:h-55
  rect(c,'#111113',x,y-11,33,22)
  for(let j=0;j<5;j++)rect(c,'#56585c',x+2+j*6,y-9,3,18)
 }
 })
}
function front(i){
 const color=neon[i%4]
 return paint(640,640,(c,w,h)=>{
 rect(c,'#37383d',0,0,w,h)
 for(let j=0;j<86;j++){
  const y=rand()*h; rect(c,'#11111424',rand()*w,y,rand()*350,rand()*6)
 }
 const count=3+(i%3)
 for(let r=0;r<2;r++)for(let j=0;j<count;j++){
  const x=j*600/count+32,y=28+153*r,d=600/count-24
  rect(c,'#101015',x-7,y-7,d+14,126)
  rect(c,'#797a7b',x-1,y-1,d+2,114)
  rect(c,rand()<.43?'#aaa9a4':'#202126',x+3,y+3,d-6,106)
  rect(c,'#15171c',x+d*.56,y,6,112); rect(c,'#15171c',x,y+37,d,6)
  for(let a=8;a<47;a+=7)rect(c,'#0b0c1355',x,y+a,d,3)
  rect(c,'#828283',x-8,y+115,d+16,6)
 }
 rect(c,'#101015',0,307,w,9)
 rect(c,'#101014',20,344,600,290)
 const tint=c.createLinearGradient(0,450,0,621)
 tint.addColorStop(0,'#d7d4c8');tint.addColorStop(1,'#34363e')
 for(let j=0;j<5;j++){
  let x=31+j*117
  rect(c,tint,x,439,105,180); rect(c,'#1c1d23',x,465,105,6)
  for(let a=0;a<15;a++)rect(c,'#0a0b105d',x+rand()*95,595,8,rand()*-100)
  pen(c,'#ffffff35',5,[x+18,547],[x+53,487])
 }
 rect(c,'#131419',503,469,95,155);rect(c,'#88898a',511,478,78,91)
 rect(c,'#e2dfd3',518,555,5,22)
 c.shadowBlur=24;c.shadowColor=color;c.strokeStyle=color;c.lineWidth=3
 c.strokeRect(44,357,551,60)
 c.fillStyle=color;c.textAlign='center';c.font='bold 50px Hiragino Sans, sans-serif'
 c.fillText(names[i],320,403);c.fillText(names[i],320,403)
 c.shadowBlur=0
 for(let j=0;j<8;j++)rect(c,j%2===0?'#202126':'#969798',20+j*75,425,75,10)
 })
}
function buildings(base){
 const slabwalk=paint(2048,96,(c,w,h)=>{
  rect(c,'#747578',0,0,w,h)
  for(let i=0;i<49;i++){
   rect(c,'#26282c',i*w/48,0,1.7,h);rect(c,'#313336',0,48,w,1)
   rect(c,'#0a0b1340',i*w/48+2,0,40,rand()*10)
  }
  rect(c,'#14151a',0,85,w,4);rect(c,'#d8d7cf',0,89,w,4)
 })
 // Interrupt the north curb at both junctions.
 for(const [a,b,z] of [[-32,32,-2.99],[-32,-17.1,-9.6],[-12.9,12.9,-9.6],[17.1,32,-9.6]]){
  flat(base,(a+b)/2,.055,z,b-a,.11,1.2,ink)
  const tile=slabwalk.clone();tile.map=slabwalk.map.clone()
  tile.map.repeat.x=(b-a)/48;tile.map.needsUpdate=true
  const walk=top(base,(a+b)/2,.112,z,b-a,1.2,tile,'Cut stone')
  if(z>-5)walk.rotation.z=Math.PI
 }
 for(const center of [-15,15]){
  const branch=paint(384,1280,(c,w,h)=>{
   rect(c,'#29292e',0,0,w,h)
   for(let i=0;i<3700;i++)rect(c,rand()<.5?'#fff1':'#0002',rand()*w,rand()*h,1+rand(),rand()*36)
   for(let side of [-1,1]){
    let x=w/2+side*181
    rect(c,'#d9d8d0a8',x,0,4,h)
    for(let j=0;j<4;j++)haze(c,x,85+310*j,116,96,neon[(j+1)%4]+'76')
    c.save();c.translate(192+side*92,937);c.scale(1,side)
    pen(c,'#ddd9d1ab',12,[0,59],[0,-43]);pen(c,'#ddd9d1ab',11,[-21,-16],[0,-53],[21,-16]);c.restore()
   }
   rect(c,'#dcd8cfc5',20,h-67,162,7)
   for(let j=0;j<8;j++)rect(c,'#cccac599',190,j*151,5,68)
  })
  top(base,center,0,-15.5,4.2,13,branch,'Side street')
  for(const side of [-1,1]){
   const x=center+side*2.55
   flat(base,x,.053,-16.11,.9,.105,11.77,0x66676c)
   flat(base,x-side*.41,.108,-16.11,.046,.017,11.77,0xb9b9b7)
   for(let j=0;j<14;j++)flat(base,x,.108,-10.4-.85*j,.9,.008,.021,ink)
   for(let j=0;j<3;j++){
    let z=-11.2-4.6*j
    const pole=x-side*.445
    cyl(base,pole,1.28,z,.046,2.56,ink)
    flat(base,pole-side*.28,2.55,z,.72,.11,.2,ink)
    flat(base,pole-side*.42,2.49,z,.43,.042,.19,lamp)
   }
  }
 }
 flat(base,0,4.95,-2.17,width,10,.16,0x34353a)
 for(let i=-1;i<=8;i++){
  if(i===1||i===6)continue
  const x=i*6-21,h=4.7+rand()*1.08
  if(i===2||i===7){
   if(i===2)ruin(base,batch)
   else spacexai(base,batch)
   continue
  }
  flat(base,x,h/2,-11.65,5.98,h,2.9,ink)
  if(i===5){
   // Continue the inked frontage around the turn to the station.
   const alley=paint(720,640,(c,w,h)=>{
    rect(c,'#303239',0,0,w,h)
    for(let y=0;y<h;y+=24){
     rect(c,'#171922',0,y,w,2)
     for(let x=(y/24%2)*42;x<w;x+=84)rect(c,'#19191d',x,y,2,24)
    }
    rect(c,'#111217',48,65,628,248)
    rect(c,'#c7c5b9',58,75,608,75)
    rect(c,'#344950',58,144,608,10)
    c.font='bold 42px sans-serif';c.fillStyle='#19191e'
    c.fillText('地下鉄   東口',90,127);c.fillText('→',588,127)
    for(let x=60;x<650;x+=102){
     rect(c,'#50515a',x,167,94,135)
     for(let y=172;y<300;y+=16)rect(c,'#181921',x,y,94,6)
    }
    rect(c,'#121316',420,337,225,288)
    rect(c,'#45464a',432,350,200,266)
    rect(c,'#cabb87',462,385,140,26)
    rect(c,'#15161b',449,470,15,58)
    for(let x=66;x<371;x+=100){
     rect(c,'#171920',x,382,98,151)
     rect(c,x===166?'#965451':'#b3b1a5',x+4,386,90,140)
     rect(c,'#24242a',x+13,403,72,55)
     for(let j=0;j<4;j++)rect(c,'#2a2930',x+12,469+j*12,68-j*7,6)
    }
   })
   panel(base,11.995,1.33,-11.65,2.89,2.5,alley,'Station alley').rotation.y=Math.PI/2
   flat(base,12.017,2.33,-11.65,.086,.058,2.63,ink)
   flat(base,12.046,2.304,-11.65,.04,.025,2.45,lamp)
  }
  panel(base,x,h/2+.08,-10.18,5.86,h-.23,front((i+8)%8),names[(i+8)%8])
  flat(base,x,h-.025,-11.57,6,.13,3.38,ink)
  flat(base,x,h+.05,-11.57,5.86,.03,3.27,0x77777a)
  flat(base,x,h+.08,-10,5.96,.088,.062,ink)
  flat(base,x,h+.14,-10,5.96,.024,.057,0xafafb1)
  flat(base,x,h*.32,-10,5.68,.12,.61,ink)
  flat(base,x,h*.32+.065,-10,5.61,.027,.51,0x64666b)
  for(let s=0;s<3;s++)flat(base,x,h*(.51+.23*s),-10.135,5.94,.06,.18,ink)
  for(let j=0;j<2;j++){
   const u=x+rand()*3.3-1.65,z=-11.29-j*.99
   flat(base,u,h+.35,z,1.48,.6,.88,ink)
   flat(base,u,h+.38,z,1.42,.54,.89,0x43454b)
   flat(base,u,h+.65,z,1.45,.04,.85,0x929394)
   for(const s of [-1,1]){
    cyl(base,u+s*.35,h+.68,z,.29,.045,ink)
    cyl(base,u+s*.35,h+.704,z,.21,.01,0x4d4e55)
    for(const v of [-1,0,1])flat(base,u+s*.35,h+.71,z+v*.11,.42,.008,.032,ink)
   }
   for(let v=0;v<4;v++)flat(base,u,h+.25+v*.08,z+.45,1.21,.03,.02,ink)
  }
 }
}
function avenues(base){
 const leaves=new T.IcosahedronGeometry(.35,0)
 for(let i=-4;i<=4;i++){
  const x=Math.abs(i)===2?Math.sign(i)*10.21:5.45*i+.25
  const z=i%2===0?-9.052:-3.515,dir=z<-6?1:-1
  cyl(base,x,1.46,z,.04,2.8,ink)
  cyl(base,x,.4,z,.095,.62,ink)
  rod(base,[x,2.85,z],[x,3.15,z+dir*.7],.037,ink)
  flat(base,x,3.16,z+dir*.86,.25,.13,.56,ink)
  flat(base,x,3.18,z+dir*.86,.21,.125,.5,0x87888a)
  flat(base,x,3.09,z+dir*.86,.22,.05,.51,lamp)
  const u=Math.abs(i)===2?Math.sign(i)*5.04:x+(i%2===0?1.5:-1.5)
  flat(base,u,.22,z,.76,.22,.31,ink)
  cyl(base,u,.87,z,.061,1.5,ink)
  for(let j=0;j<11;j++){
   const a=j*2.41,r=(j%3)*.149
   const leaf=add(base,new T.Mesh(leaves,new T.MeshBasicMaterial({color:[0x15171b,0x36383d,0x222328,0x505257][j%4]})),u+r*Math.cos(a),1.62+rand()*.4,z+r*Math.sin(a))
   leaf.scale.set(1,1.3,.94)
  }
 }
 for(const [x,z] of [[-3.17,-3.49],[-.48,-9.12]]){
  cyl(base,x,1.15,z,.045,2.2,ink)
  flat(base,x,2.04,z,.27,.57,.27,ink)
  for(let j=0;j<3;j++)flat(base,x,2.22-.17*j,z,.29,.087,.29,0x242533)
 }
}
function traffic(base){
 const ramp=paint(384,192,(c,w,h)=>{
  for(const y of [47,145]){
   const g=c.createLinearGradient(0,0,w,0)
   g.addColorStop(0,'#fffde9c0');g.addColorStop(1,'#fff4ef00')
   c.fillStyle=g;c.beginPath();c.moveTo(0,y-12);c.lineTo(w,y-55);c.lineTo(w,y+55);c.lineTo(0,y+12);c.fill()
   for(let i=0;i<70;i++)rect(c,'#fffee43d',rand()**2*w,y+rand()*40-20,rand()*55,2)
  }
 },true)
 const rear=paint(192,192,(c,w,h)=>{for(const y of [47,145])haze(c,167,y,167,42,'#fa42599f')},true)
 const fleet=[]
 const lanes=[[3.333333,-5.01,[-17.68,-2.71,13.52,29.39]],[-3.333333,-7.62,[13.88,-2.01,-18.17,30.09]]]
 for(const [v,z,positions] of lanes)for(let i=0;i<positions.length;i++){
  const x=positions[i],car=group(base,'car:'+v+':'+i,x,0,z),taxi=i===0,c=[0xc8c8c5,0x43454b,0x73757a,0xe8e6db][i]
  car.userData.dynamic=true
  if(v<0)car.rotation.y=Math.PI
  slab(car,0,.018,0,2.58,.014,1.03,.19,0x0c0c10)
  slab(car,0,.37,0,2.35,.39,.96,.17,ink)
  slab(car,0,.39,0,2.34,.29,.98,.17,c)
  slab(car,0,.545,0,2.29,.065,.91,.14,c)
  slab(car,-.1,.621,0,1.57,.13,.87,.12,ink)
  slab(car,-.13,.7,0,1.29,.11,.84,.1,0x3d3e46)
  slab(car,-.17,.775,0,1.02,.1,.82,.11,ink)
  slab(car,-.17,.816,0,.97,.067,.793,.11,c)
  flat(car,.457,.766,.05,.049,.005,.59,0xb6b7b9)
  if(taxi){flat(car,-.18,.891,0,.19,.08,.39,ink);flat(car,-.18,.922,0,.17,.09,.35,lamp)}
  for(const d of [-1,1]){
   flat(car,1.161,.46,d*.302,.059,.133,.23,lamp)
   flat(car,-1.16,.46,d*.3,.065,.143,.25,0xff696c)
   flat(car,.427,.561,d*.497,.174,.099,.11,ink)
   for(const a of [-.8,.76])cyl(car,a,.184,d*.45,.18,.124,ink).rotation.x=1.571
  }
  top(car,2.14,.024,0,2.01,1.27,ramp,'Headlamp wash')
  top(car,-1.735,.024,0,1.19,1.27,rear,'Tail reflection')
  batch(car);fleet.push([car,x,v,z,i])
 }
 return fleet
}
export function street(){
 const base=group(scene,'Night district',0,-12,0)
 base.userData.dynamic=true
 top(base,0,0,-6.3,width,5.4,asphalt(),'Wet crossing')
 buildings(base); avenues(base); batch(base)
 const fleet=traffic(base)
 return t=>{
 t+=1.24
 const u=t%10
 const trip=Math.floor(t/10)*7.2+(u<3.5?u:u<4.35?u-(u-3.5)**2/1.7:u<6.3?3.925:u<7.15?3.925+(u-6.3)**2/1.7:u-2.8)
 for(const [car,x,v,z,i] of fleet){
  const d=Math.sign(v)
  // Only drivers approaching the centre crossing follow its red phase.
  // Blend back to cruising pace at the junctions, with per-driver variation.
  const wrap=n=>((n+32)%64+64)%64-32
  const cruise=.72*t+.18*Math.sin(t*.83+i*1.72+d)
  const distance=Math.abs(wrap(x+cruise*v)+1.85)
  const mix=T.MathUtils.smoothstep(distance,6,13)
  const s=wrap(x+v*T.MathUtils.lerp(trip,cruise,mix))
  const side=Math.sign(s)
  const inbound=d!==side
  const turns=inbound ? i===1||i===3 : i===0||i===3
  // Signed distance along a straight lane followed by a tangent quarter circle.
  // Travel direction determines the correct lane on each side street.
  const lane=15*side+(inbound?-1.03:1.03)
  const radius=d>0?3.44:1.89
  const start=lane-side*radius
  const progress=(s-start)*side
  if(turns&&progress>0){
   const a=Math.min(Math.PI/2,progress/radius)
   car.position.set(start+side*radius*Math.sin(a),0,z-radius*(1-Math.cos(a))-Math.max(0,progress-radius*a)*((21.96+z-radius)/(32-side*start-radius*Math.PI/2)))
   car.rotation.y=(d>0?0:Math.PI)+side*a
  }else{
   car.position.set(s,0,z); car.rotation.y=d>0?0:Math.PI
  }
 }
 }
}
