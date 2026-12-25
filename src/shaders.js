// All GLSL. Surfaces are computed per pixel from 3D noise, so there are no textures and no blurry close-ups.

const NOISE = /* glsl */ `
uvec3 pcg(uvec3 v){
  v = v * 1664525u + 1013904223u;
  v.x += v.y*v.z; v.y += v.z*v.x; v.z += v.x*v.y;
  v ^= v >> 16u;
  v.x += v.y*v.z; v.y += v.z*v.x; v.z += v.x*v.y;
  return v;
}
vec3 hash3(vec3 i){ return vec3(pcg(uvec3(ivec3(i)))) / 4294967295.0; }
float corner(vec3 i, vec3 f, vec3 o){ return dot(hash3(i+o)*2.0-1.0, f-o); }
float noise(vec3 p){
  vec3 i = floor(p), f = p - i;
  vec3 u = f*f*f*(f*(f*6.0-15.0)+10.0);
  return mix(
    mix(mix(corner(i,f,vec3(0,0,0)), corner(i,f,vec3(1,0,0)), u.x), mix(corner(i,f,vec3(0,1,0)), corner(i,f,vec3(1,1,0)), u.x), u.y),
    mix(mix(corner(i,f,vec3(0,0,1)), corner(i,f,vec3(1,0,1)), u.x), mix(corner(i,f,vec3(0,1,1)), corner(i,f,vec3(1,1,1)), u.x), u.y), u.z);
}
// Size of a pixel in noise space. Octaves finer than a pixel fade out: no shimmer, and distant worlds are cheap.
float gPx = 0.0;
float seen(float f){ return 1.0 - smoothstep(0.25, 0.7, f*gPx); }
const mat3 TURN = mat3(0.0,0.8,0.6, -0.8,0.36,-0.48, -0.6,-0.48,0.64);
float fbm(vec3 p, float f, int oct){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < oct; i++){
    float w = seen(f); if (w <= 0.0) break;
    s += a*w*noise(p*f); p = TURN*p + 3.7; f *= 2.03; a *= 0.5;
  }
  return s;
}
float ridged(vec3 p, float f, int oct){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < oct; i++){
    float w = seen(f); if (w <= 0.0) break;
    float n = 1.0 - min(1.0, abs(noise(p*f))*2.2);
    s += a*w*n*n; p = TURN*p + 1.9; f *= 2.1; a *= 0.5;
  }
  return s;
}
`;

const RING = /* glsl */ `
float ringDensity(float r, float inner, float outer, float seed){
  float x = (r-inner)/(outer-inner);
  if (x < 0.0 || x > 1.0) return 0.0;
  float d = 0.55 + 0.9*noise(vec3(x*9.0, seed, 0.0)) + 0.6*noise(vec3(x*41.0, seed, 4.0)) + 0.35*noise(vec3(x*170.0, seed, 8.0));
  d *= 1.0 - 0.92*smoothstep(0.02,0.0,abs(x-0.63)-0.02);   // a Cassini-like gap
  return clamp(d,0.0,1.0) * smoothstep(0.0,0.06,x) * smoothstep(1.0,0.96,x);
}
`;

export const planetVert = /* glsl */ `
centroid varying vec3 vObj; varying vec3 vWorld; varying vec3 vSunO; varying vec3 vCamO;
void main(){
  vObj = position;
  vec4 w = modelMatrix * vec4(position,1.0);
  vWorld = w.xyz;
  // Lighting runs in object space; the matrix is only turn + uniform scale, so its transpose is the inverse up to length.
  mat3 toObj = transpose(mat3(modelMatrix));
  vSunO = toObj * (-w.xyz);
  vCamO = toObj * (cameraPosition - w.xyz);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

export const planetFrag = /* glsl */ `
uniform float uSeed, uTime, uSun, uSea, uCity, uBands;
uniform vec3 uSunCol, uA, uB, uC, uAir;
uniform vec2 uRing;          // inner, outer radius in planet radii; 0 = none
uniform vec4 uOcc[3];        // eclipsing bodies: world position, radius
centroid varying vec3 vObj; varying vec3 vWorld; varying vec3 vSunO; varying vec3 vCamO;
${NOISE}${RING}
float craters(vec3 p, float f, int n){
  float h = 0.0, a = 1.0;
  for (int i = 0; i < n; i++){
    float w = seen(f*3.0); if (w <= 0.0) break;
    vec3 q = p*f + float(i)*17.3 + uSeed, c = floor(q), r = hash3(c);
    // Centre and radius keep each crater inside its own cell, so one lookup is enough.
    float rad = mix(0.08, 0.21, r.x), d = length(q-c-0.3-0.4*hash3(c+71.0))/rad;
    if (d < 1.45 && r.y > 0.1){
      float bowl = d < 1.0 ? max(d*d-1.0, -0.62) : 0.0;
      h += a*w*rad*(bowl*1.3 + 0.5*exp(-pow((d-1.0)/0.17,2.0)));
    }
    p = TURN*p; f *= 1.45; a *= 0.72;
  }
  return h;
}
vec3 warp(vec3 p, float f){ return vec3(noise(p*f), noise(p*f+31.7), noise(p*f-17.1)); }

float height(vec3 p){
  vec3 s = p + uSeed;
#if defined(TERRAN)
  // Only the continents are warped. Warping the fine octaves too smears them into streaks where the warp folds.
  vec3 q = s + 0.3*warp(s,1.7);
  float h = fbm(q,1.35,3) + 0.25*fbm(s+0.02*warp(s,6.0)+5.0,11.3,6);
  float rise = smoothstep(uSea-0.02,uSea+0.2,h);
  if (rise <= 0.0) return h;                 // no mountains on the sea floor
  return h + 0.22*rise*ridged(s+0.06*warp(s,3.0),4.5,6);
#elif defined(DESERT)
  vec3 q = s + 0.3*warp(s,1.5);
  float dunes = noise(vec3(q.x*30.0,q.y*110.0,q.z*30.0)+4.0*warp(s,9.0))*seen(110.0);
  float canyon = smoothstep(0.82,1.0,1.0-abs(noise(q*1.6))*2.4)*smoothstep(0.0,0.2,noise(s*1.1+5.0));
  return fbm(q,1.4,3) + 0.25*fbm(s+5.0,11.7,6) + 0.12*ridged(s+0.06*warp(s,3.0),5.0,5) + 0.012*dunes - 0.22*canyon + 0.12*craters(p,3.0,4);
#elif defined(LAVA)
  return 0.6*(fbm(s+0.3*warp(s,2.0),2.0,3) + 0.25*fbm(s+5.0,16.7,5)) + 0.25*ridged(s,5.0,5) + 0.12*craters(p,3.0,3);
#elif defined(ICE)
  return 0.25*fbm(s,2.0,8) - 0.1*ridged(s+0.25*warp(s,1.8),2.6,6) + 0.08*craters(p,4.0,4);
#else
  return 0.3*fbm(s,1.8,8) + 0.5*craters(p,1.7,13);
#endif
}

float cloudCover(vec3 p){
  // Bands of weather that swirl: warped twice, stretched along latitude.
  vec3 s = p*vec3(1.0,1.6,1.0) + uSeed*1.7 + vec3(uTime*0.004,0.0,uTime*0.003);
  s += 0.42*warp(s,1.5); s += 0.13*warp(s,4.7);
  float lat = 0.09*cos(p.y*9.0);
  return smoothstep(0.0,0.34, fbm(s,2.1,8) + lat - 0.02);
}

float softEclipse(vec3 L){
  float lit = 1.0;
  for (int i = 0; i < 3; i++){
    vec3 v = uOcc[i].xyz - vWorld; float t = dot(v,L), r = uOcc[i].w;
    if (r > 0.0 && t > r) lit *= smoothstep(0.8*r, 1.15*r, length(v - L*t));
  }
  return lit;
}

void main(){
  vec3 p = normalize(vObj), L = normalize(vSunO), V = normalize(vCamO);
  gPx = length(fwidth(vObj));
  vec3 albedo, glow = vec3(0.0), n = p;
  float spec = 0.0, gloss = 40.0, cloud = 0.0, cloudShade = 1.0;

#if defined(GAS)
  // One great storm: wind the pattern up around its centre.
  float sa = uSeed*2.4; vec3 eye = normalize(vec3(cos(sa),-0.38,sin(sa)));
  vec3 de = p - eye; float storm = length(de*vec3(1.0,1.9,1.0))/0.26;
  float wind = 5.0*exp(-storm*storm*1.6), cw = cos(wind), sw = sin(wind);
  vec3 q = storm < 3.0 ? p*cw + cross(eye,p)*sw + eye*dot(eye,p)*(1.0-cw) : p;
  vec3 st = vec3(q.x*1.6, q.y*7.0, q.z*1.6) + uSeed;
  float drift = uTime*0.006;
  vec3 w1 = warp(st+drift,1.0), w2 = warp(st*2.3+w1*1.4-drift,1.3);
  float curl = fbm(st + 0.9*w1 + 0.6*w2, 1.6, 7);
  float y = q.y + 0.05*w1.y + 0.022*w2.x + 0.03*curl;
  float band = 0.5 + 0.8*noise(vec3(y*uBands,uSeed,0.0)) + 0.45*noise(vec3(y*uBands*2.7,uSeed,9.0));
  albedo = mix(uA,uB,smoothstep(0.2,0.8,band + 0.35*curl));
  albedo = mix(albedo,uC,smoothstep(0.55,0.95,0.5+0.9*noise(vec3(y*uBands*1.6,uSeed,21.0))+0.5*curl)*0.7);
  albedo = mix(albedo, uC*vec3(1.0,0.72,0.6), 0.75*smoothstep(1.15,0.55,storm));
  albedo *= 1.0 + 0.55*curl;
  albedo = mix(albedo, uA*0.55, smoothstep(0.75,1.0,abs(p.y))*0.7);
#elif defined(TOXIC)
  vec3 s = p*vec3(1.0,2.6,1.0) + uSeed + uTime*0.004;
  s += 0.6*warp(s,1.1); s += 0.22*warp(s,3.1);
  float c = fbm(s,1.7,8);
  albedo = mix(uA,uB,smoothstep(-0.3,0.35,c)); albedo = mix(albedo,uC,smoothstep(0.1,0.45,fbm(s+4.0,2.6,6)));
#else
  float h = height(p);
  // Slope from two extra samples along the surface. The costliest step, so only where it shows: sunlit, and not under water.
  bool sunlit = dot(p,L) > -0.04, bumpy = sunlit;
#if defined(TERRAN)
  bumpy = sunlit && h > uSea-0.004;
#endif
  vec3 t1 = normalize(cross(p, abs(p.y) < 0.9 ? vec3(0,1,0) : vec3(1,0,0))), t2 = cross(p,t1);
  float e = max(gPx*0.8, 0.0004);
  vec2 g = vec2(0.0);
  if (bumpy) g = vec2(height(normalize(p+t1*e))-h, height(normalize(p+t2*e))-h)/e;
  float bump = 0.16, wet = 0.0;
  float grain = fbm(p+uSeed,11.0,6), broad = fbm(p+uSeed+9.0,1.9,5), lat = abs(p.y);
  float steep = smoothstep(0.8,2.6,length(g));

  #if defined(TERRAN)
    wet = smoothstep(uSea+0.004,uSea-0.004,h);
    float up = max(h-uSea,0.0), cold = lat*1.25 + up*1.5 + grain*0.25;
    float rain = 0.68 + 1.5*broad + 0.3*cos(lat*7.0) - up*0.6;
    vec3 land = mix(vec3(0.36,0.25,0.13), vec3(0.16,0.14,0.055), smoothstep(0.25,0.5,rain));
    land = mix(land, vec3(0.035,0.07,0.018), smoothstep(0.42,0.75,rain + grain*0.5));
    land = mix(land, vec3(0.15,0.13,0.11), max(steep*0.6, smoothstep(0.22,0.4,up)));
    land = mix(land, vec3(0.75,0.8,0.86), smoothstep(1.0,1.12,cold));
    land *= 1.0 + grain*0.8;
    float deep = smoothstep(0.0,0.22,uSea-h);
    vec3 sea = mix(vec3(0.02,0.13,0.15), vec3(0.003,0.014,0.045), sqrt(deep));
    sea = mix(sea, vec3(0.62,0.7,0.78), smoothstep(1.12,1.17,lat*1.25+grain*0.35));
    albedo = mix(land,sea,wet);
    spec = wet*0.9*smoothstep(1.15,1.05,lat*1.25+grain*0.35); gloss = 130.0*(1.0+0.8*grain);
    cloud = cloudCover(p);
    if (sunlit) cloudShade = 1.0 - 0.6*cloudCover(normalize(p + 0.012*L));
    // Cities: clusters of points on dry, temperate land, only where people live. Daylight (from 0.08 up) drowns them.
    if (uCity > 0.0 && dot(p,L) < 0.08){
      float where = smoothstep(0.2,0.6, fbm(p+uSeed*3.0,5.0,5) + 0.12*(1.0-smoothstep(0.0,0.05,up)) + uCity*0.2);
      float dots = smoothstep(0.12,0.45, noise(p*170.0))*seen(170.0) + 0.25*(1.0-seen(170.0)) + 0.7*smoothstep(0.1,0.4,noise(p*55.0))*seen(55.0);
      glow = vec3(1.0,0.55,0.2)*where*dots*(1.0-wet)*(1.0-smoothstep(0.85,1.0,cold))*uCity*1.6;
    }
  #elif defined(DESERT)
    bump = 0.2;
    albedo = mix(uA,uB,smoothstep(-0.25,0.3,h+broad*0.6));
    albedo = mix(albedo,uC,smoothstep(0.0,0.35,broad+grain*0.4)*0.65);
    albedo = mix(albedo,uA*0.6,steep*0.5)*(1.0+grain*0.7);
    albedo = mix(albedo,vec3(0.8,0.8,0.82),smoothstep(0.9,0.94,lat+grain*0.14));
    cloud = 0.35*smoothstep(0.35,1.0,cloudCover(p));
    if (uCity > 0.0 && dot(p,L) < 0.08) glow = vec3(1.0,0.6,0.28)*smoothstep(0.2,0.55,fbm(p+uSeed*3.0,5.0,5)+uCity*0.15)*smoothstep(0.1,0.45,noise(p*120.0))*uCity*1.5;
  #elif defined(LAVA)
    vec3 s = p+uSeed, q = s+0.28*warp(s,2.2)+0.05*warp(s,11.0);
    float seam = pow(1.0-min(1.0,abs(noise(q*2.3))*3.2),16.0) + 0.5*pow(1.0-min(1.0,abs(noise(q*6.1))*3.0),18.0)*seen(6.1);
    float pool = smoothstep(0.14,0.3,-h+0.06*grain);
    float pulse = 0.75+0.5*noise(p*3.0+uTime*0.12);
    float heat = clamp(seam*smoothstep(-0.25,0.2,broad+0.1)+pool,0.0,1.3)*pulse*(0.75+0.9*grain);
    albedo = mix(uA,uB,smoothstep(-0.2,0.3,broad+grain*0.5))*(1.0+grain);
    // Cools from yellow-white through orange to dull red.
    heat = max(heat,0.0);
    glow = heat*vec3(1.9,0.5*heat,0.08*heat*heat);
  #elif defined(ICE)
    vec3 s = p+uSeed, q = s+0.25*warp(s,1.8)+0.03*warp(s,13.0);
    float crack = ridged(q,2.6,6);
    albedo = mix(uA,uB,smoothstep(-0.2,0.35,broad));
    albedo = mix(albedo,uC,smoothstep(0.42,0.8,crack)*0.8)*(1.0+grain*0.4);
    spec = 0.25; gloss = 24.0; bump = 0.3;
  #else
    float maria = smoothstep(0.02,0.16,broad);
    albedo = mix(uA,uB,smoothstep(-0.4,0.4,grain*0.5+broad));
    albedo = mix(albedo,uC,maria*0.75)*(1.0+grain*0.3);
    albedo *= 1.0+0.9*clamp(h-0.3*broad,-0.25,0.25);              // fresh rims are pale, floors dusty
    albedo *= 1.0 + 0.25*steep; bump = 0.22;
  #endif
  vec3 slope = t1*g.x + t2*g.y;
  n = normalize(p - bump*(1.0-wet)*slope/(1.0+0.12*length(slope)));
#endif

  float raw = dot(p,L);
  float day = smoothstep(-0.04,0.12,raw);
  float ndl = max(dot(n,L),0.0)*day;
  float shade = softEclipse(normalize(-vWorld));
  if (uRing.y > 0.0 && L.y*p.y < 0.0){
    float t = -p.y/L.y; vec3 hit = p + L*t;
    shade *= 1.0 - 0.8*ringDensity(length(hit.xz),uRing.x,uRing.y,uSeed);
  }
  vec3 light = uSunCol*uSun*shade;
  // Low sun reaches the ground redder where there is air.
  vec3 through = exp(-uAir*0.9/(max(raw,0.0)+0.12));
  vec3 col = albedo*ndl*light*through*cloudShade;
  vec3 H = normalize(L+V);
  col += spec*light*through*cloudShade*day*(0.04+0.96*pow(1.0-max(dot(V,H),0.0),5.0))*pow(max(dot(n,H),0.0),gloss)*gloss*0.07;
  float cl = max(raw*0.92+0.08,0.0)*day;
  col = mix(col, vec3(0.82)*cl*light*through, cloud*0.92);
  col += glow*(1.0-cloud*0.75)*mix(1.0,
#if defined(LAVA)
    0.7
#else
    0.0
#endif
    , smoothstep(-0.12,0.08,raw));
  col += albedo*0.0012;                     // starlight: the night side is black, not absent
  gl_FragColor = vec4(col,1.0);
}`;

/** Single-scattering air: marches the view ray and reddens sunlight near the terminator. Drawn additively. */
export const airVert = /* glsl */ `
varying vec3 vWorld;
void main(){ vec4 w = modelMatrix*vec4(position,1.0); vWorld = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`;
export const airFrag = /* glsl */ `
uniform vec3 uCenter, uBeta, uSunCol; uniform float uR, uTop, uH, uSun;
varying vec3 vWorld;
vec2 hit(vec3 o, vec3 d, float r){
  float b = dot(o,d), c = dot(o,o)-r*r, k = b*b-c;
  if (k < 0.0) return vec2(1e9,-1e9);
  k = sqrt(k); return vec2(-b-k,-b+k);
}
float air(vec3 p){ return exp(-max(length(p)-1.0,0.0)/uH); }
void main(){
  vec3 o = (cameraPosition-uCenter)/uR, d = normalize(vWorld-cameraPosition), L = normalize(-uCenter);
  vec2 shell = hit(o,d,uTop), ground = hit(o,d,1.0);
  float a = max(shell.x,0.0), b = shell.y;
  if (ground.x > 0.0 && ground.x < 1e8) b = ground.x;
  if (b <= a) discard;
  float ds = (b-a)/14.0, depth = 0.0; vec3 sum = vec3(0.0);
  for (int i = 0; i < 14; i++){
    vec3 p = o + d*(a+(float(i)+0.5)*ds);
    float rho = air(p)*ds; depth += rho;
    float s = hit(p,L,uTop).y/5.0, sunDepth = 0.0;
    for (int j = 0; j < 5; j++) sunDepth += air(p+L*(float(j)+0.5)*s)*s;
    float miss = length(p-L*dot(p,L));
    float lit = dot(p,L) > 0.0 ? 1.0 : smoothstep(0.985,1.01,miss);
    sum += rho*lit*exp(-uBeta*(depth+sunDepth));
  }
  float mu = dot(d,L), phase = 0.06*(1.0+mu*mu) + 0.02*pow(max(mu,0.0),24.0);
  gl_FragColor = vec4(sum*uBeta*phase*uSunCol*uSun*2.6,1.0);
}`;

export const ringVert = /* glsl */ `
varying vec3 vPos; varying vec3 vWorld;
void main(){ vPos = position; vec4 w = modelMatrix*vec4(position,1.0); vWorld = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`;
export const ringFrag = /* glsl */ `
uniform vec2 uRing; uniform float uSeed, uSun, uR; uniform vec3 uSunCol, uA, uB, uCenter, uAxis;
varying vec3 vPos; varying vec3 vWorld;
${NOISE}${RING}
void main(){
  float r = length(vPos.xy), d = ringDensity(r,uRing.x,uRing.y,uSeed);
  vec3 L = normalize(-vWorld), V = normalize(cameraPosition-vWorld), c = uCenter-vWorld;
  float t = dot(c,L), lit = t > 0.0 ? smoothstep(0.985*uR,1.02*uR,length(c-L*t)) : 1.0;
  // Seen from the unlit face, thin parts glow and dense parts go dark.
  float same = step(0.0,dot(uAxis,L)*dot(uAxis,V));
  float bright = mix(0.55*(1.0-d*0.8), 1.0, same)*(0.35+0.65*abs(dot(uAxis,L))) + 0.5*pow(max(dot(-L,V),0.0),8.0);
  vec3 col = mix(uA,uB,0.5+0.8*noise(vec3(r*7.0,uSeed,2.0)));
  gl_FragColor = vec4(col*uSunCol*uSun*bright*lit*0.55 + 0.0004, d*0.92);
}`;

export const sunVert = /* glsl */ `
varying vec3 vObj; varying vec3 vN; varying vec3 vV;
void main(){
  vObj = position; vec4 w = modelMatrix*vec4(position,1.0);
  vN = mat3(modelMatrix)*position; vV = cameraPosition-w.xyz;
  gl_Position = projectionMatrix*viewMatrix*w;
}`;
export const sunFrag = /* glsl */ `
uniform float uTime, uSeed, uFlare, uStress; uniform vec3 uCol, uFlareDir;
varying vec3 vObj; varying vec3 vN; varying vec3 vV;
${NOISE}
void main(){
  vec3 p = normalize(vObj); gPx = length(fwidth(vObj));
  float mu = max(dot(normalize(vN),normalize(vV)),0.0), t = uTime;
  vec3 s = p+uSeed, w = vec3(noise(s*3.0+t*0.05),noise(s*3.0+9.0-t*0.04),noise(s*3.0-7.0+t*0.03));
  vec3 q = s+0.16*w;
  float field = fbm(q+t*0.004,2.2,5);                                   // magnetic regions
  // A healthy star keeps its spots in two belts; a failing one breaks out everywhere.
  float belt = mix(smoothstep(0.75,0.35,abs(p.y))*smoothstep(0.02,0.16,abs(p.y)),1.0,uStress);
  float hot = smoothstep(0.1,0.32,field)*belt;
  float cells = 1.0-min(1.0,abs(noise(q*26.0+t*0.22))*2.4);
  float fine = 1.0-min(1.0,abs(noise(q*70.0-t*0.5))*2.4);
  float gran = mix(0.5,cells,0.55*seen(26.0))+0.38*(fine-0.5)*seen(70.0);
  float threads = ridged(q+0.12*w.zxy+t*0.01,5.0,5);                    // filaments of hot plasma
  float spot = smoothstep(0.31-0.27*uStress,0.4-0.25*uStress,field+0.035*noise(q*22.0))*belt;
  float b = 0.1+0.36*gran+0.6*threads*(0.5+hot)+0.5*field+0.5*hot*threads;
  b *= 1.0-0.86*spot;
  b *= 0.42+0.58*mu;                                                    // limb darkening
  float near = max(dot(p,uFlareDir),0.0);
  b += uFlare*(1.8*pow(near,90.0)+0.5*pow(near,14.0)*threads);
  b = max(b,0.015);
  // Cooler gas is redder, hotter gas whiter, whatever the star's own colour.
  vec3 col = pow(uCol,vec3(mix(3.6,0.75,smoothstep(0.1,1.05,b))));
  col *= 0.05+1.9*b*b+0.55*b;
  col += pow(uCol,vec3(2.5))*0.9*pow(1.0-mu,4.0);                       // thin chromosphere at the edge
  gl_FragColor = vec4(col,1.0);
}`;

/** Corona on a camera-facing quad. Noise is sampled in world directions, so streamers stay put as you orbit. */
export const coronaVert = /* glsl */ `
varying vec3 vWorld;
void main(){
  vec3 c = modelMatrix[3].xyz; float s = length(modelMatrix[0].xyz);
  vec3 f = normalize(cameraPosition-c), r = normalize(cross(vec3(0,1,0),f)), u = cross(f,r);
  vWorld = c+(r*position.x+u*position.y)*s;
  gl_Position = projectionMatrix*viewMatrix*vec4(vWorld,1.0);
}`;
export const coronaFrag = /* glsl */ `
uniform float uTime, uR, uFlare, uSeed, uGlow; uniform vec3 uCol, uFlareDir;
varying vec3 vWorld;
${NOISE}
void main(){
  float r = length(vWorld)/uR; if (r > 9.0) discard;
  vec3 d = normalize(vWorld);
  float stream = 0.5+fbm(d*1.6+uSeed-vec3(0.0,uTime*0.004,0.0),1.4,4)*1.5;
  float rays = mix(0.6,0.5+fbm(d+uSeed+r*0.03,9.0,4)*1.4,smoothstep(0.4,1.0,r));
  float x = max(r-0.985,0.0), edge = smoothstep(9.0,3.0,r);
  float inner = exp(-x*9.0)*(0.7+0.8*rays), outer = pow(1.0/(1.0+x*2.2),3.6)*0.3*stream*(0.45+rays);
  float toward = pow(max(dot(d,uFlareDir),0.0),5.0);
  float burst = uFlare*(exp(-x*2.6)*0.55+toward*exp(-x*0.9)*1.3*rays);
  vec3 col = mix(uCol,pow(uCol,vec3(2.2)),exp(-x*3.0));
  // A fading nova opens into a hollow, ragged shell of gas.
  if (uGlow < 1.0){
    vec3 q = vWorld/uR+uSeed; q += 0.25*vec3(noise(q*2.3),noise(q*2.3+7.0),noise(q*2.3-5.0));
    float gas = 0.25+1.6*ridged(q,1.7,6), hollow = 0.12+0.88*smoothstep(0.1,1.0,r);
    col *= mix(1.0,gas*hollow*smoothstep(1.9,0.9,r+0.8*fbm(q,1.5,4)),1.0-uGlow);
  }
  gl_FragColor = vec4(col*(0.6*inner+0.55*outer+burst)*edge*uGlow,1.0);
}`;

/** Glowing plasma threads along a magnetic loop. uv.x runs along the tube. */
export const loopVert = /* glsl */ `
varying vec2 vUv; varying float vRim;
void main(){
  vUv = uv; vec4 w = modelMatrix*vec4(position,1.0);
  vRim = abs(dot(normalize(mat3(modelMatrix)*normal),normalize(cameraPosition-w.xyz)));
  gl_Position = projectionMatrix*viewMatrix*w;
}`;
export const loopFrag = /* glsl */ `
uniform float uTime, uLife, uSeed; uniform vec3 uCol;
varying vec2 vUv; varying float vRim;
${NOISE}
void main(){
  float n = 0.5+0.9*noise(vec3(vUv.x*16.0-uTime*0.7,uSeed,uTime*0.2))+0.6*noise(vec3(vUv.x*47.0-uTime*1.6,uSeed,3.0));
  float glow = pow(vRim,2.0)*max(n,0.0)*uLife;
  gl_FragColor = vec4(pow(uCol,vec3(2.2))*vec3(1.0,0.75,0.75)*glow*1.1,1.0);
}`;

/** Matter thrown off the sun. Each particle flies outward from the eruption site and cools. */
export const ejectaVert = /* glsl */ `
attribute vec3 aDir; attribute vec2 aRnd;
uniform float uAge, uR, uPx; varying float vHeat; varying vec2 vSeed;
void main(){
  float a = max(uAge-aRnd.y*1.6,0.0), far = uR*(0.98+a*(0.1+0.34*aRnd.x));
  vec3 p = normalize(aDir)*far;
  float size = uR*(0.05+0.075*a*(0.4+aRnd.y));
  // Thins out as it spreads: the same light over a growing area.
  vHeat = step(0.001,a)*exp(-a*0.3)*min(1.0,0.16/(size/uR)); vSeed = aRnd*50.0;
  vec4 v = viewMatrix*vec4(p,1.0);
  gl_Position = projectionMatrix*v; gl_PointSize = clamp(uPx*size/-v.z,1.0,220.0);
}`;
export const ejectaFrag = /* glsl */ `
uniform vec3 uCol; uniform float uTime; varying float vHeat; varying vec2 vSeed;
${NOISE}
void main(){
  vec2 q = gl_PointCoord*2.0-1.0; float d = length(q); if (d > 1.0) discard;
  float wisps = max(0.35+1.6*noise(vec3(q*2.2+vSeed,uTime*0.15))+0.8*noise(vec3(q*6.0-vSeed,uTime*0.2)),0.0);
  float fade = (1.0-d*d); fade *= fade;
  gl_FragColor = vec4(pow(uCol,vec3(2.3))*vHeat*fade*wisps*wisps*0.2,1.0);
}`;

export const starVert = /* glsl */ `
attribute vec3 aCol; attribute float aMag; uniform float uPx, uScale; varying vec3 vCol;
void main(){
  vCol = aCol*min(aMag,1.6); vec4 v = viewMatrix*modelMatrix*vec4(position,1.0);
  gl_Position = projectionMatrix*v; gl_PointSize = max(uPx*uScale*(1.3+1.5*min(aMag,1.4)),1.0);
}`;
export const starFrag = /* glsl */ `
varying vec3 vCol;
void main(){ float d = length(gl_PointCoord-0.5)*2.0; gl_FragColor = vec4(vCol*exp(-d*d*4.0)*(1.0-smoothstep(0.7,1.0,d)),1.0); }`;

/** Almost nothing: a galactic dust band barely above black, warmed for a moment by eruptions and novae. */
export const voidVert = /* glsl */ `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix*viewMatrix*modelMatrix*vec4(position,1.0); }`;
/** The dust band never changes, so it is drawn once into a cube map: red is its glow, green the raw dust. */
export const dustFrag = /* glsl */ `
varying vec3 vDir;
${NOISE}
void main(){
  vec3 d = normalize(vDir); gPx = 0.002;
  float band = exp(-pow(dot(d,normalize(vec3(0.35,0.85,0.4)))*4.2,2.0));
  float dust = fbm(d+0.25*noise(d*2.0),2.2,5), lanes = smoothstep(0.02,0.3,ridged(d+4.0,2.4,4)-0.12);
  gl_FragColor = vec4(band*max(0.35+1.5*dust,0.0)*(1.0-0.75*lanes),dust,0.0,1.0);
}`;
export const voidFrag = /* glsl */ `
uniform float uFlare, uNova; uniform vec3 uCol, uNovaDir; uniform samplerCube uDust; varying vec3 vDir;
${NOISE}
void main(){
  vec3 d = normalize(vDir); vec2 baked = textureCube(uDust,d).rg; float glow = baked.r, dust = baked.g;
  vec3 col = glow*vec3(0.0075,0.0068,0.0085);
  col += uCol*uFlare*(0.0035+glow*0.02);
  float near = max(dot(d,uNovaDir),0.0);
  col += uNova*vec3(0.5,0.65,1.0)*(0.05*pow(near,220.0)*(0.6+2.0*max(dust,0.0))+0.02*pow(near,14.0)*(0.3+glow));
  col += (hash3(vec3(gl_FragCoord.xy,1.0)).x-0.5)*0.0008;   // dither, or the dark gradients band
  gl_FragColor = vec4(max(col,0.0),1.0);
}`;
