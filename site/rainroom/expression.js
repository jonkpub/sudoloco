import {relief} from './visage.js'
import {T,add} from './kit.js'
// Ribbons follow the curved face in source-art coordinates, with an independent
// lid aperture, eye aim and lip contour. Values may be overridden by a host.
function ribbons(head,name,color,z,opacity=1){
 const m=new T.MeshBasicMaterial({color,transparent:true,depthWrite:false,side:T.DoubleSide,opacity})
 m.forceSinglePass=true
 const g=new T.BufferGeometry(),o=add(head,new T.Mesh(g,m),0,0,z,'Beacon • '+name)
 o.renderOrder=9+z*100;o.userData.loft=true;o.frustumCulled=false
 let rows=[]
 return {stripe(x,w,f){
  for(let j=0;j<=24;j++){
   const t=j/12-1
   const [a,b]=f(t)
   for(const y of [a,b]){
    const u=(x+w*t-523)*.012,v=(375-y)*.012
    rows.push(u,v,relief(u,v))
   }
  }
 },commit(){
  if(!g.attributes.position){
   const ix=[]
   for(let i=0;i<rows.length/3;i+=2)if(i%50!==48)ix.push(i,i+1,i+2,i+1,i+3,i+2)
   g.setIndex(ix);g.setAttribute('position',new T.Float32BufferAttribute(rows,3))
  }else g.attributes.position.array.set(rows)
  g.attributes.position.needsUpdate=true;g.computeVertexNormals();g.computeBoundingSphere();rows=[]
 }}
}
export function expression(head){
 const ink=ribbons(head,'lip opening',0x300d2c,.028,.88)
 const line=ribbons(head,'lids and lips',0xffe7d8,.053)
 const iris=ribbons(head,'irises',0x77eaff,.04)
 const pupil=ribbons(head,'pupils',0x171932,.048,.93)
 const teeth=ribbons(head,'grin',0xfff4db,.045)
 const controls={}
 window.setGiantFace=(values={})=>{for(const key of Object.keys(controls))delete controls[key];Object.assign(controls,values)}
 const sat=x=>Math.min(1,Math.max(0,x))
 return (t,laugh,pulse,inhale)=>{
  const rise=(a,b)=>{let u=sat((t-a)/(b-a));return u*u*(3-2*u)}
  const beat=(a,b,c,d)=>rise(a,b)-rise(c,d)
  const blink=beat(.47,.55,.59,.72)+beat(5.1,5.18,5.21,5.34)+beat(10.65,10.74,10.78,10.91)
  const wink=sat(controls.wink??beat(8.75,8.92,9.22,9.45))
  const look=controls.lookX??(.74-.77*rise(.82,1.02)-.66*beat(4.53,4.7,5.65,5.82)+.24*beat(7.16,7.27,7.86,8.01)+.74*rise(11.31,11.49))
  const down=controls.lookY??(.64*beat(4.74,4.89,6.22,6.45)+.21*Math.sin(t*Math.PI))
  for(const side of [-1,1]){
   const x=523+side*45,open=1-sat(laugh*1.25+blink+(side<0?wink:.15*wink))
   const y=366+2*(1-open)-laugh*7
   const arc=q=>Math.max(0,1-q*q)
   line.stripe(x,23,q=>{const a=y+arc(q)*(4-12*open-11*laugh);return [a-1.8,a+1.6]})
   line.stripe(x,23,q=>{const a=y+arc(q)*(4+3*open-11*laugh);return [a-1.2,a+1.45]})
   const aim=x+Math.max(-1,Math.min(1,look))*9
   iris.stripe(aim,7.3,q=>{
    const r=Math.sqrt(arc(q))*7*open
    return [y+down*2*open-r,y+down*2*open+r]
   })
   pupil.stripe(aim,4.7,q=>[y+down*2*open-5*Math.sqrt(arc(q))*open,y+down*2*open+5*Math.sqrt(arc(q))*open])
   line.stripe(aim-1.6,1.7,q=>[y-(2+2*Math.sqrt(arc(q)))*open,y-(2-2*Math.sqrt(arc(q)))*open])
  }
  const smile=sat(controls.smile??(laugh+.88*beat(3.04,3.53,4.31,5.12)+beat(8.32,8.96,10.1,10.74)))
  const jaw=sat(controls.open??(.34*inhale+(.6+.4*pulse)*laugh+.61*beat(2.61,2.77,2.91,3.08)+.29*beat(3.17,3.32,3.43,3.67)+.8*beat(3.68,3.84,3.94,4.22)+.35*beat(7,7.18,7.34,7.62)))
  const w=35+6*smile-6*jaw+10*laugh
  function lips(q){
   const v=(1-q*q)**(1-.45*laugh),mid=462+5*laugh-8*smile*q*q-1.7*Math.cos(q*8)*v
   return [mid-jaw*(4+10*laugh)*v,mid+jaw*(13+33*laugh)*v]
  }
  teeth.stripe(523,w*.93,q=>{
   const top=lips(q*.93)[0]+1
   const depth=(1-q*q)*laugh*jaw*(12+1.6*Math.cos(q*25))
   return [top,top+depth]
  })
  // Tessellate vertically so the mouth follows the convex muzzle.
  for(let i=0;i<10;i++)ink.stripe(523,w,q=>{
   const [top,bottom]=lips(q),dy=(bottom-top)/10
   return [top+i*dy,top+(i+1)*dy]
  })
  line.stripe(523,w,q=>{let a=lips(q)[0];return [a-2,a+1]})
  line.stripe(523,w,q=>{let a=lips(q)[1];return [a-1,a+2]})
  line.stripe(523,w*.69,q=>{let a=470+(12+33*laugh)*jaw+3*(1-q*q);return [a,a+2*(1-q*q)]})
  teeth.commit();pupil.commit();ink.commit();line.commit();iris.commit()
  return jaw
 }
}
