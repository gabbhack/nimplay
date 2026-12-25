export interface ProjectSelection {
  packages: string[];
  locks: Record<string, string>;
}

export const packageLimit = 128;
export const packageNamePattern = /^\w[\w.-]{0,127}$/;
export const packageRef = /^(?:[vV]?\d+(?:\.\d+)*(?:-[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?|[a-f0-9]{40})$/;
export function validPin(sha: unknown) {
  if (typeof sha !== 'string') return false;
  if (/^(?:[a-f0-9]{40}|cdn-[a-f0-9]{64})$/.test(sha)) return true;
  const tag = sha.match(/^tag-([^:]{1,128}):[a-f0-9]{64}$/)?.[1];
  return tag && packageRef.test(tag) && !/^[a-f0-9]{40}$/.test(tag);
}

export function validateLocks(locks: unknown): Record<string, string> {
  if (
    !locks ||
    Object.getPrototypeOf(locks) !== Object.prototype ||
    Object.keys(locks).length > packageLimit ||
    Object.entries(locks).some(([name, sha]) => !packageNamePattern.test(name) || !validPin(sha))
  ) {
    throw Error('Invalid package revisions.');
  }
  return locks as Record<string, string>;
}
