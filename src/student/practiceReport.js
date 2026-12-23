// src/student/practiceReport.js
// Student self-check: the data behind the student's results page and practice PDF.
// Built only from what the grader returned — a student has no overrides, so there is
// no way for an edited level to reach either one. Pure, unit-tested.
import { effectiveOverall } from "../levels.js";

export const DIMENSIONS = [
  ["Conceptual Understanding", "conceptualUnderstanding"],
  ["Problem Solving", "problemSolving"],
  ["Work Shown", "workShown"],
  ["Accuracy", "accuracy"],
];

export const LEVEL_NAMES = { P4: "Mastery", P3: "Approaching Mastery", P2: "Developing", P1: "Beginning" };

// The grader may answer P0 for a blank problem; students see the four-level scale.
const level = (t) => (t === "P0" ? "P1" : t);
const list = (v) => (Array.isArray(v) ? v : []);

export function practiceReportData(result, { assignment, subject, dateGraded } = {}) {
  const r = result || {};
  return {
    practice: true,
    name: "My Practice Report",
    assignment: assignment || "Self-check",
    courseCode: subject || "",
    dateGraded: dateGraded || "",
    overall: level(effectiveOverall(r)),
    dimensions: DIMENSIONS.filter(([, key]) => r.dimensions?.[key] != null).map(([label, key]) => ({
      label, level: level(r.dimensions[key]), note: r.dimensionFeedback?.[key] || "",
    })),
    problems: list(r.problems).map((p) => ({
      id: p.id,
      description: p.description || "",
      level: level(p.tier),
      reasoning: p.reasoning || "",
      hint: p.hint || "",
    })),
    feedback: r.feedback || "",
    strengths: list(r.strengths),
    growthAreas: list(r.growthAreas),
    workOnNext: r.whatToWorkOnNext || "",
  };
}

export function practiceFilename(assignment) {
  const part = String(assignment || "").trim().replace(/\s+/g, "_").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
  return `Practice_${part || "Self-check"}.pdf`;
}
