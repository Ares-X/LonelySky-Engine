import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createRingHabitatVegetation} from '../../src/render/ring-habitat-vegetation.js';
import {createRingHabitat,RING_HABITAT_ECOLOGY} from '../../src/ring-habitat.js';
import {cosmicRingParts} from '../../src/cosmic-bodies.js';
import {createMeshTerrainWorkspace,meshTerrainDistance} from '../../src/mesh-terrain.js';

const options={radius:900000,halfWidth:.022,thickness:.0005,phase:1.3,broken:false,theme:'silver-dust',seed:'habitat-vegetation-fixture'};
const parts=cosmicRingParts(options),habitat=createRingHabitat({...options,parts});
const frame=[1,0,0,0,1,0,0,0,1],inner=parts[0].innerRadius;
function fixture(){
  const group=createRingHabitatVegetation(),camera=new THREE.PerspectiveCamera(65,1.6,.5,220000);
  const body={id:'habitat-vegetation-fixture',kind:'ring',radius:options.radius,phase:options.phase,theme:options.theme,
    frame,light:[.4,.8,.2],center:[0,0,0],shape:{type:'compound',parts,terrainGroups:habitat.terrainGroups},
    habitat:{climate:habitat.climate,ecology:habitat.ecology}};
  let selected=false;
  for(const patch of habitat.terrainGroups){
    for(let i=0;i<patch.topGrid.columns*patch.topGrid.rows;i++){
      const v=patch.vertices[i],x=v[0]+patch.center[0],y=v[1]+patch.center[1],z=v[2]+patch.center[2],r=Math.hypot(x,z);
      const h=inner-r,n=patch.normals[i];
      if(h>100&&h<500&&-(n[0]*x+n[2]*z)/r>.94){
        // Camera is 120 units above a genuine low mountain shoulder.
        body.center[0]=-x*(1-120/r);body.center[1]=-y;body.center[2]=-z*(1-120/r);selected=true;break;
      }
    }
    if(selected)break;
  }
  assert.ok(selected,'fixture has an eligible real terrain shoulder');
  const update=()=>group.userData.update({body,camera,viewportHeight:1000,pixelRatio:1});
  return {group,body,camera,update};
}

test('near-field allocation is lazy and roots lie on actual retained top triangles above the sea',()=>{
  const {group,body,update}=fixture();
  assert.equal(group.children.length,0);
  try{
    update();assert.equal(group.children.length,1);assert.ok(group.visible);
    const geometry=group.children[0].geometry,roots=geometry.attributes.iRoot.array;
    assert.ok(geometry.instanceCount>40&&geometry.instanceCount<=4096);
    const work=createMeshTerrainWorkspace(),out={point:[0,0,0],normal:[0,0,0]};
    let worst=0;
    // Independent physical mesh distance query: no renderer sampling helpers.
    for(let i=0;i<geometry.instanceCount;i+=Math.max(1,Math.floor(geometry.instanceCount/120))){
      const x=roots[i*3],y=roots[i*3+1],z=roots[i*3+2];let nearest=Infinity,face=-1,owner=null;
      for(const patch of body.shape.terrainGroups){
        if(Math.hypot(x-patch.center[0],y-patch.center[1],z-patch.center[2])>patch.radius+1)continue;
        assert.notEqual(meshTerrainDistance(patch,x,y,z,out,work),false);
        const distance=Math.sqrt(work.closest.squared);
        if(distance<nearest){nearest=distance;face=work.closest.face;owner=patch;}
      }
      worst=Math.max(worst,nearest);assert.ok(nearest<.08,'float32 root remains on the real mesh');
      assert.ok(face>=0&&face<2*(owner.topGrid.columns-1)*(owner.topGrid.rows-1),'root is on a real top triangle');
      assert.ok(inner-Math.hypot(x,z)>19.9);assert.ok(inner-Math.hypot(x,z)<body.habitat.ecology.forestCeiling+.1);
      assert.ok(geometry.attributes.iShape.array[i*4]>=20&&geometry.attributes.iShape.array[i*4]<=40);
    }
    assert.ok(worst>0,'test includes the real GPU float32 conversion boundary');
  }finally{group.userData.dispose();}
});

test('decorative trunk and irregular crowns are closed, outward, finite and bounded below 200 triangles',()=>{
  const {group,update}=fixture();
  try{
    update();const g=group.children[0].geometry,p=g.attributes.position,n=g.attributes.normal,parts=g.attributes.treePart;
    assert.equal(p.count%3,0);assert.ok(p.count/3<=200);
    const edges=new Map(),a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3(),ab=new THREE.Vector3(),ac=new THREE.Vector3(),cross=new THREE.Vector3();
    const faceVolumes=new Float64Array(p.count/3),parents=Array.from({length:p.count/3},(_,i)=>i);
    const owner=i=>{while(parents[i]!==i)i=parents[i];return i;};
    let volume=0,maxY=-Infinity,minY=Infinity,maxRadius=0,trunk=0,crown=0;
    for(let i=0;i<p.count;i+=3){
      a.fromBufferAttribute(p,i);b.fromBufferAttribute(p,i+1);c.fromBufferAttribute(p,i+2);
      cross.crossVectors(ab.subVectors(b,a),ac.subVectors(c,a));
      assert.ok(cross.length()>1e-8,'no degenerate triangle');
      const faceNormal=cross.clone().normalize(),signedVolume=a.dot(new THREE.Vector3().crossVectors(b,c))/6;
      volume+=signedVolume;faceVolumes[i/3]=signedVolume;
      const vertices=[a,b,c];
      for(let j=0;j<3;j++){
        const vertex=vertices[j],normal=new THREE.Vector3().fromBufferAttribute(n,i+j);
        assert.ok(Number.isFinite(vertex.x+vertex.y+vertex.z));assert.ok(Math.abs(normal.length()-1)<1e-6);
        assert.ok(faceNormal.dot(normal)>1-1e-6,'stored normal matches the actual triangle winding');
        minY=Math.min(minY,vertex.y);maxY=Math.max(maxY,vertex.y);maxRadius=Math.max(maxRadius,Math.hypot(vertex.x,vertex.z));
        const from=vertex.toArray().join(','),to=vertices[(j+1)%3].toArray().join(','),forward=from<to;
        const key=forward?`${from}/${to}`:`${to}/${from}`,edge=edges.get(key)??[0,0,[]];
        edge[0]++;edge[1]+=forward?1:-1;edge[2].push(i/3);edges.set(key,edge);
      }
      if(parts.getX(i)===0)trunk++;else crown++;
    }
    for(const [count,direction,faces] of edges.values()){
      assert.equal(count,2,'each decorative component has a closed surface');assert.equal(direction,0,'shared edges have opposite winding');
      parents[owner(faces[0])]=owner(faces[1]);
    }
    const volumes=new Map();
    for(let i=0;i<faceVolumes.length;i++){const component=owner(i);volumes.set(component,(volumes.get(component)??0)+faceVolumes[i]);}
    assert.ok(volumes.size>1);for(const signedVolume of volumes.values())assert.ok(signedVolume>0,'every closed decorative component winds outward');
    assert.ok(volume>0);assert.ok(trunk>0&&crown>trunk);assert.equal(minY,0);assert.equal(maxY,1);
    assert.ok(maxRadius<.20,'widest branch remains inside the existing near-field/fade envelope');
    assert.equal(g.attributes.iRoot.array.length,4096*3);assert.equal(g.attributes.iShape.array.length,4096*4);
    // Geometry is built once; neither camera updates nor tile rebuilds replace it.
    const vertices=g.attributes.position.array;update();assert.equal(g.attributes.position.array,vertices);
  }finally{group.userData.dispose();}
});

test('warm updates change camera uniforms without uploading stable world-fixed instances',()=>{
  const {group,body,camera,update}=fixture();
  try{
    update();const mesh=group.children[0],g=mesh.geometry,u=mesh.material.uniforms;
    const roots=g.attributes.iRoot,normal=g.attributes.iGroundNormal,shape=g.attributes.iShape;
    const versions=[roots.version,normal.version,shape.version],count=g.instanceCount,rebuilds=group.userData.stats.rebuilds;
    camera.rotation.y=.7;camera.position.set(200000,300000,-400000);
    group.userData.update({body,camera,viewportHeight:2000,pixelRatio:2});
    assert.deepEqual([roots.version,normal.version,shape.version],versions);assert.equal(g.instanceCount,count);
    assert.equal(group.userData.stats.rebuilds,rebuilds);
    assert.equal(u.uPixelAngle.value,2/(camera.projectionMatrix.elements[5]*4000));
    const expected=new THREE.Matrix3().setFromMatrix4(camera.matrixWorldInverse);
    assert.deepEqual(u.uViewRotation.value.elements,expected.elements);
    assert.deepEqual(u.uBodyCenter.value.toArray(),body.center,'camera translation is not applied twice');
  }finally{group.userData.dispose();}
});

test('tile changes use fixed capacity and revisiting the same world seed restores exact tree bytes',()=>{
  const {group,body,update}=fixture();
  try{
    update();const mesh=group.children[0],g=mesh.geometry,roots=g.attributes.iRoot.array,shapes=g.attributes.iShape.array;
    const count=g.instanceCount,first=roots.slice(0,count*3),firstShapes=shapes.slice(0,count*4),center=body.center.slice();
    for(let i=1;i<=24;i++){
      body.center[1]=center[1]+i*480;update();
      assert.equal(group.children.length,1);assert.equal(group.children[0],mesh);assert.equal(mesh.geometry,g);
      assert.equal(g.attributes.iRoot.array,roots);assert.equal(g.attributes.iShape.array,shapes);
      assert.equal(roots.length,4096*3);assert.ok(g.instanceCount<=4096);
    }
    body.center[1]=center[1];update();
    assert.equal(g.instanceCount,count);assert.deepEqual(roots.slice(0,count*3),first);assert.deepEqual(shapes.slice(0,count*4),firstShapes);
  }finally{group.userData.dispose();}
});

test('trees added or removed at a tile boundary already have zero distance coverage',()=>{
  const {group,body,update}=fixture();
  const snapshot=()=>{
    const g=group.children[0].geometry,roots=g.attributes.iRoot.array,result=new Map();
    for(let i=0;i<g.instanceCount;i++){
      const p=Array.from(roots.subarray(i*3,i*3+3));result.set(p.join(','),p);
    }
    return result;
  };
  try{
    const cameraY=-body.center[1],boundary=(Math.floor(cameraY/480)+1)*480;
    const radius=Math.hypot(body.center[0],body.center[2]),columns=Math.round(Math.PI*2*inner/48);
    const cameraColumn=(Math.atan2(-body.center[2],-body.center[0])/(Math.PI*2)+.5)*columns;
    const angleBoundary=(Math.floor(cameraColumn/10)+1)*10/columns*Math.PI*2-Math.PI;
    // Cross both axes at once: the worst tile-corner camera offset, rather
    // than the easier midpoint of an edge. Physical travel is only millimetres.
    const beforeAngle=angleBoundary-.001/inner,afterAngle=angleBoundary+.001/inner;
    body.center[0]=-radius*Math.cos(beforeAngle);body.center[2]=-radius*Math.sin(beforeAngle);
    body.center[1]=-boundary+.001;update();
    const before=snapshot(),oldCenter=body.center.slice(),fade=group.children[0].material.uniforms.uFadeRange.value;
    body.center[0]=-radius*Math.cos(afterAngle);body.center[2]=-radius*Math.sin(afterAngle);
    body.center[1]=-boundary-.001;update();
    const after=snapshot(),newCenter=body.center.slice();let changes=0;
    const coverage=(p,c)=>{
      const distance=Math.hypot(p[0]+c[0],p[1]+c[1],p[2]+c[2]);
      const t=Math.max(0,Math.min(1,(distance-fade.x)/(fade.y-fade.x)));
      return 1-t*t*(3-2*t);
    };
    for(const [key,p] of before)if(!after.has(key)){
      changes++;assert.equal(coverage(p,oldCenter),0,'removed tree was already invisible before crossing');
      assert.equal(coverage(p,newCenter),0,'removed tree is outside the visible distance after crossing');
    }
    for(const [key,p] of after)if(!before.has(key)){
      changes++;assert.equal(coverage(p,oldCenter),0,'new tree was outside visible distance before crossing');
      assert.equal(coverage(p,newCenter),0,'new tree remains invisible when its instance is added');
    }
    assert.ok(changes>20,'the test actually replaces trees at the generation boundary');
  }finally{group.userData.dispose();}
});

test('slot/theme changes consume authoritative ecology and clear stale trees on other bodies or departure',()=>{
  const {group,body,camera,update}=fixture();
  try{
    update();const mesh=group.children[0],g=mesh.geometry,originalCount=g.instanceCount;
    body.theme='old-gold';body.habitat={climate:2,ecology:RING_HABITAT_ECOLOGY[2]};update();
    assert.ok(g.instanceCount<originalCount,'producer arid density has fewer trees');
    assert.equal(mesh.material.uniforms.uFoliage.value.r,.10);
    group.userData.update({body:{...body,kind:'gas-giant'},camera,viewportHeight:1000});
    assert.equal(group.visible,false);assert.equal(g.instanceCount,0);assert.equal(group.children.length,1);
    update();assert.ok(g.instanceCount>0);
    const cx=body.center[0],cz=body.center[2],r=Math.hypot(cx,cz);
    body.center[0]*=(r-5000)/r;body.center[2]*=(r-5000)/r;update();
    assert.equal(group.visible,false);assert.equal(g.instanceCount,0);
  }finally{group.userData.dispose();}
});

test('dispose releases its geometry/material exactly once and leaves borrowed terrain intact',()=>{
  const {group,body,update}=fixture();update();
  const mesh=group.children[0];let geometries=0,materials=0;
  mesh.geometry.addEventListener('dispose',()=>geometries++);mesh.material.addEventListener('dispose',()=>materials++);
  const borrowed=body.shape.terrainGroups;
  group.userData.dispose();group.userData.dispose();update();
  assert.equal(geometries,1);assert.equal(materials,1);assert.equal(group.visible,false);assert.equal(group.children.length,0);
  assert.equal(body.shape.terrainGroups,borrowed);assert.ok(Object.isFrozen(borrowed));assert.ok(borrowed[0].vertices.length>0);
  const empty=createRingHabitatVegetation();empty.userData.dispose();empty.userData.dispose();assert.equal(empty.children.length,0);
});
