// views/page.js – one page, shown as the finished result: look, turn,
// delete, zoom, swipe to the neighbours. Every change is saved at once.

import * as state from '../state.js';
import { getProcessed, pageAspect } from '../pipeline.js';
import { t } from '../i18n.js';
import { toast, setSegment, onSegment, motion, EASE } from '../ui.js';
import { bindThumb, loadThumb, thumbKey } from '../thumbs.js';
import { deletePage, savePage, setLook } from '../pageOps.js';

const $ = (id) => document.getElementById(id);

let ctx = null;
let page = null;
const thumbs = new Map(); // filmstrip: pageId -> { button, img, num }

// ---------- picture ----------
//
// The thumbnail is on screen at once; the full resolution (which the
// export reuses from the cache) replaces it when things calm down.

let pictureId = 0;
let fullTimer = null;

async function putPicture(url, id, { fade }) {
  const img = new Image();
  img.alt = '';
  img.draggable = false;
  img.src = url;
  await img.decode();
  if (id !== pictureId) return false;
  const sheet = $('page-sheet');
  sheet.style.setProperty('--ar', pageAspect(page).toFixed(4));
  const old = [...sheet.children];
  sheet.append(img);
  if (fade && old.length) {
    await img.animate([{ opacity: 0 }, { opacity: 1 }], { duration: motion(220) }).finished;
  }
  old.forEach((el) => el.remove());
  return true;
}

function scheduleFull(id) {
  clearTimeout(fullTimer);
  fullTimer = setTimeout(async () => {
    try {
      const { blob } = await getProcessed(page);
      if (id !== pictureId) return;
      const url = URL.createObjectURL(blob);
      await putPicture(url, id, { fade: false });
      URL.revokeObjectURL(url);
    } catch (err) {
      console.warn('full resolution failed', err);
    }
  }, 350);
}

async function showPicture({ fade = true } = {}) {
  const id = ++pictureId;
  clearTimeout(fullTimer);
  try {
    const url = await loadThumb(page, { first: true });
    if (!url || id !== pictureId) return;
    if (await putPicture(url, id, { fade })) scheduleFull(id);
  } catch (err) {
    console.error(err);
    if (id === pictureId) toast(t('errGeneric'));
  }
}

// ---------- turn ----------

let turning = Promise.resolve();

async function turn() {
  if (!page) return;
  const target = page;
  const id = ++pictureId;
  clearTimeout(fullTimer);
  resetZoom();
  const box = $('page-stage');
  const style = getComputedStyle(box);
  const w = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const h = box.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  const ratio = pageAspect(target);
  state.updatePage(target.id, { rotation: (target.rotation + 270) % 360 });
  savePage(target);

  // Turn what is on screen while the turned page is being rendered.
  const heightNow = Math.min(w, h * ratio) / ratio;
  const widthThen = Math.min(w, h / ratio);
  const spin = $('page-sheet').animate(
    [{ transform: 'none' }, { transform: `rotate(-90deg) scale(${widthThen / heightNow})` }],
    { duration: motion(320), easing: EASE, fill: 'forwards' }
  );
  try {
    const [url] = await Promise.all([loadThumb(target, { first: true }), spin.finished]);
    if (url && id === pictureId && (await putPicture(url, id, { fade: false }))) scheduleFull(id);
  } catch (err) {
    console.error(err);
    toast(t('errGeneric'));
  } finally {
    spin.cancel();
  }
}

// ---------- zoom, pan, swipe ----------

const ZOOM_MAX = 5;
const ZOOM_TAP = 2.5;
let zoom = 1;
let panX = 0;
let panY = 0;
const pointers = new Map();
let gesture = null;
let lastTap = null;

function applyZoom() {
  const stage = $('page-stage');
  zoom = Math.max(1, Math.min(ZOOM_MAX, zoom));
  if (zoom === 1) {
    panX = 0;
    panY = 0;
  } else {
    const maxX = (stage.clientWidth * (zoom - 1)) / 2;
    const maxY = (stage.clientHeight * (zoom - 1)) / 2;
    panX = Math.max(-maxX, Math.min(maxX, panX));
    panY = Math.max(-maxY, Math.min(maxY, panY));
  }
  stage.classList.toggle('is-zoomed', zoom > 1);
  $('page-zoom').style.transform = zoom === 1 ? '' : `translate(${panX}px, ${panY}px) scale(${zoom})`;
}

function resetZoom() {
  zoom = 1;
  applyZoom();
}

// Zoom while the point under the finger stays where it is.
function zoomAt(point, next) {
  next = Math.max(1, Math.min(ZOOM_MAX, next));
  panX = point.x - ((point.x - panX) * next) / zoom;
  panY = point.y - ((point.y - panY) * next) / zoom;
  zoom = next;
  applyZoom();
}

function toggleZoom(point) {
  const el = $('page-zoom');
  const from = el.style.transform || 'none';
  zoomAt(point, zoom > 1 ? 1 : ZOOM_TAP);
  el.animate([{ transform: from }, { transform: el.style.transform || 'none' }], { duration: motion(220), easing: EASE });
}

// Pointer position relative to the centre of the stage.
function stagePoint(e) {
  const r = $('page-stage').getBoundingClientRect();
  return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 };
}

function startGesture() {
  const pts = [...pointers.values()];
  if (pts.length >= 2) {
    const [a, b] = pts;
    gesture = {
      type: 'pinch',
      dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      zoom, panX, panY,
    };
    $('page-sheet').style.transform = '';
  } else if (pts.length === 1) {
    gesture = { type: zoom > 1 ? 'pan' : 'swipe', start: pts[0], time: performance.now(), panX, panY, dx: 0 };
  } else {
    gesture = null;
  }
}

function neighbour(step) {
  const pages = state.getPages();
  return pages[pages.indexOf(page) + step];
}

function onPointerDown(e) {
  if (e.button !== 0) return;
  $('page-stage').setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, stagePoint(e));
  startGesture();
}

function onPointerMove(e) {
  if (!pointers.has(e.pointerId) || !gesture) return;
  const pos = stagePoint(e);
  pointers.set(e.pointerId, pos);
  if (gesture.type === 'pinch') {
    const [a, b] = [...pointers.values()];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    zoom = Math.max(1, Math.min(ZOOM_MAX, gesture.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / gesture.dist)));
    const k = zoom / gesture.zoom;
    panX = mid.x - (gesture.mid.x - gesture.panX) * k;
    panY = mid.y - (gesture.mid.y - gesture.panY) * k;
    applyZoom();
    return;
  }
  gesture.dx = pos.x - gesture.start.x;
  gesture.dy = pos.y - gesture.start.y;
  if (gesture.type === 'pan') {
    panX = gesture.panX + gesture.dx;
    panY = gesture.panY + gesture.dy;
    applyZoom();
  } else {
    const free = neighbour(gesture.dx < 0 ? 1 : -1);
    $('page-sheet').style.transform = `translateX(${free ? gesture.dx : gesture.dx * 0.2}px)`;
  }
}

function onPointerUp(e) {
  if (!pointers.delete(e.pointerId)) return;
  const g = gesture;
  startGesture();
  if (!g || g.type === 'pinch') return;

  const moved = Math.hypot(g.dx || 0, g.dy || 0);
  const quick = performance.now() - g.time < 300;
  if (g.type === 'swipe') {
    const target = neighbour(g.dx < 0 ? 1 : -1);
    const far = Math.abs(g.dx) > $('page-stage').clientWidth * 0.3 || (quick && Math.abs(g.dx) > 40);
    if (e.type === 'pointerup' && target && far) {
      slideTo(target, g.dx < 0 ? 1 : -1);
      return;
    }
    settleSheet();
  }
  if (e.type !== 'pointerup' || moved > 8 || !quick) return;

  // Mouse: click toggles the zoom. Touch: double tap.
  const point = stagePoint(e);
  const now = performance.now();
  if (e.pointerType === 'mouse') {
    toggleZoom(point);
  } else if (lastTap && now - lastTap.time < 320 && Math.hypot(point.x - lastTap.x, point.y - lastTap.y) < 40) {
    lastTap = null;
    toggleZoom(point);
  } else {
    lastTap = { ...point, time: now };
  }
}

function settleSheet() {
  const sheet = $('page-sheet');
  const from = sheet.style.transform;
  sheet.style.transform = '';
  if (from) sheet.animate([{ transform: from }, { transform: 'none' }], { duration: motion(220), easing: EASE });
}

async function slideTo(target, dir) {
  const sheet = $('page-sheet');
  const w = $('page-stage').clientWidth;
  const from = sheet.style.transform || 'none';
  page = target;
  await sheet.animate(
    [{ transform: from }, { transform: `translateX(${-dir * w}px)` }],
    { duration: motion(150), easing: 'ease-out', fill: 'forwards' }
  ).finished;
  if (page !== target) return;
  sheet.style.transform = '';
  sheet.replaceChildren();
  openPage(target, { fade: false });
  sheet.getAnimations().forEach((a) => a.cancel());
  sheet.animate(
    [{ transform: `translateX(${dir * w}px)` }, { transform: 'none' }],
    { duration: motion(240), easing: EASE }
  );
}

// ---------- page switching ----------

function openPage(next, { fade = true } = {}) {
  page = next;
  ctx.replaceParams({ pageId: page.id });
  resetZoom();
  syncControls();
  return showPicture({ fade });
}

function step(dir) {
  const target = neighbour(dir);
  if (target) slideTo(target, dir);
}

function syncControls() {
  const pages = state.getPages();
  $('page-position').textContent = pages.length > 1
    ? t('pagePosition', { current: pages.indexOf(page) + 1, total: pages.length })
    : '';
  setSegment($('page-look'), 'look', page.filter);
  syncFilmstrip(pages);
}

function syncFilmstrip(pages) {
  const strip = $('filmstrip');
  strip.hidden = pages.length < 2;
  const ids = new Set(pages.map((p) => p.id));
  for (const [id, node] of thumbs) {
    if (ids.has(id)) continue;
    node.button.remove();
    thumbs.delete(id);
  }
  pages.forEach((p, index) => {
    let node = thumbs.get(p.id);
    if (!node) {
      const button = document.createElement('button');
      button.type = 'button';
      const sheet = document.createElement('span');
      sheet.className = 'sheet';
      const img = document.createElement('img');
      img.alt = '';
      sheet.append(img);
      button.append(sheet);
      button.addEventListener('click', () => {
        if (p !== page) openPage(p);
      });
      node = { button, img };
      thumbs.set(p.id, node);
    }
    node.button.setAttribute('aria-label', t('goToPage', { i: index + 1 }));
    if (p === page) node.button.setAttribute('aria-current', 'page');
    else node.button.removeAttribute('aria-current');
    if (!p._pending) bindThumb(node.img, p);
    if (strip.children[index] !== node.button) strip.insertBefore(node.button, strip.children[index] || null);
  });
  const active = thumbs.get(page.id)?.button;
  if (active) {
    strip.scrollTo({ left: active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2, behavior: 'smooth' });
  }
}

function removeCurrent() {
  const next = neighbour(1) || neighbour(-1);
  const gone = page;
  if (next) openPage(next, { fade: false });
  deletePage(gone.id);
  if (!next) ctx.back();
}

// ---------- view ----------

export function init(context) {
  ctx = context;
  $('btn-page-back').addEventListener('click', () => ctx.back());
  $('btn-page-delete').addEventListener('click', removeCurrent);
  $('btn-crop').addEventListener('click', () => ctx.go('crop', { pageId: page.id }));
  $('btn-rotate').addEventListener('click', () => {
    turning = turning.then(turn);
  });
  onSegment($('page-look'), 'look', (look) => {
    if (page.filter === look) return;
    setLook([page], look);
    showPicture();
  });

  const stage = $('page-stage');
  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerup', onPointerUp);
  stage.addEventListener('pointercancel', onPointerUp);
  // Trackpad pinch and ctrl + wheel; plain scrolling pans.
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.ctrlKey) {
      zoomAt(stagePoint(e), zoom * Math.exp(-e.deltaY * 0.01));
    } else if (zoom > 1) {
      panX -= e.deltaX;
      panY -= e.deltaY;
      applyZoom();
    }
  }, { passive: false });
  window.addEventListener('resize', () => {
    if (page) applyZoom();
  });
  document.addEventListener('keydown', (e) => {
    if (!page || $('view-page').hidden || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
    else if (e.key === 'Escape') ctx.back();
  });

  state.subscribe(() => {
    if (page && !$('view-page').hidden && state.getPage(page.id)) syncControls();
  });
}

export function show({ pageId }) {
  const next = state.getPage(pageId);
  if (next !== page || shownKey !== thumbKey(next)) $('page-sheet').replaceChildren();
  page = next;
  resetZoom();
  syncControls();
  return showPicture({ fade: false });
}

// What was on screen when the view was left (e.g. for a crop that is
// cancelled): then the picture can stay.
let shownKey = null;

export function hide() {
  shownKey = page ? thumbKey(page) : null;
  pictureId++;
  clearTimeout(fullTimer);
  pointers.clear();
  gesture = null;
}

export function currentId() {
  return page?.id;
}

export function sheetFor() {
  return $('page-sheet');
}
