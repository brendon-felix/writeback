// Load through Vite's normal imports so smoke tests use the same CodeMirror as the editor.
export { EditorView } from '@codemirror/view';
export { undo } from '@codemirror/commands';
export { getCM, Vim } from '@replit/codemirror-vim';
export { mount, unmount } from 'svelte';
