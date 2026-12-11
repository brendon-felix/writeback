// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { dismissBackdrop } from './dismiss-backdrop';

it('dismisses only a primary click that starts and ends outside the dialog', () => {
  const dialog = document.createElement('dialog');
  const button = dialog.appendChild(document.createElement('button'));
  dialog.getBoundingClientRect = () => new DOMRect(100, 100, 200, 200);
  const dismiss = vi.fn();
  const action = dismissBackdrop(dialog, dismiss);
  const down = (x: number, target: HTMLElement = dialog, isPrimary = true) => {
    const event = new MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: 150 });
    Object.defineProperty(event, 'isPrimary', { value: isPrimary });
    target.dispatchEvent(event);
  };
  const click = (x: number, detail = 1) => dialog.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: 150, detail }));
  down(110); click(110); // dialog padding
  down(150, button); click(80); // drag out from a control
  down(80); click(110); // drag into dialog
  down(80, dialog, false); click(80);
  down(80); click(80, 0); // keyboard or programmatic activation
  down(80); dialog.dispatchEvent(new Event('pointercancel')); click(80);
  expect(dismiss).not.toHaveBeenCalled();
  down(80); click(80);
  expect(dismiss).toHaveBeenCalledOnce();
  action.destroy();
  down(80); click(80);
  expect(dismiss).toHaveBeenCalledOnce();
});
