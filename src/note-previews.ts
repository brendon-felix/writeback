import type { GalleryLine } from './gallery-preview';
import { PreviewCache } from './preview-cache';
import type { SourceFormat } from './source-formats';

export type NotePreview = { lines: GalleryLine[]; imageUrl?: string; table?: string[][]; source?: { text: string; format: SourceFormat } };
/** The text and image a preview was made from, to tell whether it is still right. */
export type CachedNote = { text: string; preview: NotePreview; image?: ArrayBuffer };
export const notePreviews = new PreviewCache<CachedNote>(64 * 1024 * 1024);
