import { LanguageDescription } from '@codemirror/language';

export const fenceLanguages = [
  LanguageDescription.of({ name: 'JavaScript', alias: ['js', 'jsx', 'mjs'], load: async () => (await import('@codemirror/lang-javascript')).javascript({ jsx: true }) }),
  LanguageDescription.of({ name: 'TypeScript', alias: ['ts', 'tsx'], load: async () => (await import('@codemirror/lang-javascript')).javascript({ typescript: true, jsx: true }) }),
  LanguageDescription.of({ name: 'JSON', load: async () => (await import('@codemirror/lang-json')).json() }),
  LanguageDescription.of({ name: 'Python', alias: ['py'], load: async () => (await import('@codemirror/lang-python')).python() }),
  LanguageDescription.of({ name: 'Rust', alias: ['rs'], load: async () => (await import('@codemirror/lang-rust')).rust() }),
];
