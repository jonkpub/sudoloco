import {keyboard} from './keys.js'
import {T,group,scene,images,panel,top,paint,cyl,slab,flat,ink,milk,shade,white} from './kit.js'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
const graphite=0x303035, aluminium=0xe8e5dc, edge=0xfffdf7,black=0x08080a
// Use native glTF UV orientation, so externally supplied frames are upright.
function displayUV(mesh){
 mesh.material.map.flipY=false
 mesh.geometry=mesh.geometry.clone()
 const uv=mesh.geometry.attributes.uv
 for(let i=0;i<uv.count;i++)uv.setY(i,1-uv.getY(i))
 return mesh
}
function batch(p){
 const sets=new Map()
 for(const item of [...p.children]){
   if(!item.isMesh||item.material.map)continue
   item.updateMatrix()
   const g=item.geometry.index?item.geometry.toNonIndexed():item.geometry.clone()
   g.applyMatrix4(item.matrix)
   if(!sets.has(item.material))sets.set(item.material,[])
   sets.get(item.material).push(g)
   p.remove(item)
 }
 for(const [m,gs] of sets){
   let mesh=new T.Mesh(mergeGeometries(gs),m)
   mesh.name=p.name+' • '+m.color.getHexString()
   p.add(mesh)
   for(const g of gs)g.dispose()
 }
}
function capsule(p,x,y,z,w,h,d,r,c,face='front'){
 let s=slab(p,x,y,z,w,d,h,r,c)
 s.rotation.x=Math.PI/2
 if(face==='side')s.rotation.y=Math.PI/2
 if(face==='side')s.rotation.order='YXZ'
 return s
}
function lens(p,x,y,z,r,c){let a=cyl(p,x,y,z,r,.002,c);a.rotation.x=Math.PI/2;return a}
function phoneAsset(){
 const p=group(scene,'Phone')
 const layer=(y,h,w,d,r,c)=>slab(p,0,y,0,w,h,d,r,c)
 // The lens bump is the lowest point when laid flat.
 layer(.057,.054,.416,.851,.065,ink)
 layer(.057,.044,.42,.855,.067,shade)
 layer(.058,.036,.4206,.8556,.067,aluminium)
 layer(.075,.006,.421,.856,.067,white)
 layer(.081,.007,.42,.855,.067,ink)
 layer(.084,.003,.407,.842,.061,edge)
 layer(.086,.002,.403,.838,.060,black)
 const screen=activity();screen.name='Phone_Display'
 const oled=top(p,0,.0873,0,.382,.81,screen,'Screen_Phone')
 const shape=new T.Shape(),x=.191,y=.405,r=.048
 for(const [a,b,t] of [[x-r,y-r,0],[r-x,y-r,1],[r-x,r-y,2],[x-r,r-y,3]])shape.absarc(a,b,r,t*Math.PI/2,(t+1)*Math.PI/2)
 oled.geometry=new T.ShapeGeometry(shape,12)
 oled.scale.setScalar(1)
 const uv=oled.geometry.attributes.uv
 for(let k=0;k<uv.count;k++)uv.setXY(k,.5+uv.getX(k)/.382,.5+uv.getY(k)/.81)
 displayUV(oled)
 slab(p,0,.088,-.388,.107,.001,.024,.011,black)
 cyl(p,.036,.089,-.388,.007,.001,0x252532)
 cyl(p,.035,.0897,-.389,.003,.001,0x434760)
 slab(p,0,.088,.389,.108,.001,.005,.002,ink)
 for(const side of [-1,1]){
  for(const z of [-.295,.304])flat(p,side*.21,.056,z,.002,.046,.007,0x918f8a)
  for(const x of [.064,.082,.1,.118,.136])lens(p,side*x,.055,.428,.0055,ink)
  for(const [z,w] of side===1?[[-.1,.139]]:[[-.219,.048],[-.114,.085],[-.009,.085]]){
    capsule(p,.212*side,.056,z,w,.023,.006,.010,ink,'side')
    capsule(p,.216*side,.056,z,w-.006,.016,.005,.007,aluminium,'side')
  }
  lens(p,.045*side,.055,.428,.0028,graphite)
 }
 capsule(p,0,.056,.428,.072,.024,.002,.011,ink)
 capsule(p,0,.056,.429,.046,.005,.002,.002,0x807e78)
 layer(.03,.003,.405,.84,.06,white)
 slab(p,.082,.023,-.299,.208,.016,.213,.043,ink)
 slab(p,.082,.021,-.299,.202,.016,.207,.04,shade)
 slab(p,.082,.014,-.299,.194,.003,.199,.037,milk)
 for(const [x,z] of [[.13,-.348],[.13,-.25],[.036,-.299]]){
   cyl(p,x,.0095,z,.045,.017,ink)
   cyl(p,x,.002,z,.040,.004,aluminium)
   cyl(p,x,.001,z,.036,.0023,0x17171a)
   cyl(p,x,0,z,.025,.001,0x282834)
   cyl(p,x,-.0006,z,.017,.001,black)
   cyl(p,x+.009,-.001,z-.01,.006,.0006,0x757988)
   cyl(p,x-.009,-.001,z+.009,.002,.0006,white)
 }
 cyl(p,.037,.012,-.366,.02,.002,shade)
 cyl(p,.037,.011,-.366,.016,.002,white)
 cyl(p,.037,.012,-.232,.017,.002,graphite)
 cyl(p,.063,.012,-.238,.004,.002,ink)
 const logo=paint(400,400,q=>{
   q.fillStyle='#85837f';q.textAlign='center';q.font='bold 115px monospace'
   q.fillText('[>_]',200,214);q.font='bold 42px monospace';q.fillText('SUDOLOCO',200,279)
 },true)
 const badge=panel(p,0,.027,0,.19,.19,logo,"Etching");badge.rotation.x=Math.PI/2;badge.rotation.z=Math.PI
 batch(p)
 return p
}
function notebook(){
 const laptop=group(scene,'Notebook')
 const plate=(y,h,w,d,r,c)=>slab(laptop,0,y,0,w,h,d,r,c)
 plate(.035,.052,1.697,1.187,.064,ink)
 plate(.036,.041,1.7,1.19,.064,shade)
 plate(.041,.029,1.701,1.191,.064,aluminium)
 plate(.055,.012,1.703,1.193,.064,ink)
 plate(.061,.006,1.684,1.174,.056,milk)
 slab(laptop,0,.064,-.185,1.49,.002,.605,.028,0xb2b1ae)
 const bed=keyboard(laptop)
 slab(laptop,0,.064,.348,.664,.002,.397,.021,0x65635f)
 slab(laptop,0,.065,.348,.655,.002,.388,.018,0xe9e7e1)
 capsule(laptop,0,.052,.596,.282,.025,.002,.012,ink)
 capsule(laptop,0,.053,.597,.273,.019,.002,.009,0xbfbdb8)
 for(const s of [-1,1]){
   for(const z of [-.52,.52]){
     cyl(laptop,.774*s,.009,z,.038,.016,ink)
     cyl(laptop,.774*s,.001,z,.032,.003,graphite)
   }
   for(const z of [-.427,-.312]){
     capsule(laptop,s*.851,.035,z,.078,.021,.003,.01,ink,'side')
     capsule(laptop,s*.853,.035,z,.053,.004,.003,.0015,0x737378,'side')
   }
   capsule(laptop,s*.851,.035,-.193,s>0?.025:.085,.025,.003,.012,ink,'side')
   const grill=paint(96,920,(q)=>{
      q.fillStyle='#85827e'
      for(let y=4;y<920;y+=10)for(let x=5;x<96;x+=10)q.fillRect(x,y,3,3)
   },true)
   top(laptop,.79*s,.0645,-.185,.066,.53,grill,'Speaker grille')
   for(const z of [-.45,0,.45])cyl(laptop,.813*s,.0085,z,.006,.002,ink)
 }
 plate(.009,.002,1.68,1.17,.061,aluminium)
 flat(laptop,0,.064,-.562,1.32,.034,.049,black)
 const lid=group(laptop,'Display hinge',0,.102,-.57)
 const shell=(y,h,w,d,r,c)=>slab(lid,0,y,.57,w,h,d,r,c)
 shell(0,.035,1.70,1.19,.064,ink)
 shell(0,.026,1.703,1.193,.064,shade)
 shell(.017,.006,1.679,1.169,.054,milk)
 shell(-.017,.004,1.683,1.173,.055,aluminium)
 shell(-.018,.003,1.673,1.163,.05,black)
 const display=desktop();display.name='Mac_Display'
 displayUV(panel(lid,0,-.0205,.575,1.586,1.002,display,'Screen_Mac')).rotation.x=Math.PI/2
 cyl(lid,0,-.0203,1.115,.009,.002,graphite)
 cyl(lid,0,-.0216,1.115,.004,.001,0x484855)
 flat(lid,0,-.0205,.045,1.57,.002,.034,0x242428)
 // Inverse of the reference lid's projected horizontal and vertical basis.
 const sticker=paint(430,540,(q,w,h)=>{
    const transform=new DOMMatrix([274/w,51/w,-230/h,164/h,905+(230-274)/2,1255-(51+164)/2])
    q.fillStyle="#fffaee";q.fillRect(0,0,w,h);q.beginPath();q.roundRect(0,0,w,h,92);q.clip();q.setTransform(transform.inverse());q.drawImage(images[1],0,0)
 })
 top(lid,0,.0205,.57,.531,.57,sticker,'SudoLoco • tequila sticker')
 lid.rotation.x=-1.69
 batch(lid);batch(laptop)
 return {laptop,lid,bed}
}
export function devices(){ return {...notebook(),phone:phoneAsset()} }

// Render the two illuminated display prints at inspection resolution. None of
// the controls are native UI and the demo actions never contact a real host.
function activity(){
 return paint(780,1654,q=>{
   q.scale(2,2)
   const dark='#161619', faint='#86857f',rule='#d8d7d0',red='#9f3955',gold='#9d702e'
   function plate(x,y,w,h,r,c,border){
      q.beginPath();q.roundRect(x,y,w,h,r);q.fillStyle=c;q.fill()
      if(border){q.strokeStyle=border;q.stroke()}
   }
   function type(t,x,y,size,c=dark,weight=500,align='left'){
      q.font=weight+' '+size+'px system-ui';q.fillStyle=c;q.textAlign=align;q.fillText(t,x,y)
   }
   q.beginPath();q.roundRect(0,0,390,827,49);q.clip()
   q.fillStyle='#fffef8';q.fillRect(0,0,390,827)
   type('9:41',32,29,15,dark,700)
   for(let i=0;i<4;i++)plate(301+4*i,29-3*(i+1),3,3*(i+1),1,dark)
   for(let i=0;i<3;i++){q.beginPath();q.lineWidth=2;q.strokeStyle=dark;q.arc(328,29,2+3*i,-2.4,-.74);q.stroke()}
   q.lineWidth=1;plate(341,18,22,11,3,'#fffef8',dark);plate(343,20,16,7,1,dark);plate(364,21,2,5,1,dark)
   type('Activity',19,83,30,dark,760)
   plate(192,59,115,29,14,'#fffef8',rule)
   type('●  MacBook',249,78,13,dark,550,'center')
   plate(319,60,25,25,13,'#ffe2e6'); type('S',331,78,14,red,800,'center')
   type('•••',355,77,12,dark,700)
   plate(18,103,354,35,12,'#f0eee7')
   plate(20,105,83,31,10,'#fffefb',rule);
   ;['Me','Sessions','Apps','All'].forEach((v,i)=>type(v,62+87*i,126,12,i?faint:dark,650,'center'))
   type('▲',20,167,11,gold);type('Needs attention',40,167,13,gold,650)
   type('1',364,167,13,faint,500,'right')
   plate(17,184,356,421,18,'#fffffb',rule)
   type('SudoLoco',34,215,17,dark,730);type('now',352,214,12,faint,500,'right')
   type('MacBook  /  Local session',34,235,12,faint)
   plate(32,250,326,62,9,'#ffebee','#ca8398')
   type('Agent forwarding request',45,274,15,red,700)
   type('Permission required',45,296,12,red)
   type('Command',34,337,12,faint,600)
   plate(32,349,326,45,8,'#f3f2ed')
   q.font='14px monospace';q.fillStyle=dark;q.textAlign='left';q.fillText('ssh -A workspace',45,376)
   type('Requested by',34,422,13,faint);type('SudoLoco',351,422,13,dark,600,'right')
   type('Destination',34,450,13,faint);type('Linux desktop',351,450,13,dark,600,'right')
   plate(33,471,324,1,0,rule)
   type('Allow access to this session?',34,501,15,dark,620)
   type('You can revoke access at any time.',34,523,12,faint)
   ;['Approve','Reply','Decline'].forEach((v,i)=>{
     const c=[gold,dark,red][i]
     plate(33+i*111,547,102,39,11,'#fffef8',c)
     type(v,84+i*111,572,14,c,620,'center')
   })
   plate(0,716,390,1,0,rule)
   ;['Activity','Hosts','Chats','Settings'].forEach((v,i)=>{
     const c=i?faint:gold,x=49+97*i
     type(['◉','▣','◫','⚙'][i],x,756,25,c,500,'center')
     type(v,x,775,11,c,600,'center')
   })
 },true)
}
function desktop(){
 return paint(1586,1002,q=>{
    const gradient=q.createLinearGradient(0,70,1586,936)
    gradient.addColorStop(0,'#172532');gradient.addColorStop(.38,'#163242');gradient.addColorStop(.75,'#282638');gradient.addColorStop(1,'#433044')
    q.fillStyle=gradient;q.fillRect(0,0,1586,1002)
    for(const [x,y,c] of [[586,76,'#20787a66'],[1204,770,'#ad456e55']]){
       const halo=q.createRadialGradient(x,y,0,x,y,580)
       halo.addColorStop(0,c);halo.addColorStop(1,'#00000000');q.fillStyle=halo;q.fillRect(0,0,1586,1002)
    }
    function plate(x,y,w,h,r,c){q.beginPath();q.roundRect(x,y,w,h,r);q.fillStyle=c;q.fill()}
    function type(t,x,y,size,c='#fffcf4',font='monospace'){q.font=size+'px '+font;q.fillStyle=c;q.fillText(t,x,y)}
    plate(0,0,1586,59,0,'#ffffff10')
    type('●   SudoLoco     File    Edit    View    Go    Window    Help',29,38,21,'#ffffff','system-ui')
    type('◉    ▴    ◩    Wed  8:17 PM',1302,38,19,'#ffffff','system-ui')
    for(let i=0;i<11;i++){
      const y=119+51*i+(i>5?47:0)
      plate(38,y,21,21,10,'#f8fafc48');plate(76,y+5,[76,87,100,71,119,96][i%6],11,5,'#f8fafc48')
    }
    q.shadowColor='#080912ac';q.shadowBlur=47;q.shadowOffsetY=20
    plate(337,133,955,771,19,'#ffffff4c')
    q.shadowBlur=0;q.shadowOffsetY=0
    plate(341,137,947,763,17,'#0d111ada')
    plate(342,138,945,74,14,'#ffffff19')
    ;['#ff7764','#ffbb5d','#56d278'].forEach((c,i)=>plate(362+38*i,163,21,21,11,c))
    type('[>_] sudoloco',376,298,47,'#fffdf5','system-ui')
    const rows=[
      ['Approve forwarding in Activity.','#ffcd80'],['forward_agent: active','#aad69a'],[''],['Checking phone…'],['  Approve phone forwarding in Activity.'],['  Request [OPEN] pending','#efa1b7'],[''],['(scan for details)'],['▍']]
    rows.forEach(([str,color],i)=>{type(String(i+1),374,383+50*i,25,'#758593');type(str,420,383+50*i,25,color)})
 })
}
