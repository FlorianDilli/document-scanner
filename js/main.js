// main.js – app bootstrap: loads the saved pages, wires the views,
// navigation and the service worker.
//
// Navigation is backed by the browser history, so the system back
// gesture / button always does what the on-screen one does:
//   home -> page -> crop

import * as state from './state.js';
import * as storage from './storage.js';
import { applyI18n, t } from './i18n.js';
import { mountIcons } from './icons.js';
import { cvReady } from './cvClient.js';
import { toast, motion } from './ui.js';
import * as home from './views/home.js';
import * as page from './views/page.js';
import * as crop from './views/crop.js';
import * as exportSheet from './views/export.js';

const views = { home, page, crop };
let current = null;
let homeScroll = 0;
let goingBack = false;
let transitionId = 0;

function swap(view, params) {
  if (current === 'home') homeScroll = window.scrollY;
  if (current && current !== view) views[current].hide?.();
  current = view;
  for (const name of Object.keys(views)) {
    document.getElementById(`view-${name}`).hidden = name !== view;
  }
  const ready = views[view].show(params);
  window.scrollTo(0, view === 'home' ? homeScroll : 0);
  return ready;
}

function render(view, params = {}, { animate = true } = {}) {
  if (view !== 'home' && !state.getPage(params.pageId)) {
    view = 'home';
    params = {};
    history.replaceState({ view, params }, '');
  }
  if (!current || !animate || !document.startViewTransition || !motion(1)) {
    swap(view, params);
    return;
  }
  // The tapped page grows into the page view (and shrinks back).
  const id = ++transitionId;
  const pageId = params.pageId || views[current].currentId?.();
  document.querySelectorAll('.is-morphing').forEach((el) => el.classList.remove('is-morphing'));
  views[current].sheetFor?.(pageId)?.classList.add('is-morphing');
  const transition = document.startViewTransition(async () => {
    document.querySelectorAll('.is-morphing').forEach((el) => el.classList.remove('is-morphing'));
    const ready = swap(view, params);
    // Wait briefly for the picture, never for a slow render.
    await Promise.race([ready, new Promise((r) => setTimeout(r, 250))]);
    views[view].sheetFor?.(pageId)?.classList.add('is-morphing');
  });
  transition.ready.catch(() => {});
  transition.finished.catch(() => {}).then(() => {
    if (id !== transitionId) return;
    document.querySelectorAll('.is-morphing').forEach((el) => el.classList.remove('is-morphing'));
  });
}

const ctx = {
  go(view, params) {
    history.pushState({ view, params }, '');
    render(view, params);
  },
  // Same level: the back button still leads out of the page view.
  replaceParams(params) {
    history.replaceState({ view: current, params }, '');
  },
  back() {
    if (goingBack) return;
    goingBack = true;
    history.back();
  },
  openExport: exportSheet.open,
};

window.addEventListener('popstate', (e) => {
  goingBack = false;
  const { view, params } = e.state || { view: 'home' };
  render(view, params, { animate: !e.hasUAVisualTransition });
});

// iOS standalone web apps mis-report 100dvh on cold start (WebKit bug
// 254868). js/viewport.js pins --app-height before the first paint;
// re-assert it when the app returns to the foreground.
function setupStandaloneViewport() {
  const apply = () => {
    if (navigator.standalone === true) {
      document.documentElement.style.setProperty('--app-height', '100vh');
    }
  };
  window.addEventListener('pageshow', apply);
  document.addEventListener('visibilitychange', apply);
}

function setupServiceWorker() {
  if (!('serviceWorker' in navigator)) return;

  // iOS home screen apps otherwise keep running a stale worker until a
  // navigation the OS feels like checking.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    navigator.serviceWorker.getRegistration().then((reg) => {
      if (reg) reg.update().catch(() => {});
    });
  });

  const bar = document.getElementById('update-bar');
  navigator.serviceWorker
    .register('./sw.js', { scope: './' })
    .then((reg) => {
      const offer = () => {
        if (navigator.serviceWorker.controller) bar.hidden = false;
      };
      if (reg.waiting) offer();
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        if (!worker) return;
        worker.addEventListener('statechange', () => {
          if (worker.state === 'installed') offer();
        });
      });
    })
    .catch((err) => console.warn('SW registration failed', err));

  // Reload once a NEW worker has taken over – but not for the very
  // first install, which claims this page too.
  let refreshing = false;
  let hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing) return;
    if (!hadController) {
      hadController = true;
      return;
    }
    refreshing = true;
    window.location.reload();
  });

  document.getElementById('btn-update').addEventListener('click', () => {
    navigator.serviceWorker.getRegistration().then((reg) => {
      if (reg && reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
    });
  });
}

async function init() {
  // ?debug=1 logs timings of the pipeline steps.
  if (new URLSearchParams(window.location.search).has('debug')) window.__debug = true;

  applyI18n();
  mountIcons();
  history.scrollRestoration = 'manual';
  history.replaceState({ view: 'home', params: {} }, '');

  try {
    state.replaceAll(await storage.loadAllPages());
  } catch (err) {
    console.error('Failed to load pages', err);
    toast(t('errLoad'));
  }

  home.init(ctx);
  page.init(ctx);
  crop.init(ctx);
  exportSheet.init(ctx);
  render('home');
  home.resumeDetection();

  setupStandaloneViewport();
  setupServiceWorker();

  // Warm up OpenCV, so the first photo does not have to wait for it.
  setTimeout(() => cvReady().catch(() => {}), 400);
}

init();
