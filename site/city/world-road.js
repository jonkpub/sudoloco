import * as T from "three";
import { seed } from "./world-art.js";

// A wet-film approximation. Reflect billboard lights through a view-dependent,
// rain-disturbed ground normal. Headlight highlights follow the actual vehicles.
function ripples() {
  const rand = seed(783);
  const pixels = new Uint8Array(256 * 256 * 4);
  for (let i = 0; i < pixels.length; i++) pixels[i] = Math.floor(rand() * 256);
  const tex = new T.DataTexture(pixels, 256, 256);
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.magFilter = T.LinearFilter;
  tex.minFilter = T.LinearMipMapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}
export function pavement(scene, cars) {
  const uniforms = T.UniformsUtils.clone(T.UniformsLib.fog);
  uniforms.ripple = { value: ripples() };
  uniforms.lights = { value: cars.map(() => new T.Vector3()) };
  uniforms.clock = { value: 0 };
  const mat = new T.ShaderMaterial({
    uniforms,
    fog: true,
    vertexShader: `
    #include <fog_pars_vertex>
    varying vec3 pos;
    void main(){
      pos=(modelMatrix*vec4(position,1.)).xyz;
      vec4 mvPosition=viewMatrix * vec4(pos,1.);
      gl_Position=projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`,
    fragmentShader: `
   #include <fog_pars_fragment>
   varying vec3 pos;
   uniform vec3 lights[6];
   uniform sampler2D ripple;
   uniform float clock;
   float line(float a,float d){return 1.-smoothstep(d,d+fwidth(a),abs(a));}
   void main(){
    vec2 p=pos.xz;
    bool sidewalk=abs(p.x)>3.49;
    vec3 ray=normalize(pos-cameraPosition);
    float y=max(.001,-ray.y);
    vec3 noise=texture2D(ripple,p*.164).rgb;
    vec3 grit=texture2D(ripple,p*vec2(.05,.52)).rgb;
    vec3 slick=texture2D(ripple,p*vec2(.01,.022)).rgb;
    float ground=.006+noise.r*noise.g*.03;
    if(sidewalk){
      ground=.014+slick.r*.032+noise.g*.017;
      float seam=max(line(mod(p.y,1.625)-.81,.015),line(abs(p.x)-5.12,.013));
      ground*=1.-.92*seam;
      ground*=1.-.79*smoothstep(5.51,7.,abs(p.x));
    }else{
      ground+=.19*line(abs(p.x)-.069,.018)*smoothstep(.3,.6,noise.b);
      ground+=.14*line(abs(p.x)-3.11,.051);
      ground+=.35*line(mod(p.x+.5,.71)-.35,.193)*step(.3,noise.g)*line(mod(p.y+11.,30.)-14.1,1.04);
      ground*=1.-.67*line(abs(p.x)-2.38,.235);
    }
    float wave=(grit.r-.5)*.073+(noise.b-.5)*.092;
    vec2 drift=vec2(ray.x+wave,ray.z);
    vec2 hit=p+drift*5.15/max(.05,y+wave*.51);
    vec2 delta=vec2(abs(hit.x)-2.78,mod(hit.y-(hit.x>0.?11.:18.)+7.,14.)-7.);
    float shine=1./(1.+dot(delta*vec2(2.,.71),delta*vec2(2.,.71)));
    vec2 front=p+drift*3.3/max(.042,y+wave*.7);
    shine+=smoothstep(4.4,5.48,abs(front.x))*(1.-smoothstep(6.,8.3,abs(front.x)))*(.45+.45*grit.g);
    float d=mod(p.y-(p.x>0.?11.:18.)+7.,14.)-7.;
    ground+=.084/(1.+.21*(d*d+pow(abs(abs(p.x)-2.78),2.)));
    for(int i=0;i<6;i++){
      vec2 vehicle=lights[i].xy;
      vec2 q=vehicle-p;
      if(dot(q,q)>270.)continue;
      float s=lights[i].z;
      float ahead=-q.y*s-2.;
      ground*=.29+.71*smoothstep(.6,1.3,length(q*vec2(.73,.38)));
      float cx=abs(q.x)-.71;
      ground+=step(.0,ahead)*.16/(1.+.16*ahead*ahead+.5*cx*cx);
      vec2 lamp=p+drift*.84/max(.04,y+wave*.54)-vehicle;
      vec2 gap=vec2(abs(lamp.x)-.72,lamp.y-2.14*s);
      shine+=1.6/(1.+dot(gap*vec2(5.,2.),gap*vec2(5.,2.)));
    }
    float puddle=smoothstep(.22,.64,slick.g+.12*noise.r);
    ground+=shine*(.04+puddle*.83)*(.19+grit.r*grit.b*2.9)*(sidewalk?.49:1.);
    // Contact shadows, drain slots and reflected light on the club steps.
    if(sidewalk){
      ground*=.94-.29*smoothstep(5.84,6.92,abs(p.x));
      ground+=.125*smoothstep(5.34,6.45,abs(p.x))*(1.-smoothstep(6.44,6.87,abs(p.x)))*noise.b;
    }else{
      ground*=1.-.90*line(abs(p.x)-3.31,.148)*line(mod(p.y+2.,7.)-3.5,.44)*line(mod(p.y,.099)-.05,.034);
    }
    ground*=.78+.22*noise.b;
    gl_FragColor=vec4(vec3(max(0.,ground)),1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
   }`,
  });
  for (const x of [0, -5.27, 5.27]) {
    const mesh = new T.Mesh(new T.PlaneGeometry(x ? 3.52 : 7.02, 152), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, x ? 0 : -0.09, -57);
    scene.add(mesh);
  }
  return (t) => {
    uniforms.clock.value = t;
    cars.forEach(({ mesh, dir }, i) =>
      uniforms.lights.value[i].set(mesh.position.x, mesh.position.z, dir),
    );
  };
}
