// src/components/PostActivityApproval.tsx            [BTL-2026-12-10]
// Post-activity APPROVAL status, read from the existing CN workflow (no new table):
//   Checker "Send for RSM approval"  → CnStatus SentForRsmApproval  → "Approval pending (with RSM)"
//   RSM approves                      → RsmApproved (and every later CN step) → "Approved"
//   RSM rejects                       → RsmRejected → "Rejected"
//   figures submitted, not yet sent   → NotStarted / AccountsRejected → "Approval pending (not sent)"
//   no figures yet                    → "Not submitted"

/** Actual dates + at least one non-zero daily figure (Opening/Closing Stock, MTD Retail don't count). */
export function activityPostDone(a: any): boolean {
  if (!a?.actualStartDate || !a?.actualEndDate || !a?.dailyData) return false;
  try {
    const arr = JSON.parse(a.dailyData);
    return Array.isArray(arr) && arr.some((e: any) => e && typeof e === "object" && Object.entries(e).some(([k, v]) =>
      !["date", "openingstock", "closingstock", "retailmtd"].includes(k.toLowerCase()) &&
      (typeof v === "number" || typeof v === "string") && Number(v) > 0));
  } catch { return false; }
}

export type PaApproval = "Approved" | "Rejected" | "WithRsm" | "NotSent" | "NotSubmitted" | "Forfeited";
export type PaProposalApproval = "Approved" | "Rejected" | "Pending" | "NotSubmitted" | "Forfeited";

/** [BTL-2026-12-15] proposal post-activity complete: forfeited activities count as closed,
 *  but at least one non-forfeited activity must be done. */
export function proposalPostDone(p: any): boolean {
  const acts: any[] = p?.activities ?? [];
  return p?.status === "Approved" && acts.some((a) => !a.forfeited) && acts.every((a) => a.forfeited || activityPostDone(a));
}

const APPROVED_STAGES = new Set(["RsmApproved", "SentToAccounts", "CnProcessed", "CnPending", "CnCleared", "AccountsRevision"]);

/** One activity. `postDone` = actual dates + non-zero daily figures (same rule as the KPI cards). */
export function activityPaApproval(a: any, postDone: boolean): PaApproval {
  if (a?.forfeited) return "Forfeited";   // [BTL-2026-12-15]
  const cs = String(a?.cnStatus ?? "NotStarted");
  if (APPROVED_STAGES.has(cs)) return "Approved";
  if (cs === "RsmRejected") return "Rejected";
  if (cs === "SentForRsmApproval") return "WithRsm";
  return postDone ? "NotSent" : "NotSubmitted";
}

/** Whole proposal: Rejected if any activity rejected; Approved only when ALL are approved. */
export function proposalPaApproval(all: PaApproval[]): PaProposalApproval {
  if (all.length > 0 && all.every((x) => x === "Forfeited")) return "Forfeited";   // [BTL-2026-12-15]
  const list = all.filter((x) => x !== "Forfeited");
  if (list.length === 0) return "NotSubmitted";
  if (list.some((x) => x === "Rejected")) return "Rejected";
  if (list.every((x) => x === "Approved")) return "Approved";
  if (list.some((x) => x !== "NotSubmitted")) return "Pending";
  return "NotSubmitted";
}

export const PA_LABEL: Record<PaApproval | PaProposalApproval, string> = {
  Approved: "Approved", Rejected: "Rejected", Pending: "Approval pending",
  WithRsm: "Approval pending · with RSM", NotSent: "Approval pending · not sent to RSM",
  NotSubmitted: "Not submitted",
  Forfeited: "Forfeited",
};
const PA_STYLE: Record<PaApproval | PaProposalApproval, { bg: string; fg: string; icon: string }> = {
  Approved:     { bg: "#dcfce7", fg: "#166534", icon: "✓" },
  Rejected:     { bg: "#fee2e2", fg: "#991b1b", icon: "✕" },
  Pending:      { bg: "#fef3c7", fg: "#92400e", icon: "⏳" },
  WithRsm:      { bg: "#fef3c7", fg: "#92400e", icon: "⏳" },
  NotSent:      { bg: "#ffedd5", fg: "#c2410c", icon: "⏳" },
  NotSubmitted: { bg: "#f1f5f9", fg: "#64748b", icon: "—" },
  Forfeited:    { bg: "#e5e7eb", fg: "#374151", icon: "🚫" },
};

const fmt = (iso?: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`;
};

/** Tooltip text for one activity: who decided, when, and the note. */
export function paDetail(a: any): string {
  const by = a?.cnRsmDecidedByEmail, at = fmt(a?.cnRsmDecidedAt), note = (a?.cnRsmDecisionNote ?? "").trim();
  return [by && `by ${by}`, at && `on ${at}`, note && `— ${note}`].filter(Boolean).join(" ");
}

export function PaBadge({ status, title, small }: { status: PaApproval | PaProposalApproval; title?: string; small?: boolean }) {
  const s = PA_STYLE[status];
  return (
    <span title={title || PA_LABEL[status]}
      style={{ display: "inline-block", whiteSpace: "nowrap", borderRadius: 10, fontWeight: 700,
        fontSize: small ? 10 : 11, padding: small ? "1px 7px" : "2px 9px", background: s.bg, color: s.fg }}>
      {s.icon} {small ? PA_LABEL[status].split(" · ")[0] : PA_LABEL[status]}
    </span>
  );
}
