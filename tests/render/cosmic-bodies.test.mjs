import {RING_HABITAT_ECOLOGY} from '../../src/ring-habitat.js';
import {buildTerrainMesh} from '../../src/mesh-terrain.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createCosmicBodies } from '../../src/render/cosmic-bodies.js';
import {cosmicRingParts} from '../../src/cosmic-bodies.js';
import {createRingSurfaceLattice} from '../../src/ring-surface-lattice.js';

const frame = [1, 0, 0, 0, 1, 0, 0, 0, 1];
function fixture(kind = 'ring') {
  const body = { id: 'physical-fixture', kind, radius: 1000000, halfWidth: .02, thickness: .0005, phase: .3,
    center: [2000000, 30000, -4000000], frame, light: [.5, .4, -.8], tint: [.5, .58, .64],
    shape: kind === 'ring' ? { type: 'compound', parts: [
      { type: 'annular-sector-slab', innerRadius: 999100, outerRadius: 1000700, minY: -22000, maxY: 21000, gapCenter: .42, gapHalfAngle: .27 },
      { type: 'annular-sector-slab', innerRadius: 998600, outerRadius: 1000900, minY: 21000, maxY: 24000, gapCenter: .48, gapHalfAngle: .31 },
    ] } : { type: 'sphere', radius: 1000000 } };
  const camera = new THREE.PerspectiveCamera(55, 1.7, .5, 220000);
  camera.position.set(1300, -100, 12000);camera.lookAt(1200000, 80000, -1000000);camera.updateMatrixWorld();
  const group = createCosmicBodies();
  return { group, body, camera, update: () => group.userData.update({ body, camera, viewportHeight: 720, pixelRatio: 1.25 }) };
}

test('physical solids carry the catalogue bounds and every independent breach into the shader', () => {
  const { group, body, update } = fixture();
  try {
    body.visibility=0;update();assert.ok(group.children.every(child=>!child.visible),'a first invisible query must not expose uninitialized surfaces');
    delete body.visibility;update();
    const u = group.children[0].material.uniforms;
    assert.equal(u.uSectionCount.value, 2);
    assert.deepEqual(u.uSections.value[0].toArray(), [.9991, 1.0007, -.022, .021]);
    assert.deepEqual(u.uGaps.value[0].toArray(), [.42, .27]);
    assert.deepEqual(u.uSections.value[1].toArray(), [.9986, 1.0009, .021, .024]);
    assert.deepEqual(u.uGaps.value[1].toArray(), [.48, .31]);
    body.shape.parts[0].gapHalfAngle = .12;
    body.shape.parts[0].minY = -40000;
    update();
    assert.equal(u.uGaps.value[0].y, .12, 'no renderer-local rule replaces a changed gap');
    assert.equal(u.uSections.value[0].z, -.04);
    assert.equal(group.children[1].visible, false);
  } finally { group.userData.dispose(); }
});

test('the physical ray remains correct after camera rotation, floating-origin movement and viewport changes', () => {
  const { group, body, camera, update } = fixture('dark-world');
  try {
    update();
    const u = group.children[0].material.uniforms;
    const centreUniform = u.uBodyCenter.value, cameraUniform = u.uCameraRotation.value, sections = u.uSections.value;
    const direction = new THREE.Vector3(0, 0, 1).applyMatrix4(u.uInverseProjection.value).normalize().applyMatrix3(u.uCameraRotation.value);
    const expected = camera.getWorldDirection(new THREE.Vector3());
    assert.ok(direction.distanceTo(expected) < 1e-12);
    assert.ok(direction.clone().applyMatrix3(u.uViewRotation.value).distanceTo(new THREE.Vector3(0, 0, -1)) < 1e-12);
    const oldSize = u.uPixelAngle.value;
    camera.position.addScalar(9000000);camera.lookAt(0, 0, 0);body.center[0] -= 9000000;
    group.userData.update({ body, camera, viewportHeight: 1440, pixelRatio: 1.25 });
    assert.equal(u.uPixelAngle.value, oldSize / 2);
    assert.equal(u.uBodyCenter.value.x, -7);
    assert.equal(u.uBodyCenter.value, centreUniform);
    assert.equal(u.uCameraRotation.value, cameraUniform);
    assert.equal(u.uSections.value, sections, 'stable update workspaces');
    assert.equal(group.children[0].frustumCulled, false, 'physical 4M distance is never clipped as a small proxy mesh');
  } finally { group.userData.dispose(); }
});

test('opaque bodies and translucent rings have separate depth ownership and switch without stale geometry', () => {
  const { group, body, camera, update } = fixture('gas-giant');
  try {
    body.ringed = true;update();
    const [solid, overlay] = group.children;
    assert.equal(solid.material.depthWrite, true);
    assert.equal(solid.material.transparent, false);
    assert.equal(overlay.material.depthWrite, false);
    assert.equal(overlay.material.depthTest, true);
    assert.equal(overlay.material.transparent, true);
    assert.equal(overlay.visible, true);
    body.kind = 'stellar-giant';body.ringed = false;body.prominences = [{ axis: [0, 1, 0], radii: [.06, .1] }];update();
    assert.equal(overlay.visible, true);
    assert.deepEqual(solid.material.uniforms.uPlasmaAxes.value[0].toArray(), [0, 1, 0]);
    body.prominences = [];update();
    assert.equal(overlay.visible, false);
    assert.deepEqual(solid.material.uniforms.uPlasmaAxes.value[0].toArray(), [0, 0, 0]);
    group.userData.update({ body: null, camera, viewportHeight: 720 });
    assert.equal(group.visible, false);
  } finally { group.userData.dispose(); }
});

test('a fixed-range multi-body query keeps simultaneous solids and reuses slots when the query changes', () => {
  const { group, body } = fixture('dark-world');
  const camera = new THREE.PerspectiveCamera(55, 1.7, .5, 220000);
  const second = { ...body, id: 'second', center: [2000000, 0, -4000000] };
  const behind = { ...body, id: 'behind', center: [0, 0, 4000000] };
  body.center = [0, 0, -4000000];
  try {
    group.userData.update({ bodies: [body, second, behind], camera, viewportHeight: 720 });
    assert.equal(group.children.length, 6);
    assert.equal(group.children[0].visible, true);assert.equal(group.children[2].visible, true);
    assert.equal(group.children[4].visible, false, 'physical support is wholly behind the near plane');
    assert.equal(group.children[0].geometry, group.children[4].geometry);
    const slot = group.children[2], material = slot.material;
    const bounds = material.uniforms.uScreenBounds.value;
    for (let i = 0; i < 160; i++) {
      const y = 1 - (i + .5) / 80, angle = i * 2.399963229728653;
      const point = new THREE.Vector3(Math.sqrt(1 - y * y) * Math.cos(angle), y, Math.sqrt(1 - y * y) * Math.sin(angle));
      point.multiplyScalar(second.radius).add(new THREE.Vector3().fromArray(second.center)).project(camera);
      if (point.x >= -1 && point.x <= 1 && point.y >= -1 && point.y <= 1)
        assert.ok(point.x >= bounds.x && point.x <= bounds.z && point.y >= bounds.y && point.y <= bounds.w, 'projected solid fits its conservative screen quad');
    }
    group.userData.update({ bodies: [second], camera, viewportHeight: 720 });
    assert.equal(group.children[2], slot);assert.equal(slot.material, material);
    assert.equal(slot.visible, false);assert.equal(group.children[4].visible, false);
    group.userData.update({ bodies: [], camera, viewportHeight: 720 });
    assert.equal(group.visible, false);
  } finally { group.userData.dispose(); }
});

test('far partial visibility blends without owning depth and shares physical transparent ordering with overlays', () => {
  const { group, body } = fixture('gas-giant');
  const camera = new THREE.PerspectiveCamera(55, 1.7, .5, 220000);
  body.center = [0, 0, -28000000];body.ringed = true;body.visibility = .5;
  const near = { ...body, center: [0, 0, -4000000], visibility: 1 };
  try {
    group.userData.update({ bodies: [near, body], camera, viewportHeight: 720 });
    const [nearSurface, nearOverlay, farSurface, farOverlay] = group.children;
    assert.equal(nearSurface.material.transparent, false);assert.equal(nearSurface.material.depthWrite, true);
    assert.equal(farSurface.material.transparent, true);assert.equal(farSurface.material.depthWrite, false);
    assert.equal(farSurface.material.uniforms.uVisibility.value, .5);
    assert.equal(farSurface.renderOrder, farOverlay.renderOrder);
    assert.ok(farSurface.renderOrder < nearOverlay.renderOrder, 'far surface and overlay draw before the near overlay');
    body.visibility = 0;
    group.userData.update({ bodies: [body], camera, viewportHeight: 720 });
    assert.equal(nearSurface.visible, false);assert.equal(nearOverlay.visible, false);
    body.visibility = 1;
    group.userData.update({ bodies: [body], camera, viewportHeight: 720 });
    assert.equal(nearSurface.material.transparent, false);assert.equal(nearSurface.material.depthWrite, true);
    assert.equal(nearSurface.material.uniforms.uVisibility.value, 1);
  } finally { group.userData.dispose(); }
});

test('dispose releases each owned GPU resource once and retains borrowed texture ownership', () => {
  const texture = new THREE.Texture(), group = createCosmicBodies({ surfaceTexture: texture, cloudTexture: texture, stellarTexture: texture });
  let textures = 0, geometries = 0, materials = 0, metadataTextures = 0;
  texture.addEventListener('dispose', () => textures++);
  group.children[0].geometry.addEventListener('dispose', () => geometries++);
  const metadata = group.children[0].material.uniforms.uRingLattices.value;
  metadata.addEventListener('dispose', () => metadataTextures++);
  assert.equal(group.children[1].material.uniforms.uRingLattices.value, metadata);
  assert.equal(group.children[0].children[0].material.uniforms.uRingLattices.value, metadata);
  for (const mesh of group.children) mesh.material.addEventListener('dispose', () => materials++);
  group.children[0].children[0].material.addEventListener('dispose',()=>materials++);
  group.userData.dispose();group.userData.dispose();
  assert.equal(geometries, 1);assert.equal(materials, 3);assert.equal(textures, 0);assert.equal(metadataTextures, 1);
  assert.equal(group.children.length, 0);assert.equal(group.visible, false);
  group.userData.update({ body: {}, camera: null });
  assert.equal(group.visible, false, 'late updates cannot revive a disposed surface');
  texture.dispose();
});

test('ring metadata preserves CPU admitted columns when the rounded gap would admit an extra plate', () => {
  const { group, body, update } = fixture();
  Object.assign(body, { radius: 624409.496, halfWidth: .022913999999999997, thickness: .0006649399999999995, phase: 2.4406114 });
  // Recorded real support at the float32 admission boundary, independent
  // of later ring-shell additions.
  const recorded={type:'annular-sector-slab',innerRadius:624741.6518802162,outerRadius:626998.0975350233,
    minY:-14522.334979214156,maxY:14522.334979214156,gapCenter:10.687292115673205,gapHalfAngle:3.132029518005667};
  recorded.surfaceLattice=createRingSurfaceLattice(recorded,{seed:0xffffff,depth:64});
  body.shape.parts=[recorded];
  try {
    update();
    const texture = group.children[0].material.uniforms.uRingLattices.value, data = texture.image.data;
    assert.equal(texture.image.width, 64);assert.equal(texture.image.height, 1);
    assert.equal(texture.type, THREE.FloatType);assert.equal(texture.format, THREE.RGBAFormat);
    assert.equal(texture.minFilter, THREE.NearestFilter);assert.equal(texture.magFilter, THREE.NearestFilter);
    assert.equal(texture.generateMipmaps, false);assert.ok(data instanceof Float32Array);
    const lattice = body.shape.parts[0].surfaceLattice, offset = 0;
    const roundedTau = Math.fround(Math.PI * 2), roundedStep = Math.fround(roundedTau / lattice.columns);
    const roundedLast = Math.floor(Math.fround(Math.fround(roundedTau - Math.fround(lattice.gapHalfAngle)) / roundedStep)) - 1;
    assert.equal(lattice.lastColumn, 657);assert.equal(roundedLast, 658, 'the original gap-based decision really differs after upload');
    const counts = data[offset], columns = Math.floor(counts / 128), rows = counts - columns * 128;
    const admitted = data[offset + 2], first = Math.floor(admitted / 4096), last = admitted - first * 4096;
    assert.equal(columns, lattice.columns);assert.equal(rows, lattice.rows);
    assert.equal(data[offset + 1], lattice.seed);
    assert.equal(first, lattice.firstColumn);assert.equal(last, lattice.lastColumn);
    const version = texture.version, buffer = data.buffer;
    update();update();
    assert.equal(texture.version, version, 'unchanged metadata does not trigger another GPU upload');
    assert.equal(texture.image.data.buffer, buffer);
  } finally { group.userData.dispose(); }
});

test('tiered metadata retains exact zero and maximum seeds without reducing the row range', () => {
  const {group,body,update}=fixture();
  try{
    for(const seed of [0,0xffffff]){
      const part=body.shape.parts[0];
      part.surfaceLattice=createRingSurfaceLattice(part,{seed,depth:80,rowPitch:500,tiered:true});
      update();
      const texture=group.children[0].material.uniforms.uRingLattices.value,data=texture.image.data;
      assert.equal(data[1],-seed-1);
      assert.equal(-data[1]-1,seed);
      assert.equal(data[0]%128,part.surfaceLattice.rows);
      const version=texture.version;
      update();assert.equal(texture.version,version);
    }
    const part=body.shape.parts[0];
    part.surfaceLattice=createRingSurfaceLattice(part,{seed:0xffffff,depth:80,rowPitch:500});
    update();assert.equal(group.children[0].material.uniforms.uRingLattices.value.image.data[1],0xffffff);
  }finally{group.userData.dispose();}
});

test('each raised section retains its own normalized depth in the stable metadata texture', () => {
  const { group, body, update } = fixture();
  body.shape.parts[0].surfaceLattice = createRingSurfaceLattice(body.shape.parts[0], { depth: 17, seed: 3 });
  body.shape.parts[1].surfaceLattice = createRingSurfaceLattice(body.shape.parts[1], { depth: 41, seed: 0xffffff });
  try {
    update();
    const texture = group.children[0].material.uniforms.uRingLattices.value, data = texture.image.data;
    assert.equal(data[3], Math.fround(17 / body.radius));assert.equal(data[7], Math.fround(41 / body.radius));
    assert.equal(data[5], 0xffffff, 'the maximum generated seed survives float32 upload exactly');
    const version = texture.version;
    body.radius *= 2;update();
    assert.equal(data[3], Math.fround(17 / body.radius));assert.equal(data[7], Math.fround(41 / body.radius));
    assert.equal(texture.version, version + 1);
    update();assert.equal(texture.version, version + 1);
  } finally { group.userData.dispose(); }
});

test('simultaneous body slots own distinct metadata and clear retired lattice cells on reuse', () => {
  const { group, body } = fixture();
  const camera = new THREE.PerspectiveCamera(55, 1.7, .5, 220000);
  const plainParts = body.shape.parts;
  body.center = [0, 0, -4000000];
  body.shape.parts=cosmicRingParts({...body,broken:false});
  const second = { ...body, center: [1000000, 0, -4000000], phase: 1.19 };
  second.shape = { type: 'compound', parts: cosmicRingParts({ ...second, broken: true }) };
  let firstDisposals = 0, secondDisposals = 0;
  try {
    group.userData.update({ bodies: [body, second], camera, viewportHeight: 720 });
    const firstUniforms = group.children[0].material.uniforms, secondUniforms = group.children[2].material.uniforms;
    const firstTexture = firstUniforms.uRingLattices.value, secondTexture = secondUniforms.uRingLattices.value;
    firstTexture.addEventListener('dispose', () => firstDisposals++);
    secondTexture.addEventListener('dispose', () => secondDisposals++);
    assert.notEqual(firstTexture, secondTexture);assert.notEqual(firstTexture.image.data, secondTexture.image.data);
    assert.equal(firstTexture.image.data[1], -body.shape.parts[0].surfaceLattice.seed-1);
    assert.equal(secondTexture.image.data[1], -second.shape.parts[0].surfaceLattice.seed-1);
    const secondBytes = secondTexture.image.data.slice(), secondVersion = secondTexture.version;
    const plain = { ...body, kind: 'dark-world', center: [0, 0, -4000000], shape: { type: 'sphere', radius: body.radius } };
    group.userData.update({ body: plain, camera, viewportHeight: 720 });
    assert.equal(firstUniforms.uSectionCount.value, 0);
    assert.ok(firstTexture.image.data.every(value => value === 0), 'sphere slot reuse retires every previous lattice cell');
    assert.deepEqual(secondTexture.image.data, secondBytes);assert.equal(secondTexture.version, secondVersion);
    const clearedVersion = firstTexture.version;
    group.userData.update({ body: plain, camera, viewportHeight: 720 });
    assert.equal(firstTexture.version, clearedVersion);
    group.userData.update({ body: second, camera, viewportHeight: 720 });
    assert.equal(firstUniforms.uRingLattices.value, firstTexture);
    assert.equal(firstTexture.image.data[1], -second.shape.parts[0].surfaceLattice.seed-1);
    const plainRing = { ...body, shape: { type: 'compound', parts: plainParts } };
    group.userData.update({ body: plainRing, camera, viewportHeight: 720 });
    assert.equal(firstUniforms.uSectionCount.value, 2);
    assert.ok(firstTexture.image.data.every(value => value === 0), 'unplated compound reuse clears active and retired sections');
    const plainVersion = firstTexture.version;
    group.userData.update({ body: plainRing, camera, viewportHeight: 720 });
    assert.equal(firstTexture.version, plainVersion);
  } finally { group.userData.dispose(); }
  assert.equal(firstDisposals, 1);assert.equal(secondDisposals, 1);
});

test('habitat primitives share their frame and finite metadata with the surface and air, and retire on slot reuse',()=>{
  const {group,body,camera,update}=fixture();
  const groups=[buildTerrainMesh({center:[900000,0,0],radius:2000,
    vertices:[[-1000,-1000,-1000],[1000,-1000,-1000],[1000,1000,-1000],[-1000,1000,-1000],[-1000,-1000,1000],[1000,-1000,1000],[1000,1000,1000],[-1000,1000,1000]],
    normals:[[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]].map(v=>v.map(x=>x/Math.sqrt(3))),
    faces:[[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[3,7,6],[3,6,2],[0,4,7],[0,7,3],[1,2,6],[1,6,5]]})];
  body.shape.parts=cosmicRingParts({...body,broken:false});body.shape.terrainGroups=groups;body.habitat={climate:1,ecology:RING_HABITAT_ECOLOGY[1]};
  let disposals=0;
  try{
    update();const solid=group.children[0],air=solid.children[0],u=solid.material.uniforms,texture=u.uHabitatTerrain.value;
    texture.addEventListener('dispose',()=>disposals++);
    assert.equal(u.uHabitatGroupCount.value,1);assert.equal(u.uHabitatClimate.value,1);assert.deepEqual(u.uHabitatEcology.value.toArray(),[750,1100,.42]);
    assert.equal(air.visible,true);assert.ok(air.renderOrder>0,'local air composites after transparent background stars');assert.equal(air.material.uniforms.uHabitatTerrain,u.uHabitatTerrain);
    const depth=new THREE.DepthTexture(1600,1000);let depthDisposals=0;
    depth.addEventListener('dispose',()=>depthDisposals++);
    air.userData.setSceneDepth(depth,1600,1000,{near:.5,far:220000});
    assert.equal(u.uSceneDepth.value,depth);assert.equal(u.uHasSceneDepth.value,1);
    assert.deepEqual(u.uDepthResolution.value.toArray(),[1600,1000]);
    air.userData.setSceneDepth(null);
    assert.equal(u.uSceneDepth.value,null);assert.equal(u.uHasSceneDepth.value,0);
    assert.equal(depthDisposals,0,'opaque depth is borrowed from the shared pass');depth.dispose();
    assert.equal(texture.image.data[0],Math.fround(.9));
    const version=texture.version,storage=texture.image.data;
    update();assert.equal(texture.version,version);assert.equal(texture.image.data,storage);
    group.userData.update({body:null,camera,viewportHeight:720});
    assert.equal(disposals,1);assert.equal(u.uHabitatTerrain.value.image.data.byteLength,16);
    const empty=u.uHabitatTerrain.value;
    group.userData.update({body:null,camera,viewportHeight:720});assert.equal(u.uHabitatTerrain.value,empty,'retired warm slots allocate nothing');
    update();assert.notEqual(u.uHabitatTerrain.value,texture);assert.equal(u.uHabitatGroupCount.value,1);

    body.kind='dark-world';body.shape={type:'sphere',radius:body.radius};body.habitat=null;update();
    assert.equal(u.uHabitatGroupCount.value,0);assert.equal(u.uHabitatClimate.value,0);assert.equal(air.visible,false);
    assert.notEqual(u.uHabitatTerrain.value,texture);assert.equal(u.uHabitatTerrain.value.image.data.byteLength,16,'retired terrain releases its large allocation');
  }finally{group.userData.dispose();}
  assert.equal(disposals,1);
});

test('gas optical depth belongs to its own transparent pass independently of planetary rings',()=>{
  const {group,body,camera,update}=fixture('gas-giant');
  try{
    body.ringed=false;const shape=structuredClone(body.shape);update();
    const solid=group.children[0],ring=group.children[1],air=solid.children[0];
    assert.equal(air.visible,true);assert.equal(ring.visible,false);
    assert.notEqual(air.material,ring.material);
    assert.equal(air.material.uniforms,solid.material.uniforms,'the same body frame and radius own every layer');
    assert.equal(air.material.depthWrite,false);assert.equal(air.material.depthTest,true);
    assert.deepEqual(body.shape,shape,'an optical column does not inflate the solid');
    body.ringed=true;update();assert.equal(ring.visible,true);assert.equal(air.visible,true);
    body.kind='dark-world';update();assert.equal(air.visible,false);
    group.userData.update({body:null,camera,viewportHeight:720});assert.equal(group.visible,false);
  }finally{group.userData.dispose();}
});

test('raised structures upload every slab and conservative ray supports enclose the curved sidewalls', () => {
  const {group,body,update}=fixture();
  body.shape.parts=cosmicRingParts({radius:body.radius,halfWidth:body.halfWidth,thickness:body.thickness,phase:body.phase,broken:false});
  try {
    update();
    const u=group.children[0].material.uniforms;
    assert.equal(u.uSectionCount.value,body.shape.parts.length);
    assert.ok(u.uSections.value.length>=body.shape.parts.length);
    for(let i=0;i<body.shape.parts.length;i++){
      const p=body.shape.parts[i],support=u.uSectionSupports.value[i];
      assert.deepEqual(u.uSections.value[i].toArray(),[p.innerRadius,p.outerRadius,p.minY,p.maxY].map(n=>n/body.radius));
      const center=p.gapCenter+Math.PI,half=Math.PI-p.gapHalfAngle;
      for(const radius of [p.innerRadius,p.surfaceLattice?.outerRadius??p.outerRadius])for(const y of [p.minY,p.maxY])for(let j=0;j<=32;j++){
        const angle=center-half+half*2*j/32;
        const distance=Math.hypot(radius*Math.cos(angle)/body.radius-support.x,y/body.radius-support.y,radius*Math.sin(angle)/body.radius-support.z);
        assert.ok(distance<=support.w+1e-12,`part ${i} physical surface must not be culled`);
      }
    }
    const sections=u.uSections.value,supports=u.uSectionSupports.value;
    update();assert.equal(u.uSections.value,sections);assert.equal(u.uSectionSupports.value,supports);
  }finally{group.userData.dispose();}
});
