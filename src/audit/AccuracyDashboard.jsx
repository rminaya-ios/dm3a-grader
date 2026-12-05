// src/audit/AccuracyDashboard.jsx
// DM3A Grader — the running accuracy record from the grading audits, for one course
// or all of them, with the 95% Clopper-Pearson bound and the CSV audit log.

import { useEffect, useMemo, useState } from "react";
import { accuracyStats, auditCsv, tighteningState, VERIFY_THRESHOLD } from "./auditLogic.js";
import { listAudits } from "../auth/api.js";

const pct = (v, digits = 1) => (v == null ? "—" : `${(v * 100).toFixed(digits)}%`);

export default function AccuracyDashboard({ courseCode, signedIn, refreshKey }) {
  const [batches, setBatches] = useState(null);
  const [error, setError] = useState("");
  const [scope, setScope] = useState(courseCode ? "course" : "all");

  useEffect(() => {
    if (!signedIn) return undefined;
    let cancelled = false;
    listAudits()
      .then((d) => { if (!cancelled) { setBatches(d.batches || []); setError(""); } })
      .catch((e) => { if (!cancelled) setError(e.message || "Could not load the audit record."); });
    return () => { cancelled = true; };
  }, [signedIn, refreshKey]);

  const shown = useMemo(() => {
    const all = batches || [];
    return scope === "course" && courseCode ? all.filter((b) => b.courseCode === String(courseCode).toUpperCase()) : all;
  }, [batches, scope, courseCode]);
  const st = useMemo(() => accuracyStats(shown), [shown]);
  const tight = useMemo(() => (scope === "course" && courseCode ? tighteningState(shown) : null), [shown, scope, courseCode]);

  if (!signedIn) return null;

  const exportCsv = () => {
    const blob = new Blob([auditCsv(shown)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `audit-log-${scope === "course" && courseCode ? courseCode : "all-courses"}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div style={S.card}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>Grading accuracy</h3>
        <div style={{ display: "flex", gap: 6 }}>
          {courseCode && (
            <button type="button" onClick={() => setScope("course")} style={{ ...S.seg, ...(scope === "course" ? S.segOn : {}) }}>{courseCode}</button>
          )}
          <button type="button" onClick={() => setScope("all")} style={{ ...S.seg, ...(scope === "all" ? S.segOn : {}) }}>All courses</button>
        </div>
      </div>

      {error && <p style={{ fontSize: 12, color: "#9f1239" }}>{error}</p>}
      {!error && batches == null && <p style={{ fontSize: 12, color: "#888" }}>Loading…</p>}
      {batches != null && (
        <>
          <div style={{ margin: "12px 0" }}>
            {st.verified ? (
              <span style={{ ...S.badge, color: "#0F6E56", background: "#E1F5EE", borderColor: "#9FCBBB" }}>✓ 95% verified</span>
            ) : (
              <span style={{ ...S.badge, color: "#5A5A55", background: "#F4F3EE", borderColor: "#D8D6CE" }}>
                Not yet verified{st.audited > 0 && st.papersToVerify > 0 ? ` — about ${st.papersToVerify} more clean papers needed` : ""}
              </span>
            )}
            {tight && tight.tightenNext && (
              <span style={{ ...S.badge, marginLeft: 8, color: "#8a4b00", background: "#FDF2E3", borderColor: "#E5B769" }}>
                Next batch: all P3/P4 checked ({tight.cleanStreak} of 3 clean)
              </span>
            )}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 10 }}>
            <Tile label="Papers audited" value={st.audited} sub={`${st.batches} batch${st.batches === 1 ? "" : "es"}`} />
            <Tile label="Errors found" value={st.errors} sub={st.identityErrors ? `${st.identityErrors} wrong-student` : ""} />
            <Tile label="Observed accuracy" value={pct(st.accuracy)} />
            <Tile label="P1/P2 accuracy" value={pct(st.p12Accuracy)} sub={`${st.p12Audited} audited`} />
            <Tile label="P3/P4 accuracy" value={pct(st.p34Accuracy)} sub={`${st.p34Audited} audited`} />
            <Tile label="Error rate, 95% upper bound" value={pct(st.upperBound)} sub={`verified at ≤ ${pct(VERIFY_THRESHOLD, 0)}`} />
          </div>
          <p style={{ fontSize: 11, color: "#888", margin: "10px 0" }}>
            The upper bound is the highest error rate still consistent with what the audits found (one-sided 95% Clopper-Pearson).
            With no errors it takes 59 audited papers to reach 5%; with 1 error, 93; with 2, 124; with 3, 153.
          </p>
          <button type="button" onClick={exportCsv} disabled={!shown.length}
            style={{ padding: "8px 14px", fontSize: 13, fontWeight: 600, borderRadius: 6, border: "1px solid #1A1A18", background: "#fff", cursor: shown.length ? "pointer" : "not-allowed", opacity: shown.length ? 1 : 0.5 }}>
            Export audit log (CSV)
          </button>
        </>
      )}
    </div>
  );
}

function Tile({ label, value, sub }) {
  return (
    <div style={{ border: "1px solid #E6E4DC", borderRadius: 6, padding: "10px 12px" }}>
      <div style={{ fontSize: 11, color: "#5A5A55" }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 700, marginTop: 2 }}>{value}</div>
      {sub ? <div style={{ fontSize: 11, color: "#888" }}>{sub}</div> : null}
    </div>
  );
}

const S = {
  card: { background: "#fff", border: "1px solid #D8D6CE", borderRadius: 8, padding: 20, marginBottom: 16 },
  seg: { padding: "5px 10px", fontSize: 12, borderRadius: 14, border: "1px solid #C8C6BE", background: "#fff", cursor: "pointer" },
  segOn: { background: "#1A1A18", color: "#F0EFE9", borderColor: "#1A1A18" },
  badge: { display: "inline-block", padding: "4px 10px", fontSize: 13, fontWeight: 700, borderRadius: 14, border: "1px solid" },
};
