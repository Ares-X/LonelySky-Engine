# Generation and rendering API

Version 0.14.1 updates how structured immutable catalogues release volume
materials when a host moves between distant regions. Version 0.14.0 introduced
opt-in galactic media and regional ring terrain, and updated the procedural
nebula, gas-giant and stellar renderers.

## Local nebula appearance

Nebula appearance descriptors may supply `rimColor` independently of `colorA`
and `colorB`. Invalid colors fall back to their profile; a dark-cloud profile
still cannot gain emission. The procedural field filters three seeded octaves
against the ray and pixel footprint. Low, auto and high use 32, 64 and 96
integration cells, respectively. The depth-composition API below supplies the
opaque-depth snapshot sampled by the volume.

## Nebula depth composition (0.7)

`NebulaRenderPass(scene, camera)` from the optional `three` entry point replaces a
Three.js `RenderPass` before bloom/output in an `EffectComposer`. It renders
depth-writing surfaces once, snapshots their resolved depth, and draws the
remaining translucent materials in Three's usual order. Nebula ray integration
stops at the sampled surface instead of blending dust behind a solid over it.
The depth snapshot is separate from the active render target. With no visible
in-view nebula the pass follows the ordinary single-render path. Dispose the
pass before its composer; it owns only depth textures it attached itself.
For multisampled targets, surface depth resolves before the snapshot. The
translucent draw retains that live depth for testing and resolves colour only;
it does not repeat the unchanged depth resolve.

`new NebulaRenderPass(scene, camera, { reuseWorldMatrices: true })` can reuse the
first draw's world matrices for the second draw. This defaults to `false` so
render hooks can keep changing transforms between draws. Enable it only when
scene, object, material and depth-binding hooks leave transforms and the scene
hierarchy, including automatic matrix-update settings, unchanged throughout
both draws. The pass restores the scene's
`matrixWorldAutoUpdate` setting after the second draw, including on failure;
the next frame's first draw still applies ordinary automatic matrix updates.
The option does not change the single-render path without a visible nebula.

`createUniverseView` uses this pass. Standalone `createNebula` remains compatible
with ordinary rendering, which retains its first-cloud depth approximation.
This correction does not implement order-independent transparency: overlapping
volumes, rings and glows still use object sorting. Rendering into a screen
framebuffer without a composer target also retains the ordinary path.

The pure entry point exports `NEBULA_VOLUME`, `describeNebulaVolume({tilt})` and
`nebulaVisibility(surfaceDistance)`. The descriptor returns the existing rotated
centre, half extents, bounding radius and scenic focus radius; it changes no
world-generation seed or address. Visibility stays full through 9,000 units from
the actual box surface and fades smoothly to zero at 16,000. This preserves the
authored entrance, 8,700 units from the front surface. The rendered group's
`userData.isInView(camera)` provides conservative transformed-box/frustum overlap
for consumers deciding whether the camera is looking into an empty view.

## Pure core

Import `src/index.js` in Node.js or a browser. It never imports Three.js or uses
the DOM. The original 0.1 coordinates, random, gravity and collision APIs remain
available; their contract is in [physics.md](physics.md).

```js
const universe = createUniverse({
  seed: 'first-light',
  density: 0.65,
  palette: { colorA: 0x607fa5, colorB: 0xd4b68e, starColor: 0xffe3bd },
});
```

`seed` is a string; `density` is a finite number from 0 through 1; palette colors
are integers from `0x000000` through `0xffffff`. Options are captured at creation.
The frozen universe exposes `seed`, `density`, `revision: 0`, and these functions:

| API | Result |
| --- | --- |
| `getSector(index)` | Independent JSON-serializable scene description |
| `sector(index)` | Independent neutral sphere array for gravity and collision |

The separate named export `sectorBodies(description)` projects a scene
description into the same sphere contract.

`GENERATOR_VERSION` identifies the generation rules. Record it with seed, density
and palette when persisting addresses; changing generation rules can change a
world. Addresses use the existing signed three-axis cell encoding.

A description contains `index`, `id`, `cell`, `composition`, `planets`, `stars`,
optional `blackHole`, `nebula`, and `region`. Bodies carry stable IDs, local
positions and radii. Planets also carry `kind`, colors, seed and ring parameters.
Names and identities belong to the application.

`density=0` produces empty local sectors, including the origin. With nonzero
density, the origin supplies a seed-dependent ringed planet and star for a visible
starting scene. Other sectors are sparse. Local bodies are bounded within cells
and keep an empty spawn region near the origin. Background stars and galaxies
are a separate rendering layer.

## Optional Three.js adapter

Import `src/three.js`. The consuming application provides **Three.js 0.186.1**
through its existing package setup or an import map. Use one Three.js version
for engine and application. The [minimal example](../examples/minimal.html)
uses a pinned CDN import map; hosts can serve those modules locally.
No textures, remote services or game files are required by the engine.

```js
const view = createUniverseView(container, {
  universe,
  quality: 'auto',
  onContextLost: event => { /* Optional application status. */ },
  onContextRestored: event => { /* Optional application status. */ },
});
```

The container controls CSS size. Creation builds the scene synchronously without
starting a loop. WebGL creation or invalid provider data can throw; applications
should surface startup errors to their users.

| API | Behavior |
| --- | --- |
| `start()` / `stop()` | Start or stop the owned loop; no automatic camera movement |
| `render(seconds = 0)` | Render from an application's own loop |
| `setView({sectorIndex, position, orientation, fov})` | Set cell origin and local pose; quaternion is `[x,y,z,w]` |
| `setQuality('low' \| 'auto' \| 'high')` | Adjust pixel ratio, volume steps and postprocessing |
| `resize()` | Update container dimensions; automatic resize observation is also provided |
| `diagnostics()` | Current cell, streaming and rendering counters |
| `dispose()` | Stop, remove listeners/canvas and release owned GPU resources; idempotent |

`view.scene`, `view.camera`, `view.renderer`, and `view.universe` are available.
The host owns camera movement and floating-origin rebasing: pass the new cell
address and translated local pose together. Time and pose values must be finite.
Call `stop()` before using your own loop.

The view loads a radius-two neighborhood (125 cells), reuses retained cells and
retires those outside the neighborhood. Local objects fade between 25,000 and
36,000 world units. A custom provider can supply `{seed, revision,
getSector(index)}`; change `revision` after a content change. The next render
rebuilds streamed content. Providers own descriptor correctness.

Context loss pauses the owned loop; restoration resumes it if previously running.
`dispose()` releases engine-owned resources. Host-added objects remain the host's
responsibility.

## Individual visual primitives

`describeGalaxyAppearance(descriptor)` is exported from `src/three.js`. Pass a
descriptor from `describeMacro`; the frozen result contains `revision: 1`, a
`family`, emission/dust/core/arm controls, and `viewing: {offset, fov}`. The offset
is in galaxy-local radius units; rotate by the descriptor orientation before
converting to a world position. The function uses a separate seeded stream and
never changes the descriptor, galaxy address or particle sample sequence. It
does not select a safe arrival point or manage gameplay navigation.

The six families refine the existing three macro morphologies. Volumes remain
within the existing galaxy support radius and reuse the same geometry and program.
The shader derives dust from the world seed and each volume’s offset. Quality
levels retain 16/32/48 density integration samples.

- `planetMaterial`, `atmosphereMaterial`, `ringMaterial`, `starMaterial` return
  Three.js materials. Dispose them after use. Texture arguments are borrowed.
  Gas planets take `material.uniforms.cloudTime.value = cloudFlowTime(seconds)`
  from the renderer entry point. The bounded time preserves wind phase and
  frame-scale motion across long-running saves. Hold the previous value to freeze
  the atmosphere.
- `describePlanetAppearance` selects one of the ten seeded families exposed
  by `PLANET_APPEARANCE_FAMILIES`. `describeNebulaAppearance` supplies an
  emission, reflection, dark-dust, planetary-shell or supernova-remnant profile
  for `createNebula({appearance})`.
- `createStellarRemnant(body)` renders a `stellarFamily` of `brown-dwarf`,
  `white-dwarf`, `neutron-star`, `pulsar` or `red-giant`. Provide a positive
  `radius` and optional `seed`, `color`, `phase`, `spinTilt` and `magneticTilt`.
  Place the group in the scene and call
  `userData.update(celestialTime, camera, visibility, quality, reducedMotion)`.
  The layer's coronae and beams are optical. Call `userData.dispose()`
  when removing the group.
- `createNebula(options)` and `createBlackHole(options)` return groups exposing
  `userData.update(camera, seconds, {quality})` and `userData.dispose()`.
  Nebula update also accepts visibility; black holes expose `setVisibility`
  and `setSkyTransform`. Each nebula owns its geometry and material.
  Injected sky textures remain caller-owned.
- `createBlackHole({cosmicDepth: true})` uses the engine's radial draw-depth
  mapping beyond 160,000 scene units for the rasterization proxy and the optical
  hit. Enable this for a perspective scene whose other surfaces use
  `cosmicDrawDistance`. The default uses ordinary camera projection.
- Nebula `userData.distanceToVolume(worldPosition)` accepts a Three.js `Vector3`
  and returns world-unit distance to its transformed box volume, including parent
  transforms that preserve orthogonal box axes (translation, rotation and scale,
  without shear). Points inside or on the box return zero. Use this distance for
  visibility fading instead of distance to the group's origin; the box bounds
  the volume, rather than tracing individual dust features. The input is unchanged.
- `createDeepSky({detailTexture})` creates the directional background also sampled by the
  default black-hole lens. Pass the same trusted environment to
  `sky.userData.update(environment, quiet)` and
  `hole.userData.setEnvironment(environment, quiet)` to customize both. The
  environment contains finite `ambientTint` RGB and unit `bandNormal` arrays,
  plus finite `skyBrightness`, `bandStrength`, and `starDensity` values. An
  explicit environment supersedes the legacy photographic sky texture path.
  Both groups expose idempotent `userData.dispose()`. With no supplied maps,
  both backgrounds evaluate the same procedural sky, including the classic
  region’s bulge and broken dust lanes in its local Galactic frame.
- The optional trusted `skyContinuum` descriptor selects procedural directional
  continuum in place of `bandStrength`. Supply `strength` in [0, 1], a
  column-major world-to-region rotation `frame`, the observer's region-local
  `origin` in parent radii, a noise `offset`, linear RGB `tint`, and
  `shape` as [form, thickness, asymmetry, variation]. Integer forms 0–5
  select a spiral ridge, barred spiral, split dust ridge, stellar halo, tidal
  stream, or nursery rim. Thickness is positive, asymmetry and variation range
  from 0 to 1. For a spiral disk, the optional pair `arms` gives the arm
  count and inverse pitch in the logarithmic phase law. These align the
  young stellar light and dust with the host’s arms at the observer.
  Strength zero disables the contribution and the legacy band.
  Omit the descriptor to use the legacy band. The renderer only copies data.
- An optional trusted `distantSkyField` supplies the diffuse directional
  population outside resolved hosts. Share it with
  `directionalStars.userData.setDistantSkyField(field)`. The descriptor has
  `blend` in [0, 1], a four-component `plane` with a world-space unit normal
  and positive angular width, an orthogonal world-space unit direction with
  island weighting in `facing`, and `style` containing strength, warm-tint
  mix, phase in radians, and warp amount. Strength, tint mix and island
  weighting range from 0 to 1. Both consumers copy values into existing uniforms.
  Omit the field or give it zero `blend` to disable it.
  The optional `starGroup` controls a local concentration in this field.
  Its first two components give the centre as direction cosines along the plane
  normal and `cross(facing, plane)` on the forward hemisphere. Its third
  component is a positive angular scale in direction-cosine units, and its
  fourth is a nonnegative relative intensity. Lower island weights draw long
  forked banks and higher weights draw compact cores. Surrounding sightlines
  retain sparse foreground stars. Omitting the group uses the original field.
  Its optional `medium` uses the `starSea` shape and supplies procedural
  directional detail to the sky and lens when `starSea` is absent. Reflection
  curtains use asymmetric folds, absorbing columns and cavity walls attenuate
  the unresolved light behind them, and tidal arcs, bridges and tails concentrate
  the existing distant star glints. The medium uses procedural grain and shares
  the existing sky rendering pass.
- The environment may include a trusted `starSea` descriptor: `weights` is six
  finite nonnegative blend weights (all zero disables the layer), `frame` is a
  nine-number column-major rotation matrix mapping sky directions to the sea's
  local frame, `phase` is a finite spatial variation offset, and `width` is a
  positive finite latitude scale. The six weights select a stellar river, folded
  blue veil, old stellar halo, broken star islands, dark rift, and curved arc.
  The application owns sampling, seeding and transitions; the renderer copies the
  descriptor values without generating regions. Omitting `starSea` on a later
  environment update clears its contribution. Creation defaults to no sea.
  `deepSkyUniforms({detailTexture})` and
  `setDeepSkyEnvironment(uniforms, environment, quiet = 0)` expose the same setup
  for custom materials. Supply the same optional `detailTexture` to
  `createBlackHole({detailTexture})` and `createDeepSky({detailTexture})` to share
  celestial detail in both views. It is borrowed and never disposed by either
  group; without it, the layer uses procedural detail. Like the environment,
  the texture is supplied by the application, with no engine asset dependency.
  An optional `starSea.appearance` profile supplies `morphologyWeights` (18
  nonnegative weights), linear RGB `cool`, `warm`, `accent` and a three-number
  spatial noise `offset`. Four-number controls are `shape` (stretch, warp, core,
  spread), `structure` (arm count, pitch, clumping, asymmetry), `dust` (opacity,
  lane width, erosion, contrast) and `state` (young population, emission,
  exposure, extinction). The first six weights address the legacy river,
  curtain, halo, islands, rift and arc. Weights 6–17 add barred/fragmented
  spirals, eroded emission shells, filaments, stellar lenses, diffuse
  ellipsoids, starburst knots, tidal clusters, dust braids, hollow dust eyes,
  tidal tails and broken annuli. The application owns correlated palettes,
  seed streams and continuous spatial interpolation. The renderer copies
  profiles to both sky and lens; it does not choose a profile from a dominant
  family. Old descriptors without `appearance` retain the six-weight contract;
  removing a sea clears all eighteen contributions. The catalogue texture
  contributes filtered stellar grain only, so its panoramic silhouette does
  not determine the profile's geometry or palette. This changes appearance,
  not celestial addresses or particle generation. More primitives and per-pixel
  math can increase frame cost; no cross-device performance guarantee is made.
  Use an equirectangular celestial map with periodic longitude and set the
  caller-owned texture's `wrapS = THREE.RepeatWrapping`; latitude uses the
  texture's usual clamped wrapping. Version 0.6.1 supplies explicit texture
  gradients with the shortest periodic U difference, preventing coarse-mip
  dark seams at the longitude meridian in both the sky and lens. Latitude
  filtering is preserved. This changes filtering only: it adds no image assets
  and does not change UV coordinates, descriptors, seeds or body positions.
- `createCosmos({seed})` creates sparse spiral, elliptical and irregular galaxies.
  Its update takes `{sectorIndex, cameraPosition, viewportHeight, pixelRatio,
  quality}`. `describeMacro`, `sampleGalaxy` and `loadedMacros` expose descriptions
  and particle samples.

Each cosmos instance may retain up to 8 MiB of exact-count particle templates
for the built-in `describeMacro` and raw `describeCosmicStructures` providers.
Custom or wrapped providers remain uncached unless they explicitly declare
`catalogue: {immutable: true}`; exported `sampleGalaxy` always
returns independent arrays. The byte ceiling counts retained position/color/size
arrays, not total application RAM or GPU memory. An oversized batch renders
without caching; `dispose()` releases cached references. Numeric stats expose
`sampleCacheLimit`, `sampleCacheBytes`, `sampleCacheEntries`, `sampleCacheHits`
and `sampleGenerations`. First-time sampling and geometry rebuilding still occur.

The canonical V3 renderer, selected by
`createCosmos({structures: true, descriptorProvider: describeCosmicStructures,
gridCells: COSMIC_GRID_CELLS, seed})` with the raw built-in provider, fades each
whole structure by the distance to its spherical support:
`max(0, distance(camera, center) - radius)`. It remains fully visible through
125 million units and fades to zero at 150 million. The parent and each child use
their own support; the same weight drives tracer points and emission. This is
not a per-point or per-ray-sample distance cutoff: with the maximum 42-million
radius, far-side light can extend to 234 million units. The fixed 5³ streaming
neighborhood, seeds, physical coordinates and opaque occlusion are unchanged.

This path adds one float descriptor index (4 bytes per point, in both its CPU
array and GPU buffer) and a reused 432-byte visibility table per cosmos instance.
It adds no dependencies or draw calls. The separate 8 MiB sample-cache ceiling
above does not include these arrays or total RAM. Custom and wrapped providers,
other grid sizes and legacy calls retain their existing per-sample fading and
are not subject to a new 108-descriptor limit. Direct
`createGalaxyHaze({structures: true})` calls also retain their previous path.

Wrapped immutable V3 catalogues may opt into the same path using
`catalogue: {capacity: 108, supportFade: true, immutable: true}`. Capacity must
be a positive multiple of four and is checked before preparation. `immutable`
asserts that an ID retains identical sampling inputs for the instance seed;
providers that change them must leave this false. Other custom providers keep
per-sample fading. `descriptor.portrait` opts into resolved associations sharing
local centers, axes and widths with their analytic haze emission; it does not
change the source catalogue's physical coordinates or collision state.


Structural nebula children accept `childAppearance` for seeded branches, dust,
ionization and lighting, and `stellarTint` for tracer color. Their cloud shader
integrates extinction and emission over a finite ray interval clipped by opaque
scene depth.

Attach `describeGalaxyAppearance(descriptor).portrait` to a descriptor copy
to opt into a resolved stellar association. Its anchor and cells use the
parent galaxy's local XYZ axes and radius units. Particle positions and haze
share the cells' centers, major axes and widths. The association redistributes
part of the existing point budget and contributes diffuse emission.

`createGalaxyHaze().userData.setDescriptors(next)` retains the currently needed
mesh, material and uniform slots instead of destroying all shader owners at
every catalogue handoff. Slots follow catalogue order, not persistent descriptor
IDs; all descriptor inputs and initial draw state are reapplied, including for
custom providers changing an existing ID. Call `update` with the new centres
before drawing. Shrinking immediately disposes removed materials; no spare pool
is retained. Final `dispose()` releases the remaining materials and shared
geometry once. This avoids needless program retirement for retained
slots; it does not precompile new materials or guarantee a frame-time budget.

When `createCosmos({structures: true})` publishes an immutable catalogue more
than one macro cell away on any axis, it releases the previous catalogue's
volume materials and creates the destination volumes. Distance wraps at the
world boundary. Adjacent regions keep their slots, including diagonal and seam
crossings. Preparing or cancelling a destination leaves active materials in use
until a new catalogue is published.

`createCosmos({stellarPopulation})` accepts a creation-time provider for legacy
elliptical tracers. Return `null` or an immutable population with 4096 finite, nonnegative
linear RGB triplets in a `Float32Array` named `colors`, a `coreRadius` in
(0, .95) and a `cumulativeExponent` in (0, 3). Each quality level uses a prefix
of the supplied colors.
The host owns calibration and attribution.

`createCosmos({coreRadiometry})` accepts a provider when descriptor support
indices are enabled. Return `null` or `{coreRadius, axes, maximumExtraGain}`.
The core radius is in (0, 1) relative to the descriptor radius, and the three
positive axes set its ellipsoidal metric. The bounded artistic gain fades in
between four and one core radii, for one active descriptor per batch.

`createCosmos({incremental: true, preparationBudgetMs: 2})` enables cooperative
particle preparation. `await userData.prepare(frame, {signal})` before
revealing a cold scene. The method drives the matching `update` until
publication and rejects on cancellation or supersession. To prepare one target
ahead while retaining the active batch, use `requestPopulation({sectorIndex,
quality})`. After applying the matching frame, `isReady({sectorIndex, quality})`
reports publication. `cancelPreparation()` preserves the active batch.
The budget covers particle sampling and buffer assembly. Default updates are
synchronous.

For V3 haze, pass the active Three.js `PerspectiveCamera` in
`userData.update(frame)` to cull volume hulls outside the four viewport sides.
The stretched hull includes the current world transform. Physical near and far
planes are excluded because radial depth compression preserves directions.

Galaxy emission uses 16/32/48 bounded disk samples for low/auto/high quality.
The smooth core is integrated separately with samples concentrated around the
closest point of the ray. Dust uses mip filtering; analytic spiral arms are
filtered over the ray/pixel footprint while preserving their periodic mean
brightness. These rendering changes do not reseed descriptors or star positions.
Subpixel detail may differ by quality; the spatial layout remains the same.

Generation uses artistic placement. Volume and black-hole rendering uses optical
approximations. Camera depth compression and local gravity do not form a
physically consistent galaxy-to-planet simulation.

### Ring habitat terrain

On a flat annular deck, `habitatPort.terrainReferenceRadius` anchors the
procedural coastline at the site's longitude when the ring radius changes.
It defaults to the current ring radius in world units. Regional habitats
use the heights of their solid terrain mesh to place land and water.
Both representations support a physical-scale port image and an optional
`surfaceTexture` for land detail.

### Optional ring surface image

`createCosmicBodies({habitatTexture})` borrows a caller-owned sRGB texture.
An image with positive dimensions activates on the next update. For a body with
`habitatPort: {along, across, size, angle}`, `size` is a pair of positive
world lengths [width, height] measured along and across the rotated image.
`along` is arc length from `phase + pi`, `across` is local Y, and `angle`
(radians, default zero) orients its shoreline. Local +Y points toward the bottom of the image with normal texture `flipY: true`.
RGBA alpha selects the urban features; transparent areas and missing images
retain the native surface. Use transparent image borders for an irregular
transition. Sampling uses explicit derivatives and mip filtering, with a small
outer feather. The image owns its baked surface lighting. No extra geometry,
collision shapes, traffic, clocks or population state are created. The caller
owns loading, asset errors and texture disposal.


## Optional normalized bloom

`createBloomPass({strength = .35, radius = .65, threshold = 1})` returns a
Three.js `UnrealBloomPass` for a composer to size. It normalizes the finite
blur kernels and neutral composite gain. For a constant neutral HDR field above
the high-pass transition, the added fraction equals `strength` for radii
between 0 and 1, subject to rounding. Changing tint coefficients changes this
contract. The bundled view retains its native bloom configuration.

`invalidateGpuResources()` releases GPU allocations while keeping the pass
usable on context restoration. Idempotent `dispose()` ends its lifetime and
also releases the Three.js 0.186.1 high-pass material.

## Elliptic orbital mechanics (0.3)

`orbitalPeriod({semiMajorAxis, mu})` and `evaluateOrbit(elements, timeSeconds)`
are stateless two-body calculations. Use one consistent length unit, seconds,
and `mu = G(M + m)` in length³/second². Required elements are positive
`semiMajorAxis` and `mu`, and `eccentricity` in `[0,1)`. Optional angles
`inclination`, `ascendingNode`, `argumentOfPeriapsis`, and
`meanAnomalyAtEpoch` are radians; they and `epochSeconds` default to zero.
The reference plane is right-handed XY with +Z normal.

The result contains focus-relative position, velocity, acceleration, radius,
mean/eccentric/true anomaly, mean motion, period and `accelerationBound` (the
periapsis maximum with outward numerical slack). Invalid/nonrepresentable input
throws; there is no silently clamped orbit. Very large input times still have
IEEE-754 precision limits; choose an epoch near the simulation time.

`evaluateBodyState(body, timeSeconds)` adds the fixed anchor in `body.position` to
an optional `body.orbit`. Static descriptors return detached positions and zero
velocity/acceleration/bound. Supply `body.orbit.parentOrbit` for a body orbiting a
moving planet. The two ellipses share axes and a clock. State vectors and their
acceleration bounds add, while radius and anomalies remain parent-relative.
`orbitExtent(orbit)` returns the summed apoapsis distances from the static anchor. Applications must use this same sampled state for their moving visuals;
the stock `createUniverseView` does not animate custom orbital providers.

Gravity `sample(index, position, timeSeconds = 0)` samples current orbital poses.
Since 0.3.1, a non-null `source` includes detached `position` and `velocity`
vectors evaluated at the requested time. Both use the sampled sector's local
frame, including across wrapped cell boundaries; static sources have zero
velocity. These describe the strongest contributor, not a bound-orbit verdict.

Positive finite `body.mu` selects inverse-square attraction outside the surface,
bounded at the radius, with the existing finite-range taper and total cap. Bodies
without `mu` retain legacy softening. This is a gameplay field; it does not
integrate mutual perturbations between bodies.

Collision APIs accept the same clock: `ensureSafe(index, position, velocity,
timeSeconds = 0)`, `bodies(index, timeSeconds = 0)`, and
`move(index, start, end, velocity, {timeSeconds = 0, deltaTime = 0})`.
Here time is the start of the interval. Positive duration uses relative moving
sphere sweeps, surface-relative response and simultaneous contact constraints.
Orbit chords are no longer than 1/120 second and are conservatively inflated by
`accelerationBound * dt² / 8`; extreme curvature can produce early contact.
Durations over 64/120 second and exhausted contact/recovery bounds throw.
Zero duration retains the static sweep behavior at the requested phase.

Providers own spatial bounds: the existing 27 anchor-cell physics neighborhood
is unchanged. Large orbits reaching from more distant owner cells require a
different spatial provider. This module does not implement N-body interactions,
parabolic/hyperbolic trajectories, relativistic or surface-terrain physics.
Basis: [NASA Kepler's laws](https://science.nasa.gov/solar-system/orbits-and-keplers-laws/)
and [NASA orbital mechanics](https://science.nasa.gov/learn/basics-of-space-flight/chapter3-3/).

## Hierarchical cosmic structure catalogue

The pure data entry point also exports the `cosmic-structures` module. Its
`describeCosmicStructures(coordinate, seed)` accepts a macro coordinate in a
4096-cell grid and returns a frozen sparse parent galaxy and its existing child
clusters and nebula, or an empty array. `loadedCosmicStructures(sectorIndex, seed)`
returns the fixed 5³ neighborhood. It does not invent nearby objects or promise
an infinite catalogue: the address torus contains only 8³ macro coordinates.
Counts and layouts depend on the supplied seed.

`cosmicStructureRelativeCenter(descriptor, decodedCell, output?)` returns the
true, wrapped centre in the caller's sector frame. Omitting `output` creates an
independent three-number snapshot; an explicit array or typed array is overwritten
and returned by reference. Navigation uses these true coordinates and radii.
`cosmicDrawDistance` and its inverse are drawing-depth maps only; applying them
to physical positions changes navigation and collision semantics.

The default public seed is `lonelysky`. Applications own their world seed,
names, save provenance and generation-migration decisions. A generator revision
is not an instruction to replace an application's universe identity.


## Closed triangle solids and query ownership

`src/mesh-terrain.js` exports `buildTerrainMesh(descriptor)`. The descriptor's
`center`, `radius`, `vertices`, `normals` and outward `faces` describe a closed
triangle solid in its body's local frame. Construction validates closed topology
once and builds a bounded BVH. The CPU builder supports up to 8192 vertices
and 16384 faces. Legacy habitat GPU transport supports 2048 vertices, 4096 faces
and 2048 BVH nodes per patch. Add built meshes to a compound shape's
`terrainGroups`; rendering and collision must consume the same vertices.
`solidDistance` and `sweepSolid` include these meshes, actual finite triangle
edges and corners, and zero-radius crossings. Root/work budgets return explicit
failures and never report unchecked travel as clear. Meshes remain static during
a query; moving triangle meshes are outside this API.

`createCollisionWorld` prefers `world.collisionSolidsInBounds(index, bounds,
workspace)` over `solidsInBounds`. Its workspace comes from the world's optional
`createSolidQueryWorkspace()`. `releaseQueryResources()` ends that borrowed
lifetime and clears query caches; the next solid query acquires a new workspace.
`dispose()` releases the workspace and references once, then rejects queries.
Providers owning workspaces implement `releaseSolidQueryWorkspace(workspace)`.
The optional move setting `stopAtContact: true` returns the first verified
contact, for camera booms; default ship motion continues with contact constraints.

`decodeCell(index, out)` writes to an optional caller-owned coordinate object;
omitting `out` retains the independent snapshot API.

## Regional ring habitats

`describeCosmicBody(coordinate, seed, 'regions')` selects paged terrain in place
of the default `'legacy'` terrain meshes. Pass `terrainMode: 'regions'` to
`visibleCosmicBodies` and the matching bounds queries so all consumers use the
same representation. The ring descriptor carries `habitat.terrainRecipes`.

`createRingHabitatRegions({seed, parentsInBounds})` from
`src/ring-habitat-regions.js` owns the shared physical pages. The parent
provider receives `{sectorIndex, seed, bounds}`. Use `prepare(sectorIndex,
bounds, {signal})` to acquire a lease that keeps the complete set of pages
resident during the query. Query with `query(sectorIndex, bounds, workspace)`
using `createQueryWorkspace()`. Release the workspace via
`releaseQuery(workspace)` and the preparation lease via `lease.release()`.
Unprepared pages and exhausted capacity raise `HaloTerrainUnavailable`.
`dispose()` retires the registry when its consumers have released their leases.

`sampleTop(body, siteIndex, x, y, point, normal, faceNormal, surfaceInfo)`
samples the resident triangle in the half-open site chart. Its opportunistic
counterpart, `samplePreparedTop`, returns false for absent pages and never
prepares or pins them. Both accept `normal = null` to skip the interpolated
lighting normal. `createRingHabitatField(recipe).sampleRiver(x, y, output)` reads
the field's river-bank distance (1 at the nominal bank), progress in scene
units and unit chart tangent as `distance`, `progressL`, `tangentX` and
`tangentY`. River shading and cover placement consume the same channels.

Use `createCosmicBodies({haloTerrain: registry})` to draw the prepared regional
terrain. Call `await group.userData.prepareTerrain(frame)` and check
`terrainReady(frame)` before applying the matching frame to `update(frame)`.
Release view-specific leases with `releaseTerrainView()` when leaving
regional terrain. The group borrows the registry.

## Finite galactic emission and dust fields

`createGalacticMedium(options)` and `createGalacticMediumTask(options)` construct
revision 2 disk fields. `createSpatialGalacticMedium(options)` and its task
variant construct opt-in revision 3 fields with independent spatial source and
dust volumes. Both are available from `src/index.js`.

Options contain a string `seed`, `sourceCenter/sourceAxes`,
`dustCenter/dustAxes`, three nonnegative `luminosities`, three linear RGB
`colors`, `dustIntegral`, `extinctionColor` and `resolvedFraction` in [0,1].
Coordinates and positive half-axes use the body's radius as their length unit.
At most 32 `sourceKernels` and 24 `dustKernels` are accepted. Each kernel has a
positive `weight`, `center`, positive `axes` and Euler XYZ `rotation` in radians.
A source selects `component` 0, 1 or 2; a dust kernel has `contrast` in [0,1].
Every positive family and positive dust budget must have a resolvable kernel.
Rotated support requires one voxel of padding from the supplied frame edges;
unresolved or clipped positive kernels fail explicitly.

The producer bakes 64³ RGBA source texels (R/G/B are scalar family densities,
A is zero) and 128³ scalar dust texels. Compact ellipsoid profiles are averaged
with 2×2×2 cell quadrature, then normalized once per family and once for dust.
Source colors have unit linear RGB luminance. The published Float32 arrays are
owned read-only by the medium; its frozen wrapper is not permission to mutate
their elements. Creation owns three private CDFs through a WeakMap, so dropping
the medium releases their owner. There is no global growing field cache.

The task supports `step()`, `advance(milliseconds = 2)`, `cancel()` and
`state/result/error/stage/metrics`. It yields at real density rows and integral,
normalization and CDF phases; 2ms is a cooperative target rather than a hard
wall-clock ceiling. Only `complete` exposes the result. Cancellation closes the
generator and releases its unpublished work buffers; failure retains its cause.

`createSpatialGalacticMediumFromVolumes(options)` and
`createSpatialGalacticMediumFromVolumesTask(options)` accept already compiled
fields through the same owner and consumers. Supply `seed`,
`sourceCenter/sourceAxes`, `dustCenter/dustAxes`, `colors`, `extinctionColor`,
`resolvedFraction`, a `Float32Array` `sourceVolumeTexels` of length 64³×4 and a
`Float32Array` `dustVolumeTexels` of length 128³. The exported `GALACTIC_SPATIAL_SOURCE_RESOLUTION` (64) and
`GALACTIC_SPATIAL_DUST_RESOLUTION` (128) define these fixed sizes. Storage is
x-fastest, then y, then z. Source R/G/B are the three population scalar densities, not RGB emission;
A must be zero. Values must be finite and nonnegative. The entire outer voxel
layer of both grids must be zero so their finite tent supports, integration,
point CDF and renderer frames agree. Nonzero edges fail rather than being clipped.
Choose a frame with sufficient padding before compiling. SharedArrayBuffer inputs
are rejected because concurrent writes cannot produce an atomic snapshot.

These entry points preserve density values as-is, without budget normalization
or gain. Source colors use the same unit-luminance convention as the kernel
constructor. Each actual population integral is the sum of its Float32 values
times voxel volume; `sourceComponentIntegrals`, family luminosities,
`totalLuminosity`, `diskLuminosity` and the private star CDF derive from that same
measure. `dustIntegral` and `dustCloudIntegral` both report the actual dust field
integral. At least one source family must have positive finite total measure;
dust and individual families may be zero. There is no target-luminosity or target-
dust-integral input. `spatialSynthesis.kind` is `compiled-spatial-volumes` and its
normalizations are one. This does not alter kernel/brick budget metadata.

The compiled-volume entry points also accept an optional `sourceBrick`:
`{component, center, axes, rotation, texels}`. `component` is 0, 1 or 2;
`center` and positive half-`axes` are body-radius vectors; `rotation` is Euler XYZ
in radians. `texels` is a non-shared Float32Array of length 32³, x-fastest scalar
density. `GALACTIC_SPATIAL_SOURCE_BRICK_RESOLUTION` exports that fixed size.
All densities must be finite/nonnegative and the entire outer voxel layer zero.
The entry point copies the brick array and its frame at task creation. Its
integral and CDF are completed cooperatively, without normalization or gain.

A compiled brick is additive to its component's base volume. The caller must
remove any light it replaces before import; the engine does not infer a budget
or subtract a coarse component. `sourceComponentIntegrals`, family luminosities,
`totalLuminosity` and the private virtual base/brick CDF include the actual brick
integral exactly once. Base source may be empty when the brick supplies positive
light. A zero brick is valid when other source light is positive.
`spatialSynthesis.sourceRawIntegrals` describes the base; an imported brick adds
`spatialSynthesis.sourceBrick` with `baseComponentIntegrals`, actual `rawIntegral`
and normalization one. The published brick contains `component`, `resolution`,
`texels`, `center`, `axes`, row-major local-to-body `rotation`, body-to-normalized-
local `inverse`, `pixelVolume` and `integral`. CPU queries, point sampling and the
existing local-source renderer consume this same formally owned object; callers
must not construct a substitute medium wrapper. Support includes all rotated
tent corners and Float32 point-position rounding, independently of the base frame.

Task construction synchronously copies both base input arrays (12 MiB), the
optional brick (128 KiB) and small frame/color data, so caller mutation after return cannot affect pending or
completed fields. This atomic copy is outside the cooperative `advance` budget.
Validation, actual integration, support bounds and private CDF construction yield
by rows. Completed arrays are medium-owned and read-only by contract, just as for
kernel-created fields. Cancelled or failed tasks publish nothing and release their
work buffers. Finite-grid reconstruction remains an approximation to any upstream
continuous field; importing a budget does not imply continuous-field equivalence.

Existing `sampleGalacticMedium(medium, position, output)` consumes either
revision in place, without stationary-query allocation. Supply reusable
`output.emission` and `output.extinction` arrays. `sampleGalacticStars` keeps
its validated 0–16384 count boundary and returns independent snapshots with
stable prefixes. Component-conditioned CDF draws and per-axis tent offsets
follow the same actual Float32 source field, up to returned position rounding.
The Three.js adapter shares these source/dust fields between volume and points;
revision 3 compiles out the old planar contribution.

`createGalacticMediumVolume(descriptor, options)` accepts optional `starCounts`
(`{low: 512, auto: 2048, high: 4096}` by default) and `resolvedFraction`
(the medium's value by default). Counts must be ordered positive integers up to
16384; the fraction must be finite in 0–1. Creation snapshots these options and
allocates the high count once. Quality changes retain the attributes and textures,
select the requested prefix, and normalize its actual summed raw luminosity to
`resolvedFraction * totalLuminosity`; the continuum receives the remaining budget.
The source/dust field, medium object, seed, PSF and 32/64/96 integration steps do
not change. Higher capacity is explicit; default renderers still allocate 4096.

`createCosmos` and `createGalaxyHaze` accept `galacticMediumOptions(descriptor)`.
The resolver runs once per medium descriptor installation, returns the above
options (or `undefined` for defaults), and is not called by frame/quality updates.
It does not affect legacy descriptors. `userData.stats.starBufferBytes` on the
volume, haze and cosmos reports the live medium point-attribute payload: 28 bytes
per capacity point (position, color and raw luminosity). This is the retained CPU
array size and corresponding GPU upload payload size individually, not their sum,
texture bytes or a measurement of driver-allocated GPU memory. Sampling also
briefly creates one component-index byte per point; the renderer does not retain
that auxiliary array. Disposal clears the live payload statistic.

These are artist-defined emission/extinction measures, not mass, an observed
star catalogue, fluid evolution or N-body physics. Grid quadrature, trilinear
reconstruction, half-float upload and radiative-transfer integration each have
finite approximation error. A matching total luminosity does not imply equal
local density, equal finite star realizations or equal received image flux.
