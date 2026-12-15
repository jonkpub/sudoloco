// Local coordinates in the projection. The portrait and expression ribbons
// share this surface so eyelids and lips stay registered through head pitch.
const bell=(x,y)=>Math.exp(-x*x-y*y)
export function relief(x,y){
 const a=Math.abs(x)
 const dome=Math.sqrt(Math.max(0,1-(x/1.32)**2-((y-.46)/1.57)**2))
 const jaw=Math.sqrt(Math.max(0,1-(x/1.24)**2-((y+.49)/1.75)**2))
 const mix=Math.min(1,Math.max(0,.55-y*.95))
 let z=(1-mix)*1.24*dome+mix*1.28*jaw
 z+=.125*bell((a-.56)/.48,(y-.44)/.18) // supraorbital ridge
 z-=.10*bell((a-.55)/.3,(y-.13)/.16)
 z+=.16*bell((a-.69)/.31,(y+.29)/.29)
 z+=.22*bell(x/.155,(y+.12)/.51)+.31*bell(x/.2,(y+.48)/.16)
 z+=.13*bell((a-.205)/.1,(y+.51)/.085)
 z+=.18*bell(x/.54,(y+.94)/.32)
 // Roll the beard under the chin, tapering toward both ears.
 const chin=1.45*Math.sqrt(Math.max(.012,1-(x/1.19)**2-((y+1.29)/.91)**2))
 const f=Math.max(0,Math.min(1,(-y-.82)/.6))
 z+=(chin-z)*f*f*(3-2*f)
 return z
}
