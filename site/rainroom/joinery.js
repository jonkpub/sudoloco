import {T,group,ball,box,flat,slab,cyl,rod,ink,milk,shadow,paint,panel,top} from './kit.js'
import {wood,rim,vessel} from './spirits.js'
const sumi=0x302f2c,ash=0xe1d3bc
function grain(){
 return paint(512,256,(q,w,h)=>{
  q.fillStyle='#d9cbb5';q.fillRect(0,0,w,h)
  for(let i=0;i<82;i++){
   const a=i*73.313,b=Math.sin(a)*9
   q.beginPath();q.moveTo(0,i*3.22);q.bezierCurveTo(132,i*3.22+b,296,i*3.22-b,512,i*3.22)
   q.strokeStyle=i%4?'#80704e26':'#fff7ed70';q.lineWidth=i%3*.4+.3;q.stroke()
  }
 })
}
function yunomi(p,x,y,z){
 const u=group(p,'Yunomi',x,y,z)
 vessel(u,[[0,.052],[.014,.052],[.04,.081],[.137,.09],[.137,.08],[.039,.069],[.034,0]],milk,'Stoneware')
 rim(u,.137,.085,.006,ink);rim(u,.018,.057,.004,sumi)
 cyl(u,0,.113,0,.079,.002,0x81724e)
 for(let a of [.049,.059])rim(u,a,.081,.003,sumi)
}
function kettle(parent,x,y,z){
 const p=group(parent,'Cast iron kyusu',x,y,z)
 vessel(p,[[0,.105],[.027,.152],[.104,.193],[.177,.157],[.204,.107]],sumi,'Iron')
 for(let i=0;i<4;i++)rim(p,.081+i*.017,.19-Math.abs(i-1)*.005,.003,ink)
 cyl(p,0,.212,0,.119,.016,ink)
 ball(p,0,.235,0,.038,.028,.038,sumi)
 rod(p,[.12,.11,0],[.262,.206,0],.035,sumi)
 rod(p,[0,.131,.13],[0,.185,.354],.04,ink)
}
export function refine(root){
 const l=root.getObjectByName('Lounge'),k=root.getObjectByName('Gallery kitchen')
 const paper=group(l,'Shoji wall',-1.047,0,0)
 for(let i=-2;i<=2;i++){
 let x=i*1.14
 box(paper,0,.822,x,.038,3.96,1.126,0xfff5de,'Washi',.008)
 for(let j=0;j<3;j++)flat(paper,.032,.826,x-.56+j*.38,.034,3.955,.022,wood)
 for(let j=0;j<8;j++)flat(paper,.033,-1.05+.531*j,x,.036,.019,1.124,0xb6a791)
 flat(paper,.043,.821,x-.563,.049,3.967,.041,sumi)
 }
 flat(paper,.044,2.793,0,.052,.061,5.72,sumi)
 top(l,0,-.399,0,.01,.01,milk)
 flat(l,.832,-.833,0,.022,.085,4.36,wood)
 const tea=group(l,'Tea setting',2.104,-.531,-.55)
 slab(tea,0,.014,0,.79,.028,.93,.062,ink)
 slab(tea,0,.029,0,.751,.009,.895,.05,wood)
 kettle(tea,-.078,.035,-.134);yunomi(tea,.185,.035,.185);yunomi(tea,-.106,.035,.247)
 // Ribbed washi shade and dark timber tripod.
 const lamp=group(l,'Standing lantern',.46,-1.18,-2.778)
 for(let i=0;i<3;i++)rod(lamp,[Math.sin(i*2.094)*.31,0,Math.cos(i*2.094)*.31],[0,.92,0],.016,ink)
 ball(lamp,0,1.184,0,.35,.55,.35,0xfff4d0).userData.circuit='Lounge'
 for(let j=-10;j<=10;j++)rim(lamp,1.184+j*.052,.35*Math.sqrt(1-(j*.052/.55)**2),.004,j%4?0xc7b490:ink)
 cyl(lamp,0,1.731,0,.087,.02,ink)
 const oak=grain()
 for(let i=0;i<4;i++)panel(k,i*1.19-1.19,.737,-.448,1.181,1.113,oak,'Hinoki splashback')
 for(let i=0;i<21;i++)flat(k,-2.92+i*.053,1.352,.519,.024,2.365,.018,wood)
 flat(k,-2.38,.151,.523,1.18,.043,.026,sumi)
 const island=group(k,'Breakfast counter',.55,0,2.28)
 shadow(island,.03,-1.175,.08,3.93,1.36)
 box(island,0,.089,0,3.78,.121,1.29,milk,'Quartz worktop',.01)
 box(island,0,-.545,-.18,3.46,1.137,.793,wood,'Tambour',.009)
 flat(island,0,-1.12,-.18,3.27,.12,.7,ink)
 for(let i=0;i<56;i++)flat(island,-1.69+i*.0614,-.546,.231,.024,1.107,.033,0x97866f)
 for(let x of [-.851,.851]){
 let stool=group(island,'Bar stool',x,-1.18,.98)
 for(let i of [-1,1])for(let j of [-1,1])rod(stool,[i*.244,0,j*.221],[i*.178,.795,j*.15],.025,ink)
 for(let s of [-1,1])rod(stool,[-.22,.291,s*.195],[.22,.291,s*.195],.015,sumi)
 slab(stool,0,.816,0,.63,.08,.499,.13,ink)
 slab(stool,0,.852,0,.607,.049,.477,.118,ash)
 }
 const vase=group(island,'Single branch',-1.34,.152,.027)
 vessel(vase,[[0,.08],[.044,.148],[.19,.156],[.34,.066],[.43,.061]],sumi,'Ceramic')
 rim(vase,.43,.06,.008,ink)
 const branch=[[0,.394,0],[.024,.676,0],[.177,.918,.01],[.43,1.057,.02],[.68,1.28,.05]]
 for(let i=1;i<branch.length;i++)rod(vase,branch[i-1],branch[i],.012,ink)
 for(let i=1;i<=4;i++){
 let [x,y,z]=branch[i],d=i%2?1:-1
 rod(vase,[x,y,z],[x+.19*d,y+.19,z],.007,sumi)
 for(let j=0;j<3;j++)ball(vase,x+d*(.07+j*.069),y+.068+j*.068,z,.082,.022,.038,0x68695c).rotation.z=d*(j%2?-.2:.93)
 }
}
