export const gallerySizes = [
  { id: 'small', label: 'Small', width: 208 },
  { id: 'medium', label: 'Medium', width: 234 },
  { id: 'large', label: 'Large', width: 273 },
  { id: 'extra-large', label: 'Extra large', width: 312 },
] as const;

export type GallerySize = typeof gallerySizes[number]['id'];
export const gallerySizePreset = (value: unknown) => gallerySizes.find(size => size.id === value) ?? gallerySizes[1];
