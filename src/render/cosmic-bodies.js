import {createRingHabitatVegetation} from './ring-habitat-vegetation.js';
import {createEmptyRingHabitatGeometryTexture} from './ring-habitat-geometry.js';
import {COSMIC_WORLD_SCENE_DEPTH_GLSL} from './cosmic-scene-depth.js';
import * as THREE from 'three';
import { COSMIC_DEPTH_GLSL } from '../cosmic-structures.js';
import { COSMIC_BODY_INTERSECTIONS_GLSL, COSMIC_BODY_SURFACE_GLSL, COSMIC_BODY_NOISE_GLSL, cosmicBodyUniforms, setCosmicBody } from './distant-landmark.js';
import {RING_HABITAT_AIR_GLSL,RING_HABITAT_ATMOSPHERE_GLSL} from './ring-habitat-atmosphere.js';

const vertexShader = /* glsl */`
out vec3 worldRay;
uniform mat4 uInverseProjection;
uniform mat3 uCameraRotation;
uniform vec4 uScreenBounds;
void main(){
  vec2 ndc=mix(uScreenBounds.xy,uScreenBounds.zw,position.xy*.5+.5);
  worldRay=uCameraRotation*(uInverseProjection*vec4(ndc,1.,1.)).xyz;
  gl_Position=vec4(ndc,0.,1.);
}`;
const commonFragment = /* glsl */`
precision highp float;
precision highp int;
in vec3 worldRay;
out vec4 bodyColor;
#define gl_FragColor bodyColor
uniform mat4 projectionMatrix;
uniform mat3 uViewRotation;
uniform float uCameraNear;
${COSMIC_DEPTH_GLSL}
${COSMIC_BODY_INTERSECTIONS_GLSL}
// Projection uses a camera-relative direction, so floating origins and camera
// rotation do not move the object. Only radial drawing depth is compressed;
// intersections and perspective size always use physical world coordinates.
void bodyDepth(vec3 direction,float physicalDistance){
  vec3 viewPoint=uViewRotation*direction*cosmicDrawDistance(physicalDistance);
  vec4 clip=projectionMatrix*vec4(viewPoint,1.);
  #ifdef USE_REVERSED_DEPTH_BUFFER
    gl_FragDepth=clip.z/clip.w;
  #else
    gl_FragDepth=.5*clip.z/clip.w+.5;
  #endif
}
`;
const opaqueFragment = commonFragment + COSMIC_BODY_SURFACE_GLSL + /* glsl */`
void main(){
  vec3 direction=normalize(worldRay),ray=uBodyFrame*direction,origin=-uBodyFrame*uBodyCenter;
  float minimum=uCameraNear/uBodyRadius/max(-(uViewRotation*direction).z,1.e-8);
  vec3 point,normal;float distance;
  if(!bodyCast(origin,ray,minimum,point,normal,distance))discard;
  bodyDepth(direction,distance*uBodyRadius);
  vec3 color=uBodyKind==1?ringSurface(point,normal,ray,distance):sphereSurface(point,normal,ray,distance);
  // Exhausting the finite geometry traversal is visibly invalid, never a
  // plausible smooth wall with silently omitted physical plates.
  if(ringGeometryOverflow)color=vec3(10.,0.,10.);
  bodyColor=vec4(color,uVisibility);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;
const overlayFragment = commonFragment + /* glsl */`
void main(){
  vec3 direction=normalize(worldRay),ray=uBodyFrame*direction,origin=-uBodyFrame*uBodyCenter;
  vec3 point;float distance,alpha;vec3 color;
  if(uBodyKind==2){
    alpha=gasRingCast(origin,ray,point,distance);
    float along=dot(-point,uLight);
    float shadow=along>0.?1.-smoothstep(.97,1.02,length(cross(point,uLight))):0.;
    color=uTint*(.045+.5*abs(uLight.y))*(1.-shadow*.95);
  }else{
    alpha=plasmaCast(origin,ray,distance);
    color=mix(vec3(1.,.55,.25),vec3(.35,.6,1.),step(uTint.r,uTint.b))*.7;
  }
  float minimum=uCameraNear/uBodyRadius/max(-(uViewRotation*direction).z,1.e-8);
  if(alpha<=.002||distance<=minimum)discard;
  // The far transparent LOD no longer writes the photosphere's depth. Retain
  // its own occultation of far-side decorations within this same entity.
  if(uVisibility<1.){
    vec3 solidPoint,solidNormal;float solidDistance;
    if(bodyCast(origin,ray,minimum,solidPoint,solidNormal,solidDistance)&&solidDistance<distance)discard;
  }
  bodyDepth(direction,distance*uBodyRadius);
  bodyColor=vec4(color,alpha*uVisibility);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// A separate optical layer owns its ray interval and depth. Mixing it with a
// planetary-ring plane gives two unrelated surfaces one depth and cuts the
// atmosphere at the plane. The exponential shell is an artistic single-scatter
// approximation; it is transparent and does not change the solid boundary.
const atmosphereFragment = commonFragment + COSMIC_WORLD_SCENE_DEPTH_GLSL + COSMIC_BODY_NOISE_GLSL + RING_HABITAT_AIR_GLSL + RING_HABITAT_ATMOSPHERE_GLSL + /* glsl */`
void main(){
  vec3 direction=normalize(worldRay),ray=uBodyFrame*direction,origin=-uBodyFrame*uBodyCenter;
  float minimum=uCameraNear/uBodyRadius/max(-(uViewRotation*direction).z,1.e-8);
  float maximum=sceneWorldPhysicalLimit(direction)/uBodyRadius;
  if(uBodyKind==1){
    vec3 color;float alpha,distance;
    if(!habitatAtmosphere(origin,ray,minimum,maximum,color,alpha,distance))discard;
    bodyDepth(direction,distance*uBodyRadius);
    bodyColor=vec4(color,alpha*uVisibility);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    return;
  }
  float height=.006*uSphereRadius,outer=uSphereRadius+height;
  float along=dot(origin,ray),perpendicular=dot(cross(origin,ray),cross(origin,ray));
  float disc=outer*outer-perpendicular;if(disc<=0.)discard;
  float root=sqrt(disc),lo=max(minimum,-along-root),hi=min(-along+root,maximum);
  if(hi<=lo)discard;
  float solidDisc=uSphereRadius*uSphereRadius-perpendicular;
  if(solidDisc>=0.){float front=-along-sqrt(solidDisc);if(front>minimum)hi=min(hi,front);}
  if(hi<=lo)discard;
  float stepSize=(hi-lo)/8.,transmittance=1.;vec3 radiance=vec3(0.);
  float phase=.75*(1.+pow(dot(ray,uLight),2.));
  for(int i=0;i<8;i++){
    vec3 p=origin+ray*(lo+(float(i)+.5)*stepSize);
    float r=length(p),density=exp(-max(0.,r-uSphereRadius)/(height*.2));
    float extinction=density*stepSize/height*.3,absorbed=1.-exp(-extinction);
    float zenith=dot(p/r,uLight),sunPerpendicular=dot(cross(p,uLight),cross(p,uLight));
    float lit=zenith>0.||sunPerpendicular>uSphereRadius*uSphereRadius?1.:0.;
    vec3 scatter=mix(uTint*vec3(.57,.67,.86),vec3(.21,.36,.62),.35);
    radiance+=scatter*(.01+lit*phase)*absorbed*transmittance;
    transmittance*=1.-absorbed;
  }
  float alpha=(1.-transmittance)*uVisibility;if(alpha<=.001)discard;
  // Outside the shell, its entry is behind foreground geometry. From inside,
  // use the column end so the whole distant column cannot wash over a ship.
  bodyDepth(direction,(length(origin)>outer?lo:hi)*uBodyRadius);
  bodyColor=vec4(radiance/max(1.-transmittance,.00001),alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function supportRadius(body) {
  if (body.kind === 'gas-giant') return Math.max(body.shape.radius*1.006,body.ringed?body.radius*2.1:0);
  if (body.shape.type === 'compound') {
    let support = 0;
    for (const part of body.shape.parts) support = Math.max(support, Math.hypot(part.surfaceLattice?.outerRadius??part.outerRadius, Math.max(Math.abs(part.minY), Math.abs(part.maxY))));
    if(body.shape.terrainGroups)for(const cluster of body.shape.terrainGroups) support=Math.max(support,Math.hypot(cluster.center[0],cluster.center[1],cluster.center[2])+cluster.radius);
    return support;
  }
  let support = body.shape.radius;
  if (body.kind === 'stellar-giant' && body.prominences) for (const prominence of body.prominences)
    support = Math.max(support, body.radius * Math.hypot(.996 + prominence.radii[1], prominence.radii[0]));
  return support;
}

// Project a conservative camera-aligned bounding box of the physical sphere.
// Objects meeting the near plane use the full screen. Intersections still use
// the actual shape; this only limits fragments that could never hit it.
function screenBounds(body, camera, viewRotation, out) {
  const p = body.center, f = viewRotation.elements, radius = supportRadius(body);
  const x = f[0] * p[0] + f[3] * p[1] + f[6] * p[2];
  const y = f[1] * p[0] + f[4] * p[1] + f[7] * p[2];
  const forward = -(f[2] * p[0] + f[5] * p[1] + f[8] * p[2]);
  if (forward + radius <= camera.near) return false;
  if (forward - radius <= camera.near) { out.set(-1, -1, 1, 1); return true; }
  const near = forward - radius, far = forward + radius, projection = camera.projectionMatrix.elements;
  const minX = Math.min((x - radius) / near, (x - radius) / far) * projection[0] - projection[8];
  const maxX = Math.max((x + radius) / near, (x + radius) / far) * projection[0] - projection[8];
  const minY = Math.min((y - radius) / near, (y - radius) / far) * projection[5] - projection[9];
  const maxY = Math.max((y + radius) / near, (y + radius) / far) * projection[5] - projection[9];
  if (minX > 1 || maxX < -1 || minY > 1 || maxY < -1) return false;
  out.set(Math.max(-1, minX), Math.max(-1, minY), Math.min(1, maxX), Math.min(1, maxY));
  return true;
}

/** Camera-relative physical solids and their optional translucent decoration.
 * Textures are borrowed; the caller retains their ownership. No camera-following
 * scaling, scene origin changes, or shape reconstruction occurs here. Slots grow
 * only to the active catalogue query's peak count, never with visited body IDs,
 * and are released together. The caller owns that bounded catalogue query.
 */
export function createCosmicBodies(options = {}) {
  const group = new THREE.Group();
  group.name = 'Physical cosmic body';
  group.visible = false;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const entries = [];
  const createEntry = () => {
    const uniforms = cosmicBodyUniforms(options);
    uniforms.uInverseProjection = { value: new THREE.Matrix4() };
    uniforms.uCameraRotation = { value: new THREE.Matrix3() };
    uniforms.uViewRotation = { value: new THREE.Matrix3() };
    uniforms.uCameraNear = { value: .5 };
    uniforms.uPixelAngle = { value: .001 };
    uniforms.uScreenBounds = { value: new THREE.Vector4(-1, -1, 1, 1) };
    uniforms.uDensity={value:1};
    uniforms.uSceneDepth={value:null};uniforms.uHasSceneDepth={value:0};
    uniforms.uDepthResolution={value:new THREE.Vector2(1,1)};
    uniforms.uCameraNearFar={value:new THREE.Vector2(.5,220000)};
    const opaqueMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, uniforms, vertexShader, fragmentShader: opaqueFragment,
      depthTest: true, depthWrite: true, transparent: false,
    });
    const overlayMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, uniforms, vertexShader, fragmentShader: overlayFragment,
      depthTest: true, depthWrite: false, transparent: true,
    });
    const atmosphereMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, uniforms, vertexShader, fragmentShader: atmosphereFragment,
      depthTest: true, depthWrite: false, transparent: true,
    });
    const opaque = new THREE.Mesh(geometry, opaqueMaterial), overlay = new THREE.Mesh(geometry, overlayMaterial);
    const atmosphere = new THREE.Mesh(geometry,atmosphereMaterial);
    atmosphere.name='Cosmic optical atmosphere';atmosphere.frustumCulled=false;
    const vegetation=createRingHabitatVegetation();
    atmosphere.visible=false;opaque.add(atmosphere,vegetation);
    // The existing volume pass owns the borrowed opaque-depth texture. Clip
    // scattering at actual foreground geometry, rather than using a distant
    // transparent carrier that can fight the floor or cover the ship.
    atmosphere.userData.setSceneDepth=(texture,width,height,viewCamera)=>{
      uniforms.uSceneDepth.value=texture;uniforms.uHasSceneDepth.value=texture?1:0;
      if(texture){uniforms.uDepthResolution.value.set(width,height);uniforms.uCameraNearFar.value.set(viewCamera.near,viewCamera.far);}
    };
    opaque.name = 'Cosmic solid surface'; overlay.name = 'Cosmic translucent rings and prominences';
    opaque.frustumCulled = false; overlay.frustumCulled = false;
    opaque.renderOrder = 2; overlay.renderOrder = 2;
    group.add(opaque, overlay);
    const entry = { uniforms, opaque, overlay, atmosphere, vegetation, active:false,vegetationFrame:{body:null,camera:null,viewportHeight:1,pixelRatio:1} };
    entries.push(entry);
    return entry;
  };
  createEntry();
  let disposed = false;
  const retireEntry=entry=>{
    entry.opaque.visible=false;entry.overlay.visible=false;entry.atmosphere.visible=false;
    if(!entry.active)return;
    entry.active=false;
    entry.vegetationFrame.body=null;entry.vegetation.userData.update(entry.vegetationFrame);
    const terrain=entry.uniforms.uHabitatTerrain.value;
    if(terrain.userData.isHabitatFull){terrain.dispose();entry.uniforms.uHabitatTerrain.value=createEmptyRingHabitatGeometryTexture();}
    entry.uniforms.uHabitatGroupCount.value=0;
  };
  const updateEntry = (entry, body, camera, viewportHeight, pixelRatio) => {
    const { uniforms, opaque, overlay, atmosphere } = entry;
    const visibility = body.visibility ?? 1;
    if (visibility <= 0) { retireEntry(entry); return; }
    entry.active=true;
    const partial = visibility < 1;
    if (opaque.material.transparent !== partial) {
      opaque.material.transparent = partial;
      opaque.material.depthWrite = !partial;
      opaque.material.needsUpdate = true;
    }
    const distance = Math.hypot(body.center[0], body.center[1], body.center[2]);
    opaque.renderOrder = partial ? -distance : 2;
    overlay.renderOrder = -distance;
    // Habitat air is a foreground optical medium, including when the camera
    // is inside the ring. Sorting it by the remote ring centre puts ordinary
    // zero-order transparent stars on top of opaque clouds. Composite after
    // the scenery; its fragment depth still protects nearer opaque geometry.
    atmosphere.renderOrder = body.kind==='ring'?3:-distance;
    uniforms.uViewRotation.value.setFromMatrix4(camera.matrixWorldInverse);
    const visible = screenBounds(body, camera, uniforms.uViewRotation.value, uniforms.uScreenBounds.value);
    opaque.visible = visible;
    overlay.visible = visible && (body.kind === 'gas-giant' && body.ringed === true || body.kind === 'stellar-giant' && body.prominences?.length > 0);
    atmosphere.visible=visible&&(body.kind==='gas-giant'||body.kind==='ring'&&body.shape.parts.length>=3);
    if (!visible) return;
    setCosmicBody(uniforms, body);
    uniforms.uInverseProjection.value.copy(camera.projectionMatrixInverse);
    uniforms.uCameraRotation.value.setFromMatrix4(camera.matrixWorld);
    uniforms.uCameraNear.value = camera.near;
    uniforms.uRayMinimum.value = camera.near / body.radius;
    uniforms.uPixelAngle.value = 2 / (camera.projectionMatrix.elements[5] * viewportHeight * pixelRatio);
    const vegetationFrame=entry.vegetationFrame;
    vegetationFrame.body=body;vegetationFrame.camera=camera;vegetationFrame.viewportHeight=viewportHeight;vegetationFrame.pixelRatio=pixelRatio;
    entry.vegetation.userData.update(vegetationFrame);
  };
  group.userData.update = ({ body = null, bodies = null, camera, viewportHeight, pixelRatio = 1 }) => {
    if (disposed) return;
    const count = bodies === null ? Number(body !== null) : bodies.length;
    group.visible = count > 0;
    if (count === 0) {for(const entry of entries)retireEntry(entry);return;}
    camera.updateWorldMatrix(true, false);
    for (let i = 0; i < count; i++) updateEntry(entries[i] || createEntry(), bodies === null ? body : bodies[i], camera, viewportHeight, pixelRatio);
    for (let i = count; i < entries.length; i++)retireEntry(entries[i]);
  };
  Object.defineProperty(group.userData,'vegetationCount',{get(){
    let count=0;for(const entry of entries)if(entry.opaque.visible&&entry.vegetation.visible)count+=entry.vegetation.userData.stats.instances;
    return count;
  }});
  group.userData.dispose = () => {
    if (disposed) return;
    disposed = true;
    group.visible = false;
    geometry.dispose();
    for (const entry of entries) { entry.opaque.material.dispose(); entry.overlay.material.dispose(); entry.atmosphere.material.dispose();entry.vegetation.userData.dispose();entry.vegetationFrame.body=null;entry.uniforms.uRingLattices.value.dispose();entry.uniforms.uHabitatTerrain.value.dispose();entry.uniforms.uSceneDepth.value=null;entry.opaque.clear(); }
    entries.length = 0;
    group.clear();
  };
  return group;
}
