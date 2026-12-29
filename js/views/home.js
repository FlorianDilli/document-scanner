// views/home.js – all pages: import, look for the whole document,
// drag to reorder, delete.

import * as state from '../state.js';
import { importFile, pickFromGallery } from '../camera.js';
import { detectPageCorners } from '../pipeline.js';
import { cvReady } from '../cvClient.js';
import { ic } from '../icons.js';
import { t } from '../i18n.js';
import { toast, setSegment, onSegment, motion, EASE } from '../ui.js';
import { bindThumb } from '../thumbs.js';
import { deletePage, deleteAllPages, saveOrder, savePage, setLook } from '../pageOps.js';

const $ = (id) => document.getElementById(id);

let ctx = null;
const nodes = new Map(); // pageId -> { item, open, sheet, img, num, badge, del }

// Import in progress: { done, total } or null. Photos that are not
// decoded yet are shown as blank sheets.
let job = null;

const isVisible = () => !$('view-home').hidden;

// The look all pages share, or null if they differ.
function commonLook() {
  const looks = new Set(state.getPages().map((p) => p.filter));
  return looks.size === 1 ? [...looks][0] : null;
}

// ---------- rendering ----------

function createNode(page) {
  const item = document.createElement('li');
  item.className = 'page';

  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'page__open';
  open.setAttribute('aria-keyshortcuts', 'Shift+ArrowLeft Shift+ArrowRight');
  const sheet = document.createElement('span');
  sheet.className = 'sheet';
  const img = document.createElement('img');
  img.alt = '';
  img.draggable = false;
  sheet.append(img);
  open.append(sheet);

  const foot = document.createElement('div');
  foot.className = 'page__foot';
  const num = document.createElement('span');
  num.className = 'page__num';
  const badge = document.createElement('button');
  badge.type = 'button';
  badge.className = 'page__badge';
  badge.textContent = t('checkFrame');
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'page__delete';
  del.append(ic('trash', 18));
  foot.append(num, badge, del);
  item.append(open, foot);

  open.addEventListener('click', () => {
    if (suppressClick || page._pending) return;
    ctx.go(page.detected === false ? 'crop' : 'page', { pageId: page.id });
  });
  open.addEventListener('keydown', (e) => {
    const step = e.shiftKey && { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const to = state.getPages().indexOf(page) + step;
    if (to < 0 || to >= state.getPages().length) return;
    state.movePage(page.id, to);
    open.focus();
    saveOrder();
  });
  badge.addEventListener('click', () => ctx.go('crop', { pageId: page.id }));
  del.addEventListener('click', () => deletePage(page.id));
  wireDrag(item, open, page);

  return { item, open, sheet, img, num, badge, del };
}

function render() {
  // Never rebuild under an active drag; its end renders again.
  if (!isVisible() || drag?.active) return;
  const pages = state.getPages();
  const ghosts = job ? job.total - job.done - (job.decoded ? 1 : 0) : 0;
  const count = pages.length + ghosts;

  $('empty').hidden = count > 0;
  $('document').hidden = count === 0;
  $('view-home').classList.toggle('is-empty', count === 0);

  $('home-title').textContent = job
    ? t('importing', { current: Math.min(job.done + 1, job.total), total: job.total })
    : pages.length === 1 ? t('pageCountOne') : t('pageCount', { count: pages.length });
  setSegment($('home-look'), 'look', commonLook());
  $('btn-add').disabled = Boolean(job);
  $('btn-export').disabled = Boolean(job) || !pages.length;
  $('btn-clear').disabled = Boolean(job);
  $('sort-hint').hidden = pages.length < 2;

  const grid = $('page-grid');
  grid.classList.toggle('grid--single', count === 1);

  const ids = new Set(pages.map((p) => p.id));
  for (const [id, node] of nodes) {
    if (ids.has(id)) continue;
    node.item.remove();
    nodes.delete(id);
  }
  grid.querySelectorAll('.page--ghost').forEach((el) => el.remove());

  pages.forEach((page, index) => {
    let node = nodes.get(page.id);
    if (!node) {
      node = createNode(page);
      nodes.set(page.id, node);
    }
    const i = index + 1;
    node.num.textContent = String(i);
    node.open.setAttribute('aria-label', t('openPage', { i }));
    node.del.setAttribute('aria-label', t('deletePageN', { i }));
    node.del.title = t('deletePage');
    node.item.classList.toggle('is-pending', Boolean(page._pending));
    node.badge.hidden = page.detected !== false;
    if (page._pending) showOriginal(node, page);
    else bindThumb(node.img, page);
    if (grid.children[index] !== node.item) grid.insertBefore(node.item, grid.children[index] || null);
  });

  for (let i = 0; i < ghosts; i++) {
    const ghost = document.createElement('li');
    ghost.className = 'page page--ghost is-pending';
    ghost.innerHTML = '<span class="page__open"><span class="sheet"></span></span><div class="page__foot"></div>';
    grid.append(ghost);
  }
}

// The untouched photo, while its edges are being detected.
function showOriginal(node, page) {
  if (node.original) return;
  node.original = true;
  const url = URL.createObjectURL(page.blob);
  node.sheet.style.setProperty('--ar', (page.width / page.height).toFixed(4));
  node.img.src = url;
  setTimeout(() => URL.revokeObjectURL(url), 20_000);
}

// ---------- drag to reorder ----------
//
// Mouse: drag right away. Touch: press and hold, so the list can still
// be scrolled. The dragged item never leaves the DOM; the others are
// moved around it (re-inserting it would end the browser's gesture).

const HOLD_MS = 260;
const SLOP = 6;
const EDGE = 80;

let drag = null; // { item, page, pointerId, x, y, grabX, grabY, startX, startY, active, timer, frame }
let suppressClick = false;

const gridItems = () => [...$('page-grid').querySelectorAll('.page:not(.page--ghost)')];

function wireDrag(item, handle, page) {
  handle.addEventListener('contextmenu', (e) => {
    if (drag) e.preventDefault();
  });
  handle.addEventListener('pointerdown', (e) => {
    if (drag || job || e.button !== 0 || state.getPages().length < 2) return;
    const rect = item.getBoundingClientRect();
    drag = {
      item,
      page,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
      grabX: e.clientX - rect.left,
      grabY: e.clientY - rect.top,
      active: false,
      touch: e.pointerType !== 'mouse',
    };
    if (drag.touch) drag.timer = setTimeout(lift, HOLD_MS);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  });
}

function lift() {
  drag.active = true;
  drag.item.classList.add('is-dragging');
  $('page-grid').classList.add('is-sorting');
  if (drag.touch) navigator.vibrate?.(8);
  drag.frame = requestAnimationFrame(tick);
}

function onMove(e) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  drag.x = e.clientX;
  drag.y = e.clientY;
  if (drag.active) return;
  if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < SLOP) return;
  if (drag.touch) release(); // a scroll, not a drag
  else lift();
}

// Runs every frame while dragging: edge scrolling, position, order.
function tick() {
  if (!drag?.active) return;
  const { item } = drag;
  const vh = window.innerHeight;
  if (drag.y < EDGE) window.scrollBy(0, -(EDGE - drag.y) / 6);
  else if (drag.y > vh - EDGE) window.scrollBy(0, (drag.y - vh + EDGE) / 6);

  const grid = $('page-grid').getBoundingClientRect();
  const x = drag.x - drag.grabX - grid.left;
  const y = drag.y - drag.grabY - grid.top;

  // The slot whose centre is closest to the dragged page's centre.
  const items = gridItems();
  const dist = (el) => Math.hypot(el.offsetLeft - x, el.offsetTop - y);
  let target = item;
  for (const el of items) if (dist(el) < dist(target)) target = el;
  if (target !== item) makeWay(items, items.indexOf(item), items.indexOf(target));

  item.style.transform = `translate(${x - item.offsetLeft}px, ${y - item.offsetTop}px) scale(1.04)`;
  drag.frame = requestAnimationFrame(tick);
}

function makeWay(items, from, to) {
  const moved = from < to ? items.slice(from + 1, to + 1) : items.slice(to, from);
  const before = moved.map((el) => el.getBoundingClientRect());
  if (from < to) items[from].before(...moved);
  else items[from].after(...moved);
  moved.forEach((el, i) => {
    const now = el.getBoundingClientRect();
    el.animate(
      [{ transform: `translate(${before[i].left - now.left}px, ${before[i].top - now.top}px)` }, { transform: 'none' }],
      { duration: motion(220), easing: EASE }
    );
  });
}

function release() {
  clearTimeout(drag.timer);
  cancelAnimationFrame(drag.frame);
  window.removeEventListener('pointermove', onMove);
  window.removeEventListener('pointerup', onEnd);
  window.removeEventListener('pointercancel', onEnd);
  const ended = drag;
  drag = null;
  return ended;
}

function onEnd(e) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const { active, item, page } = release();
  if (!active) return;
  // The click that follows the drop must not open the page.
  suppressClick = true;
  setTimeout(() => { suppressClick = false; }, 60);

  const from = item.style.transform;
  item.style.transform = '';
  item.classList.remove('is-dragging');
  $('page-grid').classList.remove('is-sorting');
  item.animate([{ transform: from, zIndex: 2 }, { transform: 'none', zIndex: 2 }], { duration: motion(200), easing: EASE });

  const to = gridItems().indexOf(item);
  if (to !== state.getPages().indexOf(page)) {
    state.movePage(page.id, to);
    saveOrder();
  } else {
    render();
  }
}

// ---------- import ----------

function fullImageCorners(width, height) {
  return [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
}

// Detection runs exactly once per photo. A page without clear edges
// keeps the whole photo and asks for a look at its frame.
async function detect(page) {
  let result;
  try {
    result = await detectPageCorners(page);
  } catch (err) {
    console.error(err);
    result = { detected: false, fullFrame: false };
    toast(t('errCvLoad'), 6000);
  }
  page._pending = false;
  state.updatePage(page.id, result);
  await savePage(page);
}

async function importFiles(files) {
  files = files.filter((f) => !f.type || f.type.startsWith('image/'));
  if (!files.length || job) return;
  const filter = commonLook() || 'document';
  let unreadable = 0;
  job = { done: 0, total: files.length, decoded: false };
  render();
  for (const file of files) {
    try {
      const { blob, width, height } = await importFile(file);
      job.decoded = true;
      const page = state.addPage({
        id: state.newId(),
        blob,
        width,
        height,
        corners: fullImageCorners(width, height),
        rotation: 0,
        filter,
        params: { brightness: 0, contrast: 0, sharpen: 0 },
        ocr: null,
        detected: null, // null = detection pending
        fullFrame: false,
        _pending: true,
      });
      await savePage(page);
      await saveOrder();
      await detect(page);
    } catch (err) {
      console.error(err);
      unreadable++;
    }
    job.done++;
    job.decoded = false;
    render();
  }
  job = null;
  render();
  if (unreadable) toast(t('errDecode'), 6000);
}

// Pages whose detection was cut off (tab closed during an import).
export async function resumeDetection() {
  const open = state.getPages().filter((p) => p.detected === null);
  if (!open.length) return;
  for (const page of open) page._pending = true;
  render();
  for (const page of open) await detect(page);
}

async function pick() {
  if (job) return;
  cvReady().catch(() => {});
  importFiles(await pickFromGallery());
}

// ---------- view ----------

export function init(context) {
  ctx = context;
  $('empty').addEventListener('click', pick);
  $('btn-add').addEventListener('click', pick);
  $('btn-export').addEventListener('click', () => ctx.openExport());
  $('btn-clear').addEventListener('click', deleteAllPages);
  onSegment($('home-look'), 'look', (look) => setLook(state.getPages(), look));

  // Scrolling must stand still while a page is being dragged.
  $('page-grid').addEventListener('touchmove', (e) => {
    if (drag?.active) e.preventDefault();
  }, { passive: false });

  // Desktop: photos can be dropped anywhere on the overview.
  const root = document.documentElement;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    root.classList.toggle('is-dropping', isVisible() && !job);
  });
  window.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) root.classList.remove('is-dropping');
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    root.classList.remove('is-dropping');
    if (isVisible()) importFiles([...e.dataTransfer.files]);
  });

  state.subscribe(render);
}

export function show() {
  render();
}

export function sheetFor(pageId) {
  return nodes.get(pageId)?.sheet;
}
