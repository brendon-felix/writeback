export const defaultEditorWidth = 798;
export const minimumEditorWidth = 520;
export const editorEdges = ['left', 'right'] as const;
export type EditorEdge = typeof editorEdges[number];

export function clampEditorWidth(width: number, available: number) {
  const min = Math.min(minimumEditorWidth, available);
  return Math.round(Math.max(min, Math.min(available, width)));
}

export function dragEditorWidth(start: number, deltaX: number, available: number, edge: EditorEdge) {
  // The text column is centered, so both sides move by the pointer delta.
  return clampEditorWidth(start + 2 * deltaX * (edge === 'left' ? -1 : 1), available);
}

export function readEditorWidth(width: unknown) {
  return typeof width === 'number' && Number.isFinite(width) && width > 0
    ? Math.max(minimumEditorWidth, Math.round(width)) : defaultEditorWidth;
}
