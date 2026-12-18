import {T,scene,group,paint,flat,add,cyl,ink,milk,ball,top,rod} from './kit.js'
export const brass=0xb89559,wood=0xc7b79f
export function vessel(p,profile,c,n,arc=Math.PI*2,angle=0){
 const geometry=new T.LatheGeometry(profile.map(([y,r])=>new T.Vector2(r,y)),64,angle,arc)
 const m=c.isMaterial?c:new T.MeshBasicMaterial({color:c,side:T.DoubleSide})
 return add(p,new T.Mesh(geometry,m),0,0,0,n)
}
export function rim(p,y,r,t,c,n){
 const a=add(p,new T.Mesh(new T.TorusGeometry(r,t,6,64),new T.MeshBasicMaterial({color:c})),0,y,0,n)
 a.rotation.x=-Math.PI/2;return a
}
function cut(p,y,r,w,a,b,c){
 return vessel(p,[[y,r],[y+w,r]],c,'Flute',b,a)
}
const clear=(color,opacity)=>new T.MeshBasicMaterial({color,opacity,transparent:true,depthWrite:false,side:T.DoubleSide})
function pool(p,r){
 const m=paint(256,256,q=>{
 const g=q.createRadialGradient(128,128,0,128,128,122)
 g.addColorStop(0,'#27190965');g.addColorStop(.72,'#27190943');g.addColorStop(.89,'#27190935');g.addColorStop(1,'#27190900')
 q.fillStyle=g;q.fillRect(0,0,256,256)
 },true)
 top(p,.029,.001,.017,2.33*r,2.19*r,m,'Contact shadow')
}
function label(){
 return paint(1080,960,(q,w,h)=>{
 q.fillStyle='#fff5dc';q.fillRect(0,0,w,h)
 for(let [off,thick,col] of [[4,22,'#171614'],[32,8,'#af8854'],[49,3,'#171614']]){
 q.lineWidth=thick;q.strokeStyle=col;q.strokeRect(off,off,w-2*off,h-2*off)}
 q.textAlign='center';q.fillStyle='#141314';q.font='bold 42px Georgia';q.fillText('J A L I S C O    •    M É X I C O',540,129)
 q.save();q.translate(540,360);q.beginPath();q.arc(0,-83,100,0,7);q.fillStyle='#c88945';q.fill()
 for(let i=-4;i<=4;i++){
 q.save();q.rotate(i*.335);q.beginPath();q.moveTo(0,0);q.quadraticCurveTo(-43,-80,0,-202+Math.abs(i)*18);q.quadraticCurveTo(32,-75,0,0);q.fillStyle=i%2?'#fff2ce':'#282523';q.fill();q.strokeStyle='#282523';q.stroke();q.restore()
 }
 q.restore()
 q.font='900 italic 170px Impact, sans-serif';q.fillText('SUDOLOCO',540,548,955)
 q.font='bold 80px Georgia';q.fillText('T E Q U I L A',540,660)
 q.fillStyle='#252222';q.fillRect(68,704,944,115)
 q.font='bold 71px Georgia';q.fillStyle='#f3db9f';q.fillText('A Ñ E J O',540,784)
 q.font='bold 38px Arial';q.fillStyle='#151312';q.fillText('750 ml    •    100% AGAVE    •    40% ALC.',540,888)
 })
}
export function spirits(){
 const b=group(scene,'Desk tequila',-1.59,.002,.23),s=group(scene,'Desk caballito',-1.07,.002,.82)
 b.rotation.y=.21
 pool(b,.225);pool(s,.108)
 const amber=paint(768,128,(q,w,h)=>{
 const g=q.createLinearGradient(0,0,w,0)
 for(let i=0;i<4;i++){
 for(let [p,col] of [[0,'#835023'],[.12,'#b67832'],[.27,'#d2984c'],[.57,'#b47531'],[.84,'#edb75e'],[.96,'#9a5727']])g.addColorStop((i+p)/4,col)
 }
 q.fillStyle=g;q.fillRect(0,0,w,h)
 })
 const profile=[[.009,.186],[.028,.208],[.063,.217],[.626,.217],[.665,.21],[.698,.18],[.78,.082],[.821,.067],[1.002,.067],[1.008,.087],[1.06,.087],[1.074,.074],[1.074,.056],[.812,.054],[.777,.063],[.672,.173],[.619,.202],[.078,.202],[.052,.177],[.052,0]]
 vessel(b,profile,clear(0xe3dfd4,.17),'Blown glass')
 vessel(b,[[.061,0],[.061,.182],[.089,.203],[.63,.203],[.663,.192],[.691,.158],[.691,0]],amber,'Amber spirit')
 cyl(b,0,.69,0,.16,.005,0xe5b35f)
 for(let [y,r] of [[.011,.189],[.038,.212],[.074,.215],[.626,.216],[.69,.189],[.813,.067],[1.008,.086],[1.067,.083]])rim(b,y,r,.004,ink)
 const contour=[[.012,.187],[.038,.211],[.075,.217],[.62,.217],[.665,.211],[.696,.181],[.78,.082],[.821,.067],[1.006,.067]]
 for(let i=0;i<8;i++){
 let a=(i+.5)*Math.PI/4
 const points=contour.map(([y,r])=>[r*Math.sin(a),y,r*Math.cos(a)])
 for(let j=1;j<points.length;j++)rod(b,points[j-1],points[j],i%2?.0022:.0031,i%2?0x80542e:ink)
 }
 for(let a of [-1.23,-.96,.79,1.21,2.71,3.54]){
 cut(b,.071,.218,.543,a,.051,milk);cut(b,.835,.068,.156,a,.11,milk)}
 vessel(b,[[.16,.22],[.58,.22]],label(),'Distillery label',2.47,-1.235)
 vessel(b,[[.16,.219],[.58,.219]],0xf5e8ca,'Label backing',2.47,-1.235)
 const back=paint(320,384,(q,w,h)=>{q.fillStyle='#e5d9bc';q.fillRect(0,0,w,h);q.fillStyle='#252221';q.textAlign='center';q.font='bold 30px Arial';q.fillText('SUDOLOCO',160,52);for(let i=0;i<13;i++)q.fillRect(24,78+13*i,260-i%4*11,4);for(let i=0;i<55;i++)q.fillRect(41+i*4,280,1+(i%2),68)})
 vessel(b,[[.19,.22],[.54,.22]],back,'Bottle reverse',1.42,Math.PI-.71)
 cyl(b,0,.926,0,.07,.107,ink);rim(b,.965,.07,.004,brass);rim(b,.884,.07,.004,brass)
 cyl(b,0,1.079,0,.061,.105,wood)
 cyl(b,0,1.135,0,.111,.098,ink,'Walnut stopper')
 cyl(b,0,1.136,0,.112,.078,0x574030);cyl(b,0,1.184,0,.092,.004,brass)
 for(let i=0;i<32;i++)cut(b,1.104,.113,.062,i*.196,.025,ink)
 // Separate thick-bottomed glass with an inner wall and meniscus.
 vessel(s,[[.008,0],[.008,.076],[.017,.084],[.254,.105],[.26,.103],[.26,.096],[.257,.095],[.048,.074],[.043,0]],clear(0xa5b6bc,.16),'Crystal')
 vessel(s,[[.046,0],[.046,.073],[.135,.082],[.135,0]],clear(0xd09242,.68),'Half measure')
 for(const [y,r] of [[.008,.076],[.019,.084],[.043,.082],[.258,.105],[.259,.096]])rim(s,y,r,.0026,ink)
 rim(s,.135,.083,.002,0x9d6425)
 for(let i=0;i<10;i++){let a=Math.PI*2*i/10
 rod(s,[.084*Math.sin(a),.018,.084*Math.cos(a)],[.105*Math.sin(a),.257,.105*Math.cos(a)],.0023,i%2?0xfffcf3:0x4a4842)}
 return {b,s}
}
