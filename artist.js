// The "artist": an AI model (Informative Drawings, see vendor/) that draws a
// photo as line art. Runs in a Web Worker, entirely on this device.
//
// Messages in:
//   { id, type: 'run', rgba, w, h }  -> { id, lines: Uint8Array (0 = ink, 255 = paper) }
//   { id, type: 'compose', full, faces, W, H, detail, thick } -> { id, w, h, rgba }
// While loading it also sends { id, progress: 0..1 }.
'use strict';
importScripts('vendor/ort.wasm.min.js', 'lineart.js'); // lineart.js for its blur helpers

const FILES = { model: ['vendor/contour_fp32.onnx', 17185981], wasm: ['vendor/ort-wasm-simd-threaded.wasm', 14848852] };
const CACHE = 'artist-v1';
let session = null;

// Kept in the browser's cache so the big download happens once.
async function getFile([url, size], onBytes) {
  const cache = await caches.open(CACHE).catch(() => null);
  const hit = cache && await cache.match(url);
  if (hit) { onBytes(size); return hit.arrayBuffer(); }
  const res = await fetch(url);
  if (!res.ok) throw new Error('download failed');
  const reader = res.body.getReader(), out = new Uint8Array(size);
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > size) throw new Error('unexpected file size');
    out.set(value, at); at += value.length; onBytes(value.length);
  }
  if (at !== size) throw new Error('download incomplete');
  if (cache) await cache.put(url, new Response(out)).catch(() => {});
  return out.buffer;
}

async function load(id) {
  if (session) return;
  const total = FILES.model[1] + FILES.wasm[1];
  let got = 0, shown = -1;
  const onBytes = n => {
    got += n;
    const pct = Math.floor(100 * got / total);
    if (pct !== shown) { shown = pct; self.postMessage({ id, progress: pct / 100 }); }
  };
  const [model, wasm] = await Promise.all([getFile(FILES.model, onBytes), getFile(FILES.wasm, onBytes)]);
  ort.env.wasm.numThreads = 1; // more threads need headers GitHub Pages can't send
  ort.env.wasm.wasmPaths = new URL('vendor/', self.location.href).href;
  ort.env.wasm.wasmBinary = wasm;
  session = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'] });
}

async function run({ id, rgba, w, h }) {
  await load(id);
  const px = new Uint8ClampedArray(rgba), n = w * h, x = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) x[k * n + i] = px[i * 4 + k] / 255;
  const res = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, h, w]) });
  const y = res[session.outputNames[0]].data, lines = new Uint8Array(n);
  for (let i = 0; i < n; i++) lines[i] = Math.max(0, Math.min(255, y[i] * 255));
  return lines;
}

/* ---------- Tidying the drawing for coloring ---------- */
const grow = (b, w, h, r) => boxBlur(b, w, h, r).map(v => v > 0.002 ? 1 : 0);
const shrinkBy = (b, w, h, r) => boxBlur(b, w, h, r).map(v => v > 0.998 ? 1 : 0);

// Solid black areas can't be colored in, so keep only their outline.
// The model's lines are 3 to 5 pixels wide at any picture size, so these sizes are fixed.
function hollow(ink, w, h) {
  const r = 3;
  let b = ink.map(v => v > 0.45 ? 1 : 0);
  b = shrinkBy(grow(b, w, h, 1), w, h, 1);        // close pinholes and fine hatching
  const solid = grow(shrinkBy(b, w, h, r), w, h, r);
  const inside = shrinkBy(solid, w, h, 2);
  dropSpecks(inside, w, h, 9); // too small to color, so leave those black
  for (let i = 0; i < ink.length; i++) if (solid[i]) ink[i] = inside[i] ? 0 : 1;
}

// Remove marks shorter than minLen.
function dropSpecks(ink, w, h, minLen) {
  const n = w * h, seen = new Uint8Array(n), keep = new Float32Array(n), q = new Int32Array(n);
  for (let s = 0; s < n; s++) {
    if (seen[s] || ink[s] <= 0.42) continue;
    let head = 0, tail = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
    q[tail++] = s; seen[s] = 1;
    while (head < tail) {
      const i = q[head++], x = i % w, y = (i / w) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++)
        for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
          const j = yy * w + xx;
          if (!seen[j] && ink[j] > 0.42) { seen[j] = 1; q[tail++] = j; }
        }
    }
    if (Math.max(x1 - x0, y1 - y0) >= minLen) for (let k = 0; k < tail; k++) keep[q[k]] = 1;
  }
  const near = grow(keep, w, h, 1);
  for (let i = 0; i < n; i++) if (!near[i]) ink[i] = 0;
}

function tidy(map, minLen, sigma, openUp) {
  const { w, h, data } = map, ink = new Float32Array(w * h);
  for (let i = 0; i < ink.length; i++) ink[i] = 1 - data[i] / 255;
  if (openUp) hollow(ink, w, h);
  dropSpecks(ink, w, h, minLen);
  return gaussBlur(ink, w, h, sigma);
}

function compose({ full, faces, W, H, detail, thick }) {
  const out = new Uint8ClampedArray(W * H * 4).fill(255);
  const put = (o, v, cut) => {
    const t = Math.min(1, Math.max(0, (v - cut + 0.08) / 0.16));
    out[o] = out[o + 1] = out[o + 2] = 255 * (1 - t * t * (3 - 2 * t));
  };
  const unit = Math.max(full.w, full.h) / 1024;
  const f = tidy(full, 4 + 48 * (1 - detail) ** 2 * unit, (0.8 + 0.7 * thick) * unit, true);
  const cut = 0.52 - 0.34 * thick;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
    put((y * W + x) * 4, sample(f, full.w, full.h, (x + 0.5) * full.w / W - 0.5, (y + 0.5) * full.h / H - 0.5), cut + 0.07);

  // Close-ups of faces go on top. All positions are fractions of the page width.
  for (const c of faces) {
    const g = tidy(c, 3 + 16 * (1 - detail) ** 2, 0.7 + 0.8 * thick, false);
    const sx = c.w / (c.cw * W), sy = c.h / (c.ch * W);
    for (let y = Math.max(0, Math.floor((c.y - c.ry) * W)); y < Math.min(H, (c.y + c.ry) * W); y++)
      for (let x = Math.max(0, Math.floor((c.x - c.rx) * W)); x < Math.min(W, (c.x + c.rx) * W); x++) {
        if (((x / W - c.x) / c.rx) ** 2 + ((y / W - c.y) / c.ry) ** 2 > 1) continue;
        put((y * W + x) * 4, sample(g, c.w, c.h, (x + 0.5 - c.cx * W) * sx - 0.5, (y + 0.5 - c.cy * W) * sy - 0.5), cut);
      }
  }
  return { w: W, h: H, rgba: out.buffer };
}

self.onmessage = async ({ data: m }) => { // replaces the handler lineart.js set
  try {
    if (m.type === 'run') {
      const lines = await run(m);
      self.postMessage({ id: m.id, lines }, [lines.buffer]);
    } else {
      const r = compose(m);
      self.postMessage({ id: m.id, ...r }, [r.rgba]);
    }
  } catch (e) {
    self.postMessage({ id: m.id, error: String(e && e.message || e) });
  }
};
