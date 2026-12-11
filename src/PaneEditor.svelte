<script lang="ts">
  import EditorWidthHandle from './EditorWidthHandle.svelte';
  let { id, width = $bindable(), solo, visible, mountEditor, oncommit }: {
    id: string; width: number; solo: boolean; visible: boolean;
    mountEditor: (node: HTMLElement, id: string) => { destroy(): void }; oncommit: () => void;
  } = $props();
  let frame = $state<HTMLDivElement>();
  let available = $state(0);
</script>

<div class="editor-frame" hidden={!visible} bind:this={frame}>
  <div id={solo ? 'note-editor' : undefined} class="editor-host" use:mountEditor={id} bind:clientWidth={available}></div>
  {#if solo && visible && available && frame}
    <EditorWidthHandle bind:width available={available} {frame} {oncommit} />
  {/if}
</div>
