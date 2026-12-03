// Renders one stage of presentation/video-lab.html to a 1920x1080 MP4, frame by frame (no screen recording).
// Needs: ffmpeg, Node, playwright-core (npm i playwright-core in any folder, run from there) and a Playwright Chromium in ~/Library/Caches/ms-playwright.
// Usage: node export-stage.js st-eval 30 clips/03.mp4 '{"c":"synth","f":"ps2p","b":"grid","crt":true,"sp":0.6}'
// Stage ids: st-dust, st-dos, st-curve, st-eval, st-build, st-watch. Style keys: c = deep|synth|phosphor|amber|arctic|mono|nordic, f = vt|ps2p|silk|plex|grotesk|orbitron, b = glow|grid|stars|aurora|borealis|solid, sp = playback speed (default 0.6).
// Transition keys (same JSON): op = dos|dust, the opener in front of st-curve (it starts on that opener's last frame); x2 = a|b|s, how st-curve hands over to st-eval (a rug pull: page and space pulled to one side, then the tombola appears there, b page rolls into the sphere, s the old slit + flash). st-curve ends on st-eval's first frame and st-eval ends on st-build's first frame, so export 02, 03 and 04 from the same file state.
// usage: node export.js <stage-id> <fps> <out.mp4> ['{"c":"synth","f":"ps2p","b":"grid","crt":true}']
const { chromium } = require('playwright-core');
const { spawn } = require('child_process');
const path = require('path');
(async () => {
  const [,, id, fpsArg, out, THEMEARG] = process.argv;
  const fps = Number(fpsArg || 30);
  const exe = path.join(process.env.HOME, 'Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
  const b = await chromium.launch({ executablePath: exe });
  const p = await b.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5 });
  const errs = [];
  p.on('pageerror', e => errs.push(String(e)));
  await p.goto('file://' + path.join(__dirname, 'video-lab.html'));
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(500);
  if (THEMEARG) { await p.evaluate(o => window.__pvlTheme(o), JSON.parse(THEMEARG)); await p.waitForTimeout(400); }
  const dur = await p.evaluate(id => {
    for (const d of window.__pvl) d.playing = false;
    const el = document.getElementById(id);
    el.style.cssText += ';position:fixed;left:0;top:0;width:1280px;height:720px;z-index:99999;border-radius:0;outline:0;aspect-ratio:auto';
    const d = window.__pvl.find(r => r.el === el); d.fit(); d.reset(); return d.dur;
  }, id);
  await p.waitForTimeout(300);
  const sp = await p.evaluate(() => window.__pvlSpeed ? window.__pvlSpeed() : 1);
  const n = Math.round(dur / sp * fps);
  const ff = spawn('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps), '-i', '-',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '16', '-preset', 'medium', '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] });
  for (let i = 0; i <= n; i++) {
    const t = Math.min(dur, i / fps * sp);
    await p.evaluate(([id, t, dt]) => { const d = window.__pvl.find(r => r.el.id === id); d.t = t; d.render(t, dt); }, [id, t, sp / fps]);
    const buf = await p.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 1280, height: 720 } });
    if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once('drain', r));
  }
  ff.stdin.end();
  await new Promise(r => ff.on('close', r));
  console.log(`${id}: ${n + 1} frames, speed ${sp}, ${(dur / sp).toFixed(2)} s -> ${out}; page errors: ${errs.length ? errs.join(' | ') : 'none'}`);
  await b.close();
})();
