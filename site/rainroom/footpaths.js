// Distances are measured along closed paths. Rounded corners are tangent
// to the straightaways, including the join at the beginning of each lap.
function circuit(start,segments){
 let [x,z,a]=start,length=0
 const pieces=[]
 for(const [d,angle=0] of segments){
  const from=length,x0=x,z0=z,a0=a
  function at(s){
   const h=a0+angle*s/d
   if(!angle)return [x0+s*Math.cos(h),z0+s*Math.sin(h),-h]
   const r=d/angle
   return [x0+r*(Math.sin(h)-Math.sin(a0)),z0+r*(Math.cos(a0)-Math.cos(h)),-h]
  }
  length+=d
  pieces.push({from,end:length,at})
  const end=at(d)
  x=end[0];z=end[1];a=-end[2]
 }
 if(Math.hypot(x-start[0],z-start[1])>1e-6)throw Error('Open sidewalk')
 return {length,at(distance){
  const s=((distance%length)+length)%length
  const part=pieces.find(p=>s<=p.end)??pieces.at(-1)
  return part.at(s-part.from)
 }}
}

const pi=Math.PI
const bend=(radius,angle)=>[radius*Math.abs(angle),angle]
// The inner and outer pavements meet around the back of each shop corner.
const end=[bend(.72,-pi/2),[3.22],bend(.235,-pi),[3.22],bend(.25,pi/2)]
const west=[bend(.25,pi/2),[3.22],bend(.235,-pi),[3.22],bend(.72,-pi/2)]
const shop=circuit([-11.92,-9.375,0],[[23.84],...end,[23.84],...west])
const east=circuit([18.08,-9.845,0],[[10.3],bend(.235,pi),[10.3],...end.map(([d,a])=>[d,-a||0])])
const south=circuit([-18,-2.64,0],[[36],bend(.19,-pi),[36],bend(.19,-pi)])
export const paths={shop,east,south}
export const residents=[
 // ID, path, initial distance, speed, umbrella colour
 [5,shop,1.3,.755,0x953c46],[11,shop,5.6,.755],[4,shop,9.05,.755],
 [6,shop,14,.755,0x303e55],[1,shop,18.65,.755],[9,shop,22.8,.755,0xcdc3aa],
 [12,shop,33.4,.755],[3,shop,39,.755],[13,shop,45.5,.755,0x191923],[2,shop,51.65,.755],
 [10,east,3.2,.74,0x566770],[14,east,18.5,.74],
 [7,south,8.1,1.47],[8,east,8.25,.74]
]

// Passers-by briefly quicken their pace as the exchange breaks out.
// Distance remains continuous and monotone, including across midnight.
export function routeAt(id,path,offset,speed,t){
 const d=offset+speed*t+.033*Math.sin(t*1.6+id)
 const [x]=path.at(d)
 const u=(t+10)%10
 const rush=path===shop?Math.exp(-(((x-6)/3.4)**2)):0
 const smooth=x=>(x=Math.max(0,Math.min(1,x)),x*x*(3-2*x))
 const s=d+rush*.61*(smooth((u-1.32)/1.09)-smooth((u-3.6)/5.8))
 return [...path.at(s),s]
}
