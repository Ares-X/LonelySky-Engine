import {NATURAL_RING_GLSL} from '../natural-ring.js';
import {COSMIC_BODY_NOISE_GLSL} from './cosmic-body-noise.js';
export {COSMIC_BODY_NOISE_GLSL} from './cosmic-body-noise.js';
import {RING_HABITAT_ECOLOGY} from '../ring-habitat.js';
import * as THREE from 'three';
import {COSMIC_SPHERE_SURFACE_GLSL} from './cosmic-sphere-surface.js';
import {RING_ENGINEERING_MATERIAL_GLSL} from './ring-engineering-material.js';
import {RING_HABITAT_SURFACE_GLSL} from './ring-habitat-surface.js';
import {RING_HABITAT_AIR_GLSL} from './ring-habitat-atmosphere.js';
import {RING_HABITAT_SHADOW_GLSL,createRingHabitatShadowUniforms} from './ring-habitat-shadows.js';
import {RING_HABITAT_GEOMETRY_GLSL,createRingHabitatGeometryTexture,createEmptyRingHabitatGeometryTexture,setRingHabitatGeometry} from './ring-habitat-geometry.js';
import {RING_SURFACE_LATTICE_GLSL} from '../ring-surface-lattice.js';

const RING_SECTION_CAPACITY = 64;

const BODY_KINDS = Object.freeze({ ring: 1, 'gas-giant': 2, 'dark-world': 3, 'stellar-giant': 4, moon: 5 });

// Every length in the shader is divided by the descriptor radius. The solid
// catalogue, rather than a second rendering model, owns all slab dimensions.
export const COSMIC_BODY_INTERSECTIONS_GLSL = /* glsl */`
uniform int uBodyKind,uSectionCount,uHabitatClimate;
uniform float uBodyRadius,uSphereRadius,uPhase,uRayMinimum,uVisibility,uPixelAngle;
uniform vec3 uBodyCenter,uLight,uTint,uHabitatEcology;
uniform mat3 uBodyFrame;
uniform vec4 uSections[${RING_SECTION_CAPACITY}];
uniform vec2 uGaps[${RING_SECTION_CAPACITY}];
uniform highp sampler2D uRingLattices;
uniform bool uRinged;
uniform vec3 uPlasmaAxes[3];
uniform vec2 uPlasmaRadii[3];
const float BODY_TAU=6.28318530718;
bool solidArc(vec3 p,vec2 gap){
  return gap.y<=0.||abs(atan(sin(atan(p.z,p.x)-gap.x),cos(atan(p.z,p.x)-gap.x)))>=gap.y;
}
void acceptSurface(float t,vec3 p,vec3 n,float minimum,inout float nearest,inout vec3 point,inout vec3 normal){
  if(t>minimum&&t<nearest){nearest=t;point=p;normal=n;}
}
bool sectionCast(vec3 origin,vec3 ray,vec4 bounds,vec2 gap,float minimum,out vec3 point,out vec3 normal,out float nearest){
  nearest=1.e25;point=vec3(0.);normal=vec3(0.);
  float planar=dot(ray.xz,ray.xz),along=dot(origin.xz,ray.xz);
  if(planar>1.e-12)for(int wall=0;wall<2;wall++){
    float radius=wall==0?bounds.x:bounds.y;
    // Cross-product discriminant avoids subtracting two large squares for
    // distant, almost parallel rays.
    float crossDistance=origin.x*ray.z-origin.z*ray.x;
    float discriminant=planar*radius*radius-crossDistance*crossDistance;
    if(discriminant<0.)continue;
    float root=sqrt(discriminant);
    for(int side=0;side<2;side++){
      float t=(-along+(side==0?-root:root))/planar;vec3 p=origin+ray*t;
      if(p.y>=bounds.z&&p.y<=bounds.w&&solidArc(p,gap))
        acceptSurface(t,p,normalize(vec3(p.x,0.,p.z))*(wall==0?-1.:1.),minimum,nearest,point,normal);
    }
  }
  if(abs(ray.y)>1.e-10)for(int side=0;side<2;side++){
    float t=((side==0?bounds.z:bounds.w)-origin.y)/ray.y;vec3 p=origin+ray*t;
    float r=length(p.xz);
    if(r>=bounds.x&&r<=bounds.y&&solidArc(p,gap))
      acceptSurface(t,p,vec3(0.,side==0?-1.:1.,0.),minimum,nearest,point,normal);
  }
  if(gap.y>0.)for(int end=0;end<2;end++){
    float angle=gap.x+(end==0?-1.:1.)*gap.y;
    vec3 radial=vec3(cos(angle),0.,sin(angle)),tangent=vec3(-radial.z,0.,radial.x);
    float denominator=dot(ray,tangent);if(abs(denominator)<1.e-10)continue;
    float t=-dot(origin,tangent)/denominator;vec3 p=origin+ray*t;float r=dot(p,radial);
    if(r>=bounds.x&&r<=bounds.y&&p.y>=bounds.z&&p.y<=bounds.w)
      acceptSurface(t,p,tangent*(end==0?1.:-1.),minimum,nearest,point,normal);
  }
  return nearest<1.e24;
}
${RING_SURFACE_LATTICE_GLSL}
${RING_HABITAT_GEOMETRY_GLSL}
bool ringGeometryOverflow=false,ringTerrainHit=false;
vec3 ringTerrainMaterialNormal=vec3(0.);
float ringTerrainRockCoverage=0.;
bool ringCast(vec3 origin,vec3 ray,float minimum,out vec3 point,out vec3 normal,out float nearest){
  ringTerrainHit=false;ringTerrainRockCoverage=0.;nearest=1.e25;point=vec3(0.);normal=vec3(0.);
  for(int part=0;part<${RING_SECTION_CAPACITY};part++){
    if(part>=uSectionCount)break;
    // A short buttress occupies a small part of the full ring. Its catalogue
    // support sphere rejects rays before the analytic slab intersections;
    // it never substitutes for the actual curved solid or writes depth.
    vec4 support=texelFetch(uRingLattices,ivec2(part,1),0);
    vec3 relative=origin-support.xyz;
    float along=dot(relative,ray),perp2=dot(cross(relative,ray),cross(relative,ray));
    float disc=support.w*support.w-perp2;
    if(disc<0.||-along+sqrt(max(disc,0.))<=minimum)continue;
    vec3 p,n;float t;
    if(sectionCast(origin,ray,uSections[part],uGaps[part],minimum,p,n,t)&&t<nearest){nearest=t;point=p;normal=n;}
    vec4 lattice=texelFetch(uRingLattices,ivec2(part,0),0);
    if(lattice.x>0.){
      int packed=int(lattice.x),columns=packed/128,rows=packed-columns*128;
      int admitted=int(lattice.z),first=admitted/4096,last=admitted-first*4096;
      vec4 shell=vec4(uSections[part].y,uSections[part].y+lattice.w,uSections[part].zw);
      bool overflow,tiered=lattice.y<0.;
      uint seed=uint(tiered?-lattice.y-1.:lattice.y);
      if(ringLatticeCast(origin,ray,shell,uGaps[part],ivec2(columns,rows),seed,ivec2(first,last),tiered,minimum,nearest,p,n,t,overflow)&&t<nearest){nearest=t;point=p;normal=n;}
      if(overflow){ringGeometryOverflow=true;nearest=max(minimum+1.e-6,min(nearest,1.));point=origin+ray*nearest;normal=-ray;return true;}
    }
  }
  vec3 terrainPoint,terrainNormal;float terrainDistance;
  if(habitatTerrainCast(origin,ray,minimum,nearest,terrainPoint,terrainNormal,terrainDistance)){
    nearest=terrainDistance;point=terrainPoint;normal=terrainNormal;ringTerrainHit=true;ringTerrainMaterialNormal=habitatTerrainShadingNormal;ringTerrainRockCoverage=habitatTerrainRockCoverage;
  }
  if(habitatTerrainOverflow>.5){ringGeometryOverflow=true;nearest=max(minimum+1.e-6,min(nearest,1.));point=origin+ray*nearest;normal=-ray;return true;}
  return nearest<1.e24;
}
bool bodyCast(vec3 origin,vec3 ray,float minimum,out vec3 point,out vec3 normal,out float distance){
  if(uBodyKind==1)return ringCast(origin,ray,minimum,point,normal,distance);
  float along=dot(origin,ray),perpendicular2=dot(cross(origin,ray),cross(origin,ray));
  float discriminant=uSphereRadius*uSphereRadius-perpendicular2;
  point=vec3(0.);normal=vec3(0.);distance=1.e25;
  if(discriminant<0.)return false;
  float root=sqrt(discriminant);distance=-along-root;
  if(distance<=minimum)distance=-along+root;
  if(distance<=minimum)return false;
  point=origin+ray*distance;normal=point/uSphereRadius;return true;
}
${NATURAL_RING_GLSL}
float gasRingCast(vec3 origin,vec3 ray,out vec3 point,out float distance){
  point=vec3(0.);distance=1.e25;
  if(!uRinged)return 0.;
  float lit;float alpha=naturalRingColumn(origin,ray,uRayMinimum,1.e15,false,distance,lit);
  if(alpha>0.)point=origin+ray*distance;
  return alpha;
}
float plasmaCast(vec3 origin,vec3 ray,out float nearest){
  nearest=1.e25;float opacity=0.;
  for(int loop=0;loop<3;loop++){
    vec3 anchor=uPlasmaAxes[loop];if(dot(anchor,anchor)<.5)continue;
    // Branch only on the fixed anchor. Avoid a degenerate meridian at poles.
    vec3 reference=abs(anchor.y)<.95?vec3(0.,1.,0.):vec3(1.,0.,0.);
    vec3 tangent=normalize(reference-anchor*dot(reference,anchor)),plane=cross(anchor,tangent);
    float denominator=dot(ray,plane);if(abs(denominator)<1.e-8)continue;
    vec3 center=anchor*.996;float t=dot(center-origin,plane)/denominator;
    if(t<=uRayMinimum)continue;
    vec3 delta=origin+ray*t-center;
    vec2 p=vec2(dot(delta,tangent),dot(delta,anchor))/uPlasmaRadii[loop];
    float angle=dot(p,p)>1.e-12?atan(p.y,p.x):0.,r=length(p),aa=clamp(fwidth(r),.003,.08);
    float offset=r-1.-sin(angle*7.+uPhase)*.014;
    float width=.016+aa;
    float alpha=exp(-offset*offset/(width*width))*.43*smoothstep(0.,.07,p.y);
    alpha*=.55+.45*sin(angle*11.+uPhase)*sin(angle*11.+uPhase);
    if(alpha>.002&&t<nearest){nearest=t;opacity=alpha;}
  }
  return opacity;
}
`;


export const COSMIC_BODY_SURFACE_GLSL = /* glsl */`
uniform sampler2D uSurface,uClouds,uStellar;
uniform bool uHasSurface,uHasClouds,uHasStellar;
uniform bool uHasStellarPhotosphere;
uniform vec4 uPhotosphereUV;
uniform vec3 uPhotosphereParameters;
uniform vec3 uCloudColorMean;
uniform sampler2D uHabitatRockColor,uHabitatRockNormal,uHabitatGroundColor,uHabitatGroundNormal;
uniform bool uHasHabitatMaterials;
uniform vec2 uHabitatMaterialTileSize;
uniform vec3 uHabitatRockColorMean,uHabitatGroundColorMean;
uniform vec3 uHabitatRockPhase,uHabitatGroundPhase;
${COSMIC_BODY_NOISE_GLSL}
float plateSeam(float p,float footprint){
  float edge=min(fract(p),1.-fract(p));
  return mix(1.-smoothstep(.003,.014+footprint,edge),.018,smoothstep(.12,.6,footprint));
}
vec2 bodyUV(vec3 n){
  float longitude=dot(n.xz,n.xz)>1.e-12?atan(n.z,n.x):0.;
  return vec2(longitude/BODY_TAU+uPhase,.5+asin(clamp(n.y,-1.,1.))/3.14159265359);
}
vec3 bodyMap(sampler2D map,vec2 uv){
  vec2 dx=dFdx(uv),dy=dFdy(uv);dx.x-=floor(dx.x+.5);dy.x-=floor(dy.x+.5);
  return textureGrad(map,uv,dx,dy).rgb;
}
// Value and analytic spatial derivative of the same cubic-interpolated field.
// The height and its material normal therefore cannot invent separate ridges.
vec4 ringNoiseGradient(vec3 p){
  vec3 i=floor(p),f=fract(p),s=f*f*(3.-2.*f),ds=6.*f*(1.-f);
  float a=bodyHash(i),b=bodyHash(i+vec3(1,0,0)),c=bodyHash(i+vec3(0,1,0)),d=bodyHash(i+vec3(1,1,0));
  float e=bodyHash(i+vec3(0,0,1)),g=bodyHash(i+vec3(1,0,1)),h=bodyHash(i+vec3(0,1,1)),j=bodyHash(i+vec3(1,1,1));
  float x00=mix(a,b,s.x),x10=mix(c,d,s.x),x01=mix(e,g,s.x),x11=mix(h,j,s.x);
  float z0=mix(x00,x10,s.y),z1=mix(x01,x11,s.y);
  return vec4(mix(z0,z1,s.z),
    mix(mix(b-a,d-c,s.y),mix(g-e,j-h,s.y),s.z)*ds.x,
    mix(x10-x00,x11-x01,s.z)*ds.y,(z1-z0)*ds.z);
}
vec4 ringWorldField(vec3 world,float scale,float footprint,bool ridge){
  vec4 field=ringNoiseGradient(world/scale);
  float mean=.5;
  if(ridge){
    float crest=1.-abs(field.x*2.-1.);
    field.yzw*=-4.*crest*sign(field.x-.5);
    field.x=crest*crest;mean=.55;
  }
  // Fade unresolved *heights and slopes*, without moving the field or changing
  // its phase. The ridge mean is applied after the nonlinear ridge transform.
  field=mix(field,vec4(mean,0.,0.,0.),smoothstep(.3,1.1,footprint/scale));
  field.yzw/=scale;
  return field;
}
vec4 ringRockRidge(vec3 world,float scale,float footprint){
  // One fixed anisotropic geological frame stretches and shears the ranges.
  // Transform the derivative back with the same Jacobian, not an unrelated
  // normal perturbation. The footprint bound includes that fixed stretch.
  vec3 a=vec3(.77,.16,.64),b=vec3(-.18,1.6,.27),c=vec3(-.41,.23,.49);
  vec4 field=ringWorldField(vec3(dot(world,a),dot(world,b),dot(world,c)),scale,footprint*2.,true);
  field.yzw=a*field.y+b*field.z+c*field.w;
  return field;
}
float ringDirectLight(vec3 point,vec3 geometricNormal,vec3 materialNormal){
  float diffuse=max(dot(materialNormal,uLight),0.);
  if(diffuse>.02){vec3 blocker,bn;float t;
    if(ringCast(point+geometricNormal*max(.35/uBodyRadius,1.e-7),uLight,max(.2/uBodyRadius,1.e-7),blocker,bn,t))diffuse*=.06;
  }
  return diffuse;
}
${RING_HABITAT_AIR_GLSL}
${RING_HABITAT_SHADOW_GLSL}
${RING_ENGINEERING_MATERIAL_GLSL}
${RING_HABITAT_SURFACE_GLSL}
vec3 ringSurface(vec3 point,vec3 geometricNormal,vec3 ray,float distance){
  vec3 radial=normalize(vec3(point.x,0.,point.z));
  if(ringTerrainHit||dot(geometricNormal,radial)<-.5)
    return habitatSurface(point,geometricNormal,ray,distance,uSections[0].x,ringTerrainHit?ringTerrainMaterialNormal:geometricNormal,ringTerrainRockCoverage);
  return engineeringSurface(point,geometricNormal,ray,distance);
}
${COSMIC_SPHERE_SURFACE_GLSL}
`;

// cloudColorMean is copied numeric metadata, validated at createCosmicBodies.
// Its unit default preserves low-level callers with uncalibrated modulation maps.
export function cosmicBodyUniforms({ surfaceTexture = null, cloudTexture = null, cloudColorMean = [1,1,1], stellarTexture = null, photosphereMaterial = null, habitatMaterials = null } = {}) {
  // This optional set is borrowed from the embedding app. The public engine
  // retains its procedural material path without game-owned image assets.
  // The slot owns this numeric metadata texture. Its three materials share it;
  // image maps remain borrowed. Row 0 stores catalogue lattice integers/depth;
  // row 1 stores normalized support spheres, outside uniform-vector storage.
  const habitatTerrain=createEmptyRingHabitatGeometryTexture();
  const ringLattices = new THREE.DataTexture(new Float32Array(RING_SECTION_CAPACITY * 2 * 4), RING_SECTION_CAPACITY, 2, THREE.RGBAFormat, THREE.FloatType);
  ringLattices.name = 'Cosmic ring lattice metadata';
  ringLattices.minFilter = THREE.NearestFilter;
  ringLattices.magFilter = THREE.NearestFilter;
  ringLattices.generateMipmaps = false;
  ringLattices.needsUpdate = true;
  return {
    ...createRingHabitatShadowUniforms(),
    uHabitatCloudNoise:{value:null},uHabitatCloudNormalizer:{value:1},
    uHabitatSampleIndex:{value:0},
    uHabitatWeatherMap:{value:null},uHabitatWeatherReady:{value:0},uHabitatWeatherBand:{value:new THREE.Vector2(0,1)},
    uHasHabitatMaterials:{value:habitatMaterials!==null},
    uHabitatRockColor:{value:habitatMaterials===null?null:habitatMaterials.rockColor},
    uHabitatRockNormal:{value:habitatMaterials===null?null:habitatMaterials.rockNormal},
    uHabitatGroundColor:{value:habitatMaterials===null?null:habitatMaterials.groundColor},
    uHabitatGroundNormal:{value:habitatMaterials===null?null:habitatMaterials.groundNormal},
    uHabitatMaterialTileSize:{value:new THREE.Vector2(habitatMaterials===null?1:habitatMaterials.rockTileSize,habitatMaterials===null?1:habitatMaterials.groundTileSize)},
    uHabitatRockPhase:{value:new THREE.Vector3()},uHabitatGroundPhase:{value:new THREE.Vector3()},
    uHabitatRockColorMean:{value:new THREE.Vector3().fromArray(habitatMaterials===null?[1,1,1]:habitatMaterials.rockColorMean)},
    uHabitatGroundColorMean:{value:new THREE.Vector3().fromArray(habitatMaterials===null?[1,1,1]:habitatMaterials.groundColorMean)},
    uHabitatClimate: {value:0}, uHabitatEcology:{value:new THREE.Vector3(RING_HABITAT_ECOLOGY[0].forestCeiling,RING_HABITAT_ECOLOGY[0].snowLine,RING_HABITAT_ECOLOGY[0].treeDensity)}, uHabitatTerrain:{value:habitatTerrain},uHabitatGroupCount:{value:0},
    uBodyKind: { value: 0 }, uBodyRadius: { value: 1 }, uSphereRadius: { value: 1 }, uPhase: { value: 0 }, uRayMinimum: { value: 0 }, uVisibility: { value: 1 },
    uBodyCenter: { value: new THREE.Vector3() }, uBodyFrame: { value: new THREE.Matrix3() },
    uLight: { value: new THREE.Vector3() }, uTint: { value: new THREE.Color() }, uRinged: { value: false },
    uRingLattices: { value: ringLattices }, uSectionCount: { value: 0 }, uSections: { value: Array.from({ length: RING_SECTION_CAPACITY }, () => new THREE.Vector4()) }, uGaps: { value: Array.from({ length: RING_SECTION_CAPACITY }, () => new THREE.Vector2()) },
    uPlasmaAxes: { value: Array.from({ length: 3 }, () => new THREE.Vector3()) }, uPlasmaRadii: { value: Array.from({ length: 3 }, () => new THREE.Vector2(1, 1)) },
    uSurface: { value: surfaceTexture }, uHasSurface: { value: Boolean(surfaceTexture) },
    uClouds: { value: cloudTexture }, uHasClouds: { value: Boolean(cloudTexture) },
    uCloudColorMean: { value: new THREE.Vector3().fromArray(cloudColorMean) },
    uStellar: { value: stellarTexture }, uHasStellar: { value: Boolean(stellarTexture) },
    uHasStellarPhotosphere:{value:photosphereMaterial!==null},
    uPhotosphereUV:{value:new THREE.Vector4().fromArray(photosphereMaterial===null?[0,0,1,1]:photosphereMaterial.uvRect)},
    uPhotosphereParameters:{value:new THREE.Vector3(photosphereMaterial===null?1:photosphereMaterial.linearLumaMean,photosphereMaterial===null?1:photosphereMaterial.tileGranules,photosphereMaterial===null?0:photosphereMaterial.maxLod)},
  };
}

export function setCosmicBody(uniforms, body) {
  const radius = body.radius;
  uniforms.uHabitatClimate.value=body.habitat?.climate??0; // Legacy bare rings use the temperate palette.
  const ecology=body.habitat?body.habitat.ecology:RING_HABITAT_ECOLOGY[0];
  uniforms.uHabitatEcology.value.set(ecology.forestCeiling,ecology.snowLine,ecology.treeDensity);
  const groups=body.shape.type==='compound'?body.shape.terrainGroups:undefined;
  const needsTerrain=Boolean(groups?.length),previousTerrain=uniforms.uHabitatTerrain.value;
  if(previousTerrain.userData.isHabitatFull!==needsTerrain){
    uniforms.uHabitatTerrain.value=needsTerrain?createRingHabitatGeometryTexture():createEmptyRingHabitatGeometryTexture();
    previousTerrain.dispose();
  }
  uniforms.uHabitatGroupCount.value=setRingHabitatGeometry(uniforms.uHabitatTerrain.value,groups,radius);
  const ringLattices = uniforms.uRingLattices.value, latticeData = ringLattices.image.data;
  const previousSectionCount = uniforms.uSectionCount.value;
  let latticeChanged = false;
  uniforms.uBodyKind.value = BODY_KINDS[body.kind];
  uniforms.uBodyRadius.value = radius;
  uniforms.uBodyCenter.value.fromArray(body.center).divideScalar(radius);
  uniforms.uBodyFrame.value.fromArray(body.frame);
  if(uniforms.uHasHabitatMaterials.value){
    // Reduce the camera origin to a tile phase before float32 upload. The
    // shader adds the ray hit offset, retaining the same body-fixed texture.
    const c=body.center,f=body.frame,phase=body.phase;
    const x=-(f[0]*c[0]+f[3]*c[1]+f[6]*c[2])+phase*19013;
    const y=-(f[1]*c[0]+f[4]*c[1]+f[7]*c[2])+phase*7301;
    const z=-(f[2]*c[0]+f[5]*c[1]+f[8]*c[2])+phase*11027;
    const tiles=uniforms.uHabitatMaterialTileSize.value,rx=x/tiles.x,ry=y/tiles.x,rz=z/tiles.x;
    const gx=x/tiles.y,gy=y/tiles.y,gz=z/tiles.y;
    uniforms.uHabitatRockPhase.value.set(rx-Math.floor(rx),ry-Math.floor(ry),rz-Math.floor(rz));
    uniforms.uHabitatGroundPhase.value.set(gx-Math.floor(gx),gy-Math.floor(gy),gz-Math.floor(gz));
  }
  uniforms.uLight.value.fromArray(body.light).normalize();
  uniforms.uTint.value.fromArray(body.tint);
  uniforms.uPhase.value = body.phase;
  uniforms.uVisibility.value = body.visibility ?? 1;
  uniforms.uRinged.value = body.ringed === true;
  uniforms.uSectionCount.value = body.shape.type === 'compound' ? body.shape.parts.length : 0;
  if (body.shape.type === 'sphere') uniforms.uSphereRadius.value = body.shape.radius / radius;
  else for (let i = 0; i < body.shape.parts.length; i++) {
    const part = body.shape.parts[i];
    uniforms.uSections.value[i].set(part.innerRadius / radius, part.outerRadius / radius, part.minY / radius, part.maxY / radius);
    const lattice=part.surfaceLattice;
    uniforms.uGaps.value[i].set(part.gapCenter, part.gapHalfAngle);
    // Generated rings use <4096 columns, <128 rows and 24-bit seeds. Both
    // packed integers therefore survive float32 upload exactly. In particular
    // the admitted endpoints must not be recomputed from the rounded gap.
    const offset = i * 4, counts = lattice ? lattice.columns * 128 + lattice.rows : 0;
    // A negative seed word carries the tier bit. -seed-1 also represents a
    // tiered zero seed; both ends of the 24-bit range remain exact float32.
    const seed = lattice ? (lattice.tiered ? -lattice.seed-1 : lattice.seed) : 0;
    const admitted = lattice ? lattice.firstColumn * 4096 + lattice.lastColumn : 0;
    const depth = lattice ? Math.fround((lattice.outerRadius - lattice.innerRadius) / radius) : 0;
    if (latticeData[offset] !== counts || latticeData[offset + 1] !== seed || latticeData[offset + 2] !== admitted || latticeData[offset + 3] !== depth) {
      latticeData[offset] = counts; latticeData[offset + 1] = seed; latticeData[offset + 2] = admitted; latticeData[offset + 3] = depth;
      latticeChanged = true;
    }
    const outerRadius=lattice?lattice.outerRadius:part.outerRadius;
    const middleY = (part.minY + part.maxY) * .5;
    let supportX=0,supportZ=0,supportRadius;
    if (part.gapHalfAngle > Math.PI * .5) {
      const angle = part.gapCenter + Math.PI, halfAngle = Math.PI - part.gapHalfAngle;
      const middleRadius = (part.innerRadius + outerRadius) * .5;
      const radialReach = (outerRadius - part.innerRadius) * .5 + outerRadius * (1 - Math.cos(halfAngle));
      const tangentReach = outerRadius * Math.sin(halfAngle);
      supportX=Math.cos(angle)*middleRadius/radius;supportZ=Math.sin(angle)*middleRadius/radius;
      supportRadius=Math.hypot(radialReach,tangentReach,(part.maxY-part.minY)*.5)/radius;
    } else {
      supportRadius=Math.hypot(outerRadius,(part.maxY-part.minY)*.5)/radius;
    }
    // Match the former uniform upload's float32 values. Comparing the rounded
    // values avoids scheduling another texture upload for unchanged doubles.
    supportX=Math.fround(supportX);supportZ=Math.fround(supportZ);
    const supportY=Math.fround(middleY/radius);supportRadius=Math.fround(supportRadius);
    const supportOffset=RING_SECTION_CAPACITY*4+offset;
    if(latticeData[supportOffset]!==supportX||latticeData[supportOffset+1]!==supportY||
      latticeData[supportOffset+2]!==supportZ||latticeData[supportOffset+3]!==supportRadius){
      latticeData[supportOffset]=supportX;latticeData[supportOffset+1]=supportY;
      latticeData[supportOffset+2]=supportZ;latticeData[supportOffset+3]=supportRadius;latticeChanged=true;
    }
  }
  // Clear only retired sections when a slot changes shape, rather than
  // scanning every texel or uploading an unchanged recipe on every frame.
  for (let i = uniforms.uSectionCount.value * 4; i < previousSectionCount * 4; i++) {
    if(latticeData[i]!==0){latticeData[i]=0;latticeChanged=true;}
    const supportOffset=RING_SECTION_CAPACITY*4+i;
    if(latticeData[supportOffset]!==0){latticeData[supportOffset]=0;latticeChanged=true;}
  }
  if (latticeChanged) ringLattices.needsUpdate = true;
  for (let i = 0; i < 3; i++) {
    const prominence = body.prominences?.[i];
    if (prominence) {
      uniforms.uPlasmaAxes.value[i].fromArray(prominence.axis);
      uniforms.uPlasmaRadii.value[i].fromArray(prominence.radii);
    } else uniforms.uPlasmaAxes.value[i].set(0, 0, 0);
  }
}
