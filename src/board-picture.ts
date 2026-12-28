import { baseName } from './vault-tree';

export function isBoard(path?: string) { return /\.board\.svg$/i.test(path ?? ''); }
/** A file's name as the app shows it. Whiteboards go without their long extension. */
export const shownName = (path: string) => baseName(path).replace(/(?<=.)\.board\.svg$/i, '');

/** The saved picture always has light paper, so it uses the light colours. The board picks by theme. */
export const boardColors = {
  ink: { label: 'Black', light: '#322b2c', dark: '#dedcda' },
  red: { label: 'Red', light: '#c0392f', dark: '#f08a7e' },
  orange: { label: 'Orange', light: '#b8600f', dark: '#eea45c' },
  green: { label: 'Green', light: '#2f7a45', dark: '#86cf98' },
  blue: { label: 'Blue', light: '#2563b0', dark: '#85b4f5' },
  purple: { label: 'Purple', light: '#7a47a8', dark: '#c4a1ec' },
} as const;
export type BoardColor = keyof typeof boardColors;
export const colorStyle = (color: BoardColor) => `light-dark(${boardColors[color].light}, ${boardColors[color].dark})`;

/** The tints of `==🔴 coloured highlights==`. */
export const highlightColors: Record<string, string> = {
  red: '#f66c6c', orange: '#f6934b', yellow: '#e6b442', green: '#70bd82', blue: '#6ea8f6', purple: '#b28ee8',
};

/** Every light colour a saved board can hold, and its dark counterpart. The app's own pairs come from styles.css. */
export const darkColors = new Map<string, string>([
  ['#fffdfb', '#171719'], ['#d8cfca', '#3b383d'], ['#e9e2dc', '#2c292e'], ['#f3d98b', '#6b5523'],
  ['#f5f0ec', '#211f22'], ['#f9f5f2', '#242225'], ['#463335', '#ffffff'], ['#48736f', '#88abac'],
  ['#645855', '#bcb7b5'], ['#706465', '#a39b99'], ['#345e59', '#9fc0bc'], ['#a44e17', '#ee964b'],
  ['#6d4a91', '#c7b5e2'], ['#972d28', '#f4a79d'], ['#3c6090', '#97bbeb'], ['#813b83', '#d6a5e3'],
  ['#9a421d', '#f3ac7f'], ['#346527', '#a6cf8d'], ['#126b69', '#8ad1c9'], ['#295da1', '#93baf6'],
  ['#81532c', '#e1bc91'], ['#474d63', '#c0c6dc'], ['#a03c52', '#efa7b7'], ['#456378', '#a3bfd5'],
  ['#28683d', '#9ad4a9'], ['#245ca4', '#81b5ff'], ['#1a647b', '#70ccdf'], ['#185e93', '#78c4f8'],
  ['#484fa2', '#a4adff'], ['#176859', '#69d6bd'], ['#356521', '#a2d886'], ['#765709', '#eac765'],
  ['#8a481c', '#f8b071'], ['#8c3055', '#f495bd'], ['#a53230', '#ff9695'], ['#823575', '#e6a1e2'],
  ['#674395', '#c8a9ff'], ['#4e5968', '#b2becd'],
  ...Object.values(boardColors).map(({ light, dark }): [string, string] => [light, dark]),
]);

/** A saved board's picture in dark colours. Files always hold the light version. */
export function darkBoard(svg: string): string {
  return svg.replace(/<[^>]*>/g, tag => tag.replace(/\b(fill|stroke)="(#[\da-f]{6})"/g,
    (all, name, value) => darkColors.has(value) ? `${name}="${darkColors.get(value)}"` : all))
    .replace(/<image class="in-light"/g, '<image display="none"').replace(/<image class="in-dark" display="none"/g, '<image')
    // Diagrams draw in the current colour, which is black in a picture.
    .replace(/<svg\b/, `<svg color="${boardColors.ink.dark}"`);
}
