// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';

const setTheme = vi.hoisted(() => vi.fn(async (_theme: string | null) => {}));
vi.mock('@tauri-apps/api/app', () => ({ setTheme }));

let changed: (event: { matches: boolean }) => void;
async function load(saved?: string) {
  vi.resetModules();
  localStorage.clear();
  if (saved) localStorage.setItem('writeback.theme', saved);
  return import('./theme.svelte');
}

beforeEach(() => {
  setTheme.mockClear();
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener: (_: string, listener: typeof changed) => { changed = listener; }, removeEventListener() {} })) as never;
});

it('follows the system unless a valid theme was saved', async () => {
  for (const saved of [undefined, 'system', 'sepia']) {
    const { startTheme, theme } = await load(saved);
    startTheme();
    expect(theme.preference).toBe('system');
  }
  expect(setTheme).not.toHaveBeenCalled();
});

it('saves and applies a choice, and returns to the system theme', async () => {
  const { chooseTheme, theme } = await load();
  await chooseTheme('dark');
  expect([theme.preference, localStorage.getItem('writeback.theme')]).toEqual(['dark', 'dark']);
  await chooseTheme('system');
  expect(setTheme.mock.calls).toEqual([['dark'], [null]]);
});

it('restores the saved theme at launch and after the system replaces it', async () => {
  const { startTheme } = await load('light');
  startTheme();
  expect(setTheme.mock.calls).toEqual([['light']]);
  changed({ matches: false });
  expect(setTheme).toHaveBeenCalledTimes(1);
  changed({ matches: true });
  expect(setTheme.mock.calls).toEqual([['light'], ['light']]);
});
