export type VaultSort = 'name-asc' | 'name-desc' | 'modified-desc' | 'modified-asc' | 'created-desc' | 'created-asc';

export const defaultVaultSort: VaultSort = 'name-asc';
export const vaultSortGroups: ReadonlyArray<ReadonlyArray<{ order: VaultSort; label: string }>> = [
  [{ order: 'name-asc', label: 'File name (A to Z)' }, { order: 'name-desc', label: 'File name (Z to A)' }],
  [{ order: 'modified-desc', label: 'Modified time (new to old)' }, { order: 'modified-asc', label: 'Modified time (old to new)' }],
  [{ order: 'created-desc', label: 'Created time (new to old)' }, { order: 'created-asc', label: 'Created time (old to new)' }],
];

export function readVaultSort(value: unknown): VaultSort {
  return vaultSortGroups.flat().find(({ order }) => order === value)?.order ?? defaultVaultSort;
}
