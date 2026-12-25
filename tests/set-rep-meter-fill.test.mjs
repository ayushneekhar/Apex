import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getFillFraction,
  getFillTranslation,
} from '../screens/workouts/components/set-rep-meter-fill.ts';

const translation = (actual, target) => getFillTranslation(getFillFraction(actual, target));

test('a set at or above target rests fully filled', () => {
  for (const [actual, target] of [[10, 10], [12, 12], [12, 10], [10, 8], [5, 0]]) {
    assert.deepEqual(translation(actual, target), { fill: '0%', inverseLabels: '0%' });
  }
});

test('a partial set is offset by the missing share of its reps', () => {
  assert.equal(Number.parseFloat(translation(8, 10).fill).toFixed(3), '20.000');
  assert.equal(Number.parseFloat(translation(11, 12).fill).toFixed(3), '8.333');
});

test('a pending set is pushed fully out of the meter', () => {
  for (const target of [10, 0]) {
    assert.ok(Number.parseFloat(translation(0, target).fill) > 100);
  }
});

test('inverse labels always counter the fill, in plain decimal percentages', () => {
  for (let target = 1; target <= 60; target += 1) {
    for (let actual = 0; actual <= target + 15; actual += 1) {
      const { fill, inverseLabels } = translation(actual, target);
      assert.equal(Number.parseFloat(fill) + Number.parseFloat(inverseLabels), 0);
      assert.match(fill, /^\d+(\.\d+)?%$/);
      assert.match(inverseLabels, /^-?\d+(\.\d+)?%$/);
    }
  }
});
