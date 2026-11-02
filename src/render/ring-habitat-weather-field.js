// Canonical body-fixed weather domain. Analytic density and atlas baking
// consume this same field; its conditional means belong to the cloud owner.
export const HABITAT_WEATHER_SCALE=6500;
export const RING_HABITAT_WEATHER_FIELD_GLSL=/* glsl */`
vec3 habitatWeatherSeed(float phase){return phase*vec3(19013.,7301.,11027.);}
vec3 habitatWeatherClimate(int climate){
  if(climate==1)return vec3(.67,.76,.0285);
  if(climate==2)return vec3(.73,.82,.0157);
  if(climate==3)return vec3(.60,.69,.0497);
  return vec3(.64,.73,.0368);
}
vec2 habitatWeatherField(vec3 geography,int climate){
  vec3 p=geography/${HABITAT_WEATHER_SCALE}.;
  // Warp lattice 13000 world units. Each displacement component is bounded
  // by +/-3900 world units (Euclidean bound 6754.999u). No time/camera input.
  vec3 q=p*.5;
  vec3 displacement=1.2*(vec3(
    bodyNoise(q+vec3(17.,31.,11.)),
    bodyNoise(q+vec3(47.,7.,29.)),
    bodyNoise(q+vec3(13.,59.,3.)))-.5);
  float raw=bodyNoise(p+displacement);
  vec3 bounds=habitatWeatherClimate(climate);
  return vec2(raw,smoothstep(bounds.x,bounds.y,raw));
}
`;
