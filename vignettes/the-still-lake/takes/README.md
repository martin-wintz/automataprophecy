# The Still Lake: takes on the second stage

The first stage is the walk in: a film of water without edges, a ring of bowed
colossi (the shepherds' bodies, if they have any), an empty sky above and a
sky in the water that is not empty. It ends when the visitor stands inside the
ring of stones at the centre.

The second stage begins there. A *take* is one version of it: one file,
`takes/<name>.js`, chosen with `?take=<name>`. Takes exist so that several
versions can be built side by side and tried in a headset.

## What the second stage must do (Martin's direction)

1. **Build.** Standing in the stone ring, something builds, so subtly the
   visitor is not sure anything is happening. If they step out of the ring it
   drains away. Nothing at `uBuild` below about 0.3 should be noticeable in a
   single glance; at 1.0 a careful visitor is certain, a careless one is not.
2. **The point of no return.** When the build completes the visitor can no
   longer leave the ring. scene.js does this; the take should make the moment
   felt rather than announced.
3. **The fall.** Take the sense of scale the lake already has and crush the
   visitor with it, or let the world become tenuous and overwhelming. Strange,
   mathematical, alien. The colossi may move only in ways so slow or so
   indirect that the visitor doubts it; they never "come alive", never gesture,
   never look like animated characters. No faces, no text, no voices. Nothing
   glossy, nothing horror-movie. Awe with dread in it, not menace.
4. **An end.** At `uFall` = 1 the take holds its last state; scene.js then
   fades to dark and wakes the visitor at the edge of the lake again.

The visitor is in VR, standing, free to look anywhere, including straight up
and straight down. Every direction must hold up. Scale reads through parallax,
occlusion, fog and things passing overhead, far more than through brightness.
Do not move the visitor or the camera, and do not shake the horizon quickly:
slow motion of the whole world is fine and powerful, fast motion makes people
ill.

## The module

```js
export default {
  name: 'my-take',
  durations: { build: 80, fall: 150, hold: 25 },   // seconds, optional
  uniforms: { uMine: { value: 0 } },                // merged into every material
  glsl: `...`,                                      // see hooks below
  build(ctx) {},                                    // add geometry, once
  update(s) {},                                     // every frame
  audio(ctx, nodes) {},                             // once, when sound starts
  shots: { 'name': { position, lookAt, stage: [build, fall] } },
  flights: {},
};
```

`uBuild` (0..1) and `uFall` (0..1) are already uniforms in every shader, with
`uTime` (seconds), `uReveal` (1 at the centre, 0 far away) and `uEnd`.
The look of the take must be a function of `uBuild` and `uFall` (plus `uTime`
for small living motion), so that the harness can freeze it at any point.

### GLSL hooks

`glsl` is pasted into the shared header of every shader, vertex and fragment.
Declare your uniforms there. To take over a hook, `#define` its flag and
define the function:

| flag | function | where |
| --- | --- | --- |
| `TAKE_WARP` | `vec3 takeWarp(vec3 p)` | every vertex of every solid, glow, point and the water, after mirroring. The reflection arrives with y negated, so one warp bends both worlds. |
| `TAKE_SKY_BASE` | `vec3 takeSkyBase(vec3 col, vec3 d)` | inside `skyColor`, which lights and fogs everything. Change this and the whole world's light changes. `d.y >= 0`. |
| `TAKE_SKY` | `vec3 takeSky(vec3 col, vec3 d)` | the sky dome only, last. `d.y < 0` is the sky seen in the water. |
| `TAKE_FOG` | `float takeFog(float f, vec3 p, float dist)` | fog amount on solids. `p` is the flat, unmirrored position. |
| `TAKE_SOLID` | `vec3 takeSolid(vec3 col, vec3 p, vec3 N)` | lit colour of solids, before fog. |
| `TAKE_GRADE` | `vec3 takeGrade(vec3 col)` | every pixel, linear, before tone mapping. |

Available in the header: `hash11`, `hash21`, `vnoise`, and (after the hooks)
`skyColor`, `fogAmount`, `fogColor`. Hooks are compiled before `skyColor`, so
they cannot call it. `fwidth` and friends only exist in fragment shaders, and
the header is shared, so keep derivative calls out of `glsl` unless guarded.

The visitor stands within 5.2 m of the origin at eye height. The camera is not
warped, so a warp should leave the neighbourhood of the origin alone, or the
ground will leave their feet.

### build(ctx)

`ctx = { THREE, world, scene, U, mat, both, Builder, rng, curve, colossus,
heads, RING, solid, SHADERS }`

- `both(geometry, make, name)` adds a mesh to the world and to its reflection;
  `make(mirror)` returns the material. `solid` is the standard `make` for
  plated bodies: `both(B.geometry(), solid, 'my things')`. Returns `[up, down]`;
  set `down.renderOrder = 0` and `up.renderOrder = 3` (water is 2, sky -10,
  reflected glows 1, real points 4).
- `colossus(B, rand, base, fwd, H)` builds one bowed figure of height `H` into
  Builder `B` and records its head ring in `heads` (`{ c, n, R, H }`).
  The existing ones: 9 near (radius 640..870 m, 560..770 m tall, all bowed
  toward the centre) then 7 far (3200..7000 m out, 1500..3000 m tall, not all
  facing in). One colossus is about 30k vertices.
- `mat(vert, frag, uniforms, extra)` makes a ShaderMaterial that already has
  every shared uniform. `SHADERS` holds the stock sources if you want to build
  a variant.
- Solid shaders use the model matrix for position but not for normals, so
  rotate geometry in the Builder, not with `mesh.rotation`.
- Name every mesh; `check` fails on unnamed ones.

### update(s)

`s = { build, fall, after, committed, inside, ending, t, dt, world, U }`.
Set your own uniforms here. Keep it cheap; no allocation per frame.

### audio(ctx, { out, bus, verb, dry, lowpass })

Called once, on the first user gesture; it may never be called in the harness.
Connect sources to `bus` (dry + long reverb) or `verb`. Keep handles in module
scope and drive them from `update` with `setTargetAtTime`. Nobody can listen
to it here, so be conservative: summed gain under about 0.5, no sudden
onsets, nothing above 4 kHz that sustains. The existing bed is a low D drone,
filtered air, and a high D/A/E chord near the centre.

## Working on a take

```
node tools/harness.mjs the-still-lake check shots --take=<name> --only=build-out,fall-50-out,fall-100-up
node tools/harness.mjs the-still-lake shots --take=<name>          # all, with a contact sheet
node tools/harness.mjs the-still-lake fly --take=<name> --only=the-fall --frames=12
```

Output goes to `out/the-still-lake-<name>/` (`shots/*.png`, `shots.jpg`).
Look at the pictures; that is the whole point of the harness. Rendering here
is software and slow (a few seconds a frame), so ask for only what you need.
Stock shots frozen along the way: `build-out`, `build-up`, `fall-25-out`,
`fall-50-out|up|down`, `fall-75-out`, `fall-100-out|up|down`. Add your own
under `shots`. Compare against the same shot with `--take=none`.

## Budget

It has to hold 72 fps per eye on a Quest 3. The lake without a take is 12
draw calls and about 950k vertices. A take may add at most 8 draw calls and
400k vertices, no loops over more than about 12 iterations in a fragment
shader that covers the screen, no render targets, no post-processing passes.

## Rules for a shared tree

Several takes are built at once in one checkout. Touch only your own
`takes/<name>.js`. Do not edit scene.js, the harness, lib/, or another take;
if a hook is missing, work around it and say so in your report. Do not commit.
