export const linkLimit = 1900000;
export const encoder = new TextEncoder();

export function encode(data: Uint8Array) {
  let binary = '';
  for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(binary).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

// In Unicode mode a matched surrogate is unpaired. TextEncoder would replace it with U+FFFD.
export const loneSurrogate = /[\uD800-\uDFFF]/u;

export function programURL(base: string, source: string, version: string) {
  if (loneSurrogate.test(source)) throw Error('Invalid Unicode in source.');
  const url = base + '#b=' + encode(encoder.encode(source)) + '&v=' + encodeURIComponent(version);
  if (url.length > linkLimit) throw Error('Project is too large for a share link.');
  return url;
}
