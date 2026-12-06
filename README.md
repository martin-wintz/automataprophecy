# Automata Prophecy

A collection of small VR worlds that run in the browser. Everything is made in code.

- `index.html` is the collection.
- `vignettes/<name>/` holds one world each: `index.html` and `scene.js`.
- `lib/world.js` is the shared runtime: renderer, walking on desktop, touch and headset, the entry screen. A vignette can ask for `ride: true`: the visitor is seated and carried, and the vignette moves `world.mount`.
- `lib/build.js` is the procedural geometry builder.
- `lib/pack.js` and `lib/catalog.js` are the pack, a parked idea: things found in one vignette, carried to the others. Nothing uses it at the moment.
- `lib/three/` is a vendored copy of three.js.
- `archive/` is the 2021 graphic novel site. The blog and `twafinc/` are unchanged.

## Looking at a world without a headset

```
node tools/harness.mjs the-still-lake            # everything
node tools/harness.mjs the-still-lake shots --only=path --size=1600x900
node tools/harness.mjs the-still-lake check perf
```

Output lands in `out/<vignette>/`. Modes: `shots` (named viewpoints and a contact sheet), `fly` (frames along a path),
`stereo` (a two-eye render), `xr` (presses Enter in VR against an emulated headset; needs `npm install`), `perf` (draw calls and triangles against a headset budget), `check` (scene sanity and shader errors).
A vignette opts in by filling `world.shots` and `world.flights`. In a ride, a shot can be taken from the seat at a moment: `{ ride: true, look: [yaw, pitch], time }`, and a flight can be `{ ride: true, from, to, look }`. Needs Node with Playwright and, for contact sheets, ImageMagick.

To walk a world locally, serve the repo root with any static server and open `/vignettes/the-still-lake/`.
The site itself is still built by Jekyll, which copies these files through untouched.

## Publishing

Every push to `master` builds the site with Jekyll and publishes it to GitHub Pages (`.github/workflows/pages.yml`).
It is live at https://martin-wintz.github.io/automataprophecy/ about a minute later.
The old CircleCI to S3 pipeline from 2021 is retired; automataprophecy.com still points at the old S3 copy until its DNS is moved.
