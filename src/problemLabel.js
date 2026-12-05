// src/problemLabel.js
// DM3A Grader — a readable label for a problem id as the grader returns it.
//
//   "1a"                          -> "Problem 1a"
//   "#Part_b_degrees_of_freedom"  -> "Part (b): Degrees of freedom"
//   "Q2_mean"                     -> "Question 2: Mean"
//   "problem_3_b"                 -> "Problem 3(b)"
//   "degrees_of_freedom"          -> "Degrees of freedom"
//
// Pure; unit-tested in test/problemLabel.test.js.

const PREFIX = {
  part: "Part", pt: "Part",
  problem: "Problem", prob: "Problem", p: "Problem",
  question: "Question", q: "Question",
  exercise: "Exercise", ex: "Exercise",
  item: "Item",
};

const sentence = (words) => {
  const s = words.join(" ").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : "";
};

// "b" -> "(b)", "3" -> "3", "1a" -> "1a"
const part = (tok) => (/^[a-z]$/i.test(tok) ? `(${tok.toLowerCase()})` : tok);

export function formatProblemLabel(id) {
  const raw = String(id == null ? "" : id).trim().replace(/^#+/, "").trim();
  if (!raw) return "Problem";
  // A short id ("1", "1a", "2.b", "iv") reads as the reports print it.
  if (/^[0-9]+[a-z]?([.-]?[a-z0-9]{1,2})?$/i.test(raw) || /^[ivx]{1,4}$/i.test(raw)) return `Problem ${raw}`;

  // "Q2" / "Part3" glued to their number: split them apart.
  const tokens = raw
    .replace(/([a-z])([0-9])/gi, (m, a, b, off, str) => (PREFIX[str.slice(0, off + 1).toLowerCase()] ? `${a} ${b}` : m))
    .split(/[\s_]+/)
    .filter(Boolean);

  const head = PREFIX[tokens[0].toLowerCase()];
  if (head && tokens.length >= 2 && /^[a-z0-9]{1,3}$/i.test(tokens[1])) {
    let label = `${head} ${part(tokens[1])}`;
    let rest = tokens.slice(2);
    // "problem_3_b": a second short sub-part joins the first.
    if (rest.length && /^[a-z]$/i.test(rest[0]) && /^[0-9]+$/.test(tokens[1])) {
      label = `${head} ${tokens[1]}${part(rest[0])}`;
      rest = rest.slice(1);
    }
    const desc = sentence(rest);
    return desc ? `${label}: ${desc}` : label;
  }
  return sentence(tokens);
}
