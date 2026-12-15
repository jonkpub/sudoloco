import {paint} from '../kit.js'
const cream='#f3dcae',blue='#9dc8d5',dark='#211b17'
function type(q,s,x,y,size,w,color=cream,bold=600,rot=0,italic=false){
 q.save();q.translate(x,y);q.rotate(rot)
 q.font=(italic?'italic ':'')+bold+' '+size+'px Arial';q.textAlign='center';q.textBaseline='middle'
 q.scale(w/q.measureText(s).width,1);q.fillStyle=color;q.fillText(s,0,0);q.restore()
}
export const border=()=>paint(1440,920,q=>{
 q.scale(4,4);q.strokeStyle='#f1d594';q.lineWidth=.9;q.beginPath();q.roundRect(7,7,346,216,18);q.stroke()
 type(q,'CASIO',97,24,19,78,cream,900)
 type(q,'◀ ILLUMINATOR ▶',226,24,15,159,'#fff9e9',800,0,true)
 type(q,'Multi Lingual',131,209,13,95,blue)
 type(q,'DATA BANK',244,209,14,108,blue,900,0,true)
 for(let [s,x,y,r] of [['▪ ADJUST',27,70,1],['MODE  ▶',27,169,1],['LIGHT  ▪',332,65,-1],['▶  AC',332,170,-1]])type(q,s,x,y,11,51,cream,650,r*Math.PI/2)
},true)
function digit(q,c,x,y,w,h){
 const on=['abcdef','bc','abdeg','abcdg','bcfg','acdfg','acdefg','abc','abcdefg','abcdfg'][+c]||'g'
 q.save();q.translate(x,y);q.scale(w/25,h/45);q.transform(1,0,-.06,1,2,0)
 for(const [id,X,Y,angle] of [['a',12,2,0],['g',12,22,0],['d',12,42,0],['f',3,12,1],['b',21,12,1],['e',3,32,1],['c',21,32,1]]){
  q.save();q.translate(X,Y);q.rotate(angle*Math.PI/2);q.beginPath()
  for(let [u,v] of [[-9,0],[-6,-2.5],[6,-2.5],[9,0],[6,2.5],[-6,2.5]])q.lineTo(u,v)
  q.fillStyle=on.includes(id)?dark:'#4937170c';q.fill();q.restore()
 }
 q.restore()
}
export function lcd(){
 return paint(1300,750,q=>{
 q.scale(5,5)
 const g=q.createLinearGradient(0,0,24,150)
 for(const [i,c] of [[0,'#a78f66'],[.16,'#d4bf91'],[.61,'#dbc899'],[1,'#ecdcaf']])g.addColorStop(i,c)
 q.fillStyle=g;q.fillRect(0,0,260,150)
 q.fillStyle=dark
 const dots=[[31,16,30,1,31],[17,17,17,17,31],[17,25,21,19,17]]
 dots.forEach((a,i)=>a.forEach((n,j)=>{for(let k=0;k<5;k++)if(n&(16>>k))q.fillRect(28+i*30+k*5,14+j*5,4,4)}))
 for(let y of [14,27,45])q.fillRect(128,y,132,1)
 q.fillRect(128,0,1,46);q.fillRect(0,45,130,1)
 for(let [s,x,y,w] of [['LT    3SEC',201,8,79],['SNZ    MUTE    SIG',194,21,114],['AL-1 AL-2 AL-3 AL-4 AL-5',194,36,125],['P',17,54,8]])type(q,s,x,y,9,w,dark)
 for(let [s,x,y,step,w,h] of [['10',19,60,31,26,47],['58',99,60,31,26,47],['50',191,60,31,26,47],['20 13',14,119,21,18,28],['6-30',169,119,21,18,28]])
  for(let i=0;i<s.length;i++)if(s[i]!==' ')digit(q,s[i],x+i*step,y,w,h)
 for(let y of [72,94]){q.beginPath();q.arc(80,y,4,0,7);q.fillStyle=dark;q.fill()}
 })
}
export const legends=['Divide','Multiply','Minus','Plus','7','8','9','0','4','5','6','Space','1','2','3','Equals']
export function keyArt(i){
 return paint(400,222,q=>{
 let s=['÷','×','−','+','7','8','9','0','4','5','6','SPACE','1','2','3','=  PM'][i]
 type(q,s,200,i<4?150:117,i===11?63:i===15?75:99,i===11?300:i===15?236:88,i===11?'#fffcf2':cream,i===11?700:400)
 if(i===0||i===3)type(q,i?'TEL/FWD▶':'◀REV/TIME',200,53,47,310,blue)
 },true)
}
export function stamp(s,fg=dark){return paint(768,160,q=>type(q,s,384,80,108,676,fg,800),true)}
