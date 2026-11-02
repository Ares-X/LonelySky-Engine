import * as THREE from 'three';

/** Body-local positions in scene units, NOT radius-normalized body coordinates.
 * Only direct illumination is multiplied by this actual-mesh shadow visibility.
 * Each selected cascade uses four bilinearly weighted depth comparisons. Only
 * the transition band samples both maps (eight taps); inner/outer regions use four.
 */
export const RING_HABITAT_SHADOW_GLSL=/* glsl */`
uniform highp sampler2D uVegetationShadow,uVegetationShadowNear;
uniform mat4 uVegetationShadowMatrix,uVegetationShadowNearMatrix;
uniform vec3 uVegetationShadowOrigin,uVegetationShadowLight;
uniform vec2 uVegetationShadowTexel;
uniform float uVegetationShadowEnabled,uVegetationShadowBias,uVegetationShadowReversed;
float habitatVegetationPCF(highp sampler2D shadowMap,vec3 projected,float receiver){
  vec2 pixel=projected.xy/uVegetationShadowTexel-.5;
  vec2 weight=fract(pixel),base=(floor(pixel)+.5)*uVegetationShadowTexel;
  float a=texture(shadowMap,base).r;
  float b=texture(shadowMap,base+vec2(uVegetationShadowTexel.x,0.)).r;
  float c=texture(shadowMap,base+vec2(0.,uVegetationShadowTexel.y)).r;
  float d=texture(shadowMap,base+uVegetationShadowTexel).r;
  vec4 depth=mix(vec4(a,b,c,d),vec4(1.)-vec4(a,b,c,d),uVegetationShadowReversed);
  vec4 visible=step(vec4(receiver),depth);
  return mix(mix(visible.x,visible.y,weight.x),mix(visible.z,visible.w,weight.x),weight.y);
}
float habitatVegetationVisibility(vec3 bodyLocalPoint,vec3 groundNormal){
  if(uVegetationShadowEnabled<.5)return 1.;
  // Both cascades and the depth vertices subtract this identical local origin
  // before the tree offsets or projection matrix can lose sub-unit precision.
  vec3 relative=bodyLocalPoint-uVegetationShadowOrigin;
  vec3 nearPoint=(uVegetationShadowNearMatrix*vec4(relative,1.)).xyz;
  float slope=1.-max(dot(groundNormal,uVegetationShadowLight),0.);
  float bias=uVegetationShadowBias*(1.+slope*2.);
  float nearWeight=0.;
  if(all(greaterThan(nearPoint,vec3(0.)))&&all(lessThan(nearPoint,vec3(1.)))){
    vec2 edge=min(nearPoint.xy,vec2(1.)-nearPoint.xy);
    nearWeight=smoothstep(.025,.125,min(edge.x,edge.y));
  }
  float nearVisibility=1.;
  if(nearWeight>0.)nearVisibility=habitatVegetationPCF(uVegetationShadowNear,nearPoint,nearPoint.z-bias);
  if(nearWeight>=1.)return nearVisibility;
  vec3 farPoint=(uVegetationShadowMatrix*vec4(relative,1.)).xyz;
  float farVisibility=1.;
  if(all(greaterThan(farPoint,vec3(0.)))&&all(lessThan(farPoint,vec3(1.)))){
    vec2 edge=min(farPoint.xy,vec2(1.)-farPoint.xy);
    float coverage=smoothstep(0.,.015,min(edge.x,edge.y));
    farVisibility=mix(1.,habitatVegetationPCF(uVegetationShadow,farPoint,farPoint.z-bias),coverage);
  }
  return mix(farVisibility,nearVisibility,nearWeight);
}`;

/** Disabled defaults are shared by generic body shaders and the map owner. */
export function createRingHabitatShadowUniforms(mapSize=2048){
  return {
    uVegetationShadow:{value:null},uVegetationShadowNear:{value:null},
    uVegetationShadowMatrix:{value:new THREE.Matrix4()},uVegetationShadowNearMatrix:{value:new THREE.Matrix4()},
    uVegetationShadowOrigin:{value:new THREE.Vector3()},uVegetationShadowLight:{value:new THREE.Vector3()},
    uVegetationShadowTexel:{value:new THREE.Vector2(1/mapSize,1/mapSize)},
    uVegetationShadowEnabled:{value:0},uVegetationShadowBias:{value:0},uVegetationShadowReversed:{value:0},
  };
}

