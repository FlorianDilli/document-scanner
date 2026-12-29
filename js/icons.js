// icons.js – inline SVG icon set: 20x20 boxes, 1.6 px strokes in
// currentColor. Injected as real elements, so the CSP stays intact.

const SVG_NS = 'http://www.w3.org/2000/svg';

const ICONS = {
  back: '<path d="M12.5 4.5 7 10l5.5 5.5"/>',
  close: '<path d="m5 5 10 10M15 5 5 15"/>',
  plus: '<path d="M10 4v12M4 10h12"/>',
  trash: '<path d="M3.5 5.5h13M8 5.5V3.5h4v2M5 5.5l.7 11h8.6l.7-11M8.3 8.7v4.6M11.7 8.7v4.6"/>',
  crop: '<path d="M5.5 2v12.5H18M2 5.5h12.5V18"/>',
  // sheet with an arrow turning counter-clockwise over it
  rotate: '<path d="M3 9.5h9v8H3zM16.5 12.5V9a5 5 0 0 0-5-5H8M10.5 1.5 8 4l2.5 2.5"/>',
  // skewed sheet with corner dots: the detected outline
  auto: '<path d="m6 4.5 8.5 1M15.7 7.2l.6 7.3M14.3 15.9l-8.6-.8M3.9 13.2l.4-7"/><circle cx="4.5" cy="4.4" r="1.5"/><circle cx="16" cy="5.6" r="1.5"/><circle cx="16.2" cy="16" r="1.5"/><circle cx="4" cy="14.9" r="1.5"/>',
  full: '<path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4"/>',
};

export function ic(name, size = 20) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.classList.add('icon');
  svg.innerHTML = ICONS[name] || '';
  return svg;
}

// Replace every <span data-icon="name"> inside root with the icon.
export function mountIcons(root = document) {
  root.querySelectorAll('span[data-icon]').forEach((slot) => {
    slot.replaceWith(ic(slot.dataset.icon));
  });
}
