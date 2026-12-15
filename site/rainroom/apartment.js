import {chair} from './chair.js'
import {refine} from './joinery.js'
import {T, scene, group, flat, box, slab, cyl, ball, rod, panel, top, paint, shadow, ink, milk, shade, white} from './kit.js'

const floorY = -1.18, chalk = 0xf6f0e3, mid = 0xcac6bc, graphite = 0x353434, pewter=0xaaa8a3
const paper = (p,x,y,z,w,h,d,r,face=milk,side=shade) => {
  slab(p,x,y+h/2-.008,z,w,.016,d,r,ink)
  slab(p,x,y-h/2+.008,z,w,.016,d,r,ink)
  slab(p,x,y,z,w-.003,h-.028,d-.003,r,side)
  slab(p,x,y+h/2+.0005,z,w-.026,.005,d-.026,r-.013,face)
}
const ring = (o,x,y,z,r,t,c=ink) => {
  const g=new T.TorusGeometry(r,t,8,80)
  const m=new T.Mesh(g,new T.MeshBasicMaterial({color:c}));m.rotation.x=-Math.PI/2;m.position.set(x,y,z);o.add(m);return m
}
function shell(p) {
  const room=group(p,'Shell • corner joints & floating skirting')
  const span = 2.82, head=2.55, sill=-.72, z=-2.3, h=head-sill, midY=(head+sill)/2
  flat(room,0,floorY-.045,3.35,13,.09,11.3,0xf3eee2,'Limestone')
  flat(room,0,3.50,3.35,13.1,.1,11.4,white,'Ceiling')
  flat(room,0,1.14,9.06,13,4.72,.12,milk,'Back')
  flat(room,0,(3.45+head)/2,-2.4,13,3.45-head,.2,milk)
  flat(room,0,(sill+floorY)/2,-2.4,13,sill-floorY,.2,milk)
  flat(room,0,floorY+.055,8.986,13,.11,.025,shade)
  flat(room,0,floorY+.116,8.982,13,.012,.025,ink)
  flat(room,0,floorY+.054,z+.009,13,.108,.02,shade)
  flat(room,0,floorY+.112,z+.016,13,.008,.02,ink)
  flat(room,0,3.438,8.997,13,.025,.012,graphite)
  for (const s of [-1,1]) {
    flat(room,s*6.55,1.14,3.35,.1,4.72,11.3, s===1?0xf9f3e8:0xf5f0e7)
    flat(room,s*(6.5+span)/2,midY,-2.4,6.5-span,h,.2,milk)
    flat(room,s*6.49,floorY+.055,3.35,.02,.11,11.3,shade)
    flat(room,s*6.48,floorY+.116,3.35,.018,.012,11.3,ink)
    flat(room,s*6.493,3.438,3.35,.014,.025,11.3,graphite)
    for(const j of [-2.295,8.995]) flat(room,s*6.495,1.14,j,.012,4.72,.012,ink)
    // Splayed reveals around the view and deep painted mullions.
    box(room,s*(span+.055),midY,z+.008,.11,h+.16,.156,milk,'Jamb',.013)
    box(room,s*1.82,midY,z,.09,h,.082,milk,'Mullion',.012)
  }
  box(room,0,sill-.04,z+.065,span*2+.27,.08,.32,milk,'Sill',.013)
  box(room,0,head+.04,z+.01,span*2+.22,.08,.16,milk,'Header',.012)
  // Recessed lighting over the gallery walkway. Keep the sightline to the city clean.
  for(const z of [.3,3.6,6.9]) for (const x of [-4.4,4.4]) {
    cyl(room,x,3.44,z,.145,.022,ink)
    cyl(room,x,3.425,z,.118,.015,white)
  }
  // Flush pivot door with an inset shadow gap and vertical pull.
  const door=group(p,'Pivot door',-1.75,0,8.97)
  box(door,0,.51,0,1.78,3.38,.042,shade,'Reveal')
  box(door,-.025,.50,-.034,1.707,3.32,.05,milk,'Leaf')
  flat(door,.59,.38,-.102,.044,1.24,.075,ink,'Pull')
  for(const y of [-.1,.88])flat(door,.59,y,-.08,.045,.052,.07,ink)
  box(door,1.16,.4,0,.15,.24,.045,milk,'Switch',.005)
  flat(door,1.16,.43,-.026,.08,.007,.012,ink)
}
function desk(p, limits){
  const desk=group(p,'Writing desk',0,0,.32)
  // Drawn waterfall legs. Set the visible lower face apart from the top plane.
  box(desk,0,-.071,0,4.75,.142,3.44,milk,'Desk top',.012)
  flat(desk,0,-.071,1.721,4.735,.126,.003,0xe3dfd5)
  flat(desk,0,-.071,-1.721,4.735,.126,.003,0xe3dfd5)
  for(const s of [-1,1]){
    box(desk,s*2.176,-.66,.005,.136,1.036,3.075,shade,'Leg',.011)
    flat(desk,s*2.176,-.668,1.546,.126,1.015,.003,milk)
    flat(desk,s*2.176,-.176,0,.14,.055,3.085,ink)
  }
  box(desk,0,-.241,-1.34,4.20,.19,.12,mid,'Brace',.009)
  shadow(desk,.18,floorY+.004,.25,4.91,3.59,.13)
  limits.push([-2.375,2.375,-1.4,2.04,0])
}
function lounge(p,limits){
  // Low-slung modular sofa, piped cushions, folded gallery rug.
  const set=group(p,'Lounge',-5.39,0,4.4)
  slab(set,1.1,floorY+.006,0,3.94,.012,5.93,.102,graphite)
  slab(set,1.1,floorY+.013,0,3.905,.006,5.895,.095,0xe5e0d5)
  slab(set,1.1,floorY+.017,0,3.66,.004,5.66,.085,mid)
  slab(set,1.1,floorY+.019,0,3.628,.004,5.628,.085,0xece8dc)
  shadow(set,.056,floorY+.022,.065,1.88,4.77,.19)
  paper(set,0,-.96,0,1.56,.23,4.44,.102,graphite,ink)
  paper(set,0,-.831,0,1.66,.12,4.63,.10,shade,mid)
  for (let i=-1;i<2;i++) {
    paper(set,.135,-.588,i*1.405,1.387,.365,1.398,.134,0xf4eee2,0xddd9d0)
    const b=group(set,'Backrest',-.595,-.30,i*1.405)
    b.rotation.z=.125
    paper(b,0,0,0,.465,.965,1.404,.154,milk,shade)
    for(const side of [-1,1]){
      flat(b,.233,0,.535*side,.008,.95,.012,ink)
      flat(set,.835,-.588,i*1.405+.54*side,.009,.33,.013,ink)
    }
  }
  for (const s of [-1,1])paper(set,0,-.492,s*2.245,1.66,.555,.265,.096,milk,shade)
  const cushion=group(set,'Charcoal cushion',-.062,-.014,-1.42)
  cushion.rotation.set(.14,-.2,.21)
  paper(cushion,0,0,0,.32,.79,.884,.112,graphite,graphite)
  flat(cushion,.162,.031,.20,.008,.70,.017,milk)
  limits.push([-6.22,-4.55,2.01,6.79,-.406])
  const table=group(set,'Plinth',2.103,0,.11)
  shadow(table,.08,floorY+.024,.10,1.36,2.68,.19)
  paper(table,0,-.88,0,.73,.514,1.99,.18,graphite,graphite)
  paper(table,0,-.597,0,1.18,.122,2.49,.285,milk,shade)
  limits.push([-3.877,-2.697,3.265,5.755,-.536])
  const books=group(table,'Monographs',-.03,-.535,.66)
  for (let i=0;i<2;i++){
    const monograph=group(books,'Binding',0,i*.085,0)
    monograph.rotation.y=i?.08:-.08
    paper(monograph,0,.041,0,.58,.079,.76,.021,i?chalk:graphite,milk)
    flat(monograph,-.253,.083,0,.007,.003,.746,graphite)
    top(monograph,.02,.085,0,.343,.48,ink)
    top(monograph,.02,.086,0,.321,.46,shade)
    cyl(monograph,.02,.087,.037,.13,.004,ink)
  }
}
export function apartment(){
  const a=group(scene,'Apartment'), limits=[]
  shell(a);desk(a,limits);chair(a);lounge(a,limits);kitchen(a,limits);decor(a,limits);refine(a)
  return limits
}
function kitchen(p,limits){
  const k=group(p,'Gallery kitchen',3.167,0,8.442)
  k.rotation.y=Math.PI
  shadow(k,.02,floorY+.005,.05,5.87,1.09,.2)
  // Integrated fridge and handleless panel doors.
  flat(k,0,-1.08,0,5.89,.2,.81,ink)
  for (let i=0;i<4;i++){
    const x=i*1.19-1.19
    box(k,x,-.489,0,1.182,1.06,1.007,0xe9e4d9,'Base',.008)
    box(k,x,1.95,-.208,1.182,1.285,.667,0xf5f0e4,'Wall cupboard',.009)
    for(let j=0;j<2;j++)flat(k,x,-.348-.34*j,.509,1.18,.009,.009,graphite)
    flat(k,x,1.303,.070,.951,.018,.061,white)
  }
  box(k,.595,.083,0,4.782,.124,1.096,milk,'Stone',.012)
  box(k,-2.38,.79,-.006,1.185,3.61,1.037,shade,'Refrigerator',.011)
  flat(k,-2.38,.09,.519,1.18,.029,.03,ink)
  flat(k,-1.928,.895,.534,.028,1.19,.038,ink)
  box(k,.595,.732,-.486,4.76,1.147,.068,mid,'Splashback',.005)
  // Inset induction plate, burner rings and oven.
  slab(k,-1.19,.152,.066,1.03,.016,.70,.04,ink)
  for(const i of [-1,1])for(const j of [-1,1])
    ring(k,-1.19+.23*i,.160,.06+.16*j,i<0?.138:.11,.005,pewter)
  box(k,-1.19,-.412,.516,1.13,.865,.072,graphite,'Oven',.005)
  box(k,-1.19,-.487,.563,.98,.531,.045,ink,'Door',.005)
  flat(k,-1.19,-.25,.614,.92,.046,.063,milk)
  for(const i of [-1,1])cyl(k,-1.19+i*.418,-.073,.568,.058,.048,milk).rotation.x=Math.PI/2
  flat(k,-1.19,-.079,.556,.26,.062,.012,ink)
  // Basin & swan neck
  slab(k,1.80,.149,.072,1.054,.013,.656,.09,ink)
  slab(k,1.80,.157,.072,.986,.010,.59,.078,pewter)
  cyl(k,1.80,.165,.072,.066,.011,graphite)
  const curve=new T.CatmullRomCurve3([[0,0,0],[0,.48,0],[0,.66,.11],[0,.66,.298],[0,.53,.406]].map(a=>new T.Vector3(...a)))
  const tap=new T.Mesh(new T.TubeGeometry(curve,32,.03,12,false),new T.MeshBasicMaterial({color:ink}))
  tap.position.set(1.8,.145,-.334);k.add(tap)
  cyl(k,2.02,.215,-.315,.044,.13,ink);flat(k,2.02,.30,-.275,.044,.03,.15,ink)
  limits.push([.15,4.95,7.89,8.98,.145],[4.95,6.16,7.89,8.98,2.595])
  // Bare horizontal suspension light.
  for (const x of [-.91,2.12]) cyl(k,x,2.715,1.46,.009,1.47,ink)
  box(k,.60,1.95,1.46,3.737,.077,.108,graphite,'Linear pendant',.006)
  flat(k,.60,1.91,1.46,3.674,.014,.078,white)
}
function decor(p,limits){
  // Asymmetric mobile: two pale luminous orbs suspended over the end of the lounge.
  const mobile=group(p,'Orb mobile',-4.55,0,5.876)
  for (const [x,y,z,r] of [[.15,2.19,.2,.315],[-.53,2.53,.406,.218]]){
    cyl(mobile,x,(3.45+y)*.5,z,.008,3.45-y,ink)
    cyl(mobile,x,y+r,z,.066,.138,ink)
    ball(mobile,x,y,z,r,r,r,white)
    for(let j=0;j<3;j++)ring(mobile,x,y,z,r,.007).rotation.set(Math.PI/2*j,0,j==2?Math.PI/2:0)
  }
  const art=group(p,'Diptych • Ebb and Flow',6.455,1.03,3.41)
  art.rotation.y=-Math.PI/2
  for (const [x,j] of [[-1.05,0],[1.05,1]]){
    box(art,x,0,0,1.858,2.489,.064,ink,'Print frame')
    panel(art,x,0,.034,1.797,2.424,paint(880,1200,q=>{
      q.fillStyle='#fffaf0';q.fillRect(0,0,880,1200)
      q.beginPath();q.rect(67,72,746,1056);q.clip()
      q.fillStyle=j?'#262629':'#e0dbd0';q.fillRect(67,72,746,1056)
      q.fillStyle=j?'#f5f0e5':'#242427'
      q.beginPath();q.arc(j?311:587,j?670:432,208,0,2*Math.PI);q.fill()
      q.strokeStyle=j?'#999690':'#faf5ea';q.lineWidth=4
      for(let k=0;k<28;k++){
        q.beginPath();q.moveTo(-5,j?382+k*22:1110-k*13)
        q.bezierCurveTo(381,582+k*19,513,121-k*7,912,735+k*16);q.stroke()
      }
    }),'Screenprint')
  }
  // A restrained paper palm, with a folded centre rib.
  const palm=group(p,'Paper palm',-5.46,0,-.60)
  shadow(palm,.05,floorY+.005,.098,.98,.998,.14)
  cyl(palm,0,-.814,0,.412,.732,ink)
  cyl(palm,0,-.814,0,.417,.706,shade)
  cyl(palm,0,-.448,0,.378,.015,chalk)
  cyl(palm,0,-.445,0,.33,.022,graphite)
  limits.push([-5.87,-5.05,-1.01,-.19,-.45])
  for(let i=0;i<13;i++){
    const a=i*2.39996, L=.78+.28*Math.sin(i*5), H=1.3+i*.116, W=.186+.043*Math.cos(i*4)
    const sprig=group(palm,'Frond')
    sprig.rotation.y=a
    const start=[0,-.43,0], joint=[L*.28,-.44+H*.50,0], end=[L,H-.58,0]
    if(i<3) end[1]-=.26
    rod(sprig,start,joint,.012,ink)
    const rib=v=>[joint[0]+(end[0]-joint[0])*v,joint[1]+(end[1]-joint[1])*v+.224*Math.sin(v*Math.PI),0]
    for(const s of [-1,1]){
      const edge=v=>{const [x,y]=rib(v),d=Math.sin(Math.PI*v);return[x,y-.085*d,d*W*s]}
      let pts=[]
      for(let j=0;j<9;j++){
        const v=j/9,u=v+1/9, a=rib(v),b=rib(u),c=edge(u),d=edge(v)
        pts.push(...a,...b,...c,...a,...c,...d)
        rod(sprig,c,d,.006,ink)
        if(s===1)rod(sprig,a,b,.007,ink)
      }
      const g=new T.BufferGeometry()
      g.setAttribute('position',new T.Float32BufferAttribute(pts,3))
      g.setAttribute("uv", new T.Float32BufferAttribute(new Float32Array(pts.length*2/3),2))
      g.computeVertexNormals()
      sprig.add(new T.Mesh(g,new T.MeshBasicMaterial({color:s===1?(i%3?0xb3afa6:0x505052):0xe7e1d5,side:T.DoubleSide})))
    }
  }
}
