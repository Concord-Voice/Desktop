/** Focusable in Tab order: native controls that are not disabled, and positive tabindex. */
const TABBABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(', ');

/**
 * The first tabbable element after the banner in DOM order. With none, the `.app` root,
 * made programmatically focusable; never `<body>`, where keyboard users lose their place.
 */
export function focusTargetAfter(banner: HTMLElement): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(TABBABLE)) {
    if (banner.contains(el) || el.closest('[inert], [hidden]')) continue;
    if (banner.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) return el;
  }
  const app = banner.closest<HTMLElement>('.app');
  app?.setAttribute('tabindex', '-1');
  return app;
}
