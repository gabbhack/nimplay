export function registerElement(schedule: () => void) {
  if (customElements.get('nim-play')) return false;
  customElements.define(
    'nim-play',
    class extends HTMLElement {
      connectedCallback() {
        schedule();
      }

      disconnectedCallback() {
        schedule();
      }
    },
  );
  return true;
}
