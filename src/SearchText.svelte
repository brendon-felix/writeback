<script lang="ts">
  import { rangeParts } from './search-highlight';
  let { text, ranges }: { text: string; ranges?: [number, number][] } = $props();
</script>

{#each rangeParts(text, ranges) as part}{#if part.match}<mark class="search-match">{part.text}</mark>{:else}{part.text}{/if}{/each}
