import test from 'node:test';
import assert from 'node:assert/strict';
import {RING_HABITAT_AIR_GLSL,RING_HABITAT_ATMOSPHERE_GLSL} from '../../src/render/ring-habitat-atmosphere.js';

const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const smoothstep=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t);};
const mix=(a,b,t)=>a+(b-a)*t;

// Run the shader's actual scalar optical kernels. This checks finite numeric
// contracts and compositing, without claiming native GLSL/GPU acceptance.
const scalarKernels=new Map();
function kernel(name){
  if(scalarKernels.has(name))return scalarKernels.get(name);
  const match=RING_HABITAT_AIR_GLSL.match(new RegExp(`float ${name}\\(([^)]*)\\)\\{([^}]+)\\}`));
  assert.ok(match,name);
  const parameters=match[1].split(',').map(x=>x.trim().split(/\s+/).at(-1));
  const scope={min:Math.min,max:Math.max,exp:Math.exp,pow:Math.pow,sqrt:Math.sqrt,clamp,smoothstep,mix};
  for(const dependency of match[2].matchAll(/\b(habitat\w+)\(/g))scope[dependency[1]]=kernel(dependency[1]);
  const run=Function(...Object.keys(scope),`return function(${parameters.join(',')}){${match[2].replace(/\bfloat\b/g,'let')}}`)(...Object.values(scope));
  scalarKernels.set(name,run);
  return run;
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
  return (intervals,budget,index)=>run({xy:{x:intervals[0][0],y:intervals[0][1]},zw:{x:intervals[1]?.[0]??0,y:intervals[1]?.[1]??0}},intervals.length,budget,index);
}

function shaderInteger(name){
  const match=RING_HABITAT_AIR_GLSL.match(new RegExp(`const int ${name}=(\\d+);`));
  assert.ok(match,name);
  return Number(match[1]);
}

function actualCellBudget(intervals){
  const match=RING_HABITAT_ATMOSPHERE_GLSL.match(new RegExp(`habitatRayCell\\(${intervals},\\w+,([A-Z_]+),`));
  assert.ok(match,intervals);
  return shaderInteger(match[1]);
}

function densityShortcut(name){
  const match=RING_HABITAT_AIR_GLSL.match(new RegExp(`if\\((${name}[^\\n]*?)\\)return 0\\.;`));
  assert.ok(match,name);
  return Function('weather','low','footprint','cluster','rayFootprint','max',`return ${match[1]};`);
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

test('cloud filtering retains climate area coverage instead of thresholding the mean noise',()=>{
  const coverage=kernel('habitatCloudCoverageValues');
  for(const [low,high,mean] of [[.64,.73,.0368],[.67,.76,.0285],[.73,.82,.0157],[.60,.69,.0497]]){
    for(const broad of [0,.2,.5,.8,1])for(const middle of [0,.5,1])for(const fine of [0,.5,1]){
      for(const footprint of [0,120,400,1800,6500,100000]){
        const value=coverage(broad,middle,fine,footprint,0,low,high,mean);
        assert.ok(Number.isFinite(value)&&value>=0&&value<=1);
      }
      assert.ok(Math.abs(coverage(broad,middle,fine,100000,0,low,high,mean)-mean)<1e-14);
    }
    assert.equal(coverage(0,0,0,0,0,low,high,mean),0,'resolved clear sky remains clear');
    assert.equal(coverage(1,1,1,0,0,low,high,mean),1,'resolved thick clouds remain covered');
  }
});

test('a broad weather envelope cannot erase smaller clear openings between billows',()=>{
  const coverage=kernel('habitatCloudCoverageValues');
  assert.equal(coverage(1,0,0,0,0,.64,.73,.0368),0);
  assert.equal(coverage(1,1,1,0,0,.64,.73,.0368),1);
  assert.ok(coverage(1,.6,.2,0,0,.64,.73,.0368)<coverage(1,.6,.9,0,0,.64,.73,.0368));
  assert.equal(coverage(.5,1,1,0,0,.64,.73,.0368),0,'median weather remains an actually clear region');
  assert.equal(coverage(.5,1,1,0,100000,.64,.73,.0368),0,'a long ray cell cannot fill clear macro geography');
});

test('resolved-weather early exit preserves exactly-zero coverage and retains pixel-area mean transitions',()=>{
  const skip=densityShortcut('weather'),coverage=kernel('habitatCloudCoverageValues');
  for(const [low,high,mean] of [[.64,.73,.0368],[.67,.76,.0285],[.73,.82,.0157],[.60,.69,.0497]]){
    for(const weather of [0,low-1e-6,low,low+1e-6,1])
      for(const footprint of [0,1949.999999,1950,1950.000001,5000,100000])
        for(const rayFootprint of [0,600,2000,100000])
          for(const cluster of [0,.5,1])for(const fine of [0,.5,1]){
            if(skip(weather,low,footprint,cluster,rayFootprint,Math.max))
              assert.equal(coverage(weather,cluster,fine,footprint,rayFootprint,low,high,mean),0);
          }
    assert.equal(skip(low,low,1950,1,100000,Math.max),true);
    assert.equal(skip(low,low,1950.001,1,0,Math.max),false,'partial weather mean is retained immediately above the resolved boundary');
    assert.ok(coverage(low,0,0,1950.001,0,low,high,mean)>0);
    assert.equal(skip(0,low,100000,0,0,Math.max),false,'unresolved weather keeps its nonzero area mean');
  }
});

test('cluster early exit cannot remove ray-averaged or antialiased billow coverage',()=>{
  const skip=densityShortcut('cluster'),coverage=kernel('habitatCloudCoverageValues');
  for(const weather of [0,.65,.9,1])for(const footprint of [0,120,400,540,540.000001,1000,6500])
    for(const rayFootprint of [0,400,540,540.000001,1000,100000])
      for(const cluster of [0,.5,.52,.520001,1])for(const fine of [0,.5,1]){
        if(skip(weather,.64,footprint,cluster,rayFootprint,Math.max))
          assert.equal(coverage(weather,cluster,fine,footprint,rayFootprint,.64,.73,.0368),0);
      }
  assert.equal(skip(1,.64,0,.52,540,Math.max),true);
  assert.equal(skip(1,.64,0,.52,540.001,Math.max),false);
  assert.equal(skip(1,.64,0,.5,2000,Math.max),false,'ray-mean coverage remains live');
  assert.ok(coverage(1,.5,0,0,2000,.64,.73,.0368)>0);
  assert.equal(skip(1,.64,100000,0,0,Math.max),false,'large-pixel weather mean remains live');
});

test('the physical scene-depth maximum cannot be extended by a farther ring floor',()=>{
  const expression=RING_HABITAT_ATMOSPHERE_GLSL.match(/\bmaximum=([^;]+);/)?.[1];
  assert.ok(expression);
  const clip=Function('maximum','solidDistance','min',`return ${expression};`);
  const radius=830000,ship=180/radius,floor=60000/radius;
  assert.equal(clip(ship,floor,Math.min),ship,'a foreground ship clips the entire column before the distant floor');
  assert.equal(clip(floor,ship,Math.min),ship,'a closer body solid also clips the column');
  assert.equal(clip(1e24,floor,Math.min),floor,'a clear scene still respects the physical body');
  const cell=rayCellKernel(),gauss=kernel('habitatGaussPoint');
  const budget=actualCellBudget('cloudIntervals');
  for(let i=0;i<budget;i++){
    const [lo,hi]=cell([[.5/radius,ship]],budget,i);
    for(const side of [-1,1])assert.ok(gauss(lo,hi,side)<ship,'no cloud quadrature point can run behind the clipped foreground');
  }
});

test('local weather and billows bend the finite cloud base and top above the fixed horizon camera',()=>{
  const profile=kernel('habitatCloudHeightProfile'),radius=830000,height=.005;
  const cameraAltitude=1800/radius,shipOffset=180/radius;
  for(const weather of [.64,.8,1])for(const cluster of [.52,.7,1]){
    const base=.58+(weather-.5)*.08+cluster*.06,top=base+.10+cluster*.18;
    assert.equal(profile(cameraAltitude,height,weather,cluster),0);
    assert.ok(height*base-cameraAltitude>shipOffset,'occupied cloud columns remain above the nearby ship');
    assert.ok(base>=.54&&top<=.96,'variable local bounds stay inside the conservative shell');
    assert.equal(profile(height*(base+top)*.5,height,weather,cluster),1);
    assert.ok(profile((base+1e-6)*height,height,weather,cluster)<1e-8,'soft lower cloud boundary');
    assert.ok(profile((top-1e-6)*height,height,weather,cluster)<1e-8,'soft upper cloud boundary');
    for(let i=0;i<=1000;i++){
      const value=profile(height*i/1000,height,weather,cluster);
      assert.ok(Number.isFinite(value)&&value>=0&&value<=1);
    }
  }
  assert.notEqual(profile(.84*height,height,.7,.55),profile(.84*height,height,.7,.95),'cloud tops are not the same radial cut everywhere');
});

test('analytic height filtering preserves the original profile mass, including overlapping AA ramps',()=>{
  const profile=kernel('habitatCloudHeightProfile'),average=kernel('habitatCloudHeightAverage');
  const height=.005;
  for(const weather of [.64,.8,1])for(const cluster of [0,.05,.13,.14,.52,.7,1]){
    const base=kernel('habitatCloudBase')(weather,cluster),top=kernel('habitatCloudTop')(base,cluster);
    for(const [a,b] of [[0,1],[base-.01,base+.06],[top-.09,top+.02],[.7,.70000002]]){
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

test('radial profile footprint includes the interior grazing minimum, not only cell endpoints',()=>{
  const minimum=kernel('habitatCloudRadialMinimum'),profile=kernel('habitatCloudHeightProfile'),average=kernel('habitatCloudHeightAverage');
  const radius=.9955,half=.02,near=minimum(radius,0,0,1,half),far=Math.hypot(radius,half);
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

test('cloud light quadrature retains near-lobe self-shadow when its outer probe is clear',()=>{
  const mean=kernel('habitatCloudLightMean'),extinction=kernel('habitatCloudExtinction'),opacity=kernel('habitatOpticalOpacity');
  // Left Gauss-Radau nodes 0 and 2/3 integrate quadratic columns exactly.
  for(const power of [0,1,2]){
    const value=mean(0**power,(2/3)**power);
    assert.ok(Math.abs(value-1/(power+1))<1e-14);
  }
  assert.equal(mean(.7,.7),.7,'constant occupied columns retain their optical thickness');
  assert.equal(mean(0,0),0);
  const local=.8,outer=0,height=.005,path=height*.3;
  const transmission=1-opacity(extinction(mean(local,outer),height),path);
  assert.ok(transmission<.8,'a clear outer probe cannot give a dense near lobe full direct sunlight');
  for(const a of [0,.1,.5,1])for(const b of [0,.1,.5,1]){
    assert.ok(mean(a,b)>=Math.min(a,b)&&mean(a,b)<=Math.max(a,b));
  }
});

test('mixed clear air and cloud transmission has no independent coplanar sheet',()=>{
  const opacity=kernel('habitatOpticalOpacity'),cloudExtinction=kernel('habitatCloudExtinction');
  const air=.1*.17/.005,cloud=cloudExtinction(.4,.005),path=.002;
  const mixedTransmission=1-opacity(air+cloud,path);
  const independentTransmission=(1-opacity(air,path))*(1-opacity(cloud,path));
  assert.ok(Math.abs(mixedTransmission-independentTransmission)<1e-14);
  assert.equal(opacity(air+cloudExtinction(0,.005),path),opacity(air,path));
});

test('all configured Gauss cloud samples stay in exact cloud intervals and resolve curved local profiles',()=>{
  const cell=rayCellKernel(),gauss=kernel('habitatGaussPoint');
  const budget=actualCellBudget('cloudIntervals'),airBudget=actualCellBudget('intervals');
  const events=RING_HABITAT_ATMOSPHERE_GLSL.match(/for\(int event=0;event<([A-Z_]+);/)?.[1];
  assert.ok(events);
  assert.equal(budget%2,0,'two radial segments receive complete integer sample budgets');
  assert.equal(airBudget%2,0);
  assert.ok(shaderInteger(events)>=airBudget+budget+2,'merge budget covers both streams and the two cloud entries');
  for(const intervals of [[[20,21]],[[20,21],[80,82]]]){
    let covered=0;
    for(let i=0;i<budget;i++){
      const [lo,hi]=cell(intervals,budget,i);
      for(const side of [-1,1]){
        const point=gauss(lo,hi,side);
        assert.ok(intervals.some(([a,b])=>lo>=a&&hi<=b&&point>a&&point<b));
      }
      covered+=hi-lo;
    }
    assert.ok(Math.abs(covered-intervals.reduce((sum,[a,b])=>sum+b-a,0))<1e-13);
    assert.equal(cell(intervals,budget,budget),null);
  }
  const profile=kernel('habitatCloudHeightProfile'),intervals=[[20,21]];
  const value=t=>profile(.54+.42*(t-20),1,.8,.7);
  let old=0,focused=0,reference=0;
  for(let i=0;i<16;i++)old+=value((i+.5)*100/16)*100/16;
  for(let i=0;i<budget;i++){const [a,b]=cell(intervals,budget,i);focused+=(value(gauss(a,b,-1))+value(gauss(a,b,1)))*.5*(b-a);}
  for(let i=0;i<10000;i++)reference+=value(20+(i+.5)/10000)/10000;
  assert.equal(old,0,'sixteen samples spread over clear air can miss the entire cloud');
  assert.ok(Math.abs(focused-reference)<.003,'focused cloud quadrature resolves the same finite volume');
});

test('cloud pixel footprint is independent of integration-cell length',()=>{
  const expression=RING_HABITAT_ATMOSPHERE_GLSL.match(/float footprint=([^;]+);/)?.[1];
  assert.ok(expression);
  const footprint=Function('t','uPixelAngle','uBodyRadius','stepSize',`return ${expression};`);
  const a=footprint(.5,.0015,830000,.0001),b=footprint(.5,.0015,830000,.1);
  assert.equal(a,622.5);
  assert.equal(a,b,'long cells do not turn a narrow resolved pixel into mean cloud density');
  const coverage=kernel('habitatCloudCoverageValues');
  assert.equal(coverage(0,0,0,a,0,.64,.73,.0368),0,'resolved clear macro geography remains clear');
});
