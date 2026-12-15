import {T,group,add,flat,rod,cyl,panel,paint,ink,mat} from './kit.js'

const steel=0x4b505a,black=0x1c2027,light=0xdededa,orange=0xd79558
// Wrap highlights, hull seams and the passenger decks around the actual curved hull.
function cladding(paths){
 return paint(1024,3072,(c,w,h)=>{
  const grad=c.createLinearGradient(0,0,w,0)
  for(const [pos,col] of [[0,'#323642'],[.18,'#4c505b'],[.27,'#828692'],[.34,'#c9cad1'],[.35,'#eaecf3'],[.43,'#dddedd'],[.49,'#e5e6e5'],[.54,'#a5a6ae'],[.59,'#c6c7c9'],[.61,'#81848e'],[.73,'#393b45'],[1,'#30323c']])grad.addColorStop(pos,col)
  c.fillStyle=grad;c.fillRect(0,0,w,h)
  for(let i=0;i<36;i++){
   c.fillStyle=i%4?'#23232c5c':'#171921aa';c.fillRect(0,3050-i*84,w,i%4?2:5)
   c.fillStyle='#f4f5ffaf';c.fillRect(0,3056-i*84,w,2)
  }
  for(let x=0;x<w;x+=64){c.fillStyle='#20263138';c.fillRect(x,0,2,h)}
  c.fillStyle='#131822'
  c.fillRect(0,2770,w,153)
  for(let x=12;x<w;x+=62){c.fillStyle='#666871';c.fillRect(x,2784,6,120)}
  for(let j=0;j<3;j++)for(let i=0;i<11;i++){
   const x=297+i*38,y=465+j*54
   c.fillStyle='#151723';c.beginPath();c.roundRect(x,y,34,49,8);c.fill()
   c.fillStyle=(i+j)%4?'#7e9eab':'#efe9d7';c.fillRect(x+5,y+6,24,24)
   c.fillStyle='#bbe1ec';c.fillRect(x+6,y+6,20,5)
  }
  c.save();c.translate(367,2440);c.rotate(-Math.PI/2);c.scale(.86,.86)
  c.fillStyle='#20232c';for(const d of paths)c.fill(new Path2D(d),'evenodd')
  c.restore()
  c.font='bold 55px Arial,sans-serif';c.textAlign='center'
  c.fillStyle='#242733';c.fillText('07',448,2650)
 })
}

function ship(p,paths,batch){
 const body=group(p,'Orbital • ship')
 // Full profile, including the ogive and rolled lip at the top deck.
 const profile=[[.94,0],[.94,9.2],[.96,9.3],[.96,13.78],[.93,14.4],[.83,15.1],[.66,15.77],[.43,16.4],[.17,16.94],[.072,17.07],[0,17.1]]
 const shell=new T.LatheGeometry(profile.map(([r,y])=>new T.Vector2(r,y)),64)
 const {uv,position}=shell.attributes
 for(let i=0;i<uv.count;i++)uv.setY(i,position.getY(i)/17.1)
 shell.rotateY(Math.PI)
 add(body,new T.Mesh(shell,cladding(paths)),0,0,0,'Orbital • silver liner')
 for(const [y,h,r,c] of [[0,.24,.97,ink],[.17,.075,.96,steel],[8.95,.065,.962,ink],[9.27,.39,.974,black],[9.48,.07,.981,ink],[13.79,.039,.964,ink]]){
  cyl(body,0,y,0,r,h,c)
 }
 for(let i=0;i<28;i++){
  const a=i*Math.PI/14
  flat(body,.982*Math.sin(a),9.264,.982*Math.cos(a),.064,.24,.021,0x8e8f94).rotation.y=a
 }
 // Swept upper and lower flaps with a contrasting leading edge.
 for(const side of [-1,1])for(const [y,h,r,w] of [[9.61,2.8,.928,.64],[14.74,1.68,.76,.48]]){
  const shape=new T.Shape()
  shape.moveTo(r-.37,0);shape.lineTo(r+w,.05);shape.lineTo(r+w,h*.59);shape.lineTo(r-.23,h);shape.lineTo(r-.37,h)
  const g=new T.ExtrudeGeometry(shape,{depth:.16,bevelEnabled:false})
  g.translate(0,0,-.08)
  if(side<0)g.rotateY(Math.PI)
  add(body,new T.Mesh(g,mat(0x282c34)),0,y,0)
  rod(body,[side*(r+w),y+.05,0],[side*(r+w),y+h*.59,0],.06,ink)
  rod(body,[side*(r+w),y+h*.59,0],[side*(r-.23),y+h,0],.055,ink)
  rod(body,[side*r,y,.11],[side*(r-.035),y+h*.84,.11],.053,light)
 }
 batch(body)
}

function gantry(p,batch){
 const rack=group(p,'Orbital • gantry',-2.56,0,-.22)
 const h=17.16
 flat(rack,0,-.97,0,1.55,1.92,1.55,black)
 flat(rack,0,-.15,0,1.68,.24,1.68,steel)
 for(const side of [-1,1])for(const face of [-1,1]){
  flat(rack,.58*side,h/2,.58*face,.127,h,.127,ink)
  flat(rack,.58*side-.065,h/2,.58*face,.018,h,.091,steel)
  flat(rack,.58*side,h/2,.65*face,.069,h,.019,steel)
 }
 flat(rack,0,h/2,-.15,.38,h,.35,black)
 for(let i=0;i<13;i++){
  const y=i*1.32
  for(const side of [-1,1]){
   rod(rack,[-.58*side,y,.58*side],[.58*side,y+1.32,.58*side],.055,ink)
   rod(rack,[.58*side,y,.58*side],[.58*side,y+1.32,-.58*side],.055,ink)
  }
  flat(rack,0,y,0,1.41,.107,1.41,black)
  flat(rack,0,y+.06,0,1.42,.026,1.42,steel)
  flat(rack,-.46,y-.09,.62,.21,.065,.17,light)
 }
 for(let i=0;i<5;i++){
  const y=4.07+i*2.64
  flat(rack,0,y,0,1.53,.39,1.53,ink)
  flat(rack,0,y,.775,1.48,.21,.025,steel)
  flat(rack,0,y+.23,0,1.55,.07,1.56,0x8b8882)
  for(let k=0;k<5;k++)flat(rack,.29*(k-2),y,.799,.2,.11,.026,k%3?light:orange)
 }
 for(const y of [8.98,13.6]){
  flat(rack,1.09,y,0,1.1,.18,.88,black)
  for(const side of [-1,1]){
   rod(rack,[.58,y-.88,side*.43],[1.59,y,side*.43],.068,ink)
   flat(rack,1.1,y+.3,side*.43,1.07,.038,.034,steel)
   for(let i=0;i<5;i++)flat(rack,.65+i*.218,y+.14,side*.43,.035,.27,.035,steel)
  }
 }
 for(const y of [14.9,16.64]){
  flat(rack,0,y,0,1.41,.95,1.39,black)
  flat(rack,0,y+.38,0,1.43,.13,1.41,steel)
  flat(rack,0,y-.26,.72,1.32,.14,.058,orange)
 }
 flat(rack,0,h,0,1.47,.17,1.47,ink)
 flat(rack,.63,h+.09,0,2.71,.13,.55,steel)
 flat(rack,.63,h+.4,0,2.71,.078,.55,ink)
 for(let i=0;i<9;i++){
  const x=-.72+i*.3
  for(const k of [-.24,.24])rod(rack,[x,h+(i%2?.09:.4),k],[x+.3,h+(i%2?.4:.09),k],.03,black)
 }
 flat(rack,0,h+.58,0,.075,1.15,.075,ink)
 rod(rack,[0,h+1,0],[1.98,h+.4,0],.033,ink)
 rod(rack,[0,h+1,0],[-.73,h+.22,0],.033,ink)
 cyl(rack,0,h+1.16,0,.115,.18,0xff575b)
 const halo=paint(128,128,c=>{
  const g=c.createRadialGradient(64,64,0,64,64,64)
  for(const [t,v] of [[0,'#fffbdf'],[.13,'#ff6065ef'],[.48,'#ff273d54'],[1,'#ff223000']])g.addColorStop(t,v)
  c.fillStyle=g;c.fillRect(0,0,128,128)
 },true)
 halo.blending=T.AdditiveBlending
 panel(rack,0,h+1.16,.14,1.72,1.72,halo,'Orbital • beacon')
 batch(rack)
}

export function launch(base,batch,paths){
 const pad=group(base,'Orbital • launch complex',23.64,1.85,-14.21)
 pad.rotation.y=-.69
 // Contiguous concrete service deck between the flight hall and the gantry.
 const yard=group(base,'Orbital • maintenance yard',22.9,0,-14.52)
 flat(yard,0,.15,0,6.98,.3,2.75,black)
 flat(yard,0,.32,0,6.93,.04,2.73,steel)
 for(let i=0;i<6;i++)flat(yard,-3.26+i*.27,.35,.93,.139,.012,.66,orange).rotation.y=.4
 for(let i=0;i<3;i++){
  const x=1.98+.53*i
  cyl(yard,x,1,0,.21,1.4,light)
  cyl(yard,x,1.67,0,.215,.13,black)
  cyl(yard,x,1.79,0,.067,.16,steel)
 }
 batch(yard)
 cyl(pad,0,-.99,0,1.49,1.93,ink)
 cyl(pad,0,-.24,0,1.68,.32,steel)
 for(let i=0;i<16;i++){
  const a=i*Math.PI/8
  flat(pad,1.49*Math.sin(a),-1,1.49*Math.cos(a),.22,1.48,.18,steel).rotation.y=a
 }
 ship(pad,paths,batch)
 gantry(pad,batch)
 batch(pad)
}
