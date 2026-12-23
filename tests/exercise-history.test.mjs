import assert from 'node:assert/strict';
import test from 'node:test';
import { getPreviousSets } from '../lib/exercise-history.ts';

const set = (setNumber, weightKg, reps, isWarmup = false) => ({
  exerciseName: ' Leg PRESS ', setNumber, weightKg, reps, isWarmup,
});
const session = (performedAt, ...sets) => ({ performedAt, sets });
const lower = { sessions: [session(2, set(2, 80, 8), set(1, 90, 10))] };
const express = { sessions: [] };

test('a new template inherits each set by normalized name and repeats the last for extra rows', () => {
  const previous = getPreviousSets([express, lower], ['leg press']);
  assert.deepEqual(previous('leg press', 1, 0), { actualWeightKg: 90, previousReps: 10 });
  assert.deepEqual(previous('leg press', 2, 0), { actualWeightKg: 80, previousReps: 8 });
  assert.deepEqual(previous('leg press', 3, 0), { actualWeightKg: 80, previousReps: 8 });
});

test('same-template history works and a newer session elsewhere takes precedence', () => {
  const newer = { sessions: [session(3, set(1, 95, 7))] };
  for (const [workouts, weight] of [[[lower], 90], [[lower, newer], 95], [[newer, lower], 95]]) {
    assert.equal(getPreviousSets(workouts, ['Leg Press'])('Leg Press', 1, 15).actualWeightKg, weight);
  }
});

test('warmups and skipped rows cannot mask valid assisted sets or replace an older session', () => {
  const workout = { sessions: [
    session(5, set(1, 10, 10, true), set(2, 99, 0)),
    session(4, set(1, -10, 6), set(2, 70, 0)),
  ] };
  const previous = getPreviousSets([lower, workout], ['leg press']);
  assert.deepEqual(previous('leg press', 2, 20), { actualWeightKg: -10, previousReps: 6 });
});

test('use start weight only without history, preserving logged zero weight', () => {
  const previous = getPreviousSets([{ sessions: [session(1, set(1, 0, 12))] }], ['leg press', 'calf raise']);
  assert.deepEqual(previous('calf raise', 1, 25), { actualWeightKg: 25, previousReps: null });
  assert.deepEqual(previous('leg press', 1, 25), { actualWeightKg: 0, previousReps: 12 });
});
