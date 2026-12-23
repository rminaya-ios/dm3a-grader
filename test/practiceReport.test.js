// The student's own results: hints reach the student, and the PDF says it is practice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { practiceReportData, practiceFilename } from '../src/student/practiceReport.js';
import { generateStudentReportPDF } from '../src/studentReportPdf.js';

const RESULT = {
  overallTier: 'P2', levelVersion: 2,
  dimensions: { conceptualUnderstanding: 'P3', problemSolving: 'P2', accuracy: 'P0' },
  dimensionFeedback: { problemSolving: 'Revise step 2.' },
  problems: [{ id: '1', description: 'Standard deviation', tier: 'P2', reasoning: 'Mean is set up well.', hint: 'What should n represent here?' }],
  strengths: ['Clear layout'], whatToWorkOnNext: 'Revise the denominator.', feedback: 'Good start.',
};

test('keeps the hint, drops switched-off skills, and stays on the P1–P4 scale', () => {
  const d = practiceReportData(RESULT, { assignment: 'Quiz 3', subject: 'Elementary Statistics' });
  assert.equal(d.problems[0].hint, 'What should n represent here?');
  assert.deepEqual(d.dimensions.map((x) => [x.label, x.level]), [['Conceptual Understanding', 'P3'], ['Problem Solving', 'P2'], ['Accuracy', 'P1']]);
  assert.equal(d.workOnNext, 'Revise the denominator.');
});

test('the practice PDF is marked as practice and carries the hint; the instructor one is unchanged', async () => {
  const data = practiceReportData(RESULT, { assignment: 'Quiz 3' });
  const practice = (await generateStudentReportPDF(data)).output();
  assert.match(practice, /Not an Official Grade/);
  assert.match(practice, /Not an official grade\./);
  assert.match(practice, /Hint: What should n represent here\?/);
  const official = (await generateStudentReportPDF({ ...data, practice: undefined })).output();
  assert.doesNotMatch(official, /official grade/i);
  assert.match(official, /Mastery-Based Assessment Report/);
});

test('the file name says practice and never states a level', () => {
  assert.equal(practiceFilename('Quiz 3 — Linear Systems'), 'Practice_Quiz_3__Linear_Systems.pdf');
  assert.equal(practiceFilename(''), 'Practice_Self-check.pdf');
});
