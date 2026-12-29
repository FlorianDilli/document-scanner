// ui.js – shared UI helpers: toasts, segmented controls, motion.

let toastTimer = null;

// The action toast on screen, as its finish(result) function. Only one
// exists at a time: it shares the single toast element with plain
// messages, so starting anything new settles it first (result false).
let activeAction = null;

const toastEl = () => document.getElementById('toast');

export function toast(message, ms = 4000) {
  if (activeAction) activeAction(false);
  const el = toastEl();
  el.textContent = message;
  el.classList.remove('toast--action');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

// Toast with an action button (e.g. Undo). Resolves true if the action
// was clicked, false when it timed out or another message replaced it.
export function toastAction(message, actionLabel, ms = 6000) {
  if (activeAction) activeAction(false);
  clearTimeout(toastTimer);
  return new Promise((resolve) => {
    const el = toastEl();
    const text = document.createElement('span');
    text.textContent = message;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = actionLabel;
    el.replaceChildren(text, btn);
    el.classList.add('toast--action');
    el.hidden = false;
    const finish = (result) => {
      if (activeAction !== finish) return;
      activeAction = null;
      clearTimeout(toastTimer);
      el.hidden = true;
      el.replaceChildren();
      resolve(result);
    };
    btn.addEventListener('click', () => finish(true));
    activeAction = finish;
    toastTimer = setTimeout(() => finish(false), ms);
  });
}

// Mark the chosen button of a segmented control (null = none, e.g.
// when the pages have different looks).
export function setSegment(root, attr, value) {
  root.querySelectorAll('button').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset[attr] === value));
  });
}

export function onSegment(root, attr, fn) {
  root.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (btn) fn(btn.dataset[attr]);
  });
}

export const EASE = 'cubic-bezier(0.2, 0.7, 0.2, 1)';

// Animation duration, 0 when the user prefers reduced motion.
export function motion(ms) {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ms;
}
