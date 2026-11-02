// Browser-only GPU component, invoked by the bounded native QA runner.
import * as THREE from 'three';
import {COSMIC_BODY_NOISE_GLSL} from '../../src/render/cosmic-body-noise.js';
import {RING_HABITAT_AIR_GLSL} from '../../src/render/ring-habitat-atmosphere.js';
import {RING_HABITAT_WEATHER_FIELD_GLSL} from '../../src/render/ring-habitat-weather-field.js';
import {createHabitatWeatherCache,HABITAT_WEATHER_BAKE_VERTEX} from '../../src/render/ring-habitat-weather-cache.js';

const QUERY=RING_HABITAT_AIR_GLSL.slice(RING_HABITAT_AIR_GLSL.indexOf('vec3 habitatCloudGeography('),RING_HABITAT_AIR_GLSL.indexOf('float habitatCloudDensity('));
const FRAGMENT=`precision highp float;precision highp int;
uniform sampler2D uHabitatWeatherMap;uniform int uHabitatWeatherReady;uniform vec2 uHabitatWeatherBand;
uniform float uBodyRadius;uniform int uHabitatClimate;uniform float uPhase;uniform float uGroundRadius;
uniform int uMode;uniform vec2 uAtlasSize;
layout(location=0) out vec4 result;
${COSMIC_BODY_NOISE_GLSL}
${RING_HABITAT_WEATHER_FIELD_GLSL}
${QUERY}
uint weatherTestHash(uint n){n^=n>>16;n*=0x7feb352du;n^=n>>15;n*=0x846ca68bu;n^=n>>16;return n;}
void main(){
  uint index=uint(gl_FragCoord.x)+uint(gl_FragCoord.y)*256u;
  vec2 uv=vec2(float(weatherTestHash(index*2u+1u)>>8),float(weatherTestHash(index*2u+2u)>>8))/16777216.;
  if(uMode==1)uv=(floor(uv*uAtlasSize)+.5)/uAtlasSize;
  if(uMode==2){uint pair=index/2u;uv=vec2(index%2u==0u?.0000001:-.0000001,float(weatherTestHash(pair+17u)>>8)/16777216.);}
  float angle=uv.x*6.283185307179586;
  vec3 p=vec3(cos(angle)*uGroundRadius,mix(uHabitatWeatherBand.x,uHabitatWeatherBand.y,uv.y),sin(angle)*uGroundRadius);
  vec3 seed=habitatWeatherSeed(uPhase);
  vec2 cached=habitatCloudWeather(p,uGroundRadius,seed);
  vec2 analytic=habitatWeatherField(habitatCloudGeography(p,uGroundRadius,seed),uHabitatClimate);
  result=vec4(cached,analytic);
}`;

function summarize(data){
  let rawAbs=0,coverageAbs=0,rawSquare=0,coverageSquare=0,rawMax=0,coverageMax=0,raw=0,rawReference=0,coverage=0,coverageReference=0;
  const n=data.length/4;
  for(let i=0;i<data.length;i+=4){
    const a=Math.abs(data[i]-data[i+2]),b=Math.abs(data[i+1]-data[i+3]);
    if(!Number.isFinite(a+b))throw new Error('Nonfinite weather GPU readback');
    rawAbs+=a;coverageAbs+=b;rawSquare+=a*a;coverageSquare+=b*b;rawMax=Math.max(rawMax,a);coverageMax=Math.max(coverageMax,b);
    raw+=data[i];rawReference+=data[i+2];coverage+=data[i+1];coverageReference+=data[i+3];
  }
  return {samples:n,raw:{mae:rawAbs/n,rmse:Math.sqrt(rawSquare/n),max:rawMax,mean:raw/n,analyticMean:rawReference/n},coverage:{mae:coverageAbs/n,rmse:Math.sqrt(coverageSquare/n),max:coverageMax,mean:coverage/n,analyticMean:coverageReference/n,meanDelta:(coverage-coverageReference)/n}};
}

export function runRingHabitatWeatherGpuChecks({reversedDepthBuffer=false,descriptor}){
  const canvas=document.createElement('canvas'),renderer=new THREE.WebGLRenderer({canvas,antialias:false,reversedDepthBuffer});
  const cache=createHabitatWeatherCache(),geometry=new THREE.PlaneGeometry(2,2),scene=new THREE.Scene(),camera=new THREE.OrthographicCamera(-1,1,1,-1,0,1);
  const readback=new THREE.WebGLRenderTarget(256,256,{format:THREE.RGBAFormat,type:THREE.FloatType,internalFormat:'RGBA32F',depthBuffer:false,stencilBuffer:false});
  const previous=new THREE.WebGLRenderTarget(320,240,{depthBuffer:false,stencilBuffer:false});
  const uniforms={...cache.uniforms,uBodyRadius:{value:descriptor.bodyRadius},uHabitatClimate:{value:descriptor.climate},uPhase:{value:descriptor.phase},uGroundRadius:{value:descriptor.groundRadius},uMode:{value:0},uAtlasSize:{value:new THREE.Vector2()}};
  const material=new THREE.RawShaderMaterial({glslVersion:THREE.GLSL3,vertexShader:HABITAT_WEATHER_BAKE_VERTEX,fragmentShader:FRAGMENT,uniforms,blending:THREE.NoBlending,depthTest:false,depthWrite:false,toneMapped:false});
  const quad=new THREE.Mesh(geometry,material);quad.frustumCulled=false;scene.add(quad);
  const pixels=new Float32Array(256*256*4),evidence=[];
  renderer.setSize(320,240,false);renderer.setPixelRatio(1);renderer.outputColorSpace=THREE.LinearSRGBColorSpace;renderer.toneMapping=THREE.NoToneMapping;
  try{
    if(!renderer.extensions.has('EXT_color_buffer_float'))return {supported:false,reason:'EXT_color_buffer_float required',reversedDepthBuffer};
    if(reversedDepthBuffer&&!renderer.capabilities.reversedDepthBuffer)return {supported:false,reason:'EXT_clip_control required for reversed test',reversedDepthBuffer};
    renderer.setRenderTarget(previous);renderer.setViewport(13,17,231,183);
    const viewport=new THREE.Vector4();renderer.getCurrentViewport(viewport);
    if(!cache.prepare(renderer,descriptor))return {supported:false,reason:cache.stats.reason,reversedDepthBuffer};
    const restored=new THREE.Vector4();renderer.getCurrentViewport(restored);
    // state.viewport is the actual active GL viewport; getCurrentViewport's
    // Three carrier is restored by setRenderTarget, so inspect GL once here
    // in the component (not in production's per-frame cache path).
    const gl=renderer.getContext(),actualViewport=Array.from(gl.getParameter(gl.VIEWPORT));
    if(renderer.getRenderTarget()!==previous||actualViewport.some((x,i)=>x!==viewport.getComponent(i)))throw new Error('Weather bake did not restore active target/viewport');
    uniforms.uAtlasSize.value.set(cache.stats.width,cache.stats.height);
    for(const [mode,name] of [[0,'equal-area-random'],[1,'texel-centers'],[2,'longitude-seam'],[3,'disabled-analytic']]){
      uniforms.uMode.value=mode;cache.uniforms.uHabitatWeatherReady.value=mode===3?0:1;
      renderer.setRenderTarget(readback);renderer.render(scene,camera);renderer.readRenderTargetPixels(readback,0,0,256,256,pixels);
      const result=summarize(pixels);result.case=name;
      if(mode===2){
        let maxRaw=0,maxCoverage=0;
        for(let i=0;i<pixels.length;i+=8){maxRaw=Math.max(maxRaw,Math.abs(pixels[i]-pixels[i+4]));maxCoverage=Math.max(maxCoverage,Math.abs(pixels[i+1]-pixels[i+5]));}
        result.seam={maxRaw,maxCoverage};if(maxRaw>.001||maxCoverage>.003)throw new Error('Cylindrical weather atlas has a longitude seam');
      }
      if(mode===3&&(result.raw.max!==0||result.coverage.max!==0))throw new Error('Disabled weather cache differs from the analytic owner');
      evidence.push(result);
    }
    if(gl.getError()!==gl.NO_ERROR)throw new Error('Weather GPU component GL error');
    const debug=gl.getExtension('WEBGL_debug_renderer_info');
    return {supported:true,reversedDepthBuffer:renderer.capabilities.reversedDepthBuffer,descriptor,atlas:{...cache.stats},gpu:debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER),activeViewportBefore:viewport.toArray(),activeViewportAfter:actualViewport,evidence};
  }finally{
    scene.clear();cache.dispose();geometry.dispose();material.dispose();readback.dispose();previous.dispose();
    renderer.dispose();renderer.forceContextLoss();canvas.remove();
  }
}
