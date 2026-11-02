// One canonical analytic weather field for the main density and GPU atlas.
// The atlas changes its representation by interpolation, not its seed,
// geography, climate thresholds, or conditional coverage calibration.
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
  float raw=bodyNoise(geography/${HABITAT_WEATHER_SCALE}.);
  vec3 bounds=habitatWeatherClimate(climate);
  return vec2(raw,smoothstep(bounds.x,bounds.y,raw));
}
`;
