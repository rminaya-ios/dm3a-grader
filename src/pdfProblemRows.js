// src/pdfProblemRows.js
// DM3A Grader — the PROBLEM BREAKDOWN rows of the instructor PDF report (jsPDF).
//
// Each problem is a stacked block: the readable label (formatProblemLabel) and the
// level on the first line(s), the note wrapped below at full width. The old row put
// the raw id in a 12 mm column, so a long id ("Part_b_degrees_of_freedom") ran over
// the level and the note. Text is measured at the size it is drawn at.
//
// Pure apart from the jsPDF doc it draws on; tested in test/reportProblemLabels.test.js.

import { formatProblemLabel } from "./problemLabel.js";

// jsPDF's built-in fonts are Latin-1 only — same cleanup the report already used.
export const pdfLatin1 = (s) => String(s || "")
  .replace(/°/g, " deg").replace(/·/g, "-").replace(/≈/g, "~").replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
  .replace(/[^\x00-\xFF]/g, ""); // eslint-disable-line no-control-regex

const LINE_H = 4.5;
const PAD = 2;

// problems: [{ id, level, note }], color: level -> [r,g,b]. Returns the new y.
export function drawProblemRows(doc, problems, { M, W, y, color, pageTop = 20, pageBottom = 270 }) {
  const innerW = W - M * 2;
  const LEVEL_W = 12; // room kept on the right of the label for the level
  problems.forEach((p, idx) => {
    doc.setFont("helvetica", "bold"); doc.setFontSize(8.5);
    const labelLines = doc.splitTextToSize(pdfLatin1(formatProblemLabel(p.id)), innerW - PAD * 2 - LEVEL_W);
    doc.setFont("helvetica", "normal"); doc.setFontSize(9);
    const noteLines = p.note ? doc.splitTextToSize(pdfLatin1(p.note), innerW - PAD * 2) : [];
    const rowH = (labelLines.length + noteLines.length) * LINE_H + 4;
    if (y + rowH > pageBottom) { doc.addPage(); y = pageTop; }

    const c = color(p.level) || [80, 80, 80];
    const shade = idx % 2 === 0 ? [248, 247, 244] : [255, 255, 255];
    doc.setFillColor(...shade);
    doc.rect(M, y, innerW, rowH, "F");

    let ty = y + LINE_H + 1;
    doc.setFont("helvetica", "bold"); doc.setFontSize(8.5); doc.setTextColor(...c);
    doc.text(labelLines, M + PAD, ty);
    doc.text(p.level || "", M + innerW - PAD, ty, { align: "right" });
    ty += labelLines.length * LINE_H;
    if (noteLines.length) {
      doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.setTextColor(50, 50, 50);
      doc.text(noteLines, M + PAD, ty);
    }
    doc.setTextColor(0, 0, 0);
    y += rowH;
  });
  return y;
}
