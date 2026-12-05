import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSteps, stepWords, formulaParts, pickedFormula, keepFormula, keepConditions, valueNames, newStep } from './dataSteps.js';

test('parseSteps drops what it cannot use', () => {
  assert.deepEqual(parseSteps('not json'), []);
  assert.equal(parseSteps('[{"id":"1","type":"sort","column":"a"},{"type":"rm -rf"},3]').length, 1);
});
test('picker and formula round trip', () => {
  assert.equal(pickedFormula({ left: 'height_MS', op: '*', right: '3.28' }), 'height_MS * 3.28');
  assert.deepEqual(formulaParts('height_MS * 3.28'), { left: 'height_MS', op: '*', right: '3.28' });
  assert.deepEqual(formulaParts('percentile(height_MS, 90)'), { stat: 'percentile', column: 'height_MS', p: '90' });
  assert.equal(formulaParts('(a + b) * 2'), null);
  assert.equal(formulaParts('a ** 2'), null);
});
test('keep rows round trip', () => {
  const f = keepFormula([{ column: 'height_MS', op: '>', value: 'avg_height' }, { column: 'name', op: '=', value: 'tower' }], 'all');
  assert.equal(f, "height_MS > avg_height and name == 'tower'");
  assert.deepEqual(keepConditions(f).conditions[1], { column: 'name', op: '=', value: 'tower' });
  assert.equal(keepConditions('a > 1 and b > 2 or c > 3'), null);
  assert.deepEqual(keepConditions("contains(n, 'x and y') or isempty(m)").match, 'any');
});
test('words and value names', () => {
  assert.equal(stepWords({ type: 'value', name: 'avg_height', formula: 'mean(height_MS)' }), 'Value avg_height = mean(height_MS)');
  assert.equal(stepWords({ type: 'missing', columns: ['height_MS'], action: 'fill', fill: 'mean' }), 'Fill empty height_MS with the mean');
  assert.equal(stepWords({ type: 'sort', column: 'height_MS', descending: true }), 'Sort by height_MS, largest first');
  assert.deepEqual(valueNames([{ values: { b: 1 } }, { values: { a: 2 } }, {}]), ['a', 'b']);
  assert.equal(newStep('keep').type, 'keep');
});
