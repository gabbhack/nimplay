import { test } from 'node:test';
import assert from 'node:assert/strict';
import { utf16Column, sourceOffsets } from '../../web/src/domain/position.ts';

void test('Nim ignores a single initial BOM when reporting byte columns', () => {
  const source = '\ufeffecho abcdefghijk\n\ufeffecho 1';
  const offsetAt = sourceOffsets(source);
  assert.equal(offsetAt(1, 6), 6);
  assert.equal(offsetAt(1, 1), 1);
  assert.equal(offsetAt(1, 17), source.indexOf('\n'));
  assert.equal(offsetAt(1, 18), undefined);
  assert.equal(offsetAt(2, 1), source.indexOf('\n') + 1);
  assert.equal(offsetAt(2, 4), source.lastIndexOf('echo'));
  const double = sourceOffsets('\ufeff\ufeff🙂');
  assert.equal(double(1, 4), 2);
  assert.equal(double(1, 6), undefined);
});

void test('Nim locations count UTF-8 bytes from one and require a character boundary', () => {
  const text = '\ufeff\tЯ😀';
  const offsetAt = sourceOffsets('a\n' + text + '\n');
  for (const [column, expected] of [
    [1, 0],
    [4, 1],
    [5, 2],
    [7, 3],
    [11, 5],
  ] as const) {
    assert.equal(utf16Column(text, column), expected);
    assert.equal(offsetAt(2, column), 2 + expected);
  }
  for (const column of [0, 2, 3, 6, 8, 9, 10, 12, 1.5, NaN])
    assert.equal(utf16Column(text, column), undefined);
  const trailing = sourceOffsets('a\n');
  for (const line of [-1, 0, 1.5, 3, Infinity]) assert.equal(trailing(line, 1), undefined);
  assert.equal(trailing(2, 1), 2);
});
