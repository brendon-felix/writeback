<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { ArrowDownToLine } from 'lucide-svelte';
  import { desktop } from './native';

  const draftKey = 'writeback.capture.draft.1';
  let input: HTMLTextAreaElement;
  let text = $state(loadDraft());
  let saving = $state(false);
  let error = $state('');
  const mod = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl';

  function loadDraft() {
    try { return localStorage.getItem(draftKey) ?? ''; }
    catch { return ''; }
  }

  function persistDraft(value: string) {
    try {
      if (value) localStorage.setItem(draftKey, value);
      else localStorage.removeItem(draftKey);
    } catch { /* Keep the current text in memory if browser storage is unavailable. */ }
  }

  onMount(() => {
    const focus = () => { void tick().then(() => input.focus()); };
    window.addEventListener('focus', focus);
    focus();
    return () => window.removeEventListener('focus', focus);
  });

  async function save() {
    if (saving || !text.trim()) return;
    saving = true;
    error = '';
    try {
      await desktop.capture(text);
      text = '';
      persistDraft('');
      await desktop.closeCapture();
    } catch (e) { error = String(e); }
    finally { saving = false; }
  }

  function keydown(e: KeyboardEvent) {
    if (e.isComposing) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void save();
    } else if (e.key === 'Escape' && !saving) {
      e.preventDefault();
      void desktop.closeCapture().catch(e => { error = String(e); });
    }
  }
</script>

<svelte:window onkeydown={keydown} />
<main class="capture-pane">
  <header class="capture-heading">
    <span class="capture-emblem"><ArrowDownToLine size={17} /></span>
    <div><h1>Catch a thought</h1><p>No title or folder needed.</p></div>
  </header>
  <textarea bind:this={input} bind:value={text} oninput={(event) => persistDraft(event.currentTarget.value)} readonly={saving} aria-label="Thought to capture" placeholder="What’s on your mind?" spellcheck="true"></textarea>
  {#if error}<p class="capture-error" role="alert">{error}</p>{/if}
  <footer class="capture-actions">
    <span class="capture-hint">Saved to Capture as Markdown</span>
    <button class="primary" disabled={saving || !text.trim()} onclick={save}>{saving ? 'Saving…' : 'Save capture'} <kbd>{mod} ↵</kbd></button>
  </footer>
</main>
