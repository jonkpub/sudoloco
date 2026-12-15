import {T,paint,top} from '../kit.js'
export function lamp(root){
 const screen=root.getObjectByName('Screen_Watch'),day=screen.material
 const colors=new Map()
 root.traverse(o=>{if(o.isMesh)colors.set(o.material,o.material.color.clone())})
 const lit=paint(1300,750,(q,w,h)=>{
  q.drawImage(day.map.image,0,0)
  const image=q.getImageData(0,0,w,h),a=image.data
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   let i=(y*w+x)*4,k=Math.max(0,Math.min(1,(a[i+1]-27)/165))
   const edge=Math.min(x,w-1-x,y,h-1-y)
   k*=.92+.09*Math.exp(-edge/40)+.07*Math.cos((x/w-.5)*Math.PI)
   a[i]=3+94*k;a[i+1]=24+232*k;a[i+2]=26+205*k
  }
  q.putImageData(image,0,0)
 })
 lit.name='Illuminator'
 const glow=paint(1024,800,(q,w,h)=>{
  const img=q.createImageData(w,h),a=img.data
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const dx=Math.max(0,Math.abs(x/w-.5)*46-10.98),dy=Math.max(0,Math.abs(y/h-.5)*36-6.31),d=Math.hypot(dx,dy)
   const i=(y*w+x)*4
   a[i]=53;a[i+1]=255;a[i+2]=212
   a[i+3]=255*(.27*Math.exp(-d/.78)+.144*Math.exp(-d/3.7))*Math.min(1,(11.5-d)/2)
  }
  q.putImageData(img,0,0)
 },true)
 glow.name='Crystal spill'
 const halo=top(screen.parent,0,29.63,0,46,36,glow,'Afterglow')
 halo.renderOrder=3
 function set(night,on){
  for(const [m,c] of colors)m.color.copy(c).multiplyScalar(night?.056:1)
  screen.material=on?lit:day
  halo.visible=on
  glow.opacity=night?1:.32
 }
 return {set,halo,lit,glow}
}
