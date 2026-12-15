import {T,add,group,paint} from './kit.js'

// Cross sections run from the cheek line over the chin and back under
// the mandible. A common flow field bends the ridges and their highlights.
export function beard(head,live){
 const root=group(head,'Beacon • beard hinge')
 const mat=paint(1536,768,(c,w,h)=>{
  const fade=c.createLinearGradient(0,0,0,h)
  for(const [u,v] of [[0,'#666'],[.25,'#aaa'],[.58,'#bbb'],[.74,'#fff'],[1,'#666']])fade.addColorStop(u,v)
  c.fillStyle=fade;c.fillRect(0,0,w,h)
  let seed=198
  const rand=()=>((seed=seed*16807%2147483647)/2147483647)
  for(let i=0;i<1300;i++){
   const x=rand()*w,y=rand()*h,len=28+rand()*135,d=(rand()-.5)*22
   c.fillStyle=rand()<.62?'rgba(255,255,255,.64)':'rgba(0,0,0,.3)'
   c.beginPath();c.moveTo(x,y)
   c.bezierCurveTo(x+d+5,y+len*.32,x-7,y+len*.6,x+d,y+len)
   c.bezierCurveTo(x-12,y+len*.58,x+d-3,y+len*.27,x,y);c.fill()
  }
  c.fillStyle='rgba(255,255,255,.18)'
  for(let y=0;y<h;y+=17)c.fillRect(0,y,w,2)
 },true)
 mat.opacity=.90
 mat.name='Beacon • fibres'
 const geo=new T.PlaneGeometry(1,1,240,64)
 const pos=geo.attributes.position,uv=geo.attributes.uv
 for(let i=0;i<pos.count;i++){
  const v=1-uv.getY(i),a=(uv.getX(i)-.5)*3.12
  const f=Math.abs(a),c=Math.cos(a),s=Math.sin(a)
  const lip=Math.exp(-((f/.41)**4))
  const top=-.88-.43*lip+.85*(f/1.55)**2
  const bottom=-2.22+1.19*(1-c)**1.35
  const roll=Math.max(0,(v-.42)/.58)*Math.PI
  const phase=31*a+1.12*Math.sin(9*v+4*a)+.6*Math.sin(13*a)
  const tuft=(.036*Math.cos(phase)+.018*Math.sin(2*phase+v*8)+.012*Math.sin(53*a))*Math.sin(v*Math.PI)
  const flare=Math.sin(v*Math.PI)
  const radius=1+.045*flare-.315*(1-Math.cos(roll))+tuft
  const x=s*1.27*radius*(1-.12*v)
  const y=top+(bottom-top)*Math.sin(v*2.23)-tuft*Math.sin(roll)
  const z=c*(1.47*radius+.12*flare+.085*(1-lip))+.045*flare
  pos.setXYZ(i,x,y,z)
 }
 geo.computeVertexNormals()
 // Close the shell on the jaw side so that even an underside view
 // sees fibres between the two sideburns.
 const inner=geo.clone(),ip=inner.attributes.position
 for(let i=0;i<ip.count;i++){
  const t=uv.getY(i),u=uv.getX(i)
  const d=Math.sin(Math.PI*t)**.55*Math.sin(Math.PI*u)**.45
  ip.setXYZ(i,pos.getX(i)*(1-.17*d),pos.getY(i)+.38*d,pos.getZ(i)*(1-.26*d))
 }
 const idx=inner.index.array
 for(let i=0;i<idx.length;i+=3)[idx[i],idx[i+1]]=[idx[i+1],idx[i]]
 inner.computeVertexNormals()
 add(root,new T.Mesh(inner,mat),0,0,0,'Beacon • beard underside').renderOrder=7
 const mesh=add(root,new T.Mesh(geo,mat),0,0,0,'Beacon • beard')
 mesh.renderOrder=7
 for(const side of [-1,1]){
  const path=new T.CatmullRomCurve3([[0,-.786,1.478],[.22,-.773,1.48],[.44,-.828,1.397],[.59,-.967,1.36],[.66,-1.18,1.34]].map(([x,y,z])=>new T.Vector3(x*side,y,z)))
  const g=new T.TubeGeometry(path,36,.104,16)
  const p=g.attributes.position
  for(let i=0;i<p.count;i++){
   const t=g.attributes.uv.getX(i),v=new T.Vector3().fromBufferAttribute(p,i)
   v.lerp(path.getPointAt(t),.12+.76*t**4+.24*Math.exp(-t*20))
   p.setXYZ(i,...v)
  }
  g.computeVertexNormals()
  add(head,new T.Mesh(g,mat),0,0,0,'Beacon • moustache '+side).renderOrder=7
 }
 const red=new T.Color(0xff6689),blue=new T.Color(0x289dff)
 live(root,()=>{})

 return {mat,pose:(jaw,mix)=>{root.rotation.x=.076*jaw;root.position.y=-.131*jaw;mat.color.copy(red).lerp(blue,mix)}}
}
