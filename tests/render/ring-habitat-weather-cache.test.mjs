import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {COSMIC_BODY_NOISE_GLSL} from '../../src/render/cosmic-body-noise.js';
import {RING_HABITAT_AIR_GLSL} from '../../src/render/ring-habitat-atmosphere.js';
import {RING_HABITAT_WEATHER_FIELD_GLSL} from '../../src/render/ring-habitat-weather-field.js';
import {createHabitatWeatherCache,acquireHabitatWeatherFallback,HABITAT_WEATHER_BAKE_FRAGMENT} from '../../src/render/ring-habitat-weather-cache.js';

const descriptor=()=>({bodyId:'ring:test',bodyRadius:830000,groundRadius:.99,minY:-.018,maxY:.018,phase:31.7,climate:0});
function rendererMock(maxTextureSize=16384){
  const previous={name:'previous opaque target',viewport:new THREE.Vector4(0,0,1280,800),scissorTest:true};
  const state={target:previous,face:2,level:1,viewport:new THREE.Vector4(11,17,640,360),scissor:new THREE.Vector4(3,5,311,177),test:true};
  return {fixtureState:state,state:{viewport(value){state.viewport.copy(value);}},capabilities:{maxTextureSize},xr:{enabled:true},autoClear:true,calls:[],error:null,
    getRenderTarget(){return state.target;},getActiveCubeFace(){return state.face;},getActiveMipmapLevel(){return state.level;},
    getCurrentViewport(out){return out.copy(state.viewport);},
    setRenderTarget(target,face=0,level=0){state.target=target;state.face=face;state.level=level;state.viewport.copy(target.viewport);state.test=target.scissorTest;},
    render(scene,camera){
      this.calls.push({scene,camera,target:state.target});
      state.viewport.set(0,0,state.target.width,state.target.height);
      assert.equal(this.xr.enabled,false);assert.equal(this.autoClear,false);assert.equal(state.test,false);
      if(this.error)throw this.error;
    },
  };
}

test('GPU bake and density query share the same canonical analytic weather and original noise owner',()=>{
  assert.ok(HABITAT_WEATHER_BAKE_FRAGMENT.includes(COSMIC_BODY_NOISE_GLSL));
  assert.ok(HABITAT_WEATHER_BAKE_FRAGMENT.includes(RING_HABITAT_WEATHER_FIELD_GLSL));
  assert.ok(RING_HABITAT_AIR_GLSL.includes(RING_HABITAT_WEATHER_FIELD_GLSL));
  // This source identity protects a real producer-consumer field boundary;
  // rendered/interpolation error still requires the native GPU measurement.
});

test('weather cache is lazy, bounded, keyed to body field state and restores the renderer',()=>{
  const cache=createHabitatWeatherCache(),renderer=rendererMock(),body=descriptor();
  const original=renderer.getRenderTarget(),map=cache.uniforms.uHabitatWeatherMap,band=cache.uniforms.uHabitatWeatherBand;
  const oldViewport=renderer.fixtureState.viewport.clone(),oldScissor=renderer.fixtureState.scissor.clone();
  let targetDisposed=0,materialDisposed=0,geometryDisposed=0;
  try{
    assert.equal(cache.stats.bytes,0);assert.equal(cache.uniforms.uHabitatWeatherReady.value,0);
    assert.equal(map.value.image.data.length,2);assert.equal(renderer.calls.length,0);
    assert.equal(cache.prepare(renderer,body),true);
    const {target,scene}=renderer.calls[0],mesh=scene.children[0];
    assert.equal(renderer.calls[0].camera.isOrthographicCamera,true,'reversed-depth renderers require a real projection camera');
    target.addEventListener('dispose',()=>targetDisposed++);mesh.material.addEventListener('dispose',()=>materialDisposed++);mesh.geometry.addEventListener('dispose',()=>geometryDisposed++);
    assert.equal(target.width,8192);assert.equal(target.height,128);assert.equal(cache.stats.bytes,2*8192*128);
    assert.equal(target.texture.format,THREE.RGFormat);assert.equal(target.texture.internalFormat,'RG8');assert.equal(target.texture.type,THREE.UnsignedByteType);
    assert.equal(target.texture.generateMipmaps,false);assert.equal(target.depthBuffer,false);assert.equal(target.stencilBuffer,false);
    assert.equal(target.texture.wrapS,THREE.RepeatWrapping);assert.equal(target.texture.wrapT,THREE.ClampToEdgeWrapping);
    assert.equal(cache.uniforms.uHabitatWeatherMap,map);assert.equal(cache.uniforms.uHabitatWeatherBand,band);
    assert.equal(map.value,target.texture);assert.deepEqual(band.value.toArray(),[body.minY,body.maxY]);
    assert.equal(mesh.material.uniforms.uGroundRadiusWorld.value,body.groundRadius*body.bodyRadius);
    assert.deepEqual(mesh.material.uniforms.uBandWorld.value.toArray(),[body.minY*body.bodyRadius,body.maxY*body.bodyRadius]);
    assert.equal(renderer.getRenderTarget(),original);assert.equal(renderer.getActiveCubeFace(),2);assert.equal(renderer.getActiveMipmapLevel(),1);
    assert.ok(renderer.fixtureState.viewport.equals(oldViewport));assert.ok(renderer.fixtureState.scissor.equals(oldScissor));assert.equal(renderer.fixtureState.test,true);assert.equal(renderer.autoClear,true);assert.equal(renderer.xr.enabled,true);
    assert.equal(cache.prepare(renderer,body),true);assert.equal(renderer.calls.length,1,'steady camera/frame updates allocate or bake nothing');
    for(const [key,value] of [['bodyId','ring:other'],['phase',32.1],['climate',2],['minY',-.017],['maxY',.019],['groundRadius',.991],['bodyRadius',831000]]){
      body[key]=value;cache.prepare(renderer,body);
    }
    assert.equal(renderer.calls.length,8);assert.equal(cache.stats.bakes,8);
    assert.equal(renderer.calls.at(-1).scene,scene,'descriptor changes reuse bake geometry and material');
    cache.dispose();cache.dispose();
    assert.equal(targetDisposed,1);assert.equal(materialDisposed,1);assert.equal(geometryDisposed,1);
    assert.equal(cache.uniforms.uHabitatWeatherReady.value,0);assert.equal(map.value,null);assert.equal(cache.stats.bytes,0);
    assert.throws(()=>cache.prepare(renderer,body),/disposed/);
  }finally{cache.dispose();}
});

test('unsupported dimensions retain the analytic weather path without pretending a bake succeeded',()=>{
  for(const [renderer,body,reason] of [[rendererMock(4096),descriptor(),/MAX_TEXTURE_SIZE/],[rendererMock(),{...descriptor(),bodyRadius:2000000},/capacity/]]){
    const cache=createHabitatWeatherCache();
    try{
      assert.equal(cache.prepare(renderer,body),false);assert.equal(cache.stats.status,'unsupported');assert.match(cache.stats.reason,reason);
      assert.equal(cache.uniforms.uHabitatWeatherReady.value,0);assert.equal(cache.stats.bytes,0);assert.equal(renderer.calls.length,0);
      assert.equal(cache.prepare(renderer,body),false);assert.equal(renderer.calls.length,0);
    }finally{cache.dispose();}
  }
  const cache=createHabitatWeatherCache(),renderer=rendererMock(),body=descriptor();
  try{
    cache.prepare(renderer,body);let retired=0;renderer.calls[0].target.addEventListener('dispose',()=>retired++);
    body.bodyRadius=2000000;
    assert.equal(cache.prepare(renderer,body),false);assert.equal(retired,1);assert.equal(cache.stats.bytes,0,'unsupported replacement fields release the obsolete target');
  }finally{cache.dispose();}
});

test('retire and lazy recreate mutate borrowed values without replacing the material or temporal uniform records',()=>{
  const lease=acquireHabitatWeatherFallback();
  const uniforms={uHabitatWeatherMap:{value:lease.texture},uHabitatWeatherReady:{value:0},uHabitatWeatherBand:{value:new THREE.Vector2()},unrelated:{value:17}};
  const records=[uniforms.uHabitatWeatherMap,uniforms.uHabitatWeatherReady,uniforms.uHabitatWeatherBand],band=uniforms.uHabitatWeatherBand.value;
  let cache=createHabitatWeatherCache({uniforms});
  try{
    assert.equal(cache.uniforms,uniforms);cache.prepare(rendererMock(),descriptor());cache.dispose();
    cache=createHabitatWeatherCache({uniforms});cache.prepare(rendererMock(),descriptor());
    for(const [i,key] of ['uHabitatWeatherMap','uHabitatWeatherReady','uHabitatWeatherBand'].entries())assert.equal(uniforms[key],records[i]);
    assert.equal(uniforms.uHabitatWeatherBand.value,band);assert.equal(uniforms.unrelated.value,17);
    assert.equal(uniforms.uHabitatWeatherReady.value,1);
  }finally{cache.dispose();lease.release();}
});

test('failed GPU draws preserve the original error, restore state and do not silently retry',()=>{
  const cache=createHabitatWeatherCache(),renderer=rendererMock(),body=descriptor(),error=new Error('fixture draw failure');
  const original=renderer.getRenderTarget();renderer.error=error;
  try{
    assert.throws(()=>cache.prepare(renderer,body),e=>e===error);
    assert.equal(renderer.getRenderTarget(),original);assert.equal(renderer.xr.enabled,true);assert.equal(renderer.autoClear,true);
    assert.equal(cache.stats.status,'error');assert.equal(cache.stats.bakes,0);assert.equal(cache.uniforms.uHabitatWeatherReady.value,0);
    assert.throws(()=>cache.prepare(renderer,body),e=>e===error);assert.equal(renderer.calls.length,1);
  }finally{cache.dispose();}
});

test('fallback leases and body-owned targets retire independently without retaining CPU pixel data',()=>{
  const a=acquireHabitatWeatherFallback(),b=acquireHabitatWeatherFallback(),cache=createHabitatWeatherCache();
  let releases=0;a.texture.addEventListener('dispose',()=>releases++);
  try{
    assert.equal(a.texture,b.texture);assert.equal(cache.uniforms.uHabitatWeatherMap.value,a.texture);
    a.release();a.release();cache.dispose();assert.equal(releases,0);
    b.release();assert.equal(releases,1);assert.equal(b.texture.image.data,null);
  }finally{a.release();b.release();cache.dispose();}
});
