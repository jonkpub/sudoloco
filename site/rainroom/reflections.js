import {T,scene,group,panel,paint} from './kit.js'
// A second, defocused virtual interior behind the glazing. Depth separates each
// reflected subject and the real mullions occlude the reflections as the eye moves.
function soft(w,h,draw,r=4){
 return paint(w,h,(q)=>{
 draw(q)
 const pix=q.getImageData(0,0,w,h),a=pix.data,b=new Float32Array(a.length)
 for(let i=0;i<a.length;i+=4)for(let k=0;k<3;k++)a[i+k]*=a[i+3]/255
 for(let k=0;k<3;k++){
 for(let y=0;y<h;y++)for(let x=0;x<w;x++)for(let j=0;j<4;j++){
 let v=0;for(let d=-r;d<=r;d++)v+=a[4*(y*w+Math.max(0,Math.min(w-1,x+d)))+j]
 b[(y*w+x)*4+j]=v/(2*r+1)}
 for(let y=0;y<h;y++)for(let x=0;x<w;x++)for(let j=0;j<4;j++){
 let v=0;for(let d=-r;d<=r;d++)v+=b[4*(Math.max(0,Math.min(h-1,y+d))*w+x)+j]
 a[(y*w+x)*4+j]=v/(2*r+1)}
 }
 for(let i=0;i<a.length;i+=4)if(a[i+3])for(let k=0;k<3;k++)a[i+k]*=255/a[i+3]
 q.putImageData(pix,0,0)
 },true)
}
export function glazing(){
 const g=group(scene,'Window • virtual interior')
 function image(n,x,y,z,w,h,m,opacity,ghost=true,parent=g){
 m.opacity=opacity
 const a=panel(parent,x,y,z,w,h,m,n)
 if(ghost){
 let secondary=m.clone();secondary.opacity=opacity*.31
 panel(parent,x+.034,y-.017,z-.052,w*1.006,h*1.004,secondary,n+' • secondary')
 }
 return a
 }
 const human=soft(320,352,q=>{
 q.shadowColor='#fff4e2';q.shadowBlur=18;q.fillStyle='#0a0b10'
 q.fill(new Path2D('M18 328 Q24 218 39 202 Q49 183 115 160 L121 131 L110 110 Q88 79 111 40 Q132 17 171 26 L190 18 L186 29 Q221 38 212 73 L205 81 L214 104 L208 108 L199 134 Q195 140 175 136 L175 158 Q225 169 256 192 Q286 215 298 328Z'))
 q.shadowBlur=0;q.fillStyle='#bac6d2';q.fill(new Path2D('M190 77 L205 75 L199 91 L207 104 L193 104 L192 124 L173 129 L167 110Z'))
 q.strokeStyle='#f8e9d0';q.lineWidth=11;q.beginPath();q.moveTo(194,150);q.lineTo(249,190);q.lineTo(278,242);q.stroke()
 q.strokeStyle='#f3e2c5';q.lineWidth=8;q.beginPath();q.moveTo(113,140);q.bezierCurveTo(80,65,118,22,160,29);q.lineTo(194,23);q.stroke()
 q.beginPath();q.moveTo(116,158);q.lineTo(53,189);q.lineTo(26,244);q.stroke()
 q.fillStyle='#cbe8f5';q.fillRect(186,85,22,6)
 q.globalCompositeOperation='destination-in';let grad=q.createLinearGradient(0,145,0,320);grad.addColorStop(0,'white');grad.addColorStop(1,'transparent');q.fillStyle=grad;q.fillRect(0,0,320,352)
 },6)
 image('Seated reader',-.18,1.245,-7.14,1.93,2.06,human,.46)
 const laptop=group(g,'Reflected MacBook',0,.09,-4.60)
 const silver=soft(440,280,q=>{
 q.fillStyle='#faf2dd';q.beginPath();q.roundRect(28,26,384,231,18);q.fill()
 q.fillStyle='#383842';q.beginPath();q.roundRect(36,33,368,214,12);q.fill()
 const c=q.createLinearGradient(44,0,399,145);c.addColorStop(0,'#b4d2e6');c.addColorStop(.5,'#86a6c1');c.addColorStop(1,'#9b8a99')
 q.fillStyle=c;q.fillRect(45,44,350,191)
 q.fillStyle='#43566a';q.fillRect(99,78,214,138)
 q.fillStyle='#bce6f1';for(let j=0;j<5;j++)q.fillRect(196-j%3*9,89+j*14,90+j%3*9,5)
 },5)
 const holder=group(laptop,'Reflected display')
 image('Glass • screen',0,.637,0,1.96,1.39,silver,.235,true,holder)
 const light=soft(256,256,q=>{
 const grad=q.createRadialGradient(128,128,19,128,128,119)
 grad.addColorStop(0,'#fff4cf');grad.addColorStop(.4,'#ffefd0a2');grad.addColorStop(1,'#ffedcd00')
 q.fillStyle=grad;q.fillRect(0,0,256,256);q.fillStyle='#fffbe9';q.beginPath();q.arc(128,128,39,0,Math.PI*2);q.fill()
 },6)
 for(const [x,y,z,r] of [[-4.4,2.19,-10.676,2.23],[-5.08,2.53,-10.882,1.46],[-5.3,.28,-6.9,1.77],[3.75,2.35,-10.5,.68]]){
 image('Paper glow',x,y,z,r,r,light.clone(),.235)
 }
 const rail=soft(512,88,q=>{q.fillStyle='#ffe7bd47';q.fillRect(20,25,472,37);q.fillStyle='#fff3ce';q.fillRect(48,39,416,10)},6)
 image('Kitchen • pendant',2.57,1.921,-11.58,4.54,.68,rail,.29)
 image('Kitchen • counter',2.57,1.19,-12.92,5.75,.79,rail.clone(),.105)
 for(const x of [1.33,2.52,3.71]){
 image('Cabinet joint',x,1.98,-12.83,.042,1.25,light.clone(),.15,false)
 }
 return {laptop,update:angle=>{laptop.rotation.x=-angle-Math.PI/2}}
}
