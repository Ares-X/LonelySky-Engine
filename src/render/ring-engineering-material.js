/** Exterior ring alloy. All relief here changes the material normal only;
 * the catalogue solids continue to own silhouettes, shadows and collisions.
 * The broad reflected sky is a fixed artistic lighting environment, not a
 * sampled scene or an additional physical light-transport simulation.
 */
export const RING_ENGINEERING_MATERIAL_GLSL = /* glsl */`
// Integral of smoothstep(0,1,x). It permits a box-filtered bevel value and
// slope from the same height profile, including subpixel fabrication edges.
float engineeringStepIntegral(float x){
  float t=clamp(x,0.,1.);
  return t*t*t*(1.-.5*t)+max(x-1.,0.);
}
float engineeringPlateProfile(float x,float span,float bevel){
  return smoothstep(0.,bevel,x)-smoothstep(span-bevel,span,x);
}
float engineeringPlateIntegral(float x,float span,float bevel){
  return bevel*(engineeringStepIntegral(x/bevel)-engineeringStepIntegral((x-span+bevel)/bevel));
}
vec2 engineeringPlateBevel(float x,float span,float bevel,float footprint){
  float halfPixel=footprint*.5;
  float value=(engineeringPlateIntegral(x+halfPixel,span,bevel)
    -engineeringPlateIntegral(x-halfPixel,span,bevel))/footprint;
  float slope=(engineeringPlateProfile(x+halfPixel,span,bevel)
    -engineeringPlateProfile(x-halfPixel,span,bevel))/footprint;
  return vec2(clamp(value,0.,1.),slope);
}
float engineeringInterval(float x,float center,float width,float footprint){
  return max(0.,min(x+footprint*.5,center+width*.5)-max(x-footprint*.5,center-width*.5))/footprint;
}
float engineeringPatch(vec2 point,vec2 center,vec2 size,vec2 footprint){
  return engineeringInterval(point.x,center.x,size.x,footprint.x)
    *engineeringInterval(point.y,center.y,size.y,footprint.y);
}
vec4 engineeringFinePartition(vec2 point,vec2 size,vec3 id,out float path){
  vec2 low=vec2(0.),high=size;path=1.;
  for(int depth=0;depth<4;depth++){
    if(depth==3&&bodyHash(id+vec3(61.,17.,73.))<.22)break;
    vec2 span=high-low;
    float h=bodyHash(id+vec3(path*13.,float(depth)*19.,53.));
    float cutFraction=.3+.4*bodyHash(id+vec3(path*29.,7.,float(depth)*41.));
    if(span.x/span.y>mix(.67,1.6,h)){
      float cut=mix(low.x,high.x,cutFraction);
      if(point.x<cut){high.x=cut;path*=2.;}else{low.x=cut;path=path*2.+1.;}
    }else{
      float cut=mix(low.y,high.y,cutFraction);
      if(point.y<cut){high.y=cut;path*=2.;}else{low.y=cut;path=path*2.+1.;}
    }
  }
  return vec4(low,high);
}
vec3 engineeringEnvironment(vec3 reflected,float roughness){
  // Fixed body-frame directions: reflection moves optically with the viewer,
  // while neither the environment nor any surface field follows the camera.
  float sky=.5+.5*dot(reflected,normalize(vec3(-.38,.76,.53)));
  float warm=pow(max(dot(reflected,uLight),0.),mix(22.,3.,roughness));
  return mix(vec3(.004,.008,.016),vec3(.08,.12,.18),sky*sky)
    +vec3(.24,.13,.055)*warm*(1.-roughness*.55);
}
vec3 engineeringSurface(vec3 point,vec3 geometricNormal,vec3 ray,float distance){
  float radius=length(point.xz),angle=atan(point.z,point.x);
  vec3 radial=vec3(point.x,0.,point.z)/radius,tangent=vec3(-radial.z,0.,radial.x);
  vec3 world=point*uBodyRadius;
  vec3 dx=dFdx(world),dy=dFdy(world);
  float pixelMetres=max(distance*uPixelAngle*uBodyRadius,.001);
  float footprint=max(pixelMetres,max(length(dx),length(dy)));
  // An integer number of bays closes exactly around the reference circle.
  // Wrapped IDs and analytic arc derivatives avoid the atan +/-pi seam.
  float bayCount=max(1.,floor(BODY_TAU*uBodyRadius/16000.+.5));
  float bayWidth=BODY_TAU*uBodyRadius/bayCount;
  float arc=(angle/BODY_TAU+.5)*bayCount;
  vec2 metres=vec2(arc*bayWidth,world.y);
  vec3 axisU=tangent,axisV=vec3(0.,1.,0.);
  float uMetric=1./radius,faceSeed=0.;
  if(abs(geometricNormal.y)>.5){
    metres.y=(radius-1.)*uBodyRadius;axisV=radial;faceSeed=11.;
  }else if(abs(dot(geometricNormal,radial))<.5){
    metres.x=(radius-1.)*uBodyRadius;axisU=radial;uMetric=1.;
    faceSeed=23.+floor(arc);
  }
  vec2 filterSize=max(vec2(pixelMetres),vec2(
    (abs(dot(dx,axisU))+abs(dot(dy,axisU)))*uMetric,
    abs(dot(dx,axisV))+abs(dot(dy,axisV))));
  vec2 baySize=vec2(bayWidth,9000.);
  float column=floor(metres.x/bayWidth),wrappedColumn=mod(column,bayCount);
  // Stagger whole bays; no horizontal line continues around the ring.
  float stagger=bodyHash(vec3(wrappedColumn,uPhase+faceSeed,91.))*baySize.y;
  vec2 bayPosition=vec2(metres.x-column*bayWidth,metres.y+stagger);
  float row=floor(bayPosition.y/baySize.y);
  bayPosition.y-=row*baySize.y;
  vec3 bayId=vec3(wrappedColumn,row,uPhase+faceSeed);
  float bayRandom=bodyHash(bayId+vec3(17.,31.,7.));
  // Follow one branch of a deterministic BSP. Three or four unequal splits
  // yield plates with varied aspect ratios and interrupted engineering seams.
  vec2 low=vec2(0.),high=baySize;
  float path=1.;
  for(int depth=0;depth<4;depth++){
    if(depth==3&&bayRandom<.38)break;
    vec2 span=high-low;
    float h=bodyHash(bayId+vec3(path*13.,float(depth)*19.,53.));
    bool alongU=span.x/span.y>mix(.64,1.65,h);
    float division=.31+.38*bodyHash(bayId+vec3(path*29.,7.,float(depth)*41.));
    if(alongU){
      float cut=mix(low.x,high.x,division);
      if(bayPosition.x<cut){high.x=cut;path*=2.;}
      else{low.x=cut;path=path*2.+1.;}
    }else{
      float cut=mix(low.y,high.y,division);
      if(bayPosition.y<cut){high.y=cut;path*=2.;}
      else{low.y=cut;path=path*2.+1.;}
    }
  }
  vec2 plateSize=high-low,local=bayPosition-low;
  float plateRandom=bodyHash(bayId+vec3(path*17.,71.,31.));
  float bayResolved=1.-smoothstep(.25,1.1,max(filterSize.x/baySize.x,filterSize.y/baySize.y));
  float plateResolved=bayResolved*(1.-smoothstep(.18,.85,max(filterSize.x/plateSize.x,filterSize.y/plateSize.y)));
  float alloyVariation=mix(.5,plateRandom,plateResolved);
  // Rounded, shallow material relief, in world units. Its convolved derivative
  // tends to zero when the plate is unresolved, rather than sparkling normals.
  float bevel=14.+plateRandom*25.;
  vec2 edgeU=engineeringPlateBevel(local.x,plateSize.x,bevel,filterSize.x);
  vec2 edgeV=engineeringPlateBevel(local.y,plateSize.y,bevel,filterSize.y);
  float plateTop=edgeU.x*edgeV.x;
  float averageTop=(1.-bevel/plateSize.x)*(1.-bevel/plateSize.y);
  plateTop=mix(.975,mix(averageTop,plateTop,plateResolved),bayResolved);
  float height=3.+plateRandom*4.;
  vec3 gradient=(axisU*edgeU.y*edgeV.x*uMetric+axisV*edgeV.y*edgeU.x)*height*plateResolved;
  // Craft-scale fabrication is distinct from kilometre-scale structural bays.
  // Use the bay's fixed chord frame before taking small remainders: reducing
  // a multi-million-unit arc coordinate directly would lose narrow grooves to
  // float precision. This frame is body-fixed and periodic with wrapped bay IDs.
  float middleAngle=(wrappedColumn+.5)/bayCount*BODY_TAU-3.14159265359;
  vec3 middleRadial=vec3(cos(middleAngle),0.,sin(middleAngle));
  vec3 fineAxisU=vec3(-middleRadial.z,0.,middleRadial.x);
  float fineU=dot(world-middleRadial*uBodyRadius,fineAxisU)+bayWidth*.5;
  if(faceSeed>=23.){fineU=metres.x;fineAxisU=axisU;}
  vec2 fineTileSize=vec2(bayWidth/128.,96.);
  float fineColumn=floor(fineU/fineTileSize.x);
  float fineStagger=bodyHash(bayId+vec3(fineColumn,83.,11.))*fineTileSize.y;
  vec2 finePoint=vec2(fineU-fineColumn*fineTileSize.x,metres.y+fineStagger);
  float fineRow=floor(finePoint.y/fineTileSize.y);
  finePoint.y-=fineRow*fineTileSize.y;
  vec3 fineId=bayId+vec3(fineColumn*131.,fineRow*137.,157.);
  float finePath;
  vec4 fineBounds=engineeringFinePartition(finePoint,fineTileSize,fineId,finePath);
  vec2 fineSpan=fineBounds.zw-fineBounds.xy,fineLocal=finePoint-fineBounds.xy;
  vec2 fineFilter=max(vec2(pixelMetres),vec2(
    abs(dot(dx,fineAxisU))+abs(dot(dy,fineAxisU)),
    abs(dot(dx,axisV))+abs(dot(dy,axisV))));
  float fineTileResolved=bayResolved*(1.-smoothstep(.2,1.1,max(fineFilter.x/fineTileSize.x,fineFilter.y/fineTileSize.y)));
  float fineResolved=fineTileResolved*(1.-smoothstep(.15,.8,max(fineFilter.x/fineSpan.x,fineFilter.y/fineSpan.y)));
  float fineRandom=bodyHash(fineId+vec3(finePath*17.,31.,47.));
  // Unequal 8--65-unit access plates: 0.3--0.5-unit half-grooves and a rounded
  // 0.25--0.6-unit shoulder. The 0.06--0.14-unit relief only changes shading.
  float fineGap=.3+.2*fineRandom,fineBevel=.25+.35*fineRandom;
  vec2 fineUProfile=engineeringPlateBevel(fineLocal.x-fineGap,fineSpan.x-2.*fineGap,fineBevel,fineFilter.x);
  vec2 fineVProfile=engineeringPlateBevel(fineLocal.y-fineGap,fineSpan.y-2.*fineGap,fineBevel,fineFilter.y);
  float fineTop=fineUProfile.x*fineVProfile.x;
  float fineTopMean=(1.-(2.*fineGap+fineBevel)/fineSpan.x)*(1.-(2.*fineGap+fineBevel)/fineSpan.y);
  float fineCoverage=mix(.935,mix(fineTopMean,fineTop,fineResolved),fineTileResolved);
  gradient+=(fineAxisU*fineUProfile.y*fineVProfile.x+axisV*fineVProfile.y*fineUProfile.x)
    *(.06+.08*fineRandom)*fineResolved;
  // Broader shoulders minus plate tops form a worn metal rim, following the
  // actual filtered plate edge rather than painting uncorrelated noise flecks.
  vec2 wearU=engineeringPlateBevel(fineLocal.x-fineGap,fineSpan.x-2.*fineGap,fineBevel+.5,fineFilter.x);
  vec2 wearV=engineeringPlateBevel(fineLocal.y-fineGap,fineSpan.y-2.*fineGap,fineBevel+.5,fineFilter.y);
  float wearMean=fineTopMean-(1.-(2.*fineGap+fineBevel+.5)/fineSpan.x)*(1.-(2.*fineGap+fineBevel+.5)/fineSpan.y);
  float wornRim=mix(.025,mix(wearMean,max(0.,fineTop-wearU.x*wearV.x),fineResolved),fineTileResolved);
  // Recessed service sockets sit inside selected plates. Rectangular collars,
  // dark inserts and the recess gradient share one position and world scale.
  float socketPopulation=step(.88,bodyHash(fineId+vec3(finePath*37.,67.,13.)));
  vec2 socketSize=vec2(1.8+fineRandom*3.5,.75+fineRandom*1.2);
  if(bodyHash(fineId+vec3(finePath,19.,61.))>.5)socketSize=socketSize.yx;
  vec2 socketCenter=fineSpan*vec2(.25+.5*bodyHash(fineId+vec3(finePath,17.,23.)),
    .25+.5*bodyHash(fineId+vec3(finePath,43.,89.)));
  vec2 socketU=engineeringPlateBevel(fineLocal.x-socketCenter.x+socketSize.x*.5,socketSize.x,.2,fineFilter.x);
  vec2 socketV=engineeringPlateBevel(fineLocal.y-socketCenter.y+socketSize.y*.5,socketSize.y,.2,fineFilter.y);
  float socketInterior=socketU.x*socketV.x;
  float socketMean=(socketSize.x-.2)*(socketSize.y-.2)/(fineSpan.x*fineSpan.y);
  float socketMask=mix(.0025,mix(socketMean*.35,socketInterior*socketPopulation,fineResolved),fineTileResolved);
  gradient-=(fineAxisU*socketU.y*socketV.x+axisV*socketV.y*socketU.x)*.22*socketPopulation*fineResolved;
  float socketOuter=engineeringPatch(fineLocal,socketCenter,socketSize+vec2(.52),fineFilter);
  float socketCollar=mix(.0015,max(0.,socketOuter-socketInterior)*socketPopulation,fineResolved);
  float fineLampPopulation=step(.91,bodyHash(fineId+vec3(finePath*53.,7.,101.)));
  vec2 fineLampSize=vec2(.3+.2*fineRandom,1.+fineRandom*.8);
  float fineLamp=engineeringPatch(fineLocal,socketCenter+socketSize*vec2(.65,-.63),fineLampSize,fineFilter)
    +engineeringPatch(fineLocal,socketCenter+socketSize*vec2(.92,-.12),fineLampSize*vec2(.6,.42),fineFilter);
  float fineLampMean=.09*fineLampSize.x*fineLampSize.y*1.252/(fineSpan.x*fineSpan.y);
  float fineEmission=mix(.00005,mix(fineLampMean,fineLamp*fineLampPopulation,fineResolved),fineTileResolved);
  vec3 seed=uPhase*vec3(19013.,7301.,11027.);
  vec4 patina=ringWorldField(world+seed,180.,footprint,false);
  vec4 grain=ringWorldField(world+seed+vec3(73.,19.,37.),.8,footprint,false);
  vec3 scratchStretch=vec3(.018,1.,.018);
  vec4 scratches=ringWorldField(world*scratchStretch+seed,1.8,footprint,false);
  gradient+=grain.yzw*.003+scratches.yzw*scratchStretch*.008;
  gradient-=geometricNormal*dot(gradient,geometricNormal);
  vec3 normal=normalize(geometricNormal-gradient);
  // One restrained silver alloy. Plate identity mainly changes polishing,
  // not alternating blue/beige paint blocks or a facade-like value checker.
  vec3 base=vec3(.43,.455,.47)*(.94+alloyVariation*.12);
  base*=.98+patina.x*.04;
  base*=.73+.27*plateTop;
  base*=.65+.35*fineCoverage;
  base*=1.+wornRim*.6+socketCollar*.4;
  base=mix(base,vec3(.024,.029,.033),socketMask*.9);
  float polishing=mix(.5,fineRandom,fineResolved);
  float roughness=clamp(.36+polishing*.21+alloyVariation*.06+(patina.x-.5)*.025
    +(grain.x-.5)*.018+(scratches.x-.5)*.015-wornRim*.12+socketMask*.19,.34,.68);
  // Weathered protective coating leaves a diffuse response beside exposed
  // metal. A uniformly bare alloy only reveals the sun at a narrow glint and
  // otherwise loses the ring's actual stepped volume against the black sky.
  float metalness=.55-socketMask*.2;
  vec3 f0=mix(vec3(.04),base,metalness);
  vec3 view=-ray;
  float nv=max(dot(normal,view),.0001),nl=max(dot(normal,uLight),0.);
  vec3 halfVector=view+uLight;
  float halfSquared=dot(halfVector,halfVector);
  vec3 specular=vec3(0.),fresnel=f0;
  if(halfSquared>1.e-12){
    vec3 halfDirection=halfVector*inversesqrt(halfSquared);
    float nh=max(dot(normal,halfDirection),0.),vh=max(dot(view,halfDirection),0.);
    float alpha=roughness*roughness,a2=alpha*alpha;
    float denominator=nh*nh*(a2-1.)+1.;
    float distribution=a2/(3.14159265359*denominator*denominator);
    float smithV=2.*nv/(nv+sqrt(a2+(1.-a2)*nv*nv));
    float smithL=2.*nl/max(nl+sqrt(a2+(1.-a2)*nl*nl),.0001);
    fresnel=f0+(1.-f0)*pow(1.-vh,5.);
    specular=distribution*smithV*smithL*fresnel/max(4.*nv*nl,.0001);
  }
  float direct=ringDirectLight(point,geometricNormal,normal);
  vec3 diffuse=(1.-fresnel)*(1.-metalness)*base/3.14159265359;
  vec3 color=(diffuse+specular)*vec3(3.2,2.45,1.6)*direct;
  vec3 environment=engineeringEnvironment(reflect(ray,normal),roughness);
  vec3 grazing=f0+(1.-f0)*pow(1.-nv,5.);
  color+=environment*mix(grazing,f0,roughness*.65)*(.88-.25*roughness);
  color+=base*(1.-metalness)*vec3(.035,.047,.064);
  // A few irregularly sized maintenance-light patches per fabrication bay.
  // Each patch is a small cluster with unequal offsets, never a window row.
  float clusterRandom=bodyHash(bayId+vec3(path*43.,29.,97.));
  float occupied=step(.87,clusterRandom);
  vec2 center=plateSize*vec2(.23+.49*bodyHash(bayId+vec3(path,5.,13.)),
    .23+.49*bodyHash(bayId+vec3(path,79.,3.)));
  vec2 lampSize=vec2(100.+plateRandom*240.,18.+bayRandom*66.);
  vec2 secondSize=lampSize*vec2(.41,.65);
  vec2 thirdSize=lampSize*vec2(.23,.37);
  float lamps=engineeringPatch(local,center,lampSize,filterSize)
    +engineeringPatch(local,center+lampSize*vec2(.82,.91),secondSize,filterSize)
    +engineeringPatch(local,center+lampSize*vec2(-.67,1.73),thirdSize,filterSize);
  float lampArea=lampSize.x*lampSize.y*(1.+.41*.65+.23*.37);
  float localMean=.13*lampArea/(plateSize.x*plateSize.y);
  float emission=mix(localMean,lamps*occupied,plateResolved);
  // Expected area of the same population once even its owning bay vanishes.
  emission=mix(.00045,emission,bayResolved);
  color+=vec3(2.8,1.24,.35)*(emission+fineEmission);
  return color;
}
`;
