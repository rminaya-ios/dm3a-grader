// src/audit/AuditPanel.jsx
// DM3A Grader — "Audit this batch". After Confirm Students, the instructor checks
// every P1/P2 paper and a random half of the P3/P4 papers, one at a time, with the
// student's page beside the report. Three controls per paper: Alias matches ✓,
// Agree, Disagree (pick the right level and what went wrong).
//
// The rules (which papers, when the check widens, what is stored) are in
// auditLogic.js. A Disagree on the level writes the ordinary overall override, so
// every report and export picks it up. Only aliases, levels and counts are saved.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  LEVELS, ERROR_TYPES, isLevel, isHighBand, newSeed, buildQueue, applyTightening, tighteningState,
  itemDone, papersLeft, buildAuditDoc, snapshotPapers,
} from "./auditLogic.js";
import { effectiveDimensions } from "../levels.js";
import { redactRosterNames } from "../blind/textRedact.js";
import { listAudits, saveAudit } from "../auth/api.js";

const TIER = {
  P4: { fg: "#0F6E56", bg: "#E1F5EE" },
  P3: { fg: "#185FA5", bg: "#E6F1FB" },
  P2: { fg: "#854F0B", bg: "#FAEEDA" },
  P1: { fg: "#A32D2D", bg: "#FCEBEB" },
};
const DIM_LABEL = { conceptualUnderstanding: "Conceptual", problemSolving: "Problem Solving", workShown: "Work Shown", accuracy: "Accuracy" };

export default function AuditPanel({
  results, overrides, setOverrides, studentMapping, vaulted, courseCode, assignment,
  images, roster, signedIn, audit, setAudit, labelFor, getProblemTier, onOpenReport, onSaved,
}) {
  const [historyNote, setHistoryNote] = useState("");
  const [saveState, setSaveState] = useState(""); // "" | "saving" | "saved" | error text
  const lastSaved = useRef("");

  // Draw the queue once per batch. A previous P3/P4 miss in this course (and fewer than
  // 3 clean batches since) starts the batch tightened.
  useEffect(() => {
    if (audit) return undefined;
    let cancelled = false;
    (async () => {
      let history = [];
      if (signedIn && courseCode) {
        try { history = (await listAudits(courseCode)).batches || []; }
        catch { if (!cancelled) setHistoryNote("Couldn't load this course's audit history — normal sampling is used."); }
      }
      const { tightenNext } = tighteningState(history);
      const papers = snapshotPapers(results, overrides, studentMapping, vaulted);
      const seed = newSeed();
      const queue = buildQueue(papers, { seed, tightened: tightenNext });
      if (!cancelled) setAudit({ seed, date: new Date().toISOString(), papers, queue, startedTightened: tightenNext, pos: 0 });
    })();
    return () => { cancelled = true; };
    // Built once per batch from the state at that moment; App clears `audit` on a new run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audit]);

  const left = audit ? papersLeft(audit.queue) : 0;
  const total = audit ? audit.queue.items.length : 0;

  // Save when every paper is checked, and again whenever a verdict changes after that.
  const doc = useMemo(() => {
    if (!audit || !total || left > 0) return null;
    return buildAuditDoc({
      courseCode, date: audit.date, seed: audit.seed, queue: audit.queue, papers: audit.papers,
      assignment: redactRosterNames(assignment || "", roster || []).text,
    });
  }, [audit, total, left, courseCode, assignment, roster]);

  useEffect(() => {
    if (!doc || !signedIn) return;
    const json = JSON.stringify(doc);
    if (json === lastSaved.current) return;
    lastSaved.current = json;
    setSaveState("saving");
    saveAudit(doc)
      .then(() => { setSaveState("saved"); if (onSaved) onSaved(); })
      .catch((e) => { lastSaved.current = ""; setSaveState(e.message || "Could not save the audit."); });
  }, [doc, signedIn, onSaved]);

  if (!audit) {
    return <div style={S.card}><h3 style={S.h3}>Audit this batch</h3><p style={S.muted}>Choosing papers to check…</p></div>;
  }
  if (!total) {
    return <div style={S.card}><h3 style={S.h3}>Audit this batch</h3><p style={S.muted}>No graded papers to audit in this batch.</p></div>;
  }

  const pos = Math.min(audit.pos || 0, total - 1);
  const item = audit.queue.items[pos];
  const student = results[item.paperIndex];
  const ovName = student ? student.studentName : null;

  const go = (p) => setAudit((a) => ({ ...a, pos: Math.max(0, Math.min(a.queue.items.length - 1, p)) }));
  const nextOpen = (items, from) => {
    for (let k = 1; k <= items.length; k++) {
      const j = (from + k) % items.length;
      if (!itemDone(items[j])) return j;
    }
    return from;
  };

  // The overall override for this paper: the instructor's level when they disagree on
  // it, back to what it was before the audit otherwise.
  const syncOverride = (it) => {
    if (!ovName) return;
    const paper = audit.papers.find((p) => p.paperIndex === it.paperIndex);
    const want = it.verdict === "disagree" && isLevel(it.instructorLevel) && it.instructorLevel !== it.graderLevel
      ? it.instructorLevel
      : (paper && paper.priorOverall) || null;
    setOverrides((prev) => {
      const cur = { ...(prev[ovName] || {}) };
      if ((cur.overall || null) === want) return prev;
      if (want) cur.overall = want; else delete cur.overall;
      return { ...prev, [ovName]: cur };
    });
  };

  const update = (patch, { advance = false } = {}) => {
    const updated = { ...item, ...patch };
    syncOverride(updated);
    setAudit((a) => {
      const items = a.queue.items.map((it, k) => (k === pos ? updated : it));
      const queue = applyTightening({ ...a.queue, items }, a.papers);
      return { ...a, queue, pos: advance && itemDone(updated) ? nextOpen(queue.items, pos) : a.pos };
    });
  };

  const thumb = images && images[item.paperIndex] && images[item.paperIndex].image;
  const ov = (student && overrides[student.studentName]) || {};
  const dims = student ? effectiveDimensions(student, ov) : {};
  const done = itemDone(item);

  return (
    <div style={S.card} id="audit-panel">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
        <h3 style={S.h3}>Audit this batch</h3>
        <span style={{ fontSize: 13, fontWeight: 700, color: left ? "#854F0B" : "#0F6E56" }}>
          {left ? `${total - left} of ${total} checked · ${left} left` : `✓ All ${total} checked`}
        </span>
      </div>
      <p style={S.muted}>
        Every P1/P2 paper, plus {audit.queue.tightened ? "every P3/P4 paper" : "a random half of the P3/P4 papers"}. Look at the page, then tap one button.
      </p>
      {audit.queue.tightened && (
        <div style={S.warn}>
          {audit.startedTightened
            ? "Checking every P3/P4 paper: a recent batch in this course had a P3/P4 mistake. Three clean batches in a row return it to normal."
            : "A sampled P3/P4 paper was wrong, so every P3/P4 paper has been added to this check."}
        </div>
      )}
      {historyNote && <div style={S.note}>{historyNote}</div>}
      {!signedIn && <div style={S.note}>Sign in to keep this audit in your accuracy record.</div>}

      {/* Progress strip — tap any square to jump to that paper. */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, margin: "10px 0 14px" }}>
        {audit.queue.items.map((it, k) => {
          const d = itemDone(it);
          const err = d && it.verdict === "disagree";
          return (
            <button key={k} type="button" onClick={() => go(k)} aria-label={`Paper ${k + 1}`}
              title={`Paper ${k + 1}: ${it.graderLevel}${d ? (err ? " — disagreed" : " — agreed") : ""}`}
              style={{ width: 22, height: 22, borderRadius: 4, fontSize: 10, fontWeight: 700, cursor: "pointer",
                border: k === pos ? "2px solid #1A1A18" : "1px solid #C8C6BE",
                background: !d ? "#fff" : err ? "#FCEBEB" : "#E1F5EE", color: err ? "#A32D2D" : "#0F6E56" }}>
              {d ? (err ? "✗" : "✓") : ""}
            </button>
          );
        })}
      </div>

      <div style={{ fontSize: 13, color: "#5A5A55", marginBottom: 8 }}>
        Paper {pos + 1} of {total} · <b style={{ color: "#1A1A18" }}>{labelFor(item.paperIndex)}</b>
        {isHighBand(item.graderLevel) && <span style={S.tag}>sampled P3/P4</span>}
      </div>

      {item.autoFlagged && (
        <div style={{ ...S.warn, background: "#FCEBEB", borderColor: "#F5BEBE", color: "#9f1239" }}>
          ⚑ Flagged before you looked: the overall level ({item.graderLevel}) is outside every dimension level
          ({Object.values(dims).filter(isLevel).join(", ") || "none"}). This is recorded as an error. Pick the correct level below to confirm it.
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 14 }}>
        <div style={{ border: "1px solid #E6E4DC", borderRadius: 6, overflow: "hidden", background: "#FAFAF7", minHeight: 160 }}>
          {thumb
            ? <img src={`data:image/jpeg;base64,${thumb}`} alt={`Paper ${pos + 1} — page as graded`} style={{ display: "block", width: "100%" }} />
            : <div style={{ padding: 16, fontSize: 12, color: "#888" }}>The page image isn&apos;t available (it isn&apos;t kept when a session is resumed). Open the submission in Blackboard to compare.</div>}
        </div>
        <div style={{ fontSize: 13 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
            <span style={{ fontSize: 12, color: "#5A5A55" }}>Grader&apos;s level</span>
            <Level l={item.graderLevel} big />
            {ov.overall && ov.overall !== item.graderLevel && <span style={{ fontSize: 12, color: "#5A5A55" }}>→ now <Level l={ov.overall} /></span>}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
            {Object.entries(dims).map(([k, v]) => (
              <span key={k} style={{ fontSize: 11, color: "#5A5A55" }}>{DIM_LABEL[k] || k} <Level l={v} /></span>
            ))}
          </div>
          {(student?.problems || []).length > 0 && (
            <div style={{ maxHeight: 220, overflowY: "auto", borderTop: "1px solid #EEE", paddingTop: 6 }}>
              {student.problems.map((p, k) => (
                <div key={k} style={{ display: "flex", gap: 8, padding: "3px 0", alignItems: "baseline" }}>
                  <span style={{ minWidth: 34, fontWeight: 600 }}>#{p.id || k + 1}</span>
                  <Level l={getProblemTier(student.studentName, p.id, p.tier)} />
                  <span style={{ color: "#5A5A55", fontSize: 12 }}>{p.reasoning ? String(p.reasoning).slice(0, 140) : p.description || ""}</span>
                </div>
              ))}
            </div>
          )}
          {student?.feedback && <p style={{ fontSize: 12, color: "#5A5A55", margin: "8px 0 0" }}>{student.feedback}</p>}
          <button type="button" onClick={() => onOpenReport(item.paperIndex)} style={S.link}>Open the full report ↓</button>
        </div>
      </div>

      {/* The three controls. */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 14 }}>
        <button type="button" onClick={() => update({ aliasConfirmed: !item.aliasConfirmed })}
          style={{ ...S.big, ...(item.aliasConfirmed ? S.on("#0F6E56", "#E1F5EE") : {}) }}>
          {item.aliasConfirmed ? "✓ Alias matches" : "Alias matches ✓"}
        </button>
        {!item.autoFlagged && (
          <button type="button" onClick={() => update({ verdict: "agree", errorType: null, instructorLevel: null }, { advance: true })}
            style={{ ...S.big, ...(item.verdict === "agree" ? S.on("#0F6E56", "#E1F5EE") : {}) }}>
            Agree
          </button>
        )}
        <button type="button"
          onClick={() => update({ verdict: "disagree", instructorLevel: item.instructorLevel || item.graderLevel, errorType: item.errorType || null })}
          style={{ ...S.big, ...(item.verdict === "disagree" ? S.on("#A32D2D", "#FCEBEB") : {}) }}>
          {item.autoFlagged ? "Correct it" : "Disagree"}
        </button>
      </div>

      {item.verdict === "disagree" && (
        <div style={{ marginTop: 12, padding: 12, border: "1px solid #F5BEBE", borderRadius: 6, background: "#FFF8F8" }}>
          <div style={S.label}>The correct level</div>
          <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
            {LEVELS.map((l) => (
              <button key={l} type="button"
                onClick={() => update({ instructorLevel: l, ...(item.autoFlagged ? { reviewed: true } : {}) })}
                style={{ ...S.lvl, ...(item.instructorLevel === l ? S.on(TIER[l].fg, TIER[l].bg) : {}) }}>{l}</button>
            ))}
          </div>
          {!item.autoFlagged && (
            <>
              <div style={S.label}>What was wrong</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {Object.entries(ERROR_TYPES).map(([k, label]) => (
                  <button key={k} type="button"
                    onClick={() => update({ errorType: k, ...(k === "wrong_student" ? { aliasConfirmed: false } : {}) })}
                    style={{ ...S.chip, ...(item.errorType === k ? S.on("#A32D2D", "#FCEBEB") : {}) }}>{label}</button>
                ))}
              </div>
            </>
          )}
          {!done && (
            <div style={{ fontSize: 12, color: "#9f1239", marginTop: 8 }}>
              {item.autoFlagged ? "Tap the correct level to confirm."
                : !item.errorType ? "Tap what was wrong."
                : item.errorType === "level" && item.instructorLevel === item.graderLevel ? "Pick the level it should be." : ""}
            </div>
          )}
          {done && item.instructorLevel !== item.graderLevel && (
            <div style={{ fontSize: 12, color: "#5A5A55", marginTop: 8 }}>Override set: this paper is now {item.instructorLevel} on every report and export.</div>
          )}
        </div>
      )}

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 14, flexWrap: "wrap", gap: 8 }}>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" style={S.nav} disabled={pos === 0} onClick={() => go(pos - 1)}>‹ Previous</button>
          <button type="button" style={S.nav} disabled={pos >= total - 1} onClick={() => go(pos + 1)}>Next ›</button>
        </div>
        <span style={{ fontSize: 12, color: saveState && saveState !== "saving" && saveState !== "saved" ? "#9f1239" : "#0F6E56" }}>
          {saveState === "saving" ? "Saving to your accuracy record…" : saveState === "saved" ? "✓ Saved to your accuracy record" : saveState}
        </span>
      </div>
    </div>
  );
}

function Level({ l, big }) {
  const t = TIER[l] || { fg: "#5A5A55", bg: "#EEE" };
  return (
    <span style={{ display: "inline-block", fontWeight: 700, color: t.fg, background: t.bg, borderRadius: 4,
      padding: big ? "2px 10px" : "0 5px", fontSize: big ? 18 : 11 }}>{l || "—"}</span>
  );
}

const S = {
  card: { background: "#fff", border: "2px solid #1A1A18", borderRadius: 8, padding: 20, marginBottom: 16 },
  h3: { margin: 0, fontSize: 16, fontWeight: 700 },
  muted: { margin: "6px 0 0", fontSize: 12, color: "#888" },
  warn: { marginTop: 10, padding: "8px 12px", fontSize: 13, background: "#FDF2E3", border: "1px solid #E5B769", borderRadius: 6, color: "#8a4b00" },
  note: { marginTop: 8, fontSize: 12, color: "#5A5A55" },
  tag: { marginLeft: 8, fontSize: 10, fontWeight: 700, color: "#185FA5", background: "#E6F1FB", borderRadius: 3, padding: "1px 5px" },
  big: { flex: "1 1 140px", minHeight: 48, fontSize: 15, fontWeight: 700, borderRadius: 8, border: "1px solid #1A1A18", background: "#fff", color: "#1A1A18", cursor: "pointer" },
  lvl: { width: 52, height: 40, fontSize: 15, fontWeight: 700, borderRadius: 6, border: "1px solid #C8C6BE", background: "#fff", cursor: "pointer" },
  chip: { padding: "8px 12px", fontSize: 13, fontWeight: 600, borderRadius: 16, border: "1px solid #C8C6BE", background: "#fff", cursor: "pointer" },
  nav: { padding: "8px 14px", fontSize: 13, borderRadius: 6, border: "1px solid #C8C6BE", background: "#fff", cursor: "pointer" },
  label: { fontSize: 12, fontWeight: 700, color: "#5A5A55", marginBottom: 6 },
  link: { marginTop: 8, padding: 0, border: "none", background: "none", color: "#2860C8", fontSize: 12, cursor: "pointer", textDecoration: "underline" },
  on: (fg, bg) => ({ color: fg, background: bg, borderColor: fg }),
};
