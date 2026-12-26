// src/components/MultiSelectFilter.tsx                       [BTL-2026-12-15]
// Checkbox dropdown for the dashboard filter bars (Dealer / RSM / TSM / Commando).
// Empty selection = "All". Search box, Select all (shown items) and Clear inside.
import { useEffect, useMemo, useRef, useState } from "react";

export interface MsOption { value: string; label?: string; count?: number; }

export default function MultiSelectFilter({ label, allLabel, options, selected, onChange, width = 190 }: {
  label: string;               // "Dealer"
  allLabel?: string;           // "All Dealers"
  options: MsOption[];
  selected: string[];
  onChange: (v: string[]) => void;
  width?: number;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);

  const sel = useMemo(() => new Set(selected), [selected]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? options.filter((o) => (o.label ?? o.value).toLowerCase().includes(t)) : options;
  }, [options, q]);

  const toggle = (v: string) => onChange(sel.has(v) ? selected.filter((x) => x !== v) : [...selected, v]);
  const nameOf = (v: string) => options.find((o) => o.value === v)?.label ?? v;
  const text = selected.length === 0 ? (allLabel ?? `All ${label}s`)
    : selected.length === 1 ? nameOf(selected[0]) : `${label}: ${selected.length} selected`;

  return (
    <div ref={ref} style={{ position: "relative", flex: `0 1 ${width}px`, minWidth: 140 }}>
      <button type="button" className="dash-filter-select" onClick={() => setOpen((o) => !o)}
        title={selected.length > 1 ? selected.map(nameOf).join(", ") : text}
        style={{ width: "100%", display: "flex", alignItems: "center", gap: 6, textAlign: "left", cursor: "pointer",
          borderColor: selected.length ? "#2563eb" : undefined, background: selected.length ? "#eff6ff" : undefined }}>
        <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
          fontWeight: selected.length ? 600 : undefined, color: selected.length ? "#1e40af" : undefined }}>{text}</span>
        {selected.length > 0 && (
          <span role="button" aria-label={`Clear ${label}`} onClick={(e) => { e.stopPropagation(); onChange([]); }}
            style={{ color: "#64748b", fontSize: 13, padding: "0 2px" }}>✕</span>
        )}
        <span style={{ fontSize: 10, color: "#64748b" }}>▼</span>
      </button>

      {open && (
        <div style={{ position: "absolute", top: "calc(100% + 4px)", left: 0, zIndex: 60, width: Math.max(width, 280),
          maxWidth: "90vw", background: "#fff", border: "1px solid #e2e8f0", borderRadius: 10,
          boxShadow: "0 12px 30px rgba(15,23,42,0.18)", padding: 8 }}>
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${label.toLowerCase()}…`}
            style={{ width: "100%", boxSizing: "border-box", border: "1px solid #e2e8f0", borderRadius: 7,
              padding: "7px 10px", fontSize: 13, outline: "none", marginBottom: 6 }} />
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "0 4px 6px",
            fontSize: 12, borderBottom: "1px solid #f1f5f9", marginBottom: 4 }}>
            <button type="button" onClick={() => onChange(Array.from(new Set([...selected, ...shown.map((o) => o.value)])))}
              disabled={shown.length === 0}
              style={{ background: "none", border: "none", color: "#2563eb", fontWeight: 600, cursor: "pointer", padding: 0 }}>
              Select all{q ? " shown" : ""}</button>
            <span style={{ color: "#94a3b8" }}>{selected.length} of {options.length}</span>
            <button type="button" onClick={() => onChange([])} disabled={selected.length === 0}
              style={{ background: "none", border: "none", color: selected.length ? "#dc2626" : "#cbd5e1",
                fontWeight: 600, cursor: selected.length ? "pointer" : "default", padding: 0 }}>Clear</button>
          </div>
          <div style={{ maxHeight: 280, overflowY: "auto" }}>
            {shown.length === 0 && <div style={{ padding: 12, color: "#94a3b8", fontSize: 13, textAlign: "center" }}>No match</div>}
            {shown.map((o) => (
              <label key={o.value} style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 6px",
                borderRadius: 6, cursor: "pointer", fontSize: 13, background: sel.has(o.value) ? "#eff6ff" : undefined }}>
                <input type="checkbox" checked={sel.has(o.value)} onChange={() => toggle(o.value)}
                  style={{ width: 15, height: 15, accentColor: "#2563eb", flexShrink: 0 }} />
                <span style={{ flex: 1, minWidth: 0, color: "#0f172a" }}>{o.label ?? o.value}</span>
                {o.count != null && <span style={{ fontSize: 11, color: "#64748b", background: "#f1f5f9",
                  borderRadius: 10, padding: "1px 7px" }}>{o.count}</span>}
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
