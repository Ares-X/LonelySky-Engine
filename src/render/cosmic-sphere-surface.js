/** Existing macro appearance plus body-local world-unit close-detail bands.
 * Bands filter their value and derivative together. Rock detail is material
 * relief; the shared analytic sphere and collision surface are not displaced.
 * Cloud and photospheric structure are visual approximations, not fluid physics.
 */
export const COSMIC_SPHERE_SURFACE_GLSL = /* glsl */`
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
    float granule=filteredBodyNoise(normal*340.+seed,pixel*340.);
    float fine=filteredBodyNoise(normal*920.+seed,pixel*920.);
    float micro=ringWorldField(world+seed*31.,80.,footprint,false).x-.5;
    float flecks=ringWorldField(world+seed,8.,footprint,false).x-.5;
    float activeRegion=smoothstep(.74,.88,filteredBodyNoise(normal*13.+seed,pixel*13.));
    float textureDetail=1.;
    if(uHasStellar){
      // Chromospheric source supplies restrained luminance only. Its false
      // colour never becomes the visible photosphere's red/yellow marbling.
      vec3 observed=bodyMap(uStellar,bodyUV(normal));
      textureDetail=.94+dot(observed,vec3(.2126,.7152,.0722))*.12;
    }
    float hot=step(uTint.r,uTint.b);
    vec3 white=mix(vec3(1.03,.86,.64),vec3(.72,.86,1.06),hot);
    return white*(.88+granule*.16+fine*.045+micro*.045+flecks*.012-activeRegion*.19)*textureDetail*(.27+.73*pow(facing,.43));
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
      vec2 uv=bodyUV(normal)+vec2(shear-.5,cloud-.5)*.012;
      vec3 observed=bodyMap(uClouds,uv);
      vec2 uvDx=dFdx(uv),uvDy=dFdy(uv);
      uvDx.x-=floor(uvDx.x+.5);uvDy.x-=floor(uvDy.x+.5);
      vec2 mapSize=vec2(textureSize(uClouds,0));
      float mapFootprint=max(length(uvDx*mapSize),length(uvDy*mapSize));
      vec3 coarse=textureLod(uClouds,uv,max(3.,log2(max(mapFootprint,1.)))).rgb;
      cloudLuminance=dot(observed,vec3(.2126,.7152,.0722));
      float edge=cloudLuminance-dot(coarse,vec3(.2126,.7152,.0722));
      cloudEdge=smoothstep(.008,.05,abs(edge));
      albedo=mix(albedo,observed*.48*exp(edge*1.6),.62);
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
    // Resolved cloud layers keep bounded linear contrast. Quiet cloud interiors
    // reveal their own billows; map edges admit more contrast. Unresolved bands
    // fade to their actual mean without exponential brightening.
    albedo*=1.+mix(.55,1.,cloudEdge)*(cloudSheet*.6+cloudFold*.25+filament*.15+wisp*.025);
    float shadow=0.;
    if(uRinged){vec3 hit;float t;shadow=gasRingCast(point+normal*.000001,uLight,hit,t);}
    return albedo*(.009+pow(max(ndl,0.),1.12)*1.18)*(1.-shadow*.8)+uTint*pow(1.-facing,5.)*max(ndl,0.)*.018;
  }
  vec4 surfaceRock=ringRockRidge(world+seed*13.,130.,footprint);
  vec4 surfaceGrain=ringWorldField(world+seed,1.2,footprint,false);
  vec3 gradient=surfaceRock.yzw*11.+surfaceGrain.yzw*.025;
  vec3 materialNormal=normalize(normal-(gradient-normal*dot(normal,gradient)));
  float relief=filteredBodyNoise(normal*19.+seed,pixel*19.)*.7+filteredBodyNoise(normal*83.+seed,pixel*83.)*.3;
  vec3 albedo=uTint*(.17+relief*.12+broad*.04);
  return albedo*(.018+max(dot(materialNormal,uLight),0.)*.7)+uTint*pow(1.-facing,7.)*smoothstep(-.1,.25,ndl)*.035;
}
`;
