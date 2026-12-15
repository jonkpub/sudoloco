import {group,flat,panel,paint,ink,mat} from './kit.js'
// Outlines from Google's multicolor wordmark.
// https://upload.wikimedia.org/wikipedia/commons/2/2f/Google_2015_logo.svg
const letters=[
  [
    "#EA4335",
    "M115.75 47.18c0 12.77-9.99 22.18-22.25 22.18s-22.25-9.41-22.25-22.18C71.25 34.32 81.24 25 93.5 25s22.25 9.32 22.25 22.18zm-9.74 0c0-7.98-5.79-13.44-12.51-13.44S80.99 39.2 80.99 47.18c0 7.9 5.79 13.44 12.51 13.44s12.51-5.55 12.51-13.44z"
  ],
  [
    "#FBBC05",
    "M163.75 47.18c0 12.77-9.99 22.18-22.25 22.18s-22.25-9.41-22.25-22.18c0-12.85 9.99-22.18 22.25-22.18s22.25 9.32 22.25 22.18zm-9.74 0c0-7.98-5.79-13.44-12.51-13.44s-12.51 5.46-12.51 13.44c0 7.9 5.79 13.44 12.51 13.44s12.51-5.55 12.51-13.44z"
  ],
  [
    "#4285F4",
    "M209.75 26.34v39.82c0 16.38-9.66 23.07-21.08 23.07-10.75 0-17.22-7.19-19.66-13.07l8.48-3.53c1.51 3.61 5.21 7.87 11.17 7.87 7.31 0 11.84-4.51 11.84-13v-3.19h-.34c-2.18 2.69-6.38 5.04-11.68 5.04-11.09 0-21.25-9.66-21.25-22.09 0-12.52 10.16-22.26 21.25-22.26 5.29 0 9.49 2.35 11.68 4.96h.34v-3.61h9.25zm-8.56 20.92c0-7.81-5.21-13.52-11.84-13.52-6.72 0-12.35 5.71-12.35 13.52 0 7.73 5.63 13.36 12.35 13.36 6.63 0 11.84-5.63 11.84-13.36z"
  ],
  [
    "#34A853",
    "M225 3v65h-9.5V3h9.5z"
  ],
  [
    "#EA4335",
    "M262.02 54.48l7.56 5.04c-2.44 3.61-8.32 9.83-18.48 9.83-12.6 0-22.01-9.74-22.01-22.18 0-13.19 9.49-22.18 20.92-22.18 11.51 0 17.14 9.16 18.98 14.11l1.01 2.52-29.65 12.28c2.27 4.45 5.8 6.72 10.75 6.72 4.96 0 8.4-2.44 10.92-6.14zm-23.27-7.98l19.82-8.23c-1.09-2.77-4.37-4.7-8.23-4.7-4.95 0-11.84 4.37-11.59 12.93z"
  ],
  [
    "#4285F4",
    "M35.29 41.41V32H67c.31 1.64.47 3.58.47 5.68 0 7.06-1.93 15.79-8.15 22.01-6.05 6.3-13.78 9.66-24.02 9.66C16.32 69.35.36 53.89.36 34.91.36 15.93 16.32.47 35.3.47c10.5 0 17.98 4.12 23.6 9.49l-6.64 6.64c-4.03-3.78-9.49-6.72-16.97-6.72-13.86 0-24.7 11.17-24.7 25.03 0 13.86 10.84 25.03 24.7 25.03 8.99 0 14.11-3.61 17.39-6.89 2.66-2.66 4.41-6.46 5.1-11.65l-22.49.01z"
  ]
]
const neon={'#EA4335':'#ee9694','#FBBC05':'#e4cb8b','#4285F4':'#88b8f1','#34A853':'#82cab1'}
function marquee(){
 return paint(1480,524,(q,w,h)=>{
  const g=q.createLinearGradient(0,0,w,h)
  g.addColorStop(0,'#141619');g.addColorStop(.49,'#27292c');g.addColorStop(1,'#17191d')
  q.fillStyle=g;q.fillRect(0,0,w,h)
  q.translate(60,32);q.scale(5,5)
  for(const [key,svg] of letters){
   q.fillStyle=neon[key];q.shadowColor=key
   const glyph=new Path2D(svg)
   for(const radius of [61,17,5]){q.shadowBlur=radius;q.fill(glyph)}
  }
 })
}
export function google(city,maps){
 const tower=group(city,'Google Tower',16,0,-29)
 tower.rotation.y=-.45
 const deck=(x,y,w,d)=>{
  flat(tower,x,y,0,w,.13,d,ink,'Terrace')
  flat(tower,x,y+.018,0,w-.024,.045,d+.021,0x89898a)
  flat(tower,x,y+.016,0,w+.028,.035,d-.024,0x5d5d61)
 }
 const glass=(x,y,w,d,h,k)=>{
  flat(tower,x,y,0,w,h,d,[maps[2],maps[1],mat(0x535356),mat(ink),maps[k],maps[0]],'Glazed offices')
  for(const side of [-1,1])flat(tower,x+side*(w/2-.015),y,d/2,.065,h,.071,ink)
 }
 // Progressively recessed north and south loggias. Slab edges continue around
 // the ends for the oblique approach along the street.
 glass(0,-6.6,5.93,3.91,10.8,4)
 for(let i=0;i<3;i++){
  const y=-1.2+i*3.2,x=-.11-.048*i,w=5.62-i*.19,d=3.77-i*.22
  deck(x*.25,y,w+.32,d+.18)
  glass(x,y+1.6,w,d,3.2,i*3+1)
  for(let level=1;level<4;level++)flat(tower,x,y+.8*level,0,w+.055,.067,d+.086,ink)
 }
 deck(-.04,8.37,5.77,3.58)
 flat(tower,-.04,9.55,0,5.69,2.24,3.44,ink,'Sign frame')
 panel(tower,-.04,9.59,1.735,5.55,1.965,marquee(),'Google • neon')
 deck(-.04,10.72,5.83,3.58)
 flat(tower,-.64,10.93,-.12,4.13,.38,2.33,0x414347)
 for(let i=0;i<9;i++)flat(tower,-2.39+.42*i,10.93,1.055,.23,.21,.04,i%3?0x828385:ink)
 deck(-.64,11.15,4.32,2.78)
 flat(tower,-1.46,11.30,-.22,2.13,.2,1.88,0x1c1d20)
 return tower
}
