// The static shell loads CodeMirror 5 and the bundled Nim mode before the playground.
declare module 'codemirror' {
  interface EditorConfiguration {
    ariaLabel?: string;
  }
  interface EditorEventMap {
    filesChanged: () => void;
  }
}
declare global {
  interface Window {
    CodeMirror: typeof import('codemirror');
  }
}
export const CodeMirror = window.CodeMirror;
