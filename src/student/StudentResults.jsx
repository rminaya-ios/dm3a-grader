// src/student/StudentResults.jsx
// What a student sees after a self-check: their level, what to work on, and a hint for
// each problem. Deliberately separate from the instructor's results page in App.jsx,
// so an instructor control added there can never appear here.
import { useState } from "react";
import { formatProblemLabel } from "../problemLabel.js";
import { practiceReportData, LEVEL_NAMES } from "./practiceReport.js";

const section = { fontSize: 14, fontWeight: 700, margin: "0 0 10px", textTransform: "uppercase", letterSpacing: "0.06em", color: "#5A5A55" };
const body = { margin: 0, fontSize: 14, lineHeight: 1.6 };

export default function StudentResults({ result, subject, assignment, submissionsLeft, unreadableFiles = [], styles, colors, onDownload, onAnother }) {
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState(false);
  const { tierColor, tierBg, tierBorder } = colors;
  const failed = result.overallTier === "ERROR";
  const data = practiceReportData(result, { assignment, subject });
  const outOfTries = submissionsLeft !== null && submissionsLeft <= 0;

  async function download() {
    setDownloading(true);
    setDownloadError(false);
    try { await onDownload(); } catch { setDownloadError(true); } finally { setDownloading(false); }
  }

  return (
    <div style={{ ...styles.root, textAlign: "left" }}>
      <div style={styles.header}>
        <span style={styles.badge}>DM3A Self-Check</span>
        <h1 style={styles.h1}>{assignment || "Your Feedback"}</h1>
        <p style={styles.sub}>{subject}</p>
      </div>

      <div style={{ background: "#EFF6FF", border: "1px solid #BFDBFE", borderRadius: 6, padding: "10px 14px", marginBottom: 16, fontSize: 13, lineHeight: 1.6, color: "#1D4ED8" }}>
        <strong>Practice estimate only.</strong> These levels are for your own review. They are not an official grade and your instructor's gradebook does not change.
        {submissionsLeft !== null && !outOfTries && <> <strong>{submissionsLeft} free submission{submissionsLeft === 1 ? "" : "s"} left.</strong></>}
        {outOfTries && <> <strong>That was your last free submission.</strong> Ask your instructor for a class code to keep going.</>}
      </div>

      {unreadableFiles.length > 0 && (
        <div style={{ background: "#FFF3CD", border: "1px solid #FFCA2C", borderRadius: 6, padding: "10px 14px", marginBottom: 16, fontSize: 13, color: "#856404" }}>
          <strong>We couldn't open {unreadableFiles.length === 1 ? "one of your files" : `${unreadableFiles.length} of your files`}</strong> ({unreadableFiles.join(", ")}), so this feedback doesn't include {unreadableFiles.length === 1 ? "it" : "them"}. Try sending a JPG or PDF.
        </div>
      )}

      {failed ? (
        <div style={styles.card}>
          <h2 style={{ margin: "0 0 8px", fontSize: 20, fontWeight: 600 }}>We couldn't review your work this time</h2>
          <p style={body}>Nothing was scored. Please try submitting again in a minute.</p>
        </div>
      ) : (
        <>
          <div style={{ ...styles.card, display: "flex", alignItems: "center", gap: 16 }}>
            <span style={{ ...styles.mastery(data.overall), fontSize: 28, padding: "8px 18px" }}>{data.overall}</span>
            <div>
              <div style={{ fontSize: 12, color: "#5A5A55" }}>Your overall level</div>
              <div style={{ fontSize: 18, fontWeight: 600 }}>{LEVEL_NAMES[data.overall] || ""}</div>
            </div>
          </div>

          {data.workOnNext && (
            <div style={{ background: "#F0FDF4", border: "1px solid #86EFAC", borderRadius: 6, padding: "12px 14px", marginBottom: 16, fontSize: 14, lineHeight: 1.6, color: "#166534" }}>
              <strong>What to work on next:</strong> {data.workOnNext}
            </div>
          )}

          {(data.feedback || data.strengths.length > 0) && (
            <div style={styles.card}>
              <h2 style={section}>Your feedback</h2>
              {data.feedback && <p style={body}>{data.feedback}</p>}
              {data.strengths.length > 0 && <p style={{ ...body, marginTop: 8, color: "#0F6E56" }}>✓ Strengths: {data.strengths.join(", ")}</p>}
            </div>
          )}

          {data.problems.length > 0 && (
            <div style={styles.card}>
              <h2 style={section}>Problem by problem</h2>
              {data.problems.map((p, i) => (
                <div key={i} style={{ border: `1px solid ${tierBorder[p.level] || "#E8E6DE"}`, borderLeft: `4px solid ${tierColor[p.level] || "#888"}`, borderRadius: 6, padding: "10px 12px", marginBottom: 8, background: "#FAFAF7" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, marginBottom: 6 }}>
                    <div>
                      <strong style={{ fontSize: 14, marginRight: 8 }}>{formatProblemLabel(p.id)}</strong>
                      <span style={{ fontSize: 13, color: "#5A5A55" }}>{p.description}</span>
                    </div>
                    <span style={styles.mastery(p.level)}>{p.level}</span>
                  </div>
                  {p.reasoning && <p style={{ ...body, fontSize: 13 }}>{p.reasoning}</p>}
                  {p.hint && (
                    <p style={{ ...body, fontSize: 13, marginTop: 8, padding: "8px 10px", borderRadius: 4, background: "#E6F1FB", color: "#134B82" }}>
                      <strong>Hint:</strong> {p.hint}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}

          {data.dimensions.length > 0 && (
            <div style={styles.card}>
              <h2 style={section}>Your skills</h2>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
                {data.dimensions.map((d) => (
                  <div key={d.label} style={{ background: tierBg[d.level], border: `1px solid ${tierBorder[d.level]}`, borderRadius: 6, padding: "10px 12px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 13, fontWeight: 600 }}>
                      <span>{d.label}</span>
                      <span style={{ color: tierColor[d.level] }}>{d.level}</span>
                    </div>
                    {d.note && <p style={{ ...body, fontSize: 13, marginTop: 4 }}>{d.note}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
        {!outOfTries && <button style={styles.btn} onClick={onAnother}>{failed ? "Try again" : "Check another or revised copy"}</button>}
        {!failed && (
          <button style={{ ...styles.btnOutline, opacity: downloading ? 0.6 : 1 }} disabled={downloading} onClick={download}>
            {downloading ? "Building PDF…" : "Download practice report"}
          </button>
        )}
      </div>
      {downloadError && <p style={{ color: "#A32D2D", fontSize: 13 }}>The PDF could not be created. Please try again.</p>}
    </div>
  );
}
