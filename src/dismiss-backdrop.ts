// showModal() retargets backdrop events to the dialog itself. Check the
// bounds too, so clicking padding or dragging out of the dialog won't close it.
export function dismissBackdrop(dialog: HTMLDialogElement, dismiss: () => void) {
  let startedOutside = false;
  const outside = (event: MouseEvent) => {
    if (event.target !== dialog) return false;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
  };
  const down = (event: PointerEvent) => { startedOutside = event.isPrimary && event.button === 0 && outside(event); };
  const cancel = () => { startedOutside = false; };
  const click = (event: MouseEvent) => {
    const shouldDismiss = startedOutside && event.detail > 0 && outside(event);
    cancel();
    if (shouldDismiss) dismiss();
  };
  dialog.addEventListener('pointerdown', down, true);
  dialog.addEventListener('pointercancel', cancel);
  dialog.addEventListener('click', click);
  return { destroy() {
    dialog.removeEventListener('pointerdown', down, true);
    dialog.removeEventListener('pointercancel', cancel);
    dialog.removeEventListener('click', click);
  } };
}
