import * as THREE from 'three';
import {hashSeed} from '../random.js';

const CAPACITY=4096,PITCH=48,TILE_CELLS=10,RANGE=1536,MAX_HEIGHT=40,TAU=Math.PI*2;
// At a tile corner the camera is sqrt(2)*240 from the generation centre.
// Reserve the entire tree height, a jitter envelope and another half cell for
// surface interpolation/curvature, then round DOWN. Every changing disk-edge
// instance is therefore fully faded before the tile's fixed buffer changes.
const FADE_END=Math.floor((RANGE-Math.SQRT2*(TILE_CELLS*PITCH*.5+PITCH*.35)-MAX_HEIGHT-PITCH*.5)/100)*100;
const FADE_START=FADE_END-300;
const VERTEX=/* glsl */`
in vec3 iRoot,iGroundNormal;
in vec4 iShape;
in float treePart;
uniform mat3 uBodyToWorld,uViewRotation;
uniform vec3 uBodyCenter,uLight;
uniform float uPixelAngle;
uniform vec2 uFadeRange;
out vec3 vNormal;
out float vPart,vVariation,vCoverage,vHeight,vGroundLight;
void main(){
  // The habitat's radial up direction sets tree orientation, independently of
  // slope. This decorative layer does not simulate ring gravity or growth.
  vec3 up=-normalize(vec3(iRoot.x,0.,iRoot.z));
  vec3 right=normalize(cross(vec3(0.,1.,0.),up)),forward=cross(up,right);
  float c=cos(iShape.z),s=sin(iShape.z);
  vec3 xAxis=right*c+forward*s,zAxis=forward*c-right*s;
  vec3 localVertex=(xAxis*position.x*iShape.y+up*position.y+zAxis*position.z*iShape.y)*iShape.x;
  vec3 relative=uBodyToWorld*(iRoot+localVertex)+uBodyCenter;
  vec3 rootRelative=uBodyToWorld*iRoot+uBodyCenter;
  float distance=length(rootRelative),pixels=iShape.x/max(distance*uPixelAngle,.0001);
  vCoverage=smoothstep(2.,6.,pixels)*(1.-smoothstep(uFadeRange.x,uFadeRange.y,distance));
  vNormal=normalize(xAxis*normal.x/iShape.y+up*normal.y+zAxis*normal.z/iShape.y);
  vPart=treePart;vVariation=iShape.w;vHeight=position.y;
  vGroundLight=.7+.3*max(dot(iGroundNormal,uLight),0.);
  // Physical scene units, with camera rotation only. No camera-following scale
  // or distant-body depth compression is used inside this bounded near field.
  gl_Position=projectionMatrix*vec4(uViewRotation*relative,1.);
}`;
const FRAGMENT=/* glsl */`
precision highp float;
uniform vec3 uLight,uFoliage;
in vec3 vNormal;
in float vPart,vVariation,vCoverage,vHeight,vGroundLight;
out vec4 vegetationColor;
#define gl_FragColor vegetationColor
void main(){
  // Screen-door coverage lets the existing canopy material take over at the
  // pixel/distance limit without scaling trees into large distant substitutes.
  float threshold=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453);
  if(vCoverage<=threshold)discard;
  float light=max(dot(normalize(vNormal),uLight),0.);
  vec3 foliage=uFoliage*(.86+vVariation*.22)*(.86+vHeight*.18);
  vec3 albedo=mix(vec3(.12,.078,.041),foliage,vPart);
  vegetationColor=vec4(albedo*(vec3(.12,.16,.20)*vGroundLight+vec3(1.22,1.16,1.03)*light),1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function cellHash(x,y,seed,salt){
  let h=Math.imul(x^seed,0x9e3779b1)^Math.imul(y^salt,0x85ebca6b);
  h=Math.imul(h^(h>>>16),0x7feb352d);h=Math.imul(h^(h>>>15),0x846ca68b);
  return ((h^(h>>>16))>>>0)/4294967296;
}

// Sample the actual two top faces of the owning grid cell. Barycentrics are
// calculated from their retained indices, not a second height function or a
// renderer-local assumption about which way a quad was split.
function sampleTop(patch,angle,y,point,normal,faceNormal){
  const grid=patch.topGrid;
  angle+=Math.round(((grid.minAngle+grid.maxAngle)*.5-angle)/TAU)*TAU;
  if(angle<grid.minAngle||angle>=grid.maxAngle||y<grid.minY||y>=grid.maxY)return false;
  const gx=(angle-grid.minAngle)/(grid.maxAngle-grid.minAngle)*(grid.columns-1);
  const gy=(y-grid.minY)/(grid.maxY-grid.minY)*(grid.rows-1);
  const column=Math.floor(gx),row=Math.floor(gy),first=(row*(grid.columns-1)+column)*2;
  for(let side=0;side<2;side++){
    const face=patch.faces[first+side];
    const ia=face[0],ib=face[1],ic=face[2];
    const ax=ia%grid.columns,ay=Math.floor(ia/grid.columns);
    const bx=ib%grid.columns-ax,by=Math.floor(ib/grid.columns)-ay;
    const cx=ic%grid.columns-ax,cy=Math.floor(ic/grid.columns)-ay;
    const qx=gx-ax,qy=gy-ay,denominator=bx*cy-by*cx;
    const b=(qx*cy-qy*cx)/denominator,c=(bx*qy-by*qx)/denominator,a=1.-b-c;
    if(a< -1e-9||b< -1e-9||c< -1e-9)continue;
    const va=patch.vertices[ia],vb=patch.vertices[ib],vc=patch.vertices[ic],center=patch.center;
    point.set(center[0]+a*va[0]+b*vb[0]+c*vc[0],center[1]+a*va[1]+b*vb[1]+c*vc[1],center[2]+a*va[2]+b*vb[2]+c*vc[2]);
    const na=patch.normals[ia],nb=patch.normals[ib],nc=patch.normals[ic];
    normal.set(a*na[0]+b*nb[0]+c*nc[0],a*na[1]+b*nb[1]+c*nc[1],a*na[2]+b*nb[2]+c*nc[2]).normalize();
    const ux=vb[0]-va[0],uy=vb[1]-va[1],uz=vb[2]-va[2],vx=vc[0]-va[0],vy=vc[1]-va[1],vz=vc[2]-va[2];
    faceNormal.set(uy*vz-uz*vy,uz*vx-ux*vz,ux*vy-uy*vx).normalize();
    return true;
  }
  return false;
}

function createTreeGeometry(){
  const positions=[],normals=[],parts=[];
  const a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3(),ab=new THREE.Vector3(),ac=new THREE.Vector3(),normal=new THREE.Vector3();
  const triangle=(ax,ay,az,bx,by,bz,cx,cy,cz,part)=>{
    a.set(ax,ay,az);b.set(bx,by,bz);c.set(cx,cy,cz);
    normal.crossVectors(ab.subVectors(b,a),ac.subVectors(c,a)).normalize();
    positions.push(ax,ay,az,bx,by,bz,cx,cy,cz);
    for(let i=0;i<3;i++){normals.push(normal.x,normal.y,normal.z);parts.push(part);}
  };
  // Solid six-sided trunk and seven irregular, closed branch whorls. This is
  // a fixed decorative mesh, not a botanical growth or branch simulation.
  for(let i=0;i<6;i++){
    const p=i*TAU/6,q=((i+1)%6)*TAU/6,x=Math.cos(p)*.016,z=Math.sin(p)*.016,X=Math.cos(q)*.016,Z=Math.sin(q)*.016;
    triangle(x,0,z,x,.58,z,X,.58,Z,0);triangle(x,0,z,X,.58,Z,X,0,Z,0);
    triangle(0,0,0,x,0,z,X,0,Z,0);triangle(0,.58,0,X,.58,Z,x,.58,z,0);
  }
  const levels=[.205,.315,.435,.555,.67,.785,.89];
  const radii=[.145,.16,.139,.117,.101,.075,.043];
  const tops=[.455,.555,.66,.755,.855,.945,1.];
  for(let tier=0;tier<levels.length;tier++){
    const count=8+tier%3,ring=new Float64Array(count*3),level=levels[tier];
    const centerX=Math.sin(tier*1.73)*.008,centerZ=Math.cos(tier*.97)*.009;
    const tipX=centerX+(cellHash(tier,0,0x537bf1,13)-.5)*.018;
    const tipZ=centerZ+(cellHash(tier,0,0x537bf1,37)-.5)*.018;
    for(let i=0;i<count;i++){
      const angle=i*TAU/count+tier*.731+(cellHash(tier,i,0x537bf1,53)-.5)*.20;
      const radius=radii[tier]*(.72+.43*cellHash(tier,i,0x537bf1,79));
      ring[i*3]=centerX+Math.cos(angle)*radius;
      ring[i*3+1]=level+(cellHash(tier,i,0x537bf1,97)-.5)*.035+Math.cos(angle+.8)*.012;
      ring[i*3+2]=centerZ+Math.sin(angle)*radius;
    }
    // The underside also closes around a slightly lowered centre. Unequal
    // drooping edges, off-centre tips and rotated tiers break the cone stack.
    for(let i=0;i<count;i++){
      const j=(i+1)%count,offset=i*3,next=j*3;
      triangle(ring[offset],ring[offset+1],ring[offset+2],tipX,tops[tier],tipZ,ring[next],ring[next+1],ring[next+2],1);
      triangle(centerX,level-.055,centerZ,ring[offset],ring[offset+1],ring[offset+2],ring[next],ring[next+1],ring[next+2],1);
    }
  }
  const geometry=new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));
  geometry.setAttribute('treePart',new THREE.Float32BufferAttribute(parts,1));
  geometry.setAttribute('iRoot',new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY*3),3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('iGroundNormal',new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY*3),3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('iShape',new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY*4),4).setUsage(THREE.DynamicDrawUsage));
  geometry.instanceCount=0;
  return geometry;
}

/** Bounded, decorative near-field pines. The sole closed terrain mesh owns
 * ground and collision; trees have no collision body, mass or ecology solver.
 * GPU resources are lazy and retained as one fixed slot allocation until dispose.
 */
export function createRingHabitatVegetation(){
  const group=new THREE.Group();group.name='Decorative inner-ring vegetation';group.visible=false;
  const frame=new THREE.Matrix3(),cameraLocal=new THREE.Vector3(),point=new THREE.Vector3(),normal=new THREE.Vector3(),faceNormal=new THREE.Vector3();
  const bestPoint=new THREE.Vector3(),bestNormal=new THREE.Vector3(),bestFaceNormal=new THREE.Vector3();
  const active=new Int32Array(32);
  let mesh=null,geometry=null,uniforms=null,disposed=false,activeCount=0;
  let lastGroups=null,lastId=null,lastPhase=NaN,lastTheme=null,lastClimate=-1,lastCeiling=NaN,lastDensity=NaN,lastInner=NaN,lastTileX=NaN,lastTileY=NaN,seed=0;
  const stats={rebuilds:0,activePatches:0,instances:0};group.userData.stats=stats;
  const clear=()=>{group.visible=false;if(geometry)geometry.instanceCount=0;stats.instances=0;};
  const allocate=()=>{
    geometry=createTreeGeometry();
    uniforms={uBodyToWorld:{value:new THREE.Matrix3()},uViewRotation:{value:new THREE.Matrix3()},uBodyCenter:{value:new THREE.Vector3()},uLight:{value:new THREE.Vector3()},uFoliage:{value:new THREE.Color()},uPixelAngle:{value:.001},uFadeRange:{value:new THREE.Vector2(FADE_START,FADE_END)}};
    const material=new THREE.ShaderMaterial({vertexShader:VERTEX,fragmentShader:FRAGMENT,uniforms,glslVersion:THREE.GLSL3,depthWrite:true,depthTest:true});
    mesh=new THREE.Mesh(geometry,material);mesh.frustumCulled=false;mesh.renderOrder=2;group.add(mesh);
  };
  group.userData.update=({body=null,camera,viewportHeight,pixelRatio=1})=>{
    if(disposed)return;
    const groups=body?.kind==='ring'?body.shape.terrainGroups:null,ecology=body?.habitat?.ecology;
    if(!groups?.length||!ecology||(body.visibility??1)<=0){clear();lastGroups=null;return;}
    const inner=body.shape.parts[0].innerRadius;
    frame.fromArray(body.frame);cameraLocal.fromArray(body.center).negate().applyMatrix3(frame);
    const radial=Math.hypot(cameraLocal.x,cameraLocal.z);
    if(Math.abs(inner-radial)>=3500){clear();lastGroups=null;return;}
    const columns=Math.max(1,Math.round(TAU*inner/PITCH)),spacing=TAU*inner/columns;
    const cameraColumn=(Math.atan2(cameraLocal.z,cameraLocal.x)/TAU+.5)*columns;
    const tileX=Math.floor(cameraColumn/TILE_CELLS),tileY=Math.floor(cameraLocal.y/PITCH/TILE_CELLS);
    const climate=body.habitat.climate;
    const metadataChanged=groups!==lastGroups||body.id!==lastId||body.phase!==lastPhase||body.theme!==lastTheme||climate!==lastClimate||ecology.forestCeiling!==lastCeiling||ecology.treeDensity!==lastDensity||inner!==lastInner;
    const rebuild=metadataChanged||tileX!==lastTileX||tileY!==lastTileY;
    if(rebuild){
      if(groups.length>active.length)throw new RangeError('Near vegetation supports the catalogue maximum of 32 terrain patches');
      activeCount=0;
      for(let i=0;i<groups.length;i++){
        const patch=groups[i];if(!patch.topGrid)continue;
        if(Math.hypot(cameraLocal.x-patch.center[0],cameraLocal.y-patch.center[1],cameraLocal.z-patch.center[2])<=patch.radius+RANGE+3500+720+MAX_HEIGHT)active[activeCount++]=i;
      }
      stats.activePatches=activeCount;
      lastGroups=groups;lastId=body.id;lastPhase=body.phase;lastTheme=body.theme;lastClimate=climate;lastCeiling=ecology.forestCeiling;lastDensity=ecology.treeDensity;lastInner=inner;lastTileX=tileX;lastTileY=tileY;
      if(metadataChanged)seed=hashSeed(`${body.id}:${body.phase}:habitat-tree-v1`);
      if(activeCount){
        if(!geometry)allocate();
        const roots=geometry.attributes.iRoot.array,groundNormals=geometry.attributes.iGroundNormal.array,shapes=geometry.attributes.iShape.array;
        const centerColumn=tileX*TILE_CELLS+TILE_CELLS*.5,centerRow=tileY*TILE_CELLS+TILE_CELLS*.5;
        const steps=Math.ceil(RANGE/Math.min(spacing,PITCH));let count=0;
        candidateCells:for(let y=-steps;y<=steps;y++)for(let x=-steps;x<=steps;x++){
          const column=tileX*TILE_CELLS+TILE_CELLS*.5+x,row=tileY*TILE_CELLS+TILE_CELLS*.5+y;
          const wrapped=((column%columns)+columns)%columns;
          const h=cellHash(wrapped,row,seed,31);
          if(h>=ecology.treeDensity)continue;
          const cellX=column+.5+(cellHash(wrapped,row,seed,53)-.5)*.7,cellY=row+.5+(cellHash(wrapped,row,seed,79)-.5)*.7;
          if(((cellX-centerColumn)*spacing)**2+((cellY-centerRow)*PITCH)**2>RANGE*RANGE)continue;
          const angle=cellX/columns*TAU-Math.PI,axis=cellY*PITCH;
          let bestRadius=Infinity,found=false;
          for(let i=0;i<activeCount;i++){
            const patch=groups[active[i]];
            if(!sampleTop(patch,angle,axis,point,normal,faceNormal))continue;
            const r=Math.hypot(point.x,point.z);
            if(r<bestRadius){bestRadius=r;bestPoint.copy(point);bestNormal.copy(normal);bestFaceNormal.copy(faceNormal);found=true;}
          }
          if(!found)continue;
          const height=inner-bestRadius,upright=-(bestFaceNormal.x*bestPoint.x+bestFaceNormal.z*bestPoint.z)/bestRadius;
          if(height<=20||height>=ecology.forestCeiling||upright<.84)continue;
          const size=20.+20.*cellHash(wrapped,row,seed,97),offset=count*3,shapeOffset=count*4;
          roots[offset]=bestPoint.x;roots[offset+1]=bestPoint.y;roots[offset+2]=bestPoint.z;
          groundNormals[offset]=bestNormal.x;groundNormals[offset+1]=bestNormal.y;groundNormals[offset+2]=bestNormal.z;
          shapes[shapeOffset]=size;shapes[shapeOffset+1]=.85+.3*cellHash(wrapped,row,seed,127);
          shapes[shapeOffset+2]=TAU*cellHash(wrapped,row,seed,151);shapes[shapeOffset+3]=cellHash(wrapped,row,seed,173);
          if(++count===CAPACITY)break candidateCells;
        }
        geometry.instanceCount=count;stats.instances=count;stats.rebuilds++;
        geometry.attributes.iRoot.needsUpdate=true;geometry.attributes.iGroundNormal.needsUpdate=true;geometry.attributes.iShape.needsUpdate=true;
      }else clear();
    }
    if(!geometry||!geometry.instanceCount){group.visible=false;return;}
    camera.updateWorldMatrix(true,false);
    uniforms.uBodyToWorld.value.copy(frame).transpose();uniforms.uBodyCenter.value.fromArray(body.center);
    uniforms.uViewRotation.value.setFromMatrix4(camera.matrixWorldInverse);uniforms.uLight.value.fromArray(body.light).normalize();
    uniforms.uPixelAngle.value=2./(camera.projectionMatrix.elements[5]*viewportHeight*pixelRatio);
    const color=uniforms.uFoliage.value;
    if(climate===1)color.setRGB(.031,.079,.051);else if(climate===2)color.setRGB(.10,.13,.043);else if(climate===3)color.setRGB(.024,.12,.043);else color.setRGB(.031,.10,.037);
    group.visible=true;
  };
  group.userData.dispose=()=>{
    if(disposed)return;disposed=true;clear();
    if(geometry){geometry.dispose();mesh.material.dispose();group.clear();}
    geometry=null;mesh=null;uniforms=null;lastGroups=null;activeCount=0;stats.activePatches=0;
  };
  return group;
}
