import { expect, it, vi } from 'vitest';
import { PreviewCache, readFileOnce } from './preview-cache';

it('keeps previews in use and drops the least recently used others', () => {
  const cache = new PreviewCache<string>(20);
  const gone: string[] = [];
  const put = (key: string) => cache.put(key, key, 10, () => gone.push(key));
  const a = put('a'), b = put('b'), c = put('c');
  expect(gone).toEqual([]);
  cache.release(b);
  expect(gone).toEqual(['b']);
  cache.release(a);
  cache.release(c);
  cache.release(cache.acquire('a'));
  cache.release(put('d'));
  expect(gone).toEqual(['b', 'c']);
  expect(cache.acquire('a')?.value).toBe('a');
});

it('disposes a replaced or cleared preview only after its last user leaves', () => {
  const cache = new PreviewCache<number>(100);
  const dispose = vi.fn();
  const first = cache.put('a', 1, 1, dispose);
  const next = cache.put('a', 2, 1);
  expect(dispose).not.toHaveBeenCalled();
  cache.release(first);
  expect(dispose).toHaveBeenCalledOnce();
  cache.clear();
  expect(cache.acquire('a')).toBeUndefined();
  cache.release(next);
});

it('reads a file again only after it changes, and survives a caller detaching its copy', async () => {
  const read = vi.fn(async () => new Uint8Array([1, 2]).buffer);
  const first = await readFileOnce('/v', 'a.png', 5, read);
  structuredClone(first, { transfer: [first] });
  expect((await readFileOnce('/v', 'a.png', 5, read)).byteLength).toBe(2);
  expect(read).toHaveBeenCalledTimes(1);
  await readFileOnce('/v', 'a.png', 6, read);
  await readFileOnce('/w', 'a.png', 6, read);
  expect(read).toHaveBeenCalledTimes(3);
});
