import { describe, expect, it } from 'vitest';
import { missingLinkDestination } from './missing-link';
import type { NoteSummary } from './native';
import { joinPath } from './vault-tree';
import { wikiResolver } from './wiki-links';

const note = (id: string, path: string): NoteSummary => ({ id, path, title: id, group: 'Workspace', modifiedMs: 0 });
const source = note('source', 'Projects/Study/Source.md');

function destination(target: string, others: NoteSummary[] = []) {
  return missingLinkDestination([source, ...others], source.id, target);
}

function expectDestination(target: string, folder: string, name: string, from = source) {
  const selected = missingLinkDestination([from], from.id, target);
  expect(selected).toEqual({ folder, name });
  const created = note('created', joinPath(selected!.folder, selected!.name));
  expect(wikiResolver([from, created], true)(target, from.id)).toBe(created.id);
}

describe('missing link destinations', () => {
  it.each(['Next note', './Next note', 'Projects/Study/Next note', '/Projects/Study/Next note'])(
    'creates a sibling that satisfies %s', target => expectDestination(target, 'Projects/Study', 'Next note.md'),
  );

  it.each(['Next', './Next', '/Next'])('creates a root sibling for %s', target => {
    expectDestination(target, '', 'Next.md', note('root', 'Source.markdown'));
  });

  it.each(['Next.md', 'Next.markdown', 'Next.MD', 'Next.Markdown', 'v1.2.md'])(
    'preserves the explicit Markdown filename %s', name => expectDestination(`./${name}`, 'Projects/Study', name),
  );

  it('accepts a literal, already-parsed Unicode filename', () => {
    expectDestination('Résumé (Draft) [2] 100%', 'Projects/Study', 'Résumé (Draft) [2] 100%.md');
  });

  it.each([
    'Other/Next', '/Next', '/Projects/Next', 'Nested/Next', '/Projects/Study/Nested/Next',
    './Projects/Study/Next', '/projects/Study/Next', 'Projects/Study/Next/', 'Projects//Study/Next',
  ])('does not redirect a link aimed at a different path: %s', target => {
    expect(destination(target)).toBeUndefined();
  });

  it.each([
    ['Local', note('local', 'Projects/Study/Local.md')],
    ['./Local.md', note('local', 'Projects/Study/Local.md')],
    ['Root', note('root', 'Root.markdown')],
    ['Distant', note('distant', 'Archive/Distant.md')],
    ['/Projects/Study/Qualified.md', note('qualified', 'Projects/Study/Qualified.md')],
    ['external', { ...note('external', 'Somewhere.md'), group: 'Files' as const }],
    ['source', source],
  ])('does not create for an existing link: %s', (target, existing) => {
    expect(destination(target, existing === source ? [] : [existing])).toBeUndefined();
  });

  it('does not create a sibling to shadow ambiguous basenames', () => {
    const duplicates = [note('a', 'Archive/Shared.md'), note('b', 'Other/Shared.markdown')];
    expect(wikiResolver([source, ...duplicates], true)('Shared', source.id)).toBeUndefined();
    expect(destination('Shared', duplicates)).toBeUndefined();
  });

  it('blocks case, extension, normalized Unicode, and implied folder collisions', () => {
    expect(destination('shared', [note('a', 'Projects/Study/Shared.md')])).toBeUndefined();
    expect(destination('./Shared.markdown', [note('a', 'Archive/Shared.md')])).toBeUndefined();
    expect(destination('Shared.md', [note('a', 'Archive/Shared.md.md')])).toBeUndefined();
    expect(destination('CAFÉ', [note('a', 'Archive/cafe\u0301.md')])).toBeUndefined();
    expect(destination('New', [note('a', 'Projects/Study/new.MD/Child.md')])).toBeUndefined();
  });

  it.each([
    undefined, { ...source, path: undefined }, { ...source, group: 'Files' as const },
    { ...source, group: 'Capture' as const }, { ...source, attachment: true },
    { ...source, path: 'Projects/image.png' }, { ...source, path: '../Source.md' },
  ])('requires a managed vault Markdown source (%j)', from => {
    expect(missingLinkDestination(from ? [from] : [], source.id, 'Next')).toBeUndefined();
  });

  it.each([
    '', '.hidden', '.md', ' Next', 'Next ', 'Next.', 'Note\nname', '\0', 'Note\x85name',
    'Note<name', 'Note>name', 'Note"name', 'Note|name', 'Note?name', 'Note*name', 'CON', 'NUL.md',
    'CONOUT$.markdown', 'LPT²', 'COM1 .md', 'a'.repeat(253), 'Chart.PNG', 'doc.pdf', 'board.canvas',
    'clip.mp4', 'archive.tar.gz', 'other.txt', 'C:\\Next', 'C:/Next', 'https://example.test/Next',
    '//Next', '../Next', 'Nested/../Next', 'Projects/Study/./Next', 'Projects\\Study\\Next',
  ])('rejects attachments and unsafe names or traversal: %j', target => {
    expect(destination(target)).toBeUndefined();
  });
});
