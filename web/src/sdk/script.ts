// Read the native getter during script evaluation, bypassing named elements on the page.
const current: unknown =
  typeof document === 'undefined' ? null : Reflect.get(Document.prototype, 'currentScript', document);
export const script =
  typeof HTMLScriptElement !== 'undefined' && current instanceof HTMLScriptElement ? current : null;
export const src = script?.src ?? '';
export const artifacts = script?.getAttribute('data-artifacts') ?? null;
