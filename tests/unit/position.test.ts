import { test } from 'node:test';
import assert from 'node:assert/strict';
import { utf16Column, sourceOffset } from '../../web/src/domain/position.ts';

void test('Nim locations count UTF-8 bytes from one and require a character boundary', () => {
  const text = '\ufeff\tЯ😀';
  for (const [column, expected] of [
    [1, 0],
    [4, 1],
    [5, 2],
    [7, 3],
    [11, 5],
  ] as const) {
    assert.equal(utf16Column(text, column), expected);
    assert.equal(sourceOffset('a\n' + text + '\n', 2, column), 2 + expected);
  }
  for (const column of [0, 2, 3, 6, 8, 9, 10, 12, 1.5, NaN])
    assert.equal(utf16Column(text, column), undefined);
  for (const line of [-1, 0, 1.5, 3, Infinity]) assert.equal(sourceOffset('a\n', line, 1), undefined);
  assert.equal(sourceOffset('a\n', 2, 1), 2);
});
