import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDate, parseSteps, stepWords, formulaParts, pickedFormula, keepFormula, keepConditions, valueNames, newStep, fillValues } from './dataSteps.js';

test('parseSteps drops what it cannot use', () => {
  assert.deepEqual(parseSteps('not json'), []);
  assert.equal(parseSteps('[{"id":"1","type":"sort","column":"a"},{"type":"rm -rf"},3]').length, 1);
});
test('picker and formula round trip', () => {
  assert.equal(pickedFormula({ left: 'height_MS', op: '*', right: '3.28' }), 'height_MS * 3.28');
  assert.deepEqual(formulaParts('height_MS * 3.28'), { left: 'height_MS', op: '*', right: '3.28' });
  assert.deepEqual(formulaParts('percentile(height_MS, 90)'), { stat: 'percentile', column: 'height_MS', p: '90' });
  assert.deepEqual(formulaParts('mean(height_MS)'), { stat: 'mean', column: 'height_MS' });
  assert.equal(pickedFormula({ left: '', op: '+', right: '' }), ' + ');
  assert.equal(formulaParts('(a + b) * 2'), null);
  assert.equal(formulaParts('a ** 2'), null);
});
test('keep rows round trip', () => {
  const f = keepFormula([{ column: 'height_MS', op: '>', value: 'avg_height' }, { column: 'name', op: '=', value: 'tower' }], 'all', ['avg_height']);
  assert.equal(f, "height_MS > avg_height and name == 'tower'");
  assert.deepEqual(keepConditions(f), {
    conditions: [{ column: 'height_MS', op: '>', value: 'avg_height' }, { column: 'name', op: '=', value: 'tower', quoted: true }],
    match: 'all',
  });
});
test('keep rows quoting', () => {
  const names = ['avg_height'];
  const rt = (f) => keepFormula(keepConditions(f).conditions, keepConditions(f).match, names);
  for (const f of ['height_MS == avg_height', "zip == '02134'", 'n == 5']) assert.equal(rt(f), f);
  assert.equal(keepFormula([{ column: 'name', op: '>', value: 'tower' }], 'all'), "name > 'tower'");
  assert.equal(keepFormula([{ column: 'a', op: '=', value: '5' }], 'all'), 'a == 5');
  assert.equal(keepFormula([{ column: 'a', op: '=', value: '5', quoted: true }], 'all'), "a == '5'");
});
test('keep rows other operators', () => {
  const f = "contains(name, 'x and y') or isempty(m) or not isempty(`my col`)";
  assert.deepEqual(keepConditions(f), {
    conditions: [
      { column: 'name', op: 'contains', value: 'x and y' },
      { column: 'm', op: 'empty', value: '' },
      { column: 'my col', op: 'notempty', value: '' },
    ],
    match: 'any',
  });
  assert.equal(keepFormula(keepConditions(f).conditions, 'any'), f);
  assert.equal(keepFormula([{ column: 'a', op: '>', value: '' }, { column: '', op: '>', value: '1' }, { column: 'b', op: '<', value: '2' }], 'all'), 'b < 2');
});
test('words and value names', () => {
  assert.equal(stepWords({ type: 'value', name: 'avg_height', formula: 'mean(height_MS)' }), 'Value avg_height = mean(height_MS)');
  assert.equal(stepWords({ type: 'missing', columns: ['height_MS'], action: 'fill', fill: 'mean' }), 'Fill empty height_MS with the mean');
  assert.equal(stepWords({ type: 'sort', column: 'height_MS', descending: true }), 'Sort by height_MS, largest first');
  assert.deepEqual(valueNames([{ values: { b: 1 } }, { values: { a: 2 } }, {}]), ['a', 'b']);
  assert.equal(newStep('keep').type, 'keep');
});

test('fillValues matches the backend', () => {
  assert.equal(fillValues('Taller than {avg} m, {nope}', { avg: 17.4012 }), 'Taller than 17.4 m, {nope}');
  assert.equal(fillValues('{n}', { n: 5 }), '5');
});

test('change type steps in words and kept by parseSteps', () => {
  const s = { ...newStep('convert'), column: 'time', format: '%d %b %Y' };
  assert.equal(stepWords(s), 'Change time to date and time, shown as %d %b %Y');
  assert.equal(parseSteps(JSON.stringify([s])).length, 1);
});

test('formatDate writes saved dates in a Python pattern', () => {
  assert.equal(formatDate('2025-12-05T16:07:09', '%d %b %Y, %H:%M:%S'), '05 Dec 2025, 16:07:09');
  assert.equal(formatDate('2025-12-05T16:07:09.000+00:00', '%A %d/%m/%y %I%p'), 'Friday 05/12/25 04PM');
  assert.equal(formatDate('not a date', '%Y'), 'not a date');
});
