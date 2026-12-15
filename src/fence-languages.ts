import { LanguageDescription } from '@codemirror/language';
import { formatExtensions, formatLabel, sourceFormats, type SourceFormat } from './source-formats';
import { loadSourceLanguage } from './source-language';

const extraAliases: Partial<Record<SourceFormat, string[]>> = {
  shell: ['sh', 'bash', 'zsh', 'shellscript'], cpp: ['c++'], csharp: ['c#', 'cs'],
  objc: ['objective-c'], docker: ['containerfile'], properties: ['config'],
};

const fenceLanguages = new Map<string, LanguageDescription>();
for (const format of sourceFormats) {
  if (format === 'markdown' || format === 'text') continue;
  const name = formatLabel(format);
  const aliases = [...formatExtensions(format), ...(extraAliases[format] ?? [])];
  const description = LanguageDescription.of({ name, alias: aliases, load: () => loadSourceLanguage(format)! });
  for (const alias of [format, ...description.alias]) fenceLanguages.set(alias, description);
}

export function fenceLanguage(info: string) {
  return fenceLanguages.get(info.trim().split(/\s+/, 1)[0].toLowerCase()) ?? null;
}
