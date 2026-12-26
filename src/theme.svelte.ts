import { MediaQuery } from 'svelte/reactivity';

/** Whether the app is showing its dark colours. Updates when the system theme changes. */
export const darkMode = new MediaQuery('(prefers-color-scheme: dark)');
