import { CELL_SIZE, MAX_SECTOR, decodeCell, encodeCell, wrapCell as wrap } from './coordinates.js';
import { createBodyStateSampler } from './orbits.js';
import { createSolidWorkspace, solidDistance, sweepSolid, SolidQueryFailure } from './solid-geometry.js';

export const COLLISION_CACHE_LIMIT = 128;
const SKIN = 1e-5;
const EPSILON = 1e-8;
const MAX_SWEEP_EVENTS = 64;
const MAX_RECOVERY_STEPS = 64;
const PIECE_LENGTH = CELL_SIZE / 4;
const MAX_TIME_STEP = 1 / 120;
const MAX_TIME_STEPS = 64;
const length = v => Math.hypot(v[0], v[1], v[2]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const subtract = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
function copyVector(out, value) {
  for (let axis = 0; axis < 3; axis++) out[axis] = value[axis];
  return out;
}
function createMoveResult() {
  return { position: [0, 0, 0], velocity: [0, 0, 0], contact: null, distance: 0, corrected: false };
}
function writeMoveResult(out, position, velocity, contact, distance, corrected, failure) {
  copyVector(out.position, position); copyVector(out.velocity, velocity);
  out.contact = contact; out.distance = distance; out.corrected = corrected;
  if (failure) out.failure = failure;
  else if ('failure' in out) delete out.failure;
  return out;
}
// Detached element trees for provider caches and public contact snapshots.
const copyOrbit = orbit => orbit.parentOrbit ? {...orbit, parentOrbit:{...orbit.parentOrbit}} : {...orbit};
const distanceTo = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const vector = v => Array.isArray(v) && v.length === 3
  && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);

class RecoveryFailure extends RangeError {
  constructor(message, code) { super(message); this.code = code; }
}

/** Default exclusion envelope around a sphere, in caller-defined world units. */
export function safeRadius(type, radius) {
  if (type === 'asteroid') return radius;
  if (type === 'black-hole') return radius * 3 + 100;
  if (type === 'star') return radius * 1.6 + 80;
  return radius + Math.max(40, radius * .025);
}

/** Additive solid geometry may widen a body's envelope, never shrink it. */
export function bodyCollisionRadius(body, type = 'planet') {
  const override = body.collisionClearance;
  return Math.max(safeRadius(type, body.radius), Number.isFinite(override) && override > 0 ? override : 0);
}

function removeInward(vector, normal) {
  const inward = dot(vector, normal);
  return inward < 0 ? vector.map((n, i) => n - normal[i] * inward) : vector;
}

function constrained(vector, normals) {
  const normal = normals[normals.length-1];
  let result = removeInward(vector, normal);
  for (let i = 0; i < normals.length - 1; i += 1) {
    const other = normals[i];
    if (dot(result, other) >= -EPSILON) continue;
    // At two simultaneous contacts, slide along their common tangent. This
    // retains edge motion while preventing alternating sphere corrections.
    const edge = [normal[1] * other[2] - normal[2] * other[1],
      normal[2] * other[0] - normal[0] * other[2], normal[0] * other[1] - normal[1] * other[0]];
    const squared = dot(edge, edge);
    result = squared > EPSILON ? edge.map(n => n * dot(vector, edge) / squared) : [0, 0, 0];
    if (normals.some(n => dot(result, n) < -EPSILON)) return [0, 0, 0];
  }
  return result;
}

// Closest feasible motion in the intersection of contact half-spaces. In
// three dimensions a projection has at most three independent active planes;
// enumerating those candidates avoids order-dependent alternating corrections.
function constrainedSurfaces(motion, contacts, scale, surfaceFor) {
  const planes = contacts.map(contact => ({ normal: contact.normal,
    floor: dot(surfaceFor(contact), contact.normal) * scale }));
  const tolerance = 32 * Number.EPSILON * Math.max(1, length(motion), ...planes.map(plane => Math.abs(plane.floor)));
  const feasible = candidate => planes.every(({ normal, floor }) => dot(candidate, normal) >= floor - tolerance);
  if (feasible(motion)) return motion;
  let best = null, least = Infinity;
  function consider(candidate) {
    if (!candidate.every(Number.isFinite) || !feasible(candidate)) return;
    const difference = length(subtract(candidate, motion));
    if (difference < least) { best = candidate; least = difference; }
  }
  for (let i = 0; i < planes.length; i++) {
    const a = planes[i], da = a.floor - dot(a.normal, motion);
    consider(motion.map((n, axis) => n + a.normal[axis] * da));
    for (let j = 0; j < i; j++) {
      const b = planes[j], db = b.floor - dot(b.normal, motion);
      const cosine = dot(a.normal, b.normal), determinant = 1 - cosine * cosine;
      if (determinant > 1e-12) {
        const alpha = (da - cosine * db) / determinant, beta = (db - cosine * da) / determinant;
        consider(motion.map((n, axis) => n + alpha * a.normal[axis] + beta * b.normal[axis]));
      }
      for (let k = 0; k < j; k++) {
        const c = planes[k];
        const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const bc = cross(b.normal, c.normal), ca = cross(c.normal, a.normal), ab = cross(a.normal, b.normal);
        const volume = dot(a.normal, bc);
        if (Math.abs(volume) > 1e-12) consider(bc.map((n, axis) =>
          (n * a.floor + ca[axis] * b.floor + ab[axis] * c.floor) / volume));
      }
    }
  }
  return best;
}

/** Continuous point sweeps against static or orbiting sphere envelopes. */
export function createCollisionWorld({ world, sector = world && (index => world.sector(index)),
  solidProvider = world?.collisionSolidsInBounds ? ((index,bounds,workspace)=>world.collisionSolidsInBounds(index,bounds,workspace))
    : world?.solidsInBounds && ((index, bounds, workspace) => world.solidsInBounds(index, bounds, workspace)),
  bodyProvider = world?.bodiesInBounds && ((index, bounds) => world.bodiesInBounds(index, bounds)),
  shipRadius = 8, solidSweepBudget = 32768 } = {}) {
  if (typeof sector !== 'function') throw new TypeError('A sector sphere provider is required');
  function setShipRadius(radius) {
    if (!Number.isFinite(radius) || radius < 0) throw new RangeError('shipRadius must be finite and nonnegative');
    if (Object.is(radius, shipRadius)) return;
    shipRadius = radius;
    // Asteroid and macro sphere clearances both depend on the hull.
    macroCache.clear(); neighborhoodIndex = null; sources = [];
  }
  if (!Number.isInteger(solidSweepBudget) || solidSweepBudget < 1) throw new RangeError('solidSweepBudget must be a positive integer');
  if (!Number.isFinite(shipRadius) || shipRadius < 0) throw new RangeError('shipRadius must be finite and nonnegative');
  let solidQueryWorkspace,disposed=false;
  const queryProgress={position:[0,0,0],velocity:[0,0,0],distance:0,timeSeconds:0,verified:false};
  function rememberQuerySafe(position,velocity,distance,timeSeconds){copyVector(queryProgress.position,position);copyVector(queryProgress.velocity,velocity);queryProgress.distance=distance;queryProgress.timeSeconds=timeSeconds;queryProgress.verified=true;}
  let solidWork = createSolidWorkspace();
  const solidBounds = { min: [0, 0, 0], max: [0, 0, 0] };
  const solidDistanceOut = { distance: 0, normal: [0, 0, 0], feature: '', part: -1 };
  const solidOptions = { maxIterations: solidSweepBudget }, zeroSurface = [0, 0, 0];
  function solids(index, start, end = start) {
    if (!solidProvider) return null;
    if(solidQueryWorkspace===undefined)solidQueryWorkspace=world?.createSolidQueryWorkspace?.();
    for (let axis = 0; axis < 3; axis++) {
      solidBounds.min[axis] = Math.min(start[axis], end[axis]) - shipRadius;
      solidBounds.max[axis] = Math.max(start[axis], end[axis]) + shipRadius;
    }
    return solidProvider(index, solidBounds, solidQueryWorkspace);
  }
  function solidContact(solid, result) {
    return { ...solid, type: 'solid', position: [...solid.position], frame:solid.frame?solid.frame.slice():undefined, velocity: [0, 0, 0],
      normal: [...result.normal], feature: result.feature, part: result.part,
      contactKey: `${solid.id}:${result.part}:${result.feature}` };
  }
  function publicContact(contact) {
    if (!contact?.shape) return contact;
    // Shape/frame are trusted provider storage used by the active solver, not
    // mutable data handed to a caller through a contact snapshot.
    const { shape, frame, localPosition, localFrame, ...snapshot } = contact;
    return snapshot;
  }
  // Instance-owned synchronous solver scratch; published vectors never alias it.
  const solidRecoveryDirection = [0, 0, 0];
  const recoveryLocal = [0, 0, 0], travelVelocity = [0, 0, 0], remainingMotion = [0, 0, 0];
  const stepMotion = [0, 0, 0], traveledMotion = [0, 0, 0], moveLocal = [0, 0, 0];
  const movingContacts = [], staticNormals = [], staticDirection = [0, 0, 0];
  const safeMove = createMoveResult(), recoveredMove = createMoveResult();
  const curveEndpoint = [0, 0, 0], solidSweepEnd = [0, 0, 0], staticContactKeys = [];
  function constrainCurvedContact(contact, position, motion) {
    if (contact.feature !== 'inner' && contact.feature !== 'inner-top' && contact.feature !== 'inner-bottom') return;
    // A tangent line immediately enters a concave inner wall. Solve this
    // contact's finite-step normal displacement before re-sweeping the whole
    // candidate chord against both providers. Tangential displacement remains
    // unchanged; this is a contact constraint, not an assigned orbital path.
    for (let iteration = 0; iteration < 4; iteration++) {
      for (let axis = 0; axis < 3; axis++) curveEndpoint[axis] = position[axis] + motion[axis];
      const sample = solidDistance(contact, curveEndpoint, solidDistanceOut, solidWork);
      if (sample.part !== contact.part || sample.feature !== contact.feature || sample.distance >= shipRadius) return;
      const alignment = dot(sample.normal, contact.normal);
      if (alignment <= EPSILON) return;
      const correction = (shipRadius + SKIN - sample.distance) / alignment;
      for (let axis = 0; axis < 3; axis++) motion[axis] += contact.normal[axis] * correction;
    }
  }
  function solidFailure(position, velocity, contact, distance, code, timeSeconds) {
    return { position, velocity, contact: publicContact(contact), distance, corrected: true,
      failure: { code, message: code === 'solid-root-precision' ? 'Solid collision could not establish a precise safe contact' : 'Solid collision work budget exhausted; motion stopped at a verified safe pose',
        cause: new RangeError(code), timeSeconds, failedTimeSeconds: timeSeconds, safeAtStart: true, contacts: [] } };
  }
  const cache = new Map(), macroCache = new Map();let sampledSources = new WeakMap();
  const bodyBounds = { min: [0, 0, 0], max: [0, 0, 0] };
  let neighborhoodIndex = null, sources = [], revision = world?.revision;
  let sampledNeighborhood = null, sampledMargins = [], neighborhoodMoving = false, centeredFrame;
  const newState = () => ({ position: [0, 0, 0], velocity: [0, 0, 0], acceleration: [0, 0, 0] });
  function refresh() {
    if (revision === world?.revision) return;
    revision = world?.revision; cache.clear(); macroCache.clear(); neighborhoodIndex = null; sources = [];
  }
  function descriptors(index) {
    if (cache.has(index)) return cache.get(index);
    const bodies = sector(index).map(body => {
      const descriptor = { id: body.id, name: body.name,
        type: body.type ?? 'planet', sectorIndex: index, radius: body.radius,
        clearance: bodyCollisionRadius(body, body.type), position: [...body.position],
        ...(body.orbit == null ? {} : { orbit: copyOrbit(body.orbit) }) };
      return { body: descriptor, sample: createBodyStateSampler(descriptor) };
    });
    cache.set(index, bodies);
    if (cache.size > COLLISION_CACHE_LIMIT) cache.delete(cache.keys().next().value);
    return bodies;
  }
  // The provider returns every full-orbit envelope intersecting this whole
  // cell plus a maximum spatial chord. Anchors may be arbitrarily far away;
  // discovery does not grow the legacy 27-cell scan or depend on render LOD.
  function macroDescriptors(index) {
    if (macroCache.has(index)) return macroCache.get(index);
    const extent = CELL_SIZE / 2 + PIECE_LENGTH + shipRadius;
    for (let axis = 0; axis < 3; axis++) {
      bodyBounds.min[axis] = -extent; bodyBounds.max[axis] = extent;
    }
    const bodies = [], ids = new Set();
    for (const body of bodyProvider(index, bodyBounds)) {
      if (typeof body.id !== 'string' || !body.id.length) throw new TypeError('Collision bounds bodies require a stable string id');
      if (!(body.radius > 0) || !Number.isFinite(body.radius)) throw new RangeError('Collision bounds bodies require a positive finite radius');
      if (ids.has(body.id)) continue;
      ids.add(body.id);
      // Ordinary spheres supply their existing exclusion shell. Bare physical
      // spheres (including moons and belt rocks) expand by the active hull.
      const owner = body.sectorIndex === undefined ? index : body.sectorIndex;
      if (!Number.isSafeInteger(owner) || owner < 0 || owner > MAX_SECTOR) throw new RangeError('Bounds source sectorIndex is outside the address space');
      const clearance = body.collisionClearance ?? body.radius + shipRadius;
      if (!Number.isFinite(clearance) || clearance < body.radius) throw new RangeError('Collision bounds clearance must contain the sphere');
      const descriptor = { id: body.id, name: body.name, type: body.type ?? 'planet', sectorIndex: owner,
        radius: body.radius, clearance, position: [...body.position],
        ...(body.orbit == null ? {} : { orbit: copyOrbit(body.orbit) }) };
      bodies.push({ body: descriptor, sample: createBodyStateSampler(descriptor) });
    }
    macroCache.set(index, bodies);
    if (macroCache.size > COLLISION_CACHE_LIMIT) macroCache.delete(macroCache.keys().next().value);
    return bodies;
  }
  function neighborhood(index) {
    refresh();
    if (neighborhoodIndex !== index) {
      const origin = decodeCell(index);
      sources = []; neighborhoodMoving = false;
      const macro = bodyProvider ? macroDescriptors(index) : null;
      const macroIds = macro && new Set(macro.map(entry => entry.body.id));
      if (macro) for (const entry of macro) {
        sources.push({ ...entry, offset: [0, 0, 0],
          begin: newState(), finish: newState(), actual: newState(), chordVelocity: [0, 0, 0],
          chordTime: undefined, chordDuration: undefined, chordTimeScale: undefined });
        if (entry.body.orbit) neighborhoodMoving = true;
      }
      for (let x = -1; x <= 1; x += 1) for (let y = -1; y <= 1; y += 1) for (let z = -1; z <= 1; z += 1) {
        const cellIndex = encodeCell({ x: wrap(origin.x + x), y: wrap(origin.y + y), z: wrap(origin.z + z) });
        for (const entry of descriptors(cellIndex)) {
          if (macroIds?.has(entry.body.id)) continue;
          const body = entry.body.type === 'asteroid'
            ? { ...entry.body, clearance: entry.body.clearance + shipRadius }
            : entry.body;
          sources.push({ body, sample: entry.sample, offset: [x * CELL_SIZE, y * CELL_SIZE, z * CELL_SIZE],
            begin: newState(), finish: newState(), actual: newState(), chordVelocity: [0, 0, 0],
            chordTime: undefined, chordDuration: undefined, chordTimeScale: undefined });
          if (entry.body.orbit) neighborhoodMoving = true;
        }
      }
      neighborhoodIndex = index;
    }
    return sources;
  }
  function validateTimeScale(timeScale) {
    if (!Number.isFinite(timeScale) || timeScale < 0 || timeScale > 1) throw new RangeError('timeScale must be finite and in [0, 1]');
  }
  // Orbit samples differentiate with respect to phase seconds. Collision
  // constraints use the ship's physical seconds, including a frozen phase.
  function sampleAt(source, timeSeconds, out, timeScale) {
    const state = source.sample(timeSeconds, out);
    if (timeScale !== 1) {
      const squared = timeScale * timeScale;
      for (let axis = 0; axis < 3; axis++) {
        state.velocity[axis] = timeScale === 0 ? 0 : state.velocity[axis] * timeScale;
        state.acceleration[axis] = timeScale === 0 ? 0 : state.acceleration[axis] * squared;
      }
      state.accelerationBound *= squared;
    }
    return state;
  }
  function sampled(index, timeSeconds, marginSpan = 0, timeScale = 1) {
    const entries = neighborhood(index);
    if (sampledNeighborhood !== entries) {
      sampledNeighborhood = entries; sampledMargins = [];
    }
    let slot;
    for (let i = 0; i < sampledMargins.length; i++) {
      const candidate = sampledMargins[i];
      if (Object.is(candidate.marginSpan, marginSpan) && Object.is(candidate.timeScale, timeScale)) {
        if (!neighborhoodMoving || Object.is(candidate.timeSeconds, timeSeconds)) return candidate.bodies;
        slot = candidate; break;
      }
    }
    if (!slot) {
      if (sampledMargins.length === 2) slot = sampledMargins.shift();
      else {
        const bodies = [], states = [];
        for (const source of entries) {
          const sampledBody = { ...source.body, position: [0, 0, 0], velocity: [0, 0, 0], sweepMargin: 0 };
          bodies.push(sampledBody);
          states.push({ position: sampledBody.position, velocity: sampledBody.velocity, acceleration: [0, 0, 0] });
          sampledSources.set(sampledBody, source);
        }
        slot = { bodies, states };
      }
      sampledMargins.push(slot);
    }
    for (let i = 0; i < entries.length; i++) {
      const source = entries[i], state = sampleAt(source, timeSeconds, slot.states[i], timeScale), body = slot.bodies[i];
      const sweepMargin = marginSpan ? state.accelerationBound * marginSpan ** 2 / 8 : 0;
      if (!Number.isFinite(sweepMargin)) throw new RangeError('Collision curvature margin is not representable');
      for (let axis = 0; axis < 3; axis++) body.position[axis] += source.offset[axis];
      body.clearance = source.body.clearance + sweepMargin; body.sweepMargin = sweepMargin;
    }
    slot.timeSeconds = timeSeconds; slot.marginSpan = marginSpan; slot.timeScale = timeScale;
    return slot.bodies;
  }
  function chord(source, timeSeconds, duration, timeScale) {
    if (Object.is(source.chordTime, timeSeconds) && Object.is(source.chordDuration, duration) && Object.is(source.chordTimeScale, timeScale)) return;
    sampleAt(source, timeSeconds, source.begin, timeScale);
    sampleAt(source, timeSeconds + duration * timeScale, source.finish, timeScale);
    for (let i = 0; i < 3; i++) source.chordVelocity[i] = (source.finish.position[i] - source.begin.position[i]) / duration;
    source.chordTime = timeSeconds; source.chordDuration = duration; source.chordTimeScale = timeScale;
  }
  // Work in the caller's coordinate frame even while a long sweep crosses cells.
  function frame(index, position) {
    const x = Math.floor((position[0] + CELL_SIZE / 2) / CELL_SIZE);
    const y = Math.floor((position[1] + CELL_SIZE / 2) / CELL_SIZE);
    const z = Math.floor((position[2] + CELL_SIZE / 2) / CELL_SIZE);
    if (x === 0 && y === 0 && z === 0) {
      // The common same-cell path needs neither a Morton decode/encode nor a
      // new offset. Replace the frame only at a caller rebase; never mutate an
      // offset retained by recovery/contact calculations.
      if (!centeredFrame || centeredFrame.index !== index) centeredFrame = { index, offset: [0, 0, 0] };
      return centeredFrame;
    }
    const origin = decodeCell(index);
    const centered = encodeCell({ x: wrap(origin.x + x), y: wrap(origin.y + y), z: wrap(origin.z + z) });
    return { index: centered, offset: [x * CELL_SIZE, y * CELL_SIZE, z * CELL_SIZE] };
  }
  function nearby(index, position, timeSeconds = 0, marginSpan = 0, timeScale = 1) {
    const view = frame(index, position);
    view.bodies = sampled(view.index, timeSeconds, marginSpan, timeScale);
    return view;
  }
  const contactFor = (body, normal, offset) => ({ ...body,
    normal: [...normal], velocity: [...body.velocity],
    ...(body.orbit ? { orbit: copyOrbit(body.orbit) } : {}),
    position: body.position.map((n, i) => n + offset[i]) });

  function recoverSpheres(sectorIndex, initialPosition, initialVelocity, timeSeconds = 0, marginSpan = 0, timeScale = 1, out = createMoveResult()) {
    if (!Number.isFinite(timeSeconds)) throw new TypeError('timeSeconds must be finite');
    if (!vector(initialPosition) || !vector(initialVelocity)) throw new TypeError('Collision position and velocity must be finite three-dimensional vectors');
    const position = copyVector(out.position, initialPosition), velocity = copyVector(out.velocity, initialVelocity);
    const view = nearby(sectorIndex, position, timeSeconds, marginSpan, timeScale), local = recoveryLocal;
    for (let axis = 0; axis < 3; axis++) local[axis] = position[axis] - view.offset[axis];
    let inside = null, deepest = 0;
    for (let i = 0; i < view.bodies.length; i++) {
      const body = view.bodies[i];
      const x = local[0] - body.position[0], y = local[1] - body.position[1], z = local[2] - body.position[2];
      // Outside any axis of the sphere's box cannot overlap. Keep the exact
      // norm and deepest-first choice for every remaining sampled body.
      if (Math.abs(x) >= body.clearance || Math.abs(y) >= body.clearance || Math.abs(z) >= body.clearance) continue;
      const depth = body.clearance - Math.hypot(x, y, z);
      if (depth > Math.max(deepest, EPSILON)) { inside = body; deepest = depth; }
    }
    if (!inside) return writeMoveResult(out, position, velocity, null, 0, false);
    return recoverSphereOverlap(sectorIndex, position, velocity, view, local, inside, timeSeconds, marginSpan, timeScale, out);
  }
  // Keep overlap-only interval storage and its closure out of free-flight calls.
  function recoverSphereOverlap(sectorIndex, position, velocity, view, local, inside, timeSeconds, marginSpan, timeScale, out) {
    let direction = subtract(local, inside.position), magnitude = length(direction);
    if (magnitude < EPSILON) {
      // A saved pose at the exact center has no radial direction. Oppose its
      // incoming velocity; a stationary pose has a stable upward escape.
      magnitude = length(velocity);
      direction = magnitude > EPSILON ? velocity.map(n => -n / magnitude) : [0, 1, 0];
    } else direction = direction.map(n => n / magnitude);
    let exit = 0, finalBody = inside, finalOffset = view.offset;
    function extendExit(nextView) {
      const intervals = [], origin = subtract(position, nextView.offset);
      for (const body of nextView.bodies) {
        const relative = subtract(origin, body.position), along = dot(relative, direction);
        const radius = body.clearance + SKIN;
        const discriminant = along * along - dot(relative, relative) + radius * radius;
        if (discriminant < 0) continue;
        const root = Math.sqrt(discriminant), enter = -along - root, end = -along + root;
        if (end >= 0) intervals.push({ enter, exit: end, body });
      }
      intervals.sort((a, b) => a.enter - b.enter || a.exit - b.exit);
      // Retain the initial escape ray and extend its connected union as newly
      // reached cells reveal more overlaps. Never alternate radial corrections.
      for (const interval of intervals) {
        if (interval.enter > exit + EPSILON) break;
        if (interval.exit > exit) {
          exit = interval.exit; finalBody = interval.body; finalOffset = nextView.offset;
        }
      }
    }
    extendExit(view);
    let scanned = 0;
    for (let step = 0; scanned < exit && step < MAX_RECOVERY_STEPS; step += 1) {
      scanned = Math.min(exit, scanned + PIECE_LENGTH);
      const probe = position.map((n, i) => n + direction[i] * scanned);
      extendExit(nearby(sectorIndex, probe, timeSeconds, marginSpan, timeScale));
    }
    if (scanned < exit) throw new RecoveryFailure('No clear collision recovery pose within the scan limit', 'recovery-scan-limit');
    for (let i = 0; i < 3; i += 1) position[i] += direction[i] * (exit + SKIN);
    const finalView = nearby(sectorIndex, position, timeSeconds, marginSpan, timeScale), finalLocal = subtract(position, finalView.offset);
    if (finalView.bodies.some(body => body.clearance - distanceTo(finalLocal, body.position) > EPSILON)) {
      throw new RecoveryFailure('Collision recovery did not reach a clear pose', 'recovery-overlap-unresolved');
    }
    const relative = subtract(subtract(position, finalOffset), finalBody.position);
    const distance = length(relative), normal = relative.map(n => n / distance);
    return writeMoveResult(out, position, removeInward(subtract(velocity, finalBody.velocity), normal)
      .map((n, i) => n + finalBody.velocity[i]), contactFor(finalBody, normal, finalOffset), 0, true);
  }

  // Recovery is an explicit overlap correction, not free-flight integration.
  // Bisect a selected solid's current surface normal and the initial escape
  // axis: this avoids grazing a later surface without reversing progress along
  // the axis. Opposite normals have no bisector, so retain the escape axis.
  // Sphere exits stay analytic. Both providers verify the final pose; holes
  // and gaps keep their actual geometry.
  function recover(sectorIndex, initialPosition, initialVelocity, timeSeconds = 0, marginSpan = 0, timeScale = 1, out = createMoveResult()) {
    if (!solidProvider) return recoverSpheres(sectorIndex, initialPosition, initialVelocity, timeSeconds, marginSpan, timeScale, out);
    if (!vector(initialPosition) || !vector(initialVelocity)) throw new TypeError('Collision position and velocity must be finite three-dimensional vectors');
    if (!Number.isFinite(timeSeconds)) throw new TypeError('timeSeconds must be finite');
    const initialSolids = solids(sectorIndex, initialPosition);
    let overlap = null, depth = EPSILON, normal;
    for (const solid of initialSolids) {
      const sample = solidDistance(solid, initialPosition, solidDistanceOut, solidWork), penetration = shipRadius - sample.distance;
      if (penetration > depth) { overlap = solid; depth = penetration; normal = [...sample.normal]; }
    }
    const sphereSafe = recoverSpheres(sectorIndex, initialPosition, initialVelocity, timeSeconds, marginSpan, timeScale, out);
    if (!overlap) {
      const candidates = sphereSafe.corrected ? solids(sectorIndex, sphereSafe.position) : initialSolids;
      for (const solid of candidates) {
        const sample = solidDistance(solid, sphereSafe.position, solidDistanceOut, solidWork);
        if (shipRadius - sample.distance > EPSILON) {
          overlap = solid;
          normal = sphereSafe.corrected ? subtract(sphereSafe.position, initialPosition) : [...sample.normal];
          break;
        }
      }
      if (!overlap) return sphereSafe;
    }
    const magnitude = length(normal), direction = magnitude > EPSILON ? normal.map(n => n / magnitude) : [0, 1, 0];
    const position = [...initialPosition], velocity = [...initialVelocity];
    let contact = null;
    for (let step = 0; step < MAX_RECOVERY_STEPS; step++) {
      const view = nearby(sectorIndex, position, timeSeconds, marginSpan, timeScale), local = subtract(position, view.offset);
      let advance = 0;
      copyVector(solidRecoveryDirection, direction);
      for (const body of view.bodies) {
        const relative = subtract(local, body.position), distance = length(relative);
        if (body.clearance - distance <= EPSILON) continue;
        const along = dot(relative, direction), radius = body.clearance + SKIN;
        const exit = -along + Math.sqrt(along * along - dot(relative, relative) + radius * radius);
        if (exit > advance) {
          advance = exit;
          const exitNormal = relative.map((n, i) => (n + direction[i] * exit) / radius);
          contact = contactFor(body, exitNormal, view.offset);
        }
      }
      for (const solid of solids(sectorIndex, position)) {
        const sample = solidDistance(solid, position, solidDistanceOut, solidWork), penetration = shipRadius - sample.distance;
        if (penetration > EPSILON && penetration + SKIN > advance) {
          advance = penetration + SKIN; contact = solidContact(solid, sample);
          for (let axis = 0; axis < 3; axis++) solidRecoveryDirection[axis] = direction[axis] + sample.normal[axis];
          const magnitude = length(solidRecoveryDirection);
          if (magnitude > EPSILON) {
            for (let axis = 0; axis < 3; axis++) solidRecoveryDirection[axis] /= magnitude;
          } else copyVector(solidRecoveryDirection, direction);
        }
      }
      if (advance === 0) {
        if (!contact) throw new RecoveryFailure('Solid recovery has no connected exit', 'solid-recovery-no-exit');
        if (contact.shape) contact = solidContact(contact, solidDistance(contact, position, solidDistanceOut, solidWork));
        return writeMoveResult(out, position, removeInward(subtract(velocity, contact.velocity), contact.normal).map((n, i) => n + contact.velocity[i]), contact, 0, true);
      }
      for (let axis = 0; axis < 3; axis++) position[axis] += solidRecoveryDirection[axis] * advance;
      if (!position.every(Number.isFinite)) throw new RecoveryFailure('Solid recovery pose is not representable', 'solid-recovery-nonrepresentable');
    }
    throw new RecoveryFailure('No clear solid union recovery pose within the scan limit', 'solid-recovery-scan-limit');
  }

  function ensureSafe(sectorIndex, initialPosition, initialVelocity, timeSeconds = 0, timeScale = 1) {
    validateTimeScale(timeScale);
    const result = recover(sectorIndex, initialPosition, initialVelocity, timeSeconds, 0, timeScale);
    result.contact = publicContact(result.contact);
    return result;
  }

  function moveStatic(sectorIndex, timeSeconds, timeScale, safe, out,stopAtContact=false) {
    let position = copyVector(out.position, safe.position), velocity = copyVector(out.velocity, safe.velocity), contact = safe.contact;
    // Recovery is a pose correction, not a segment flown toward the old end.
    let remaining = remainingMotion, distance = 0, corrected = safe.corrected;
    const normals = staticNormals; normals.length = 0;
    staticContactKeys.length = 0;
    for (let event = 0; event < MAX_SWEEP_EVENTS; event += 1) {
      const total = length(remaining);
      if (total < EPSILON) break;
      const segmentLength = Math.min(total, PIECE_LENGTH), direction = staticDirection;
      for (let axis = 0; axis < 3; axis++) direction[axis] = remaining[axis] / total;
      const view = nearby(sectorIndex, position, timeSeconds, 0, timeScale), local = moveLocal;
      for (let axis = 0; axis < 3; axis++) local[axis] = position[axis] - view.offset[axis];
      let hit = null, first = segmentLength + EPSILON;
      for (const body of view.bodies) {
        const x = local[0] - body.position[0], y = local[1] - body.position[1], z = local[2] - body.position[2];
        const along = x * direction[0] + y * direction[1] + z * direction[2];
        if (along >= -EPSILON) continue;
        const radius = body.clearance;
        const discriminant = along * along - (x * x + y * y + z * z) + radius * radius;
        // Exact tangency is traversable. Only an entering intersection blocks.
        if (discriminant <= EPSILON) continue;
        const entry = -along - Math.sqrt(discriminant);
        if (entry >= -EPSILON && entry < first) { first = Math.max(0, entry); hit = body; }
      }
      let solidHit = null;
      if (solidProvider) {
        rememberQuerySafe(position,velocity,distance,timeSeconds);
        for (let axis = 0; axis < 3; axis++) solidSweepEnd[axis] = position[axis] + direction[axis] * segmentLength;
        for (const solid of solids(sectorIndex, position, solidSweepEnd)) {
          const sweep = sweepSolid(solid, position, solidSweepEnd, shipRadius, solidOptions, solidWork.result, solidWork);
          if (sweep.status === 'failed') return finishMove(out, solidFailure(position, velocity, contact, distance, sweep.reason, timeSeconds));
          if (sweep.status === 'hit' && sweep.fraction * segmentLength < first) {
            first = sweep.safeFraction * segmentLength; hit = null;
            solidHit = solidContact(solid, sweep);
          }
        }
      }
      const traveled = hit || solidHit ? first : segmentLength;
      for (let i = 0; i < 3; i += 1) {
        position[i] += direction[i] * traveled;
        remaining[i] -= direction[i] * traveled;
      }
      distance += traveled;
      if (!hit && !solidHit) continue;
      const relative = hit && subtract(subtract(position, view.offset), hit.position), magnitude = hit && length(relative);
      const normal = solidHit ? solidHit.normal : relative.map(n => n / magnitude);
      const prior = solidHit ? staticContactKeys.indexOf(solidHit.contactKey) : -1;
      if (prior < 0) { normals.push(normal); staticContactKeys.push(solidHit?.contactKey ?? null); }
      else normals[prior] = normal;
      remaining = constrained(remaining, normals);
      if (solidHit) constrainCurvedContact(solidHit, position, remaining);
      velocity = hit?.orbit && timeScale !== 0 ? removeInward(subtract(velocity, hit.velocity), normal)
        .map((n, i) => n + hit.velocity[i]) : constrained(velocity, normals);
      contact = solidHit ?? contactFor(hit, normal, view.offset); corrected = true;
      if(stopAtContact)return writeMoveResult(out,position,velocity,publicContact(contact),distance,true);
    }
    // The event bound also bounds exceptional caller-supplied long sweeps.
    // Unprocessed motion is discarded, never teleported past unchecked cells.
    if (length(remaining) >= EPSILON) {
      if (solidProvider) return finishMove(out, solidFailure(position, velocity, contact, distance, 'solid-sweep-event-limit', timeSeconds));
      corrected = true;
    }
    return writeMoveResult(out, position, velocity, publicContact(contact), distance, corrected);
  }
  function finishMove(out, result) {
    return writeMoveResult(out, result.position, result.velocity, result.contact, result.distance, result.corrected, result.failure);
  }
  function blockedMotion(safe, timeSeconds, failedTimeSeconds, code, message, contacts, cause = new RangeError(message)) {
    return { ...safe, corrected: true, distance: 0,
      failure: { code, message, cause, timeSeconds, failedTimeSeconds, safeAtStart: true,
        contacts: contacts.map(item => ({ id: item.source.body.id, sectorIndex: item.source.body.sectorIndex,
          normal: [...item.normal], surface: [...item.surface] })) } };
  }
  /**
   * timeSeconds is orbit phase at the interval's start; deltaTime is physical
   * ship time. Phase advances by physical elapsed * timeScale (0..1). Surface
   * velocity and curvature bounds use physical time derivatives. A zero scale
   * freezes bodies while preserving the ship's complete static CCD movement.
   * Curved paths use chords at <= 1/120 physical s;
   * a rigorous accelerationBound*h²/8 inflation contains the entire orbit arc.
   * A conservative recovery at each chord start avoids starting inside that
   * envelope. Contacts carry the ship using relative surface motion, so even
   * a stationary caller endpoint is swept against a moving body. Intervals
   * with moving sources above 64/120 s fail explicitly. Short same-cell static
   * sweeps use the static path and do not need temporal subdivision.
   */
  function move(sectorIndex, start, end, initialVelocity, options) {
    return moveInto(sectorIndex, start, end, initialVelocity, options, createMoveResult());
  }
  // Caller owns out; its vectors remain stable until that caller writes it again.
  // Contacts/failures are independent event snapshots, not solver workspace.
  function moveIntoUnchecked(sectorIndex, start, end, initialVelocity, { timeSeconds = 0, deltaTime = 0, timeScale = 1,stopAtContact=false } = {}, out) {
    if (!vector(end)) throw new TypeError('Collision endpoint must be a finite three-dimensional vector');
    if (!Number.isFinite(timeSeconds) || !Number.isFinite(deltaTime)) throw new TypeError('Collision times must be finite');
    validateTimeScale(timeScale);
    if (deltaTime < 0) throw new RangeError('deltaTime must be nonnegative');
    if (!Number.isFinite(timeSeconds + deltaTime * timeScale)) throw new RangeError('Collision end time must be finite');
    let safe;
    try { safe = recover(sectorIndex, start, initialVelocity, timeSeconds, 0, timeScale, safeMove);
      safe.contact = publicContact(safe.contact); }
    catch (cause) {
      if (!(cause instanceof RecoveryFailure)) throw cause;
      // No safe initial pose was found. Preserve the input without calling it
      // a recovered endpoint; the caller must stop time and choose a valid pose.
      return writeMoveResult(out, start, initialVelocity, null, 0, false,
        { code: cause.code, message: cause.message, cause, timeSeconds, failedTimeSeconds: timeSeconds,
          safeAtStart: false, contacts: [] });
    }
    rememberQuerySafe(safe.position,safe.velocity,0,timeSeconds);
    for (let axis = 0; axis < 3; axis++) remainingMotion[axis] = end[axis] - start[axis];
    if (!deltaTime || timeScale === 0) return moveStatic(sectorIndex, timeSeconds, timeScale, safe, out,stopAtContact);
    const reach = length(remainingMotion), view = frame(sectorIndex, safe.position);
    // Static contact only shortens the remaining motion. If its entire possible
    // travel ball stays in this cell and all 27 anchor cells are static, reuse
    // the established static sweep. Longer/cell-crossing sweeps keep checking
    // moving sources as their neighborhoods change.
    if (Math.abs(safe.position[0] - view.offset[0]) + reach < CELL_SIZE / 2
      && Math.abs(safe.position[1] - view.offset[1]) + reach < CELL_SIZE / 2
      && Math.abs(safe.position[2] - view.offset[2]) + reach < CELL_SIZE / 2 && !neighborhoodMoving) {
      return moveStatic(sectorIndex, timeSeconds, timeScale, safe, out,stopAtContact);
    }
    const steps = Math.ceil(deltaTime / MAX_TIME_STEP);
    if (steps > MAX_TIME_STEPS) throw new RangeError('Collision interval exceeds 64 time steps; subdivide the caller interval');
    let position = copyVector(out.position, safe.position), velocity = copyVector(out.velocity, safe.velocity), contact = safe.contact;
    let distance = 0, corrected = safe.corrected;
    const duration = deltaTime / steps;
    // A collision changes subsequent displacement; without one, honor the
    // caller endpoint even when it differs from velocity * deltaTime.
    for (let axis = 0; axis < 3; axis++) travelVelocity[axis] = remainingMotion[axis] / deltaTime;
    for (let step = 0; step < steps; step++) {
      const intervalStart = timeSeconds + step * duration * timeScale;
      let recovered;
      try { recovered = recover(sectorIndex, position, velocity, intervalStart, duration, timeScale, recoveredMove); }
      catch (cause) {
        if (!(cause instanceof RecoveryFailure)) throw cause;
        return finishMove(out, blockedMotion(safe, timeSeconds, intervalStart, cause.code, cause.message, [], cause));
      }
      copyVector(position, recovered.position); copyVector(velocity, recovered.velocity);
      if (recovered.corrected) {
        corrected = true; contact = recovered.contact;
        const inward = (travelVelocity[0] - contact.velocity[0]) * contact.normal[0]
          + (travelVelocity[1] - contact.velocity[1]) * contact.normal[1]
          + (travelVelocity[2] - contact.velocity[2]) * contact.normal[2];
        for (let axis = 0; axis < 3; axis++) {
          const relative = travelVelocity[axis] - contact.velocity[axis];
          travelVelocity[axis] = (inward < 0 ? relative - contact.normal[axis] * inward : relative) + contact.velocity[axis];
        }
      }
      const contacts = movingContacts; contacts.length = 0;
      let elapsed = 0, remaining = remainingMotion;
      for (let axis = 0; axis < 3; axis++) remaining[axis] = travelVelocity[axis] * duration;
      for (let event = 0; event < MAX_SWEEP_EVENTS && elapsed < duration; event++) {
        const span = duration - elapsed, now = intervalStart + elapsed * timeScale;
        const total = length(remaining);
        // Spatial subdivision preserves neighborhood/cell-crossing bounds.
        const fraction = total > PIECE_LENGTH ? PIECE_LENGTH / total : 1;
        const h = span * fraction, motion = stepMotion;
        for (let axis = 0; axis < 3; axis++) motion[axis] = remaining[axis] * fraction;
        const view = nearby(sectorIndex, position, now, 0, timeScale), local = moveLocal;
        for (let axis = 0; axis < 3; axis++) local[axis] = position[axis] - view.offset[axis];
        let hit = null, first = 1 + EPSILON;
        for (let i = 0; i < view.bodies.length; i++) {
          const body = view.bodies[i];
          const source = sampledSources.get(body);
          chord(source, intervalStart, duration, timeScale);
          const begin = source.begin, chordVelocity = source.chordVelocity;
          const cx = begin.position[0] + source.offset[0] + chordVelocity[0] * elapsed;
          const cy = begin.position[1] + source.offset[1] + chordVelocity[1] * elapsed;
          const cz = begin.position[2] + source.offset[2] + chordVelocity[2] * elapsed;
          const mx = chordVelocity[0] * h, my = chordVelocity[1] * h, mz = chordVelocity[2] * h;
          const rx = local[0] - cx, ry = local[1] - cy, rz = local[2] - cz;
          const sx = motion[0] - mx, sy = motion[1] - my, sz = motion[2] - mz;
          const squared = sx * sx + sy * sy + sz * sz, along = rx * sx + ry * sy + rz * sz;
          if (squared < EPSILON ** 2 || along >= -EPSILON) continue;
          const margin = begin.accelerationBound * duration ** 2 / 8;
          const radius = body.clearance + margin, relativeSquared = rx * rx + ry * ry + rz * rz;
          const discriminant = along * along - squared * (relativeSquared - radius * radius);
          if (discriminant <= EPSILON * squared) continue;
          const root = (-along - Math.sqrt(discriminant)) / squared;
          const entryFraction = relativeSquared <= radius * radius ? 0 : root;
          if (entryFraction >= -EPSILON && entryFraction < first) {
            first = Math.min(1, Math.max(0, entryFraction));
            hit = { body: { ...body, position: [cx, cy, cz] }, bodyMotion: [mx, my, mz], source };
          }
        }
        let solidHit = null, solidUsed = 1;
        if (solidProvider) {
          rememberQuerySafe(position,velocity,distance,now);
          for (let axis = 0; axis < 3; axis++) solidSweepEnd[axis] = position[axis] + motion[axis];
          for (const solid of solids(sectorIndex, position, solidSweepEnd)) {
            const sweep = sweepSolid(solid, position, solidSweepEnd, shipRadius, solidOptions, solidWork.result, solidWork);
            if (sweep.status === 'failed') return finishMove(out, blockedMotion(safe, timeSeconds, now, sweep.reason, 'Solid sweep could not establish a safe contact', contacts));
            if (sweep.status === 'hit' && sweep.fraction < first) {
              first = sweep.fraction; solidUsed = sweep.safeFraction; hit = null; solidHit = solidContact(solid, sweep);
            }
          }
        }
        const used = solidHit ? solidUsed : hit ? first : 1;
        const traveled = traveledMotion;
        for (let axis = 0; axis < 3; axis++) {
          traveled[axis] = motion[axis] * used;
          position[axis] += traveled[axis];
          remaining[axis] -= traveled[axis];
        }
        distance += length(traveled);
        elapsed += h * used;
        if (!hit && !solidHit) continue;
        const center = hit && hit.body.position.map((n, i) => n + hit.bodyMotion[i] * used);
        const relative = hit && subtract(subtract(position, view.offset), center), magnitude = hit && length(relative);
        const normal = solidHit ? solidHit.normal : relative.map(n => n / magnitude);
        const surface = solidHit ? zeroSurface : hit.bodyMotion.map(n => n / h);
        const timeLeft = duration - elapsed;
        const prior = contacts.findIndex(item => solidHit ? item.key === solidHit.contactKey : !item.key && item.source.body === hit.source.body
          && item.source.offset.every((n, i) => n === hit.source.offset[i]));
        const constraint = solidHit ? { normal, surface, source: { body: solidHit }, key: solidHit.contactKey } : { normal, surface, source: hit.source };
        if (prior < 0) contacts.push(constraint);
        else contacts[prior] = constraint;
        remaining = constrainedSurfaces(remaining, contacts, timeLeft, item => item.surface);
        if (!remaining) return finishMove(out, blockedMotion(safe, timeSeconds, intervalStart + elapsed * timeScale, 'infeasible-moving-contact',
          'Moving collision contact constraints have no feasible motion', contacts));
        if (solidHit) constrainCurvedContact(solidHit, position, remaining);
        const actualState = hit && sampleAt(hit.source, intervalStart + elapsed * timeScale, hit.source.actual, timeScale);
        velocity = constrainedSurfaces(velocity, contacts, 1,
          item => item.key ? zeroSurface : sampleAt(item.source, intervalStart + elapsed * timeScale, item.source.actual, timeScale).velocity);
        if (!velocity) return finishMove(out, blockedMotion(safe, timeSeconds, intervalStart + elapsed * timeScale, 'infeasible-moving-contact',
          'Moving collision contact constraints have no feasible velocity', contacts));
        contact = solidHit ?? contactFor({ ...hit.body, position: center, velocity: actualState.velocity }, normal, view.offset);
        corrected = true;
        if(stopAtContact)return writeMoveResult(out,position,velocity,publicContact(contact),distance,true);
        if (timeLeft > 0) for (let axis = 0; axis < 3; axis++) travelVelocity[axis] = remaining[axis] / timeLeft;
      }
      if (elapsed < duration - EPSILON) return finishMove(out, blockedMotion(safe, timeSeconds, intervalStart + elapsed * timeScale, 'moving-sweep-event-limit',
        'Moving collision sweep exceeded its event limit', contacts));
    }
    return writeMoveResult(out, position, velocity, publicContact(contact), distance, corrected);
  }
  function moveInto(sectorIndex,start,end,initialVelocity,options={},out){
    queryProgress.verified=false;
    try{return moveIntoUnchecked(sectorIndex,start,end,initialVelocity,options,out);}
    catch(cause){
      if(!(cause instanceof SolidQueryFailure))throw cause;
      const valid=queryProgress.verified;
      return writeMoveResult(out,valid?queryProgress.position:start,valid?queryProgress.velocity:initialVelocity,null,valid?queryProgress.distance:0,false,
        {code:cause.code,message:cause.message,cause,timeSeconds:options.timeSeconds??0,
          failedTimeSeconds:valid?queryProgress.timeSeconds:options.timeSeconds??0,safeAtStart:valid,contacts:[]});
    }
  }
  function disposedQuery(){throw new Error('Collision world disposed');}
  // A fully covered view handoff ends this query owner's borrowed lifetime.
  // The next real query acquires a new workspace; physical state is external.
  function releaseQueryResources(){
    if(disposed)throw new Error('Collision world disposed');
    try{if(solidQueryWorkspace!==undefined)world?.releaseSolidQueryWorkspace?.(solidQueryWorkspace);}
    finally{
      solidQueryWorkspace=undefined;cache.clear();macroCache.clear();sources.length=0;sampledMargins.length=0;
      sampledSources=new WeakMap();neighborhoodIndex=null;sampledNeighborhood=null;centeredFrame=undefined;revision=undefined;
      movingContacts.length=staticNormals.length=staticContactKeys.length=0;
      solidWork.sweepSolid=solidWork.pointMeshes=solidWork.pointFaces=null;
      safeMove.contact=recoveredMove.contact=null;delete safeMove.failure;delete recoveredMove.failure;
    }
  }
  function dispose(){
    if(disposed)return;disposed=true;
    try{if(solidQueryWorkspace!==undefined)world?.releaseSolidQueryWorkspace?.(solidQueryWorkspace);}
    finally{
      solidQueryWorkspace=undefined;solidWork=null;sampledSources=null;
      cache.clear();macroCache.clear();sources.length=0;sampledMargins.length=0;
      neighborhoodIndex=null;sampledNeighborhood=null;centeredFrame=undefined;revision=undefined;
      movingContacts.length=staticNormals.length=staticContactKeys.length=0;
      safeMove.contact=recoveredMove.contact=null;delete safeMove.failure;delete recoveredMove.failure;
      // Query providers are the common resource boundary. Replacing them
      // rejects later queries without adding checks to each sweep iteration.
      world=undefined;sector=solidProvider=bodyProvider=disposedQuery;
    }
  }
  // Acquire the external query owner last: configuration checks and local
  // workspace construction cannot strand registry pins if they fail.
  solidQueryWorkspace=world?.createSolidQueryWorkspace?.();
  return { move, moveInto, createMoveResult, ensureSafe, setShipRadius,releaseQueryResources,dispose,
    bodies(index, timeSeconds = 0, timeScale = 1) {
      validateTimeScale(timeScale);
      if (!Number.isFinite(timeSeconds)) throw new TypeError('timeSeconds must be finite');
      return sampled(index, timeSeconds, 0, timeScale).map(body => ({ ...body,
        position: [...body.position], velocity: [...body.velocity],
        ...(body.orbit ? { orbit: copyOrbit(body.orbit) } : {}) }));
    },
    get cacheSize() { return cache.size; } };
}
