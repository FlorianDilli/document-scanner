// i18n.js – all UI strings live here (single UI language: German).

export const STRINGS = {
  // pages
  pickPhotos: 'Fotos auswählen',
  dropHint: 'oder Bilder hierher ziehen',
  addPhotos: 'Fotos hinzufügen',
  export: 'Exportieren',
  pageCount: '{count} Seiten',
  pageCountOne: '1 Seite',
  importing: 'Foto {current} von {total} …',
  sortHint: 'Zum Sortieren halten und ziehen',
  deleteAll: 'Alle löschen',
  openPage: 'Seite {i} öffnen',
  checkFrame: 'Rahmen prüfen',
  deletePage: 'Seite löschen',
  deletePageN: 'Seite {i} löschen',
  look: 'Darstellung',
  lookAll: 'Darstellung aller Seiten',
  lookBw: 'S/W',
  lookPhoto: 'Foto',

  // one page
  allPages: 'Alle Seiten',
  pagePosition: '{current} von {total}',
  filmstrip: 'Seite wechseln',
  goToPage: 'Zu Seite {i}',
  crop: 'Zuschneiden',
  rotate: 'Drehen',

  // crop
  cropHint: 'Ecken auf das Blatt ziehen',
  cropAuto: 'Automatisch',
  cropFull: 'Ganzes Foto',
  cancel: 'Abbrechen',
  apply: 'Übernehmen',
  noEdges: 'Keine Blattkanten gefunden – zieh die Ecken von Hand.',
  invalidFrame: 'So lässt sich das Blatt nicht zuschneiden – die Ecken überkreuzen sich.',

  // export
  exportTitle: 'Exportieren',
  close: 'Schließen',
  format: 'Format',
  formatPdf: 'PDF',
  formatImages: 'Bilder',
  filename: 'Dateiname',
  quality: 'Qualität',
  qualityLow: 'Kompakt',
  qualityMedium: 'Mittel',
  qualityHigh: 'Hoch',
  ocr: 'Text erkennen',
  ocrDesc: 'Text im PDF lässt sich suchen und kopieren',
  createPdf: 'PDF erstellen',
  createImages: 'Bilder erstellen',
  runningPdf: 'PDF wird erstellt',
  runningImages: 'Bilder werden erstellt',
  progress: 'Seite {current} von {total}',
  readyTitle: 'Bereit zum Sichern',
  doneTitle: 'Fertig',
  share: 'Sichern oder teilen',
  shareRange: 'Bilder {from}–{to} sichern',
  downloaded: '{size}, im Download-Ordner',
  imageCount: '{count} Bilder',
  imageCountOne: '1 Bild',
  keepPages: 'Seiten behalten',
  newScan: 'Neuer Scan',
  ocrFailed: 'Bei mindestens einer Seite hat die Texterkennung nicht geklappt. Sie ist trotzdem im PDF.',

  // messages
  undo: 'Rückgängig',
  pageDeleted: 'Seite gelöscht',
  allDeleted: 'Alle Seiten gelöscht',
  updateHint: 'Neue Version verfügbar',
  reload: 'Neu laden',
  errGeneric: 'Das hat nicht geklappt. Versuch es noch einmal.',
  errLoad: 'Gespeicherte Seiten konnten nicht geladen werden.',
  errCvLoad: 'Die Blatterkennung konnte nicht geladen werden. Prüf deine Verbindung und lade neu.',
  errPdf: 'Das PDF konnte nicht erstellt werden. Mit weniger Seiten oder kompakter Qualität klappt es eher.',
  errImages: 'Die Bilder konnten nicht erstellt werden. Mit weniger Seiten klappt es eher.',
  errDecode: 'Ein Bild konnte nicht gelesen werden. Dein Browser unterstützt das Format vielleicht nicht.',
};

export function t(key, vars) {
  let s = STRINGS[key] || key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      s = s.replace(`{${k}}`, String(v));
    }
  }
  return s;
}

// Fill the markup once: [data-i18n] sets the text, [data-i18n-label]
// the accessible name (and tooltip of icon buttons).
export function applyI18n(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  root.querySelectorAll('[data-i18n-label]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nLabel));
    if (el.tagName === 'BUTTON') el.title = t(el.dataset.i18nLabel);
  });
}
