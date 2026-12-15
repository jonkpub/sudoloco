import {T,group,flat,ink,panel,add,mat} from './kit.js'

// A continuous orbital line. Arc-length sampling keeps the couplers spaced
// consistently even on the tighter east and west turns.
const route=new T.CatmullRomCurve3(Array.from({length:40},(_,i)=>{
 const a=i*Math.PI/20
 return new T.Vector3(11.65*Math.sin(a),0,.1-13.56*Math.cos(a))
}),true)
route.arcLengthDivisions=1600
const length=route.getLength()
const sample=s=>route.getPointAt(T.MathUtils.euclideanModulo(s,length)/length)
function frame(s){
 const d=sample(s+.01).sub(sample(s-.01)).normalize()
 return [sample(s),new T.Vector3(-d.z,0,d.x)]
}
export function railway(city){
 const track=group(city,'Orbital line')
 // Sweep rectangular sections around the bend with shared edges.
 function ribbon(x,y,w,h,c,name){
  const points=[],indices=[]
  for(let i=0;i<=320;i++){
   const [p,n]=frame(length*i/320)
   for(const [u,v] of [[-1,-1],[1,-1],[1,1],[-1,1]]){
    const q=p.clone().addScaledVector(n,x+u*w/2)
    points.push(q.x,y+v*h/2,q.z)
   }
   if(i)for(let j=0;j<4;j++){
    const a=(i-1)*4+j,b=(i-1)*4+(j+1)%4
    indices.push(a,a+4,b,b,a+4,b+4)
   }
  }
  const geo=new T.BufferGeometry()
  geo.setAttribute('position',new T.Float32BufferAttribute(points,3));geo.setIndex(indices);geo.computeVertexNormals()
  add(track,new T.Mesh(geo,mat(c)),0,0,0,name)
 }
 ribbon(0,-.015,.74,.19,ink,'Girder')
 ribbon(0,.005,.752,.09,0x505055,'Web')
 for(const side of [-1,1]){
  ribbon(.33*side,.172,.026,.035,ink,'Safety rail')
  ribbon(.145*side,.096,.042,.034,0x85858c,'Running rail')
 }
 for(let i=0;i<24;i++){
  const [p,n]=frame(i*length/24)
  if(p.z>-10.35&&p.z<-2.34)continue
  const pier=group(track,'Pier',p.x,0,p.z);pier.rotation.y=Math.atan2(n.x,n.z)
  flat(pier,0,-6.05,0,.33,12,.5,ink)
  flat(pier,0,-6.05,0,.27,11.95,.51,0x46464c)
  flat(pier,0,-.21,0,.85,.23,.68,ink)
 }
}
export function express(train,tex,live,halo){
 for(let k=0;k<5;k++){
  const coach=group(train,'Loop carriage '+k)
  flat(coach,0,0,0,2.29,.4,.39,0x11151e)
  for(const side of [-1,1]){
   const windows=panel(coach,0,0,side*.201,2.28,.397,tex)
   windows.rotation.y=side<0?Math.PI:0
   if(k===0||k===4)flat(coach,k?-1.15:1.15,-.064,.126*side,.022,.052,.076,k?0xff5464:0xfff9d5)
  }
  flat(coach,0,.2,0,2.23,.04,.346,0x868791)
  for(const x of [-.62,.62])flat(coach,x,.238,0,.52,.041,.28,0x42434b)
  if(k)flat(coach,1.19,0,0,.23,.31,.25,ink)
  if(!k||k===4)panel(coach,k?-1.1:1.1,0,.22,1.3,.71,halo(k?'#ff264b':'#fffab2'))
  live(coach,t=>{
   const s=5.3*t+5.8-2.39*k,a=sample(s-.89),b=sample(s+.89)
   coach.position.lerpVectors(a,b,.5);coach.position.y=.318
   coach.rotation.y=Math.atan2(a.z-b.z,b.x-a.x)
  })
 }
}
