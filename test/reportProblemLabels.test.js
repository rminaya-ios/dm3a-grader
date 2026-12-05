// Readable problem labels on the report surfaces, and the instructor PDF's stacked
// problem rows: a long id must not run over the level or the note (the overlap the
// audit panel had, which the old 12 mm id column had too).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsPDF } from 'jspdf';
import { drawProblemRows } from '../src/pdfProblemRows.js';
import { generateStudentReportPDF } from '../src/studentReportPdf.js';

const RGB = { P4: [15, 110, 86], P3: [24, 95, 165], P2: [133, 79, 11], P1: [163, 45, 45] };
const LONG = 'df = n - 1 = 24; the student wrote 25 and carried the wrong df into the table lookup, which changes the critical value, and the final answer was not rounded to the nearest hundredth as the problem asked.';
const PROBLEMS = [
  { id: '#Part_a_state_the_null_and_alternative_hypotheses_for_the_population_mean_using_correct_notation_and_say_which_parameter_each_one_is_about', level: 'P2', note: 'Used the sample mean in H0.' },
  { id: '#Part_b_degrees_of_freedom', level: 'P1', note: LONG },
  { id: '1a', level: 'P4', note: '' },
];

// A real jsPDF document that also records every text call with its font size.
function recordingDoc() {
  const doc = new jsPDF();
  const calls = [];
  const text = doc.text.bind(doc);
  doc.text = (t, x, y, opts) => {
    calls.push({ lines: Array.isArray(t) ? t : [t], x, y, align: opts && opts.align, size: doc.getFontSize(), page: doc.getCurrentPageInfo().pageNumber });
    return text(t, x, y, opts);
  };
  return { doc, calls };
}

test('instructor PDF rows: readable labels, level on the right, note below, nothing overlaps', () => {
  const { doc, calls } = recordingDoc();
  const M = 14, W = doc.internal.pageSize.getWidth(), y0 = 40;
  const yEnd = drawProblemRows(doc, PROBLEMS, { M, W, y: y0, color: (l) => RGB[l] });
  assert.ok(yEnd > y0);

  const labels = calls.filter((c) => !c.align && c.size === 8.5);
  const levels = calls.filter((c) => c.align === 'right');
  const notes = calls.filter((c) => c.size === 9);
  assert.equal(labels.length, 3);
  assert.equal(levels.length, 3);
  assert.equal(notes.length, 2, 'no note line for an empty note');

  assert.equal(labels[1].lines.join(' '), 'Part (b): Degrees of freedom');
  assert.equal(labels[2].lines.join(' '), 'Problem 1a');
  assert.ok(labels[0].lines.length >= 2, 'a long label wraps instead of running on');
  assert.match(labels[0].lines.join(' '), /^Part \(a\): State the null and alternative hypotheses/);
  assert.deepEqual(levels.map((c) => c.lines[0]), ['P2', 'P1', 'P4']);

  // Every label line fits left of the level; every note line fits inside the row.
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5);
  for (const c of labels) for (const l of c.lines) assert.ok(c.x + doc.getTextWidth(l) < W - M - 2 - doc.getTextWidth('P4'), `label overruns the level: ${l}`);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
  for (const c of notes) for (const l of c.lines) assert.ok(c.x + doc.getTextWidth(l) <= W - M, `note overruns the row: ${l}`);

  // Vertical order: each row's note starts below its last label line, and the next
  // row's label starts below this row's last note line.
  const LINE_H = 4.5;
  let prevBottom = -Infinity;
  for (let i = 0; i < labels.length; i++) {
    assert.ok(labels[i].y > prevBottom, `row ${i + 1} starts inside row ${i}`);
    const labelBottom = labels[i].y + (labels[i].lines.length - 1) * LINE_H;
    assert.equal(levels[i].y, labels[i].y, 'level sits on the label\'s first line');
    const note = notes.find((n) => n.y > labels[i].y && (i + 1 >= labels.length || n.y < labels[i + 1].y));
    if (PROBLEMS[i].note) {
      assert.ok(note, `row ${i + 1} has its note`);
      assert.ok(note.y >= labelBottom + LINE_H - 1e-9, `row ${i + 1}: note overlaps the label`);
      prevBottom = note.y + (note.lines.length - 1) * LINE_H;
    } else {
      prevBottom = labelBottom;
    }
  }
});

test('instructor PDF rows break to a new page instead of running off the bottom', () => {
  const { doc, calls } = recordingDoc();
  const many = Array.from({ length: 40 }, (_, i) => ({ id: `Part_${'abcdefgh'[i % 8]}_step_${i}`, level: 'P3', note: LONG }));
  drawProblemRows(doc, many, { M: 14, W: doc.internal.pageSize.getWidth(), y: 40, color: (l) => RGB[l] });
  assert.ok(doc.getNumberOfPages() > 1);
  for (const c of calls) assert.ok(c.y + (c.lines.length - 1) * 4.5 <= 270, 'text drawn below the page bottom');
});

test('student PDF uses the readable label', async () => {
  const doc = await generateStudentReportPDF({
    name: 'STAT10-A2XY', overall: 'P2', assignment: 'Quiz 4', courseCode: 'STAT101', dateGraded: 'Dec 5, 2026',
    dimensions: [{ label: 'Conceptual', level: 'P2' }],
    problems: [{ id: '#Part_b_degrees_of_freedom', level: 'P1', description: 'Compute df', processAssessment: 'Used n', reasoning: 'df = n - 1' }],
    feedback: 'Check df.', strengths: [], growthAreas: [],
  });
  const pdf = doc.output();
  assert.ok(pdf.includes('Part \\(b\\): Degrees of freedom'), 'label not found in the PDF');
  assert.ok(!pdf.includes('Part_b_degrees_of_freedom'), 'raw id still printed');
});
