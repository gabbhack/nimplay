import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readStdlib } from '../../web/src/infrastructure/catalog.ts';

void test('standard library entries are bounded views into nim.data, including gaps for non-Nim files', () => {
  const data = new TextEncoder().encode('abc--def').buffer;
  const index = [
    ['pure/strutils.nim', 0, 3],
    ['system.nim', 5, 8],
  ];
  const files = readStdlib(index, data);
  assert.equal(files.get('system.nim')?.buffer, data);
  assert.equal(new TextDecoder().decode(files.get('system.nim')), 'def');
  for (const invalid of [
    [],
    [index[0]],
    [...index, index[1]],
    [index[0], ['system.nim', 2, 8]],
    [index[0], ['system.nim', 6, 5]],
    [index[0], ['system.nim', 5, 9]],
    [index[0], ['system.nim', 5.5, 8]],
    [...index, ['../file.nim', 8, 8]],
  ])
    assert.throws(() => readStdlib(invalid, data), /Invalid standard library/);
});
