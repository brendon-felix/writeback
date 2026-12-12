export function attachmentLink(element: HTMLElement, path: string, wiki: boolean, label: string, fragment?: string) {
  element.setAttribute('role', 'link');
  element.tabIndex = 0;
  element.setAttribute('aria-label', `Open ${label} in a tab`);
  element.title = `Open ${label} in a tab`;
  element.classList.add('wb-attachment-link');
  element.dataset.note = path;
  element.dataset.attachment = '';
  if (!wiki) element.dataset.relative = '';
  if (fragment) element.dataset.heading = fragment;
}

export function ignoreAttachmentWidgetEvent(event: Event) {
  return !(['keydown', 'mousedown', 'click', 'contextmenu'].includes(event.type)
    && event.target instanceof Element && event.target.closest('.wb-attachment-link'));
}
