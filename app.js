'use strict';
const $ = id => document.getElementById(id);
const FONT = '"Arial Rounded MT Bold", ui-rounded, "Hiragino Maru Gothic ProN", "Varela Round", "Trebuchet MS", system-ui, sans-serif';
const PHOTO_SIZE = 1100; // longest side the line drawing is worked out at

/* ---------- Heading, colored in with crayons ---------- */
{
  const colors = ['#ff7d78', '#ffd84a', '#6fd08c', '#79bdfb', '#c9a2f2', '#ffac5c'];
  let n = 0;
  for (const word of ['My', 'Coloring', 'Book']) {
    const w = document.createElement('span');
    w.className = 'word';
    for (const ch of word) {
      const s = document.createElement('span');
      s.textContent = ch;
      // The last word is still waiting to be colored.
      s.style.setProperty('--c', word === 'Book' && ch !== 'B' ? '#fff' : colors[n % colors.length]);
      s.style.setProperty('--r', [-4, 3, -2, 4, -3, 2][n % 6] + 'deg');
      w.append(s); n++;
    }
    w.setAttribute('aria-hidden', 'true');
    document.querySelector('h1').append(w, ' ');
  }
}

/* ---------- Saving on this device ---------- */
const db = new Promise((ok, no) => {
  const r = indexedDB.open('coloring-book', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('pages', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
async function store(mode, fn) {
  const t = (await db).transaction('pages', mode), r = fn(t.objectStore('pages'));
  return new Promise((ok, no) => {
    t.oncomplete = () => ok(r && r.result);
    t.onerror = t.onabort = () => no(t.error);
  });
}
const putPages = (...list) => store('readwrite', s => { list.forEach(p => s.put(p)); })
  .catch(() => toast('This device is out of room, so the page may not be here next time.'));

// page: { id, order, photo: Blob, art: Blob, w, h, detail, thick, strokes, caption }
let pages = [];

/* ---------- Small helpers ---------- */
let toastTimer;
function toast(text, undo) {
  const [span, btn] = $('toast').children;
  span.textContent = text;
  btn.hidden = !undo;
  btn.onclick = () => { $('toast').hidden = true; undo(); };
  // An open dialog covers everything outside it, so show the message inside.
  (document.querySelector('dialog[open]') || document.body).append($('toast'));
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, undo ? 8000 : 5000);
}
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.round(w); c.height = Math.round(h);
  return c;
}
// canvas.toBlob waits for the browser to be idle, which can take seconds a page.
// Encoding directly takes a few hundredths of a second.
async function toBlob(c, type, q) {
  const [head, data] = c.toDataURL(type, q).split(',');
  if (!data) throw new Error('no image');
  return new Blob([Uint8Array.from(atob(data), ch => ch.charCodeAt(0))], { type: head.slice(5).split(';')[0] });
}
async function loadImage(blob) {
  const img = new Image(), url = URL.createObjectURL(blob);
  try { img.src = url; await img.decode(); return img; }
  finally { setTimeout(() => URL.revokeObjectURL(url), 10000); }
}

/* ---------- Line drawing worker ---------- */
const worker = new Worker('lineart.js');
const waiting = new Map();
let jobId = 0;
worker.onmessage = ({ data }) => {
  const p = waiting.get(data.id);
  waiting.delete(data.id);
  if (p) data.error ? p.no(new Error(data.error)) : p.ok(data);
};
worker.onerror = () => { waiting.forEach(p => p.no(new Error('worker failed'))); waiting.clear(); };
function draw(msg, transfer = []) {
  return new Promise((ok, no) => {
    const id = ++jobId;
    waiting.set(id, { ok, no });
    worker.postMessage({ id, ...msg }, transfer);
  });
}

/* ---------- Laying out a printed page ---------- */
function outlinedText(g, text, x, y, size, maxW) {
  g.font = `${size}px ${FONT}`;
  const w = g.measureText(text).width;
  if (w > maxW) { size *= maxW / w; g.font = `${size}px ${FONT}`; }
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineJoin = 'round'; g.lineWidth = size * 0.11; g.strokeStyle = '#000'; g.fillStyle = '#fff';
  g.strokeText(text, x, y); g.fillText(text, x, y);
}
function frame(g, x, y, w, h, r, line) {
  g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h);
  g.lineWidth = line; g.strokeStyle = '#000'; g.stroke();
}
// Fit art into a box and put a frame round it. dpi = canvas pixels per inch.
function placeArt(g, img, x, y, w, h, dpi) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const s = Math.min(w / iw, h / ih), aw = iw * s, ah = ih * s, ax = x + (w - aw) / 2, ay = y + (h - ah) / 2;
  g.drawImage(img, ax, ay, aw, ah);
  frame(g, ax, ay, aw, ah, 0.08 * dpi, 0.035 * dpi);
}
function blankSheet(wide, dpi) {
  const c = makeCanvas((wide ? 11 : 8.5) * dpi, (wide ? 8.5 : 11) * dpi), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  return [c, g];
}
function layoutPage(page, img, dpi) {
  const [c, g] = blankSheet(page.w > page.h, dpi), m = 0.5 * dpi, cap = page.caption ? 0.85 * dpi : 0;
  placeArt(g, img, m, m, c.width - 2 * m, c.height - 2 * m - cap, dpi);
  if (cap) outlinedText(g, page.caption, c.width / 2, c.height - m - cap * 0.4, 0.55 * dpi, c.width - 2.4 * m);
  return c;
}
function star(g, x, y, r, line, turn) {
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = turn + i * Math.PI / 5, q = i % 2 ? r * 0.5 : r;
    g.lineTo(x + q * Math.sin(a), y - q * Math.cos(a));
  }
  g.closePath(); g.lineWidth = line; g.lineJoin = 'round'; g.strokeStyle = '#000'; g.stroke();
}
function splitTitle(t) {
  const words = t.trim().split(/\s+/), max = Math.max(9, Math.ceil(t.length / 3)), lines = [];
  for (const w of words) {
    const last = lines.length - 1;
    if (last >= 0 && (lines[last] + ' ' + w).length <= max) lines[last] += ' ' + w; else lines.push(w);
  }
  while (lines.length > 3) lines.splice(-2, 2, lines.slice(-2).join(' '));
  return lines;
}
function layoutCover(img, dpi) {
  const [c, g] = blankSheet(false, dpi), W = c.width, H = c.height;
  frame(g, 0.5 * dpi, 0.5 * dpi, W - dpi, H - dpi, 0.35 * dpi, 0.05 * dpi);
  const lines = splitTitle(bookTitle()), size = (lines.length > 2 ? 0.95 : 1.2) * dpi;
  let y = 0.85 * dpi + size / 2;
  for (const l of lines) { outlinedText(g, l, W / 2, y, size, W - 1.9 * dpi); y += size * 1.08; }
  const top = y - size / 2 + 0.2 * dpi, by = $('author').value.trim(), bottom = H - (by ? 1.75 : 1.0) * dpi;
  placeArt(g, img, 1.4 * dpi, top, W - 2.8 * dpi, bottom - top, dpi);
  for (const [sx, sy, r, t] of [[0.98, 0.3, .26, .2], [0.95, 0.72, .2, -.3], [W / dpi - 0.98, 0.42, .2, -.2], [W / dpi - 0.95, 0.85, .26, .3]])
    star(g, sx * dpi, top + (bottom - top) * sy, r * dpi, 0.035 * dpi, t);
  if (by) outlinedText(g, 'by ' + by, W / 2, H - 1.12 * dpi, 0.6 * dpi, W - 2 * dpi);
  return c;
}
const bookTitle = () => $('title').value.trim() || 'My Coloring Book';

/* ---------- The book screen ---------- */
let renderRun = 0;
async function renderBook() {
  const run = ++renderRun;
  $('pagesSection').hidden = !pages.length;
  if (!pages.length) { $('pages').replaceChildren(); return; }
  const dpi = 60;
  try {
    const imgs = await Promise.all(pages.map(p => loadImage(p.art)));
    if (run !== renderRun) return;
    const cover = document.createElement('li'), sheet = document.createElement('div'), note = document.createElement('div');
    sheet.className = 'sheet'; sheet.append(layoutCover(imgs[0], dpi));
    note.className = 'tileBar'; note.textContent = 'Front cover';
    cover.append(sheet, note);
    $('pages').replaceChildren(cover, ...pages.map((p, i) => {
      const li = document.createElement('li'), open = document.createElement('button'), bar = document.createElement('div');
      open.className = 'sheet'; open.setAttribute('aria-label', `Change page ${i + 1}`);
      open.append(layoutPage(p, imgs[i], dpi));
      open.onclick = () => editPage(p);
      bar.className = 'tileBar';
      const btn = (text, label, off, fn) => {
        const b = document.createElement('button');
        b.textContent = text; b.setAttribute('aria-label', label); b.disabled = off; b.onclick = fn;
        bar.append(b);
      };
      btn('◀', `Move page ${i + 1} earlier`, i === 0, () => move(i, -1));
      btn('Remove', `Remove page ${i + 1}`, false, () => removePage(p));
      btn('▶', `Move page ${i + 1} later`, i === pages.length - 1, () => move(i, 1));
      li.append(open, bar);
      return li;
    }));
  } catch (e) { console.error(e); toast('Some pages could not be shown.'); }
}
function renumber() { pages.forEach((p, i) => { p.order = i; }); }
function move(i, by) {
  [pages[i], pages[i + by]] = [pages[i + by], pages[i]];
  renumber(); putPages(...pages); renderBook();
}
function removePage(p) {
  const at = pages.indexOf(p);
  if (at < 0) return;
  pages.splice(at, 1);
  store('readwrite', s => { s.delete(p.id); }).catch(console.error);
  renderBook();
  toast('Page removed.', () => { pages.splice(at, 0, p); renumber(); putPages(...pages); renderBook(); });
}
let titleTimer;
for (const id of ['title', 'author']) {
  try { $(id).value = localStorage.getItem('book-' + id) || ''; } catch {}
  $(id).oninput = () => {
    try { localStorage.setItem('book-' + id, $(id).value); } catch {}
    clearTimeout(titleTimer); titleTimer = setTimeout(renderBook, 350);
  };
}

/* ---------- Camera ---------- */
let stream = null, facing = 'environment', timerOn = false, camRun = 0;
function stopCamera() {
  camRun++;
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null; $('video').srcObject = null; $('count').textContent = '';
}
async function startCamera() {
  stopCamera();
  const run = camRun;
  $('shutter').disabled = true; $('cameraMsg').hidden = true;
  try {
    if (!navigator.mediaDevices) throw new Error('unavailable');
    const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1440 } } });
    if (run !== camRun) { s.getTracks().forEach(t => t.stop()); return; }
    stream = s;
    const got = s.getVideoTracks()[0].getSettings().facingMode;
    $('video').classList.toggle('mirror', got !== 'environment');
    $('video').srcObject = s;
    await $('video').play();
    if (run === camRun) $('shutter').disabled = false;
  } catch (e) {
    if (run !== camRun) return;
    $('cameraMsg').textContent = e.name === 'NotAllowedError'
      ? 'The camera is turned off for this page. Ask a grown-up to allow the camera in the browser settings, or close this and choose a photo.'
      : 'No camera was found. Close this and choose a photo instead.';
    $('cameraMsg').hidden = false;
  }
}
$('openCamera').onclick = () => { $('camera').showModal(); startCamera(); };
$('closeCamera').onclick = () => $('camera').close();
$('camera').addEventListener('close', () => { if (!$('camera').open) stopCamera(); });
$('flip').onclick = () => { facing = facing === 'user' ? 'environment' : 'user'; startCamera(); };
$('timer').onclick = () => {
  timerOn = !timerOn;
  $('timer').setAttribute('aria-pressed', timerOn);
  $('timer').textContent = timerOn ? 'Timer: 3 seconds' : 'Timer off';
};
$('shutter').onclick = async () => {
  const run = camRun, v = $('video');
  $('shutter').disabled = true;
  if (timerOn) for (let n = 3; n; n--) {
    $('count').textContent = n;
    await new Promise(r => setTimeout(r, 1000));
    if (run !== camRun) return;
  }
  $('count').textContent = '';
  if (!v.videoWidth) { $('shutter').disabled = false; return; }
  const shot = shrink(v, v.videoWidth, v.videoHeight);
  $('camera').close();
  newPage(shot);
};
document.addEventListener('visibilitychange', () => {
  if (!$('camera').open) return;
  document.hidden ? stopCamera() : startCamera();
});

$('pickPhoto').onclick = () => $('file').click();
$('file').onchange = async () => {
  const f = $('file').files[0];
  $('file').value = '';
  if (!f) return;
  try {
    const img = await loadImage(f);
    newPage(shrink(img, img.naturalWidth, img.naturalHeight));
  } catch { toast("That photo couldn't be opened. Try a different one."); }
};
function shrink(src, w, h) {
  const s = Math.min(1, PHOTO_SIZE / Math.max(w, h)), c = makeCanvas(Math.max(8, w * s), Math.max(8, h * s)), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

/* ---------- Editor ---------- */
let ed = null; // { page, isNew, key, lines, strokes, ready }
let edRun = 0;
async function newPage(canvas) {
  const photo = await toBlob(canvas, 'image/jpeg', 0.92);
  openEditor({ id: Date.now() + '-' + Math.random().toString(36).slice(2, 7), photo, w: canvas.width, h: canvas.height, detail: 0.3, thick: 0.5, strokes: [], caption: '' }, canvas, true);
}
async function editPage(p) {
  try {
    const img = await loadImage(p.photo);
    openEditor(p, shrink(img, img.naturalWidth, img.naturalHeight), false);
  } catch { toast("That page couldn't be opened."); }
}
function openEditor(page, canvas, isNew) {
  const px = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  ed = { page, isNew, key: page.id + ':' + (++edRun), px, lines: null, strokes: page.strokes.slice(), ready: false };
  $('detail').value = page.detail; $('thick').value = page.thick; $('caption').value = page.caption;
  $('save').textContent = isNew ? 'Add to my book' : 'Save';
  $('cancel').textContent = isNew ? 'Throw away' : 'Cancel';
  $('art').width = canvas.width * 2; $('art').height = canvas.height * 2;
  setEraser(false);
  $('editor').showModal();
  redraw();
}
let busy = false, again = false;
async function redraw() {
  if (busy) { again = true; return; }
  busy = true;
  do {
    again = false;
    const e = ed;
    if (!e) break;
    $('working').hidden = false; $('save').disabled = true;
    const msg = { key: e.key, w: e.page.w, h: e.page.h, detail: +$('detail').value, thick: +$('thick').value };
    let send = [];
    if (e.px) { msg.rgba = e.px.data.buffer; msg.w = e.px.width; msg.h = e.px.height; send = [msg.rgba]; e.px = null; }
    try {
      const r = await draw(msg, send);
      if (ed !== e) { again = true; continue; }
      const c = makeCanvas(r.w, r.h);
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(r.rgba), r.w, r.h), 0, 0);
      e.lines = c; e.ready = true;
      paint();
    } catch (err) {
      console.error(err);
      if (ed === e) toast("Something went wrong drawing that one. Try another picture.");
    }
  } while (again);
  busy = false;
  $('working').hidden = true;
  $('save').disabled = !(ed && ed.ready);
}
function paint() {
  const g = $('art').getContext('2d');
  $('art').width = ed.lines.width; $('art').height = ed.lines.height;
  g.drawImage(ed.lines, 0, 0);
  ed.strokes.forEach(s => rub(g, s, 0));
  $('undo').hidden = !ed.strokes.length;
}
// strokes: { r, pts: [x, y, x, y...] }, all as fractions of the picture width
function rub(g, s, from) {
  const W = g.canvas.width, p = s.pts;
  g.strokeStyle = '#fff'; g.lineCap = g.lineJoin = 'round'; g.lineWidth = s.r * 2 * W;
  g.beginPath(); g.moveTo(p[from] * W, p[from + 1] * W);
  g.lineTo(p[from] * W + 0.01, p[from + 1] * W);
  for (let i = from + 2; i < p.length; i += 2) g.lineTo(p[i] * W, p[i + 1] * W);
  g.stroke();
}
let erasing = false, bigEraser = false, stroke = null;
function setEraser(on) {
  erasing = on; stroke = null;
  $('eraser').setAttribute('aria-pressed', on);
  $('eraserBig').hidden = !on;
  $('art').classList.toggle('erasing', on);
  $('undo').hidden = !(ed && ed.strokes.length);
}
$('eraser').onclick = () => setEraser(!erasing);
$('eraserBig').onclick = () => { bigEraser = !bigEraser; $('eraserBig').setAttribute('aria-pressed', bigEraser); };
$('undo').onclick = () => { ed.strokes.pop(); if (ed.lines) paint(); };
function point(e) {
  const c = $('art'), b = c.getBoundingClientRect(), edge = c.clientLeft;
  return [(e.clientX - b.left - edge) / c.clientWidth, (e.clientY - b.top - edge) / c.clientWidth];
}
$('art').onpointerdown = e => {
  if (!erasing || !ed.ready || stroke) return;
  e.preventDefault();
  $('art').setPointerCapture(e.pointerId);
  stroke = { r: bigEraser ? 0.06 : 0.022, pts: point(e), pid: e.pointerId };
  rub($('art').getContext('2d'), stroke, 0);
};
$('art').onpointermove = e => {
  if (!stroke || e.pointerId !== stroke.pid) return;
  stroke.pts.push(...point(e));
  rub($('art').getContext('2d'), stroke, stroke.pts.length - 4);
};
$('art').onpointerup = $('art').onpointercancel = e => {
  if (!stroke || e.pointerId !== stroke.pid) return;
  ed.strokes.push({ r: stroke.r, pts: stroke.pts });
  stroke = null; $('undo').hidden = false;
};
$('detail').onchange = $('thick').onchange = redraw;
$('cancel').onclick = () => $('editor').close();
// 'close' arrives late, and by then the next picture may already be open.
$('editor').addEventListener('close', () => { if (!$('editor').open) { ed = null; stroke = null; } });
$('save').onclick = async () => {
  const e = ed;
  if (!e || !e.ready || $('save').disabled) return;
  $('save').disabled = true;
  try {
    const art = await toBlob($('art'), 'image/png');
    Object.assign(e.page, { art, detail: +$('detail').value, thick: +$('thick').value, caption: $('caption').value.trim(), strokes: e.strokes });
    if (e.isNew) { e.page.order = pages.length; pages.push(e.page); }
    await putPages(e.page);
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    $('editor').close();
    await renderBook();
    if (e.isNew) $('pages').lastElementChild.scrollIntoView({ block: 'center' });
  } catch (err) {
    console.error(err);
    $('save').disabled = false;
    toast("That page couldn't be saved. Try again.");
  }
};

/* ---------- PDF and printing ---------- */
// One page at a time, so phones don't run out of memory.
async function buildSheets(turnWide) {
  const out = [];
  for (let i = -1; i < pages.length; i++) {
    const img = await loadImage(pages[Math.max(0, i)].art);
    let c = i < 0 ? layoutCover(img, 200) : layoutPage(pages[i], img, 200);
    if (turnWide && c.width > c.height) {
      const t = makeCanvas(c.height, c.width), g = t.getContext('2d');
      g.translate(t.width, 0); g.rotate(Math.PI / 2); g.drawImage(c, 0, 0);
      c.width = 0; c = t;
    }
    out.push({ blob: await toBlob(c, 'image/jpeg', 0.92), pxW: c.width, pxH: c.height });
    c.width = 0;
  }
  return out;
}
async function working(btn, fn) {
  btn.disabled = true;
  toast('Putting your book together…');
  try { await fn(); } catch (e) { console.error(e); toast("That didn't work. Please try again."); }
  btn.disabled = false;
}
async function buildPdf() {
  const sheets = await buildSheets(false);
  for (const s of sheets) s.jpeg = new Uint8Array(await s.blob.arrayBuffer());
  return makePdf(sheets, bookTitle());
}
$('pdf').onclick = () => working($('pdf'), async () => {
  const url = URL.createObjectURL(await buildPdf()), a = document.createElement('a');
  a.href = url;
  a.download = (bookTitle().replace(/[\\/:*?"<>|]+/g, '').trim() || 'My Coloring Book') + '.pdf';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast('Your book is ready. Look in your downloads.');
});
let printUrls = [];
$('print').onclick = () => working($('print'), async () => {
  printUrls.forEach(u => URL.revokeObjectURL(u)); printUrls = [];
  const imgs = (await buildSheets(true)).map(s => {
    const img = new Image();
    printUrls.push(img.src = URL.createObjectURL(s.blob));
    return img;
  });
  $('printArea').replaceChildren(...imgs);
  await Promise.all(imgs.map(i => i.decode()));
  $('toast').hidden = true;
  window.print();
});

/* ---------- Start ---------- */
store('readonly', s => s.getAll()).then(list => {
  pages = list.sort((a, b) => a.order - b.order);
  return renderBook();
}).catch(e => { console.error(e); toast("This browser can't save pages, so finish your book before you close it."); });
