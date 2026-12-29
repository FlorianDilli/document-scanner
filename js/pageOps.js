// pageOps.js – page actions shared by the views.

import * as state from './state.js';
import * as storage from './storage.js';
import { t } from './i18n.js';
import { toastAction } from './ui.js';

export async function savePage(page) {
  try {
    await storage.savePage(page);
  } catch (err) {
    console.warn('save failed', err);
  }
}

export async function saveOrder() {
  try {
    await storage.saveOrder(state.getPages().map((p) => p.id));
  } catch (err) {
    console.warn('save order failed', err);
  }
}

export function setLook(pages, filter) {
  for (const page of pages) {
    if (page.filter === filter) continue;
    state.updatePage(page.id, { filter });
    savePage(page);
  }
}

// Deletes a page with an undo window. The page leaves the list at once,
// but its stored record is only removed when the window closes without
// an undo – so undo never has to touch storage.
export async function deletePage(id) {
  const index = state.getPages().findIndex((p) => p.id === id);
  const page = state.removePage(id);
  if (!page) return;
  if (await toastAction(t('pageDeleted'), t('undo'))) {
    state.addPage(page);
    state.movePage(page.id, index);
    return;
  }
  await removeStored([page]);
}

export async function deleteAllPages() {
  const pages = [...state.getPages()];
  if (!pages.length) return;
  state.replaceAll([]);
  if (await toastAction(t('allDeleted'), t('undo'))) {
    // Pages imported during the undo window stay, behind the old ones.
    state.replaceAll([...pages, ...state.getPages()]);
    saveOrder();
    return;
  }
  await removeStored(pages);
}

async function removeStored(pages) {
  try {
    for (const page of pages) await storage.deletePage(page.id);
  } catch (err) {
    console.warn('delete from storage failed', err);
  }
  await saveOrder();
}
