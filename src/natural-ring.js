/** Fixed, sparse natural-ring solids and a finite unresolved-micrograin layer.
 * STATIC_NO_ORBIT: no orbit/gravity evolution, no shader motion. Lengths are L.
 */
import {SolidQueryFailure as NaturalRingQueryFailure} from './solid-geometry.js';
export {SolidQueryFailure as NaturalRingQueryFailure} from './solid-geometry.js';
import {hashSeed,randomFromSeed} from './random.js';
import {buildTerrainMesh} from './mesh-terrain.js';
import {cosmicSolidsInBounds} from './cosmic-bodies.js';

export const NATURAL_RING = Object.freeze({revision:1,mode:'STATIC_NO_ORBIT',tile:512,slots:8,
  inner:1.25,outer:2.1,gap:1.65,gapWidth:.025,halfHeight:64,maxRockRadius:32,
  visibleTiles:81,visibleCapacity:648,queryTiles:256,queryCapacity:2048,cacheTiles:256,
  fadeStart:1400,fadeEnd:1800,maxParentRadius:1200000});
const RADII=[3,8,18,32],WEIGHTS=[.45,.32,.18,.05];
const TAU=Math.PI*2;
const faces=[[0,11,5],[0,5,1],[0,1,7],[0,7,10],[0,10,11],[1,5,9],[5,11,4],[11,10,2],[10,7,6],[7,1,8],[3,9,4],[3,4,2],[3,2,6],[3,6,8],[3,8,9],[4,9,5],[2,4,11],[6,2,10],[8,6,7],[9,8,1]];
function randomFrame(random){
  // Uniform unit quaternion, converted to the shared world-to-local frame.
  const u=random(),a=random()*TAU,b=random()*TAU;
  const x=Math.sqrt(1-u)*Math.sin(a),y=Math.sqrt(1-u)*Math.cos(a),z=Math.sqrt(u)*Math.sin(b),w=Math.sqrt(u)*Math.cos(b);
  return [1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w),2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w),2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)];
}
function makePrototypes(){
  const t=(1+Math.sqrt(5))/2;
  const unit=[[-1,t,0],[1,t,0],[-1,-t,0],[1,-t,0],[0,-1,t],[0,1,t],[0,-1,-t],[0,1,-t],[t,0,-1],[t,0,1],[-t,0,-1],[-t,0,1]];
  return RADII.map((radius,type)=>{
    const random=randomFromSeed(`natural-ring-v1:prototype:${type}`);
    const vertices=unit.map(p=>{const k=radius*(.87+random()*.13)/Math.hypot(...p);return p.map(v=>v*k);});
    const normals=vertices.map(p=>{const k=1/Math.hypot(...p);return p.map(v=>v*k);});
    return buildTerrainMesh({center:[0,0,0],radius,vertices,normals,faces:faces.map(f=>f.slice())});
  });
}
// Tiny immutable shared shapes, not one BVH/geometry per rock or visited body.
const freeze=value=>{if(value&&typeof value==='object'&&!Object.isFrozen(value)){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;};
export const NATURAL_RING_PROTOTYPES=freeze(makePrototypes());
let meanProjectedArea=0;
for(let k=0;k<4;k++){
  let area=0;const mesh=NATURAL_RING_PROTOTYPES[k];
  for(const f of mesh.faces){const a=mesh.vertices[f[0]],b=mesh.vertices[f[1]],c=mesh.vertices[f[2]];
    const x=b[0]-a[0],y=b[1]-a[1],z=b[2]-a[2],u=c[0]-a[0],v=c[1]-a[1],w=c[2]-a[2];
    area+=Math.hypot(y*w-z*v,z*u-x*w,x*v-y*u)*.5;}
  meanProjectedArea+=WEIGHTS[k]*area*.25;
}
// Expected projected coarse coverage for isotropic orientations before admission.
// A small mean subtraction, not exact per-pixel optical energy conservation.
export const NATURAL_RING_COARSE_COLUMN=NATURAL_RING.slots*meanProjectedArea/NATURAL_RING.tile**2;
export function naturalRingReferenceAlpha(r){
  if(r<NATURAL_RING.inner||r>NATURAL_RING.outer)return 0;
  const gap=(r-NATURAL_RING.gap)/NATURAL_RING.gapWidth;
  return (.62+.15*Math.sin(r*330))*(1-.8*Math.exp(-gap*gap))*.72;
}
export function naturalRingMicroTau(r,nearWeight=0){
  const alpha=naturalRingReferenceAlpha(r);
  return -Math.log1p(-alpha)-NATURAL_RING_COARSE_COLUMN*alpha*nearWeight;
}
export function describeNaturalRing(body){
  if(body.kind!=='gas-giant'||body.ringed!==true)return null;
  if(!(Number.isFinite(body.radius)&&body.radius>0&&body.radius<=NATURAL_RING.maxParentRadius)
    ||typeof body.id!=='string'||!Array.isArray(body.frame)||body.frame.length!==9||!body.frame.every(Number.isFinite))
    throw new RangeError('Invalid natural ring parent radius/frame');
  return {parentId:body.id,radius:body.radius,inner:body.radius*NATURAL_RING.inner,
    outer:body.radius*NATURAL_RING.outer,halfHeight:NATURAL_RING.halfHeight,mode:NATURAL_RING.mode};
}
function radialInterval(ox,oz,dx,dz,radius,minimum,maximum,out){
  const a=dx*dx+dz*dz,b=ox*dx+oz*dz,c=ox*ox+oz*oz-radius*radius;
  if(a===0){if(c>=0)return false;out[0]=minimum;out[1]=maximum;return true;}
  const cross=ox*dz-oz*dx,disc=a*radius*radius-cross*cross;
  if(disc<=0)return false;
  const root=Math.sqrt(disc),q=-b-(b>=0?root:-root);
  const first=q/a,second=c/q;
  out[0]=Math.max(minimum,Math.min(first,second));out[1]=Math.min(maximum,Math.max(first,second));
  return out[1]>out[0];
}
export function createNaturalRingOpticalWorkspace(){return {outer:new Float64Array(2),inner:new Float64Array(2),intervals:new Float64Array(4),result:{alpha:0,opticalDepth:0,nearest:Infinity,intervalCount:0}};}
/** At most two exact finite annular-slab intervals; directions need not be unit. */
export function naturalRingIntervals(origin,ray,radius,minimum,maximum,w){
  if(!Array.isArray(origin)||!Array.isArray(ray)||origin.length!==3||ray.length!==3||!origin.every(Number.isFinite)||!ray.every(Number.isFinite)
    ||Math.hypot(...ray)===0||!Number.isFinite(radius)||radius<=0||!Number.isFinite(minimum)||!Number.isFinite(maximum)||minimum<0||maximum<minimum)throw new RangeError('Invalid natural ring optical ray interval');
  const out=w.intervals;out.fill(0);let lo=minimum,hi=maximum;
  if(ray[1]===0){if(Math.abs(origin[1])>=NATURAL_RING.halfHeight)return 0;}
  else {const a=(-NATURAL_RING.halfHeight-origin[1])/ray[1],b=(NATURAL_RING.halfHeight-origin[1])/ray[1];lo=Math.max(lo,Math.min(a,b));hi=Math.min(hi,Math.max(a,b));}
  if(hi<=lo||!radialInterval(origin[0],origin[2],ray[0],ray[2],radius*NATURAL_RING.outer,lo,hi,w.outer))return 0;
  lo=w.outer[0];hi=w.outer[1];
  if(!radialInterval(origin[0],origin[2],ray[0],ray[2],radius*NATURAL_RING.inner,lo,hi,w.inner)){
    out[0]=lo;out[1]=hi;return 1;
  }
  let count=0;
  if(w.inner[0]>lo){out[0]=lo;out[1]=w.inner[0];count++;}
  if(w.inner[1]<hi){out[count*2]=w.inner[1];out[count*2+1]=hi;count++;}
  return count;
}
/** The same fixed eight-cell/interval quadrature as the shader; no light transport claim. */
export function naturalRingOpticalDepth(origin,ray,radius,minimum,maximum,resolvedNear,w){
  const count=naturalRingIntervals(origin,ray,radius,minimum,maximum,w),out=w.result;
  let tau=0;const speed=Math.hypot(...ray);
  for(let segment=0;segment<count;segment++){
    const lo=w.intervals[segment*2],hi=w.intervals[segment*2+1],step=(hi-lo)/8;
    for(let i=0;i<8;i++){
      const t=lo+(i+.5)*step,x=origin[0]+ray[0]*t,z=origin[2]+ray[2]*t;
      let f=Math.max(0,Math.min(1,(t*speed-NATURAL_RING.fadeStart)/(NATURAL_RING.fadeEnd-NATURAL_RING.fadeStart)));f=f*f*(3-2*f);
      tau+=naturalRingMicroTau(Math.hypot(x,z)/radius,resolvedNear?1-f:0)*step*speed/(2*NATURAL_RING.halfHeight);
    }
  }
  out.alpha=-Math.expm1(-tau);out.opticalDepth=tau;out.nearest=count?w.intervals[0]:Infinity;out.intervalCount=count;return out;
}
function makeRecord(){return {id:'',parentId:'',role:'natural-ring-debris',mode:NATURAL_RING.mode,
  position:[0,0,0],frame:new Array(9).fill(0),localPosition:[0,0,0],localFrame:new Array(9).fill(0),
  boundsRadius:0,prototype:0,shape:null};}
export function createNaturalRingQueryWorkspace(capacity=NATURAL_RING.queryCapacity){
  if(!Number.isInteger(capacity)||capacity<1||capacity>NATURAL_RING.queryCapacity)throw new RangeError('Invalid natural ring result capacity');
  return {records:Array.from({length:capacity},makeRecord),results:[],localMin:[0,0,0],localMax:[0,0,0],
    count:0,tiles:0};
}
function matrixProduct(a,b,out){for(let col=0;col<3;col++)for(let row=0;row<3;row++)out[col*3+row]=a[row]*b[col*3]+a[3+row]*b[col*3+1]+a[6+row]*b[col*3+2];}
function copyRecord(body,record,out){
  out.id=record.id;out.parentId=body.id;out.prototype=record.prototype;out.boundsRadius=record.radius;out.shape=record.shape;
  const f=body.frame,p=record.position;
  for(let axis=0;axis<3;axis++){
    out.position[axis]=body.position[axis]+f[axis*3]*p[0]+f[axis*3+1]*p[1]+f[axis*3+2]*p[2];
    out.localPosition[axis]=p[axis];
  }
  for(let i=0;i<9;i++)out.localFrame[i]=record.frame[i];
  matrixProduct(record.frame,body.frame,out.frame);
}
function toLocalBounds(body,bounds,min,max){
  for(let axis=0;axis<3;axis++){min[axis]=Infinity;max[axis]=-Infinity;}
  const f=body.frame;
  for(let corner=0;corner<8;corner++){
    const x=(corner&1?bounds.max[0]:bounds.min[0])-body.position[0];
    const y=(corner&2?bounds.max[1]:bounds.min[1])-body.position[1];
    const z=(corner&4?bounds.max[2]:bounds.min[2])-body.position[2];
    for(let axis=0;axis<3;axis++){const value=f[axis]*x+f[3+axis]*y+f[6+axis]*z;min[axis]=Math.min(min[axis],value);max[axis]=Math.max(max[axis],value);}
  }
}
function intersectsRecord(body,record,bounds){
  const f=body.frame,p=record.position,r=record.radius;
  for(let axis=0;axis<3;axis++){
    const value=body.position[axis]+f[axis*3]*p[0]+f[axis*3+1]*p[1]+f[axis*3+2]*p[2];
    if(value+r<bounds.min[axis]||value-r>bounds.max[axis])return false;
  }
  return true;
}
function finiteBounds(b){if(!b||!Array.isArray(b.min)||!Array.isArray(b.max)||b.min.length!==3||b.max.length!==3)return false;for(let i=0;i<3;i++)if(!Number.isFinite(b.min[i])||!Number.isFinite(b.max[i])||b.min[i]>b.max[i])return false;return true;}
/** Instance-owned bounded tile cache and query work. Public snapshots are separate. */
export function createNaturalRingField({seed='lonelysky',parentsInBounds=cosmicSolidsInBounds,admitTile=null,prototypes=NATURAL_RING_PROTOTYPES,renderAssets=null}={}){
  if(!Array.isArray(prototypes)||prototypes.length!==4||prototypes.some((mesh,i)=>mesh.radius!==RADII[i]||!Array.isArray(mesh.nodes)||!Array.isArray(mesh.faces)))throw new TypeError('Natural ring requires four validated borrowed terrain prototypes at radii 3/8/18/32');
  if(typeof seed!=='string'||typeof parentsInBounds!=='function')throw new TypeError('Natural ring seed/provider required');
  const parents=new Map(),queue=new Array(NATURAL_RING.cacheTiles);let head=0,size=0,disposed=false,revision=0;
  let discoveryIndex=null,discovery=[];
  const discoveryBounds={min:[0,0,0],max:[0,0,0]},discoveryOptions={sectorIndex:0,bounds:discoveryBounds,seed};
  const stats={mode:NATURAL_RING.mode,tileBuilds:0,cacheTiles:0,cacheRecords:0,queries:0,lastQueryTiles:0,lastQueryCount:0,revision:0,disposed:false};
  function clear(){parents.clear();queue.fill(undefined);head=0;size=0;stats.cacheTiles=0;stats.cacheRecords=0;discoveryIndex=null;discovery=[];revision++;stats.revision=revision;}
  function getTile(body,ix,iz,sectorIndex){
    if(ix< -8192||ix>=8192||iz< -8192||iz>=8192)throw new NaturalRingQueryFailure('natural-ring-tile-address','Ring tile outside supported radius contract');
    let map=parents.get(body.id);if(!map){map=new Map();parents.set(body.id,map);}
    const key=(ix+8192)*16384+iz+8192;
    const old=map.get(key);if(old)return old;
    const random=randomFromSeed(hashSeed(`${seed}:${body.id}:natural-ring-debris-v1:${ix},${iz}`));
    const records=[];
    for(let slot=0;slot<8;slot++){
      const x=(ix+(slot%4+.5)/4)*512+(random()-.5)*48;
      const z=(iz+(Math.floor(slot/4)+.5)/2)*512+(random()-.5)*48;
      const y=(random()-.5)*64,r=Math.hypot(x,z)/body.radius,accept=random();
      const typeRoll=random();let type=0,total=WEIGHTS[0];while(type<3&&typeRoll>=total)total+=WEIGHTS[++type];
      const frame=randomFrame(random);
      // Reject whole rocks outside finite support, rather than clipping their mesh.
      const radius=RADII[type];
      if(accept>=naturalRingReferenceAlpha(r)||Math.hypot(x,z)-radius<body.radius*NATURAL_RING.inner
        ||Math.hypot(x,z)+radius>body.radius*NATURAL_RING.outer)continue;
      records.push({id:`${body.id}:natural-ring-v1:${ix},${iz}:${slot}`,prototype:type,position:[x,y,z],frame,radius,
        shape:freeze({type:'compound',parts:[],terrainGroups:[prototypes[type]]})});
    }
    if(admitTile)admitTile(body,ix,iz,sectorIndex,records);
    const tile={map,key,bodyId:body.id,records};
    if(size===NATURAL_RING.cacheTiles){const retired=queue[head];retired.map.delete(retired.key);stats.cacheRecords-=retired.records.length;
      if(retired.map.size===0&&retired.bodyId!==body.id)parents.delete(retired.bodyId);
      queue[head]=tile;head=(head+1)%NATURAL_RING.cacheTiles;
    }else{queue[(head+size)%NATURAL_RING.cacheTiles]=tile;size++;}
    map.set(key,tile);stats.tileBuilds++;stats.cacheTiles=size;stats.cacheRecords+=records.length;
    return tile;
  }
  function findParents(sectorIndex,bounds){
    const cached=bounds.min[0]>=-40000&&bounds.min[1]>=-40000&&bounds.min[2]>=-40000&&bounds.max[0]<=40000&&bounds.max[1]<=40000&&bounds.max[2]<=40000;
    if(cached&&discoveryIndex===sectorIndex)return discovery;
    const reach=NATURAL_RING.maxParentRadius*NATURAL_RING.outer+NATURAL_RING.halfHeight;
    for(let i=0;i<3;i++){discoveryBounds.min[i]=(cached?-40000:bounds.min[i])-reach;discoveryBounds.max[i]=(cached?40000:bounds.max[i])+reach;}
    discoveryOptions.sectorIndex=sectorIndex;
    const found=parentsInBounds(discoveryOptions);
    for(const body of found)describeNaturalRing(body);
    if(cached){discovery=found;discoveryIndex=sectorIndex;}return found;
  }
  function append(body,record,w){
    if(w.count===w.records.length)throw new NaturalRingQueryFailure('natural-ring-query-capacity','Natural ring query could not return every candidate');
    const index=w.count++,out=w.records[index];copyRecord(body,record,out);w.results[index]=out;
  }
  function query(sectorIndex,bounds,w){
    if(disposed)throw new Error('Natural ring field disposed');
    if(!finiteBounds(bounds))throw new TypeError('Natural ring query requires finite ordered bounds');
    w.count=0;w.tiles=0;stats.queries++;
    for(const body of findParents(sectorIndex,bounds)){
      if(body.kind!=='gas-giant'||body.ringed!==true)continue;
      const inner=body.radius*NATURAL_RING.inner,outer=body.radius*NATURAL_RING.outer;
      toLocalBounds(body,bounds,w.localMin,w.localMax);
      if(w.localMin[1]>64||w.localMax[1]<-64)continue;
      const nearX=Math.max(w.localMin[0],Math.min(0,w.localMax[0])),nearZ=Math.max(w.localMin[2],Math.min(0,w.localMax[2]));
      if(Math.hypot(nearX,nearZ)>outer||Math.max(Math.hypot(w.localMin[0],w.localMin[2]),Math.hypot(w.localMin[0],w.localMax[2]),Math.hypot(w.localMax[0],w.localMin[2]),Math.hypot(w.localMax[0],w.localMax[2]))<inner)continue;
      const minX=Math.floor((w.localMin[0]-32)/512),maxX=Math.floor((w.localMax[0]+32)/512);
      const minZ=Math.floor((w.localMin[2]-32)/512),maxZ=Math.floor((w.localMax[2]+32)/512);
      if(w.tiles+(maxX-minX+1)*(maxZ-minZ+1)>256)throw new NaturalRingQueryFailure('natural-ring-query-budget','Natural ring swept query exceeds 256 tiles; no partial result is valid');
      for(let ix=minX;ix<=maxX;ix++)for(let iz=minZ;iz<=maxZ;iz++){
        w.tiles++;const tile=getTile(body,ix,iz,sectorIndex);
        for(const record of tile.records)if(intersectsRecord(body,record,bounds))append(body,record,w);
      }
    }
    stats.lastQueryTiles=w.tiles;stats.lastQueryCount=w.count;w.results.length=w.count;return w.results;
  }
  /** Planning-only conservative occupancy, never exposed as a collider. */
  function hazardsInBounds(sectorIndex,bounds){
    if(disposed)throw new Error('Natural ring field disposed');
    if(!finiteBounds(bounds))throw new TypeError('Natural ring hazard query requires finite ordered bounds');
    const result=[];
    for(const body of findParents(sectorIndex,bounds)){
      const ring=describeNaturalRing(body);if(!ring)continue;
      const bound=Math.hypot(ring.outer,ring.halfHeight);let squared=0;
      for(let axis=0;axis<3;axis++){const d=Math.max(bounds.min[axis]-body.position[axis],0,body.position[axis]-bounds.max[axis]);squared+=d*d;}
      if(squared>bound*bound)continue;
      result.push({id:`${body.id}:natural-ring-navigation-v1`,parentId:body.id,role:'natural-ring-hazard',mode:NATURAL_RING.mode,
        position:body.position.slice(),frame:body.frame.slice(),boundsRadius:bound,
        shape:{type:'compound',parts:[{type:'annular-sector-slab',innerRadius:ring.inner,outerRadius:ring.outer,minY:-ring.halfHeight,maxY:ring.halfHeight,gapCenter:0,gapHalfAngle:0}]}});
    }
    return result;
  }
  function visible(body,cameraLocal,sectorIndex,w){
    if(disposed)throw new Error('Natural ring field disposed');
    w.count=0;w.tiles=0;w.results.length=0;
    const ring=describeNaturalRing(body);if(!ring)return w.results;
    if(Math.abs(cameraLocal[1])>64+1800)return w.results;
    const radius=Math.hypot(cameraLocal[0],cameraLocal[2]);if(radius<ring.inner-1800||radius>ring.outer+1800)return w.results;
    const cx=Math.floor(cameraLocal[0]/512),cz=Math.floor(cameraLocal[2]/512);
    for(let ix=cx-4;ix<=cx+4;ix++)for(let iz=cz-4;iz<=cz+4;iz++){
      w.tiles++;for(const record of getTile(body,ix,iz,sectorIndex).records)append(body,record,w);
    }
    w.results.length=w.count;return w.results;
  }
  return {query,visible,hazardsInBounds,clear,stats,get prototypes(){return prototypes;},get renderAssets(){return renderAssets;},get revision(){return revision;},dispose(){if(disposed)return;clear();disposed=true;prototypes=null;renderAssets=null;stats.disposed=true;}};
}

// Radius-normalized GLSL counterpart. Constants come from this same owner.
export const NATURAL_RING_GLSL=/* glsl */`
bool naturalRingRadial(vec2 origin,vec2 ray,float radius,float minimum,float maximum,out vec2 interval){
  interval=vec2(0.);float a=dot(ray,ray),b=dot(origin,ray),c=dot(origin,origin)-radius*radius;
  if(a==0.){if(c>=0.)return false;interval=vec2(minimum,maximum);return true;}
  float crossDistance=origin.x*ray.y-origin.y*ray.x;
  float disc=a*radius*radius-crossDistance*crossDistance;if(disc<=0.)return false;
  float root=sqrt(disc),q=-b-(b>=0.?root:-root);
  vec2 roots=vec2(q/a,c/q);interval=vec2(max(minimum,min(roots.x,roots.y)),min(maximum,max(roots.x,roots.y)));
  return interval.y>interval.x;
}
int naturalRingIntervals(vec3 origin,vec3 ray,float minimum,float maximum,out vec4 intervals){
  intervals=vec4(0.);float h=${NATURAL_RING.halfHeight.toFixed(1)}/uBodyRadius;
  float lo=minimum,hi=maximum;
  if(ray.y==0.){if(abs(origin.y)>=h)return 0;}
  else{vec2 caps=(vec2(-h,h)-origin.y)/ray.y;lo=max(lo,min(caps.x,caps.y));hi=min(hi,max(caps.x,caps.y));}
  vec2 outer,inner;
  if(hi<=lo||!naturalRingRadial(origin.xz,ray.xz,${NATURAL_RING.outer},lo,hi,outer))return 0;
  lo=outer.x;hi=outer.y;
  if(!naturalRingRadial(origin.xz,ray.xz,${NATURAL_RING.inner},lo,hi,inner)){intervals.xy=vec2(lo,hi);return 1;}
  int count=0;
  if(inner.x>lo){intervals.xy=vec2(lo,inner.x);count=1;}
  if(inner.y<hi){if(count==0)intervals.xy=vec2(inner.y,hi);else intervals.zw=vec2(inner.y,hi);count++;}
  return count;
}
float naturalRingAlpha(float r){
  if(r<${NATURAL_RING.inner}||r>${NATURAL_RING.outer})return 0.;
  float gap=(r-${NATURAL_RING.gap})/${NATURAL_RING.gapWidth};
  return (.62+.15*sin(r*330.))*(1.-.8*exp(-gap*gap))*.72;
}
float naturalRingColumn(vec3 origin,vec3 ray,float minimum,float maximum,bool resolvedNear,
  out float nearest,out float litShare){
  nearest=1.e25;litShare=0.;vec4 intervals;
  int count=naturalRingIntervals(origin,ray,minimum,maximum,intervals);
  if(count==0)return 0.;nearest=intervals.x;
  float transmission=1.,lit=0.;
  for(int segment=0;segment<2;segment++){
    if(segment>=count)break;
    vec2 span=segment==0?intervals.xy:intervals.zw;
    float stepSize=(span.y-span.x)/8.;
    for(int stepIndex=0;stepIndex<8;stepIndex++){
      float t=span.x+(float(stepIndex)+.5)*stepSize;
      vec3 point=origin+ray*t;
      float alpha=naturalRingAlpha(length(point.xz));
      float nearWeight=resolvedNear?1.-smoothstep(${NATURAL_RING.fadeStart.toFixed(1)},${NATURAL_RING.fadeEnd.toFixed(1)},t*uBodyRadius):0.;
      float tau=-log(1.-alpha)-${NATURAL_RING_COARSE_COLUMN.toPrecision(17)}*alpha*nearWeight;
      float absorbed=1.-exp(-tau*stepSize*uBodyRadius/${(NATURAL_RING.halfHeight*2).toFixed(1)});
      float along=dot(-point,uLight);
      float shadow=along>0.?1.-smoothstep(.97,1.02,length(cross(point,uLight))):0.;
      lit+=transmission*absorbed*(1.-shadow*.95);transmission*=1.-absorbed;
    }
  }
  float alpha=1.-transmission;litShare=alpha>0.?lit/alpha:0.;return alpha;
}
`;
