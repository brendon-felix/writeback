import formats from './source-formats.json';

export type SourceFormat = keyof typeof formats;
const extensions = new Map<string, SourceFormat>();
const filenames = new Map<string, SourceFormat>();
for (const [kind, format] of Object.entries(formats) as [SourceFormat, { extensions: string[]; filenames?: string[] }][]) {
  for (const ext of format.extensions) extensions.set(ext, kind);
  for (const name of format.filenames ?? []) filenames.set(name, kind);
}

export function fileFormat(path?: string): SourceFormat | undefined {
  const name = path?.split(/[/\\]/).at(-1)?.toLowerCase();
  if (!name) return;
  const dot = name.lastIndexOf('.');
  return filenames.get(name) ?? (dot > 0 ? extensions.get(name.slice(dot + 1)) : undefined);
}

/** The format of a file already known to hold text. Unknown extensions are plain text. */
export function textFormat(path?: string): SourceFormat | undefined {
  return path ? fileFormat(path) ?? 'text' : undefined;
}

export function isSourceFile(path?: string) {
  const format = textFormat(path);
  return format !== undefined && format !== 'markdown';
}

export const formatLabel = (format: SourceFormat) => formats[format].label;
export const sourceFormats = Object.keys(formats) as SourceFormat[];
export const formatExtensions = (format: SourceFormat): readonly string[] => formats[format].extensions;

export function sourceFilename(path: string, name: string) {
  const filename = path.split(/[/\\]/).at(-1) ?? path;
  const dot = filename.lastIndexOf('.');
  if (dot <= 0) return name;
  const extension = filename.slice(dot);
  return name.toLowerCase().endsWith(extension.toLowerCase()) ? name : name + extension;
}
