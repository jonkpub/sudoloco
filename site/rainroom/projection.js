import {T,group,add,flat,cyl,ball,ink} from './kit.js'
import outlines from './type.json'
const clamp=x=>Math.max(0,Math.min(1,x))
const ease=u=>clamp(u)**2*(3-2*clamp(u))
const smooth=(u,a,b)=>ease((u-a)/(b-a))
const cyan=0x76fbff,gold=0xffc666
function letters(parent,text,y,w,h,light,edge){
 const path=new T.ShapePath()
 for(const c of outlines[text]){
 if(c.type==='M')path.moveTo(c.x,-c.y)
 if(c.type==='L')path.lineTo(c.x,-c.y)
 if(c.type==='Q')path.quadraticCurveTo(c.x1,-c.y1,c.x,-c.y)
 if(c.type==='C')path.bezierCurveTo(c.x1,-c.y1,c.x2,-c.y2,c.x,-c.y)
 if(c.type==='Z')path.currentPath.closePath()
 }
 const shapes=path.toShapes()
 const geo=new T.ExtrudeGeometry(shapes,{depth:.125,curveSegments:10,bevelSegments:2,bevelThickness:.009,bevelSize:.007})
 geo.center();geo.computeBoundingBox()
 let size=geo.boundingBox.getSize(new T.Vector3())
 geo.scale(w/size.x,h/size.y,.125/size.z)
 const surface=(color,opacity)=>new T.MeshBasicMaterial({transparent:true,color,opacity,depthWrite:false})
 add(parent,new T.Mesh(geo,[surface(light,.81),surface(edge,.66)]),0,y,0,text)
 const film=new T.ShapeGeometry(shapes);film.computeBoundingBox();film.center()
 film.scale(w/size.x,h/size.y,1)
 let m=surface(light,.26);m.side=T.DoubleSide
 add(parent,new T.Mesh(film,m),.015,y,.078,text+' • afterimage')
}
export function projection(rig,body,words,live,circle,cap){
 letters(words,'AUTH',.334,2.45,1.07,0x92feff,0x0888bd)
 letters(words,'RESPONSIBLY',-.63,2.93,.586,0xffdfa3,0xff3d8a)
 const timing=t=>{
 let u=t%6,d=Math.min(Math.abs(u-2.76),Math.abs(u-4.99))
 const glitch=d<.17||u>5.47&&u<5.56
 const text=(u>=2.76&&u<4.99)!==(d<.071&&Math.floor(t*24)%2===0)
 const lean=smooth(u,.35,1.19)*(1-smooth(u,3,4.65)),flow=smooth(u,1.14,1.37)*(1-smooth(u,2.25,2.49))
 return {u,glitch,text,lean,flow,fill:smooth(u,1.27,2.54)}
 }
 live(body,t=>{
 const {u,glitch,text,lean}=timing(t)
 body.position.set(.88*lean,.245+(2.64-.245)*lean+.04*Math.sin(Math.PI*u)*(1-lean),0)
 body.rotation.order='YXZ';body.rotation.set(0,.19+.24*Math.sin(u*Math.PI*2/3)*(1-lean),lean*2.12)
 body.scale.setScalar(text?.0001:1-.342*lean)
 })
 live(cap,t=>{let u=t%6;cap.scale.setScalar(1-.9999*(smooth(u,.31,.63)*(1-smooth(u,3,4))));cap.position.y=2.54+.2*(smooth(u,.31,.63)*(1-smooth(u,3,4)))})
 live(words,t=>{
 const {u,text,glitch}=timing(t)
 words.position.set(glitch?.05*Math.sin(113*t):0,1.85+.035*Math.sin(t*4),.42)
 words.rotation.y=.185+6.283185*(smooth(u,2.66,3.49)-1)+.4*(u-3.96)+1.35*smooth(u,4.66,5.1)
 words.scale.setScalar(text?1:.0001)
 })
 const glass=group(rig,'Caballito',-.75,.19,.32)
 const light=new T.MeshBasicMaterial({color:0x34bcfe,opacity:.19,transparent:true,depthWrite:false})
 add(glass,new T.Mesh(new T.CylinderGeometry(.38,.232,.84,48,1,true),light),0,.42,0,'Shot glass')
 for(let j of [0,.06,.1,.825,.846])circle(glass,j,.232+j*.177,.013,j<.2?0xff88c0:cyan)
 for(let i=0;i<10;i++){
 let a=i*.6283,m=flat(glass,.306*Math.sin(a),.42,.306*Math.cos(a),.011,.85,.009,i%3?cyan:0xffcee9)
 m.rotation.order='YXZ';m.rotation.y=a;m.rotation.x=.174
 }
 live(glass,t=>{const {u,text}=timing(t);glass.scale.setScalar(text?.0001:.0001+.9999*smooth(u,.36,.95)*(1-smooth(u,3,4)))})
 const liquor=group(glass,'Golden pour')
 add(liquor,new T.Mesh(new T.CylinderGeometry(.332,.224,.59,42),new T.MeshBasicMaterial({color:0xff9327,transparent:true,opacity:.82})),0,.295,0)
 circle(liquor,.59,.332,.017,gold)
 live(liquor,t=>{let v=timing(t).fill;liquor.position.y=.1;liquor.scale.set(.73+.27*v,.0001+v,.73+.27*v)})
 // Follow the mouth with a ballistic ribbon that falls into the rising liquid.
 const arc=u=>[-.466-.31*u,1.83-.27*u-1.295*u*u,.26+.06*u]
 for(let i=0;i<15;i++){
  const stream=cyl(rig,0,0,0,1,1,i%4?gold:0xffedb8,'Pour '+i)
  live(stream,t=>{
   const {flow,fill,u,text}=timing(t)
   let end=(-.27+Math.sqrt(.27**2+5.08*(1.805-.29-.59*fill)))/2.54
   let a=new T.Vector3(...arc(end*i/15)),b=new T.Vector3(...arc(end*(i+1)/15))
   stream.position.copy(a).lerp(b,.5)
   let v=text?.0001:.0001+flow*smooth(u,1.12+i*.009,1.22+i*.009),w=.036+.007*Math.sin(t*43-i)
   stream.scale.set(w*v,(a.distanceTo(b)*1.075)*v,w*v)
   stream.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),b.sub(a).normalize())
  })
 }
 for(let j=0;j<10;j++){
 const dot=ball(glass,0,0,0,.02,.02,.02,gold,'Splash '+j)
 live(dot,t=>{let {fill,flow}=timing(t),u=(t*3+j*.13)%1,a=j*2.4
 dot.position.set(Math.cos(a)*.32*u,.13+.59*fill+.89*u*(1-u),Math.sin(a)*.32*u)
 dot.scale.setScalar(.0001+.031*(1-u)*flow)})
 }
 return timing
}
