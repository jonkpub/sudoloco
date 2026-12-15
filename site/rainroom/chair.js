import {T,group,slab,cyl,rod,shadow,ink,milk,add} from './kit.js'
const oak=0xd5b789,honey=0xaf8c60,linen=0xf2ebdd,stone=0xcac0af,metal=0x373535
// Bent plywood and upholstery follow the same curved profile.
function wrap(parent,name,width,height,depth,y,z,r,finish){
 const p=group(parent,name,0,y,z)
 const shape=new T.Shape(),a=width/2,b=height/2
 for(const [x,h,i] of [[a-r,b-r,0],[r-a,b-r,1],[r-a,r-b,2],[a-r,r-b,3]])
  shape.absarc(x,h,r,i*Math.PI/2,(i+1)*Math.PI/2)
 const geo=new T.ExtrudeGeometry(shape,{curveSegments:7,depth,bevelEnabled:false})
 geo.translate(0,0,-depth/2)
 // Subdivide the long edges so the center bows with the corners.
 const arr=[],pos=geo.attributes.position
 function split(A,B,C){
  const d=[A,B,C].map((v,i)=>Math.abs(v.x-[B,C,A][i].x)),m=Math.max(...d)
  if(m<.055){arr.push(...A,...B,...C);return}
  const k=d.indexOf(m),P=[A,B,C][k],Q=[B,C,A][k],R=[C,A,B][k],mid=P.clone().lerp(Q,.5)
  split(P,mid,R);split(mid,Q,R)
 }
 for(let i=0;i<pos.count;i+=3)split(...[0,1,2].map(j=>new T.Vector3().fromBufferAttribute(pos,i+j)))
 for(let i=0;i<arr.length;i+=3)arr[i+2]+=.115*arr[i+1]-.74*arr[i]**2
 const g=new T.BufferGeometry()
 g.setAttribute('position',new T.Float32BufferAttribute(arr,3));g.computeVertexNormals()
 add(p,new T.Mesh(g,new T.MeshBasicMaterial({color:finish})),0,0,0,name+' surface')
}
export function chair(parent){
 const p=group(parent,'Desk chair',0,-1.18,2.39)
 shadow(p,.045,.003,.025,.86,.8,.085)
 const base=group(p,'Five star base')
 for(let i=0;i<5;i++){
  const leg=group(base,'Spoke '+(i+1));leg.rotation.y=i*2*Math.PI/5
  const spoke=group(leg,'Arm',0,.16,.255);spoke.rotation.x=.128
  slab(spoke,0,0,0,.078,.052,.514,.036,ink)
  slab(spoke,0,.023,0,.063,.022,.498,.029,metal)
  cyl(leg,0,.107,.49,.031,.071,ink)
  const wheel=group(leg,'Twin caster',0,.052,.502)
  wheel.rotation.y=.31*(i+1)
  for(let s of [-1,1]){
   const roll=(x,r,h,c)=>{cyl(wheel,x*s,0,0,r,h,c).rotation.z=Math.PI/2}
   roll(.022,.052,.036,ink);roll(.041,.035,.006,metal);roll(.045,.013,.005,oak)
  }
 }
 for(const [y,r,h,c] of [[.212,.091,.1,ink],[.32,.066,.186,metal],[.408,.07,.028,ink],[.477,.044,.127,0xaaa79f],[.524,.102,.063,ink]])cyl(base,0,y,0,r,h,c)
 const lift=group(p,'SeatLift',0,.55,0),seat=group(lift,'ChairSwivel')
 const layer=(y,w,h,d,r,c,n)=>slab(seat,0,y,0,w,h,d,r,c,n)
 layer(0,.4,.062,.384,.069,metal,'Tilt housing')
 layer(.052,.792,.057,.708,.19,ink,'Pan')
 layer(.055,.795,.036,.71,.19,oak,'Ash veneer')
 layer(.091,.781,.042,.693,.186,ink,'Welt')
 layer(.123,.766,.071,.679,.177,stone,'Seat boxing')
 layer(.155,.77,.019,.683,.177,ink,'Piping')
 layer(.17,.755,.02,.669,.17,milk,'Seat linen')
 for(const s of [-1,1]){
  const x=s*.263
  rod(seat,[x,.045,.19],[x,.045,.316],.025,ink)
  rod(seat,[x,.045,.316],[x,.644,.375],.026,ink)
  rod(seat,[x,.049,.328],[x,.642,.387],.014,honey)
 }
 wrap(seat,'Shell ink',.875,.483,.084,.63,.38,.115,ink)
 wrap(seat,'Bent ash',.858,.46,.093,.63,.39,.106,oak)
 wrap(seat,'Cushion edge',.816,.407,.083,.63,.32,.091,ink)
 wrap(seat,'Lumbar cushion',.795,.386,.085,.63,.304,.081,linen)
 for(const x of [-.263,.263]){
  rod(seat,[x,.605,.36],[x,.605,.422],.021,ink)
  rod(seat,[x,.605,.42],[x,.605,.428],.012,0xead1a2)
 }
 rod(seat,[.13,.008,.03],[.392,-.012,.03],.011,ink)
 slab(seat,.392,-.012,.03,.103,.022,.064,.022,metal,'Lift paddle')
 group(seat,'SeatSurface',0,.18,.05)
 const socket=group(seat,'SeatAnchor',0,.345,.05)
 socket.userData={target:'pelvis',forward:'-Z',up:'+Y',unitsPerMeter:1.6}
 return p
}
