import { LanguageSupport, StreamLanguage, type StreamParser } from '@codemirror/language';
import type { SourceFormat } from './source-formats';

const stream = (load: () => Promise<StreamParser<unknown>>) => async () => new LanguageSupport(StreamLanguage.define(await load()));
const loaders: Record<Exclude<SourceFormat, 'markdown' | 'text'>, () => Promise<LanguageSupport>> = {
  javascript: async () => (await import('@codemirror/lang-javascript')).javascript({ jsx: true }),
  typescript: async () => (await import('@codemirror/lang-javascript')).javascript({ typescript: true }),
  tsx: async () => (await import('@codemirror/lang-javascript')).javascript({ typescript: true, jsx: true }),
  json: async () => (await import('@codemirror/lang-json')).json(),
  python: async () => (await import('@codemirror/lang-python')).python(),
  rust: async () => (await import('@codemirror/lang-rust')).rust(),
  html: async () => (await import('@codemirror/lang-html')).html(),
  component: async () => (await import('@codemirror/lang-html')).html(),
  php: async () => (await import('@codemirror/lang-php')).php(),
  css: async () => (await import('@codemirror/lang-css')).css(),
  xml: stream(async () => (await import('@codemirror/legacy-modes/mode/xml')).xml),
  scss: stream(async () => (await import('@codemirror/legacy-modes/mode/css')).sCSS),
  sass: stream(async () => (await import('@codemirror/legacy-modes/mode/sass')).sass),
  yaml: stream(async () => (await import('@codemirror/legacy-modes/mode/yaml')).yaml),
  toml: stream(async () => (await import('@codemirror/legacy-modes/mode/toml')).toml),
  shell: stream(async () => (await import('@codemirror/legacy-modes/mode/shell')).shell),
  powershell: stream(async () => (await import('@codemirror/legacy-modes/mode/powershell')).powerShell),
  c: stream(async () => (await import('@codemirror/legacy-modes/mode/clike')).c),
  cpp: stream(async () => (await import('@codemirror/legacy-modes/mode/clike')).cpp),
  objc: stream(async () => (await import('@codemirror/legacy-modes/mode/clike')).objectiveC),
  csharp: stream(async () => (await import('@codemirror/legacy-modes/mode/clike')).csharp),
  java: stream(async () => (await import('@codemirror/legacy-modes/mode/clike')).java),
  kotlin: stream(async () => (await import('@codemirror/legacy-modes/mode/clike')).kotlin),
  scala: stream(async () => (await import('@codemirror/legacy-modes/mode/clike')).scala),
  dart: stream(async () => (await import('@codemirror/legacy-modes/mode/clike')).dart),
  swift: stream(async () => (await import('@codemirror/legacy-modes/mode/swift')).swift),
  go: stream(async () => (await import('@codemirror/legacy-modes/mode/go')).go),
  ruby: stream(async () => (await import('@codemirror/legacy-modes/mode/ruby')).ruby),
  perl: stream(async () => (await import('@codemirror/legacy-modes/mode/perl')).perl),
  lua: stream(async () => (await import('@codemirror/legacy-modes/mode/lua')).lua),
  sql: stream(async () => (await import('@codemirror/legacy-modes/mode/sql')).standardSQL),
  haskell: stream(async () => (await import('@codemirror/legacy-modes/mode/haskell')).haskell),
  clojure: stream(async () => (await import('@codemirror/legacy-modes/mode/clojure')).clojure),
  scheme: stream(async () => (await import('@codemirror/legacy-modes/mode/scheme')).scheme),
  r: stream(async () => (await import('@codemirror/legacy-modes/mode/r')).r),
  groovy: stream(async () => (await import('@codemirror/legacy-modes/mode/groovy')).groovy),
  julia: stream(async () => (await import('@codemirror/legacy-modes/mode/julia')).julia),
  erlang: stream(async () => (await import('@codemirror/legacy-modes/mode/erlang')).erlang),
  cmake: stream(async () => (await import('@codemirror/legacy-modes/mode/cmake')).cmake),
  docker: stream(async () => (await import('@codemirror/legacy-modes/mode/dockerfile')).dockerFile),
  properties: stream(async () => (await import('@codemirror/legacy-modes/mode/properties')).properties),
  diff: stream(async () => (await import('@codemirror/legacy-modes/mode/diff')).diff),
  protobuf: stream(async () => (await import('@codemirror/legacy-modes/mode/protobuf')).protobuf),
  tex: stream(async () => (await import('@codemirror/legacy-modes/mode/stex')).stex),
};

const loading = new Map<SourceFormat, Promise<LanguageSupport>>();
export function loadSourceLanguage(format: SourceFormat) {
  if (format === 'markdown' || format === 'text') return;
  let task = loading.get(format);
  if (!task) {
    task = loaders[format]().catch(error => { loading.delete(format); throw error; });
    loading.set(format, task);
  }
  return task;
}
