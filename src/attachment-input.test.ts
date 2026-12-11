import { ChangeSet, Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { attachmentFilename, attachmentInsertion, attachmentMarkup, mapAttachmentRange } from './attachment-input';
import { attachmentSpec } from './attachment-preview';

describe('attachment insertion', () => {
  it('uses vault-root embeds and escapes literal wikilink delimiters', () => {
    expect(attachmentMarkup('Downloads/Chart 1.png')).toBe('![[/Downloads/Chart 1.png]]');
    const path = 'Downloads/[#1] Report (draft).pdf';
    const destination = '/Downloads/%5B%231%5D%20Report%20%28draft%29.pdf';
    expect(attachmentMarkup(path)).toBe(`![](${destination})`);
    expect(attachmentSpec(destination, '', false)).toMatchObject({ path: `/${path}`, kind: 'pdf', page: 1, wiki: false });
  });

  it('keeps new embeds on whole lines and deduplicates selected paths', () => {
    const doc = Text.of(['Alpha Beta']);
    expect(attachmentInsertion(doc, { from: 6, to: 6 }, ['a.pdf', 'a.pdf', 'b.png'])).toBe('\n\n![[/a.pdf]]\n\n![[/b.png]]\n\n');
    expect(attachmentInsertion(Text.empty, { from: 0, to: 0 }, ['a.pdf'])).toBe('![[/a.pdf]]\n');
  });

  it('tracks a pending paste through intervening changes and preserves clipboard text handling', () => {
    const changes = ChangeSet.of({ from: 0, insert: 'new ' }, 10);
    expect(mapAttachmentRange({ from: 5, to: 5 }, changes)).toEqual({ from: 9, to: 9 });
    expect(attachmentFilename({ name: '', type: 'image/png' }, true)).toBe('Pasted image.png');
    expect(attachmentFilename({ name: 'Report.PDF', type: '' }, false)).toBe('Report.PDF');
    expect(() => attachmentFilename({ name: 'file.exe', type: '' }, true)).toThrow();
  });
});
