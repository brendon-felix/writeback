import { expect, it } from 'vitest';
import { clampEditorWidth, defaultEditorWidth, dragEditorWidth, readEditorWidth } from './editor-width';

it('resizes around the center without snapping to fixed widths', () => {
  expect(dragEditorWidth(defaultEditorWidth, -37, 1000, 'right')).toBe(724);
  expect(dragEditorWidth(defaultEditorWidth, 31, 1000, 'right')).toBe(860);
  expect(dragEditorWidth(defaultEditorWidth, -31, 1000, 'left')).toBe(860);
});

it('clamps the displayed width to the pane, including very narrow windows', () => {
  expect(dragEditorWidth(798, 200, 944, 'right')).toBe(944);
  expect(dragEditorWidth(798, 500, 944, 'left')).toBe(520);
  expect(clampEditorWidth(798, 210)).toBe(210);
});

it('defaults older or invalid layouts and retains a chosen width across restarts', () => {
  expect(readEditorWidth(undefined)).toBe(defaultEditorWidth);
  expect(readEditorWidth('600')).toBe(defaultEditorWidth);
  expect(readEditorWidth(Infinity)).toBe(defaultEditorWidth);
  expect(readEditorWidth(400)).toBe(520);
  expect(readEditorWidth(642)).toBe(642);
});
