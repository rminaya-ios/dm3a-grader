import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatProblemLabel } from '../src/problemLabel.js';

test('problem labels read like the reports', () => {
  const cases = {
    '#Part_b_degrees_of_freedom': 'Part (b): Degrees of freedom',
    'Part_b_degrees_of_freedom': 'Part (b): Degrees of freedom',
    'part_a': 'Part (a)',
    'Q2_mean': 'Question 2: Mean',
    'q2_mean': 'Question 2: Mean',
    'problem_3_b': 'Problem 3(b)',
    'Problem_3_b_round_to_tenths': 'Problem 3(b): Round to tenths',
    'degrees_of_freedom': 'Degrees of freedom',
    '1a': 'Problem 1a',
    '12': 'Problem 12',
    '2.b': 'Problem 2.b',
    '#4': 'Problem 4',
    '': 'Problem',
    null: 'Problem',
  };
  for (const [input, want] of Object.entries(cases)) {
    assert.equal(formatProblemLabel(input === 'null' ? null : input), want, `input ${input}`);
  }
});
