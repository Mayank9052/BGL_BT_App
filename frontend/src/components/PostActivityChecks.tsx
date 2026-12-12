// src/components/PostActivityChecks.tsx                [BTL-2026-12-12]
// • missing-details check for post-activity (same rules as ProposalsController.PostActivityMissing)
// • popup shown before saving when something is missing
// • "Actual Budget" input (actual expense incurred; may differ from the approved budget)

export interface MissingItem { activity: string; missing: string[]; }

const isPhoto = (t?: string | null) => !!t && (t.startsWith("image/") || t.startsWith("video/"));
const num = (v: unknown) => (typeof v === "number" ? v : Number(v)) || 0;
const sum = (entries: any[], keys: string[]) =>
  entries.reduce((s, e) => s + keys.reduce((t, k) => t + num(e?.[k]), 0), 0);
const hasFigures = (entries: any[]) => entries.some((e) => e && typeof e === "object" &&
  Object.entries(e).some(([k, v]) => k !== "date" && typeof v === "number" && v > 0));

/** null = post-activity not started (nothing entered yet) → not reported. */
export function missingFor(x: {
  start?: string | null; end?: string | null; photos: number; invoices: number;
  entries: any[]; actualBudget?: number | null;
}): string[] | null {
  const started = !!x.start || !!x.end || x.photos > 0 || x.invoices > 0 || hasFigures(x.entries) || (x.actualBudget ?? 0) > 0;
  if (!started) return null;
  const m: string[] = [];
  if (!x.start || !x.end) m.push("Actual start / end date");
  if (x.photos === 0) m.push("Activity photos");
  if (x.invoices === 0) m.push("Vendor invoice");
  if (sum(x.entries, ["inLms", "leadsPunched", "enquiryActual"]) === 0) m.push("Leads (Enquiry / In LMS)");
  if (sum(x.entries, ["retailActual", "retailMtdActivity"]) === 0) m.push("Retail");
  if (!((x.actualBudget ?? 0) > 0)) m.push("Actual budget (expense incurred)");
  return m;
}

/** From a saved activity (API response). */
export function missingFromActivity(a: any): string[] | null {
  let entries: any[] = [];
  try { const j = a?.dailyData ? JSON.parse(a.dailyData) : []; if (Array.isArray(j)) entries = j; } catch { /* bad JSON */ }
  const media: any[] = a?.mediaFiles ?? [];
  let photos = media.filter((m) => isPhoto(m.fileType)).length;
  let invoices = media.length - photos;
  if (a?.mediaFileUrl && !media.some((m) => m.fileUrl === a.mediaFileUrl)) {
    if (isPhoto(a.mediaFileType)) photos++; else invoices++;
  }
  return missingFor({ start: a?.actualStartDate, end: a?.actualEndDate, photos, invoices, entries, actualBudget: a?.actualBudget });
}

/** From the unsaved form state of a dashboard (dates, uploads, daily rows, budget box). */
export function missingFromForm(
  activities: { id: string; activityType: string; mediaFileUrl?: string | null; mediaFileType?: string | null }[],
  state: Record<string, { actualStartDate?: string; actualEndDate?: string; proofMedia?: any[]; invoiceMedia?: any[];
    dailyEntries?: any[]; mediaFileUrl?: string | null; mediaFileType?: string | null } | undefined>,
  budgets: Record<string, string>,
): MissingItem[] {
  const out: MissingItem[] = [];
  for (const a of activities) {
    const d = state[a.id];
    if (!d) continue;
    let photos = d.proofMedia?.length ?? 0, invoices = d.invoiceMedia?.length ?? 0;
    const legacyUrl = d.mediaFileUrl ?? a.mediaFileUrl, legacyType = d.mediaFileType ?? a.mediaFileType;
    if (legacyUrl && ![...(d.proofMedia ?? []), ...(d.invoiceMedia ?? [])].some((m: any) => m.fileUrl === legacyUrl)) {
      if (isPhoto(legacyType)) photos++; else invoices++;
    }
    const b = Number(budgets[a.id]);
    const miss = missingFor({ start: d.actualStartDate, end: d.actualEndDate, photos, invoices,
      entries: d.dailyEntries ?? [], actualBudget: Number.isFinite(b) ? b : null });
    if (miss && miss.length) out.push({ activity: a.activityType, missing: miss });
  }
  return out;
}

export const budgetsFrom = (activities: any[]): Record<string, string> =>
  Object.fromEntries((activities ?? []).map((a) => [a.id, a.actualBudget != null ? String(a.actualBudget) : ""]));

export const budgetPayload = (v: string | undefined): number | null => {
  if (v == null || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

const inr = (v: number) => "₹" + Math.round(v).toLocaleString("en-IN");

export function ActualBudgetInput({ value, onChange, approved, disabled }: {
  value: string; onChange: (v: string) => void; approved: number; disabled?: boolean;
}) {
  const n = Number(value);
  const diff = value.trim() !== "" && Number.isFinite(n) ? n - approved : null;
  return (
    <div>
      <label style={{ fontSize: 10, fontWeight: 700, color: "#374151", textTransform: "uppercase", letterSpacing: "0.04em", display: "block", marginBottom: 4 }}>
        Actual Budget (₹)
      </label>
      <input type="number" min={0} step="1" inputMode="numeric" value={value} disabled={disabled}
        placeholder={`Approved ${inr(approved)}`}
        onChange={(e) => onChange(e.target.value)}
        title="Actual expense incurred for this activity (can differ from the approved budget)"
        style={{ width: 150, border: "1px solid #bbf7d0", borderRadius: 6, padding: "6px 9px", fontSize: 12, outline: "none", background: "#fff" }} />
      <div style={{ fontSize: 10, color: "#6b7280", marginTop: 2 }}>
        Approved {inr(approved)}
        {diff != null && diff !== 0 && (
          <span style={{ marginLeft: 6, fontWeight: 700, color: diff > 0 ? "#b91c1c" : "#15803d" }}>
            {diff > 0 ? "▲ " : "▼ "}{inr(Math.abs(diff))}
          </span>)}
      </div>
    </div>
  );
}

export function MissingInfoModal({ items, saving, onBack, onSave }: {
  items: MissingItem[]; saving?: boolean; onBack: () => void; onSave: () => void;
}) {
  return (
    <div role="dialog" aria-modal="true"
      style={{ position: "fixed", inset: 0, background: "rgba(10,37,64,.55)", zIndex: 2000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div style={{ background: "#fff", borderRadius: 14, maxWidth: 520, width: "100%", boxShadow: "0 20px 50px rgba(0,0,0,.3)", overflow: "hidden" }}>
        <div style={{ background: "#b45309", color: "#fff", padding: "14px 18px", fontWeight: 800, fontSize: 15 }}>
          ⚠ Post-activity details missing
        </div>
        <div style={{ padding: "14px 18px", maxHeight: "60vh", overflowY: "auto" }}>
          <p style={{ margin: "0 0 10px", fontSize: 13, color: "#334155" }}>
            Please complete these before submitting. If you save now, the <strong>dealer, RSM, TSM, Commando</strong> and
            the <strong>Checker</strong> get an email listing what is missing (once a day).
          </p>
          {items.map((it) => (
            <div key={it.activity} style={{ border: "1px solid #fde68a", background: "#fffbeb", borderRadius: 8, padding: "8px 12px", marginBottom: 8 }}>
              <div style={{ fontWeight: 700, color: "#0a2540", fontSize: 13, marginBottom: 4 }}>{it.activity}</div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: "#991b1b" }}>
                {it.missing.map((m) => <li key={m}>{m}</li>)}
              </ul>
            </div>
          ))}
        </div>
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", padding: "12px 18px", borderTop: "1px solid #e2e8f0", flexWrap: "wrap" }}>
          <button type="button" onClick={onBack} disabled={saving}
            style={{ height: 36, padding: "0 16px", borderRadius: 8, border: "1px solid #0a2540", background: "#0a2540", color: "#fff", fontWeight: 700, cursor: "pointer" }}>
            ← Go back and complete
          </button>
          <button type="button" onClick={onSave} disabled={saving}
            style={{ height: 36, padding: "0 16px", borderRadius: 8, border: "1px solid #b45309", background: "#fff", color: "#b45309", fontWeight: 700, cursor: "pointer" }}>
            {saving ? "Saving…" : "Save anyway & notify"}
          </button>
        </div>
      </div>
    </div>
  );
}
