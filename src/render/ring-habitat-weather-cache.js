import * as THREE from 'three';
import {COSMIC_BODY_NOISE_GLSL} from './cosmic-body-noise.js';
import {HABITAT_WEATHER_SCALE,RING_HABITAT_WEATHER_FIELD_GLSL} from './ring-habitat-weather-field.js';

/** Body-fixed cylindrical weather only; 3D cluster/billows remain unchanged.
 * A body owner calls prepare before its scene draw and lends uniforms to its
 * materials. No camera or clock is part of the key. dispose after unbinding.
 * RG8 stores raw value and already-thresholded coverage. Sampling deliberately
 * keeps LOD0: existing directional taps and area filtering still own bandwidth.
 */
const HEIGHT=128,MAX_TEXEL=HABITAT_WEATHER_SCALE/8;
let fallback=null;

export function acquireHabitatWeatherFallback(){
  if(!fallback){
    const texture=new THREE.DataTexture(new Uint8Array(2),1,1,THREE.RGFormat,THREE.UnsignedByteType);
    texture.name='Disabled habitat weather atlas';texture.internalFormat='RG8';texture.colorSpace=THREE.NoColorSpace;
    texture.minFilter=texture.magFilter=THREE.LinearFilter;texture.generateMipmaps=false;
    texture.needsUpdate=true;texture.unpackAlignment=1;
    fallback={texture,users:0};
  }
  const owner=fallback;owner.users++;let released=false;
  return {texture:owner.texture,release(){
    if(released)return;released=true;
    if(--owner.users===0){
      owner.texture.dispose();owner.texture.image.data=null;
      if(fallback===owner)fallback=null;
    }
  }};
}

export const HABITAT_WEATHER_BAKE_VERTEX=/* glsl */`
precision highp float;
in vec3 position;
out vec2 weatherUV;
void main(){weatherUV=position.xy*.5+.5;gl_Position=vec4(position,1.);}
`;
export const HABITAT_WEATHER_BAKE_FRAGMENT=/* glsl */`
precision highp float;
precision highp int;
uniform float uGroundRadiusWorld;
uniform vec2 uBandWorld;
uniform float uPhase;
uniform int uClimate;
in vec2 weatherUV;
layout(location=0) out vec4 weatherOutput;
${COSMIC_BODY_NOISE_GLSL}
${RING_HABITAT_WEATHER_FIELD_GLSL}
void main(){
  float angle=weatherUV.x*6.283185307179586;
  vec3 geography=vec3(cos(angle)*uGroundRadiusWorld,mix(uBandWorld.x,uBandWorld.y,weatherUV.y),sin(angle)*uGroundRadiusWorld)+habitatWeatherSeed(uPhase);
  weatherOutput=vec4(habitatWeatherField(geography,uClimate),0.,1.);
}
`;

function dimensions(bodyRadius,groundRadius,minY,maxY){
  const circumference=2*Math.PI*bodyRadius*groundRadius;
  const width=circumference/4096<=MAX_TEXEL?4096:8192;
  // Do not silently use a coarser field on bodies beyond this finite cache's
  // capacity. The analytic shader remains the authoritative available path.
  return {width,height:HEIGHT,adequate:circumference/width<=MAX_TEXEL&&(maxY-minY)*bodyRadius/HEIGHT<=MAX_TEXEL};
}

export function createHabitatWeatherCache({uniforms:borrowed}={}){
  if(borrowed&&(!borrowed.uHabitatWeatherMap||!borrowed.uHabitatWeatherReady||!borrowed.uHabitatWeatherBand?.value?.isVector2))throw new TypeError('Habitat weather cache requires stable map/ready/band uniform records');
  const lease=acquireHabitatWeatherFallback();
  const uniforms=borrowed??{uHabitatWeatherMap:{value:null},uHabitatWeatherReady:{value:0},uHabitatWeatherBand:{value:new THREE.Vector2(0,1)}};
  uniforms.uHabitatWeatherMap.value=lease.texture;uniforms.uHabitatWeatherReady.value=0;uniforms.uHabitatWeatherBand.value.set(0,1);
  const stats={status:'empty',width:0,height:0,bytes:0,bakes:0,reason:null};
  const state={bodyId:null,bodyRadius:NaN,groundRadius:NaN,minY:NaN,maxY:NaN,phase:NaN,climate:NaN};
  const viewport=new THREE.Vector4();
  let target=null,material=null,geometry=null,scene=null,camera=null,disposed=false,failure=null;
  function disable(reason){
    uniforms.uHabitatWeatherReady.value=0;uniforms.uHabitatWeatherMap.value=lease.texture;
    if(target){target.dispose();target=null;}
    stats.width=stats.height=stats.bytes=0;
    stats.status='unsupported';stats.reason=reason;
  }
  return {uniforms,stats,
    prepare(renderer,descriptor){
      if(disposed)throw new Error('Habitat weather cache has been disposed');
      const {bodyId,bodyRadius,groundRadius,minY,maxY,phase,climate}=descriptor;
      if(bodyId===state.bodyId&&bodyRadius===state.bodyRadius&&groundRadius===state.groundRadius&&minY===state.minY&&maxY===state.maxY&&phase===state.phase&&climate===state.climate){
        if(failure)throw failure;
        return uniforms.uHabitatWeatherReady.value===1;
      }
      // This is the public descriptor-change boundary, never a world scan.
      if(typeof bodyId!=='string'||![bodyRadius,groundRadius,minY,maxY,phase,climate].every(Number.isFinite)||bodyRadius<=0||groundRadius<=0||maxY<=minY||!Number.isInteger(climate)||climate<0||climate>3)throw new RangeError('Invalid habitat weather descriptor');
      const size=dimensions(bodyRadius,groundRadius,minY,maxY);
      state.bodyId=bodyId;state.bodyRadius=bodyRadius;state.groundRadius=groundRadius;
      state.minY=minY;state.maxY=maxY;state.phase=phase;state.climate=climate;
      failure=null;
      uniforms.uHabitatWeatherBand.value.set(minY,maxY);
      if(!size.adequate){disable('weather atlas world-texel capacity exceeded');return false;}
      if(renderer.capabilities.maxTextureSize<size.width||renderer.capabilities.maxTextureSize<size.height){disable('MAX_TEXTURE_SIZE below required weather atlas dimensions');return false;}
      uniforms.uHabitatWeatherReady.value=0;
      stats.status='baking';stats.reason=null;
      if(!target||target.width!==size.width){
        if(target)target.dispose();
        target=new THREE.WebGLRenderTarget(size.width,size.height,{format:THREE.RGFormat,type:THREE.UnsignedByteType,internalFormat:'RG8',minFilter:THREE.LinearFilter,magFilter:THREE.LinearFilter,wrapS:THREE.RepeatWrapping,wrapT:THREE.ClampToEdgeWrapping,depthBuffer:false,stencilBuffer:false,generateMipmaps:false});
        target.texture.name='Body-fixed habitat weather RG8';target.texture.colorSpace=THREE.NoColorSpace;
        stats.width=size.width;stats.height=size.height;stats.bytes=size.width*size.height*2;
      }
      if(!material){
        material=new THREE.RawShaderMaterial({glslVersion:THREE.GLSL3,vertexShader:HABITAT_WEATHER_BAKE_VERTEX,fragmentShader:HABITAT_WEATHER_BAKE_FRAGMENT,
          uniforms:{uGroundRadiusWorld:{value:0},uBandWorld:{value:new THREE.Vector2()},uPhase:{value:0},uClimate:{value:0}},
          depthTest:false,depthWrite:false,blending:THREE.NoBlending,toneMapped:false});
        geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array([-1,-1,0,3,-1,0,-1,3,0]),3));
        const mesh=new THREE.Mesh(geometry,material);mesh.frustumCulled=false;
        scene=new THREE.Scene();scene.add(mesh);camera=new THREE.OrthographicCamera(-1,1,1,-1,0,1);
      }
      material.uniforms.uGroundRadiusWorld.value=groundRadius*bodyRadius;
      material.uniforms.uBandWorld.value.set(minY*bodyRadius,maxY*bodyRadius);
      material.uniforms.uPhase.value=phase;material.uniforms.uClimate.value=climate;
      const previous=renderer.getRenderTarget(),face=renderer.getActiveCubeFace(),level=renderer.getActiveMipmapLevel();
      renderer.getCurrentViewport(viewport);
      const autoClear=renderer.autoClear,xr=renderer.xr.enabled;
      try{
        renderer.xr.enabled=false;renderer.autoClear=false;
        renderer.setRenderTarget(target);
        renderer.render(scene,camera);
      }catch(error){
        failure=error;stats.status='error';stats.reason=error.message;
        throw error;
      }finally{
        renderer.setRenderTarget(previous,face,level);renderer.state.viewport(viewport);
        renderer.autoClear=autoClear;renderer.xr.enabled=xr;
      }
      uniforms.uHabitatWeatherMap.value=target.texture;uniforms.uHabitatWeatherReady.value=1;
      stats.status='ready';stats.width=size.width;stats.height=size.height;stats.bytes=size.width*size.height*2;stats.bakes++;stats.reason=null;
      return true;
    },
    dispose(){
      if(disposed)return;disposed=true;
      uniforms.uHabitatWeatherReady.value=0;uniforms.uHabitatWeatherMap.value=null;
      if(target)target.dispose();if(material)material.dispose();if(geometry)geometry.dispose();
      target=material=geometry=scene=camera=null;lease.release();
      stats.status='disposed';stats.bytes=0;
    },
  };
}
