/** Living inner ring surface. Geography retains the established world-fixed
 * continental fields. Actual solid height and geometric slope own mountains,
 * cliffs and snow placement. Canopy, stone and water normals are shallow
 * material relief; they add neither trees nor collidable terrain geometry.
 * Atmosphere and clouds belong to the separate optical layer.
 */
export const RING_HABITAT_SURFACE_GLSL = /* glsl */`
vec3 habitatGroundGradient(vec3 gradient,vec3 tangent,float radius){
  return tangent*dot(gradient,tangent)/radius+vec3(0.,gradient.y,0.);
}
float habitatCoverage(float value,float low,float high,float scale,float footprint,float mean){
  return mix(smoothstep(low,high,value),mean,smoothstep(.35,1.2,footprint/scale));
}
vec3 habitatSurface(vec3 point,vec3 geometricNormal,vec3 ray,float distance,float groundRadius,vec3 shadingNormal){
  float radius=length(point.xz);
  vec3 radial=vec3(point.x,0.,point.z)/radius,tangent=vec3(-radial.z,0.,radial.x),up=-radial;
  float actualHeight=max(0.,(groundRadius-radius)*uBodyRadius);
  float footprint=max(distance*uPixelAngle,max(length(dFdx(point)),length(dFdy(point))))*uBodyRadius;
  vec3 seed=uPhase*vec3(19013.,7301.,11027.);
  // Circular embedding is continuous across +/-pi. These are the existing
  // continent, region and coast scales and phase, rather than a new world draw.
  vec3 geography=vec3(radial.x,point.y,radial.z)*uBodyRadius+seed;
  vec3 surface=point*uBodyRadius+seed;
  vec4 continent=ringWorldField(geography,68000.,footprint,false);
  vec4 region=ringWorldField(geography+vec3(17000.,31000.,11000.),23000.,footprint,false);
  vec4 coastDetail=ringWorldField(geography+vec3(4700.,1300.,3100.),7100.,footprint,false);
  vec4 coast=continent*.61+region*.27+coastDetail*.12;
  vec4 coastCrag=ringRockRidge(geography+vec3(1300.,3700.,2300.),850.,footprint);
  vec4 coastLedge=ringRockRidge(geography+vec3(700.,1700.,3100.),170.,footprint);
  // Resolved inlets at 850/170 units interrupt the smooth continental level
  // sets. Values and slopes use identical weights so shore AA follows the
  // actual material boundary instead of outlining a coarser map underneath.
  coast+=vec4((coastCrag.x-.55)*.018+(coastLedge.x-.55)*.008,
    coastCrag.yzw*.018+coastLedge.yzw*.008);
  float seaLevel=.47;
  vec3 coastGradient=habitatGroundGradient(coast.yzw,tangent,radius);
  float coastSlope=length(coastGradient),coastAA=max(.00003,coastSlope*footprint);
  float macroLand=smoothstep(seaLevel-coastAA,seaLevel+coastAA,coast.x);
  macroLand=mix(macroLand,.62,smoothstep(.5,1.4,footprint/23000.));
  // Real protruding solids become islands even where the core's map is ocean.
  // A smooth few-unit tidal margin prevents a painted sea on mountain walls.
  float heightAA=max(1.,fwidth(actualHeight));
  float hillLand=smoothstep(2.-heightAA,12.+heightAA,actualHeight);
  float land=1.-(1.-macroLand)*(1.-hillLand);
  // Ecology averages the neighbouring mesh slopes, while the exact face
  // normal remains authoritative for ray hits, shadow offsets and collisions.
  float upright=clamp(dot(shadingNormal,up),0.,1.);
  float steepness=sqrt(max(0.,1.-upright*upright))/max(upright,.08);
  // Palettes are linear reflectances. Climate changes ecology and snow line,
  // while the same geography, true solid normals and key light remain owners.
  vec3 meadowLow=vec3(.045,.070,.028),meadowHigh=vec3(.095,.115,.052);
  vec3 forestLow=vec3(.016,.050,.022),forestHigh=vec3(.039,.10,.039);
  vec3 soil=vec3(.245,.215,.13),rockLow=vec3(.12,.135,.13),rockHigh=vec3(.23,.235,.21);
  vec3 sand=vec3(.34,.305,.205),snowColor=vec3(.64,.71,.75);
  vec3 deepWater=vec3(.003,.018,.033),shoalWater=vec3(.018,.085,.075);
  float moisture=.56,snowLine=uHabitatEcology.y,forestCeiling=uHabitatEcology.x;
  if(uHabitatClimate==1){
    meadowLow=vec3(.105,.135,.055);meadowHigh=vec3(.18,.205,.10);
    forestLow=vec3(.018,.047,.030);forestHigh=vec3(.043,.092,.052);
    rockLow=vec3(.26,.285,.29);rockHigh=vec3(.41,.425,.41);
    deepWater=vec3(.004,.016,.031);shoalWater=vec3(.025,.075,.080);
    moisture=.44;
  }else if(uHabitatClimate==2){
    meadowLow=vec3(.21,.20,.087);meadowHigh=vec3(.34,.285,.135);
    forestLow=vec3(.083,.11,.036);forestHigh=vec3(.15,.19,.061);
    soil=vec3(.34,.235,.125);rockLow=vec3(.31,.235,.17);rockHigh=vec3(.48,.37,.24);
    sand=vec3(.48,.39,.235);shoalWater=vec3(.018,.073,.062);
    moisture=.16;
  }else if(uHabitatClimate==3){
    meadowLow=vec3(.065,.145,.032);meadowHigh=vec3(.15,.235,.05);
    forestLow=vec3(.013,.061,.026);forestHigh=vec3(.034,.125,.046);
    soil=vec3(.28,.205,.115);rockLow=vec3(.23,.265,.23);rockHigh=vec3(.37,.385,.30);
    sand=vec3(.48,.43,.29);deepWater=vec3(.002,.021,.036);shoalWater=vec3(.018,.11,.085);
    moisture=.76;
  }
  vec4 forestMass=ringWorldField(geography+vec3(1753.,701.,3121.),3400.,footprint,false);
  vec4 woodland=ringWorldField(surface+vec3(137.,431.,271.),420.,footprint,false);
  vec4 canopy=ringWorldField(surface+vec3(17.,79.,113.),18.,footprint,false);
  vec4 stone=ringWorldField(surface+vec3(11.,37.,53.),12.,footprint,false);
  vec4 grit=ringWorldField(surface+vec3(71.,17.,43.),.8,footprint,false);
  // Broad, ordinary value fields provide restrained rock variation. Avoid a
  // ridge transform: its folded level sets would paint a cellular white web.
  // These are material fields, not an erosion or terrain-formation solver.
  vec4 rockBroad=ringWorldField(surface+vec3(491.,1171.,733.),800.,footprint,false);
  vec4 rockMedium=ringWorldField(surface+vec3(121.,379.,617.),240.,footprint,false);
  vec4 rockFine=ringWorldField(surface+vec3(317.,103.,577.),64.,footprint,false);
  vec4 rockField=rockBroad*.64+rockMedium*.27+rockFine*.09;
  vec4 fractures=ringWorldField(surface+vec3(71.,193.,43.),9.,footprint,false);
  float wetness=clamp(moisture+(region.x-.5)*.65+(coastDetail.x-.5)*.2,0.,1.);
  float forestMean=clamp((wetness-.08)*1.3,0.,.9);
  // Kilometre-scale connected stands own the grouping. The 420-unit field
  // only roughens their boundaries, rather than scattering bright clearings.
  float standValue=forestMass.x*.86+woodland.x*.14+wetness*.32;
  float forest=habitatCoverage(standValue,.56,.75,3400.,footprint,forestMean);
  forest*=1.-smoothstep(forestCeiling-100.,forestCeiling+90.,actualHeight);
  // The retained kilometre-scale mesh expresses broad escarpments, not
  // vertical individual rock faces. Expose mixed bedrock on its sustained
  // 12--33 degree slopes rather than requiring an almost absent 33--56 degree
  // cliff before any geology can appear.
  forest*=1.-smoothstep(.35,.8,steepness);
  float exposedRock=smoothstep(.22,.65,steepness);
  exposedRock=max(exposedRock,smoothstep(forestCeiling+40.,forestCeiling+210.,actualHeight)*.48);
  // Height, geometric slope and a fixed prevailing wind own snow coverage.
  // Only a small 800-unit variation remains; fine rock fields never gate snow.
  vec3 prevailingWind=tangent*.83+vec3(0.,.557763,0.);
  float windExposure=dot(geometricNormal,prevailingWind);
  float snowAA=max(45.,heightAA*2.);
  float snowAltitude=snowLine+(region.x-.5)*140.+windExposure*95.+(rockBroad.x-.5)*35.;
  float retention=.74-.18*windExposure+(rockBroad.x-.5)*.08;
  float snow=smoothstep(snowAltitude-snowAA,snowAltitude+snowAA,actualHeight)
    *smoothstep(.38,.88,upright)*retention;
  vec3 meadow=mix(meadowLow,meadowHigh,clamp(wetness*.5+region.x*.5,0.,1.));
  meadow=mix(soil,meadow,smoothstep(.12,.36,wetness));
  // Hundred-unit soil/vegetation organisation bridges the regional ecology
  // and craft-scale leaves. These continuous variations stay inside each
  // biome; they never cut another high-contrast set of map-shaped patches.
  float groundMoisture=clamp(wetness+(woodland.x-.5)*.32+(rockBroad.x-.5)*.18,0.,1.);
  float coverVariation=(rockMedium.x-.5)*.20+(rockFine.x-.5)*.09;
  meadow=mix(meadow*vec3(1.12,1.02,.87),meadow*vec3(.72,.86,.82),groundMoisture);
  meadow*=1.+coverVariation+(woodland.x-.5)*.18;
  float exposedSoil=smoothstep(.58,.84,woodland.x)*(1.-groundMoisture)*.24;
  meadow=mix(meadow,soil*.55,exposedSoil);
  vec3 forestColor=mix(forestLow,forestHigh,.25+forestMass.x*.4)
    *( .87+canopy.x*.20+(woodland.x-.5)*.20+(rockMedium.x-.5)*.12);
  vec3 groundColor=mix(meadow,forestColor,forest);
  vec3 rock=mix(rockLow,rockHigh,region.x);
  // Bedding follows actual solid height. It does not invent a large painted
  // mountain or substitute a normal-noise ridge for terrain geometry.
  float beddingPhase=actualHeight*.026+rockBroad.x*.8;
  float bedding=.5+.5*sin(beddingPhase)*(1.-smoothstep(.45,1.6,fwidth(beddingPhase)));
  rock*=.84+rockField.x*.32;
  rock*=.98+(bedding-.5)*.035+(stone.x-.5)*.025;
  groundColor=mix(groundColor,rock,exposedRock);
  float coastBand=max(.00012,coastSlope*(35.+woodland.x*60.+forestMass.x*25.));
  float beach=(1.-smoothstep(coastAA,coastAA+coastBand,abs(coast.x-seaLevel)))*(1.-hillLand);
  beach=max(beach,hillLand*(1.-macroLand)*(1.-smoothstep(8.,28.,actualHeight)));
  beach*=1.-smoothstep(.3,.85,steepness);
  // Broken tidal sediment, rather than a continuous bright outline around
  // every landmass. This is material coverage, not a simulated sea floor.
  beach*=smoothstep(.24,.70,woodland.x*.65+rockBroad.x*.35);
  groundColor=mix(groundColor,sand,beach*.32);
  vec3 settledSnow=snowColor*(.93+(rockBroad.x-.5)*.10+(stone.x-.5)*.025);
  groundColor=mix(groundColor,settledSnow,snow);
  // At most a few units of canopy/stone relief; all mountain-scale form and
  // cliff lighting comes from geometricNormal. Filter values AND derivatives.
  vec3 materialGradient=stone.yzw*.16+grit.yzw*.012;
  materialGradient+=canopy.yzw*(forest*2.4*(1.-exposedRock)*(1.-snow));
  materialGradient+=(woodland.yzw*4.+rockMedium.yzw*.6)*(1.-exposedRock)*(1.-snow);
  materialGradient+=habitatGroundGradient(coastLedge.yzw,tangent,radius)*.7*exposedRock;
  materialGradient+=(rockField.yzw*2.+fractures.yzw*.09)*exposedRock*(1.-snow*.75);
  materialGradient+=rockBroad.yzw*.3*snow;
  materialGradient-=shadingNormal*dot(materialGradient,shadingNormal);
  vec3 landNormal=normalize(shadingNormal-materialGradient);
  // Optical wavelets are fixed world fields and material normal relief only.
  // Their irregular slopes break up the sun reflection without repeating lamps.
  vec3 waveA=vec3(.18,.12,.09),waveB=vec3(.57,-.31,.38);
  vec3 waterGradient=waveA*cos(dot(geography,waveA))*.23*(1.-smoothstep(.4,1.6,footprint*length(waveA)))
    +waveB*cos(dot(geography,waveB))*.045*(1.-smoothstep(.4,1.6,footprint*length(waveB)));
  waterGradient+=stone.yzw*.12;
  waterGradient=habitatGroundGradient(waterGradient,tangent,radius);
  vec3 waterNormal=normalize(shadingNormal-waterGradient);
  // One geometric shadow query for the visible material, including a shoreline
  // pixel's coverage blend, rather than casting twice for hidden alternatives.
  float groundLight=ringDirectLight(point,geometricNormal,normalize(mix(waterNormal,landNormal,land)));
  groundLight*=1.-habitatCloudShadow(point,groundRadius,footprint);
  float canopyOcclusion=1.-forest*.25*(1.-canopy.x);
  // Cool sky bounce is reflected incident light, never surface emission.
  vec3 skyBounce=vec3(.085,.112,.14)*( .65+.35*upright)*canopyOcclusion;
  vec3 landColor=groundColor*(skyBounce+vec3(1.32,1.25,1.10)*groundLight);
  vec3 halfVector=uLight-ray;
  float halfSquared=dot(halfVector,halfVector);
  if(halfSquared>1.e-12){
    vec3 halfDirection=halfVector*inversesqrt(halfSquared);
    float sheen=pow(max(dot(landNormal,halfDirection),0.),mix(24.,48.,snow));
    landColor+=vec3(.055,.059,.059)*sheen*groundLight*(exposedRock*.35+snow*.65);
  }
  // A narrow optical shore tint. Coast-field values do not constitute depth;
  // there is no bathymetry input or submerged terrain claim in this model.
  float shallow=smoothstep(seaLevel-max(.0008,coastSlope*160.),seaLevel,coast.x);
  vec3 water=mix(deepWater,shoalWater,shallow);
  float waterLight=groundLight;
  float nv=max(dot(waterNormal,-ray),.0001),fresnel=.02+.98*pow(1.-nv,5.);
  vec3 reflected=reflect(ray,waterNormal);
  float openSky=clamp(dot(reflected,up)*.5+.5,0.,1.);
  vec3 reflectedSky=mix(vec3(.075,.14,.205),vec3(.29,.43,.55),openSky);
  vec3 waterColor=water*(vec3(.13,.17,.21)+vec3(1.04,.99,.86)*waterLight)*(1.-fresnel)
    +reflectedSky*fresnel*.75;
  if(halfSquared>1.e-12){
    vec3 halfDirection=halfVector*inversesqrt(halfSquared);
    float nh=max(dot(waterNormal,halfDirection),0.),vh=max(dot(-ray,halfDirection),0.);
    float roughness=.13+(stone.x-.5)*.035,alpha=roughness*roughness,a2=alpha*alpha;
    float denominator=nh*nh*(a2-1.)+1.;
    float distribution=a2/(3.14159265359*denominator*denominator);
    float nl=max(dot(waterNormal,uLight),0.);
    float smithV=2.*nv/(nv+sqrt(a2+(1.-a2)*nv*nv));
    float smithL=2.*nl/max(nl+sqrt(a2+(1.-a2)*nl*nl),.0001);
    float lightFresnel=.02+.98*pow(1.-vh,5.);
    float reflection=distribution*smithV*smithL*lightFresnel/max(4.*nv*nl,.0001);
    waterColor+=vec3(1.35,1.29,1.13)*reflection*waterLight;
  }
  return mix(waterColor,landColor,land);
}
`;
