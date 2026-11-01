import {randomFromSeed,hashSeed} from './random.js';
import {buildTerrainMesh} from './mesh-terrain.js';

const TAU=Math.PI*2,TOP_X=33,TOP_Y=17,BASE_X=9,BASE_Y=5;
const CLIMATES=new Map([['silver-dust',0],['dark-rift',1],['old-gold',2],['tidal-islands',3]]);
const angleDistance=(a,b)=>Math.abs(Math.atan2(Math.sin(a-b),Math.cos(a-b)));
const freeze=value=>{if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;};
// One height/density decision for both surface shading and physical trees.
// Elevations use the same scene units as the actual inner-ring landscape.
export const RING_HABITAT_ECOLOGY=freeze([
  {forestCeiling:1650,snowLine:1900,treeDensity:.65},
  {forestCeiling:750,snowLine:1100,treeDensity:.42},
  {forestCeiling:900,snowLine:2400,treeDensity:.12},
  {forestCeiling:2400,snowLine:2900,treeDensity:.8},
]);
const smooth=t=>t*t*(3-2*t);
function noise(x,y,seed){
  const ix=Math.floor(x),iy=Math.floor(y),fx=smooth(x-ix),fy=smooth(y-iy);
  const sample=(a,b)=>{
    let h=Math.imul(a^seed,0x9e3779b1)^Math.imul(b,0x85ebca6b);
    h=Math.imul(h^(h>>>16),0x7feb352d);h=Math.imul(h^(h>>>15),0x846ca68b);
    return ((h^(h>>>16))>>>0)/2147483648-1;
  };
  const a=sample(ix,iy),b=sample(ix+1,iy),c=sample(ix,iy+1),d=sample(ix+1,iy+1);
  return (a+(b-a)*fx)*(1-fy)+(c+(d-c)*fx)*fy;
}
function perimeter(nx,ny,offset=0){
  const result=[];
  for(let x=0;x<nx-1;x++)result.push(offset+x);
  for(let y=0;y<ny-1;y++)result.push(offset+y*nx+nx-1);
  for(let x=nx-1;x>0;x--)result.push(offset+(ny-1)*nx+x);
  for(let y=ny-1;y>0;y--)result.push(offset+y*nx);
  return result;
}
function meshPatch({inner,angle,minAngle,maxAngle,minY,maxY,sources,depth,seed}){
  const span=maxAngle-minAngle,step=span/(TOP_X-1),baseStep=span/(BASE_X-1);
  // Both triangulated layers stay inside the curved core at their boundary.
  // A single planar bottom across the full patch would hang below the floor.
  const topBurial=inner*(1/Math.cos(step/2)-1)+Math.min(24,depth*.08);
  const bottomBurial=(inner+topBurial+Math.min(32,depth*.12))/Math.cos(baseStep/2)-inner;
  if(bottomBurial>depth*2)return null;
  const center=[Math.cos(angle)*inner,(minY+maxY)/2,Math.sin(angle)*inner];
  const vertices=[],faces=[],noiseSeed=hashSeed(`${seed}:height-grid-v1`);
  const spacing=Math.max(inner*step,(maxY-minY)/(TOP_Y-1));
  const ridgeSeeds=sources.map((_,index)=>hashSeed(`${seed}:branch-ridge-v1:${index}`));
  function point(phi,y,height){
    const radial=inner-height;
    vertices.push([radial*Math.cos(phi)-center[0],y-center[1],radial*Math.sin(phi)-center[2]]);
  }
  function height(phi,y){
    let result=0;
    for(let index=0;index<sources.length;index++){
      const source=sources[index],first=source.peaks[0],last=source.peaks[1];
      const tangent=(phi-source.angle)*inner,axis=y-source.y;
      const u=tangent*source.cr+axis*source.sr,v=-tangent*source.sr+axis*source.cr;
      const along=(u-first[0])/(last[0]-first[0]),at=Math.max(0,Math.min(1,along));
      const beyond=Math.max(first[0]-u,u-last[0],0)/(source.length*.32);
      if(beyond>=1)continue;
      const endEnvelope=(1-beyond*beyond)**2;
      const bendScale=Math.max(source.length*.65,spacing*3);
      const crestV=first[1]+(last[1]-first[1])*at
        +source.width*.12*noise(u/bendScale,source.angle*7,ridgeSeeds[index]);
      const saddle=Math.sin(Math.PI*at)**2;
      const crestHeight=(first[2]+(last[2]-first[2])*at)*(1-.24*saddle);
      // A crest has a finite cross-slope rather than the zero summit
      // derivative of an elliptical dome. Broad shoulders stay resolvable
      // by this mesh; no sub-grid spikes or extra normal-only relief.
      const halfWidth=Math.max(source.width*.55,spacing*.85);
      const main=crestHeight*endEnvelope*Math.max(0,1-Math.abs(v-crestV)/halfWidth)**1.35;
      const branchAt=(u-first[0])/(last[0]-first[0]+source.length*.2);
      let branch=0;
      if(branchAt>=0&&branchAt<=1){
        const sign=(ridgeSeeds[index]&1)?1:-1;
        const branchV=crestV+sign*source.width*.7*branchAt;
        const branchWidth=Math.max(source.width*.3,spacing*.75);
        branch=crestHeight*.7*(1-branchAt*branchAt)
          *Math.max(0,1-Math.abs(v-branchV)/branchWidth)**1.35;
      }
      // One broad oblique valley connects the saddle to the flank. Its
      // width is at least two grid intervals, so its depth is actual mesh
      // geometry rather than unresolved, alternating sample noise.
      const valleyU=(first[0]+last[0])/2+(v-crestV)*.35;
      const valleyWidth=Math.max(spacing*1.1,Math.min(3500,source.length*.18));
      const valley=Math.max(0,1-Math.abs(u-valleyU)/valleyWidth);
      const cut=Math.min(500,crestHeight*.2)*valley*valley
        *Math.min(1,Math.abs(v-crestV)/(halfWidth*.5));
      const candidate=Math.max(0,Math.max(main,branch)-cut);
      if(candidate===0)continue;
      const overlap=Math.max(0,80-Math.abs(result-candidate))/80;
      result=Math.max(result,candidate)+overlap*overlap*20;
    }
    const x=(phi-angle)*inner,coarse=Math.max(4500,spacing*3),detail=Math.max(1800,spacing*1.8);
    return Math.min(3000,result*(.9+.1*noise(x/coarse,y/coarse,noiseSeed)+.035*noise(x/detail,y/detail,noiseSeed^0x7ac39d)));
  }
  for(let y=0;y<TOP_Y;y++)for(let x=0;x<TOP_X;x++){
    const phi=minAngle+span*x/(TOP_X-1),axis=minY+(maxY-minY)*y/(TOP_Y-1);
    const edge=smooth(Math.min(1,Math.min(x,TOP_X-1-x)/2))*smooth(Math.min(1,Math.min(y,TOP_Y-1-y)/2));
    point(phi,axis,height(phi,axis)*edge-topBurial*(1-edge));
  }
  for(let y=0;y<TOP_Y-1;y++)for(let x=0;x<TOP_X-1;x++){
    const a=y*TOP_X+x,b=a+1,c=a+TOP_X,d=c+1;
    if((x+y)%2)faces.push([a,b,d],[a,d,c]);else faces.push([a,b,c],[b,d,c]);
  }
  const baseOffset=vertices.length;
  for(let y=0;y<BASE_Y;y++)for(let x=0;x<BASE_X;x++)point(minAngle+span*x/(BASE_X-1),minY+(maxY-minY)*y/(BASE_Y-1),-bottomBurial);
  for(let y=0;y<BASE_Y-1;y++)for(let x=0;x<BASE_X-1;x++){
    const a=baseOffset+y*BASE_X+x,b=a+1,c=a+BASE_X,d=c+1;
    faces.push([a,c,b],[b,c,d]);
  }
  const upper=perimeter(TOP_X,TOP_Y),lower=perimeter(BASE_X,BASE_Y,baseOffset);
  for(let edge=0;edge<lower.length;edge++){
    const bottom=lower[edge],next=lower[(edge+1)%lower.length];
    for(let k=0;k<4;k++)faces.push([upper[(edge*4+k+1)%upper.length],upper[edge*4+k],bottom]);
    faces.push([upper[(edge*4+4)%upper.length],bottom,next]);
  }
  const normals=vertices.map(()=>[0,0,0]);
  for(const face of faces){
    const [a,b,c]=face.map(index=>vertices[index]),ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2],vx=c[0]-a[0],vy=c[1]-a[1],vz=c[2]-a[2];
    const n=[uy*vz-uz*vy,uz*vx-ux*vz,ux*vy-uy*vx];
    for(const index of face)for(let axis=0;axis<3;axis++)normals[index][axis]+=n[axis];
  }
  for(const normal of normals){const size=Math.hypot(...normal);for(let axis=0;axis<3;axis++)normal[axis]/=size;}
  const topGrid={columns:TOP_X,rows:TOP_Y,minAngle,maxAngle,minY,maxY,innerRadius:inner};
  return buildTerrainMesh({center,radius:Math.max(...vertices.map(v=>Math.hypot(...v))),vertices,faces,normals,topGrid});
}

/** Static continuous 33x17 landscapes with curved 9x5 buried bases. Every
 * patch has exactly 606 vertices / 1208 outward triangles. CPU and GPU share
 * that closed mesh and its sole mesh-terrain BVH; normals affect lighting only.
 */
export function createRingHabitat({radius,halfWidth,thickness,phase,broken,parts,theme,seed}){
  if(![radius,halfWidth,thickness,phase].every(Number.isFinite)||radius<=0||halfWidth<=0||halfWidth>=1||thickness<=0||thickness>=1/1.45||typeof broken!=='boolean')throw new RangeError('Invalid ring habitat cross section');
  if(!Array.isArray(parts)||parts.length<3)throw new TypeError('Ring habitat requires the three original core slabs');
  const depth=radius*thickness,inner=radius-depth,outer=radius+depth,core=parts.slice(0,3);
  for(const part of core)if(part.type!=='annular-sector-slab'||![part.innerRadius,part.outerRadius,part.minY,part.maxY,part.gapCenter,part.gapHalfAngle].every(Number.isFinite)||part.minY>=part.maxY||part.innerRadius>inner||part.outerRadius<outer||part.gapHalfAngle<0||part.gapHalfAngle>Math.PI)throw new RangeError('Ring habitat core does not contain its declared cross section');
  if(typeof seed!=='string'&&(!Number.isInteger(seed)||seed<0||seed>0xffffffff))throw new TypeError('Ring habitat seed must be a string or unsigned 32-bit integer');
  const random=randomFromSeed(`${typeof seed}:${seed}:ring-habitat-terrain-v1`),bands=[];
  for(const part of core.slice().sort((a,b)=>a.minY-b.minY)){
    const last=bands[bands.length-1];
    if(last&&part.minY<=last[1])last[1]=Math.max(last[1],part.maxY);else bands.push([part.minY,part.maxY]);
  }
  const terrainGroups=[],pitch=TAU/32;
  for(let site=0;site<32;site++){
    const angle=phase+(site+.5+(random()-.5)*.3)*pitch;
    const referenceLength=Math.min(11000+random()*10000,radius*pitch*.13),referenceWidth=3500+random()*3000;
    const sources=[];let minY=Infinity,maxY=-Infinity,minAngle=Infinity,maxAngle=-Infinity;
    for(let index=0;index<8;index++){
      const main=index<5,along=(main?(index-2)*.75:(index-6)*.75)+(random()-.5)*.25;
      const bodyAngle=angle+along*referenceLength/inner;
      const across=(main?(random()-.5)*.55:(index%2?1:-1)*(.6+random()*.6))*referenceWidth;
      const length=referenceLength*(main?.75+random()*.55:.55+random()*.35);
      const width=referenceWidth*(.65+random()*.6),rotation=(random()-.5)*(main?.6:1.3),burial=depth*(.16+random()*.18);
      const height=main?(index===2&&site%7===0?3000:700+random()*1800):150+random()*450;
      const cr=Math.cos(rotation),sr=Math.sin(rotation),baseCount=main?8:6,peaks=[];
      const detailRandom=randomFromSeed(`${typeof seed}:${seed}:ring-habitat-shoulders-v1:${site}:${index}`);
      // Preserve the published candidate stream: its six original base
      // samples and two peak samples keep all site/source positions stable.
      for(let vertex=0;vertex<baseCount+2;vertex++){
        let u,v,h;
        if(vertex<baseCount){
          const sample=vertex<6?random:detailRandom,a=vertex*TAU/baseCount+(sample()-.5)*.13,scale=.88+sample()*.2;
          u=Math.cos(a)*length*.5*scale;v=Math.sin(a)*width*.5*scale;h=-burial;
        }else{
          u=(vertex===baseCount?-.2:.2)*length+(random()-.5)*length*.06;
          v=(random()-.5)*width*.3;h=height*(.78+random()*.22);peaks.push([u,v,h]);
        }
        const tangent=u*cr-v*sr,axis=across+u*sr+v*cr;
        const phi=bodyAngle+Math.atan2(tangent,inner-h);
        minY=Math.min(minY,axis);maxY=Math.max(maxY,axis);minAngle=Math.min(minAngle,phi);maxAngle=Math.max(maxAngle,phi);
      }
      sources.push({angle:bodyAngle,y:across,length,width,cr,sr,peaks});
    }
    const extent=maxY-minY,available=bands.map(band=>Math.max(0,band[1]-band[0]-extent));
    const total=available.reduce((sum,n)=>sum+n,0),yChoice=random();
    if(referenceLength<8000||total<=0)continue;
    let admitted=true;
    for(const part of core)if(part.gapHalfAngle>0&&angleDistance((minAngle+maxAngle)/2,part.gapCenter)<=part.gapHalfAngle+(maxAngle-minAngle)/2)admitted=false;
    if(!admitted)continue;
    let offset=yChoice*total,bandIndex=0;
    while(bandIndex<bands.length-1&&offset>=available[bandIndex])offset-=available[bandIndex++];
    const shiftY=bands[bandIndex][0]+offset-minY;
    for(const source of sources)source.y+=shiftY;
    const group=meshPatch({inner,angle,minAngle,maxAngle,minY:minY+shiftY,maxY:maxY+shiftY,sources,depth,seed:`${typeof seed}:${seed}:${site}`});
    if(group)terrainGroups.push(group);
  }
  const climate=CLIMATES.get(theme)??0;
  return freeze({climate,ecology:RING_HABITAT_ECOLOGY[climate],terrainGroups});
}
