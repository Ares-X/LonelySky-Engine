import test from 'node:test';
import assert from 'node:assert/strict';
import {RING_HABITAT_AIR_GLSL,RING_HABITAT_ATMOSPHERE_GLSL} from '../../src/render/ring-habitat-atmosphere.js';
import {COSMIC_WORLD_SCENE_DEPTH_GLSL} from '../../src/render/cosmic-scene-depth.js';
import {HABITAT_CONDENSATION_NORMALIZER,HABITAT_CONDENSATION_CLIMATE_MEANS,HABITAT_CONDENSATION_CLUSTER_PROFILE_WEIGHTS} from '../../src/render/ring-habitat-cloud-noise.js';

const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const smoothstep=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t);};
const mix=(a,b,t)=>a+(b-a)*t;

test('only a measured finite opaque depth can replace the primary physical intersection',()=>{
  const expression=RING_HABITAT_ATMOSPHERE_GLSL.match(/bool clipToBody=([^;]+);/)?.[1];
  const marker=Number(COSMIC_WORLD_SCENE_DEPTH_GLSL.match(/COSMIC_SCENE_DEPTH_UNBOUNDED=([^;]+);/)?.[1]);
  assert.ok(expression);assert.ok(Number.isFinite(marker));
  const requiresBody=Function('uHasSceneDepth','uVisibility','maximum','uBodyRadius','COSMIC_SCENE_DEPTH_UNBOUNDED',`return ${expression};`);
  for(const radius of [100,830383,1e8]){
    for(const distance of [.5,1e4,1e10]){
      assert.equal(requiresBody(1,1,distance/radius,radius,marker),false,'a closer measured opaque hit already bounds this ray');
      assert.equal(requiresBody(0,1,distance/radius,radius,marker),true,'direct rendering has no current snapshot');
      assert.equal(requiresBody(1,.5,distance/radius,radius,marker),true,'partial bodies do not own opaque depth');
    }
    assert.equal(requiresBody(1,1,marker/radius,radius,marker),true,'background or saturated compressed depth cannot prove that no solid exists');
  }
});

// Run the shader's actual scalar optical kernels. This checks finite numeric
// contracts and compositing, without claiming native GLSL/GPU acceptance.
const scalarKernels=new Map();
function kernel(name){
  if(scalarKernels.has(name))return scalarKernels.get(name);
  const match=RING_HABITAT_AIR_GLSL.match(new RegExp(`(?:float|vec4) ${name}\\(([^)]*)\\)\\{([^}]+)\\}`));
  assert.ok(match,name);
  const parameters=match[1].split(',').map(x=>x.trim().split(/\s+/).at(-1));
  const scope={min:Math.min,max:Math.max,exp:Math.exp,pow:Math.pow,sqrt:Math.sqrt,fract:x=>x-Math.floor(x),vec4:(...values)=>values,clamp,smoothstep,mix};
  for(const dependency of match[2].matchAll(/\b(habitat\w+)\(/g))scope[dependency[1]]=kernel(dependency[1]);
  const run=Function(...Object.keys(scope),`return function(${parameters.join(',')}){${match[2].replace(/\b(?:float|vec4)\s+(\w+)/g,'let $1')}}`)(...Object.values(scope));
  scalarKernels.set(name,run);
  return run;
}

function pixelPhaseKernel(){
  // Execute the actual GLSL integer hash with uint32 multiplication/shift
  // semantics, then the actual 24-bit phase conversion. JS doubles cannot
  // substitute ordinary multiplication for the shader's wrapping uints.
  const hashSource=RING_HABITAT_AIR_GLSL.match(/uint habitatCloudSampleHash\(uint value\)\{([^}]+)\}/)?.[1];
  assert.ok(hashSource);
  const hash=Function('value',hashSource
    .replace(/value\^=value>>(\d+);/g,'value=(value^(value>>>$1))>>>0;')
    .replace(/value\*=(0x[\da-f]+)u;/g,'value=Math.imul(value,$1)>>>0;'));
  const phaseSource=RING_HABITAT_AIR_GLSL.match(/float habitatCloudPixelPhase\([^)]*\)\{([^}]+)\}/)?.[1];
  assert.ok(phaseSource);
  const phase=phaseSource
    .replace(/uint seed=([^;]+);/,(_,expression)=>`let seed=(${expression.replace(/uint\(([^)]+)\)\*(\d+)u/g,'Math.imul(Math.trunc($1),$2)')})>>>0;`)
    .replace('float(habitatCloudSampleHash(seed)>>8)','(habitatCloudSampleHash(seed)>>>8)');
  return Function('habitatCloudSampleHash',`return function(pixelX,pixelY,stratum,sampleIndex=0){${phase}}`)(hash);
}

function rayCellKernel(){
  const source=RING_HABITAT_AIR_GLSL.match(/bool habitatRayCell\([^)]*\)\{([^}]+)\}/)?.[1];
  assert.ok(source);
  // GLSL integer division chooses the radial segment. Keep that semantics
  // while executing the actual cell boundaries and branch decisions.
  const body=source.replace(/\bfloat\(([^)]+)\)/g,'($1)')
    .replace(/\b(?:float|int|vec2)\b/g,'let')
    .replace('segment=index/samples','segment=Math.floor(index/samples)')
    .replaceAll('return false;','return null;').replaceAll('return true;','return [lo,hi];');
  const run=Function('habitatCellBoundary',`return function(intervals,count,budget,index){let lo,hi;${body}}`)(kernel('habitatCellBoundary'));
  return (intervals,budget,index)=>run({xy:{x:intervals[0]?.[0]??0,y:intervals[0]?.[1]??0},zw:{x:intervals[1]?.[0]??0,y:intervals[1]?.[1]??0}},intervals.length,budget,index);
}

function condensationKernel(){
  // Execute the actual final density branch. Vector arithmetic is translated
  // mechanically; only the texture query becomes an input four-channel value.
  const start=RING_HABITAT_AIR_GLSL.indexOf('  float c=smoothstep(.52,.68,cluster-.05);');
  const end=RING_HABITAT_AIR_GLSL.indexOf('\n}\nfloat habitatCellBoundary',start);
  assert.ok(start>=0&&end>start);
  const source=RING_HABITAT_AIR_GLSL.slice(start,end)
    .replace('habitatCondensationWeights(c)*habitatCloudColumnScale(cluster)','mul(habitatCondensationWeights(c),habitatCloudColumnScale(cluster))')
    .replace('habitatCloudBillows(body,footprint)','inputChannels')
    .replace(/\b(?:float|vec4)\s+(\w+)/g,'let $1');
  const moment=RING_HABITAT_AIR_GLSL.match(/const vec4 HABITAT_CONDENSATION_PROFILE_MEAN=vec4\(([^)]+)\);/)?.[1].split(',').map(Number);
  const weather=RING_HABITAT_AIR_GLSL.match(/const float HABITAT_CONDENSATION_WEATHER_MEAN\[4\]=float\[4\]\(([^)]+)\);/)?.[1].split(',').map(Number);
  assert.deepEqual(moment,Array.from(HABITAT_CONDENSATION_CLUSTER_PROFILE_WEIGHTS));
  assert.deepEqual(weather,Array.from(HABITAT_CONDENSATION_CLIMATE_MEANS));
  const heightExpression=RING_HABITAT_AIR_GLSL.match(/float heightCluster=([^;]+);/)?.[1];
  const height=Function('cluster','footprint','rayFootprint','mix','smoothstep','max',`return ${heightExpression};`);
  const execute=Function('envelope','cluster','footprint','rayFootprint','heightCluster','profile','mean','inputChannels','uHabitatCloudNormalizer','HABITAT_CONDENSATION_PROFILE_MEAN','habitatCondensationWeights','habitatCloudColumnScale','mul','mix','dot','max','smoothstep','edge',source);
  const scale=kernel('habitatCloudColumnScale'),weights=kernel('habitatCondensationWeights');
  const mul=(values,factor)=>values.map(value=>value*factor),dot=(a,b)=>a.reduce((sum,value,i)=>sum+value*b[i],0);
  const mixed=(a,b,t)=>Array.isArray(a)?a.map((value,i)=>mix(value,b[i],t)):mix(a,b,t);
  return (envelope,cluster,footprint,rayFootprint,climate,channels)=>{
    const hc=height(cluster,footprint,rayFootprint,mix,smoothstep,Math.max);
    return execute(envelope,cluster,footprint,rayFootprint,hc,scale(hc),weather[climate],channels,HABITAT_CONDENSATION_NORMALIZER,moment,weights,scale,mul,mixed,dot,Math.max,smoothstep,1);
  };
}

function shaderInteger(name){
  const match=RING_HABITAT_AIR_GLSL.match(new RegExp(`const int ${name}=(\\d+);`));
  assert.ok(match,name);
  return Number(match[1]);
}

function actualCellBudget(intervals){
  const match=RING_HABITAT_ATMOSPHERE_GLSL.match(/habitatOpticalColumn\(origin,unitRay,minimum,maximum,clipToBody,0\.,uHabitatSampleIndex,\s*([A-Z_]+),([A-Z_]+),/);
  assert.ok(match,intervals);
  return shaderInteger(match[intervals==='intervals'?1:2]);
}

function densityShortcut(name){
  const match=RING_HABITAT_AIR_GLSL.match(new RegExp(`if\\((${name}[^\\n]*?)\\)return 0\\.;`));
  assert.ok(match,name);
  return Function('weather','low','footprint','cluster','rayFootprint','max','envelope=Math.max(0,weather-low)',`return ${match[1]};`);
}

function replaceBlock(source,marker,replacement){
  const start=source.indexOf(marker);assert.ok(start>=0,marker);
  const open=source.indexOf('{',start);let end=open+1,depth=1;
  for(;depth;end++){
    if(source[end]==='{')depth++;
    else if(source[end]==='}')depth--;
  }
  return source.slice(0,start)+replacement+source.slice(end);
}

function opticalStreamRule(){
  const start=RING_HABITAT_AIR_GLSL.indexOf('  int airIndex=0,cloudIndex=0;');
  const end=RING_HABITAT_AIR_GLSL.indexOf('  alpha=1.-transmittance;',start);
  assert.ok(start>=0&&end>start);
  let source=RING_HABITAT_AIR_GLSL.slice(start,end);
  source=replaceBlock(source,'if(inAir&&!airLoaded)',
    'if(inAir&&!airLoaded){airExtinction=airSigma;airSource=.2;airLoaded=true;}');
  source=replaceBlock(source,'if(inCloud&&!cloudLoaded)',
    'if(inCloud&&!cloudLoaded){cloudExtinction=cloudSigma;cloudSource=.8;cloudLoaded=true;}');
  const blend=RING_HABITAT_AIR_GLSL.match(/void habitatAirBlend\([^)]*\)\{([^}]+)\}/)?.[1];
  assert.ok(blend);
  source=source
    .replaceAll('bool hasAir=habitatRayCell(intervals,intervalCount,airCells,airIndex,airLo,airHi)',
      '[hasAir,airLo,airHi]=cell(intervals,airCells,airIndex)')
    .replaceAll('hasAir=habitatRayCell(intervals,intervalCount,airCells,airIndex,airLo,airHi)',
      '[hasAir,airLo,airHi]=cell(intervals,airCells,airIndex)')
    .replaceAll('bool hasCloud=habitatRayCell(cloudIntervals,cloudCount,cloudCells,cloudIndex,cloudLo,cloudHi)',
      '[hasCloud,cloudLo,cloudHi]=cell(cloudIntervals,cloudCells,cloudIndex)')
    .replaceAll('hasCloud=habitatRayCell(cloudIntervals,cloudCount,cloudCells,cloudIndex,cloudLo,cloudHi)',
      '[hasCloud,cloudLo,cloudHi]=cell(cloudIntervals,cloudCells,cloudIndex)')
    .replaceAll('vec3(0.)','0.')
    .replace('habitatAirBlend(source,opacity,radiance,transmittance);',`{${blend}}`)
    .replace(/\b(?:float|bool|int|vec3)\b/g,'let')
    .replaceAll('HABITAT_MERGE_EVENTS',String(shaderInteger('HABITAT_MERGE_EVENTS')));
  const execute=Function('intervals','cloudIntervals','airCells','cloudCells','airSigma','cloudSigma','minimum','cell','min','max','habitatOpticalOpacity','habitatSegmentMeanDistance',
    'let hasAir,hasCloud,distance;'+source+'return {radiance,transmittance,hasAir,hasCloud,entry,allMoment,allWeight,cloudMoment,cloudWeight};');
  const actualCell=rayCellKernel();
  const cell=(spans,budget,index)=>{const value=actualCell(spans,budget,index);return value?[true,...value]:[false,1e25,1e25];};
  return (air,cloud)=>execute(air,cloud,actualCellBudget('intervals'),actualCellBudget('cloudIntervals'),.2,.5,0,cell,Math.min,Math.max,kernel('habitatOpticalOpacity'),kernel('habitatSegmentMeanDistance'));
}

function orderedCloudCellRule(){
  const marker=RING_HABITAT_AIR_GLSL.indexOf('if(inCloud&&!cloudLoaded)');
  assert.ok(marker>=0);
  const open=RING_HABITAT_AIR_GLSL.indexOf('{',marker);let end=open+1,depth=1;
  for(;depth;end++){
    if(RING_HABITAT_AIR_GLSL[end]==='{')depth++;
    else if(RING_HABITAT_AIR_GLSL[end]==='}')depth--;
  }
  const blend=RING_HABITAT_AIR_GLSL.match(/void habitatAirBlend\([^)]*\)\{([^}]+)\}/)?.[1];
  assert.ok(blend);
  // Execute the uploaded cell loop, its sample positions, extinction, opacity
  // and inout blend algebra. Only density/source queries become scalar test
  // fields (equivalent RGB channels), isolating transport from cloud authoring.
  const source=RING_HABITAT_AIR_GLSL.slice(open+1,end-1)
    .replace('vec3 p=origin+unitRay*t;','float p=t;')
    .replace(/habitatCloudDensity\([^;]+\)/,'densityAt(p)')
    .replace(/habitatCloudSource\([^;]+\)/,'sourceAt(p)')
    .replace('habitatAirBlend(sampleSource,habitatOpticalOpacity(extinction,(cloudHi-cloudLo)*.5),cloudSource,cellT);',
      '{float source=sampleSource,opacity=habitatOpticalOpacity(extinction,(cloudHi-cloudLo)*.5);'+blend.replaceAll('radiance','cloudSource').replaceAll('transmittance','cellT')+'}')
    .replaceAll('vec3(0.)','0.')
    .replace(/\bfloat\(([^)]+)\)/g,'($1)')
    .replace(/\b(?:float|int|vec3)\b/g,'let');
  const run=Function('cloudLo','cloudHi','densityAt','sourceAt','habitatCloudIntegrationPoint','habitatCloudExtinction','habitatOpticalOpacity','max',
    'let cloudExtinction,cloudSource,cloudLoaded=false;const cloudIndex=0,cloudPhase=[.123,.456],samplingIndex=-1,originFootprint=0,uPixelAngle=0,uBodyRadius=1,height=1;'+source+'return {extinction:cloudExtinction,source:cloudSource};');
  return (length,densityAt,sourceAt)=>run(0,length,densityAt,sourceAt,kernel('habitatCloudIntegrationPoint'),kernel('habitatCloudExtinction'),kernel('habitatOpticalOpacity'),Math.max);
}

test('inner habitat air thickness stays within the finite axial ecology band',()=>{
  const thickness=kernel('habitatAirThickness');
  for(const width of [.00001,.001,.01,.02,.05,1]){
    const height=thickness(width);
    assert.ok(height>0&&height<=.005&&height<=width*.25);
    assert.ok(width-2*height*.75>0,'the two soft axial edges leave a central atmosphere');
  }
});

test('air density fades continuously to an empty inward boundary',()=>{
  const density=kernel('habitatAirDensity'),height=.005;
  let previous=1;
  for(let i=0;i<=1000;i++){
    const value=density(height*i/1000,height);
    assert.ok(Number.isFinite(value)&&value>=0&&value<=previous);
    previous=value;
  }
  assert.equal(density(0,height),1);
  assert.equal(density(height,height),0);
  assert.equal(density(height*2,height),0);
  assert.ok(density(height*(1-1e-5),height)<1e-9,'no hard optical edge at the shell boundary');
});

test('shared air/cloud Beer-Lambert transmission composes across integration cells',()=>{
  const opacity=kernel('habitatOpticalOpacity');
  for(const extinction of [0,.001,.1,1,100,1000])for(const length of [0,.00001,.001,.03,1]){
    const whole=opacity(extinction,length);
    assert.ok(Number.isFinite(whole)&&whole>=0&&whole<=1);
    for(const fraction of [0,.1,.5,.9,1]){
      const a=opacity(extinction,length*fraction),b=opacity(extinction,length*(1-fraction));
      assert.ok(Math.abs((1-a)*(1-b)-(1-whole))<1e-14);
    }
  }
  assert.ok(opacity(3.4,.1)>opacity(3.4,.001),'long horizons scatter more than nearby surfaces');
});

test('ordered cloud half-paths attenuate a bright rear layer and differ when reversed',()=>{
  const run=orderedCloudCellRule(),opacity=kernel('habitatOpticalOpacity');
  const length=2,sigma=[4,4],source=[.02,1];
  function evaluate(values){
    const probes=[];
    const actual=run(length,t=>{probes.push(t);return sigma[t<1?0:1]/24;},t=>values[t<1?0:1]);
    const alpha=opacity(actual.extinction,length);
    const expected=values[0]*(-Math.expm1(-sigma[0]))+Math.exp(-sigma[0])*values[1]*(-Math.expm1(-sigma[1]));
    assert.equal(probes.length,2);assert.ok(probes[0]<1&&probes[1]>1);
    assert.equal(actual.extinction,4,'the original average extinction remains authoritative');
    assert.ok(Math.abs(actual.source*alpha-expected)<1e-14);
    return actual.source*alpha;
  }
  const darkFront=evaluate(source),brightFront=evaluate(source.slice().reverse());
  assert.ok(darkFront<.04&&brightFront>.98,'the front optical depth must hide the strong rear source');
  const unordered=(source[0]+source[1])*.5*opacity(4,length);
  assert.ok(unordered>darkFront*10,'the former source average would actually leak rear light in this fixture');
});

test('constant-source cloud transport retains the same Beer opacity across heterogeneous half-paths',()=>{
  const run=orderedCloudCellRule(),opacity=kernel('habitatOpticalOpacity');
  for(const length of [.0001,.7,2])for(const [front,rear] of [[0,0],[0,3],[3,0],[.1,8],[8,.1],[100,100]]){
    const source=.37,actual=run(length,t=>(t<length*.5?front:rear)/24,()=>source);
    const alpha=opacity(actual.extinction,length),expectedAlpha=-Math.expm1(-(front+rear)*length*.5);
    assert.ok(Math.abs(alpha-expectedAlpha)<1e-14);
    assert.ok(Number.isFinite(actual.source));
    if(alpha===0)assert.equal(actual.source,0,'zero opacity has no source contribution and needs no denominator fallback');
    else assert.ok(Math.abs(actual.source-source)<1e-12);
    assert.ok(Math.abs(actual.source*alpha-source*expectedAlpha)<1e-13);
  }
});

test('transparent and optically thin cloud halves have finite source limits without fabricated contribution',()=>{
  const run=orderedCloudCellRule(),opacity=kernel('habitatOpticalOpacity');
  let sourceQueries=0;
  const empty=run(1,()=>0,()=>{sourceQueries++;return 1e6;});
  assert.deepEqual(empty,{extinction:0,source:0});assert.equal(sourceQueries,0);
  for(const sigma of [1e-8,1e-6,1e-4]){
    const actual=run(1,()=>sigma/24,t=>t<.5?.1:.9),alpha=opacity(actual.extinction,1);
    const expected=.1*(-Math.expm1(-sigma*.5))+Math.exp(-sigma*.5)*.9*(-Math.expm1(-sigma*.5));
    assert.ok(Number.isFinite(actual.source)&&actual.source>=.1&&actual.source<=.9);
    assert.ok(Math.abs(actual.source*alpha-expected)<1e-15);
    assert.ok(Math.abs(actual.source-.5)<sigma+.000001,'the thin limit approaches the source average continuously');
  }
});

test('actual GLSL weights implement the five artistic knots including explicit zero',()=>{
  const weights=kernel('habitatCondensationWeights'),channels=[.02,.15,.6,.9],nodes=[0,...channels];
  for(let i=0;i<=1000;i++){
    const c=i/1000,w=weights(c),actual=w.reduce((sum,value,k)=>sum+value*channels[k],0);
    const position=c*4,index=Math.min(3,Math.floor(position)),fraction=position-index;
    const expected=c===1?channels[3]:mix(nodes[index],nodes[index+1],fraction);
    assert.ok(w.every(value=>value>=0&&value<=1));assert.ok(w.reduce((a,b)=>a+b,0)<=1);
    assert.ok(Math.abs(actual-expected)<1e-14);
  }
  assert.deepEqual(weights(0),[0,0,0,0]);
  for(let knot=0;knot<4;knot++)assert.deepEqual(weights((knot+1)*.25),[0,1,2,3].map(k=>Number(k===knot)));
});

test('unresolved cluster density preserves its profile-correlated moment through the actual GLSL branch',()=>{
  const run=condensationKernel(),weights=kernel('habitatCondensationWeights'),scale=kernel('habitatCloudColumnScale');
  const channels=[.01,.15,.4,.8],dot=(a,b)=>a.reduce((sum,value,i)=>sum+value*b[i],0),normalizer=HABITAT_CONDENSATION_NORMALIZER;
  const joint=dot(channels,HABITAT_CONDENSATION_CLUSTER_PROFILE_WEIGHTS);
  for(const cluster of [0,.4,.57,.65,.8,1])for(const [footprint,rayFootprint] of [[0,0],[540,0],[1000,0],[0,1980]]){
    const c=smoothstep(.52,.68,cluster-.05),blend=smoothstep(.3,1.1,Math.max(footprint,rayFootprint)/1800);
    const expected=mix(scale(cluster)*dot(channels,weights(c)),joint,blend)/normalizer;
    assert.ok(Math.abs(run(1,cluster,footprint,rayFootprint,0,channels)-expected)<1e-14);
    assert.ok(Math.abs(run(1,cluster,0,100000,0,channels)-joint/normalizer)<1e-14,'long low-order light/reflection paths retain the calibrated joint moment');
  }
});

test('fully unresolved weather uses each new climate column mean without thresholding a mean potential',()=>{
  const run=condensationKernel(),scale=kernel('habitatCloudColumnScale');
  for(let climate=0;climate<4;climate++)for(const envelope of [0,.2,1])for(const cluster of [0,.5,1]){
    const expected=scale(.5)*HABITAT_CONDENSATION_CLIMATE_MEANS[climate];
    for(const channels of [[0,0,0,0],[.1,.3,.6,1]]){
      const value=run(envelope,cluster,100000,0,climate,channels);
      assert.ok(Number.isFinite(value)&&value>=0);
      assert.ok(Math.abs(value-expected)<1e-14);
    }
  }
});

test('a broad weather envelope cannot erase smaller clear openings between billows',()=>{
  const run=condensationKernel(),channels=[.1,.3,.6,1];
  assert.equal(run(1,0,0,0,0,channels),0,'resolved C=0 has no cloud even in broad cloudy weather');
  assert.equal(run(1,1,0,0,0,[0,0,0,0]),0,'weather cannot fill a genuinely empty density pore');
  assert.ok(run(1,1,0,0,0,channels)>0);
  assert.equal(run(0,1,0,0,0,channels),0,'resolved clear weather remains clear');
  assert.equal(run(0,1,0,100000,0,channels),0,'a long ray cannot fill clear macro geography');
});

test('resolved-weather early exit preserves exactly-zero coverage and retains pixel-area mean transitions',()=>{
  const skip=densityShortcut('envelope'),run=condensationKernel(),channels=[.1,.3,.6,1];
  for(const [climate,[low,high]] of [[.64,.73],[.67,.76],[.73,.82],[.60,.69]].entries()){
    for(const weather of [0,low-1e-6,low,low+1e-6,1])
      for(const footprint of [0,1949.999999,1950,1950.000001,5000,100000])
        for(const rayFootprint of [0,600,2000,100000])
          for(const cluster of [0,.5,1]){
            if(skip(weather,low,footprint,cluster,rayFootprint,Math.max))
              assert.equal(run(smoothstep(low,high,weather),cluster,footprint,rayFootprint,climate,channels),0);
          }
    assert.equal(skip(low,low,1950,1,1950,Math.max),true);
    assert.equal(skip(low,low,1950,1,100000,Math.max),false,'long grazing cells may cross occupied weather beyond the point sample');
    assert.equal(skip(low,low,1950.001,1,0,Math.max),false,'partial weather mean is retained immediately above the resolved boundary');
    assert.ok(run(0,0,1950.001,0,climate,channels)>0);
    assert.equal(skip(0,low,100000,0,0,Math.max),false,'unresolved weather keeps its nonzero area mean');
    assert.equal(skip(low-.001,low,0,0,0,Math.max,.01),false,'interpolated thresholded atlas coverage cannot be erased by its raw-weather channel');
  }
});

test('cluster early exit cannot remove ray-averaged or antialiased billow coverage',()=>{
  const skip=densityShortcut('cluster'),run=condensationKernel(),channels=[.1,.3,.6,1];
  for(const weather of [0,.65,.9,1])for(const footprint of [0,120,400,540,540.000001,1000,6500])
    for(const rayFootprint of [0,400,540,540.000001,1000,100000])
      for(const cluster of [0,.5,.52,.57,.570001,1]){
        if(skip(weather,.64,footprint,cluster,rayFootprint,Math.max))
          assert.equal(run(smoothstep(.64,.73,weather),cluster,footprint,rayFootprint,0,channels),0);
      }
  assert.equal(skip(1,.64,0,.52,540,Math.max),true);
  assert.equal(skip(1,.64,0,.52,540.001,Math.max),false);
  assert.equal(skip(1,.64,0,.5,2000,Math.max),false,'ray-mean coverage remains live');
  assert.ok(run(1,.5,0,2000,0,channels)>0);
  assert.equal(skip(1,.64,100000,0,0,Math.max),false,'large-pixel weather mean remains live');
});

test('the physical scene-depth maximum cannot be extended by a farther ring floor',()=>{
  const expression=RING_HABITAT_AIR_GLSL.match(/\bmaximum=([^;]+);/)?.[1];
  assert.ok(expression);
  const clip=Function('maximum','solidDistance','min',`return ${expression};`);
  const radius=830000,ship=180/radius,floor=60000/radius;
  assert.equal(clip(ship,floor,Math.min),ship,'a foreground ship clips the entire column before the distant floor');
  assert.equal(clip(floor,ship,Math.min),ship,'a closer body solid also clips the column');
  assert.equal(clip(1e24,floor,Math.min),floor,'a clear scene still respects the physical body');
  const cell=rayCellKernel(),point=kernel('habitatCloudStratifiedPoint');
  const budget=actualCellBudget('cloudIntervals');
  for(let i=0;i<budget;i++){
    const [lo,hi]=cell([[.5/radius,ship]],budget,i);
    for(const stratum of [0,1])for(const phase of [0,.5,1-2**-24])
      assert.ok(point(lo,hi,i,stratum,phase)<ship,'no cloud sample can run behind the clipped foreground');
  }
});

test('the same optical compositor retains clouds above and outside the original air shell',()=>{
  const run=opticalStreamRule();
  for(const [air,cloud] of [[[[0,1]],[[.5,3]]],[[],[[2,3]]],[[[0,1],[5,6]],[[.3,2],[4,5.7]]],[[[1,2]],[]]]){
    const actual=run(air,cloud);
    const bounds=[...new Set([...air.flat(),...cloud.flat()])].sort((a,b)=>a-b);
    let radiance=0,transmittance=1;
    for(let i=0;i<bounds.length-1;i++){
      const lo=bounds[i],hi=bounds[i+1],mid=(lo+hi)*.5;
      const a=air.some(([x,y])=>mid>x&&mid<y)?.2:0,c=cloud.some(([x,y])=>mid>x&&mid<y)?.5:0;
      if(a+c===0)continue;
      const opacity=1-Math.exp(-(a+c)*(hi-lo)),source=(a*.2+c*.8)/(a+c);
      radiance+=source*opacity*transmittance;transmittance*=1-opacity;
    }
    assert.ok(Math.abs(actual.radiance-radiance)<1e-12);
    assert.ok(Math.abs(actual.transmittance-transmittance)<1e-12);
    assert.equal(actual.hasAir,false);assert.equal(actual.hasCloud,false);
  }
});

test('temporal representative depths follow the actual attenuated compositor and prefer cloud scattering',()=>{
  const run=opticalStreamRule(),rawMean=kernel('habitatSegmentMeanDistance'),opacity=kernel('habitatOpticalOpacity');
  const mean=(lo,hi,sigma)=>rawMean(lo,hi,sigma,opacity(sigma,hi-lo));
  const selection=RING_HABITAT_AIR_GLSL.match(/habitatColumnMeanDistance=(cloudWeight[^;]+);/)?.[1];
  assert.ok(selection);
  const choose=Function('cloudWeight','cloudMoment','allMoment','allWeight',`return ${selection};`);
  for(const spans of [[[[1,3]],[]],[[],[[1,3]]],[[[1,3]],[[1,3]]]]){
    const actual=run(...spans),sigma=(spans[0].length?.2:0)+(spans[1].length?.5:0);
    const distance=choose(actual.cloudWeight,actual.cloudMoment,actual.allMoment,actual.allWeight);
    assert.ok(Math.abs(distance-mean(1,3,sigma))<1e-10,'splitting the same constant-density column cannot move its representative depth');
    assert.ok(Math.abs(actual.allWeight-(1-actual.transmittance))<1e-12);
    assert.equal(actual.entry,1,'depth carrier remains entry, independently of the representative mean');
  }
  const mixed=run([[1,2]],[[5,6]]);
  const representative=choose(mixed.cloudWeight,mixed.cloudMoment,mixed.allMoment,mixed.allWeight);
  assert.ok(representative>5&&representative<6,'front air does not pull the cloud reprojection anchor in front of its actual volume');
  assert.ok(mixed.allMoment/mixed.allWeight<representative);
  for(const tau of [0,1e-8,1e-4,.00999,.01,.1,1,10,100,1000]){
    const actual=mean(3,4,tau);
    assert.ok(Number.isFinite(actual)&&actual>=3&&actual<=3.5);
    if(tau===0)assert.equal(actual,3.5);
  }
});

test('a broad condensation layer gives 3D lobes vertical room instead of prescribing each puff top',()=>{
  const profile=kernel('habitatCloudHeightProfile'),radius=830000,height=.005;
  const cameraAltitude=1800/radius,shipOffset=180/radius;
  for(const weather of [.64,.8,1])for(const cluster of [.52,.7,1]){
    const base=kernel('habitatCloudBase')(weather),top=kernel('habitatCloudTop')(base),amplitude=kernel('habitatCloudColumnScale')(cluster);
    assert.equal(profile(cameraAltitude,height,weather,cluster),0);
    assert.ok(height*base-cameraAltitude>shipOffset,'occupied cloud columns remain above the nearby ship');
    assert.ok(base>=.54&&top<=1.8,'weather-layer bounds stay inside the conservative cloud shell');
    assert.ok((top-base-.10-.16)*height*radius>2867,'the flat interior is taller than the maximum coarse 3D lobe diameter');
    assert.equal(profile(height*(base+top)*.5,height,weather,cluster),amplitude);
    assert.ok(profile((base+1e-6)*height,height,weather,cluster)<1e-8,'soft lower cloud boundary');
    assert.ok(profile((top-1e-6)*height,height,weather,cluster)<1e-8,'soft upper cloud boundary');
    for(let i=0;i<=2000;i++){
      const value=profile(height*i/1000,height,weather,cluster);
      assert.ok(Number.isFinite(value)&&value>=0&&value<=1);
    }
  }
  assert.notEqual(kernel('habitatCloudBase')(.64),kernel('habitatCloudBase')(1),'condensation altitude retains the fixed weather variation');
});

test('analytic height filtering preserves the original profile mass, including overlapping AA ramps',()=>{
  const profile=kernel('habitatCloudHeightProfile'),average=kernel('habitatCloudHeightAverage');
  const height=.005;
  for(const weather of [.64,.8,1])for(const cluster of [0,.05,.13,.14,.52,.7,1]){
    const base=kernel('habitatCloudBase')(weather),top=kernel('habitatCloudTop')(base);
    for(const [a,b] of [[0,2],[base-.01,base+.12],[top-.18,top+.02],[.7,.70000002]]){
      const lo=a*height,hi=b*height,value=average(lo,hi,height,weather,cluster);
      let reference=0;
      for(let i=0;i<4096;i++)reference+=profile(lo+(hi-lo)*(i+.5)/4096,height,weather,cluster)/4096;
      assert.ok(Number.isFinite(value)&&value>=0&&value<=1);
      assert.ok(Math.abs(value-reference)<2e-5,`weather=${weather} cluster=${cluster} interval=${a},${b}`);
    }
    assert.ok(average((base-.2)*height,(base-.1)*height,height,weather,cluster)<1e-12);
    assert.ok(average((top+.1)*height,(top+.2)*height,height,weather,cluster)<1e-12);
    assert.equal(average(.7*height,.7*height,height,weather,cluster),profile(.7*height,height,weather,cluster));
  }
});

test('broader weather support preserves the original frozen vertical-column optical mass',()=>{
  const integral=kernel('habitatCloudProfileIntegral');
  for(const weather of [.64,.8,1])for(const cluster of [0,.05,.13,.14,.52,.7,1]){
    const span=.10+cluster*.18;
    let reference=0;
    for(let i=0;i<10000;i++){
      const x=span*(i+.5)/10000;
      reference+=smoothstep(0,.045,x)*(1-smoothstep(span-.08,span,x))*span/10000;
    }
    const current=integral(2,weather,cluster)-integral(0,weather,cluster);
    assert.ok(Math.abs(current-reference)<1e-8,'the wider cloud layer does not lower or multiply reference column optical depth');
  }
});

test('long-cell weather filtering averages coverage after thresholding and preserves its area',()=>{
  const run=kernel('habitatWeatherCoverage');
  const coverage=(center,before,after,span,low,high)=>run(smoothstep(low,high,center),smoothstep(low,high,before),smoothstep(low,high,after),span);
  assert.equal(coverage(0,1,1,0,.64,.73),0,'a resolved short ray uses its actual point weather');
  assert.equal(coverage(0,1,1,100000,.64,.73),1,'a long cell cannot discard occupied weather beyond a clear midpoint');
  assert.equal(coverage(0,0,1,100000,.64,.73),.5,'partial clear/covered cells do not threshold their raw mean into the wrong state');
  const field=Array.from({length:256},(_,i)=>(Math.sin(i*.47)+1)*.5);
  for(const span of [0,1950,4000,8000]){
    let reference=0,filtered=0;
    for(let i=0;i<field.length;i++){
      reference+=smoothstep(.64,.73,field[i]);
      filtered+=coverage(field[i],field[(i+17)%256],field[(i+239)%256],span,.64,.73);
    }
    assert.ok(Math.abs(reference-filtered)<1e-12,'directional filtering redistributes covered area without globally adding haze');
  }
});

test('radial profile footprint includes the interior grazing minimum, not only cell endpoints',()=>{
  const minimum=kernel('habitatCloudRadialMinimum'),profile=kernel('habitatCloudHeightProfile'),average=kernel('habitatCloudHeightAverage');
  const radius=.9911,half=.03,near=minimum(radius,0,0,1,half),far=Math.hypot(radius,half);
  assert.equal(near,radius);
  assert.ok(far>near);
  assert.equal(profile(1-radius,.005,.8,.7),0,'the central grazing sample alone misses the thin cloud');
  assert.ok(average(1-far,1-near,.005,.8,.7)>0,'its actual cell-height range includes the cloud wings');
  for(const [px,pz,dx,dz,span] of [[1,.1,0,1,.2],[1,.3,0,1,.1],[.8,-.6,.3,.7,.01],[.8,-.6,0,0,.1]]){
    const actual=minimum(px,pz,dx,dz,span);
    let sampled=Infinity;
    for(let i=0;i<=2000;i++){
      const t=-span+2*span*i/2000;
      sampled=Math.min(sampled,Math.hypot(px+dx*t,pz+dz*t));
    }
    assert.ok(actual<=sampled+1e-14);
    assert.ok(sampled-actual<1e-7);
  }
});

test('cloud self-shadowing uses finite optical thickness instead of sheet incidence',()=>{
  const extinction=kernel('habitatCloudExtinction'),opacity=kernel('habitatOpticalOpacity'),height=.005;
  for(const density of [0,.1,.32,.8,1]){
    const sigma=extinction(density,height);
    assert.ok(Number.isFinite(sigma)&&sigma>=0);
    assert.equal(opacity(sigma,0),0);
    assert.ok(opacity(sigma,height*.38)>=opacity(sigma,height*.05));
    assert.ok(opacity(sigma,height*3)<=1);
  }
  const sigma=extinction(.6,height);
  assert.ok(1-opacity(sigma,height*.3)<1-opacity(sigma,height*.02),'the underside receives less direct light than a thin cloud edge');
});

test('one cloud optical scale separates transmitting thin edges from shadowed thick interiors',()=>{
  const extinction=kernel('habitatCloudExtinction'),opacity=kernel('habitatOpticalOpacity');
  const radius=830000,height=.005;
  const edgeTransmission=1-opacity(extinction(.20,height),50/radius);
  const interiorTransmission=1-opacity(extinction(.35,height),1000/radius);
  assert.ok(edgeTransmission>.9,'a 50-unit thin edge retains most direct light');
  assert.ok(interiorTransmission>.05&&interiorTransmission<.2,'a kilometre-scale interior attenuates direct light without a hard black clamp');
  assert.ok(edgeTransmission/interiorTransmission>4);
});

test('body-fixed cloud frame preserves full 3D wavelengths, including the radial direction',()=>{
  const expression=RING_HABITAT_AIR_GLSL.match(/const mat3 HABITAT_CLOUD_FRAME=mat3\(([^)]+)\);/)?.[1];
  assert.ok(expression);
  const matrix=expression.split(',').map(Number);
  assert.equal(matrix.length,9);
  const transform=v=>[0,1,2].map(row=>v[0]*matrix[row]+v[1]*matrix[row+3]+v[2]*matrix[row+6]);
  for(const v of [[1,0,0],[0,1,0],[0,0,1],[.8,0,-.6],[.2,.7,-.4]]){
    assert.ok(Math.abs(Math.hypot(...transform(v))-Math.hypot(...v))<1e-14);
  }
  const radial=[.8,0,-.6],mapped=transform(radial);
  assert.ok(Math.hypot(...mapped)>.999,'vertical cloud thickness is not flattened into ground coordinates');
});

function solarColumnRule(){
  const start=RING_HABITAT_AIR_GLSL.indexOf('float habitatCloudSolarDepth(');
  assert.ok(start>=0);
  const begin=RING_HABITAT_AIR_GLSL.indexOf('{',start);
  let end=begin+1,depth=1;
  for(;depth>0;end++){
    if(RING_HABITAT_AIR_GLSL[end]==='{')depth++;
    else if(RING_HABITAT_AIR_GLSL[end]==='}')depth--;
  }
  const body=RING_HABITAT_AIR_GLSL.slice(begin+1,end-1)
    .replace('vec4 intervals;int count;','')
    .replace(/if\(!ringLatticeIntervals\([^;]+return 0\.;/,'')
    .replace(/vec3 probe=point\+uLight\*\(([^;]+)\);/,'float probeDistance=($1);')
    .replace(/float density=habitatCloudDensity\([^;]+;/,'float density=densityAt(probeDistance);')
    .replace(/\bfloat\(([^)]+)\)/g,'($1)')
    .replace(/\b(?:float|int)\b/g,'let')
    .replaceAll('HABITAT_LIGHT_SAMPLES',String(shaderInteger('HABITAT_LIGHT_SAMPLES')));
  const run=Function('intervals','count','height','lightSamples','densityAt','habitatCloudExtinction','habitatLightBoundary',body);
  return (...args)=>run(...args,kernel('habitatLightBoundary'));
}

test('view and reflected cloud lighting integrate bounded columns of the same density',()=>{
  const run=solarColumnRule(),extinction=kernel('habitatCloudExtinction'),height=.005;
  for(const samples of [shaderInteger('HABITAT_LIGHT_SAMPLES'),shaderInteger('HABITAT_REFLECTION_LIGHT_SAMPLES')]){
    for(const spans of [[[0,.001]],[[0,.0003],[.0007,.001]]]){
      const intervals={x:spans[0][0],y:spans[0][1],z:spans[1]?.[0]??0,w:spans[1]?.[1]??0};
      let queries=0;
      const depth=run(intervals,spans.length,height,samples,t=>{
        queries++;assert.ok(spans.some(([a,b])=>t>a&&t<b));return .35;
      },extinction);
      assert.equal(queries,samples);
      const length=spans.reduce((sum,[a,b])=>sum+b-a,0);
      assert.ok(Math.abs(depth-extinction(.35,height)*length)<1e-12);
    }
  }
  const queries=[];
  const depth=run({x:0,y:height*.4,z:0,w:0},1,height,6,t=>{
    queries.push(t);return t<height*.14||t>height*.28?.7:0;
  },extinction);
  assert.equal(queries.length,6);
  assert.ok(depth>4,'separated near and far lobes are both shadowed even when the old outer probe lay in clear air');
});

test('relative HG lobes and their cloud mixture are positive and normalized over solid angle',()=>{
  const hg=kernel('habitatCloudHenyeyGreenstein'),phase=kernel('habitatCloudPhase');
  const count=65536;
  for(const g of [-.25,0,.65]){
    let mass=0,moment=0;
    for(let i=0;i<count;i++){
      const cosine=-1+(i+.5)*2/count,value=hg(cosine,g);
      assert.ok(Number.isFinite(value)&&value>0);
      mass+=value/count;moment+=cosine*value/count;
    }
    // For an azimuth-symmetric relative phase, integral(P dOmega)/(4*pi)
    // equals integral(P(mu) dmu)/2. The first moment is independently g.
    assert.ok(Math.abs(mass-1)<1e-7);
    assert.ok(Math.abs(moment-g)<1e-7);
    assert.ok(Number.isFinite(hg(-1,g))&&Number.isFinite(hg(1,g)));
    if(g===0)assert.equal(hg(.37,g),1);
  }
  let mass=0,moment=0;
  for(let i=0;i<count;i++){
    const cosine=-1+(i+.5)*2/count,value=phase(cosine);
    assert.ok(Number.isFinite(value)&&value>0);
    mass+=value/count;moment+=cosine*value/count;
  }
  assert.ok(Math.abs(mass-1)<1e-7,'angle redistribution must not introduce a global direct-light gain');
  assert.ok(Math.abs(moment-.47)<1e-7,'forward/back mixture retains its specified asymmetry');
});

test('the actual direct-source expression follows the viewing angle with correct forward sign and unchanged solar attenuation',()=>{
  const phase=kernel('habitatCloudPhase');
  const expression=RING_HABITAT_AIR_GLSL.match(/return ambient\+vec3\(\.62,\.61,\.58\)\*([^;]+);/)?.[1];
  assert.ok(expression);
  const dot=(a,b)=>a.reduce((sum,v,i)=>sum+v*b[i],0);
  const scale=Function('sun','sunlight','unitRay','uLight','habitatCloudPhase','clamp','dot',`return ${expression};`);
  const light=[0,0,1],rays=[[0,0,1],[1,0,0],[0,0,-1]];
  const values=rays.map(ray=>scale(1,1,ray,light,phase,clamp,dot));
  assert.ok(values[0]>values[2]&&values[2]>values[1]);
  assert.ok(values[0]>10&&values[1]>.4&&values[1]<.5,'sunward thin edges brighten while transverse clouds receive less direct light');
  // Both physical propagation vectors point opposite these query vectors.
  // Their dot product must agree; negating only the view would swap lobes.
  for(const ray of rays){
    assert.equal(dot(ray,light),dot(ray.map(v=>-v),light.map(v=>-v)));
    const whole=scale(.7,1,ray,light,phase,clamp,dot);
    assert.ok(Math.abs(scale(.7,.2,ray,light,phase,clamp,dot)-whole*.2)<1e-12);
    assert.equal(scale(0,1,ray,light,phase,clamp,dot),0);
    assert.equal(scale(1,0,ray,light,phase,clamp,dot),0);
  }
  const roundedUnit=[0,0,1+1e-7];
  assert.equal(scale(1,1,roundedUnit,light,phase,clamp,dot),values[0],'unit-vector dot roundoff remains on the finite angular endpoint');
});

test('finite reflected sky uses a smaller optical budget and cloud ambient follows night illumination',()=>{
  const reflected=RING_HABITAT_AIR_GLSL.slice(RING_HABITAT_AIR_GLSL.indexOf('vec3 habitatReflectedSky('));
  const match=reflected.match(/habitatOpticalColumn\(origin,unitRay,[\s\S]+?footprint,-1,\s*([A-Z_]+),([A-Z_]+),([A-Z_]+),/);
  assert.ok(match);
  const air=shaderInteger(match[1]),cloud=shaderInteger(match[2]),light=shaderInteger(match[3]);
  assert.ok(air+cloud<=8);
  assert.ok(cloud*2<actualCellBudget('cloudIntervals')*2);
  assert.equal(light,2);
  const expression=RING_HABITAT_AIR_GLSL.match(/ambient\*=([^;]+);/)?.[1];
  assert.ok(expression);
  const illumination=Function('sun',`return ${expression};`);
  assert.equal(illumination(1),1);
  assert.ok(illumination(0)<.03);
});

test('secondary reflection origin uses a finite float32-scale allowance with geometric ray-side selection',()=>{
  const error=kernel('habitatReflectionOriginError'),radius=830383.1183351576;
  assert.ok(error(1)*radius>.39&&error(1)*radius<.40);
  assert.equal(error(.5),error(1));assert.equal(error(8),error(1)*8);
  const sideExpression=RING_HABITAT_AIR_GLSL.match(/float side=([^;]+);/)?.[1];
  assert.ok(sideExpression);
  const side=Function('geometricNormal','unitRay','dot',`return ${sideExpression};`);
  const dot=(a,b)=>a.reduce((sum,v,i)=>sum+v*b[i],0);
  assert.equal(side([0,1,0],[1,.03,0],dot),1);
  assert.equal(side([0,1,0],[1,-.03,0],dot),-1);
  assert.equal(side([0,1,0],[1,0,0],dot),1,'exactly tangent rays use the outward geometric side');
});

test('float32 grazing reflections escape rounded core self-hits without sending negative rays into the sky',()=>{
  const f=Math.fround,error=kernel('habitatReflectionOriginError'),radius=830383.1183351576,ground=f(.9994211),minimum=.2/radius;
  const dot=(a,b)=>a.reduce((sum,v,i)=>sum+v*b[i],0);
  const expression=RING_HABITAT_AIR_GLSL.match(/float side=([^;]+);/)?.[1];
  const side=Function('geometricNormal','unitRay','dot',`return ${expression};`);
  function spawn(p,n,ray){
    const magnitude=Math.max(...p.map(Math.abs)),distance=f(error(magnitude)*side(n,ray,dot));
    return p.map((v,i)=>f(v+f(n[i]*distance)));
  }
  // Float32 version of the actual cylinder's cross-product discriminant.
  // It reproduces the secondary-ray failure numerically, not via a GPU claim.
  function hit(p,d){
    const planar=f(f(d[0]*d[0])+f(d[2]*d[2])),along=f(f(p[0]*d[0])+f(p[2]*d[2]));
    const cross=f(f(p[0]*d[2])-f(p[2]*d[0]));
    const disc=f(f(planar*f(ground*ground))-f(cross*cross));
    if(disc<0)return Infinity;
    const root=f(Math.sqrt(disc));
    const near=f(f(-along-root)/planar),far=f(f(-along+root)/planar);
    return near>minimum?near:far>minimum?far:Infinity;
  }
  let oldNearHits=0;
  for(let i=0;i<64;i++)for(const rounding of [-(2**-23),0,2**-23]){
    const angle=i*Math.PI/32,c=Math.cos(angle),s=Math.sin(angle);
    const n=[f(-c),0,f(-s)],tangent=[-s,0,c];
    const p=[f((ground+rounding)*c),0,f((ground+rounding)*s)];
    const positive=tangent.map((v,k)=>f(v*Math.sqrt(1-.03**2)+n[k]*.03));
    if(hit(p,positive)*radius<100)oldNearHits++;
    assert.ok(hit(spawn(p,n,positive),positive)*radius>1000,'the same grazing ray must retain its distant physical floor hit');
    const negative=tangent.map((v,k)=>f(v*Math.sqrt(1-.03**2)-n[k]*.03));
    const insideCore=spawn(p,n,negative);
    assert.ok(Math.hypot(insideCore[0],insideCore[2])>ground,'negative rays keep their opaque side');
    assert.ok(dot(insideCore,negative)>0,'negative outgoing rays move farther from the inner air cylinder');
  }
  assert.ok(oldNearHits>0,'the unoffset float32 fixture must actually exhibit secondary self-hit acne');
});

test('mixed clear air and cloud transmission has no independent coplanar sheet',()=>{
  const opacity=kernel('habitatOpticalOpacity'),cloudExtinction=kernel('habitatCloudExtinction');
  const air=.1*.17/.005,cloud=cloudExtinction(.4,.005),path=.002;
  const mixedTransmission=1-opacity(air+cloud,path);
  const independentTransmission=(1-opacity(air,path))*(1-opacity(cloud,path));
  assert.ok(Math.abs(mixedTransmission-independentTransmission)<1e-14);
  assert.equal(opacity(air+cloudExtinction(0,.005),path),opacity(air,path));
});

test('the fixed 96 cloud samples stay in their half-strata and exact clipped intervals',()=>{
  const cell=rayCellKernel(),point=kernel('habitatCloudStratifiedPoint'),phase=pixelPhaseKernel();
  const budget=actualCellBudget('cloudIntervals'),airBudget=actualCellBudget('intervals');
  const events=RING_HABITAT_AIR_GLSL.match(/for\(int event=0;event<([A-Z_]+);/)?.[1];
  const strata=Number(RING_HABITAT_AIR_GLSL.match(/for\(int stratum=0;stratum<(\d+);/)?.[1]);
  assert.ok(events);
  assert.equal(budget%2,0,'two radial segments receive complete integer sample budgets');
  assert.equal(budget*strata,96,'the actual view loop keeps its density-query budget');
  assert.equal(airBudget%2,0);
  assert.ok(shaderInteger(events)>=airBudget+budget+4,'merge budget covers both independent streams and all four radial entries');
  for(const intervals of [[[20,21]],[[20,21],[80,82]]]){
    let covered=0,queries=0;
    for(let i=0;i<budget;i++){
      const [lo,hi]=cell(intervals,budget,i);
      for(let stratum=0;stratum<strata;stratum++){
        const t=point(lo,hi,i,stratum,phase(123.5,456.5,stratum));queries++;
        assert.ok(t>=mix(lo,hi,stratum*.5)&&t<mix(lo,hi,(stratum+1)*.5));
        assert.ok(intervals.some(([a,b])=>lo>=a&&hi<=b&&t>=a&&t<b));
      }
      covered+=hi-lo;
    }
    assert.ok(Math.abs(covered-intervals.reduce((sum,[a,b])=>sum+b-a,0))<1e-13);
    assert.equal(queries,96);
    assert.equal(cell(intervals,budget,budget),null);
  }
});

test('fixed pixel phases decorrelate adjacent rays and cover each half-stratum without moving the cloud field',()=>{
  const phase=pixelPhaseKernel(),point=kernel('habitatCloudStratifiedPoint');
  const bins=Array.from({length:2},()=>Array(16).fill(0));
  let sum=0,product=0,sumSquare=0;
  for(let y=0;y<64;y++)for(let x=0;x<64;x++){
    const a=phase(x+.5,y+.5,0),b=phase(x+1.5,y+.5,0);
    assert.equal(a,phase(x+.5,y+.5,0),'fixed pixel phases never consume a clock or mutable RNG');
    sum+=a;sumSquare+=a*a;product+=(a-.5)*(b-.5);
    for(const stratum of [0,1]){
      const p=phase(x+.5,y+.5,stratum);
      assert.ok(p>=0&&p<1);
      bins[stratum][Math.floor(p*16)]++;
      for(const cell of [0,1,17,47]){
        const t=point(0,1,cell,stratum,p);
        assert.ok(t>=stratum*.5&&t<(stratum+1)*.5);
      }
    }
  }
  assert.ok(Math.abs(sum/4096-.5)<.015);
  assert.ok(Math.abs(sumSquare/4096-1/3)<.015);
  assert.ok(Math.abs(product/4096)<.006,'adjacent pixels do not retain the same integration phase');
  for(const histogram of bins)for(const count of histogram)assert.ok(count>190&&count<320);
});

test('raw draw sample index changes only the deterministic integration phases',()=>{
  const phase=pixelPhaseKernel(),point=kernel('habitatCloudStratifiedPoint');
  const phases=new Set();
  for(let sampleIndex=0;sampleIndex<32;sampleIndex++){
    const p=phase(123.5,456.5,0,sampleIndex);phases.add(p);
    assert.equal(p,phase(123.5,456.5,0,sampleIndex));
    for(let cell=0;cell<48;cell++)for(const stratum of [0,1]){
      const t=point(0,1,cell,stratum,phase(123.5,456.5,stratum,sampleIndex));
      assert.ok(t>=stratum*.5&&t<(stratum+1)*.5);
    }
  }
  assert.equal(phases.size,32);
  // Phase zero remains the V4 diagnostic distribution. Positive draw phases
  // never enter the density function; reflected columns select a separate
  // deterministic integration mode rather than borrowing these view phases.
  assert.equal(phase(123.5,456.5,0,0),phase(123.5,456.5,0));
});

test('deterministic reflection pairs exactly integrate constant through cubic columns within the same eight probes',()=>{
  const cell=rayCellKernel(),point=kernel('habitatCloudIntegrationPoint');
  const budget=shaderInteger('HABITAT_REFLECTION_CLOUD_CELLS');
  const strata=Number(RING_HABITAT_AIR_GLSL.match(/for\(int stratum=0;stratum<(\d+);/)?.[1]);
  assert.equal(budget*strata,8);
  for(const intervals of [[[.3,2.7]],[[.3,.9],[1.7,2.7]]])for(let degree=0;degree<=3;degree++){
    let integral=0,queries=0;
    for(let i=0;i<budget;i++){
      const [lo,hi]=cell(intervals,budget,i);
      for(let stratum=0;stratum<strata;stratum++){
        const t=point(lo,hi,i,stratum,.123,-1);queries++;
        assert.ok(t>lo&&t<hi);
        assert.ok(intervals.some(([a,b])=>t>a&&t<b),'reflection probes cannot cross finite gaps or opaque interval ends');
        integral+=t**degree*(hi-lo)*.5;
      }
    }
    const reference=intervals.reduce((sum,[lo,hi])=>sum+(hi**(degree+1)-lo**(degree+1))/(degree+1),0);
    assert.ok(Math.abs(integral-reference)<1e-12);
    assert.equal(queries,8);
  }
});

test('reflection integration is isolated from screen phases while the temporal view retains its stratified samples',()=>{
  const point=kernel('habitatCloudIntegrationPoint'),view=kernel('habitatCloudStratifiedPoint'),phase=pixelPhaseKernel();
  for(const stratum of [0,1]){
    const fixed=point(.1,.9,0,stratum,0,-1);
    for(let sampleIndex=0;sampleIndex<32;sampleIndex++)for(const cell of [0,1,3,47]){
      const p=phase(123.5,456.5,stratum,sampleIndex);
      assert.equal(point(.1,.9,cell,stratum,p,-1),fixed,'reflection never consumes pixel or cell random phase');
      assert.equal(point(.1,.9,cell,stratum,p,sampleIndex),view(.1,.9,cell,stratum,p),'view 96-sample path is unchanged');
    }
  }
  const gate=RING_HABITAT_AIR_GLSL.match(/if\((samplingIndex[^)]+)\)\{\s*cloudPhase=vec2\(habitatCloudPixelPhase/)?.[1];
  assert.ok(gate);
  const hashes=Function('samplingIndex',`return ${gate};`);
  assert.equal(hashes(-1),false,'the reflection column does not evaluate screen hashes');
  for(let sampleIndex=0;sampleIndex<32;sampleIndex++)assert.equal(hashes(sampleIndex),true);
});

test('multi-phase stratified integration conserves optical mass for smooth, thin and rapidly varying cloud columns',()=>{
  const cell=rayCellKernel(),point=kernel('habitatCloudStratifiedPoint'),phase=pixelPhaseKernel();
  const budget=actualCellBudget('cloudIntervals'),profile=kernel('habitatCloudHeightProfile');
  const fields=[()=>1,t=>profile(.54+1.26*t,1,.8,.7),
    t=>t>.443&&t<.448?1:0,
    t=>.6+.3*Math.sin(t*913)+.1*Math.cos(t*2179)];
  for(const value of fields){
    let estimate=0,reference=0;
    for(let i=0;i<131072;i++)reference+=value((i+.5)/131072)/131072;
    for(let pixel=0;pixel<2048;pixel++){
      const phases=[phase(pixel%64+.5,Math.floor(pixel/64)+.5,0),phase(pixel%64+.5,Math.floor(pixel/64)+.5,1)];
      for(let i=0;i<budget;i++){
        const [lo,hi]=cell([[0,1]],budget,i);
        for(const stratum of [0,1])estimate+=value(point(lo,hi,i,stratum,phases[stratum]))*(hi-lo)*.5/2048;
      }
    }
    assert.ok(Math.abs(estimate-reference)<.0015,`ensemble mass ${estimate} reference ${reference}`);
  }
});

test('cloud pixel footprint is independent of integration-cell length',()=>{
  const expression=RING_HABITAT_AIR_GLSL.match(/float footprint=([^;]+);/)?.[1];
  assert.ok(expression);
  const footprint=Function('t','uPixelAngle','uBodyRadius','stepSize','originFootprint','max',`return ${expression};`);
  const a=footprint(.5,.0015,830000,.0001,0,Math.max),b=footprint(.5,.0015,830000,.1,0,Math.max);
  assert.equal(a,622.5);
  assert.equal(a,b,'long cells do not turn a narrow resolved pixel into mean cloud density');
  const density=condensationKernel();
  assert.equal(density(0,0,a,0,0,[.1,.3,.6,1]),0,'resolved clear macro geography remains clear');
  assert.equal(footprint(.001,.0015,830000,.1,100,Math.max),100,'reflection starts with its actual surface footprint');
  const billows=RING_HABITAT_AIR_GLSL.match(/vec4 habitatCloudBillows\([^)]*\)\{([\s\S]+?)return textureLod/)?.[1];
  assert.ok(billows);
  const mipCode=[...billows.matchAll(/float (bandwidth|lod)=([^;]+);/g)].map(([,name,value])=>`let ${name}=${value};`).join('');
  const constants=name=>Number(RING_HABITAT_AIR_GLSL.match(new RegExp(`const float ${name}=([\\d.]+);`))?.[1]);
  const lod=Function('footprint','rayFootprint','HABITAT_CLOUD_NOISE_PERIOD','HABITAT_CLOUD_NOISE_SIZE','max','log2',`${mipCode}return lod;`);
  const tilePeriod=constants('HABITAT_CLOUD_NOISE_PERIOD'),tileSize=constants('HABITAT_CLOUD_NOISE_SIZE');
  for(const pixel of [0,16,128,400,1000,10000]){
    const short=lod(pixel,1,tilePeriod,tileSize,Math.max,Math.log2),long=lod(pixel,100000,tilePeriod,tileSize,Math.max,Math.log2);
    assert.equal(short,long,'a long ray cell cannot erase transverse billows through an isotropic mip');
    assert.ok(Number.isFinite(short)&&short>=0);
  }
});
