export function element(selector: string): HTMLElement;
export function element<T extends HTMLElement>(selector: string, type: new () => T, root?: ParentNode): T;
export function element(selector: string, type = HTMLElement, root: ParentNode = document) {
  const match = root.querySelector(selector);
  if (!(match instanceof type)) throw Error(`Missing element: ${selector}`);
  return match;
}
