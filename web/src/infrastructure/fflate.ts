// The offline shell already carries the browser module for ZIP import/export.
export function archiveTools() {
  const path =
    typeof document === 'undefined' ? 'fflate' : new URL('compilers/fflate.js', document.baseURI).href;
  return import(/* @vite-ignore */ path) as Promise<typeof import('fflate')>;
}
