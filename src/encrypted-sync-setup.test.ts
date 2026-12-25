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

type Reply = unknown | (() => unknown);
let replies: Record<string, Reply>;
const vault = (id: string, name: string | null, roots: string[] = []) => ({ id, name, created: null, empty: false, roots });
const calls = (command: string) => native.mock.calls.filter(([name]) => name === command);

beforeEach(() => {
  native.mockReset();
  replies = { encrypted_sync_supported: true, encrypted_sync_status: 'notEnrolled', encrypted_sync_vaults: [] };
  native.mockImplementation(async command => {
    const reply = replies[command];
    return typeof reply === 'function' ? reply() : reply;
  });
});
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
  replies.encrypted_sync_supported = false;
  render();
  await vi.waitFor(() => expect(native).toHaveBeenCalledOnce());
  expect(text()).toBe('');
});

it('shows which vaults are synced here, where, and which are only on the account', async () => {
  const onOpen = vi.fn();
  replies.encrypted_sync_status = 'enrolled';
  replies.encrypted_sync_vaults = [
    vault('cccccccc-1', null), vault('b', 'Work', ['/notes/Work', '/backup/Work']), vault('a', 'Arrowhead', [root]),
  ];
  render({ onOpen });
  await vi.waitFor(() => expect(document.querySelectorAll('li')).toHaveLength(3));
  const rows = [...document.querySelectorAll('li')].map(row => row.textContent);
  expect(rows[0]).toContain('/notes/Work');
  expect(rows[1]).toContain('/backup/Work');
  expect(rows[2]).toContain('Unnamed vault');
  expect(rows[2]).toContain('Not on this device · ID cccccccc');
  expect(document.querySelector('section')!.textContent).toMatch(/Arrowhead.*Sync is on/s);
  document.querySelector<HTMLButtonElement>('li button')!.click();
  expect(onOpen).toHaveBeenCalledExactlyOnceWith('/notes/Work');
});

it('keeps local controls when the account list fails, and retries without raw errors', async () => {
  replies.encrypted_sync_vaults = () => { throw 'unexpected sensitive detail'; };
  render();
  await vi.waitFor(() => expect(button('Try again')).toBeTruthy());
  expect(text()).not.toContain('unexpected sensitive detail');
  expect(button('Turn on sync…').disabled).toBe(false);
  replies.encrypted_sync_vaults = [vault('b', 'Work')];
  button('Try again').click();
  await vi.waitFor(() => expect(text()).toContain('Work'));
});

it('keeps status failure closed and offers a retry', async () => {
  replies.encrypted_sync_status = () => { throw 'unexpected sensitive detail'; };
  render();
  await vi.waitFor(() => expect(text()).toContain('Could not check sync'));
  expect(text()).not.toContain('unexpected sensitive detail');
  expect(text()).not.toContain('Turn on sync');
  replies.encrypted_sync_status = 'pending';
  button('Check again').click();
  await vi.waitFor(() => expect(button('Finish setup…').disabled).toBe(false));
});

it('requires saved edits, then handles durable pending status after failure', async () => {
  const beforeCreate = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  replies.encrypted_sync_create_or_resume = () => { throw 'unexpected sensitive detail'; };
  render({ beforeCreate });
  await vi.waitFor(() => button('Turn on sync…').click());
  await vi.waitFor(() => expect(text()).toContain('Save pending edits'));
  expect(calls('encrypted_sync_create_or_resume')).toHaveLength(0);
  replies.encrypted_sync_status = 'pending';
  await vi.waitFor(() => expect(button('Turn on sync…').disabled).toBe(false));
  button('Turn on sync…').click();
  await vi.waitFor(() => expect(button('Finish setup…').disabled).toBe(false));
  expect(beforeCreate.mock.calls).toEqual([[root], [root]]);
  expect(calls('encrypted_sync_create_or_resume')).toEqual([['encrypted_sync_create_or_resume', { root }]]);
  expect(text()).not.toContain('unexpected sensitive detail');
});

it('downloads the chosen vault without an open folder and explains a wrong code', async () => {
  const onRecovered = vi.fn();
  replies.encrypted_sync_vaults = [vault('b', 'Work')];
  replies.encrypted_sync_recover = () => { throw 'That recovery code is for a different vault.'; };
  render({ root: null, onRecovered });
  await vi.waitFor(() => button('Download…').click());
  await vi.waitFor(() => expect(text()).toContain('That recovery code is for a different vault.'));
  replies.encrypted_sync_recover = { openedRoot: recovered };
  button('Download…').click();
  await vi.waitFor(() => expect(onRecovered).toHaveBeenCalledExactlyOnceWith(recovered));
  expect(calls('encrypted_sync_recover')[1]).toEqual(['encrypted_sync_recover', { root: null, vault: 'b' }]);
});

it('blocks other actions during a download and does not open it after Settings closes', async () => {
  const onRecovered = vi.fn();
  let finish!: (result: unknown) => void;
  replies.encrypted_sync_status = 'enrolled';
  replies.encrypted_sync_vaults = [vault('b', 'Work')];
  replies.encrypted_sync_recover = () => new Promise(resolve => { finish = resolve; });
  render({ onRecovered });
  await vi.waitFor(() => button('Download…').click());
  await vi.waitFor(() => expect(button('Show…').disabled).toBe(true));
  await unmount(app!);
  app = undefined;
  finish({ openedRoot: recovered });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(onRecovered).not.toHaveBeenCalled();
});

it.each([
  [{ phase: 'synced', lastSyncedAt: 1 }, 'Up to date', true],
  [{ phase: 'syncing', lastSyncedAt: 1 }, 'Up to date', true],
  [{ phase: 'syncing', lastSyncedAt: 1, working: true }, 'Syncing…', true],
  [{ phase: 'paused', paused: true }, 'Paused', false],
  [{ phase: 'attention', error: 'Both copies changed.' }, 'Both copies changed.', true],
] as const)('shows the live state of the open vault: %o', async (sync, label, on) => {
  replies.encrypted_sync_status = 'enrolled';
  const onPaused = vi.fn();
  const onResolve = vi.fn(async () => {});
  render({ sync, onPaused, onResolve });
  await vi.waitFor(() => expect(document.querySelector('section')!.textContent).toContain(label));
  const toggle = document.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(toggle.getAttribute('aria-checked')).toBe(String(on));
  toggle.click();
  expect(onPaused).toHaveBeenCalledExactlyOnceWith(on);
  if (sync.phase === 'attention') { button('Resolve…').click(); expect(onResolve).toHaveBeenCalledOnce(); }
  else expect(text()).not.toContain('Resolve…');
});

it('says which part of a download failed', async () => {
  replies.encrypted_sync_vaults = [vault('b', 'Work')];
  replies.encrypted_sync_recover = () => { throw 'That recovery code did not unlock this vault. Copy it again from a device that has the vault.'; };
  render({ root: null });
  await vi.waitFor(() => button('Download…').click());
  await vi.waitFor(() => expect(text()).toContain('did not unlock this vault'));
});
