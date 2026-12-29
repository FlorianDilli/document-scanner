# Scanner

A personal document scanner that runs as static files on **GitHub Pages**: no
backend, no accounts, no network calls after the first load.

1. **Pick photos** from the camera roll. The sheet in each photo is found,
   cropped and straightened automatically, right on the overview.
2. **Check** the pages. S/W or Foto applies to all pages from the overview or
   to one page from its own view; hold and drag to reorder. Pages without
   clear edges are marked "Rahmen prüfen".
3. **Export** as one A4 PDF (with searchable text, German + English) or as
   JPEGs. Phones get the share sheet, everything else a download. Afterwards,
   keep the pages or start a new scan.

Pages are saved in the browser and survive a reload. The app works offline
after the first visit and can be added to the home screen. UI language: German.

## Run locally

Opening `index.html` directly via `file://` will not work: browsers block ES
module scripts (CORS) and, with the app's CSP, also stylesheets on `file://`
pages. Serve the folder over HTTP instead:

    python3 -m http.server 8000

then open http://localhost:8000/. Any static server works (`npx serve`, …);
Python's built-in one already sends the correct MIME types
(`text/javascript`, `application/wasm`).

## Deploy on GitHub Pages

1. Push this repository to GitHub.
2. Repository **Settings → Pages → Build and deployment → Source**:
   select **Deploy from a branch**, branch `main` (or `master`), folder `/ (root)`.
3. The app is then available at `https://<user>.github.io/<repo>/`.

All paths are relative (`./vendor/...`), so the app works under any subpath
(`/repo/`). No server configuration is needed.

## How it works

```
index.html            markup of all views (CSP meta tag)
css/app.css           styles, light and dark
js/main.js            bootstrap, history-based navigation, app updates
js/state.js           page list model + pub/sub (only global state)
js/storage.js         IndexedDB persistence (blobs + metadata)
js/i18n.js            all UI strings
js/ui.js              toasts, segmented controls, motion helpers
js/icons.js           inline SVG icon set
js/thumbs.js          one shared, serially rendered thumbnail per page
js/pageOps.js         save, look, delete with undo
js/camera.js          photo picker, EXIF decode, downscaling
js/pipeline.js        original → warp → rotate → filter (with caches)
js/cv-worker.js       OpenCV worker: detect, warp, filter, rotate
js/cvClient.js        promise wrapper around the worker (transferables)
js/cornerEditor.js    draggable corners + loupe (Pointer Events)
js/ocr.js             Tesseract.js wrapper (one reused worker)
js/pdf.js             A4 PDF with invisible text layer (pdf-lib + fontkit)
js/images.js          one JPEG per page
js/views/home.js      overview: import, look for all, reorder, delete
js/views/page.js      one page: result, look, turn, zoom, swipe
js/views/crop.js      corners on the original photo, apply or cancel
js/views/export.js    export dialog: setup → running → done
vendor/               all third-party code (see vendor/README.md)
icons/                PWA icons (192 / 512 / maskable)
sw.js                 service worker (precache + cache-first for vendor/)
manifest.webmanifest  PWA manifest (relative start_url/scope)
```

**Pipeline (non-destructive):** `original → warp(corners) → rotate →
filter(params) → [OCR] → PDF`. The original photo is never modified; warped
and filtered results are cached in memory for fast filter switching and are
invalidated automatically when their inputs change.

**Detection inset:** a detected outline is shrunk ~1% per side toward its
center before it reaches the corner editor, so the selection forwarded on
"apply" is slightly smaller than the raw detection and no background
artifacts (a sliver of the table, shadows) remain at the edges of the
cropped document. Corners can still be dragged outward.

**Missed detection:** detection is deterministic on the photo and runs once,
on import. When no page edges are found the frame falls back to the full photo
and the page is marked "Rahmen prüfen"; tapping it opens the crop view.
Applying a frame there, changed or not, clears the mark.

**Threading:** all OpenCV work runs in a dedicated Web Worker (pixel buffers
are transferred, not copied). Tesseract.js runs in its own worker (one
instance, reused, terminated after 2 minutes idle). The UI thread stays
responsive; progress/spinners are shown for detect, warp, OCR and export.

**Memory:** phone photos are downscaled so the long edge is at most 4000 px
(iOS Safari canvas limits). Detection runs on a ~1000 px copy, thumbnails on a
~1200 px copy; the full resolution (capped at 3508 px, A4 @ 300 DPI) is
rendered for the open page and at export time. Every OpenCV `Mat` is `.delete()`d in `finally`
blocks.

## Updating vendored libraries

See `vendor/README.md` for the pinned versions, source URLs and licenses.
To update: download the exact file from the source URL, replace the vendored
file, and update the version table. Never load anything from a CDN at
runtime — the CSP (`default-src 'self'`) blocks it.

## Known limitations and deliberate deviations

- **Offline precaching:** the service worker precaches the app shell and all
  of `vendor/` (~63 MB) file-by-file at install, each inside `try/catch`, so
  a single failure (e.g. a huge file on a slow connection) never aborts the
  install. Anything missed is cached on first use (cache-first runtime
  handler). The app always works online; full offline support kicks in after
  the large files have been cached (first scan / first OCR). This follows the
  brief's allowance to lazy-load OpenCV/Tesseract on first need.
- **Invisible text layer:** implemented with `opacity: 0` in `drawText`
  (verified: text is selectable/searchable in Chrome's PDF viewer, Firefox
  pdf.js, macOS Preview and iOS Files; the PDF contains a ToUnicode CMap and
  an ExtGState with `/ca 0`).
- **No cross-origin isolation:** GitHub Pages cannot set COOP/COEP headers,
  so `SharedArrayBuffer` and multi-threaded wasm are not used anywhere
  (single-threaded OpenCV.js and Tesseract builds).
- **HEIC:** iOS Safari converts HEIC to JPEG when using the file input;
  decode failures show a clear error message.

## Debug mode

Append `?debug=1` to the URL to log timings of the detect / warp / filter /
OCR / PDF steps to the console.

## Licenses

All vendored libraries are open-source (BSD-3, Apache-2.0, MIT, SIL-OFL);
see `vendor/README.md` for the full list with versions, source URLs and
licenses.
