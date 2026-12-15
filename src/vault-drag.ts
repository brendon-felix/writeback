import { canMove, containsPath, topLevelTargets, type VaultTarget, type VaultTreeAction } from './vault-tree';

export function canMoveVaultItems(items: readonly VaultTarget[], parent: string) {
  return items.some(item => canMove(item.path, item.entry, parent)) &&
    !items.some(item => item.entry === 'folder' && containsPath(item.path, parent));
}

export const vaultDragType = 'application/x-writeback-vault-entry';
type Selection = { token: string; items: readonly VaultTarget[]; moveItems: VaultTarget[] };

// Keep the selection in this workspace, not in untrusted drop data. Dragover
// can see the type but browsers don't expose its value until drop.
export function createVaultDrag() {
  let current: Selection | undefined;
  const peek = (transfer: DataTransfer | null) => transfer && Array.from(transfer.types).includes(vaultDragType) ? current : undefined;
  function take(transfer: DataTransfer | null) {
    const drag = peek(transfer);
    if (!drag || transfer?.getData(vaultDragType) !== drag.token) return;
    current = undefined;
    return drag;
  }
  function moveTo(transfer: DataTransfer | null, parent: string) {
    const drag = peek(transfer);
    return drag && canMoveVaultItems(drag.moveItems, parent) ? drag : undefined;
  }
  return {
    start(transfer: DataTransfer, items: readonly VaultTarget[]) {
      const token = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
      transfer.setData(vaultDragType, token);
      transfer.effectAllowed = 'copyMove';
      current = { token, items, moveItems: topLevelTargets(items) };
      return token;
    },
    peek,
    moveTo,
    isCurrent(selection: Selection) { return current === selection; },
    take,
    takeMove(transfer: DataTransfer | null, parent: string): VaultTreeAction | undefined {
      const drag = moveTo(transfer, parent);
      if (!drag || !take(transfer)) return;
      const items = drag.moveItems;
      return items.length > 1 ? { kind: 'move-many', items, parent } : { kind: 'move', path: items[0].path, entry: items[0].entry, parent };
    },
    finish(token: string | undefined) {
      if (current?.token === token) current = undefined;
    },
  };
}

export type VaultDrag = ReturnType<typeof createVaultDrag>;
