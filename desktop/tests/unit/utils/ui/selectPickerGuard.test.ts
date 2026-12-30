import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installSelectPickerGuard } from '../../../../src/renderer/utils/ui/selectPickerGuard';

// jsdom has no picker, but it can focus an option, which is how an open picker looks to the page.
describe('installSelectPickerGuard', () => {
  let uninstall: () => void;
  let option: HTMLOptionElement;
  let select: HTMLSelectElement;
  let outside: HTMLButtonElement;
  const seen = vi.fn();
  const types = ['keydown', 'pointerdown', 'mousedown', 'click'] as const;

  beforeEach(() => {
    uninstall = installSelectPickerGuard();
    document.body.innerHTML =
      '<select><option tabindex="0">One</option></select><button>Behind</button>';
    select = document.querySelector('select')!;
    option = document.querySelector('option')!;
    outside = document.querySelector('button')!;
    seen.mockClear();
    for (const type of types) document.addEventListener(type, seen, true);
  });

  afterEach(() => {
    for (const type of types) document.removeEventListener(type, seen, true);
    uninstall();
    document.body.innerHTML = '';
  });

  const press = (target: Element, key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  };

  const clickOn = (target: Element) =>
    (['pointerdown', 'mousedown', 'click'] as const).map((type) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1 });
      target.dispatchEvent(event);
      return event;
    });

  it.each(['Escape', 'Enter', 'ArrowDown', 'm'])(
    'keeps %s in an open list from the page without cancelling it',
    (key) => {
      expect(press(option, key).defaultPrevented).toBe(false);
      expect(seen).not.toHaveBeenCalled();
    }
  );

  it.each<[string, KeyboardEventInit]>([
    ['Tab', {}],
    ['m', { ctrlKey: true, shiftKey: true }],
    ['m', { metaKey: true }],
    ['m', { altKey: true }],
  ])('lets %s %o through to focus traps and shortcuts', (key, init) => {
    press(option, key, init);
    expect(seen).toHaveBeenCalledOnce();
  });

  it('leaves keys alone when no list is open', () => {
    press(select, 'Escape');
    expect(seen).toHaveBeenCalledOnce();
  });

  it('spends an outside click on closing the list and returns focus to the select', () => {
    option.focus();
    expect(document.activeElement).toBe(option);

    const [, , click] = clickOn(outside);

    expect(seen).not.toHaveBeenCalled();
    expect(click.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(select);

    clickOn(outside);
    expect(seen).toHaveBeenCalledTimes(3);
  });

  it('puts focus in the field that dismissed the list, so typing cannot change the select', () => {
    document.body.insertAdjacentHTML('beforeend', '<input />');
    const field = document.querySelector('input')!;
    option.focus();

    clickOn(field);

    expect(document.activeElement).toBe(field);
  });

  it('lets a keyboard or scripted click through after the list was dismissed', () => {
    option.focus();
    clickOn(outside);

    outside.click();

    expect(seen).toHaveBeenCalledOnce();
  });

  it('lets a click on an option through', () => {
    option.focus();
    clickOn(option);
    expect(seen).toHaveBeenCalledTimes(3);
  });
});
