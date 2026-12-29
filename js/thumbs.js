// thumbs.js – one thumbnail per page, shared by the overview, the
// filmstrip and the page view (as the instant first image).
//
// Thumbnails are rendered one after the other: every job decodes the
// full photo, and several at once exhaust the memory of a phone.

import * as state from './state.js';
import { getThumbnail, pageAspect } from './pipeline.js';

const MAX_EDGE = 1200;

const cache = new Map(); // pageId -> { url, key }
const queue = []; // { page, key, resolve, reject }
const inflight = new Map(); // `${id}|${key}` -> job
let running = false;

// Everything that influences the processed image.
export function thumbKey(page) {
  return JSON.stringify([page.corners, page.rotation, page.filter, page.params]);
}

function revokeLater(url) {
  // An <img> may still be switching over to the new thumbnail.
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

state.subscribe((pages) => {
  const ids = new Set(pages.map((p) => p.id));
  for (const [id, entry] of cache) {
    if (ids.has(id)) continue;
    cache.delete(id);
    revokeLater(entry.url);
  }
});

export function cachedThumb(page) {
  const entry = cache.get(page.id);
  return entry && entry.key === thumbKey(page) ? entry.url : null;
}

async function pump() {
  if (running) return;
  running = true;
  while (queue.length) {
    const job = queue.shift();
    const { page, key } = job;
    try {
      // Skip work whose result nobody wants any more.
      if (thumbKey(page) !== key || !state.getPage(page.id)) {
        job.resolve(null);
        continue;
      }
      const blob = await getThumbnail({ ...page }, MAX_EDGE);
      if (thumbKey(page) !== key || !state.getPage(page.id)) {
        job.resolve(null);
        continue;
      }
      const url = URL.createObjectURL(blob);
      const prev = cache.get(page.id);
      cache.set(page.id, { url, key });
      if (prev) revokeLater(prev.url);
      job.resolve(url);
    } catch (err) {
      job.reject(err);
    } finally {
      inflight.delete(`${page.id}|${key}`);
    }
  }
  running = false;
}

// Resolves with the URL, or null if the page changed in the meantime.
export function loadThumb(page, { first = false } = {}) {
  const url = cachedThumb(page);
  if (url) return Promise.resolve(url);
  const key = thumbKey(page);
  const id = `${page.id}|${key}`;
  let job = inflight.get(id);
  if (!job) {
    job = { page, key };
    job.promise = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
    inflight.set(id, job);
    queue.push(job);
  }
  const at = queue.indexOf(job);
  if (first && at > 0) queue.unshift(...queue.splice(at, 1));
  pump();
  return job.promise;
}

// Keep an <img> inside a .sheet on the page's current thumbnail. The
// old picture and its proportions stay until the new one is ready.
export function bindThumb(img, page) {
  const key = thumbKey(page);
  if (img._thumbKey === key) return;
  const isFirst = !img._thumbKey;
  img._thumbKey = key;
  const sheet = img.parentElement;
  const ratio = () => sheet.style.setProperty('--ar', pageAspect(page).toFixed(4));
  if (isFirst) ratio();
  const show = (url) => {
    img.src = url;
    ratio();
  };
  const url = cachedThumb(page);
  if (url) {
    show(url);
    return;
  }
  loadThumb(page)
    .then((loaded) => {
      if (loaded && img._thumbKey === key) show(loaded);
    })
    .catch((err) => {
      if (img._thumbKey === key) img._thumbKey = null;
      console.warn('thumbnail failed', err);
    });
}
