/** Finite inner-ring air and a shared, bounded cloud volume. Coordinates and ray
 * lengths are normalized by body radius; cloud detail and caller footprints
 * use world lengths. These are optical approximations, not fluid dynamics.
 * AIR follows shared noise/intersections and precedes surface/atmosphere code.
 */
export const RING_HABITAT_SAMPLING = Object.freeze({
  airCells:8,
  cloudCells:48,
  mergeEvents:64,
  shadowSamples:8,
});

export const RING_HABITAT_AIR_GLSL = /* glsl */`
const int HABITAT_AIR_VIEW_CELLS=${RING_HABITAT_SAMPLING.airCells};
const int HABITAT_CLOUD_VIEW_CELLS=${RING_HABITAT_SAMPLING.cloudCells};
const int HABITAT_MERGE_EVENTS=${RING_HABITAT_SAMPLING.mergeEvents};
const int HABITAT_SHADOW_SAMPLES=${RING_HABITAT_SAMPLING.shadowSamples};
// An orthonormal body-fixed frame retains world wavelengths and keeps the
// value-noise lattice away from the ring's vertical/latitude directions.
const mat3 HABITAT_CLOUD_FRAME=mat3(.8,0.,-.6,.36,.8,.48,.48,-.6,.64);
float habitatAirThickness(float width){return min(.005,width*.25);}
float habitatAirDensity(float altitude,float height){
  return exp(-max(0.,altitude)/(height*.24))*(1.-smoothstep(height*.75,height,altitude));
}
float habitatOpticalOpacity(float extinction,float path){return 1.-exp(-extinction*path);}
bool habitatAirBounds(out vec4 shell,out vec2 gap,out float height){
  shell=vec4(0.);gap=vec2(0.);height=0.;
  if(uSectionCount<3)return false;
  height=habitatAirThickness(uSections[2].w-uSections[0].z);
  shell=vec4(uSections[0].x-height,uSections[0].x,uSections[0].z,uSections[2].w);
  gap=vec2(uGaps[0].x,max(uGaps[0].y,max(uGaps[1].y,uGaps[2].y)));
  return true;
}
float habitatAirEdge(vec3 point,vec4 shell,vec2 gap,float height){
  if(point.y<=shell.z||point.y>=shell.w||!solidArc(point,gap))return 0.;
  float edge=smoothstep(shell.z,shell.z+height*.75,point.y)
    *(1.-smoothstep(shell.w-height*.75,shell.w,point.y));
  if(gap.y>0.){
    float angle=abs(atan(sin(atan(point.z,point.x)-gap.x),cos(atan(point.z,point.x)-gap.x)));
    edge*=smoothstep(gap.y,gap.y+height/shell.y,angle);
  }
  return edge;
}
// Threshold the resolved field first. Each unresolved octave returns to the
// next coarser coverage, then to a climate's area mean, never threshold(.5).
float habitatCloudCoverageValues(float broad,float middle,float fine,float footprint,float rayFootprint,float low,float high,float mean){
  float envelope=smoothstep(low,high,broad);
  // Density has compact clear support: a high weather value cannot fill a
  // missing billow. Fine noise erodes the billow rather than birthing haze
  // in the otherwise clear majority of the ring.
  float coarse=envelope*.223;
  float medium=envelope*smoothstep(.52,.68,middle-.05);
  float detail=envelope*smoothstep(.52,.68,middle-(1.-fine)*.10);
  // Ray-cell averaging filters only unresolved smaller billows. It never
  // replaces resolved large weather systems with a constant all-ring mean.
  float localFootprint=max(footprint,rayFootprint);
  float coverage=mix(detail,medium,smoothstep(.3,1.1,localFootprint/400.));
  coverage=mix(coverage,coarse,smoothstep(.3,1.1,localFootprint/1800.));
  return mix(coverage,mean,smoothstep(.3,1.1,footprint/6500.));
}
float habitatCloudBase(float weather,float cluster){return .58+(weather-.5)*.08+cluster*.06;}
float habitatCloudTop(float base,float cluster){return base+.10+cluster*.18;}
float habitatCloudHeightProfile(float altitude,float height,float weather,float cluster){
  float base=habitatCloudBase(weather,cluster),top=habitatCloudTop(base,cluster);
  return smoothstep(height*base,height*(base+.045),altitude)
    *(1.-smoothstep(height*(top-.08),height*top,altitude));
}
float habitatSmoothIntegral(float x,float lo,float hi){
  float t=clamp((x-lo)/(hi-lo),0.,1.);
  return (hi-lo)*t*t*t*(1.-t*.5)+max(x-hi,0.);
}
float habitatCloudOverlapIntegral(float x,float base,float top){
  float overlap=base+.045-(top-.08);
  if(overlap<=0.)return 0.;
  // Usually the ramps are disjoint and U*(1-D)=U-D. Low cluster values
  // admitted by AA can overlap them; integrate D*(1-U) there as well so
  // filtering does not silently change the existing cloud's mass or bounds.
  float s=clamp((x-(top-.08))/overlap,0.,1.);
  float a=overlap/.08,b=overlap/.045;
  float s2=s*s,s3=s2*s,s4=s3*s,s5=s4*s,s6=s5*s,s7=s6*s;
  float i22=s3/3.-s4*.5+s5/5.;
  float i23=s3/3.-s4*.75+s5*.6-s6/6.;
  float i32=s4*.25-s5*.4+s6/6.;
  float i33=s4*.25-s5*.6+s6*.5-s7/7.;
  return overlap*(9.*a*a*b*b*i22-6.*a*a*b*b*b*i23-6.*a*a*a*b*b*i32+4.*a*a*a*b*b*b*i33);
}
float habitatCloudProfileIntegral(float x,float weather,float cluster){
  float base=habitatCloudBase(weather,cluster),top=habitatCloudTop(base,cluster);
  return habitatSmoothIntegral(x,base,base+.045)-habitatSmoothIntegral(x,top-.08,top)
    +habitatCloudOverlapIntegral(x,base,top);
}
float habitatCloudHeightAverage(float lo,float hi,float height,float weather,float cluster){
  float a=lo/height,b=hi/height;
  // Below 1e-4 H, the midpoint rule avoids subtraction cancellation; its
  // interval is less than .23% of the narrowest profile transition width.
  if(b-a<=.0001)return habitatCloudHeightProfile((lo+hi)*.5,height,weather,cluster);
  float integral=habitatCloudProfileIntegral(b,weather,cluster)-habitatCloudProfileIntegral(a,weather,cluster);
  return clamp(integral/(b-a),0.,1.);
}
float habitatCloudRadialMinimum(float px,float pz,float dx,float dz,float halfSpan){
  float planar=dx*dx+dz*dz;
  float closest=planar>0.?clamp(-(px*dx+pz*dz)/planar,-halfSpan,halfSpan):0.;
  float x=px+dx*closest,z=pz+dz*closest;
  return sqrt(x*x+z*z);
}
// One optical scale for view transmission, cloud self-shadow and ground
// shadow. At H=4150 world units, mean density .35 over 1000 units has tau
// about 2.02; a density .20 edge over 50 units has tau only .058. Thick
// interiors can therefore lose direct light while the same thin edge remains
// transmissive. This is an artistic cloud optical depth, not fluid physics.
float habitatCloudExtinction(float density,float height){return density*24./height;}
vec4 habitatCloudBounds(vec4 shell,float height){
  return vec4(shell.y-height*.96,shell.y-height*.54,shell.z,shell.w);
}
float habitatCloudDensity(vec3 point,vec3 unitRay,float footprint,float rayFootprint,vec4 shell,vec2 gap,float height){
  float edge=habitatAirEdge(point,shell,gap,height);
  if(edge<=0.)return 0.;
  vec3 radial=vec3(point.x,0.,point.z)/length(point.xz);
  vec3 seed=uPhase*vec3(19013.,7301.,11027.);
  // Only weather is a ground-projected column. Projecting the billow field
  // too made every high cluster value a vertically extruded rectangular mask;
  // weak erosion could never break its saturated, flat slab interior.
  vec3 geography=vec3(radial.x*shell.y,point.y,radial.z*shell.y)*uBodyRadius+seed;
  float weather=bodyNoise(geography/6500.);
  // Weather thresholds and AA means retain the 100000-point equal-area
  // reference calibration: weather q80=.660, q90=.740, baseline temperate
  // mean .03684 and billow conditional mean .22306. Local 3D cloud forms
  // consume those existing thresholds; this is not native visual acceptance.
  float low=.64,high=.73,mean=.0368;
  if(uHabitatClimate==1){low=.67;high=.76;mean=.0285;}
  else if(uHabitatClimate==2){low=.73;high=.82;mean=.0157;}
  else if(uHabitatClimate==3){low=.60;high=.69;mean=.0497;}
  // Exact zero support of the existing coverage equation. Once weather's
  // pixel-area mean starts blending in, this shortcut is no longer valid.
  if(weather<=low&&footprint/6500.<=.3)return 0.;
  vec3 body=HABITAT_CLOUD_FRAME*(point*uBodyRadius+seed);
  float cluster=bodyNoise(body/1800.+vec3(17.,31.,11.));
  // Erosion cannot add density to a cluster <=.52. This remains an exact
  // zero only before the unresolved-cluster mean starts blending in.
  if(cluster<=.52&&max(footprint,rayFootprint)/1800.<=.3)return 0.;
  float heightWeather=mix(weather,.5,smoothstep(.3,1.1,footprint/6500.));
  float heightCluster=mix(cluster,.5,smoothstep(.3,1.1,max(footprint,rayFootprint)/1800.));
  float halfSpan=rayFootprint*.5/uBodyRadius;
  float nearRadius=habitatCloudRadialMinimum(point.x,point.z,unitRay.x,unitRay.z,halfSpan);
  float farRadius=max(length(point.xz-unitRay.xz*halfSpan),length(point.xz+unitRay.xz*halfSpan));
  // Optical prefilter: hold this sample's weather/cluster shape fixed and
  // analytically average its height profile over the actual radial-height
  // range of the ray cell. The interior closest point matters at grazing
  // incidence. This is a height-box approximation, not new cloud geometry.
  float profile=habitatCloudHeightAverage(shell.y-farRadius,shell.y-nearRadius,height,heightWeather,heightCluster);
  if(profile<=0.)return 0.;
  float fine=bodyNoise(body/400.+vec3(13.,7.,29.));
  float coverage=habitatCloudCoverageValues(weather,cluster,fine,footprint,rayFootprint,low,high,mean);
  return edge*profile*coverage;
}
float habitatCellBoundary(float lo,float hi,float index,float samples){
  return index>=samples?hi:lo+(hi-lo)*index/samples;
}
float habitatGaussPoint(float lo,float hi,float side){
  return mix(lo,hi,.5+side*.2886751345948129);
}
bool habitatRayCell(vec4 intervals,int count,int budget,int index,out float lo,out float hi){
  lo=1.e25;hi=1.e25;
  if(count==0||index>=budget)return false;
  int samples=count==1?budget:budget/2,segment=index/samples,local=index-segment*samples;
  vec2 interval=segment==0?intervals.xy:intervals.zw;
  lo=habitatCellBoundary(interval.x,interval.y,float(local),float(samples));
  hi=habitatCellBoundary(interval.x,interval.y,float(local+1),float(samples));
  return true;
}
// The ground and the visible volume sample this exact same geographic density.
// The ground's existing geometric light query owns solid/terrain occlusion.
float habitatCloudShadow(vec3 point,float groundRadius,float footprint){
  vec4 shell;vec2 gap;float height;
  if(!habitatAirBounds(shell,gap,height))return 0.;
  shell.y=groundRadius;shell.x=groundRadius-height;
  float minimum=max(.2/uBodyRadius,1.e-8);
  vec4 intervals;int count;
  if(!ringLatticeIntervals(point,uLight,habitatCloudBounds(shell,height),vec2(minimum,1.e24),intervals,count))return 0.;
  float opticalDepth=0.;int samples=count==1?HABITAT_SHADOW_SAMPLES:HABITAT_SHADOW_SAMPLES/2;
  for(int segment=0;segment<2;segment++){
    if(segment>=count)break;
    float lo=segment==0?intervals.x:intervals.z,hi=segment==0?intervals.y:intervals.w;
    float stepSize=(hi-lo)/float(samples);
    for(int step=0;step<HABITAT_SHADOW_SAMPLES;step++){
      if(step>=samples)break;
      vec3 p=point+uLight*(lo+(float(step)+.5)*stepSize);
      opticalDepth+=habitatCloudExtinction(habitatCloudDensity(p,uLight,footprint,stepSize*uBodyRadius,shell,gap,height),height)*stepSize;
    }
  }
  return habitatOpticalOpacity(opticalDepth,1.);
}
void habitatAirBlend(vec3 source,float opacity,inout vec3 radiance,inout float transmittance){
  radiance+=source*opacity*transmittance;
  transmittance*=1.-opacity;
}
vec3 habitatAirSource(vec3 point,vec3 unitRay){
  vec3 up=-vec3(point.x,0.,point.z)/length(point.xz);
  float sun=smoothstep(-.1,.22,dot(up,uLight));
  float phase=.75*(1.+dot(unitRay,uLight)*dot(unitRay,uLight));
  vec3 sky=vec3(.20,.38,.67);
  if(uHabitatClimate==1)sky=vec3(.22,.40,.66);
  else if(uHabitatClimate==2)sky=vec3(.31,.36,.46);
  else if(uHabitatClimate==3)sky=vec3(.19,.39,.64);
  return sky*(.025+sun*.75*(.65+.35*phase));
}
float habitatCloudLightMean(float localDensity,float outerDensity){
  return localDensity*.25+outerDensity*.75;
}
vec3 habitatCloudSource(vec3 point,float footprint,float localDensity,vec4 shell,vec2 gap,float height){
  vec3 up=-vec3(point.x,0.,point.z)/length(point.xz);
  float sun=smoothstep(-.1,.22,dot(up,uLight));
  float altitude=shell.y-length(point.xz);
  vec3 ambient=mix(vec3(.095,.12,.16),vec3(.16,.19,.22),smoothstep(height*.62,height*.96,altitude));
  if(sun<=0.)return ambient;
  // Two-node left Gauss-Radau: reuse the known density here and place the
  // existing single solar probe at 2/3 of the local column. A midpoint-only
  // probe in a clear gap incorrectly gave the current dense lobe full light.
  // This is still a bounded single-scattering approximation.
  vec4 intervals;int count;float sunlight=1.;
  if(ringLatticeIntervals(point,uLight,habitatCloudBounds(shell,height),vec2(0.,height*3.),intervals,count)){
    float lo=intervals.x,hi=intervals.y;
    vec3 probe=point+uLight*(lo+(hi-lo)*(2./3.));
    float density=habitatCloudDensity(probe,uLight,footprint,(hi-lo)*uBodyRadius,shell,gap,height);
    float meanDensity=habitatCloudLightMean(localDensity,density);
    sunlight=1.-habitatOpticalOpacity(habitatCloudExtinction(meanDensity,height),hi-lo);
  }
  return ambient+vec3(.62,.61,.58)*sun*sunlight;
}
`;

export const RING_HABITAT_ATMOSPHERE_GLSL = /* glsl */`
bool habitatAtmosphere(vec3 origin,vec3 unitRay,float minimum,float maximum,out vec3 color,out float alpha,out float distance){
  color=vec3(0.);alpha=0.;distance=0.;
  if(maximum<=minimum)return false;
  vec4 shell;vec2 gap;float height;
  if(!habitatAirBounds(shell,gap,height))return false;
  // The shared scene-depth owner supplies a physical foreground maximum.
  // The body's own nearest solid may shorten it further, never extend it.
  // Both air and clouds therefore end before a ship, floor or mountain.
  vec3 solidPoint,solidNormal;float solidDistance;
  if(bodyCast(origin,unitRay,minimum,solidPoint,solidNormal,solidDistance))maximum=min(maximum,solidDistance);
  vec4 intervals;int intervalCount;
  if(!ringLatticeIntervals(origin,unitRay,shell,vec2(minimum,maximum),intervals,intervalCount))return false;
  // Clouds own their exact finite radial intervals, clipped by the very same
  // Y, gap support and opaque maximum as air. None of their ${RING_HABITAT_SAMPLING.cloudCells * 2} density samples
  // is spent in clear air below/above the cloud layer or across the ring void.
  vec4 cloudIntervals;int cloudCount;
  bool intersectsCloud=ringLatticeIntervals(origin,unitRay,habitatCloudBounds(shell,height),vec2(minimum,maximum),cloudIntervals,cloudCount);
  if(!intersectsCloud)cloudCount=0;
  int airIndex=0,cloudIndex=0;
  float airLo,airHi,cloudLo,cloudHi;
  bool hasAir=habitatRayCell(intervals,intervalCount,HABITAT_AIR_VIEW_CELLS,airIndex,airLo,airHi);
  bool hasCloud=habitatRayCell(cloudIntervals,cloudCount,HABITAT_CLOUD_VIEW_CELLS,cloudIndex,cloudLo,cloudHi);
  bool airLoaded=false,cloudLoaded=false;
  float cursor=airLo,airExtinction=0.,cloudExtinction=0.;
  vec3 airSource=vec3(0.),cloudSource=vec3(0.),radiance=vec3(0.);
  float transmittance=1.,entry=1.e25;
  // Merge the two ordered cell streams. At most ${RING_HABITAT_SAMPLING.airCells} air ends, ${RING_HABITAT_SAMPLING.cloudCells} cloud ends and
  // 2 cloud starts occur. Their actual interleaving determines composition;
  // separate fog/cloud passes would put the whole fog column in the wrong place.
  for(int event=0;event<HABITAT_MERGE_EVENTS;event++){
    if(!hasAir)break;
    if(hasCloud&&cloudHi<=cursor){
      cloudIndex++;hasCloud=habitatRayCell(cloudIntervals,cloudCount,HABITAT_CLOUD_VIEW_CELLS,cloudIndex,cloudLo,cloudHi);
      cloudLoaded=false;continue;
    }
    if(!airLoaded){
      vec3 p=origin+unitRay*(airLo+airHi)*.5;
      float density=habitatAirDensity(shell.y-length(p.xz),height)*habitatAirEdge(p,shell,gap,height);
      airExtinction=density*.17/height;airSource=habitatAirSource(p,unitRay);
      airLoaded=true;
    }
    bool inCloud=hasCloud&&cloudLo<=cursor&&cloudHi>cursor;
    if(inCloud&&!cloudLoaded){
      cloudExtinction=0.;cloudSource=vec3(0.);
      // Two-point Gauss quadrature resolves a curved cloud profile inside
      // each cell instead of coherently sampling one radial height sixteen
      // times. ${RING_HABITAT_SAMPLING.cloudCells} cells * 2 points + ${RING_HABITAT_SAMPLING.airCells} air points = ${RING_HABITAT_SAMPLING.cloudCells * 2 + RING_HABITAT_SAMPLING.airCells} view samples maximum.
      for(int quadrature=0;quadrature<2;quadrature++){
        float t=habitatGaussPoint(cloudLo,cloudHi,quadrature==0?-1.:1.);
        vec3 p=origin+unitRay*t;
        // Along-ray filtering is independent of the pixel-cone footprint.
        float footprint=t*uPixelAngle*uBodyRadius;
        float rayFootprint=(cloudHi-cloudLo)*uBodyRadius*.5;
        float density=habitatCloudDensity(p,unitRay,footprint,rayFootprint,shell,gap,height);
        float extinction=habitatCloudExtinction(density,height);
        cloudExtinction+=extinction*.5;
        if(density>0.){
          cloudSource+=habitatCloudSource(p,footprint,density,shell,gap,height)*extinction*.5;
        }
      }
      if(cloudExtinction>0.)cloudSource/=cloudExtinction;
      cloudLoaded=true;
    }
    float next=airHi;
    if(hasCloud)next=min(next,inCloud?cloudHi:cloudLo);
    float activeCloud=inCloud?cloudExtinction:0.,extinction=airExtinction+activeCloud;
    if(extinction>0.&&next>cursor){
      vec3 source=(airSource*airExtinction+cloudSource*activeCloud)/extinction;
      habitatAirBlend(source,habitatOpticalOpacity(extinction,next-cursor),radiance,transmittance);
      entry=min(entry,cursor);
    }
    cursor=next;
    if(hasCloud&&cursor>=cloudHi){
      cloudIndex++;hasCloud=habitatRayCell(cloudIntervals,cloudCount,HABITAT_CLOUD_VIEW_CELLS,cloudIndex,cloudLo,cloudHi);
      cloudLoaded=false;
    }
    if(cursor>=airHi){
      airIndex++;hasAir=habitatRayCell(intervals,intervalCount,HABITAT_AIR_VIEW_CELLS,airIndex,airLo,airHi);
      if(hasAir)cursor=airLo;
      airLoaded=false;
    }
  }
  alpha=1.-transmittance;
  if(alpha<=.001)return false;
  color=radiance/alpha;
  // With the whole volume physically clipped by scene depth, its own entry
  // is the depth carrier. No opacity threshold, far endpoint or bias decides
  // whether the entire column happens to pass an unrelated opaque depth test.
  distance=entry;
  return true;
}
`;
