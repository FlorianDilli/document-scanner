// pageOps.js – page actions shared between the home grid and the
// page editor (delete).

import * as state from './state.js';
import * as storage from './storage.js';

const UNDO_MS = 5000;

// Deletes a page with an undo window. The page leaves the list at once,
// but its stored record is only removed when the window closes without
// an undo – so "Rückgängig" simply puts the page back in memory and at
// its old position, without touching storage.
export async function deletePage(ctx, id) {
  const index = state.getPages().findIndex((p) => p.id === id);
  const page = state.removePage(id);
  if (!page) return;

  const undone = await ctx.toastAction(
    ctx.t('pageDeleted'),
    ctx.t('undo'),
    UNDO_MS
  );
  if (undone) {
    state.addPage(page);
    state.movePage(page.id, index);
    return;
  }
  try {
    await storage.deletePage(id);
  } catch (err) {
    console.warn('delete from storage failed', err);
  }
}

// Deletes every page with an undo window. Like the single-page
// delete it only removes the stored records once the window
// closes without an undo, so "Rückgängig" brings the whole list
// back (in its original order) without touching storage.
export async function deleteAllPages(ctx) {
  const pages = [...state.getPages()];
  if (!pages.length) return;
  state.replaceAll([]);

  const undone = await ctx.toastAction(
    ctx.t('allDeleted'),
    ctx.t('undo'),
    UNDO_MS
  );
  if (undone) {
    for (const page of pages) state.addPage(page);
    return;
  }
  try {
    // Only clear the records that were actually deleted: pages
    // imported during the undo window must survive the deferred
    // clear, so delete by id instead of clearing the store.
    for (const page of pages) await storage.deletePage(page.id);
    const ids = pages.map((p) => p.id);
    const remaining = [...state.getPages()].map((p) => p.id);
    await storage.saveOrder(remaining.filter((id) => !ids.includes(id)));
  } catch (err) {
    console.warn('delete all from storage failed', err);
  }
}
