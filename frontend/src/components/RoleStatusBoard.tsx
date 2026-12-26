// src/components/RoleStatusBoard.tsx                    [BTL-2026-12-12]
// "Where is everything?" board for RSM / TSM / ZSM / Commando / Dealer dashboards — the same
// statuses the Admin / Approver pages show: approval stage, post-activity, post-activity approval
// and missing details. Click a card to filter the proposal list below; click again to clear.
import { activityPostDone, activityPaApproval, proposalPaApproval, proposalPostDone } from "./PostActivityApproval";
import { missingFromActivity } from "./PostActivityChecks";

export type Stage = "" | "withChecker" | "withFinal" | "postSubmitted" | "postPending"
  | "paPending" | "paApproved" | "paRejected" | "missing" | "forfeited";

const postDone = (p: any) => proposalPostDone(p);   // [BTL-2026-12-15] forfeited activities count as closed
const pa = (p: any) => p.status !== "Approved" ? "NotSubmitted"
  : proposalPaApproval((p.activities ?? []).map((a: any) => activityPaApproval(a, activityPostDone(a))));
const hasMissing = (p: any) => p.status === "Approved" && (p.activities ?? []).some((a: any) => (missingFromActivity(a)?.length ?? 0) > 0);

export function stageMatch(p: any, s: Stage): boolean {
  switch (s) {
    case "":              return true;
    case "withChecker":   return p.status === "Pending" && !p.checkedByEmail;
    case "withFinal":     return p.status === "Pending" && !!p.checkedByEmail;
    case "postSubmitted": return p.status === "Approved" && postDone(p);
    case "postPending":   return p.status === "Approved" && !postDone(p);
    case "paPending":     return pa(p) === "Pending";
    case "paApproved":    return pa(p) === "Approved";
    case "paRejected":    return pa(p) === "Rejected";
    case "missing":       return hasMissing(p);
    case "forfeited":     return p.status === "Approved" && (p.activities ?? []).some((a: any) => a.forfeited);
  }
}

const inrC = (v: number) => v >= 1e7 ? `₹${(v / 1e7).toFixed(2)} Cr` : v >= 1e5 ? `₹${(v / 1e5).toFixed(1)}L` : `₹${Math.round(v).toLocaleString("en-IN")}`;

export default function RoleStatusBoard({ proposals, stage, onStage }: {
  proposals: any[]; stage: Stage; onStage: (s: Stage) => void;
}) {
  const by = (s: Stage) => proposals.filter((p) => stageMatch(p, s));
  const budget = (list: any[]) => list.reduce((t, p) => t + (p.totalBudget || 0), 0);
  const cards: { s: Stage; icon: string; label: string; color: string; sub?: (l: any[]) => string; hint: string }[] = [
    { s: "withChecker",   icon: "⏳", label: "With Checker",            color: "#b45309", sub: (l) => inrC(budget(l)), hint: "Pending — not yet forwarded to the Final Approver" },
    { s: "withFinal",     icon: "📨", label: "With Final Approver",     color: "#7c3aed", sub: (l) => inrC(budget(l)), hint: "Pending — forwarded by the Checker, awaiting final decision" },
    { s: "postSubmitted", icon: "📋", label: "Post-activity submitted", color: "#0f766e", hint: "Approved — actual dates + daily figures for every activity" },
    { s: "postPending",   icon: "🕒", label: "Post-activity pending",   color: "#c2410c", hint: "Approved — post-activity not yet complete" },
    { s: "paPending",     icon: "⏳", label: "PA approval pending",     color: "#92400e", hint: "Post-activity waiting for RSM approval (or not yet sent)" },
    { s: "paApproved",    icon: "✓",  label: "PA approved",             color: "#166534", hint: "Post-activity approved by the RSM" },
    { s: "paRejected",    icon: "✕",  label: "PA rejected",             color: "#991b1b", hint: "Post-activity rejected by the RSM — see the reason on the activity" },
    { s: "forfeited",     icon: "🚫", label: "Forfeited",               color: "#374151", hint: "Approved proposals with at least one forfeited activity" },
    { s: "missing",       icon: "⚠",  label: "Details missing",         color: "#b91c1c", hint: "Post-activity started but photos / invoice / leads / retail / dates / actual budget missing" },
  ];
  return (
    <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, padding: "12px 14px", margin: "12px 0" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, flexWrap: "wrap", gap: 6 }}>
        <strong style={{ fontSize: 14, color: "#0a2540" }}>📊 Status tracker</strong>
        {stage && <button type="button" onClick={() => onStage("")}
          style={{ height: 26, padding: "0 10px", borderRadius: 13, border: "1px solid #cbd5e1", background: "#fff", fontSize: 11, fontWeight: 600, cursor: "pointer" }}>
          Clear ✕</button>}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 8 }}>
        {cards.map((c) => {
          const list = by(c.s), on = stage === c.s;
          return (
            <button key={c.s} type="button" title={c.hint} onClick={() => onStage(on ? "" : c.s)}
              style={{ textAlign: "left", cursor: "pointer", fontFamily: "inherit", borderRadius: 10, padding: "9px 11px",
                border: `1px solid ${on ? c.color : "#e2e8f0"}`, borderTop: `3px solid ${c.color}`,
                background: on ? "#f8fafc" : "#fff", boxShadow: on ? `0 0 0 2px ${c.color}22` : "none" }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: "#64748b", textTransform: "uppercase", letterSpacing: ".03em" }}>{c.icon} {c.label}</div>
              <div style={{ fontSize: 22, fontWeight: 800, color: c.color, lineHeight: 1.2 }}>{list.length}</div>
              {c.sub && <div style={{ fontSize: 10, color: "#94a3b8" }}>{c.sub(list)}</div>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
