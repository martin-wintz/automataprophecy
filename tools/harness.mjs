#!/usr/bin/env node
// The harness: lets the builder look at a world without a headset.
//
//   node tools/harness.mjs <vignette> [shots] [fly] [check] [perf] [stereo] [xr]
//        [--only=name,name] [--size=1280x720] [--time=20] [--reveal=0.5] [--take=name] [--frames=12]
//
// With no mode given it runs all of them. Output goes to out/<vignette>/.
//
//   shots   one PNG per named viewpoint in world.shots, plus a contact sheet
//   fly     frames along each path in world.flights, as a contact sheet
//   check   scene-graph sanity: NaNs, empty geometry, shader and console errors
//   perf    draw calls, triangles, programs, against a headset budget
//   stereo  a side-by-side pair through an ArrayCamera, the way a headset renders
//   test    runs the vignette's own scripted checks in world.tests (each returns { ok, detail })
//   xr      presses "Enter in VR" against an emulated headset and checks frames are drawn

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); }
catch { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); }

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const vignette = args.find((a) => !a.startsWith('--') && !['shots', 'fly', 'check', 'perf', 'stereo', 'xr', 'test'].includes(a));
if (!vignette) { console.error('usage: node tools/harness.mjs <vignette> [shots|fly|check|perf|stereo]'); process.exit(2); }
const modes = args.filter((a) => ['shots', 'fly', 'check', 'perf', 'stereo', 'xr', 'test'].includes(a));
const run = (m) => modes.length === 0 || modes.includes(m);
const opt = (k, d) => (args.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] || d;
const [W, H] = opt('size', '1280x720').split('x').map(Number);
const only = opt('only', '').split(',').filter(Boolean);
const TIME = Number(opt('time', '20'));
const REVEAL = opt('reveal', '');
const OUT = path.join(ROOT, 'out', vignette + (opt('take', '') ? '-' + opt('take', '') : ''));
fs.mkdirSync(OUT, { recursive: true });

// Budgets for a standalone headset. Triangles and draw calls are what the
// software renderer here can measure honestly; frame time it cannot.
const BUDGET = { calls: 150, triangles: 750_000, programs: 24 };

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error' || /THREE\.WebGL|shader/i.test(m.text())) consoleErrors.push(`[${m.type()}] ${m.text().slice(0, 1500)}`); });
page.on('pageerror', (e) => consoleErrors.push(`[pageerror] ${e.message}`));
page.on('requestfailed', (r) => consoleErrors.push(`[requestfailed] ${r.url()}`));

let failed = false;
const fail = (msg) => { failed = true; console.log('  FAIL ' + msg); };

const TAKE = opt('take', '');
await page.goto(`${base}/vignettes/${vignette}/?harness${TAKE ? '&take=' + TAKE : ''}`);
try { await page.waitForFunction(() => window.__world?.ready, null, { timeout: 60000 }); }
catch { console.log('World never became ready.'); consoleErrors.forEach((e) => console.log('  ' + e)); await browser.close(); server.close(); process.exit(1); }
if (REVEAL !== '') await page.evaluate((r) => { window.__world.revealOverride = r; }, Number(REVEAL));

const shoot = async (file) => fs.writeFileSync(file, Buffer.from((await page.evaluate(() => window.__world.renderer.domElement.toDataURL('image/png'))).split(',')[1], 'base64'));
const sheet = (files, out, cols) => {
  try { execFileSync('montage', [...files, '-tile', `${cols}x`, '-geometry', '640x360+4+4', '-background', '#111', '-fill', '#aaa', '-label', '%t', out], { stdio: 'ignore' }); return true; }
  catch { return false; }
};

if (run('shots')) {
  const dir = path.join(OUT, 'shots'); fs.mkdirSync(dir, { recursive: true });
  const shots = await page.evaluate(() => window.__world.shots);
  const files = [];
  for (const [name, s] of Object.entries(shots)) {
    if (only.length && !only.includes(name)) continue;
    await page.evaluate(([s, t]) => { const w = window.__world; w.stageOverride = s.stage ?? null; w.pose(s); w.frame(s.time ?? t); w.frame(s.time ?? t); w.stageOverride = null; }, [s, TIME]);
    const f = path.join(dir, `${name}.png`); await shoot(f); files.push(f);
  }
  console.log(`shots: ${files.length} written to ${path.relative(ROOT, dir)}`);
  if (files.length > 1 && sheet(files, path.join(OUT, 'shots.jpg'), 3)) console.log(`       contact sheet ${path.relative(ROOT, path.join(OUT, 'shots.jpg'))}`);
}

if (run('fly')) {
  const flights = await page.evaluate(() => window.__world.flights);
  for (const [name, fl] of Object.entries(flights)) {
    if (only.length && !only.includes(name)) continue;
    const dir = path.join(OUT, 'fly-' + name); fs.mkdirSync(dir, { recursive: true });
    const n = Number(opt('frames', '12')); const files = [];
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      if (fl.ride) {
        await page.evaluate(([fl, u]) => { const w = window.__world, t = fl.from + (fl.to - fl.from) * u; w.setSeat(fl.look || [0, 0], 70); w.frame(t); w.frame(t); }, [fl, u]);
        const f = path.join(dir, String(i).padStart(3, '0') + '.png'); await shoot(f); files.push(f);
        continue;
      }
      await page.evaluate(([keys, u, t]) => {
        const w = window.__world, V = w.THREE.Vector3;
        const pc = new w.THREE.CatmullRomCurve3(keys.map((k) => new V(...k.position)), false, 'centripetal');
        const lc = new w.THREE.CatmullRomCurve3(keys.map((k) => new V(...k.lookAt)), false, 'centripetal');
        const p = pc.getPoint(u), l = lc.getPoint(u);
        // a flight may carry a stage on every key, [build, fall], blended along the way
        if (keys[0].stage) { const f = u * (keys.length - 1), i = Math.min(keys.length - 2, Math.floor(f)), k = f - i;
          w.stageOverride = [0, 1].map((n) => keys[i].stage[n] + (keys[i + 1].stage[n] - keys[i].stage[n]) * k); } else w.stageOverride = null;
        w.setPose([p.x, p.y, p.z], [l.x, l.y, l.z], 70); w.frame(t); w.frame(t); w.stageOverride = null;
      }, [fl.keys, u, u * fl.seconds]);
      const f = path.join(dir, String(i).padStart(3, '0') + '.png'); await shoot(f); files.push(f);
    }
    const ok = sheet(files, path.join(OUT, `fly-${name}.jpg`), 4);
    console.log(`fly: ${name}, ${n} frames${ok ? ', sheet ' + path.relative(ROOT, path.join(OUT, `fly-${name}.jpg`)) : ''}`);
  }
}

if (run('stereo')) {
  const shots = await page.evaluate(() => window.__world.shots);
  const s = shots[only[0]] || Object.values(shots)[0];
  await page.evaluate(([s, t]) => {
    const w = window.__world, T = w.THREE;
    w.pose(s, 90); w.frame(s.time ?? t);
    const size = w.renderer.getSize(new T.Vector2());
    const cams = [-0.032, 0.032].map((dx, i) => {
      const c = new T.PerspectiveCamera(90, size.x / 2 / size.y, 0.1, w.camera.far);
      c.viewport = new T.Vector4(i * size.x / 2, 0, size.x / 2, size.y);
      w.camera.updateMatrixWorld(true);
      c.matrixWorld.copy(w.camera.matrixWorld).multiply(new T.Matrix4().makeTranslation(dx, 0, 0));
      c.matrixWorldInverse.copy(c.matrixWorld).invert();
      c.matrixAutoUpdate = false; c.matrixWorldAutoUpdate = false;
      return c;
    });
    const ac = new T.ArrayCamera(cams);
    ac.matrixWorld.copy(w.camera.matrixWorld); ac.matrixWorldInverse.copy(w.camera.matrixWorldInverse);
    ac.projectionMatrix.copy(cams[0].projectionMatrix);
    ac.matrixAutoUpdate = false; ac.matrixWorldAutoUpdate = false;
    w.renderer.render(w.scene, ac);
  }, [s, TIME]);
  await shoot(path.join(OUT, 'stereo.png'));
  console.log(`stereo: ${path.relative(ROOT, path.join(OUT, 'stereo.png'))}`);
}

if (run('perf')) {
  const shots = await page.evaluate(() => window.__world.shots);
  console.log('perf: (budget ' + JSON.stringify(BUDGET) + ')');
  let worst = { calls: 0, triangles: 0 };
  for (const [name, s] of Object.entries(shots)) {
    const r = await page.evaluate(([s, t]) => {
      const w = window.__world; w.pose(s, 70); t = s.time ?? t;
      w.frame(t);
      const t0 = performance.now(); for (let i = 0; i < 5; i++) w.frame(t + i / 60); { const gl = w.renderer.getContext(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); }
      const ms = (performance.now() - t0) / 5;
      const i = w.renderer.info;
      return { calls: i.render.calls, triangles: i.render.triangles, points: i.render.points, programs: i.programs.length, geometries: i.memory.geometries, textures: i.memory.textures, ms };
    }, [s, TIME]);
    worst.calls = Math.max(worst.calls, r.calls); worst.triangles = Math.max(worst.triangles, r.triangles); worst.programs = r.programs;
    console.log(`  ${name.padEnd(16)} calls ${String(r.calls).padStart(4)}  tris ${String(r.triangles).padStart(8)}  points ${String(r.points).padStart(5)}  programs ${r.programs}  software ms ${r.ms.toFixed(0)}`);
  }
  // stereo doubles everything a headset draws
  if (worst.calls * 2 > BUDGET.calls * 2) fail(`draw calls ${worst.calls} over budget ${BUDGET.calls}`);
  if (worst.triangles > BUDGET.triangles) fail(`triangles ${worst.triangles} over budget ${BUDGET.triangles}`);
  if (worst.programs > BUDGET.programs) fail(`shader programs ${worst.programs} over budget ${BUDGET.programs}`);
  fs.writeFileSync(path.join(OUT, 'perf.json'), JSON.stringify(worst, null, 2));
}

if (run('check')) {
  const report = await page.evaluate(() => {
    const w = window.__world, problems = [], names = [];
    let meshes = 0, verts = 0;
    w.scene.updateMatrixWorld(true);
    w.scene.traverse((o) => {
      if (o.matrixWorld.elements.some((e) => !Number.isFinite(e))) problems.push(`non-finite transform on "${o.name || o.type}"`);
      if (!(o.isMesh || o.isPoints || o.isLine)) return;
      meshes++; names.push(o.name || '(unnamed ' + o.type + ')');
      if (!o.name) problems.push(`unnamed ${o.type}; name it so reports are readable`);
      const g = o.geometry, pos = g?.attributes?.position;
      if (!pos || pos.count === 0) { problems.push(`empty geometry on "${o.name}"`); return; }
      verts += pos.count;
      for (const [k, a] of Object.entries(g.attributes)) {
        const arr = a.array; let bad = 0;
        for (let i = 0; i < arr.length; i++) if (!Number.isFinite(arr[i])) bad++;
        if (bad) problems.push(`${bad} non-finite values in ${k} of "${o.name}"`);
        if (a.count !== pos.count) problems.push(`attribute ${k} count ${a.count} != position count ${pos.count} on "${o.name}"`);
      }
      if (!g.boundingSphere) g.computeBoundingSphere();
      if (!Number.isFinite(g.boundingSphere.radius)) problems.push(`non-finite bounds on "${o.name}"`);
      if (g.boundingSphere.radius > w.camera.far) problems.push(`"${o.name}" is larger than the camera far plane`);
      if (!o.material) problems.push(`no material on "${o.name}"`);
    });
    const gl = w.renderer.getContext();
    const glErr = gl.getError();
    if (glErr) problems.push('WebGL error ' + glErr);
    for (const p of w.renderer.info.programs) if (p.diagnostics && !p.diagnostics.runnable) problems.push('shader failed: ' + p.name + ' ' + (p.diagnostics.fragmentShader?.log || p.diagnostics.vertexShader?.log || p.diagnostics.programLog));
    // a rendered frame that is one flat colour means something is badly wrong
    const px = new Uint8Array(4 * 64); const seen = new Set();
    const size = w.renderer.getDrawingBufferSize(new w.THREE.Vector2());
    w.frame(20);
    for (let i = 0; i < 64; i++) { gl.readPixels(Math.floor((i % 8 + .5) * size.x / 8), Math.floor((Math.floor(i / 8) + .5) * size.y / 8), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px, i * 4); seen.add(px[i * 4] >> 3 | (px[i * 4 + 1] >> 3) << 5 | (px[i * 4 + 2] >> 3) << 10); }
    if (seen.size < 4) problems.push(`frame is nearly a single colour (${seen.size} distinct samples)`);
    // Build the sound the way the Enter button does. Nothing here can listen, but a throw while wiring
    // the audio graph would otherwise leave the live page silent without a trace.
    let audio = 'none';
    if (w.audio) {
      // Vignettes catch their own audio errors and only warn, so listen for warnings too.
      const warned = [], warn = console.warn;
      console.warn = (...a) => { warned.push(a.map((x) => x?.message || String(x)).join(' ')); };
      try { const ctx = new (window.AudioContext || window.webkitAudioContext)(); w.audio(ctx); audio = 'built'; ctx.close?.(); }
      catch (e) { warned.push(String(e?.message || e)); }
      console.warn = warn;
      if (warned.length) { audio = 'failed'; problems.push('sound failed to build: ' + warned.join('; ').slice(0, 400)); }
    }
    return { problems, meshes, verts, names, audio, shots: Object.keys(w.shots).length, flights: Object.keys(w.flights).length, errors: w.errors };
  });
  console.log(`check: ${report.meshes} drawables, ${report.verts} vertices, ${report.shots} shots, ${report.flights} flights, sound ${report.audio}`);
  for (const p of [...report.problems, ...report.errors]) fail(p);
  for (const e of consoleErrors) fail(e);
  if (!report.shots) fail('no named shots; the harness has nothing to look at');
  if (!failed) console.log('  ok');
} else if (consoleErrors.length) { for (const e of consoleErrors) fail(e); }

if (run('test')) {
  const names = await page.evaluate(() => Object.keys(window.__world.tests || {}));
  if (names.length) console.log('test:');
  for (const n of names) {
    if (only.length && !only.includes(n)) continue;
    const r = await page.evaluate((n) => { try { return window.__world.tests[n](); } catch (e) { return { ok: false, detail: String(e?.stack || e) }; } }, n);
    console.log(`  ${r.ok ? 'ok  ' : 'FAIL'} ${n.padEnd(14)} ${r.detail || ''}`);
    if (!r.ok) failed = true;
  }
}

if (run('xr')) {
  // Enter VR for real against an emulated headset (npm i iwer), through the same button a person presses.
  const iwer = path.join(ROOT, 'node_modules/iwer/build/iwer.min.js');
  if (!fs.existsSync(iwer)) console.log('xr: skipped, run `npm install` first to get the headset emulator');
  else {
    const xp = await browser.newPage({ viewport: { width: W, height: H } });
    const xerr = [];
    xp.on('pageerror', (e) => xerr.push(e.message));
    await xp.addInitScript({ content: fs.readFileSync(iwer, 'utf8') + ';(() => { const d = new IWER.XRDevice(IWER.metaQuest3); d.installRuntime({ forceInstall: true }); window.__xrd = d; })();' });
    await xp.goto(`${base}/vignettes/${vignette}/${TAKE ? '?take=' + TAKE : ''}`);
    await xp.waitForFunction(() => window.__world?.ready, null, { timeout: 60000 });
    await xp.waitForFunction(() => !document.querySelector('.ap-vr').hidden, null, { timeout: 5000 }).catch(() => {});
    await xp.evaluate(() => document.querySelector('.ap-vr').click());
    await xp.waitForTimeout(4000);
    const during = await xp.evaluate(() => { const w = window.__world; return { presenting: w.renderer.xr.isPresenting, eyes: w.renderer.xr.getCamera().cameras.length, frames: w.xr.frames, errors: w.errors }; });
    // If the world has things to find: walk to the first, take it by hand, stow it over the shoulder, bring the pack out.
    if (await xp.evaluate(() => !!window.__world.pack?.things.find((t) => t.state !== 'kept'))) {
      const act = async (fn, ms) => { await xp.evaluate(fn); await xp.waitForTimeout(ms); };
      await act(() => { const w = window.__world, d = window.__xrd, t = w.pack.things.find((x) => x.state !== 'kept'); window.__thing = t;
        w.rig.position.set(t.home.x, 0, t.home.z + 0.6); w.look(0); d.position.set(0, 1.6, 0); }, 7000);
      await act(() => { const w = window.__world, l = w.rig.worldToLocal(window.__thing.mesh.position.clone()); window.__xrd.controllers.right.position.set(l.x, l.y, l.z); }, 1200);
      await act(() => window.__xrd.controllers.right.updateButtonValue('squeeze', 1), 1200);
      const held = await xp.evaluate(() => window.__thing.state);
      await act(() => window.__xrd.controllers.right.position.set(0.2, 1.65, 0.12), 1200);
      await act(() => window.__xrd.controllers.right.updateButtonValue('squeeze', 0), 1200);
      const kept = await xp.evaluate(() => window.__thing.state);
      await act(() => window.__xrd.controllers.right.updateButtonValue('squeeze', 1), 1200);
      const shelf = await xp.evaluate(() => Math.max(...window.__world.pack.hands.map((h) => h.shelf.children.length)));
      console.log(`xr: pack gesture: reach and squeeze -> ${held}; release over shoulder -> ${kept}; empty squeeze over shoulder shows ${shelf} item(s)`);
      if (held !== 'held') fail('could not take a thing by hand');
      if (kept !== 'kept') fail('releasing over the shoulder did not stow the thing');
      if (shelf < 1) fail('the pack did not show its contents');
    }
    // If the world is climbed: take the nearest hold with the right controller, pull down, and the body should rise.
    if (await xp.evaluate(() => !!window.__world.climb)) {
      const act = async (fn, ms) => { await xp.evaluate(fn); await xp.waitForTimeout(ms); };
      await act(() => { const w = window.__world, c = w.climb, h = c.holds.find((h) => h.kind === 'rung') || c.holds[0];
        const p = w.rig.worldToLocal(h.a.clone().lerp(h.b, 0.5)); window.__y0 = w.rig.position.y;
        window.__xrd.position.set(0, 1.6, 0); window.__xrd.controllers.right.position.set(p.x, p.y, p.z); window.__hp = p; }, 800);
      await act(() => window.__xrd.controllers.right.updateButtonValue('squeeze', 1), 600);
      const held = await xp.evaluate(() => window.__world.climb.state);
      await act(() => { const p = window.__hp; window.__xrd.controllers.right.position.set(p.x, p.y - 0.5, p.z); }, 600);
      const rose = await xp.evaluate(() => window.__world.rig.position.y - window.__y0);
      await act(() => window.__xrd.controllers.right.updateButtonValue('squeeze', 0), 1500);
      const after = await xp.evaluate(() => window.__world.climb.state);
      console.log(`xr: climb: squeeze on a rung -> ${held}; pull down 0.5 m -> body rose ${rose.toFixed(2)} m; let go -> ${after}`);
      if (held !== 'hanging') fail('a controller squeeze on a hold did not take it');
      if (Math.abs(rose - 0.5) > 0.08) fail('pulling down did not lift the body by the same amount');
      if (after !== 'standing') fail('letting go near the ground did not land');
    }
    await xp.evaluate(() => window.__world.renderer.xr.getSession()?.end());
    await xp.waitForTimeout(500);
    const summary = await xp.evaluate(() => window.__world.xr.summary);
    console.log(`xr: presenting ${during.presenting}, eyes ${during.eyes}, frames ${during.frames}. ${summary}`);
    if (!during.presenting) fail('never entered VR');
    if (during.eyes !== 2) fail(`expected 2 eye cameras, got ${during.eyes}`);
    if (during.frames < 2) fail('no frames drawn in VR');
    for (const e of [...during.errors, ...xerr]) fail(e);
    await xp.close();
  }
}

await browser.close();
server.close();
process.exit(failed ? 1 : 0);
