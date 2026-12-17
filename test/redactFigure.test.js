import test from 'node:test';
import assert from 'node:assert/strict';
import { findRosterWordRegions, findLabelRegions, mergeBoxes } from '../src/blind/redact.js';
import { findRosterNameHits } from '../src/blind/textRedact.js';

const ROSTER = [{ alias: 'MATH11-7F3K', studentName: 'Jane Doe', firstName: 'Jane', lastName: 'Doe', bbUsername: 'jdoe' }];
const w = (text, x0, y0 = 10) => ({ text, confidence: 90, bbox: { x0, y0, x1: x0 + 10 * text.length, y1: y0 + 12 } });

test('figure: a chart title with two capitalized words is NOT covered', () => {
  const words = [w('Coffee', 0), w('Consumption', 70), w('by', 190), w('Age', 220), w('Group', 260)];
  assert.deepEqual(findRosterWordRegions(words, (t) => findRosterNameHits(t, ROSTER)), []);
  assert.deepEqual(findLabelRegions(words, -1), []);
});

test('figure: a roster name inside a screenshot is covered, and only it', () => {
  const words = [w('Created', 0), w('by', 80), w('Jane', 110), w('Doe', 160), w('in', 200), w('StatCrunch', 230)];
  const r = mergeBoxes(findRosterWordRegions(words, (t) => findRosterNameHits(t, ROSTER)));
  assert.equal(r.length, 1);
  assert.deepEqual(r[0], { x0: 110, y0: 10, x1: 190, y1: 22 });
});

test('figure: a "Name:" field is covered even without a roster match', () => {
  const words = [w('Name:', 0, 50), w('Jnae', 60, 50), w('D.', 110, 50)];
  assert.equal(findLabelRegions(words, -1).length, 1);
  // Without the colon, a bare "Name" in a chart is not a label.
  assert.equal(findLabelRegions([w('Name', 0, 50), w('Count', 60, 50)], -1).length, 0);
});
