import { describe, expect, it } from 'vitest';
import type { BoardText } from './board';
import { boardTemplates, freeTemplateName, rebaseLinks, templateExists } from './board-templates';
import type { NoteSummary } from './native';

const file = (path: string, more: Partial<NoteSummary> = {}): NoteSummary => ({ id: `attachment:${path}`, title: path.split('/').at(-1)!.replace('.board.svg', ''), path, group: 'Workspace', attachment: true, modifiedMs: 0, ...more });
const text = (value: string): BoardText => ({ id: value, type: 'text', color: 'ink', size: 20, x: 0, y: 0, text: value });

describe('whiteboard templates', () => {
  it('lists only whiteboards in the templates folder and its subfolders, by name', () => {
    const files = [file('Templates/Plan 10.board.svg'), file('Templates/Plan 2.board.svg'), file('templates/Work/Flow.board.svg'), file('Templates/Photo.png'),
      file('Templates 2/Other.board.svg'), file('Board.board.svg'), file('Templates/Open.board.svg', { generic: true })];
    expect(boardTemplates(files, 'Templates').map(({ title }) => title)).toEqual(['Flow', 'Plan 2', 'Plan 10']);
  });

  it('suggests a name that is free in the folder itself', () => {
    const files = [file('Templates/Plan.board.svg'), file('Templates/plan 2.board.svg'), file('Templates/Work/Flow.board.svg')];
    expect(templateExists('PLAN.board.svg', files, 'Templates')).toBe(true);
    expect(freeTemplateName('Plan.board.svg', files, 'Templates')).toBe('Plan 3.board.svg');
    expect(freeTemplateName('Flow.board.svg', files, 'Templates')).toBe('Flow.board.svg');
  });

  it('rewrites only the links that would otherwise change what they mean', () => {
    const paths: Record<string, string> = { 'A/Near.png': 'A/Near.png', '/A/Near.png': 'A/Near.png', '/A/Note': 'A/Note.md' };
    const resolve = (target: string, _wiki: boolean, location: string) =>
      target === 'Everywhere' ? 'Everywhere.md' : target === 'Note' ? location.startsWith('A/') ? 'A/Note.md' : 'B/Note.md' : paths[target] ?? (location.startsWith('A/') ? paths[`A/${target}`] : undefined);
    const items = [text('![[Near.png|300]]'), text('[[Note|label]] and [[Everywhere]]'), text('[[Missing]]')];
    expect(rebaseLinks(items, 'A/Board.board.svg', 'B/Board.board.svg', resolve).map(item => (item as BoardText).text))
      .toEqual(['![[/A/Near.png|300]]', '[[/A/Note|label]] and [[Everywhere]]', '[[Missing]]']);
    expect(rebaseLinks(items, 'A/Board.board.svg', 'A/Other.board.svg', resolve)).toEqual(items);
  });
});
