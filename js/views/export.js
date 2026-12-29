// views/export.js – the export dialog, in three steps:
//
//   setup    format, name, quality, text recognition
//   running  progress, cancel
//   done     hand the file over, then: keep the pages or start afresh
//
// Phones get the share sheet, which must be opened by a tap. Creating a
// PDF usually outlasts the tap that started it, so the finished file
// waits behind its own button. Everywhere else it is downloaded.

import * as state from '../state.js';
import { buildPdf } from '../pdf.js';
import { buildImages } from '../images.js';
import { cancelOcr } from '../ocr.js';
import { t } from '../i18n.js';
import { setSegment, onSegment } from '../ui.js';
import { bindThumb } from '../thumbs.js';
import { deleteAllPages } from '../pageOps.js';

const $ = (id) => document.getElementById(id);

// Phones limit how many files fit into one share sheet.
const SHARE_CHUNK = 10;
const PREFS_KEY = 'export-prefs';

const prefs = { format: 'pdf', quality: '0.95', ocr: true };
let run = null; // { cancelled } while an export is running
let result = null; // { files, name, shared } once it is finished
let suggestedName = '';

function loadPrefs() {
  try {
    Object.assign(prefs, JSON.parse(localStorage.getItem(PREFS_KEY)));
  } catch (err) { /* keep the defaults */ }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch (err) { /* private mode */ }
}

// ---------- setup ----------

function defaultName() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `scan-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// The suffix is shown next to the field; drop one the user typed.
function cleanName(value) {
  return value.trim().replace(/\.(pdf|jpe?g)$/i, '').replace(/[\\/:*?"<>|]/g, '-').trim();
}

function suggestName() {
  const input = $('opt-filename');
  const isSuggestion = !cleanName(input.value) || input.value === suggestedName;
  suggestedName = defaultName();
  if (isSuggestion) input.value = suggestedName;
}

function syncSetup() {
  const isPdf = prefs.format === 'pdf';
  setSegment($('opt-format'), 'value', prefs.format);
  setSegment($('opt-quality'), 'value', prefs.quality);
  $('opt-ocr').checked = prefs.ocr;
  $('row-ocr').hidden = !isPdf;
  $('opt-filename-suffix').textContent = isPdf ? '.pdf' : '.jpg';
  $('btn-export-start').textContent = t(isPdf ? 'createPdf' : 'createImages');
}

function showStep(step, title) {
  $('export-title').textContent = title;
  $('export-setup').hidden = step !== 'setup';
  $('export-running').hidden = step !== 'running';
  $('export-done').hidden = step !== 'done';
  $('btn-export-close').hidden = step === 'running';
}

function showSetup() {
  syncSetup();
  showStep('setup', t('exportTitle'));
}

// ---------- running ----------

let shownProgress = 0;

function setProgress(value) {
  // Monotonic: a late OCR callback must not rewind the bar.
  shownProgress = Math.max(shownProgress, Math.min(1, value));
  $('export-progress-fill').style.transform = `scaleX(${shownProgress})`;
}

async function start() {
  const pages = [...state.getPages()];
  if (run || !pages.length) return;
  const thisRun = { cancelled: false };
  run = thisRun;
  const isPdf = prefs.format === 'pdf';
  const name = cleanName($('opt-filename').value) || defaultName();
  $('opt-filename').value = name;
  const total = pages.length;
  for (const page of pages) page.ocrError = false;

  shownProgress = 0;
  setProgress(0);
  $('export-progress-text').textContent = t('progress', { current: 1, total });
  $('export-error').hidden = true;
  showStep('running', t(isPdf ? 'runningPdf' : 'runningImages'));

  let index = 0;
  const onProgress = (current) => {
    if (run !== thisRun) return;
    index = current;
    setProgress((current + 0.1) / total);
    $('export-progress-text').textContent = t('progress', { current: current + 1, total });
  };
  const onOcr = (status, progress) => {
    // Loading the language data also reports 0..1 – not page progress.
    if (run !== thisRun || status !== 'recognizing text') return;
    setProgress((index + 0.1 + 0.9 * progress) / total);
  };
  const shouldCancel = () => thisRun.cancelled;
  const options = { quality: Number(prefs.quality), ocr: prefs.ocr, filename: name };

  try {
    let files;
    if (isPdf) {
      const blob = await buildPdf(pages, options, onProgress, shouldCancel, onOcr);
      files = blob && [new File([blob], `${name}.pdf`, { type: 'application/pdf' })];
    } else {
      const images = await buildImages(pages, options, onProgress, shouldCancel);
      files = images && images.map((f) => new File([f.blob], f.name, { type: 'image/jpeg' }));
    }
    if (thisRun.cancelled || !files) return;
    run = null;
    result = { files, name, shared: 0, ocrFailed: pages.some((p) => p.ocrError) };
    deliver();
  } catch (err) {
    if (thisRun.cancelled) return;
    console.error(err);
    run = null;
    result = null;
    showSetup();
    showError(t(isPdf ? 'errPdf' : 'errImages'), $('btn-export-start'));
  }
}

function cancel() {
  if (!run) return;
  run.cancelled = true;
  run = null;
  cancelOcr();
  showSetup();
}

function showError(message, before) {
  const el = $('export-error');
  el.textContent = message;
  el.hidden = false;
  before.before(el);
}

// ---------- done ----------

function formatSize(files) {
  const bytes = files.reduce((sum, f) => sum + f.size, 0);
  const mb = bytes / 1e6;
  return mb < 1
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : `${mb.toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB`;
}

function nextChunk() {
  return result.files.slice(result.shared, result.shared + SHARE_CHUNK);
}

function canShare() {
  try {
    return window.matchMedia('(pointer: coarse)').matches
      && Boolean(navigator.canShare?.({ files: nextChunk() }));
  } catch (err) {
    return false;
  }
}

function download(files) {
  for (const file of files) {
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

function deliver() {
  const { files, ocrFailed } = result;
  const size = formatSize(files);
  $('result-name').textContent = files.length === 1
    ? files[0].name
    : t('imageCount', { count: files.length });
  bindThumb($('result-thumb'), state.getPages()[0]);
  if (ocrFailed) showError(t('ocrFailed'), $('btn-share'));

  if (canShare()) {
    $('result-meta').textContent = size;
    showShare();
    // Quick exports finish while the starting tap still counts.
    if (navigator.userActivation?.isActive) share();
    return;
  }
  download(files);
  $('result-meta').textContent = t('downloaded', { size });
  showNext();
}

function showShare() {
  const { files, shared } = result;
  const chunk = nextChunk();
  $('btn-share').textContent = files.length > SHARE_CHUNK
    ? t('shareRange', { from: shared + 1, to: shared + chunk.length })
    : t('share');
  $('btn-share').hidden = false;
  $('done-next').hidden = true;
  showStep('done', t('readyTitle'));
}

function showNext() {
  $('btn-share').hidden = true;
  $('done-next').hidden = false;
  showStep('done', t('doneTitle'));
}

let sharing = false;

async function share() {
  if (sharing || !result) return;
  sharing = true;
  const chunk = nextChunk();
  try {
    // Files only: iOS saves a `title` or `text` as an extra document.
    await navigator.share({ files: chunk });
  } catch (err) {
    // Dismissed, or the tap no longer counts: the button stays.
    if (err.name === 'AbortError' || err.name === 'NotAllowedError') return;
    console.warn('share failed', err);
    download(chunk);
  } finally {
    sharing = false;
  }
  if (!result) return;
  result.shared += chunk.length;
  if (result.shared < result.files.length) showShare();
  else showNext();
}

function close() {
  if (!run) $('export-sheet').close();
}

// ---------- dialog ----------

export function init() {
  loadPrefs();
  onSegment($('opt-format'), 'value', (format) => {
    prefs.format = format;
    savePrefs();
    syncSetup();
  });
  onSegment($('opt-quality'), 'value', (quality) => {
    prefs.quality = quality;
    savePrefs();
    syncSetup();
  });
  $('opt-ocr').addEventListener('change', (e) => {
    prefs.ocr = e.target.checked;
    savePrefs();
  });
  $('export-setup').addEventListener('submit', (e) => {
    e.preventDefault();
    document.activeElement?.blur();
  });
  $('btn-export-start').addEventListener('click', start);
  $('btn-export-cancel').addEventListener('click', cancel);
  $('btn-export-close').addEventListener('click', close);
  $('btn-share').addEventListener('click', share);
  $('btn-keep').addEventListener('click', close);
  $('btn-new').addEventListener('click', () => {
    $('opt-filename').value = '';
    close();
    deleteAllPages();
  });

  const dialog = $('export-sheet');
  dialog.addEventListener('cancel', (e) => {
    if (run) e.preventDefault();
  });
  dialog.addEventListener('close', () => {
    result = null;
  });
  dialog.addEventListener('pointerdown', (e) => {
    if (e.target === dialog) close();
  });
}

export function open() {
  $('export-error').hidden = true;
  suggestName();
  showSetup();
  $('export-sheet').showModal();
}
