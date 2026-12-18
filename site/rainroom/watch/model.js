import {T,group,slab,top,cyl,add} from '../kit.js'
import {border,lcd,legends,keyArt,stamp} from './face.js'
const ink=0x18130f, gold=0xefbd57, light=0xffe29b,flash=0xffefc4,bronze=0xb57830,shade=0x875120,coal=0x161414
const white=0xfffbeb
function block(p,n,y,w,h,d,r,c,x=0,z=0){return slab(p,x,y,z,w,h,d,r,c,n)}
function pin(p,n,x,y,z,r,h,c){const v=cyl(p,x,y,z,r,h,c,n);v.rotation.z=Math.PI/2;return v}
function edge(p,n,y,w,d,r,h=1){
 block(p,n+' outline',y,w,h,d,r,ink)
 block(p,n+' edge',y+.16,w-.44,h,d-.44,r-.22,bronze)
 block(p,n+' bevel',y+.31,w-.82,h,d-.82,r-.41,flash)
 block(p,n+' face',y+.45,w-1.34,h,d-1.34,r-.67,gold)
}
function head(parent){
 const h=group(parent,'Case')
 block(h,'Back gasket',21.55,32.8,1.5,45,3.8,ink)
 block(h,'Lower lip',22.6,34,1.1,46,3.5,bronze)
 block(h,'Case outline',25.2,35.1,4.7,46.8,3.25,ink)
 block(h,'Gold midcase',25.3,35.25,3.85,46.35,3.3,gold)
 block(h,'Polished shoulder',26.69,35.32,.39,46.38,3.33,light)
 block(h,'Undercut',23.65,35.29,.61,46.38,3.33,bronze)
 for(const side of [-1,1]){
  for(let i=0;i<2;i++){
   const z=i?-6.7:-16.45,p=group(h,'Pusher_'+(side<0?['Adjust','Mode']:['Light','AC'])[i],side*17.6,25.5,z)
   p.rotation.z=-side*Math.PI/2
   if(side===-1&&!i){
    cyl(p,0,0,0,1.68,.72,ink,'Collar');cyl(p,0,.55,0,1.3,1,bronze,'Stem');cyl(p,0,1,0,1.23,.33,light,'Button')
   }else{
    block(p,'Socket',0,3.62,.65,5.02,.65,ink)
    block(p,'Pusher',.55,3.22,1.24,4.6,.6,bronze)
    block(p,'Black rim',1.03,3.25,.3,4.64,.62,ink)
    block(p,'Crown',1.14,2.95,.33,4.34,.52,light)
    block(p,'Pad',1.33,2.61,.12,3.94,.43,gold)
   }
  }
  for(const end of [-1,1]){
   const z=end*22.7
   pin(h,'Lug',side*14.4,24,z,2.05,3.45,ink)
   pin(h,'Outer lug',side*14.57,24,z,1.85,3.45,gold)
   pin(h,'Bar end',side*16.35,24,z,.84,.26,shade)
   pin(h,'Pin',side*16.48,24,z,.51,.15,light)
  }
 }
 const face=group(h,'Illuminator',0,0,-11.7)
 edge(face,'Bezel',27.8,34.8,24.1,2.9,1.5)
 block(face,'Inner chamfer',29,31.5,.32,20.9,2,bronze)
 block(face,'Crystal seal',29.18,30.86,.21,20.4,1.8,coal)
 top(face,0,29.31,0,30.5,19.97,border(),'Dial print')
 block(face,'LCD shadow',29.34,23.15,.19,13.9,.69,0x4c3422)
 block(face,'LCD gasket',29.45,22.8,.12,13.51,.5,ink)
 const display=lcd();display.name='Casio_LCD'
 top(face,0,29.53,0,22.35,12.96,display,'Screen_Watch')
 const deck=group(h,'Calculator',0,0,11.84)
 edge(deck,'Key surround',27.68,34.45,23.3,2.96,1.5)
 block(deck,'Key seat',28.93,31.4,.29,19.72,1.66,shade)
 block(deck,'Membrane',29.08,30.79,.31,19.24,1.48,ink)
 block(deck,'Grid',29.26,28.84,.14,16.72,.66,0xb59c76)
 legends.forEach((s,i)=>{
  const k=group(deck,'Calc_'+s,(i%4-1.5)*7.18,29.35,(Math.floor(i/4)-1.5)*4.14)
  k.userData.travel_mm=.32
  block(k,'Keycap',.15,7.07,.64,4.034,.19,coal)
  top(k,0,.481,0,7.05,4.02,keyArt(i),'Mark_'+s)
 })
 const spine=group(h,'Divider',0,27.9,.26)
 block(spine,'Gilt ridge',0,33.4,1.76,1.44,.55,bronze)
 block(spine,'Glint',.84,33,.23,.57,.23,light)
 const back=group(h,'Caseback',0,20.83,0);back.rotation.x=Math.PI
 block(back,'Brushed plate',0,31.5,.52,43.8,3,0xb4a592)
 block(back,'Inset',.26,28.5,.16,35,2,0x837465)
 block(back,'Steel',.36,28,.12,34.45,1.9,0xd6cbbb)
 top(back,0,.44,-5,15,3.25,stamp('CASIO'),'Maker')
 top(back,0,.44,0,19,2.1,stamp('DATA BANK'),'Series')
 top(back,0,.44,5,21,1.6,stamp('STAINLESS STEEL BACK'),'Engraving')
 for(const x of [-12,12])for(const z of [-18.8,18.8]){
  cyl(back,x,.34,z,1.25,.23,ink,'Screw seat');cyl(back,x,.48,z,1.02,.17,0xe2d7c3,'Screw')
  block(back,'Slot',.57,1.48,.03,.25,.09,ink,x,z)
  block(back,'Slot',.57,.25,.03,1.48,.09,ink,x,z)
 }
}
function bracelet(root){
 const band=group(root,'Bracelet')
 for(const s of [-1,1]){
  const half=group(band,s>0?'Six oclock':'Twelve oclock')
  if(s<0)half.rotation.y=Math.PI
  // Centerline in the plane normal to the wrist.
  const path=new T.CatmullRomCurve3([[22.6,24],[27,21.9],[31.6,16.3],[34.4,8],[35,0],[32.2,-10.1],[25,-17.4],[14,-21.35],[0,-22.7]].map(([z,y])=>new T.Vector3(0,y,z)))
  const count=21
  for(let i=0;i<count;i++){
   const a=path.getPointAt(i/count),b=path.getPointAt((i+1)/count),m=a.clone().lerp(b,.5),d=a.distanceTo(b)
   const g=group(half,'Link_'+(s>0?'B':'A')+String(i+1).padStart(2,'0'),...m)
   g.rotation.x=Math.atan2(a.y-b.y,b.z-a.z)
   const w=18.1+8.1*Math.pow(Math.max(0,1-i/8),1.52)
   block(g,'Joint',0,w,2.14,d+.14,.36,ink)
   block(g,'Fold',0,w+.11,1.58,d-.32,.3,bronze)
   block(g,'Liner',-1,w-.64,.49,d-.38,.25,0xc08d40)
   const c=[gold,0xe9b551,0xf3c567,0xe9b551][i%4]
   block(g,'Brushed gold',.94,w-.48,.57,d-.37,.25,c)
   block(g,'Polished strip',1.231,w-.86,.01,.39,.1,i%4===2?flash:light,0,-d/2+.56)
   block(g,'Return edge',1.231,w-.88,.01,.24,.08,0xd0973c,0,d/2-.34)
   block(g,'Edge catch',1.24,w-.9,.04,.16,.065,light,0,-d/2+.37)
   for(const side of [-1,1]){
    if(i>=5){
     block(g,'Side seam',1.257,.29,.044,d-.38,.07,ink,side*(w/2-3.2))
     block(g,'Rail',1.259,.25,.04,d-.58,.08,light,side*(w/2-2.9))
    }
    pin(g,'Rivet',side*(w/2+.09),0,0,.63,.12,ink)
    pin(g,'Pin head',side*(w/2+.17),0,0,.39,.14,light)
   }
  }
  pin(half,'Spring bar',0,24,22.7,1.4,27,bronze)
 }
 const c=group(band,'Folding clasp',0,-23.8,0);c.rotation.x=Math.PI
 edge(c,'Buckle',0,20.6,15.8,1.44,1.42)
 for(const x of [-1,1]){
  block(c,'Cheek',-1,1.07,3.4,14.2,.37,bronze,x*9.68)
  pin(c,'Hinge',x*10,-.6,5.91,1,.77,ink)
  pin(c,'Hinge pin',x*10.44,-.6,5.91,.65,.35,gold)
 }
 top(c,0,1.2,0,11.3,2.5,stamp('CASIO',shade),'Buckle mark')
 block(c,'Latch',1.22,12.5,.28,1.3,.4,shade,0,-6.11)
 block(c,'Latch lip',1.41,12,.16,.78,.3,light,0,-6.18)
}
export function watch(){
 const root=new T.Group();root.name='WristMount'
 const mm=group(root,'Gold Data Bank');mm.scale.setScalar(.001)
 head(mm);bracelet(mm)
 return root
}
