import * as THREE from 'three';

// Four-knot artistic density model adopted after the fixed native comparison.
// The joint calibration normalizer is not a raw channel mean.
// The four channels already contain nonlinear condensation at C=.25/.5/.75/1;
// hardware mip filtering therefore averages densities, not raw potentials.
export const HABITAT_CONDENSATION_CLUSTER_PROFILE_WEIGHTS=Object.freeze([0.008614327629223335,0.0067260816588067965,0.007549175679705052,0.029317542879787176]);
export const HABITAT_CONDENSATION_CLIMATE_MEANS=Object.freeze([0.052678381885331145,0.041068265496657944,0.022620946551836836,0.07134802604792649]);
export const HABITAT_CONDENSATION_NORMALIZER=0.37590619892656024;

/** One immutable, stationary density tile, independent of world generation.
 * acquireHabitatCloudNoise({empty:false}) -> {texture, normalizer, release()}.
 * A renderer/group owns one lease; its materials borrow texture and normalizer.
 * Bind uHabitatCloudNoise and uHabitatCloudNormalizer before drawing habitat
 * clouds. Release the lease after unbinding/disposal; release is idempotent.
 * {empty:true} leases a 1³ zero-density texture with normalizer 1. Both modes
 * are shared independently. No GPU object exists before renderer upload.
 */
export const HABITAT_CLOUD_NOISE_SIZE=128;
export const HABITAT_CLOUD_NOISE_PERIOD=8192;
let shared=null,sharedEmpty=null;

function hash(x,y,z,salt){
  let h=Math.imul(x+1,0x9e3779b9)^Math.imul(y+1,0x85ebca6b)^Math.imul(z+1,0xc2b2ae35)^salt;
  h=Math.imul(h^(h>>>16),0x7feb352d);
  h=Math.imul(h^(h>>>15),0x846ca68b);
  return ((h^(h>>>16))>>>0)/4294967296;
}

function lobeLattice(frequency,salt){
  const points=new Float64Array(frequency**3*4);
  for(let z=0;z<frequency;z++)for(let y=0;y<frequency;y++)for(let x=0;x<frequency;x++){
    const i=(x+frequency*(y+frequency*z))*4;
    points[i]=(hash(x,y,z,salt)-.5)*.36;
    points[i+1]=(hash(x,y,z,salt^0x4cf5ad43)-.5)*.36;
    points[i+2]=(hash(x,y,z,salt^0x27d4eb2f)-.5)*.36;
    points[i+3]=.50+hash(x,y,z,salt^0x165667b1)*.20;
  }
  return {frequency,points};
}

function lobes(lattice,x,y,z){
  const {frequency:f,points}=lattice;
  x*=f;y*=f;z*=f;
  const ix=Math.floor(x),iy=Math.floor(y),iz=Math.floor(z);
  let empty=1;
  // Compact C1 lobes have radius <=.70 and centre jitter <=.18. A centre
  // outside these eight corners is >=.82 away and therefore contributes
  // exactly zero. This finite neighbourhood stays continuous at cell faces.
  for(let dz=0;dz<2;dz++)for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
    const gx=ix+dx,gy=iy+dy,gz=iz+dz;
    const i=(((gx%f+f)%f)+f*(((gy%f+f)%f)+f*((gz%f+f)%f)))*4;
    const px=x-gx-points[i],py=y-gy-points[i+1],pz=z-gz-points[i+2],r=points[i+3];
    const q=1-(px*px+py*py+pz*pz)/(r*r);
    if(q>0)empty*=1-q*q;
  }
  return 1-empty;
}

function createNoise(empty){
  const size=empty?1:HABITAT_CLOUD_NOISE_SIZE,data=new Uint8Array(size**3*4);
  const normalizer=empty?1:HABITAT_CONDENSATION_NORMALIZER;
  if(!empty){
    const coarse=lobeLattice(4,0x649ea503),medium=lobeLattice(8,0x31ac97d5);
    const erosion=lobeLattice(16,0x5c674b29),fineErosion=lobeLattice(32,0x6a09e667);
    for(let z=0;z<size;z++)for(let y=0;y<size;y++)for(let x=0;x<size;x++){
      const px=(x+.5)/size,py=(y+.5)/size,pz=(z+.5)/size;
      // Smaller lobes and erosion carve a coarse puff; they cannot fill its
      // empty inter-puff air. Joint calibration redistributes density mass in the measured domain.
      const broad=lobes(coarse,px,py,pz)*(.65+.35*lobes(medium,px,py,pz));
      // One erosion band now has two nested world scales (512/256 spacing).
      // 128³ retains four voxels across the smallest lobe instead of trying
      // to represent it in only two. The mother fields retain their world size.
      const erosionValue=(lobes(erosion,px,py,pz)+lobes(fineErosion,px,py,pz))*.5;
      // Raw eroded potential before any dense-edge plateau.
      // Four knots define the artistic model; they are not equivalent to its
      // continuous .08 ramp or to thermodynamic condensation.
      const potential=broad-.32*erosionValue;
      const index=(x+size*(y+size*z))*4;
      for(let channel=0;channel<4;channel++){
        const c=(channel+1)*.25;
        const edge=Math.max(0,Math.min(1,(potential+c-1)/.08));
        data[index+channel]=Math.round(edge*edge*(3-2*edge)*255);
      }
    }
  }
  const texture=new THREE.Data3DTexture(data,size,size,size);
  texture.name='Four-knot habitat cloud density';
  texture.format=THREE.RGBAFormat;texture.type=THREE.UnsignedByteType;texture.internalFormat='RGBA8';
  texture.colorSpace=THREE.NoColorSpace;
  texture.minFilter=empty?THREE.LinearFilter:THREE.LinearMipmapLinearFilter;texture.magFilter=THREE.LinearFilter;
  texture.wrapS=texture.wrapT=texture.wrapR=THREE.RepeatWrapping;
  texture.generateMipmaps=!empty;texture.unpackAlignment=1;texture.needsUpdate=true;
  return {texture,normalizer,users:0,empty};
}

export function acquireHabitatCloudNoise({empty=false}={}){
  const owner=empty?(sharedEmpty??(sharedEmpty=createNoise(true))):(shared??(shared=createNoise(false)));
  owner.users++;
  let released=false;
  return {
    texture:owner.texture,
    normalizer:owner.normalizer,
    release(){
      if(released)return;
      released=true;
      if(--owner.users===0){
        owner.texture.dispose();
        owner.texture.image.data=null;
        if(owner.empty){if(sharedEmpty===owner)sharedEmpty=null;}
        else if(shared===owner)shared=null;
      }
    },
  };
}
