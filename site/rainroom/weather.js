import {T,group,scene,rnd,ball,ink,add} from './kit.js'
export function weather(){
const front=group(scene,'Rain')
for(let layer=0;layer<8;layer++){
 const p=[],len=.32+layer*.039
 for(let i=0;i<620;i++){
  const x=(rnd()-.5)*21,y=rnd()*8,z=-2.65-layer*1.25-rnd(),h=len*(.3+rnd()),w=.0032+layer*.00024,a=h*.36
  p.push(x-w,y,z,x+w,y,z,x+a,y+h,z,x+w,y,z,x-w,y,z,x-a*.26,y-h*.26,z)
 }
 const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(p,3));g.computeVertexNormals()
 const m=new T.MeshBasicMaterial({color:0xf8fbff,side:T.DoubleSide,transparent:true,opacity:.59-layer*.054,depthWrite:false})
 for(let j=0;j<5;j++)add(front,new T.Mesh(g,m),0,8*j-20,0,'Rain_'+layer+'_'+j)
}
const bird=group(scene,'Swift',-12,2,-6)
ball(bird,0,0,0,.146,.044,.05,ink)
ball(bird,.105,.016,0,.057,.044,.042,ink)
for(let side of [-1,1]){
 let g=new T.BufferGeometry()
 let v=[.07,.012,.01, -.067,.007,.01, .051,.045,.181,-.067,.007,.01,-.055,.03,.2,.051,.045,.181,.051,.045,.181,-.055,.03,.2,-.142,.084,.416, -.076,0,0,-.243,0,.076,-.17,0,0]
 for(let i=2;i<v.length;i+=3)v[i]*=side
 g.setAttribute('position',new T.Float32BufferAttribute(v,3));g.computeVertexNormals()
 add(bird,new T.Mesh(g,new T.MeshBasicMaterial({side:T.DoubleSide,color:ink})),0,0,0,'Wing_'+side)
}
return function(t){
 for(let i=0;i<8;i++){
 const phase=(t*(10.8+i*1.17)+i*.41)%8
 for(let j=0;j<5;j++){const o=front.children[i*5+j];o.position.y=8*j-20-phase;o.position.x=-phase*.36}
 }
 let f=t%14-3.4
 bird.position.set(f*4.2,1.82+.3*Math.cos(2*f)+.28*f,-7+Math.sin(f))
 for(let side of [-1,1])bird.getObjectByName('Wing_'+side).rotation.x=side*Math.sin(t*31)*.67
}
}
