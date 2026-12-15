import { highlightTree } from '@lezer/highlight';
import { describe, expect, it } from 'vitest';
import { codeColors } from './code-colors';
import { fenceLanguage } from './fence-languages';
import { loadSourceLanguage } from './source-language';

async function tokens(text: string, support: NonNullable<ReturnType<typeof loadSourceLanguage>>) {
  const { language } = await support;
  const result = new Map<string, string>();
  highlightTree(language.parser.parse(text), codeColors, (from, to, classes) => {
    result.set(text.slice(from, to), classes);
  });
  return result;
}

describe('shared code highlighting', () => {
  it('distinguishes function names, bindings, types, properties and operators in TypeScript', async () => {
    const result = await tokens('function greet(user: Person) { return user.name + "!"; }', loadSourceLanguage('typescript')!);
    for (const [token, role] of [
      ['function', 'keyword'], ['greet', 'function'], ['Person', 'type'], ['return', 'control'],
      ['name', 'property'], ['+', 'operator'], ['"!"', 'string'], ['{', 'punctuation'],
    ]) expect(result.get(token)?.split(' '), token).toContain(`wb-code-${role}`);
    expect((await tokens('const answer = 42;', loadSourceLanguage('typescript')!)).get('answer')).toBe('wb-code-binding');
  });

  it('reuses source grammars for fenced languages and leaves unknown names alone', async () => {
    expect(fenceLanguage('C++ title="example"')).toBe(fenceLanguage('cpp'));
    expect(await fenceLanguage('yml')!.load()).toBe(await loadSourceLanguage('yaml'));
    expect(fenceLanguage('unknown')).toBeNull();
    const result = await tokens('SELECT name FROM users WHERE id = 42;', fenceLanguage('sql')!.load());
    expect(result.get('SELECT')).toBe('wb-code-keyword');
    expect(result.get('42')).toBe('wb-code-literal');
  });
});
