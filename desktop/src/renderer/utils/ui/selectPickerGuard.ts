/**
 * Keeps an open <select> list (styles/controls.css) to itself.
 *
 * The system menu used to run outside the page, so the page never saw what happened in it.
 * The themed list is part of the page and focus sits on its <option>, so without this the
 * Escape that closes the list would also close the dialog behind it, letters typed to find
 * an option would run shortcuts, and a click that dismisses the list would press whatever
 * is under the pointer (a dialog backdrop loses the form).
 *
 * Only propagation stops for keys; the browser still moves, picks and closes.
 */
export function installSelectPickerGuard(): () => void {
  let dismissing: HTMLSelectElement | null = null;

  const onKeyDown = (event: KeyboardEvent) => {
    if (!(event.target instanceof HTMLOptionElement)) return;
    // Tab belongs to focus traps, and modified chords (mute, deafen) work everywhere.
    if (event.key === 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return;
    event.stopPropagation();
  };

  const onPointerDown = (event: PointerEvent) => {
    const focused = document.activeElement;
    const select = focused instanceof HTMLOptionElement ? focused.closest('select') : null;
    dismissing = select?.contains(event.target as Node) ? null : select;
    if (dismissing) event.stopPropagation();
  };

  const swallow = (event: MouseEvent) => {
    // detail 0 is a click from the keyboard or a script, which no pointerdown came before.
    if (!dismissing || event.detail === 0) return;
    event.stopPropagation();
    event.preventDefault();
    // A dismissed picker drops focus on the body. Put it in the field that was clicked, or the
    // typing meant for that field would pick an option in the select.
    if (event.type !== 'click') return;
    const field = (event.target as Element).closest<HTMLElement>(
      'input, textarea, [contenteditable]'
    );
    (field ?? dismissing).focus();
  };

  const listeners: [string, EventListener][] = [
    ['keydown', onKeyDown as EventListener],
    ['pointerdown', onPointerDown as EventListener],
    ['mousedown', swallow as EventListener],
    ['click', swallow as EventListener],
  ];
  for (const [type, listener] of listeners) globalThis.addEventListener(type, listener, true);
  return () => {
    for (const [type, listener] of listeners) globalThis.removeEventListener(type, listener, true);
  };
}
