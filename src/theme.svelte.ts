import { setTheme } from '@tauri-apps/api/app';
import { MediaQuery } from 'svelte/reactivity';

const darkQuery = '(prefers-color-scheme: dark)';
/** Whether the app is showing its dark colours. Updates when the system theme or the app's own choice changes. */
export const darkMode = new MediaQuery(darkQuery);

export type ThemePreference = 'system' | 'light' | 'dark';
export const themeKey = 'writeback.theme';

export function themePreference(value: unknown): ThemePreference {
  return value === 'light' || value === 'dark' ? value : 'system';
}

function readTheme() {
  try { return themePreference(localStorage.getItem(themeKey)); }
  catch { return 'system'; }
}

let preference = $state<ThemePreference>(readTheme());
export const theme = { get preference() { return preference; } };

// The native theme drives prefers-color-scheme, so styles, pictures and native menus all follow it.
const applyTheme = () => setTheme(preference === 'system' ? null : preference);

/** Choose the app-wide theme and remember it on this device. */
export function chooseTheme(next: ThemePreference) {
  preference = next;
  try { localStorage.setItem(themeKey, next); }
  catch { /* Optional; the preference still applies for this session. */ }
  return applyTheme();
}

/** Restore the saved theme at launch. */
export function startTheme() {
  const restore = () => { void applyTheme().catch(reason => console.error('Could not apply the theme.', reason)); };
  if (preference !== 'system') restore();
  // On Linux a change of system theme replaces the app's own choice.
  window.matchMedia(darkQuery).addEventListener('change', ({ matches }) => {
    if (preference !== 'system' && matches !== (preference === 'dark')) restore();
  });
}
