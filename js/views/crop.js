// views/crop.js – set the four corners of the sheet on the original
// photo. Nothing changes until "Übernehmen"; leaving any other way
// keeps the old frame.

import * as state from '../state.js';
import { CornerEditor, isConvexQuad } from '../cornerEditor.js';
import { detectPageCorners } from '../pipeline.js';
import { t } from '../i18n.js';
import { toast } from '../ui.js';
import { savePage } from '../pageOps.js';

const $ = (id) => document.getElementById(id);

let ctx = null;
let editor = null;
let page = null;

async function auto() {
  const target = page;
  const btn = $('btn-crop-auto');
  btn.disabled = true;
  try {
    const { corners, detected, fullFrame } = await detectPageCorners(target);
    if (page !== target) return;
    if (!detected || fullFrame) toast(t('noEdges'));
    else editor.animateTo(corners);
  } catch (err) {
    console.error(err);
    toast(t('errGeneric'));
  } finally {
    btn.disabled = false;
  }
}

function full() {
  const { width, height } = page;
  editor.animateTo([
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ]);
}

function apply() {
  if (!page || !editor.image) return;
  editor.finishAnimation();
  const corners = editor.getCorners();
  if (!isConvexQuad(corners)) {
    toast(t('invalidFrame'));
    return;
  }
  const changed = JSON.stringify(corners) !== JSON.stringify(page.corners);
  // Applying an unchanged frame confirms it, too.
  const patch = { detected: true, fullFrame: false };
  if (changed) patch.corners = corners;
  state.updatePage(page.id, patch);
  savePage(page);
  ctx.back();
}

export function init(context) {
  ctx = context;
  editor = new CornerEditor($('crop-canvas'));
  $('btn-crop-cancel').addEventListener('click', () => ctx.back());
  $('btn-crop-auto').addEventListener('click', auto);
  $('btn-crop-full').addEventListener('click', full);
  $('btn-crop-apply').addEventListener('click', apply);
  document.addEventListener('keydown', (e) => {
    if ($('view-crop').hidden) return;
    if (e.key === 'Escape') ctx.back();
    else if (e.key === 'Enter' && e.target === document.body) apply();
  });
}

export async function show({ pageId }) {
  const target = state.getPage(pageId);
  page = target;
  try {
    const bitmap = await createImageBitmap(target.blob);
    if (page !== target) {
      bitmap.close();
      return;
    }
    await editor.setImage(bitmap, target.rotation);
    editor.setCorners(target.corners);
  } catch (err) {
    console.error(err);
    toast(t('errDecode'));
    ctx.back();
  }
}

export function hide() {
  page = null;
  editor.clear();
}
