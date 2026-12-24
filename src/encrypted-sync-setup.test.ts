// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import EncryptedSyncSetup from './EncryptedSyncSetup.svelte';

// Vitest resolves Svelte's server entries in jsdom. Use their browser equivalents.
vi.mock('svelte', () => import('../node_modules/svelte/src/index-client.js' as string));
vi.mock('svelte/internal/init-operations', () => import('../node_modules/svelte/src/internal/init-operations.js' as string));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const native = vi.mocked(invoke);
const root = '/pilot/current';
const recovered = '/pilot/recovered';
let app: ReturnType<typeof mount> | undefined;

beforeEach(() => native.mockReset());
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.replaceChildren();
});

function render(props: Partial<Parameters<typeof EncryptedSyncSetup>[1]> = {}) {
  app = mount(EncryptedSyncSetup, { target: document.body, props: { root, ...props } });
}
function button(text: string) {
  const match = [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === text);
  if (!match) throw new Error(`Missing button: ${text}`);
  return match;
}
const text = () => document.body.textContent;

it('does not render controls or probe status without native support', async () => {
  native.mockResolvedValue(false);
  render();
  await vi.waitFor(() => expect(native).toHaveBeenCalledOnce());
  expect(text()).not.toContain('Encrypted Writeback Sync');
  expect(native.mock.calls).toEqual([['encrypted_sync_supported']]);
});

it('keeps status failure closed and offers a retry without exposing raw errors', async () => {
  native.mockResolvedValueOnce(true).mockRejectedValueOnce('unexpected sensitive detail')
    .mockResolvedValueOnce(true).mockResolvedValueOnce('pending');
  render();
  await vi.waitFor(() => expect(text()).toContain('Could not check encrypted sync status'));
  expect(text()).not.toContain('unexpected sensitive detail');
  expect(text()).not.toContain('Recover to a new folder');
  button('Check status again').click();
  await vi.waitFor(() => expect(button('Resume encrypted setup').disabled).toBe(true));
});

it('requires confirmation and saved edits, then handles durable pending status after failure', async () => {
  const beforeCreate = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  native.mockResolvedValueOnce(true).mockResolvedValueOnce('notEnrolled')
    .mockRejectedValueOnce('unexpected sensitive detail').mockResolvedValueOnce('pending');
  render({ beforeCreate });
  await vi.waitFor(() => expect(button('Set up encrypted sync').disabled).toBe(true));
  document.querySelector('input')!.click();
  await vi.waitFor(() => expect(button('Set up encrypted sync').disabled).toBe(false));
  button('Set up encrypted sync').click();
  await vi.waitFor(() => expect(text()).toContain('Save pending edits'));
  expect(native).toHaveBeenCalledTimes(2);
  button('Set up encrypted sync').click();
  await vi.waitFor(() => expect(button('Resume encrypted setup').disabled).toBe(true));
  expect(beforeCreate.mock.calls).toEqual([[root], [root]]);
  expect(native).toHaveBeenNthCalledWith(3, 'encrypted_sync_create_or_resume', { root });
  expect(text()).not.toContain('unexpected sensitive detail');
});

it('recovers directly from a fresh workspace without a placeholder folder', async () => {
  const onRecovered = vi.fn();
  native.mockResolvedValueOnce(true).mockResolvedValueOnce({ openedRoot: recovered });
  render({ root: null, onRecovered });
  await vi.waitFor(() => expect(button('Recover to a new folder…').disabled).toBe(false));
  button('Recover to a new folder…').click();
  await vi.waitFor(() => expect(onRecovered).toHaveBeenCalledWith(recovered));
  expect(native.mock.calls).toEqual([
    ['encrypted_sync_supported'], ['encrypted_sync_recover', { root: null }],
  ]);
});

it('opens only a finalized recovered folder and blocks other actions during recovery', async () => {
  const onRecovered = vi.fn();
  let finish!: (result: unknown) => void;
  native.mockResolvedValueOnce(true).mockResolvedValueOnce('enrolled')
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ openedRoot: recovered });
  render({ onRecovered });
  await vi.waitFor(() => expect(button('Recover to a new folder…').disabled).toBe(false));
  button('Recover to a new folder…').click();
  await vi.waitFor(() => expect(button('Show recovery code…').disabled).toBe(true));
  finish('cancelled');
  await vi.waitFor(() => expect(text()).toContain('Recovery cancelled.'));
  expect(onRecovered).not.toHaveBeenCalled();
  button('Recover to a new folder…').click();
  await vi.waitFor(() => expect(onRecovered).toHaveBeenCalledExactlyOnceWith(recovered));
});

it('does not open a recovered folder after Settings closes', async () => {
  const onRecovered = vi.fn();
  let finish!: (result: unknown) => void;
  native.mockResolvedValueOnce(true).mockResolvedValueOnce('notEnrolled')
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render({ onRecovered });
  await vi.waitFor(() => expect(button('Recover to a new folder…').disabled).toBe(false));
  button('Recover to a new folder…').click();
  await unmount(app!);
  app = undefined;
  finish({ openedRoot: recovered });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(onRecovered).not.toHaveBeenCalled();
});
