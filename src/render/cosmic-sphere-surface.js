/** Existing macro appearance plus body-local world-unit close-detail bands.
 * Bands filter their value and derivative together. Rock detail is material
 * relief; the shared analytic sphere and collision surface are not displaced.
 * Cloud and photospheric structure are visual approximations, not fluid physics.
 */
export const COSMIC_SPHERE_SURFACE_GLSL = /* glsl */`
// Bounded fixed-body photospheric radiance. No convection simulation.
float photosphericCellRadiance(vec3 p,float q,out float interiorWeight){
  const float meanRadiance=.659;
  interiorWeight=0.;
  if(q>=.075)return meanRadiance;
  vec3 address=floor(p),local=fract(p);
  float first=10.,second=10.,brightness=.5;
  // Each center stays within +/- .12 of its cell midpoint. The second nearest
  // included center is at most 1.133 away; excluded centers are >=1.38 away.
  for(int z=-1;z<=1;z++)for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
    vec3 offset=vec3(float(x),float(y),float(z)),key=address+offset;
    vec3 random=vec3(bodyHash(key),bodyHash(key+31.7),bodyHash(key+79.3));
    vec3 delta=offset+.5+(random-.5)*.24-local;
    float squared=dot(delta,delta);
    if(squared<first){second=first;first=squared;brightness=random.z;}
    else second=min(second,squared);
  }
  float edge=sqrt(second)-sqrt(first);
  float center=exp(-first*2.8);
  float lanes=1.-exp(-edge*edge/.09);
  // Random brightness belongs to a particular center, so it must vanish on
  // every F1 tie. lanes is O(edge^2), retaining value and first-order continuity.
  float raw=.12+center*.58+lanes*.44+center*lanes*(brightness-.5)*.20;
  float resolved=1.-smoothstep(.035,.075,q);
  interiorWeight=(center*.75+lanes*.25)*resolved;
  return meanRadiance+(raw-.595551)*resolved;
}
// Processed observation as a body-fixed LOCAL intensity material, not an atlas.
float photosphereProjection(vec2 p,vec2 screenX,vec2 screenY){
  vec2 mirrored=1.-abs(fract(p*.5)*2.-1.);
  vec2 uv=mix(uPhotosphereUV.xy,uPhotosphereUV.zw,mirrored);
  vec2 texelScale=(uPhotosphereUV.zw-uPhotosphereUV.xy)*vec2(textureSize(uStellar,0));
  // Mirror signs preserve derivative lengths, even at a reflection turn.
  // The crop Jacobian and each actual plane projection are included here.
  float texelFootprint=max(length(screenX*texelScale),length(screenY*texelScale));
  float lod=clamp(log2(max(texelFootprint,1.)),0.,uPhotosphereParameters.z);
  return dot(textureLod(uStellar,uv,lod).rgb,vec3(.2126,.7152,.0722));
}
float photosphereLocalRadiance(vec3 world,vec3 normal,vec3 screenX,vec3 screenY,float footprint,vec3 seed,float cellSize){
  float q=footprint/cellSize;
  if(q>=.075)return .659;
  float tileSize=cellSize*uPhotosphereParameters.y;
  vec3 p=(world+seed*(170.*cellSize/3200.))/tileSize;
  vec3 dx=screenX/tileSize,dy=screenY/tileSize;
  vec3 weights=abs(normal);weights*=weights;weights*=weights;weights*=weights;
  weights/=weights.x+weights.y+weights.z;
  float intensity=weights.x*photosphereProjection(p.yz,dx.yz,dy.yz)
    +weights.y*photosphereProjection(p.zx,dx.zx,dy.zx)
    +weights.z*photosphereProjection(p.xy,dx.xy,dy.xy);
  float resolved=1.-smoothstep(.035,.075,q);
  return mix(.659,.659*intensity/uPhotosphereParameters.x,resolved);
}
vec3 sphereSurface(vec3 point,vec3 normal,vec3 ray,float distance){
  float facing=clamp(dot(normal,-ray),0.,1.),ndl=dot(normal,uLight),pixel=distance*uPixelAngle;
  float footprint=max(pixel,max(length(dFdx(point)),length(dFdy(point))))*uBodyRadius;
  vec3 world=point*uBodyRadius;
  vec3 seed=sin(vec3(17.17,31.7,47.1)*uPhase)*31.;
  float broad=filteredBodyNoise(normal*5.+seed,pixel*5.);
  if(uBodyKind==5){
    vec4 basin=ringWorldField(normal*uBodyRadius+seed*170.,1700.,footprint,true);
    vec4 rock=ringWorldField(normal*uBodyRadius+seed*13.,130.,footprint,true);
    vec4 grain=ringWorldField(normal*uBodyRadius+seed,3.,footprint,false);
    vec3 gradient=basin.yzw*130.+rock.yzw*11.+grain.yzw*.09;
    vec3 materialNormal=normalize(normal-(gradient-normal*dot(normal,gradient)));
    vec3 albedo=uTint*(.65+basin.x*.22+rock.x*.2+grain.x*.13);
    return albedo*(.018+max(dot(materialNormal,uLight),0.)*1.05);
  }
  if(uBodyKind==4){
    float radiance=.659;
    // Solar-relative artistic cell size, constant for this body, never the view.
    float cellSize=uBodyRadius*.00145,bandScale=cellSize/3200.;
    // Base footprint is retained in the final footprint. Beyond this threshold
    // detail is exactly at its mean, so the entire fine-domain work can stop.
    // Analytic chain derivatives below also avoid derivatives in divergent flow.
    vec3 screenX=dFdx(world),screenY=dFdy(world);
    if(uHasStellarPhotosphere){
      radiance=photosphereLocalRadiance(world,normal,screenX,screenY,footprint,seed,cellSize);
    }else if(footprint<cellSize*.075){
      vec3 fixedWorld=world+seed*(170.*bandScale);
      vec4 a=ringNoiseGradient(fixedWorld/(1900.*bandScale));
      vec4 b=ringNoiseGradient(fixedWorld/(2300.*bandScale)+31.7);
      vec4 c=ringNoiseGradient(fixedWorld/(1700.*bandScale)+79.3);
      vec3 domain=fixedWorld+(vec3(a.x,b.x,c.x)-.5)*(1350.*bandScale);
      vec3 dx=screenX+vec3(dot(a.yzw,screenX)/(1900.*bandScale),dot(b.yzw,screenX)/(2300.*bandScale),dot(c.yzw,screenX)/(1700.*bandScale))*(1350.*bandScale);
      vec3 dy=screenY+vec3(dot(a.yzw,screenY)/(1900.*bandScale),dot(b.yzw,screenY)/(2300.*bandScale),dot(c.yzw,screenY)/(1700.*bandScale))*(1350.*bandScale);
      vec4 d=ringNoiseGradient(domain/(500.*bandScale));
      vec4 e=ringNoiseGradient(domain/(610.*bandScale)+31.7);
      vec4 f=ringNoiseGradient(domain/(430.*bandScale)+79.3);
      domain+=(vec3(d.x,e.x,f.x)-.5)*(280.*bandScale);
      vec3 finalDx=dx+vec3(dot(d.yzw,dx)/(500.*bandScale),dot(e.yzw,dx)/(610.*bandScale),dot(f.yzw,dx)/(430.*bandScale))*(280.*bandScale);
      vec3 finalDy=dy+vec3(dot(d.yzw,dy)/(500.*bandScale),dot(e.yzw,dy)/(610.*bandScale),dot(f.yzw,dy)/(430.*bandScale))*(280.*bandScale);
      float domainFootprint=max(footprint,max(length(finalDx),length(finalDy)));
      float interiorWeight;
      radiance=photosphericCellRadiance(domain/cellSize,domainFootprint/cellSize,interiorWeight);
      // Fixed internal fragments split the otherwise smooth bright cores.
      // The fine band's value is filtered AFTER the nonlinear contrast shape.
      float internalRaw=bodyNoise((domain+seed*13.)/(420.*bandScale));
      float internal=(smoothstep(.24,.76,internalRaw)-.5)*(1.-smoothstep(.3,1.1,domainFootprint/(420.*bandScale)));
      float flecks=filteredBodyNoise((domain+seed)/(80.*bandScale),domainFootprint/(80.*bandScale))-.5;
      radiance+=interiorWeight*(internal*.55+flecks*.18);
    }
    float activeRegion=smoothstep(.74,.88,filteredBodyNoise(normal*13.+seed,footprint/uBodyRadius*13.));
    radiance-=activeRegion*.12;
    float textureDetail=1.;
    if(uHasStellar&&!uHasStellarPhotosphere){
      // Chromospheric source supplies restrained luminance only. Its false
      // colour never becomes the visible photosphere's red/yellow marbling.
      vec3 observed=bodyMap(uStellar,bodyUV(normal));
      textureDetail=.94+dot(observed,vec3(.2126,.7152,.0722))*.12;
    }
    float hot=step(uTint.r,uTint.b);
    vec3 white=mix(vec3(1.03,.86,.64),vec3(.72,.86,1.06),hot);
    float oblique=1.-facing;
    // Quadratic optical limb-darkening approximation, I(1)=1 and I(0)=.25.
    // No external illumination term: the photospheric layer emits radiance.
    float limb=1.-.55*oblique-.20*oblique*oblique;
    return white*radiance*1.35*textureDetail*limb;
  }
  if(uBodyKind==2){
    float shear=filteredBodyNoise(normal*vec3(8.,16.,8.)+seed,pixel*16.);
    float cloud=filteredBodyNoise(normal*vec3(29.,72.,29.)+seed+shear,pixel*72.);
    float belt=normal.y*64.+(shear-.5)*3.2+(cloud-.5)*1.5;
    float stripe=.5+.5*sin(belt)*(1.-smoothstep(.4,1.5,pixel*64.));
    vec3 albedo=mix(uTint*vec3(.29,.26,.23),mix(uTint*.63,vec3(.47,.44,.38),.4),stripe*.64+cloud*.36);
    albedo*=.84+cloud*.25;
    float cloudLuminance=cloud,cloudEdge=0.;
    if(uHasClouds){
      // The existing map owns the belts and vortices. Sharpen only its actual
      // cloud edges against a coarser sample of that same geographic field.
      // The observed map owns geographic cloud shapes. Unrelated isotropic
      // UV displacement crumpled quiet zones and every storm at once. Keep
      // those shapes body-fixed; the existing map-edge layers below supply
      // resolved local detail. This remains a static visual cloud material.
      vec2 uv=bodyUV(normal);
      vec3 observed=bodyMap(uClouds,uv);
      vec2 uvDx=dFdx(uv),uvDy=dFdy(uv);
      uvDx.x-=floor(uvDx.x+.5);uvDy.x-=floor(uvDy.x+.5);
      vec2 mapSize=vec2(textureSize(uClouds,0));
      float mapFootprint=max(length(uvDx*mapSize),length(uvDy*mapSize));
      vec3 coarse=textureLod(uClouds,uv,max(3.,log2(max(mapFootprint,1.)))).rgb;
      cloudLuminance=dot(observed,vec3(.2126,.7152,.0722));
      float edge=cloudLuminance-dot(coarse,vec3(.2126,.7152,.0722));
      cloudEdge=smoothstep(.008,.05,abs(edge));
      // The map owns macro belts/vortices; retain the former procedural
      // palette's body-area phase-ensemble mean in a fixed tint-dependent gain.
      // The host owns the map's mean after .48 scaling and edge response;
      // this finite reference is not exact conservation at every phase/LOD.
      vec3 macroMean=uTint*vec3(0.3227605356,0.3084033633,0.2940461910)+vec3(0.0915005634,0.0856601019,0.0739791789);
      vec3 mapGain=vec3(.62)+.38*macroMean/uCloudColorMean;
      albedo=observed*.48*exp(edge*1.6)*mapGain;
    }
    // Recover the map's contour direction on the sphere from its surface
    // derivatives. A uniform cloud patch has no preferred direction; the
    // edge mask also gives it no added filament contrast.
    vec3 cloudGradient=cross(dFdy(world),normal)*dFdx(cloudLuminance)
      +cross(normal,dFdx(world))*dFdy(cloudLuminance);
    vec3 tangent=cross(normal,cloudGradient);
    tangent/=max(length(tangent),1.e-8);
    vec3 flow=world+seed*31.;
    // Curl of a scalar potential on the local tangent plane bends the detail
    // domain around its contours. A midpoint step follows that bend instead
    // of stretching every cloud along a single global axis. This is a static
    // visual coordinate warp, not atmospheric dynamics or a new weather map.
    vec4 potential=ringNoiseGradient(flow/8000.);
    vec3 midpoint=flow+cross(normal,potential.yzw)*3600.;
    vec4 midpointPotential=ringNoiseGradient(midpoint/8000.);
    vec3 weatherDomain=flow+cross(normal,midpointPotential.yzw)*7200.;
    float weatherFootprint=max(footprint,max(length(dFdx(weatherDomain)),length(dFdy(weatherDomain))));
    float cloudSheet=filteredBodyNoise(weatherDomain/8000.,weatherFootprint/8000.)-.5;
    float cloudFold=filteredBodyNoise(weatherDomain/2000.+vec3(17.4,31.7,11.3),weatherFootprint/2000.)-.5;
    // A short, symmetric sample footprint follows existing cloud contours.
    // The smaller layers retain fixed world lengths as the camera approaches.
    float filament=filteredBodyNoise(flow/160.,footprint/160.)*.5
      +filteredBodyNoise(flow/160.+tangent*.8,footprint/160.)*.25
      +filteredBodyNoise(flow/160.-tangent*.8,footprint/160.)*.25-.5;
    float wisp=filteredBodyNoise(flow/12.+seed,footprint/12.)-.5;
    // The map retains calm interiors; only its geographic contours admit
    // supplemental shear detail. The no-map material keeps its original
    // procedural layers. Unresolved bands still fade to their actual mean.
    albedo*=1.+(uHasClouds?cloudEdge:.55)*(cloudSheet*.6+cloudFold*.25+filament*.15+wisp*.025);
    float shadow=0.;
    if(uRinged){vec3 hit;float t;shadow=gasRingCast(point+normal*.000001,uLight,hit,t);}
    return albedo*(.009+pow(max(ndl,0.),1.12)*1.18)*(1.-shadow*.8)+uTint*pow(1.-facing,5.)*max(ndl,0.)*.018;
  }
  // Resolved regolith material, not displaced terrain. The previous strong
  // 130 L ridged normal made the entire sphere resemble embossed rubber.
  // Shallow grains and optional scanned cracks stay subordinate to real rocks.
  vec4 surfaceRock=ringWorldField(world+seed*13.,130.,footprint,false);
  vec4 surfaceGrain=ringWorldField(world+seed,1.2,footprint,false);
  vec3 gradient=surfaceRock.yzw*.7+surfaceGrain.yzw*.008;
  vec3 materialNormal=normalize(normal-(gradient-normal*dot(normal,gradient)));
  float relief=filteredBodyNoise(normal*19.+seed,pixel*19.)*.7+filteredBodyNoise(normal*83.+seed,pixel*83.)*.3;
  vec3 albedo=uTint*(.17+relief*.12+broad*.04);
  albedo*=1.+(surfaceRock.x-.5)*.24;
  vec3 scanOffset=ray*(distance*uBodyRadius);
  vec3 scanDx=dFdx(scanOffset),scanDy=dFdy(scanOffset);
  if(uHasHabitatMaterials){
    float detail=1.-smoothstep(.08,.4,footprint/uHabitatMaterialTileSize.x);
    if(detail>0.){
      vec3 scanColor,scanNormal;
      habitatScan(uHabitatRockColor,uHabitatRockNormal,scanOffset,materialNormal,
        scanDx,scanDy,uHabitatMaterialTileSize.x,uHabitatRockPhase,
        footprint,scanColor,scanNormal);
      albedo*=mix(vec3(1.),scanColor/uHabitatRockColorMean,detail*.65);
      materialNormal=normalize(mix(materialNormal,scanNormal,detail*.65));
    }
  }
  float contactVisibility=1.;
  #ifdef ROCKY_CONTACT_SHADOW
    contactVisibility=rockyContactVisibility(world);
  #endif
  return albedo*(.018+max(dot(materialNormal,uLight),0.)*.7*contactVisibility)+uTint*pow(1.-facing,7.)*smoothstep(-.1,.25,ndl)*.035;
}
`;
