import {T} from './kit.js'

// Keep a private depth buffer for the figure. Rain, towers and the railway
// never write here, so the normal scene depth and the glass stay independent.
const maskScene=new T.Scene()
const target=new T.WebGLRenderTarget(1,1,{depthTexture:new T.DepthTexture(1,1,T.UnsignedIntType)})
const size=new T.Vector2(),planes=new T.Vector2()
const proxies=[]
export function registerFigure(root){
 const seen=new Set()
 root.traverse(o=>{
  if(!o.isMesh)return
  const m=o.material
  const hair=m.name==='Beacon • fibres'
  const arm=m.name==='Beacon • plasma',hand=m.name==='Beacon • fingertips'
  if(arm||hand||m.name==='Beacon • fibres'||o.name==='Beacon • contours'||o.name==='Beacon • chest'){
   const mask=new T.MeshBasicMaterial({colorWrite:false,map:m.map,alphaTest:m.map ? .19 : 0})
   const surface=new T.Mesh(o.geometry,mask)
   surface.matrixAutoUpdate=false
   surface.frustumCulled=false
   maskScene.add(surface)
   proxies.push([o,surface])
  }
  if(seen.has(m))return
  seen.add(m)
  const prepare=m.onBeforeCompile
  m.customProgramCacheKey=()=>hair?'beardSkin':arm?'armSkin':hand?'handSkin':m.map?'portraitSkin':'facialInk'
  m.onBeforeCompile=function(s,r){
   prepare.call(this,s,r)
   s.uniforms.skinDepth={value:target.depthTexture}
   s.uniforms.pixelSize={value:size}
   s.uniforms.clipRange={value:planes}
   s.fragmentShader=`
    uniform highp sampler2D skinDepth;
    uniform vec2 pixelSize,clipRange;
    float distanceAt(vec2 d){
     float z=texture2D(skinDepth,(gl_FragCoord.xy+d)/pixelSize).r;
     return clipRange.x*clipRange.y/(clipRange.y-z*(clipRange.y-clipRange.x));
    }
   `+s.fragmentShader.replace('#include <opaque_fragment>',`
    float dist=1./gl_FragCoord.w;
    float front=distanceAt(vec2(0.));
    if(dist>front+max(.009,dist*dist*.00006))discard;
    ${arm||hand||hair?`
     ${hair?'outgoingLight+=smoothstep(.32,.77,outgoingLight.b)*vec3(.08,.28,.56);':''}
     float lineWidth=clamp(pixelSize.y/328.,1.6,4.);
     float depthJump=max(max(distanceAt(vec2(lineWidth,0)),distanceAt(vec2(-lineWidth,0))),
                         max(distanceAt(vec2(0,lineWidth)),distanceAt(vec2(0,-lineWidth))))-front;
     float contour=smoothstep(.16,.5,depthJump);
     float halo=max(max(distanceAt(vec2(lineWidth*3.,0)),distanceAt(vec2(-lineWidth*3.,0))),
                    max(distanceAt(vec2(0,lineWidth*3.)),distanceAt(vec2(0,-lineWidth*3.))))-front;
     float glow=smoothstep(.55,1.4,halo);
     outgoingLight+=glow*vec3(.14,.075,.072);
     diffuseColor.a+=.19*glow;
     outgoingLight=mix(outgoingLight,${hair?'mix(vec3(1.,.78,.73),vec3(.49,.96,1.),smoothstep(.3,.9,diffuse.b))':'vec3(1.,.82,.71)'},contour);
     diffuseColor.a=mix(diffuseColor.a,.98,contour);
    `:''}
    #include <opaque_fragment>`)
  }
 })
}
export function renderFigureDepth(renderer,camera){
 renderer.getDrawingBufferSize(size)
 target.setSize(size.x,size.y)
 planes.set(camera.near,camera.far)
 for(const [o,mask] of proxies){
  o.updateWorldMatrix(true,false)
  mask.matrix.copy(o.matrixWorld)
  mask.matrixWorldNeedsUpdate=true
 }
 const prev=renderer.getRenderTarget()
 renderer.setRenderTarget(target)
 renderer.render(maskScene,camera)
 renderer.setRenderTarget(prev)
}
