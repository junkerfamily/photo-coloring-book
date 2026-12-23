// Turns a photo into coloring-book line art. Runs as a Web Worker so the page
// stays responsive.
//
// Steps: stretch the contrast -> smooth away texture but keep edges (guided
// filter) -> find edges in brightness and color at a fine and a coarse scale ->
// keep fine edges that also show up at the coarse scale (shapes, not texture)
// -> fill gaps with coarse edges (soft outlines) -> drop short bits -> draw
// what is left as even marker strokes at 2x size.
//
// In:  { id, key, rgba?, w, h, detail 0..1, thick 0..1 }
//      rgba is only needed the first time a given `key` (photo) is sent.
// Out: { id, w, h, rgba }
//
// { id, type: 'gray', rgba, w, h } gives { id, gray: Uint8Array } instead.

'use strict';

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += src[o + Math.min(w - 1, Math.max(0, i))];
    for (let x = 0; x < w; x++) {
      tmp[o + x] = sum / (2 * r + 1);
      sum += src[o + Math.min(w - 1, x + r + 1)] - src[o + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += tmp[Math.min(h - 1, Math.max(0, i)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / (2 * r + 1);
      sum += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

function gaussKernel(sigma) {
  const r = Math.max(1, Math.ceil(sigma * 2.5));
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) s += k[i + r] = Math.exp(-i * i / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i] /= s;
  return k;
}

function gaussBlur(src, w, h, sigma) {
  const k = gaussKernel(sigma), r = (k.length - 1) / 2;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += k[i + r] * src[y * w + Math.min(w - 1, Math.max(0, x + i))];
    tmp[y * w + x] = s;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += k[i + r] * tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x];
    out[y * w + x] = s;
  }
  return out;
}

// Edge-preserving smoothing: flattens skin, fabric and grass, keeps outlines.
function guidedFilter(I, w, h, r, eps) {
  const n = w * h, sq = new Float32Array(n);
  for (let i = 0; i < n; i++) sq[i] = I[i] * I[i];
  const m = boxBlur(I, w, h, r), m2 = boxBlur(sq, w, h, r);
  const a = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = Math.max(0, m2[i] - m[i] * m[i]);
    a[i] = v / (v + eps);
    b[i] = m[i] * (1 - a[i]);
  }
  const ma = boxBlur(a, w, h, r), mb = boxBlur(b, w, h, r);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = ma[i] * I[i] + mb[i];
  return out;
}

function sample(f, w, h, x, y) {
  if (x < 0) x = 0; else if (x > w - 1.001) x = w - 1.001;
  if (y < 0) y = 0; else if (y > h - 1.001) y = h - 1.001;
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * w + x0;
  return (f[i] * (1 - fx) + f[i + 1] * fx) * (1 - fy) + (f[i + w] * (1 - fx) + f[i + w + 1] * fx) * fy;
}

function prepare(rgba, w, h) {
  const n = w * h;
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    L[i] = 0.3 * r + 0.59 * g + 0.11 * b;
    hist[L[i] | 0]++;
  }
  let lo = 0, hi = 255;
  for (let c = 0; lo < 255 && (c += hist[lo]) < n * 0.005;) lo++;
  for (let c = 0; hi > 0 && (c += hist[hi]) < n * 0.005;) hi--;
  const span = Math.max(50, hi - lo);
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    // Color differences, so red on green still has an outline.
    A[i] = 0.55 * (r - g) / span;
    B[i] = 0.35 * ((r + g) / 2 - b) / span;
    L[i] = Math.pow(Math.min(1, Math.max(0, (L[i] - lo) / span)), 0.75);
  }
  const unit = Math.max(w, h) / 1100, r = Math.max(2, Math.round(4 * unit));
  const chans = [L, A, B].map(c => guidedFilter(guidedFilter(c, w, h, r, 0.006), w, h, r, 0.004));
  return {
    w, h, unit,
    fine: edges(chans, w, h, 1.7 * unit),
    coarse: edges(chans, w, h, 5 * unit),
  };
}

// Edge strength (about the contrast across the edge, 0..1), direction, and the
// thin ridge of pixels where the strength peaks.
function edges(chans, w, h, sigma) {
  const n = w * h;
  const E = new Float32Array(n), F = new Float32Array(n), G = new Float32Array(n);
  for (const c of chans) {
    const g = gaussBlur(c, w, h, sigma);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x, gx = (g[i + 1] - g[i - 1]) / 2, gy = (g[i + w] - g[i - w]) / 2;
      E[i] += gx * gx; F[i] += gx * gy; G[i] += gy * gy;
    }
  }
  const e = gaussBlur(E, w, h, sigma * 0.6), f = gaussBlur(F, w, h, sigma * 0.6), g = gaussBlur(G, w, h, sigma * 0.6);
  const mag = new Float32Array(n), nx = new Float32Array(n), ny = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const d = Math.sqrt((e[i] - g[i]) ** 2 + 4 * f[i] * f[i]);
    mag[i] = Math.sqrt((e[i] + g[i] + d) / 2) * sigma * 2.5;
    const t = 0.5 * Math.atan2(2 * f[i], e[i] - g[i]);
    nx[i] = Math.cos(t); ny[i] = Math.sin(t);
  }
  const ridge = new Uint8Array(n);
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x, m = mag[i];
    if (m > 0.01 && m >= sample(mag, w, h, x + nx[i], y + ny[i]) && m > sample(mag, w, h, x - nx[i], y - ny[i])) ridge[i] = 1;
  }
  return { mag, nx, ny, ridge };
}

// Connected runs of `on` pixels: keep those long enough with a strong enough spot.
function keepRuns(on, strength, high, minLen, w, h) {
  const n = w * h, seen = new Uint8Array(n), keep = new Uint8Array(n), q = new Int32Array(n);
  for (let i0 = 0; i0 < n; i0++) {
    if (seen[i0] || !on[i0]) continue;
    let head = 0, tail = 0, peak = 0;
    q[tail++] = i0; seen[i0] = 1;
    while (head < tail) {
      const i = q[head++], x = i % w, y = (i / w) | 0;
      if (strength[i] > peak) peak = strength[i];
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++)
        for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
          const j = yy * w + xx;
          if (!seen[j] && on[j]) { seen[j] = 1; q[tail++] = j; }
        }
    }
    if (peak > high && tail >= minLen) for (let k = 0; k < tail; k++) keep[q[k]] = 1;
  }
  return keep;
}

function lineArt(p, detail, thick) {
  const { w, h, unit, fine, coarse } = p, n = w * h;

  // Fine edges, judged mostly by whether they matter at the coarse scale.
  const mix = 0.12 + 0.35 * detail;
  const low = 0.13 * Math.pow(0.22, detail);
  const str = new Float32Array(n), on = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (fine.ridge[i]) {
    str[i] = Math.pow(fine.mag[i], mix) * Math.pow(coarse.mag[i], 1 - mix);
    if (str[i] > low) on[i] = 1;
  }
  const minLen = (75 - 50 * detail) * unit;
  const keep = keepRuns(on, str, low * 1.8, minLen, w, h);

  // Soft outlines the fine pass missed.
  const near = boxBlur(Float32Array.from(keep), w, h, Math.round(5 * unit));
  const on2 = new Uint8Array(n), lowC = low * 1.15;
  for (let i = 0; i < n; i++) if (coarse.ridge[i] && near[i] < 1e-4 && coarse.mag[i] > lowC) on2[i] = 1;
  const keep2 = keepRuns(on2, coarse.mag, lowC * 1.5, minLen * 0.8, w, h);

  // Draw every kept pixel as a soft dot, then cut at a fixed level: an even,
  // rounded stroke. Diagonal runs have fewer pixels, so they get more weight.
  const ink = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const e = keep[i] ? fine : keep2[i] ? coarse : null;
    if (e) ink[i] = 1 / Math.max(Math.abs(e.nx[i]), Math.abs(e.ny[i]));
  }
  const s = (1.2 + 1.6 * thick) * unit;
  const soft = gaussBlur(ink, w, h, s), cut = 0.5 / (s * 2.507);

  const W = w * 2, H = h * 2, out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = sample(soft, w, h, x / 2 - 0.25, y / 2 - 0.25) / cut;
    const t = Math.min(1, Math.max(0, (v - 0.8) / 0.4));
    const o = (y * W + x) * 4;
    out[o] = out[o + 1] = out[o + 2] = 255 * (1 - t * t * (3 - 2 * t)); out[o + 3] = 255;
  }
  return { w: W, h: H, rgba: out };
}

// A softened black and white copy of the photo, for shading under the lines.
function grayPhoto(rgba, w, h) {
  const n = w * h, L = new Float32Array(n), hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) hist[(L[i] = 0.3 * rgba[i * 4] + 0.59 * rgba[i * 4 + 1] + 0.11 * rgba[i * 4 + 2]) | 0]++;
  let lo = 0, hi = 255;
  for (let c = 0; lo < 255 && (c += hist[lo]) < n * 0.01;) lo++;
  for (let c = 0; hi > 0 && (c += hist[hi]) < n * 0.01;) hi--;
  const span = Math.max(50, hi - lo);
  for (let i = 0; i < n; i++) L[i] = Math.min(1, Math.max(0, (L[i] - lo) / span));
  const r = Math.max(2, Math.round(Math.max(w, h) / 360));
  const soft = guidedFilter(L, w, h, r, 0.003), out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.min(255, Math.max(0, soft[i] * 255));
  return out;
}

let cache = { key: null, prep: null };

if (typeof self !== 'undefined' && typeof window === 'undefined') {
  self.onmessage = ({ data: m }) => {
    try {
      if (m.type === 'gray') {
        const gray = grayPhoto(new Uint8ClampedArray(m.rgba), m.w, m.h);
        self.postMessage({ id: m.id, gray }, [gray.buffer]);
        return;
      }
      if (m.rgba) cache = { key: m.key, prep: prepare(new Uint8ClampedArray(m.rgba), m.w, m.h) };
      if (cache.key !== m.key) throw new Error('photo not loaded');
      const r = lineArt(cache.prep, m.detail, m.thick);
      self.postMessage({ id: m.id, w: r.w, h: r.h, rgba: r.rgba.buffer }, [r.rgba.buffer]);
    } catch (e) {
      self.postMessage({ id: m.id, error: String(e.message || e) });
    }
  };
}
if (typeof module !== 'undefined') module.exports = { prepare, lineArt };
