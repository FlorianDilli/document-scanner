// views/home.js – home view: page list with thumbnails,
// import, drag-&-drop reorder, delete with undo.

import * as state from '../state.js';
import * as storage from '../storage.js';
import { importFile } from '../camera.js';
import { detectPageCorners, getThumbnail, pageAspect } from '../pipeline.js';
import { newId } from '../state.js';
import { ic } from '../icons.js';
import { deletePage, deleteAllPages } from '../pageOps.js';
const FILTER_DEFAULT = 'document'; // recommended default
// Home cards are up to ~200 CSS px wide (~290 tall for portrait) and
// shown at 2-3 device px per CSS px on HiDPI: render thumbnails at
// 1200 px long edge so they stay sharp instead of pixelated.
const HOME_THUMB_MAX_EDGE = 1200;

let ctx = null;
// Persistent thumbnail cache: pageId -> { url, key }.
// key captures the current pipeline inputs (corners, rotation,
// filter, params); unchanged pages reuse their object
// URL across re-renders, while a re-cropped or edited page gets
// a fresh thumbnail of the corrected document.
let thumbnailUrls = new Map();

// Fingerprint of everything that influences the processed image.
function pipelineKey(page) {
  return JSON.stringify([
    page.corners,
    page.rotation,
    page.filter,
    page.params,
  ]);
}

function pageCountText(n) {
  return n === 1 ? ctx.t('pageCountOne') : ctx.t('pageCount', { count: n });
}

// Revoke object URLs of pages that no longer exist.
function pruneThumbnailCache(pages) {
  const ids = new Set(pages.map((p) => p.id));
  for (const [id, entry] of thumbnailUrls) {
    if (!ids.has(id)) {
      URL.revokeObjectURL(entry.url);
      thumbnailUrls.delete(id);
    }
  }
}

function fullImageCorners(width, height) {
  return [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
}

// ---------- drag & drop reorder (pointer events, touch-first) ----------

// Handles live on the cards; while dragging, the card follows the
// finger in BOTH axes. The slot the page should move to is read
// from the finger's position in grid reading order, and the other
// cards make way whenever that slot changes (FLIP animation).
// After every reflow the dragged card's translation is re-anchored
// ("rebased") to its new layout slot, so the card stays exactly
// under the finger. On release the final DOM order is written back
// into the page model once.
//
// The move/release listeners sit on the window, not the handle:
// a reflow re-inserts the dragged card's DOM node, which makes
// browsers drop the handle's pointer capture. Events keep flowing
// regardless, so the drag survives every swap.

const DRAG_THRESHOLD = 6; // px of movement before a touch becomes a drag
const DRAG_SCROLL_AREA = 70; // px band at the viewport edge that auto-scrolls
const DRAG_SCROLL_STEP = 14; // px per pointermove inside the band
const DRAG_ROW_TOL = 8; // px: card tops closer than this share a row
// The .page-grid gap is 20px (12px on phones); read it live so the
// drag slot math always matches the layout.
function gridGap(grid) {
  const gap = parseFloat(getComputedStyle(grid).gap) || 16;
  return Number.isFinite(gap) && gap > 0 ? gap : 16;
}

let drag = null;
// { grid, card, id, fromIndex, curIndex, moved, grabOffsetX, grabOffsetY,
//   curDx, curDy, pid }

// After a keyboard reorder, re-focus that page's grip handle.
let focusPageId = null;

// A drag must not double as an "open editor" tap.
let suppressCardClick = false;

const prefersReducedMotion = () =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// The grid slot the finger is over, as a flat index in reading
// order. All cards share one column width, so the columns are
// derived from the grid box itself – card rects shift around while
// the pages make way and must not be used as anchors. Rows are
// clustered from the cards' layout offsets instead of assuming one
// uniform cell height: portrait and landscape cards differ in
// height, so rows resize when the orientations mix (and offsetTop
// is unaffected by the transforms the FLIP animation puts on the
// cards).
function pageCards(grid) {
  return Array.from(grid.querySelectorAll('.page-card'));
}

function desiredIndex(grid, x, y) {
  const cards = pageCards(grid);
  const g = grid.getBoundingClientRect();
  const cell = cards[0].getBoundingClientRect();
  const gap = gridGap(grid);
  const cols = Math.max(1, Math.round((g.width + gap) / (cell.width + gap)));
  const col = Math.floor((x - g.left + gap / 2) / (cell.width + gap));

  // Row bands in grid coordinates (layout offsets, transform-free).
  // Only page cards count – the add-tile is not a reorder target.
  const rows = []; // { top, bottom }
  for (const child of cards) {
    const top = child.offsetTop - grid.offsetTop;
    const bottom = top + child.offsetHeight;
    const last = rows[rows.length - 1];
    if (last && top - last.top < DRAG_ROW_TOL) {
      last.bottom = Math.max(last.bottom, bottom);
    } else {
      rows.push({ top, bottom });
    }
  }

  // The finger's row: the band whose boundaries (mid-gap between
  // adjacent rows) enclose it, clipped to the existing rows.
  const yRel = y - g.top;
  let row = Math.max(0, rows.length - 1);
  for (let i = 0; i < rows.length; i++) {
    const upper = i === 0 ? -Infinity : (rows[i - 1].bottom + rows[i].top) / 2;
    if (yRel < upper) {
      row = Math.max(0, i - 1);
      break;
    }
    row = i;
  }
  return Math.min(
    cards.length - 1,
    Math.max(0, row) * cols + Math.min(cols - 1, Math.max(0, col))
  );
}

// Move the dragged card to slot `targetIndex` (page-card order only);
// the cards making way get a FLIP animation. Returns true when the
// order changed. The add-tile stays last and is never a slot.
function placeCard(dragSession, targetIndex) {
  const { grid, card } = dragSession;
  const children = pageCards(grid);
  const addTile = grid.querySelector('.add-card');
  if (targetIndex < 0 || targetIndex >= children.length) return false;
  const curIndex = children.indexOf(card);
  if (curIndex === targetIndex) return false;

  const moving = prefersReducedMotion()
    ? []
    : children.filter((c) => c !== card);
  const rects = new Map(moving.map((c) => [c, c.getBoundingClientRect()]));
  // Reference child: moving forward, the removal of the card shifts
  // every later index left by one, so aim one slot further. When the
  // request is the last page slot, insert before the add-tile.
  grid.insertBefore(
    card,
    targetIndex > curIndex
      ? targetIndex + 1 >= children.length
        ? addTile
        : children[targetIndex + 1]
      : children[targetIndex]
  );
  for (const c of moving) {
    const prev = rects.get(c);
    const now = c.getBoundingClientRect();
    const dx = prev.left - now.left;
    const dy = prev.top - now.top;
    if (!dx && !dy) continue;
    c.style.transition = 'none';
    c.style.transform = `translate(${dx}px, ${dy}px)`;
    requestAnimationFrame(() => {
      c.style.transition = 'transform 0.12s ease';
      c.style.transform = '';
      c.addEventListener(
        'transitionend',
        () => {
          c.style.transition = '';
        },
        { once: true }
      );
    });
  }
  dragSession.curIndex = targetIndex;
  return true;
}

// End a drag session. dropped=true writes the DOM order into state.
function endDrag(dropped) {
  if (!drag) return;
  const { grid, card, id, fromIndex, moved } = drag;
  card.classList.remove('drag-lift');
  card.style.transform = '';
  if (dropped && moved) {
    suppressCardClick = true;
    setTimeout(() => {
      suppressCardClick = false;
    }, 400);
    const to = pageCards(grid).indexOf(card);
    if (to !== fromIndex) {
      state.movePage(id, to);
      persistOrder();
    }
  }
  drag = null;
}

function wireDragHandlers(grid, card, handle, pageId) {
  const onPointerMove = (e) => {
    if (!drag || drag.card !== card || drag.pid !== e.pointerId) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < DRAG_THRESHOLD) {
      return;
    }
    drag.moved = true;
    card.classList.add('drag-lift');

    // Auto-scroll near the viewport edges (re-syncing happens on
    // the next pointermove via the rebase below).
    const main = document.getElementById('app-main');
    const vh = window.innerHeight;
    if (main) {
      if (e.clientY < DRAG_SCROLL_AREA) {
        main.scrollTop = Math.max(0, main.scrollTop - DRAG_SCROLL_STEP);
      } else if (e.clientY > vh - DRAG_SCROLL_AREA) {
        main.scrollTop += DRAG_SCROLL_STEP;
      }
    }

    // Where the finger wants the card (viewport coords): the finger
    // minus the offset it grabbed the card with.
    const desiredLeft = e.clientX - drag.grabOffsetX;
    const desiredTop = e.clientY - drag.grabOffsetY;

    // Make way: reflow the grid to the slot the finger points at.
    placeCard(drag, desiredIndex(grid, e.clientX, e.clientY));

    // Anchor the card under the finger. After a slot swap the card
    // still carries the old translation, so back it out to find
    // its true layout position and rebase the translation.
    const r = card.getBoundingClientRect();
    drag.curDx = desiredLeft - (r.left - drag.curDx);
    drag.curDy = desiredTop - (r.top - drag.curDy);
    card.style.transform = `translate(${drag.curDx}px, ${drag.curDy}px)`;
    e.preventDefault();
  };

  const onPointerEnd = (e) => {
    if (!drag || drag.card !== card || drag.pid !== e.pointerId) return;
    try {
      handle.releasePointerCapture(e.pointerId);
    } catch (err) {
      /* already released */
    }
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerEnd);
    window.removeEventListener('pointercancel', onPointerEnd);
    endDrag(e.type === 'pointerup');
    // State changes that arrived mid-drag were not rendered (drag
    // guard in render) – repaint now; page numbers refresh too.
    // (When the order changed, movePage already notified and this
    // second render is a cheap no-op via the thumbnail cache.)
    render(state.getPages());
  };

  handle.addEventListener('pointerdown', (e) => {
    if (drag) return; // a drag is already in progress (second pointer)
    if (e.button !== undefined && e.button !== 0) return;
    const rect = card.getBoundingClientRect();
    drag = {
      grid,
      card,
      id: pageId,
      fromIndex: pageCards(grid).indexOf(card),
      curIndex: pageCards(grid).indexOf(card),
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      grabOffsetX: e.clientX - rect.left,
      grabOffsetY: e.clientY - rect.top,
      curDx: 0,
      curDy: 0,
      pid: e.pointerId,
    };
    try {
      handle.setPointerCapture(e.pointerId);
    } catch (err) {
      /* capture is optional */
    }
    e.preventDefault();
    // The move/release listeners must live on the window: re-inserting
    // the dragged card during a slot swap (the "make way" step) makes
    // the browser drop the handle's pointer capture, and with only
    // handle-bound listeners the gesture would freeze mid-drag.
    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
  });

  // A tap or the post-drag click must never open the editor.
  handle.addEventListener('click', (e) => e.stopPropagation());

  // Keyboard reorder: focus the handle, arrow keys move the page.
  handle.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const pages = state.getPages();
    const idx = pages.findIndex((p) => p.id === pageId);
    const to = e.key === 'ArrowUp' ? idx - 1 : idx + 1;
    if (to < 0 || to >= pages.length) return;
    state.movePage(pageId, to);
    persistOrder();
    focusPageId = pageId;
  });
}

// ---------- rendering ----------

function render(pages) {
  // Skip re-rendering while another view is active
  // (state changes from the edit view must not
  // rebuild the hidden grid on every slider move).
  const view = document.getElementById('view-home');
  if (view.classList.contains('hidden')) return;

  // Never rebuild the grid under an active pointer drag: the
  // dragged card would be orphaned mid-gesture. The release
  // handler repaints once the drag has ended.
  if (drag) return;

  const grid = document.getElementById('page-grid');
  const counter = document.getElementById('page-counter');

  // Drop thumbnails of removed pages; keep the rest.
  pruneThumbnailCache(pages);

  grid.textContent = '';
  counter.textContent = pageCountText(pages.length);
  document.getElementById('btn-export').disabled = pages.length === 0;
  document.getElementById('btn-export-dock').disabled = pages.length === 0;
  document.getElementById('btn-delete-all').classList.toggle('hidden', pages.length === 0);

  pages.forEach((page, index) => {
    const card = document.createElement('div');
    card.className = 'page-card';
    card.dataset.id = page.id;
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    // Exact page proportions: the card frame (and thumbnail) adopt
    // the page's real orientation – portrait pages render tall,
    // landscape pages wide. The orientation travels with the label.
    const aspect = pageAspect(page);
    card.setAttribute(
      'aria-label',
      `${ctx.t('openPage', { i: index + 1 })} – ${
        aspect > 1 ? ctx.t('orientationLandscape') : ctx.t('orientationPortrait')
      }`
    );

    const preview = document.createElement('div');
    preview.className = 'page-card__preview';
    card.appendChild(preview);

    const num = document.createElement('span');
    num.className = 'page-num';
    num.textContent = String(index + 1);
    preview.appendChild(num);

    // Frame hint when auto-detection failed for this page.
    if (page.detected === false) {
      preview.appendChild(makeFrameBadge());
    }

    const img = document.createElement('img');
    img.alt = '';
    img.style.aspectRatio = String(Math.round(aspect * 1000) / 1000);
    preview.appendChild(img);

    // Hover overlay ("Bearbeiten") like the design mock.
    const overlay = document.createElement('div');
    overlay.className = 'page-card__edit-overlay';
    const chip = document.createElement('span');
    chip.className = 'page-card__edit-chip';
    chip.textContent = ctx.t('editPage');
    overlay.appendChild(chip);
    preview.appendChild(overlay);

    // Thumbnail: reuse the cached object URL while the page's
    // pipeline state is unchanged; otherwise regenerate (async)
    // from the corrected document.
    const key = pipelineKey(page);
    const cached = thumbnailUrls.get(page.id);
    if (cached && cached.key === key) {
      img.src = cached.url;
    } else {
      if (cached) {
        URL.revokeObjectURL(cached.url);
        thumbnailUrls.delete(page.id);
      }
      getThumbnail(page, HOME_THUMB_MAX_EDGE)
        .then((blob) => {
          // Discard a stale result if the page changed in the meantime.
          if (pipelineKey(page) !== key) return;
          if (thumbnailUrls.get(page.id)) {
            URL.revokeObjectURL(thumbnailUrls.get(page.id).url);
          }
          const url = URL.createObjectURL(blob);
          thumbnailUrls.set(page.id, { url, key });
          img.src = url;
        })
        .catch((err) => console.warn('thumbnail failed', err));
    }

    // Tap (or Enter) opens the page editor in the last used mode.
    card.addEventListener('click', (e) => {
      if (suppressCardClick) return;
      if (e.target instanceof Element && e.target.closest('button')) return;
      openEditor(page.id);
    });
    card.addEventListener('keydown', (e) => {
      if (e.target !== card) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openEditor(page.id);
      }
    });

    // Tools: reorder (drag handle) and delete.
    const tools = document.createElement('div');
    tools.className = 'page-tools';

    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'grab-handle';
    const handleLabel = ctx.t('gripMove', { i: index + 1 });
    handle.title = handleLabel;
    handle.setAttribute('aria-label', handleLabel);
    handle.appendChild(ic('grip', 16));
    wireDragHandlers(grid, card, handle, page.id);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn-danger';
    delBtn.title = ctx.t('deletePage');
    delBtn.setAttribute('aria-label', ctx.t('deletePage'));
    delBtn.appendChild(ic('trash', 16));
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      deletePage(ctx, page.id);
    });

    tools.appendChild(handle);
    tools.appendChild(delBtn);

    const footer = document.createElement('div');
    footer.className = 'page-card__footer';
    const meta = document.createElement('div');
    meta.className = 'page-card__meta';
    const label = document.createElement('span');
    label.className = 'page-card__label';
    label.textContent = ctx.t('pageLabel', { i: index + 1 });
    const tag = document.createElement('span');
    tag.className = 'page-card__tag';
    tag.textContent = page.filter === 'document' ? ctx.t('pageTagDocument') : ctx.t('pageTagPhoto');
    meta.append(label, tag);
    footer.append(meta, tools);
    card.appendChild(footer);

    grid.appendChild(card);
  });

  // Quick-add tile at the end of the grid (design mock).
  const addCard = document.createElement('button');
  addCard.type = 'button';
  addCard.className = 'add-card';
  const addIcon = document.createElement('span');
  addIcon.className = 'add-card__icon';
  addIcon.appendChild(ic('plus', 22));
  const addTitle = document.createElement('span');
  addTitle.className = 'add-card__title';
  addTitle.textContent = ctx.t('addPageTitle');
  const addSub = document.createElement('span');
  addSub.className = 'add-card__sub';
  addSub.textContent = ctx.t('addPageSub');
  addCard.append(addIcon, addTitle, addSub);
  addCard.addEventListener('click', triggerImport);
  addCard.addEventListener('dragover', (event) => {
    event.preventDefault();
    addCard.classList.add('is-dragover');
  });
  addCard.addEventListener('dragleave', () => addCard.classList.remove('is-dragover'));
  addCard.addEventListener('drop', (event) => {
    event.preventDefault();
    addCard.classList.remove('is-dragover');
    importFiles(Array.from(event.dataTransfer.files).filter((file) => file.type.startsWith('image/')))
      .catch((err) => {
        console.error(err);
        ctx.hideBusy();
        ctx.toast(ctx.t('errGeneric'));
      });
  });
  grid.appendChild(addCard);

  if (focusPageId) {
    const handle = grid.querySelector(
      `.page-card[data-id="${focusPageId}"] .grab-handle`
    );
    if (handle) handle.focus();
    focusPageId = null;
  }
}

function makeFrameBadge() {
  const badge = document.createElement('span');
  badge.className = 'page-badge';
  badge.title = ctx.t('cropPending');
  badge.appendChild(ic('crop', 12));
  const text = document.createElement('span');
  text.textContent = ctx.t('cropPending');
  badge.appendChild(text);
  return badge;
}

function openEditor(pageId) {
  // Same screen, same entry mode as after an import: Frame first.
  ctx.navigate('editor', { pageId, mode: 'frame' });
}

// Persist the current order (all pages, in order).
async function persistOrder() {
  try {
    await storage.saveOrder(state.getPages().map((p) => p.id));
  } catch (err) {
    console.warn('persist order failed', err);
  }
}

// ---------- import ----------

async function importFiles(files) {
  if (!files || !files.length) return;
  ctx.showBusy(ctx.t('busyDetect'));
  const newPages = [];
  for (const file of files) {
    try {
      const { blob, width, height } = await importFile(file);
      const page = {
        id: newId(),
        blob,
        width,
        height,
        corners: fullImageCorners(width, height),
        rotation: 0,
        filter: FILTER_DEFAULT,
        params: { brightness: 0, contrast: 0, sharpen: 0 },
        ocr: null,
        // null = edge detection pending (neither found nor failed yet).
        detected: null,
        fullFrame: false,
      };
      state.addPage(page);
      await storage.savePage(page);
      newPages.push(page);
    } catch (err) {
      console.error(err);
      ctx.toast(ctx.t('errDecode'));
    }
  }
  if (!newPages.length) {
    ctx.hideBusy();
    return;
  }

  // Edge detection for every new page, while the fullscreen overlay
  // stays up: the user only gets back to the app once all pages have
  // their frame. Detection is deterministic on the photo, so it runs
  // exactly once per page. A page whose detection fails keeps the full
  // image as frame and is flagged (detected:false): it gets the
  // "check frame" badge and the editor shows the persistent hint.
  let failed = 0;
  for (let i = 0; i < newPages.length; i++) {
    const page = newPages[i];
    ctx.showBusy(ctx.t('detectProgress', { current: i + 1, total: newPages.length }));
    try {
      const { corners, detected, fullFrame } = await detectPageCorners(page);
      state.updatePage(page.id, { corners, detected, fullFrame });
    } catch (err) {
      console.error(err);
      failed++;
      state.updatePage(page.id, { detected: false, fullFrame: false });
    }
    await storage.savePage(page);
  }
  ctx.hideBusy();
  if (failed > 0) ctx.toast(ctx.t('errGeneric'));
  ctx.navigate('editor', { pageId: newPages[0].id, mode: 'frame' });
}

function triggerImport() {
  ctx.pickFromGallery().then(importFiles).catch((err) => {
    console.error(err);
    ctx.toast(ctx.t('errGeneric'));
  });
}

// ---------- init ----------

export function init(context) {
  ctx = context;

  document.getElementById('btn-import').addEventListener('click', triggerImport);
  document.getElementById('btn-import-dock')?.addEventListener('click', triggerImport);
  document.getElementById('btn-export').addEventListener('click', () => {
    ctx.navigate('export');
  });
  document.getElementById('btn-export-dock')?.addEventListener('click', () => {
    ctx.navigate('export');
  });
  document.getElementById('btn-delete-all').addEventListener('click', async () => {
    if (!state.getPages().length) return;
    if (!window.confirm(ctx.t('confirmDeleteAll'))) return;
    await deleteAllPages(ctx);
  });

  state.subscribe(render);
  render(state.getPages());
}

// Called by the router when this view becomes visible.
export function show() {
  render(state.getPages());
}
