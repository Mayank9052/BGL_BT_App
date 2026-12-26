// src/components/BudgetUtilizationReport.tsx                    [BTL-2026-12-22]
// Month-wise budget utilisation, state-wise and dealer-wise, for APPROVED proposals.
// Per activity (all amounts are the BGauss share):
//   Approved Budget  = (Budget + Add-on) × BGauss %
//   Actual Utilized  = BGauss invoice amount (CN) → else Actual Budget entered on post-activity → else 0
//                      (forfeited activity → 0)
//   Forfeited Amt    = Approved Budget of forfeited activities
//   Total            = Approved − Actual Utilized   (red when actual is above approved)
import { useMemo, useState } from "react";
import * as XLSX from "xlsx";
import type { ProposalResponse } from "../services/proposalService";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const inr = (v: number) => (v < 0 ? "−₹" : "₹") + Math.abs(Math.round(v)).toLocaleString("en-IN");
const clean = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();

interface Agg { approved: number; actual: number; forfeited: number; activities: number; actualPending: number; }
interface Row extends Agg { month: string; year: string; state: string; dealer?: string; }
const zero = (): Agg => ({ approved: 0, actual: 0, forfeited: 0, activities: 0, actualPending: 0 });
const add = (t: Agg, s: Agg) => { t.approved += s.approved; t.actual += s.actual; t.forfeited += s.forfeited; t.activities += s.activities; t.actualPending += s.actualPending; };

export function activityBudget(a: any): Agg {
  const share = Number(a.bgaussShare) > 0 ? Number(a.bgaussShare) : 100;
  const approved = Math.round(((Number(a.budget) || 0) + (Number(a.additionalBudget) || 0)) * share / 100);
  if (a.forfeited) return { approved, actual: 0, forfeited: approved, activities: 1, actualPending: 0 };
  const inv = Number(a.cnInvoiceAmount) || 0;
  const ent = Number(a.actualBudget) || 0;
  const actual = inv > 0 ? inv : ent > 0 ? ent : 0;
  return { approved, actual, forfeited: 0, activities: 1, actualPending: actual > 0 ? 0 : 1 };
}

function build(proposals: ProposalResponse[], byDealer: boolean): Row[] {
  const map = new Map<string, Row>();
  for (const p of proposals) {
    if (p.status !== "Approved") continue;
    const month = clean(p.month), year = clean((p as any).year), state = clean(p.state) || "—";
    const dealer = byDealer ? clean(p.dealerName) : undefined;
    const key = [year, month, state, dealer ?? ""].join("|").toLowerCase();
    let r = map.get(key);
    if (!r) { r = { month, year, state, dealer, ...zero() }; map.set(key, r); }
    for (const a of p.activities ?? []) add(r, activityBudget(a));
  }
  return Array.from(map.values()).sort((x, y) =>
    (Number(y.year) || 0) - (Number(x.year) || 0)
    || MONTHS.indexOf(y.month) - MONTHS.indexOf(x.month)
    || x.state.localeCompare(y.state)
    || (x.dealer ?? "").localeCompare(y.dealer ?? ""));
}

export default function BudgetUtilizationReport({ proposals, filterLabel }: { proposals: ProposalResponse[]; filterLabel?: string }) {
  const [view, setView] = useState<"state" | "dealer">("state");
  const [q, setQ] = useState("");
  const stateRows  = useMemo(() => build(proposals, false), [proposals]);
  const dealerRows = useMemo(() => build(proposals, true),  [proposals]);
  const rows = useMemo(() => {
    const src = view === "state" ? stateRows : dealerRows;
    const t = q.trim().toLowerCase();
    return t ? src.filter((r) => `${r.month} ${r.year} ${r.state} ${r.dealer ?? ""}`.toLowerCase().includes(t)) : src;
  }, [view, stateRows, dealerRows, q]);

  // month groups with subtotals
  const groups = useMemo(() => {
    const g: { label: string; rows: Row[]; sub: Agg }[] = [];
    for (const r of rows) {
      const label = `${r.month} ${r.year}`.trim();
      let cur = g[g.length - 1];
      if (!cur || cur.label !== label) { cur = { label, rows: [], sub: zero() }; g.push(cur); }
      cur.rows.push(r); add(cur.sub, r);
    }
    return g;
  }, [rows]);
  const grand = useMemo(() => { const t = zero(); rows.forEach((r) => add(t, r)); return t; }, [rows]);

  const exportExcel = () => {
    const sheet = (src: Row[], withDealer: boolean) => XLSX.utils.json_to_sheet(src.map((r) => ({
      Month: r.month, Year: r.year, State: r.state, ...(withDealer ? { Dealer: r.dealer } : {}),
      Activities: r.activities, "Approved Budget": Math.round(r.approved), "Actual Utilized Amt": Math.round(r.actual),
      "Forfeited Amt": Math.round(r.forfeited), "Total (Approved − Actual)": Math.round(r.approved - r.actual),
      "Actual not entered (activities)": r.actualPending,
    })));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet(stateRows, false), "State-wise");
    XLSX.utils.book_append_sheet(wb, sheet(dealerRows, true), "Dealer-wise");
    const d = new Date();
    XLSX.writeFile(wb, `BTL_Budget_Utilization_${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}.xlsx`);
  };

  const th: React.CSSProperties = { padding: "9px 10px", background: "#0a2540", color: "#fff", fontSize: 11, fontWeight: 700, textAlign: "left", whiteSpace: "nowrap", position: "sticky", top: 0 };
  const thR: React.CSSProperties = { ...th, textAlign: "right" };
  const td: React.CSSProperties = { padding: "8px 10px", borderBottom: "1px solid #eef2f7", fontSize: 12.5, color: "#0f172a" };
  const tdR: React.CSSProperties = { ...td, textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" };
  const totalCell = (v: number, bold = false): React.CSSProperties => ({ ...tdR, fontWeight: bold ? 800 : 600, color: v < 0 ? "#dc2626" : "#15803d" });
  const cols = view === "dealer" ? 4 : 3;

  const Line = ({ a, label, kind }: { a: Agg; label: React.ReactNode; kind: "row" | "sub" | "grand" }) => {
    const bg = kind === "grand" ? "#0a2540" : kind === "sub" ? "#f1f5f9" : undefined;
    const color = kind === "grand" ? "#fff" : undefined;
    const fw = kind === "row" ? 400 : 800;
    const total = a.approved - a.actual;
    return (
      <>
        <td style={{ ...tdR, background: bg, color, fontWeight: fw }}>{a.activities}</td>
        <td style={{ ...tdR, background: bg, color, fontWeight: fw }}>{inr(a.approved)}</td>
        <td style={{ ...tdR, background: bg, color, fontWeight: fw }}>
          {inr(a.actual)}{kind === "row" && a.actualPending > 0 && <span title="activities with no invoice / actual budget yet" style={{ marginLeft: 6, fontSize: 10, color: "#b45309", fontWeight: 600 }}>({a.actualPending} pending)</span>}
        </td>
        <td style={{ ...tdR, background: bg, color: kind === "grand" ? "#fff" : a.forfeited > 0 ? "#475569" : "#cbd5e1", fontWeight: fw }}>{a.forfeited > 0 ? inr(a.forfeited) : "—"}</td>
        <td style={{ ...totalCell(total, kind !== "row"), background: bg, ...(kind === "grand" ? { color: total < 0 ? "#fca5a5" : "#86efac" } : {}) }}>{inr(total)}</td>
        {label}
      </>
    );
  };

  return (
    <section className="dash-section">
      <div className="dash-section-head" style={{ flexWrap: "wrap", gap: 10 }}>
        <h2 className="dash-section-title">
          Budget Utilization — Month-wise
          <span className="dash-count-chip">{rows.length}</span>
        </h2>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <div style={{ display: "inline-flex", border: "1px solid #cbd5e1", borderRadius: 8, overflow: "hidden" }}>
            {(["state", "dealer"] as const).map((v) => (
              <button key={v} type="button" onClick={() => setView(v)}
                style={{ padding: "7px 14px", fontSize: 12, fontWeight: 700, border: "none", cursor: "pointer",
                  background: view === v ? "#0a2540" : "#fff", color: view === v ? "#fff" : "#334155" }}>
                {v === "state" ? "State-wise" : "Dealer-wise"}
              </button>
            ))}
          </div>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search month, state, dealer…"
            style={{ height: 34, border: "1px solid #e2e8f0", borderRadius: 8, padding: "0 10px", fontSize: 12, width: 210 }} />
          <button type="button" onClick={exportExcel}
            style={{ background: "#15803d", color: "#fff", border: "none", borderRadius: 8, padding: "8px 14px", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>
            ⬇ Excel (both views)
          </button>
        </div>
      </div>
      <p style={{ fontSize: 11.5, color: "#64748b", margin: "0 0 10px" }}>
        Approved proposals only{filterLabel ? ` · ${filterLabel}` : ""}. Amounts are the BGauss share.
        Actual = BGauss invoice amount, else the Actual Budget entered on the post-activity. Forfeited activities count as ₹0 actual.
        Total = Approved − Actual (red = actual above approved).
      </p>

      {/* summary tiles */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10, marginBottom: 12 }}>
        {[
          { l: "Approved Budget", v: grand.approved, c: "#1e40af" },
          { l: "Actual Utilized", v: grand.actual, c: "#0f766e" },
          { l: "Forfeited Amt", v: grand.forfeited, c: "#475569" },
          { l: "Total (Approved − Actual)", v: grand.approved - grand.actual, c: grand.approved - grand.actual < 0 ? "#dc2626" : "#15803d" },
        ].map((t) => (
          <div key={t.l} style={{ background: "#fff", border: "1px solid #e2e8f0", borderTop: `4px solid ${t.c}`, borderRadius: 10, padding: "10px 12px" }}>
            <div style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: "0.04em", textTransform: "uppercase", color: "#475569" }}>{t.l}</div>
            <div style={{ fontSize: 22, fontWeight: 800, color: t.c, marginTop: 2 }}>{inr(t.v)}</div>
          </div>
        ))}
      </div>

      <div style={{ overflow: "auto", maxHeight: 560, border: "1px solid #e2e8f0", borderRadius: 10 }}>
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: view === "dealer" ? 980 : 820 }}>
          <thead>
            <tr>
              <th style={th}>Month</th>
              <th style={th}>State</th>
              {view === "dealer" && <th style={th}>Dealer</th>}
              <th style={thR}>Activities</th>
              <th style={thR}>Approved Budget</th>
              <th style={thR}>Actual Utilized Amt</th>
              <th style={thR}>Forfeited Amt</th>
              <th style={thR}>Total (Approved − Actual)</th>
            </tr>
          </thead>
          <tbody>
            {groups.length === 0 && (
              <tr><td colSpan={cols + 5} style={{ ...td, textAlign: "center", color: "#94a3b8", padding: 20 }}>No approved proposals for the selected filters.</td></tr>
            )}
            {groups.map((g) => (
              <FragmentRows key={g.label}>
                {g.rows.map((r, i) => (
                  <tr key={`${g.label}-${r.state}-${r.dealer ?? ""}-${i}`}>
                    <td style={{ ...td, color: i === 0 ? "#0f172a" : "#94a3b8", fontWeight: i === 0 ? 700 : 400, whiteSpace: "nowrap" }}>{i === 0 ? g.label : ""}</td>
                    <td style={td}>{r.state}</td>
                    {view === "dealer" && <td style={{ ...td, fontWeight: 600 }}>{r.dealer}</td>}
                    <Line a={r} label={null} kind="row" />
                  </tr>
                ))}
                <tr>
                  <td colSpan={view === "dealer" ? 3 : 2} style={{ ...td, background: "#f1f5f9", fontWeight: 800 }}>{g.label} — subtotal</td>
                  <Line a={g.sub} label={null} kind="sub" />
                </tr>
              </FragmentRows>
            ))}
          </tbody>
          {groups.length > 0 && (
            <tfoot>
              <tr>
                <td colSpan={view === "dealer" ? 3 : 2} style={{ ...td, background: "#0a2540", color: "#fff", fontWeight: 800 }}>GRAND TOTAL</td>
                <Line a={grand} label={null} kind="grand" />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </section>
  );
}

function FragmentRows({ children }: { children: React.ReactNode }) { return <>{children}</>; }
