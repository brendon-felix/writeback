import { topLevelTargets, type VaultTarget } from './vault-tree';

export const vaultDragType = 'application/x-writeback-vault-entry';
type Selection = { token: string; items: readonly VaultTarget[]; moveItems: VaultTarget[] };

// Keep the selection in this workspace, not in untrusted drop data. Dragover
// can see the type but browsers don't expose its value until drop.
export function createVaultDrag() {
  let current: Selection | undefined;
  const peek = (transfer: DataTransfer | null) => transfer && Array.from(transfer.types).includes(vaultDragType) ? current : undefined;
  return {
    start(transfer: DataTransfer, items: readonly VaultTarget[]) {
      const token = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
      transfer.setData(vaultDragType, token);
      transfer.effectAllowed = 'copyMove';
      current = { token, items, moveItems: topLevelTargets(items) };
      return token;
    },
    peek,
    isCurrent(selection: Selection) { return current === selection; },
    take(transfer: DataTransfer | null) {
      const drag = peek(transfer);
      if (!drag || transfer?.getData(vaultDragType) !== drag.token) return;
      current = undefined;
      return drag;
    },
    finish(token: string | undefined) {
      if (current?.token === token) current = undefined;
    },
  };
}

export type VaultDrag = ReturnType<typeof createVaultDrag>;
