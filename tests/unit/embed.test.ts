import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSource } from '../../web/src/embed/source.ts';

void test('Embed normalizes only CR and CRLF, preserving spelling, indentation and terminal lines', () => {
  const text = '\ufeff\n\té e\u0301 😀';
  for (const end of ['', '\n', '\n\n']) assert.equal(normalizeSource(text + end), text + end);
  assert.equal(normalizeSource('a\r\nb\rc\r\r\n'), 'a\nb\nc\n\n');
});

void test('Embed rejects NUL and broken Unicode and checks the byte limit after normalization', () => {
  for (const source of ['a\0b', '\ud800', 'a\udfff']) assert.throws(() => normalizeSource(source));
  const size = 1024 * 1024;
  assert.equal(normalizeSource('\r\n'.repeat(size)).length, size);
  const bytes = '😀'.repeat(size / 4);
  assert.equal(normalizeSource(bytes), bytes);
  assert.throws(() => normalizeSource(bytes + ' '));
});
