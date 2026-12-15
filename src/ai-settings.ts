import { invoke } from '@tauri-apps/api/core';
import type { AiContext, AiMode } from './ai-completion';

export const aiProviders = {
  copilot: { label: 'GitHub Copilot', endpoint: '', model: '', keyRequired: false },
  openai: { label: 'OpenAI', endpoint: 'https://api.openai.com', model: 'gpt-4.1-mini', keyRequired: true },
  anthropic: { label: 'Anthropic', endpoint: 'https://api.anthropic.com', model: 'claude-haiku-4-5', keyRequired: true },
  google: { label: 'Google Gemini', endpoint: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash', keyRequired: true },
  ollama: { label: 'Ollama', endpoint: 'http://127.0.0.1:11434', model: 'llama3.2', keyRequired: false },
  llama: { label: 'llama.cpp / OpenAI-compatible', endpoint: 'http://127.0.0.1:8080', model: 'local', keyRequired: false },
} as const;
export type AiProvider = keyof typeof aiProviders;
export type AiSettings = { mode: AiMode; provider: AiProvider; endpoint: string; model: string };
export const defaultAiSettings: AiSettings = { mode: 'off', provider: 'ollama', endpoint: '', model: aiProviders.ollama.model };

export function readAiSettings(key: string): AiSettings {
  try {
    const value = JSON.parse(localStorage.getItem(`${key}.ai-completion`) ?? 'null');
    if (value && Object.hasOwn(aiProviders, value.provider)) return {
      provider: value.provider,
      mode: value.mode === 'manual' || value.mode === 'automatic' ? value.mode : 'off',
      endpoint: typeof value.endpoint === 'string' ? value.endpoint : '',
      model: typeof value.model === 'string' ? value.model : '',
    };
  } catch { /* Optional, like editor layout. */ }
  return { ...defaultAiSettings };
}

export type AiProfile = Pick<AiSettings, 'endpoint' | 'model'> & { remembered?: boolean };

export function readAiProfile(key: string, provider: AiProvider): AiProfile {
  try {
    const value = JSON.parse(localStorage.getItem(`${key}.ai-profile.${provider}`) ?? 'null');
    if (value && typeof value.endpoint === 'string' && typeof value.model === 'string') return { endpoint: value.endpoint, model: value.model, remembered: value.remembered === true };
  } catch { /* Optional. */ }
  return { endpoint: '', model: aiProviders[provider].model };
}

export function storeAiSettings(key: string, { mode, provider, endpoint, model }: AiSettings, remembered: boolean) {
  try {
    localStorage.setItem(`${key}.ai-completion`, JSON.stringify({ mode, provider, endpoint, model }));
    localStorage.setItem(`${key}.ai-profile.${provider}`, JSON.stringify({ endpoint, model, remembered }));
  } catch { /* Session settings remain usable. */ }
}

type CopilotStatus = { state: 'stopped' | 'signedOut' | 'pending' | 'authorized' | 'notAuthorized'; verificationUri?: string; userCode?: string };
export const copilot = {
  status: () => invoke<CopilotStatus>('copilot_status'),
  resume: () => invoke<CopilotStatus>('copilot_resume'),
  reconnect: () => invoke<CopilotStatus>('copilot_reconnect'),
  start: () => invoke<CopilotStatus>('copilot_sign_in_start'),
  finish: () => invoke<CopilotStatus>('copilot_sign_in_finish'),
  signOut: () => invoke<CopilotStatus>('copilot_sign_out'),
};

const keyBinding = (workspace: string, { provider, endpoint }: AiSettings) => ({ workspace, provider, endpoint });
export const aiKeys = {
  status: (workspace: string, settings: AiSettings) => invoke<boolean>('ai_key_status', { binding: keyBinding(workspace, settings) }),
  save: (workspace: string, settings: AiSettings, apiKey: string) => invoke<void>('ai_key_save', { binding: keyBinding(workspace, settings), apiKey }),
  remove: (workspace: string, settings: AiSettings) => invoke<void>('ai_key_remove', { binding: keyBinding(workspace, settings) }),
};

export const configureAi = (workspace: string, { provider, endpoint, mode }: AiSettings) =>
  invoke<void>('ai_configure', { workspace, provider, endpoint, enabled: mode !== 'off' });

export async function testAi(workspace: string, settings: AiSettings, apiKey: string, remembered: boolean) {
  const { provider, endpoint } = settings;
  await invoke<void>('ai_allow_test', { workspace, provider, endpoint });
  // Native code chooses the fixed test sentence; do not send note text here.
  return completeAi(workspace, settings, apiKey, { prefix: '', suffix: '' }, remembered, true);
}

export function completeAi(workspace: string, { provider, endpoint, model }: AiSettings, apiKey: string, context: AiContext, remembered: boolean, sample = false) {
  if (provider === 'copilot') return invoke<string | null>('copilot_complete', { ...context, workspace, sample });
  const keyWorkspace = remembered ? workspace : undefined;
  return invoke<string>('ai_http_complete', { workspace, sample, request: { provider, endpoint, model, apiKey, keyWorkspace, ...context } });
}
