# Generation and rendering API

## Bounded ring structural profiles

Exterior shoulder beams keep their existing logical catalogue part, envelope,
index and attachment. Each beam owns exactly three frozen closed
`annular-sector-slab` members in `part.sections`: two full-width flanges and a
narrow central web. `solidDistance`, continuous `sweepSolid`, camera clearance
and analytic primary/direct-light rays consume that same union. A profile is
not its enclosing wall; the side channel remains traversable. Supports and
continuous decks remain real solids and can bury the bottom flange: a complete
exposed I silhouette is not guaranteed by the profile. This is finite geometry,
not a structural stress or load simulation.

The intact family remains 61 logical parts with 20 profiles, or 101 physical
slabs; the observed broken ring has 57 logical parts with 18 profiles, or 93
physical slabs. Other broken gaps can omit different beam pairs. The existing
64 logical GPU slots and 2,048-byte two-row RGBA32F metadata texture stay fixed.
A negative first metadata word identifies the bounded three-member profile;
all positive lattice metadata keeps its existing meaning. No extra geometry,
texture, uniform array, sampler or shadow pass is created. Each admitted
profile requires up to three slab intersection tests instead of one, for both
visible and shadow rays; unchanged storage is not a promise of unchanged GPU
frame time.

Sweep workspaces reserve roots for physical members on first use and reuse the
grown Float64 buffer thereafter. Relative to the original monolithic envelopes,
the 18-profile broken ring adds **36 KiB (36,864 bytes)** and the 20-profile intact
ring adds **40 KiB (40,960 bytes)** per grown sweep workspace: two extra members
per profile, 128 roots per member, eight bytes per root. Multiple collision
owners each pay their own retained workspace cost; this is not a global once-only
allocation. Workspace ownership/lifetime remains with the collision consumer;
no new global cache or per-frame geometry/buffer construction is introduced.
Renderer slots continue to own and dispose their metadata textures once; their
surface/light consumers borrow the same packed texture.

Inward-facing exterior profile surfaces use the existing engineering material.
The original core's inward faces and canonical habitat terrain retain habitat
shading. The engineering material's authored orange direct-light and reflection
filters become neutral at the same input CIE luminance (2.54808 and .147971),
without changing exposure or the body light direction. This affects the whole
engineering shell, not only the chosen beam. Final pixel luminance and artistic
quality are not implied by equal input light-vector luminance.

## Finite habitat terrain shadows

The habitat renderer borrows its current camera/body frame and prepared terrain
for two 2048-square RG32F/depth maps (96 MiB). The near map fits visible close
receivers in powers of two from 512 L; the minimum span retains 0.25 L texels.
Its center snaps by span/16. Shape/light changes, tile motion or the footprint
rotation guard refit it. Physical page BVHs are borrowed, and far meshes own one
six-Float64 AABB per 64 faces, released on geometry retirement. Exact surviving
Float32 triangles still determine the crop; bounds do not enlarge the span or
alter physical terrain. `receiverScanMs`, triangle counts and
`receiverIndexBytes` report this CPU work/storage rather than imply free updates.

Triangle XYZ high words and face addresses keep their layout. Vertex W packs
three signed 8-bit per-ULP residuals plus 1 (W=0 means no residual). Caster and
camera-relative receiver paths subtract split origins before adding small
coordinates; the transport is not exact at all grazing angles. Each terrain tap
tests its own receiver plane and finite caster. Cross-face PCF uses an optical
near-only depth error band bounded by one world texel diagonal, weighted by
sqrt(1-(NdotL)^2) and tending to zero with resolution. It is not an exact
curvature correction or a universal shadow-edge displacement bound: filter
quantization and nearly coincident boundaries also matter. Far receives no
added band; tree depth comparisons are unchanged. Distant coarse-map artifacts
remain a limitation. No collision, field or seed changes are involved.

## Canonical habitat cover sampling

`createRingHabitatRegions` in `src/ring-habitat-regions.js` owns the prepared
physical pages. `samplePreparedTop(body, siteIndex, x, y, point, normal,
faceNormal, surfaceInfo)` reads a resident page and returns `false` when it is
unprepared or outside the half-open chart domain. It does not build or pin a
page. Successful reads update the existing cache's recency. Required
`sampleTop` queries still throw `HaloTerrainUnavailable` for an unprepared page.
Both methods write body-local point, interpolated smooth normal, physical face
normal and face information to caller-owned outputs.

`sampleCanonicalTop(field, x, y, point, normal, faceNormal, surfaceInfo,
workspace)` evaluates the same canonical triangle without requiring a resident
page. All three samplers accept `normal = null` to omit the smooth normal;
point, face normal and face information remain identical. Cover first selects
and classifies the actual winning surface, then requests its smooth normal only
for eligible roots. Prepared pages and field fallback use the same placement
and lighting values; density, range and rebuild cadence are unchanged.

The caller-owned lattice workspace retains at most 4096 vertices. Positions can
be upgraded to smooth normals on demand. Numeric payload is 57 bytes per slot
(233,472 bytes at capacity), including one normal-readiness byte; field changes
invalidate keys, and `clearRingHabitatLatticeWorkspace` releases the borrowed
field reference and resets readiness. Cover owners clear it when releasing
field leases. No global or per-field cache is added.

Field nearest-shore queries traverse an immutable segment BVH with a field-owned
32-integer scratch stack, preserving row parity, segment projection/`hypot`
arithmetic and equal-distance nearest-point order; `accountedBytes` includes
the BVH and scratch, and `segmentTests` counts actual segment projections.

## Canonical habitat rivers

`createRingHabitatField(recipe).sampleRiver(x, y, output)` returns whether a chart
point is near an admitted D8 valley trunk. On success it writes normalized
distance to the river, downstream progress in scene L and a unit chart tangent
to `distance`, `progressL`, `tangentX` and `tangentY`. A distance of 1 marks
the nominal bank. Marine sites use the upper catchments among the same
mouth-connected curves that shape the bedrock. Dry and submerged sites return
false.

The regional renderer samples these fields on the existing 16L triangle lattice
during view preparation and uploads attributes only for tiles with visible
channels. Vegetation and groundcover exclude roots inside the same channel banks.
Each strip shares the terrain's depth, shadows and optics and fades
out at the edge of the near view. The shader uses `celestialTime` in seconds to
advance visible crests in the direction of the trunk, with the visible
triangle's slope controlling how much of that motion is applied. This is a
terrain-bound optical effect. It provides no independent water volume, fluid
dynamics, river colliders or water material maps.

## Near habitat crown structure

With a twig atlas, middle/high vegetation spends the former inner core's140/120
triangles on35/30finite-thickness cutout twig envelopes. Every near foliage face
uses the same photograph/alpha decision in visible and shadow passes; there is
no unconditional opaque foliage filler. The complete twig rectangle is retained
on both sides of each3Denvelope. Actual wood, roots, seeds, population, LOD and
coverage decisions remain unchanged. This is decorative foliage, with no
collision or growth model.

The existing800/2000/7472triangle and static attribute-buffer budgets are retained;
lowLOD and the no-atlas representation are unchanged. Internal opaque volume and
projected coverage are intentionally not conserved: occlusion now comes from
leaf clusters and their cutouts. Geometry is built lazily and remains owned and
disposed by the vegetation instance; borrowed atlas textures remain caller-owned.
Backlit darkness, thin/aliased needles and distant silhouettes remain appearance
limitations. Removing the solid green leaf blocks is a local correction, not
complete forest art acceptance.

## Filtered scenery appearance (0.7.1)

Nebula appearance descriptors may supply `rimColor` independently of `colorA`
and `colorB`. Invalid colors fall back to their profile; a dark-cloud profile
still cannot gain emission. Local cloud geometry, extinction and illumination use
a continuous field with three seeded octaves and analytic footprint filtering.
The depth-composition API below supplies the opaque-depth snapshot sampled by
the volume. The low, auto and high view budgets are 32, 64 and 96 cells.

## Nebula depth composition (0.7)

`NebulaRenderPass(scene, camera)` from the optional `three` entry point replaces a
Three.js `RenderPass` before bloom/output in an `EffectComposer`. It renders
depth-writing surfaces once, snapshots their resolved depth, and draws the
remaining translucent materials in Three's usual order. Nebula ray integration
stops at the sampled surface instead of blending dust behind a solid over it.
The depth snapshot is separate from the active render target. With no visible
in-view nebula the pass follows the ordinary single-render path. Dispose the
pass before its composer; it owns only depth textures it attached itself.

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
within the existing galaxy support radius and reuse the same geometry, noise
texture and program. Quality levels retain 16/32/48 density integration samples.

- `planetMaterial`, `atmosphereMaterial`, `ringMaterial`, `starMaterial` return
  Three.js materials. Dispose them after use. Texture arguments are borrowed.
- `createNebula(options)` and `createBlackHole(options)` return groups exposing
  `userData.update(camera, seconds, {quality})` and `userData.dispose()`.
  Nebula update also accepts visibility; black holes expose `setVisibility`
  and `setSkyTransform`. Shared noise survives until its final user releases it.
  Injected sky textures remain caller-owned.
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
  Both groups expose idempotent `userData.dispose()`.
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
Custom or wrapped providers remain uncached; exported `sampleGalaxy` always
returns independent arrays. The byte ceiling counts retained position/color/size
arrays, not total application RAM or GPU memory. An oversized batch renders
without caching; `dispose()` releases cached references. Numeric stats expose
`sampleCacheLimit`, `sampleCacheBytes`, `sampleCacheEntries`, `sampleCacheHits`
and `sampleGenerations`. First-time sampling and geometry rebuilding still occur.

The canonical V3 renderer, selected only by
`createCosmos({structures: true, descriptorProvider: describeCosmicStructures,
gridCells: COSMIC_GRID_CELLS, seed})` with the raw built-in provider, fades each
whole structure by the distance to its spherical support:
`max(0, distance(camera, center) - radius)`. It remains fully visible through
80 million units and fades to zero at 100 million. The parent and each child use
their own support; the same weight drives tracer points and emission. This is
not a per-point or per-ray-sample distance cutoff: with the maximum 42-million
radius, far-side light can extend to 184 million units. The fixed 5³ streaming
neighborhood, seeds, physical coordinates and opaque occlusion are unchanged.

This path adds one float descriptor index (4 bytes per point, in both its CPU
array and GPU buffer) and a reused 432-byte visibility table per cosmos instance.
It adds no dependencies or draw calls. The separate 8 MiB sample-cache ceiling
above does not include these arrays or total RAM. Custom and wrapped providers,
other grid sizes and legacy calls retain their existing per-sample fading and
are not subject to a new 108-descriptor limit. Direct
`createGalaxyHaze({structures: true})` calls also retain their previous path.

For an ordinary V3 parent galaxy, `describeGalaxyAppearance(descriptor).portrait`
describes a seeded stellar association. To render it, attach that value as
`portrait` on the renderer's copy of the descriptor. Its `anchor` and cell
centers are in the galaxy's local XYZ frame, in units of the parent radius;
each cell has a unit major axis and major/minor standard deviations.
`sampleGalaxy` then distributes a fraction of the existing point budget along
the association, including compact subclusters with coherent stellar tint.
Only its brightest members get a wider stellar point-spread function. The same cells contribute a clipped diffuse column in the
existing haze draw. Old shells and tidal streams emphasize resolved stars;
only the disk ridge and nursery use the patchy, three-dimensional gas field. These are visual approximations with no
new celestial bodies, gravity or collisions. Omitting the descriptor's
`portrait` retains the original stellar sample and emission.

Galaxy emission uses 16/32/48 bounded disk samples for low/auto/high quality.
The smooth core is integrated separately with samples concentrated around the
closest point of the ray. Dust uses mip filtering; analytic spiral arms are
filtered over the ray/pixel footprint while preserving their periodic mean
brightness. These rendering changes do not reseed descriptors or star positions.
Subpixel detail may differ by quality; the spatial layout remains the same.

Generation uses artistic placement. Volume and black-hole rendering uses optical
approximations. Camera depth compression and local gravity do not form a
physically consistent galaxy-to-planet simulation.

## Bloom composition

`createBloomPass({strength = .35, radius = .65, threshold = 1})` returns the
existing Three.js `UnrealBloomPass`, initially at 1 by 1 pixels for the composer
to size. Native `strength`, `radius`, `threshold`, `enabled`, `setSize` and render
behavior remain available. Both the standalone view and integrating hosts use
this factory as the owner of discrete bloom normalization.

Each finite separable Gaussian kernel is divided by its actual
`centerWeight + 2 * sum(gaussianWeights)`, without moving its paired tap offsets.
The installed Three.js 0.186.1 composite multiplies by 3; its five factors
`[1, .8, .6, .4, .2]` and their `1.2 - factor` complements each sum to 3.
Neutral tint coefficients divide that composite gain by 9. Thus a constant,
neutral HDR field above the high-pass transition receives an added bloom DC
fraction equal to `strength` for every radius in the existing 0–1 domain,
subject to upload/render rounding. Radius still controls the spatial mixture;
threshold and its transition still determine which light enters bloom.

This is a global artistic optical-operator change, including bloom from solid
bodies, nebulae and black holes. It does not change scene order, depth, PSF,
source budgets, samples or the near-observer variance of point proxies. It does
not establish energy conservation for arbitrary finite images, physical light
transport, GPU performance or visual acceptance. Directly changing the returned
pass's tint coefficients changes this neutral per-channel DC contract.
`dispose()` retains native cleanup, also releases the high-pass material omitted
by Three.js 0.186.1, and is idempotent. No extra targets or render passes are added.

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

`evaluateBodyState(body, timeSeconds)` adds the fixed `body.position` focus to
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

## Experimental finite spatial galactic medium

On the development branch, `createSpatialGalacticMedium(options)` and
`createSpatialGalacticMediumTask(options)` construct revision 3 fields. They do
not replace the existing revision 2 disk constructor or the stock catalogue.
This is an unpublished rendering experiment, without visual or performance
acceptance implied by the API.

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

For `createGalaxyHaze({structures: true})`, procedural nebula descriptors without
a `medium` use a separate finite absorption/emission approximation. Their
96-cell periodic lattice corners are evaluated from the world seed in the shader.
Descriptor seeds choose fixed domains and phases. Each view ray uses at most 128 nodes on a fixed
complete-hull grid. Support boxes only skip empty cells; entering another box
does not redistribute samples. The density gradient includes domain warping and
erosion. This path is an artistic optical model, not a fluid solver, and is
independent of the galactic-medium star capacity and the standalone nebula API.

These are artist-defined emission/extinction measures, not mass, an observed
star catalogue, fluid evolution or N-body physics. Grid quadrature, trilinear
reconstruction, half-float upload and radiative-transfer integration each have
finite approximation error. A matching total luminosity does not imply equal
local density, equal finite star realizations or equal received image flux.

### Local solid outcrops (unreleased candidate)

`src/natural-ring.js` provides a seeded, static annular field with finite
micrograin support; `src/rocky-surface.js` provides attached spherical outcrops.
These are artistic scene-unit geometry, not orbital, geological or N-body
solvers. Callers can supply a prepared closed fine-mesh catalogue. Game assets,
URLs, image decoding and publisher licences remain application responsibilities.
The optional Three adapters borrow that catalogue and own their instance
buffers/material wrappers; the catalogue must outlive the field and renderer.

Natural-ring grains add a procedural ice-joint material normal in grain-local
physical coordinates (2.6/3.7/5.1 scene-unit bands). Pixel derivatives filter
unresolved bands; the combined slope is bounded below 0.65 before projection.
This is authored surface relief, not displacement or fractured-ice physics.
It adds one vec3 varying and scalar shader work, with no texture, geometry,
population or optical-area changes. GPU cost remains device dependent.

Near-ring views use authored projected coverage for the unresolved medium past
`NATURAL_RING_GRAIN_LOD.fadeEnd`. Distance to the finite annular slab blends this
rule across the existing grain handoff. Near transfer stays intact; far color
and opacity use the same positive view-normal weight. Density, geometry,
collision, population, Sun transfer and ray endpoints stay unchanged. This
changes angular display extinction, not physical mass or coverage. CPU
`naturalRingTransfer` still reports the unmodified volumetric transfer; this
observer rule belongs to GLSL. It adds scalar partition arithmetic and one
exponential per active cell, with no extra texture, geometry or frame allocation.

Both fields expose complete bounds queries with caller-owned reusable
workspaces. Exceeding the declared cell/result budget throws `SolidQueryFailure`;
no truncated list is valid. Copy public snapshots at the call boundary when
they must outlive workspace reuse. Instance destruction releases owned GPU
resources, never borrowed images or source meshes. The application must also
dispose each field and its asset owner after all consumers retire.

CPU terrain meshes now support 8192 vertices and 16384 faces. The existing
GPU habitat transport remains separately limited to 2048 vertices, 4096 faces
and 2048 nodes per patch. This does not enable global fine terrain. Point-ray
CCD retains finite face provenance at shared edges; positive-radius contacts
keep their existing distance/normal calculation.

Positive-radius mesh sweeps can shorten their remaining root traversal after
the original start is strictly outside and an authoritative distance sample is
strictly inside the same solid plus sphere. This proves an upper contact time;
it does not itself return a hit. Earlier roots and the existing entering,
tangent and safe-point checks still determine the result. The contact-distance
tolerance also bounds this proof against coordinate cancellation. Separate
instance scratch protects the active traversal. Root and query budgets remain
unchanged; paths without an interior witness can still fail explicitly.

`createCosmicBodies` accepts an optional borrowed `stellarTexture` with
`photosphereMaterial: {uvRect, linearLumaMean, tileGranules, maxLod}`. The host
owns image decoding, attribution, the crop and intensity calibration. The
renderer samples local intensity in fixed body coordinates, blends three
projections and filters unresolved detail to its mean. It does not infer
temperature or evolve a fluid. Photo mode replaces the legacy spherical image
modulation; omitting it retains the procedural material. Mirror tiling and
projection blends can soften or repeat detail. The engine never disposes the
borrowed image, and its caller must retain that image until scene retirement.

Macro stellar giants add body-fixed photospheric forms above the granulation
scale. Warm giants show broad convective lanes and concentrated dark regions.
Blue-white giants show narrower sheared bands. Seeded prominence ribbons use
the descriptor's existing axes and radii, and their emissive contribution ends
at the opaque photosphere or nearer scene depth. These layers model visual
appearance and share the existing opaque sphere and optical overlay passes.

The optional rocky contact-shadow owner uses one 2048-square depth/R8 target
(20 MiB), an 8-unit texel and a bounded coverage region. It does not provide
global terrain shadows. Repeated disposal is idempotent, and render-target,
viewport and scissor state are restored after offscreen draws and failures.
