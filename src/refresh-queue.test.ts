import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { refreshQueue } from './refresh-queue';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('finishes a slow load and coalesces changes made meanwhile', async () => {
  let finish = () => {};
  const load = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const queue = refreshQueue(load, 200, 3200);
  for (let i = 0; i < 6; i++) queue.request();
  expect(load).toHaveBeenCalledTimes(1);
  finish();
  await vi.advanceTimersByTimeAsync(199);
  expect(load).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(load).toHaveBeenCalledTimes(2);
});

it('slows down under constant changes without stopping, then recovers', async () => {
  const times: number[] = [];
  const queue = refreshQueue(async () => { times.push(Date.now()); }, 200, 3200);
  for (let i = 0; i < 300; i++) { queue.request(); await vi.advanceTimersByTimeAsync(100); }
  const gaps = times.slice(1).map((time, i) => time - times[i]);
  expect(gaps[0]).toBeLessThanOrEqual(300);
  expect(gaps.at(-1)).toBeGreaterThanOrEqual(3200);
  expect(gaps.at(-1)).toBeLessThanOrEqual(3300);
  await vi.advanceTimersByTimeAsync(8000);
  const before = times.length;
  queue.request();
  expect(times).toHaveLength(before + 1);
  queue.request();
  queue.stop();
  await vi.advanceTimersByTimeAsync(8000);
  expect(times).toHaveLength(before + 1);
});
