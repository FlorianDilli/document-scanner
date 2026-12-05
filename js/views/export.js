// views/export.js – export view: options (format, quality,
// OCR, filename), progress per page, cancel, and delivery
// via the Web Share API (mobile) or a download link.
//
// Two formats:
//   pdf    – A4 document with an invisible OCR text layer
//   images – one JPEG per page, meant for the camera roll

import * as state from '../state.js';
import { buildPdf } from '../pdf.js';
import { buildImages } from '../images.js';
import { cancelOcr } from '../ocr.js';

let ctx = null;
let cancelled = false;
let currentPageIndex = 0;
let format = 'pdf';
// True while an export runs: a second tap on the start button must
// not produce a second file.
let exporting = false;

// How many files go into a single share sheet: phones cap the
// number of shared files, and each sheet costs the user one tap.
const SHARE_CHUNK = 10;

// Base name WITHOUT extension: the ".pdf" is shown as a suffix
// outside the input box, so the field only ever holds the name
// part – the user never has to type (or delete) a file extension.
function defaultFilename() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `scan-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Strips a file extension the user typed anyway, so the saved
// file is always exactly "<base>.pdf" (never "<base>.pdf.pdf").
function baseFilename(value) {
  return (value || '').trim().replace(/\.(pdf|jpe?g)$/i, '').trim();
}

// The base name last suggested in the field. Lets a refresh tell
// the suggestion apart from a name the user typed.
let suggestedBase = '';

// Re-suggests today's name when the field still holds the previous
// suggestion (or is empty). A custom name is never overwritten.
function refreshDefaultFilename() {
  const input = document.getElementById('opt-filename');
  const current = baseFilename(input.value);
  if (!current || current === suggestedBase) {
    input.value = defaultFilename();
  } else {
    input.value = current;
  }
  suggestedBase = defaultFilename();
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// Smooth progress: the bar eases towards the target fraction
// (rAF lerp) instead of jumping between discrete steps, and it
// never moves backwards.
let progressTarget = 0;
let progressShown = 0;
let progressFrame = null;

function paintProgress() {
  const fill = document.getElementById('export-progress-fill');
  if (fill) fill.style.width = `${Math.round(progressShown * 1000) / 10}%`;
}

function progressLoop() {
  progressFrame = null;
  if (Math.abs(progressTarget - progressShown) < 0.002) {
    progressShown = progressTarget;
    paintProgress();
    return;
  }
  progressShown += (progressTarget - progressShown) * 0.18;
  paintProgress();
  progressFrame = requestAnimationFrame(progressLoop);
}

function setProgress(current, total, text) {
  const target = total > 0 ? Math.min(1, Math.max(0, current / total)) : 0;
  // Monotonic: a late OCR callback must not rewind the bar.
  progressTarget = Math.max(progressTarget, target);
  document.getElementById('export-progress-text').textContent = text;
  if (progressFrame === null) progressFrame = requestAnimationFrame(progressLoop);
}

function resetProgress() {
  progressTarget = 0;
  progressShown = 0;
  paintProgress();
}

// Reflect the selected format in the options (OCR only makes sense
// for the PDF text layer) and in the action button label.
function updateExportSummary() {
  const pages = state.getPages();
  const n = pages.length;
  const counter = document.getElementById('export-counter');
  if (counter) {
    counter.textContent = n === 1 ? ctx.t('pageCountOne') : ctx.t('pageCount', { count: n });
  }
  const meta = document.getElementById('export-summary-meta');
  if (!meta) return;
  if (format === 'pdf') {
    const ocr = document.getElementById('opt-ocr')?.checked;
    meta.textContent = ctx.t(ocr ? 'exportSummaryPdfOcr' : 'exportSummaryPdf', { count: n });
  } else {
    meta.textContent = ctx.t('exportSummaryImages', { count: n });
  }
}

function applyFormatUI() {
  const isPdf = format === 'pdf';
  document.querySelectorAll('#opt-format .format-btn').forEach((btn) => {
    btn.setAttribute('aria-checked', btn.dataset.format === format ? 'true' : 'false');
  });
  document.getElementById('row-ocr').classList.toggle('hidden', !isPdf);
  // The extension suffix sits outside the input box for both
  // formats: ".pdf" for the PDF export, ".jpg" for images (the
  // per-page page index is appended automatically after the
  // base name, before that extension).
  const suffix = document.getElementById('opt-filename-suffix');
  suffix.textContent = isPdf ? '.pdf' : '.jpg';
  suffix.classList.remove('hidden');
  const key = isPdf ? 'startExport' : 'startExportImages';
  const label = document.getElementById('export-start-label');
  label.setAttribute('data-i18n', key);
  label.textContent = ctx.t(key);
  updateExportSummary();
}

function setFormat(next) {
  if (next !== 'pdf' && next !== 'images') return;
  format = next;
  applyFormatUI();
}

// Share a batch of images (the share sheet is where phones offer
// "Save image" / Photos); fall back to plain downloads.
// Returns 'shared', 'downloaded' or 'aborted' (user dismissed).
async function deliverImages(files) {
  if (navigator.canShare) {
    const shareable = files.map((f) =>
      new File([f.blob], f.name, { type: 'image/jpeg' })
    );
    if (navigator.canShare({ files: shareable })) {
      try {
        // NOTE: no `title`/`text`/`url` next to `files` here.
        // iOS treats those as separate shareable items and saves
        // them too – one extra text document per export whose
        // content is the title and whose name is a generic
        // "Text" (the first run even produces "Text 3" and
        // "Datei-URL" artifacts). Files only = exactly one
        // file per export.
        await navigator.share({ files: shareable });
        return 'shared';
      } catch (err) {
        if (err.name === 'AbortError') return 'aborted';
        console.warn('share failed', err);
        ctx.toast(ctx.t('shareFailed'));
      }
    }
  }
  for (const file of files) downloadBlob(file.blob, file.name);
  return 'downloaded';
}

async function startExport() {
  if (exporting) return;
  const pages = state.getPages();
  if (!pages.length) {
    ctx.toast(ctx.t('emptyState'));
    return;
  }

  const filenameInput = document.getElementById('opt-filename');
  // The field holds only the base name; the extension is appended
  // here (and shown as a suffix outside the box).
  const base = baseFilename(filenameInput.value) || defaultFilename();
  filenameInput.value = base;
  const filename = format === 'pdf' ? `${base}.pdf` : base;

  const options = {
    quality: Number(document.getElementById('opt-quality').value),
    filename: format === 'pdf' ? filename : base,
  };
  if (format === 'pdf') options.ocr = document.getElementById('opt-ocr').checked;

  cancelled = false;
  // Failure flags describe the current export only: a page that failed
  // earlier (or was cut off by a cancel) gets a fresh attempt.
  for (const page of pages) page.ocrError = false;
  const progressBox = document.getElementById('export-progress');
  const startBtn = document.getElementById('btn-export-start');
  resetProgress();
  progressBox.classList.remove('hidden');
  startBtn.disabled = true;
  exporting = true;

  const onProgress = (current, total, phase) => {
    currentPageIndex = current;
    const text = phase === 'ocr'
      ? ctx.t('ocrProgress', { current: current + 1, total })
      : phase === 'image'
        ? ctx.t('imageProgress', { current: current + 1, total })
        : ctx.t('pdfProgress', { current: current + 1, total });
    setProgress(current, total, text);
  };
  const shouldCancel = () => cancelled;
  const onOcrProgress = (status, progress) => {
    setProgress(
      currentPageIndex + Math.min(1, Math.max(0, progress)),
      pages.length,
      `${ctx.t('busyOcr')} ${status} (${Math.round(progress * 100)}%)`
    );
  };

  try {
    if (format === 'pdf') {
      setProgress(0, pages.length, ctx.t('busyPdf'));
      const blob = await buildPdf(pages, options, onProgress, shouldCancel, onOcrProgress);
      if (!blob) {
        ctx.toast(ctx.t('exportCancelled'));
        return;
      }

      // Deliver the PDF exactly once: either via the Web Share
      // API (mobile: save to Files / send) or via a plain download
      // – never both. Dismissing the share sheet (AbortError) must
      // NOT fall through to a download, otherwise one export
      // produces two files (same rule as the image export).
      const file = new File([blob], filename, { type: 'application/pdf' });
      let canShareFile = false;
      try {
        canShareFile = Boolean(navigator.canShare && navigator.canShare({ files: [file] }));
      } catch (err) {
        canShareFile = false;
      }
      if (canShareFile) {
        try {
          // No `title`/`text`/`url` next to `files`: iOS saves
          // those as extra documents (a "Text" file holding the
          // title string) in addition to the PDF.
          await navigator.share({ files: [file] });
        } catch (err) {
          if (err.name === 'AbortError') return;
          console.warn('share failed', err);
          ctx.toast(ctx.t('shareFailed'));
          downloadBlob(blob, filename);
        }
      } else {
        downloadBlob(blob, filename);
      }

      // Report pages whose OCR failed (exported without text layer).
      const failed = pages.filter((p) => p.ocrError).length;
      if (failed > 0) ctx.toast(ctx.t('ocrFailedNote'), 5000);
      return;
    }

    // Images (camera roll): render every page, then hand the JPEGs
    // to the share sheet in batches.
    setProgress(0, pages.length, ctx.t('busyImages'));
    const files = await buildImages(pages, options, onProgress, shouldCancel);
    if (!files) {
      ctx.toast(ctx.t('exportCancelled'));
      return;
    }

    let downloaded = false;
    for (let i = 0; i < files.length; i += SHARE_CHUNK) {
      const result = await deliverImages(files.slice(i, i + SHARE_CHUNK));
      if (result === 'aborted') return;
      if (result === 'downloaded') downloaded = true;
    }
    ctx.toast(ctx.t(downloaded ? 'imagesDownloaded' : 'imagesSaved'), 5000);
  } catch (err) {
    console.error(err);
    ctx.toast(ctx.t(format === 'pdf' ? 'errPdf' : 'errImages'));
  } finally {
    progressBox.classList.add('hidden');
    startBtn.disabled = false;
    exporting = false;
  }
}

export function init(context) {
  ctx = context;

  document.getElementById('opt-filename').value = defaultFilename();
  suggestedBase = defaultFilename();
  // On narrow screens the back button shows its arrow only – the
  // label lives on the button as its accessible name.
  document
    .getElementById('btn-export-back')
    .setAttribute('aria-label', ctx.t('back'));
  document.getElementById('btn-export-back').addEventListener('click', () => {
    ctx.navigate('home');
  });
  document.getElementById('btn-export-start').addEventListener('click', startExport);
  document.getElementById('opt-ocr')?.addEventListener('change', updateExportSummary);
  document.getElementById('btn-export-cancel').addEventListener('click', async () => {
    cancelled = true;
    await cancelOcr();
  });
  document.querySelectorAll('#opt-format .format-btn').forEach((btn) => {
    btn.addEventListener('click', () => setFormat(btn.dataset.format));
  });
  setFormat('pdf');
}

export async function show() {
  // Options keep their state; re-apply the labels so a language
  // switch shows the strings of the selected format.
  applyFormatUI();
  // The app may stay open for days: the suggested date must be today's.
  refreshDefaultFilename();
}
