import { describe, expect, it, vi } from 'vitest';
import type { NoteSummary } from './native';
import { inspectNote, navigatorLimits, scanBacklinks } from './note-navigator';
import { wikiResolver } from './wiki-links';

const note = (id: string, path = `${id}.md`): NoteSummary => ({ id, path, title: id, group: 'Workspace', modifiedMs: 0 });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('inspectNote', () => {
  it('uses editor offsets and excludes headings and links inside properties, comments, and code', () => {
    const source = [
      '---', 'aliases: ["[[property]]"]', '---', '# First ###', 'Setext', '===', '',
      '```md', '# fenced [[ignored]]', '```', '`[[inline]]` <!-- [[comment]] --> %% [[obsidian]] %%',
      '## Last',
    ].join('\n');
    expect(inspectNote(source.replaceAll('\n', '\r\n'))).toEqual({
      headings: [
        { label: 'First', level: 1, position: source.indexOf('# First') },
        { label: 'Setext', level: 1, position: source.indexOf('Setext') },
        { label: 'Last', level: 2, position: source.indexOf('## Last') },
      ],
      links: [], truncated: false,
    });
  });

  it('extracts local wiki links, embeds, and Markdown destinations via shared parsing rules', () => {
    const source = [
      '[[Page#Section#Child|see here]] ![[Sketch.png|300]] [[#^block]] [[bad|]]',
      '[direct](../My%20Note.md#Child%20Name) [ref][ Key ] ![image](art.png) [bad](%zz.md)',
      '[external](https://example.com) [network](//example.com) [encoded](https%3Aexample.com)',
      '', '[Key]: <../Other%20Note.md> "Title"', '[key]: ignored.md',
    ].join('\n');
    expect(inspectNote(source).links).toEqual([
      { label: 'see here', target: 'Page', heading: 'Section#Child', relative: false, position: source.indexOf('[[Page') },
      { label: '300', target: 'Sketch.png', relative: false, position: source.indexOf('![[Sketch') },
      { label: '#^block', target: '', heading: '^block', relative: false, position: source.indexOf('[[#^block') },
      { label: 'direct', target: '../My Note.md', heading: 'Child Name', relative: true, position: source.indexOf('[direct]') },
      { label: 'ref', target: '../Other Note.md', relative: true, position: source.indexOf('[ref]') },
      { label: 'image', target: 'art.png', relative: true, position: source.indexOf('![image]') },
    ]);
  });

  it('limits rows and skips oversized documents without parsing a misleading partial link', () => {
    expect(inspectNote('# x\n[[Destination]]\n'.repeat(navigatorLimits.rows + 1))).toMatchObject({
      headings: { length: navigatorLimits.rows }, links: { length: navigatorLimits.rows }, truncated: true,
    });
    expect(inspectNote('# x\n'.padEnd(navigatorLimits.characters + 1))).toEqual({ headings: [], links: [], truncated: true });
  });
});

describe('scanBacklinks', () => {
  it('resolves each occurrence from its source and skips current note and non-note entries', async () => {
    const notes = [note('target', 'One/Target.md'), note('other', 'Two/Target.md'), note('source', 'One/Source.md'),
      { ...note('attachment'), attachment: true }, { ...note('outside'), group: 'Files' as const }];
    const read = vi.fn(async (id: string) => id === 'source' ? '# Header\r\n[[Target#Heading]] and [linked](./Target.md)' : '[[Target]]');
    const links = wikiResolver(notes, true);
    const resolve = vi.fn((target: string, source: string) => links(target, source));
    const result = await scanBacklinks('target', notes, read, resolve, new AbortController().signal);
    expect(result).toEqual({
      matches: [
        { id: 'source', title: 'source', line: 2, position: '# Header\n'.length, label: 'Target#Heading' },
        { id: 'source', title: 'source', line: 2, position: '# Header\n[[Target#Heading]] and '.length, label: 'linked' },
      ], scanned: 2, failed: 0, oversized: 0, limited: false,
    });
    expect(read.mock.calls.map(([id]) => id)).toEqual(['other', 'source']);
    expect(resolve).toHaveBeenCalledWith('./Target.md', 'source', true);
  });

  it('bounds reads and reports unreadable and oversized sources', async () => {
    const notes = Array.from({ length: navigatorLimits.sources + 2 }, (_, index) => note(String(index)));
    const read = vi.fn(async (id: string) => {
      if (id === '0') throw new Error('unreadable');
      if (id === '1') return ' '.repeat(navigatorLimits.characters + 1);
      return '';
    });
    expect(await scanBacklinks('target', notes, read, () => undefined, new AbortController().signal)).toEqual({
      matches: [], failed: 1, oversized: 1, scanned: navigatorLimits.sources - 2, limited: true,
    });
    expect(read).toHaveBeenCalledTimes(navigatorLimits.sources);
  });

  it('caps results by occurrence', async () => {
    const result = await scanBacklinks('target', [note('source')], async () => '[[target]] '.repeat(navigatorLimits.matches + 1), id => id, new AbortController().signal);
    expect(result).toMatchObject({ matches: { length: navigatorLimits.matches }, scanned: 1, limited: true });
  });

  it('does not parse or schedule more reads if cancelled during an in-flight IPC read', async () => {
    const controller = new AbortController();
    const pending = deferred<string>();
    const started = deferred<void>();
    const read = vi.fn(() => { started.resolve(); return pending.promise; });
    const resolve = vi.fn();
    const scan = scanBacklinks('target', [note('one'), note('two')], read, resolve, controller.signal);
    await started.promise;
    controller.abort();
    pending.resolve('[[target]]');
    expect(await scan).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
    expect(resolve).not.toHaveBeenCalled();
  });
});
