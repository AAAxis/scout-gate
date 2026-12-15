/** Includes shared/nested Scout dialogs and native or accessible modal dialogs. */
export const modalSelector = '.modal-backdrop, [aria-modal="true"], dialog[open]';
export const hasOpenModal = (root: Pick<Document, 'querySelector'>) => Boolean(root.querySelector(modalSelector));

export function watchModalPresence(root: Document, onChange: (open: boolean) => void) {
  let previous: boolean | undefined;
  const update = () => {
    const open = hasOpenModal(root);
    if (open !== previous) { previous = open; onChange(open); }
  };
  const observer = new MutationObserver(update);
  observer.observe(root.body, {childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-modal', 'open']});
  update();
  return () => observer.disconnect();
}
