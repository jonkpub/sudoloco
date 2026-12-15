// Seconds, eye (Y up), pitch, yaw, vertical field of view. Cuts on shot boundaries.
export const shots=[
[0,5,[0,1.48,4.95,-.113,0,42],[.24,1.44,4.56,-.108,.052,42]],
[5,8,[1.45,1.78,4.27,-.26,.34,42],[2.02,1.86,3.9,-.30,.458,42]],
[8,9.8,[.95,1.28,1.04,-.13,2.10,62],[.05,1.35,1.62,-.14,2.16,62]],
[9.8,11.5,[-.52,1.45,1.52,-.14,-2.65,60],[-.82,1.42,1.81,-.14,-2.65,60]],
[11.5,17.6,[.34,1.48,-1.52,-.02,.05,56],[0,1.48,-2.12,-1.07,0,56]],
[17.6,20,[-.66,1.5,4.5,-.12,-.14,42],[0,1.48,4.95,-.113,0,42]]
]
const ease=u=>u*u*(3-2*u)
export function poseAt(t){
 let [a,b,start,end]=shots.find(s=>t<s[1])||shots.at(-1)
 let u=ease(Math.min(1,(t-a)/(a===11.5?4.1:b-a)))
 let v=start.map((n,i)=>n+(end[i]-n)*u)
 let closed=ease(Math.max(0,Math.min(1,(t-5.28)/1.24)))*ease(Math.max(0,Math.min(1,(10-t)/1.22)))
 return [...v.slice(0,5),-1.69*(1-closed),v[5],t]
}
