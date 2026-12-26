// src/pages/AnalyticsDashboard.tsx
// Full analytics dashboard — region/state/activity/budget/lead/daily data insights
// [BTL-2026-10-28] Every table: sortable headers (click ▲ → ▼ → off) + pagination (10/25/50/100).
//                  Totals / Avg rows always cover ALL filtered rows, not just the visible page.
// [BTL-2026-10-31] Daily Activity Report + PPT / PDF / Excel now FOLLOW the header Year / Month filter
//                  (e.g. 2026 + September → 01.09.2026 – 30.09.2026). From–To can still be changed by hand.
import { useState, useMemo, useEffect } from "react";
import { useMsal } from "@azure/msal-react";
import { fetchProposals, type ProposalResponse } from "../services/proposalService";
import { useAuthStore } from "../store/authStore";
import DownloadReportButton from "../components/DownloadReportButton";
import type { ExportColumn } from "../utils/exportReport";
import { fetchLeadReport, type LeadReportApiRow } from "../services/leadReportService";
import "./AnalyticsDashboard.css";
import { API_BASE_URL } from "../authConfig";   // [BTL-2026-10-27b] same media base as Approver / Staff dashboards
import { fetchDealerStatus, buildInactiveMatcher } from "../services/dealerStatusService";   // [BTL-2026-10-26c]
// [BTL-2026-10-26] multi-select filters + custom date range + Daily PPT
import MultiSelectDropdown from "../components/MultiSelectDropdown";
import { buildDailyReportPpt } from "../utils/dailyReportPpt";
import { buildDailyReportPdf } from "../utils/dailyReportPdf";       // [BTL-2026-10-26b]
import { buildDailyReportExcel } from "../utils/dailyReportExcel";   // [BTL-2026-10-26b]
import { useSortPage, SortTh, Pager, type SortGetter } from "../components/TableTools";   // [BTL-2026-10-28]

// ─── Helpers ──────────────────────────────────────────────────────────────────
const inr = (v: number) => "₹" + Math.round(v).toLocaleString("en-IN");
const inrL = (v: number) => {
  if (v >= 1_00_00_000) return `₹${(v / 1_00_00_000).toFixed(1)}Cr`;
  if (v >= 1_00_000)    return `₹${(v / 1_00_000).toFixed(1)}L`;
  if (v >= 1_000)       return `₹${(v / 1_000).toFixed(0)}K`;
  return `₹${Math.round(v)}`;
};
void inr;
const pct = (a: number, b: number) => b > 0 ? Math.round((a / b) * 100) : 0;
const clamp = (v: number, max = 100) => Math.min(v, max);

const MONTHS = ["January","February","March","April","May","June",
                "July","August","September","October","November","December"];
const MONTH_SHORT = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const CURRENT_YEAR = new Date().getFullYear();

// [BTL-2026-10-28] sort getters that just read a field of the row
function byKeys<T>(keys: string[]): Record<string, SortGetter<T>> {
  return Object.fromEntries(keys.map((k) => [k, (r: T) => (r as any)[k] as string | number | null])) as Record<string, SortGetter<T>>;
}
const EMPTY_ENTRIES: never[] = [];

// ─── Bar component ────────────────────────────────────────────────────────────
const Bar = ({ value, max, color, height = 8 }: { value: number; max: number; color: string; height?: number }) => (
  <div style={{ background:"#f1f5f9", borderRadius:99, height, overflow:"hidden", flex:1 }}>
    <div style={{ background:color, height:"100%", width:`${clamp(pct(value,max))}%`,
      borderRadius:99, transition:"width 0.6s cubic-bezier(.4,0,.2,1)" }}/>
  </div>
);

const dailySummaryExportColumns: ExportColumn[] = [
  { header: "Sr.No", key: "sr" },
  { header: "Dealer", key: "dealer" },
  { header: "Activity Type", key: "activityType" },
  { header: "Location", key: "location" },
  { header: "State", key: "state" },
  { header: "Setup Count", key: "setupCount" },
  { header: "Enquiry Planned", key: "enquiryPlanned" },
  { header: "Enquiry Actual", key: "enquiryActual" },
  { header: "Enquiry Per Canopy", key: "perCanopy" },
  { header: "Hot", key: "hot" },
  { header: "Test Rides Planned", key: "trPlanned" },
  { header: "Test Rides Actual", key: "trActual" },
  { header: "Test Rides Per Canopy", key: "trPerCanopy" },
  { header: "Booking Today", key: "bookToday" },
  { header: "Booking In Hand", key: "bookInHand" },
  { header: "Retail Today", key: "retailToday" },
  { header: "MTD Retail (Activity)", key: "retailMtdAct" },
  { header: "Retail MTD", key: "retailMtd" },
  { header: "Retail Rate/Canopy", key: "retailRatePerCanopy" },
  { header: "Activity Day", key: "activityDay" },
  { header: "Closing Stock", key: "closingStock" },
  { header: "LMS Leads", key: "leads" },
  { header: "LMS Punched", key: "punched" },
  { header: "LMS Gap", key: "gap" },
  { header: "Conv%", key: "convPct" },
];

const dealerDailyExportColumns: ExportColumn[] = [
  { header: "Date", key: "date" },
  { header: "Opening Stock", key: "openingStock" },
  { header: "Canopy", key: "setupCount" },
  { header: "Enquiry Planned", key: "enquiryPlanned" },
  { header: "Enquiry Actual", key: "enquiryActual" },
  { header: "Walk in", key: "walkIn" },
  { header: "In LMS", key: "inLms" },
  { header: "Gap", key: "enquiryGap" },
  { header: "Hot", key: "enquiryHot" },
  { header: "Revised Hot", key: "revisedHot" },
  { header: "TD Planned", key: "testDrivePlanned" },
  { header: "TD Actual", key: "testDriveActual" },
  { header: "Booking Today", key: "bookingActual" },
  { header: "Booking In Hand", key: "bookingInHand" },
  { header: "Retail", key: "retailMtdActivity" },
  { header: "MTD Retail", key: "retailMtd" },
];

const leadReportExportColumns: ExportColumn[] = [
  { header: "State", key: "state" },
  { header: "Leads Month Target", key: "leadsMonthTarget" },
  { header: "Leads MTD Target", key: "leadsMtdTarget" },
  { header: "Walkin Target", key: "walkinTarget" },
  { header: "Walkin MTD Target", key: "walkinMtdT" },
  { header: "Walkin MTD Ach", key: "walkinMtdA" },
  { header: "BTL Target", key: "btlTarget" },
  { header: "BTL MTD Target", key: "btlMtdT" },
  { header: "BTL MTD Ach", key: "btlMtdA" },
  { header: "Referral Target", key: "referralTarget" },
  { header: "Referral MTD Target", key: "referralMtdT" },
  { header: "Referral MTD Ach", key: "referralMtdA" },
  { header: "ATL Target", key: "atlTarget" },
  { header: "ATL MTD Target", key: "atlMtdT" },
  { header: "ATL MTD Ach", key: "atlMtdA" },
  { header: "Digital Target", key: "digitalTarget" },
  { header: "Digital MTD Target", key: "digitalMtdT" },
  { header: "Digital MTD Ach", key: "digitalMtdA" },
  { header: "Total Leads Received", key: "totalReceived" },
  { header: "Leads Variance", key: "variance" },
  { header: "Leads Ach%", key: "achPct" },
  { header: "Leads Ach% MTD", key: "achPctMtd" },
  { header: "Retail Target", key: "retailTarget" },
  { header: "MTD Retail Target", key: "mtdRetailTarget" },
  { header: "MTD Retail Achieved", key: "mtdRetailAchieved" },
  { header: "MTD Retail Ach%", key: "mtdRetailAchPct" },
  { header: "Retails/Enquiries%", key: "retailEnqPct" },
];

// ─── Mini sparkline ────────────────────────────────────────────────────────────
const Sparkline = ({ data, color }: { data: number[]; color: string }) => {
  if (!data.length) return null;
  const max = Math.max(...data, 1);
  const w = 80, h = 28, pad = 2;
  const pts = data.map((v, i) => {
    const x = pad + (i / Math.max(data.length - 1, 1)) * (w - pad * 2);
    const y = h - pad - ((v / max) * (h - pad * 2));
    return `${x},${y}`;
  }).join(" ");
  return (
    <svg width={w} height={h} style={{ display:"block" }}>
      <polyline points={pts} fill="none" stroke={color} strokeWidth="2"
        strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
};

// ─── KPI Card ──────────────────────────────────────────────────────────────────
const KPI = ({ label, value, sub, color, trend, spark, onClick, active }: {
  label: string; value: string; sub?: string; color: string;
  trend?: { val: number; label: string }; spark?: number[];
  onClick?: () => void; active?: boolean;
}) => (
  <div
    className={`an-kpi${onClick ? " an-kpi--clickable" : ""}${active ? " an-kpi--active" : ""}`}
    onClick={onClick}
    style={{ borderTop:`3px solid ${color}`, outline: active ? `2px solid ${color}` : "none" }}
    title={onClick ? `Filter by ${label}` : undefined}
  >
    <div className="an-kpi-top">
      <div>
        <div className="an-kpi-label">{label}</div>
        <div className="an-kpi-value" style={{ color }}>{value}</div>
        {sub && <div className="an-kpi-sub">{sub}</div>}
      </div>
      {spark && <Sparkline data={spark} color={color}/>}
    </div>
    {trend && (
      <div className="an-kpi-trend" style={{ color: trend.val >= 0 ? "#16a34a" : "#dc2626" }}>
        {trend.val >= 0 ? "▲" : "▼"} {Math.abs(trend.val)}% {trend.label}
      </div>
    )}
    <div className="an-kpi-bar" style={{ background:`${color}22` }}>
      <div style={{ background:color, height:"3px", width:"60%", borderRadius:2 }}/>
    </div>
  </div>
);

// ─── Section Card ──────────────────────────────────────────────────────────────
const Section = ({ title, subtitle, children, action }: {
  title: string; subtitle?: string; children: React.ReactNode; action?: React.ReactNode;
}) => (
  <div className="an-card">
    <div className="an-card-head">
      <div>
        <div className="an-card-title">{title}</div>
        {subtitle && <div className="an-card-sub">{subtitle}</div>}
      </div>
      {action && <div>{action}</div>}
    </div>
    {children}
  </div>
);

// ─── Types ─────────────────────────────────────────────────────────────────────
// type DailyEntry = {
//   date: string; enquiryPlanned: number; enquiryActual: number;
//   testDrivePlanned: number; testDriveActual: number;
//   bookingActual: number; retailActual: number; leadsPunched: number;
// };
// ─── Daily entry / media types (same shape ApproverDashboard writes) ────────
interface DailyEntry {
  date: string; setupCount?: number; openingStock?: number;
  enquiryPlanned: number; enquiryActual: number; enquiryHot?: number; revisedHot?: number;
  walkIn?: number; inLms?: number; enquiryGap?: number;
  testDrivePlanned: number; testDriveActual: number; testDrivePerCanopy?: number;
  bookingActual: number; bookingInHand?: number;
  retailActual: number; retailMtdActivity?: number; closingStock?: number;
  retailMtd?: number; retailRatePerCanopy?: number;
  lmsLeads?: number;
  leadsPunched: number;
}
interface ProofMedia {
  id: string; fileUrl: string; fileName: string; fileType: string | null;
  capturedAt: string; latitude?: number | null; longitude?: number | null;
}
// [BTL-2026-10-27b] media URLs — same API base as the other dashboards; handles "\\", missing "/", spaces
const API_BASE = String(API_BASE_URL || import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");
const cleanMediaPath = (url: string) => {
  let p = url.trim().replace(/\\/g, "/").replace(/^~\//, "/");
  if (!p.startsWith("/")) p = `/${p}`;
  return /%[0-9a-f]{2}/i.test(p) ? p : encodeURI(p);
};
const resolveMediaUrl = (url: string | null | undefined): string => {
  if (!url) return "";
  if (/^(https?:|data:|blob:)/i.test(url)) return url;
  return `${API_BASE}${cleanMediaPath(url)}`;
};
// Tried in order when a thumbnail fails to load
const mediaUrlCandidates = (url: string | null | undefined): string[] => {
  if (!url) return [];
  if (/^(https?:|data:|blob:)/i.test(url)) return [url];
  const p = cleanMediaPath(url);
  const list = [`${API_BASE}${p}`, `${window.location.origin}${p}`];
  if (!/\/uploads\//i.test(p)) list.push(`${API_BASE}/uploads${p}`);
  return Array.from(new Set(list));
};
const mediaIconFor = (t: string | null) =>
  !t ? "📎" : t.startsWith("image/") ? "🖼" : t.includes("pdf") ? "📄" : t.startsWith("video/") ? "🎬" : "📎";
const isImageType = (t: string | null) => !!t?.startsWith("image/");
const isVideoType = (t: string | null) => !!t?.startsWith("video/");

// ── [BTL-2026-10-27b] thumbnail (falls back through URL candidates, then an icon) ──
function MediaThumb({ m, size = 30, onClick }: { m: ProofMedia; size?: number; onClick: () => void }) {
  const urls = useMemo(() => mediaUrlCandidates(m.fileUrl), [m.fileUrl]);
  const [i, setI] = useState(0);
  const img = isImageType(m.fileType) && i < urls.length;
  return (
    <button type="button" className="an-thumb" style={{ width: size, height: size }} onClick={onClick}
      title={`${m.fileName} · ${new Date(m.capturedAt).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true })} — click to view`}>
      {img
        ? <img src={urls[i]} alt="" loading="lazy" onError={() => setI((x) => x + 1)}/>
        : <span className="an-thumb-icon">{isVideoType(m.fileType) ? "🎬" : isImageType(m.fileType) ? "🖼" : mediaIconFor(m.fileType)}</span>}
    </button>
  );
}

// ── [BTL-2026-10-27b] gallery: every photo / video / file viewable, ◀ ▶, keyboard, counter ──
function MediaGallery({ items, index, title, onClose }: { items: ProofMedia[]; index: number; title: string; onClose: () => void }) {
  const [i, setI] = useState(Math.min(Math.max(index, 0), Math.max(items.length - 1, 0)));
  const [u, setU] = useState(0);
  const m = items[i];
  const urls = useMemo(() => (m ? mediaUrlCandidates(m.fileUrl) : []), [m]);
  useEffect(() => { setU(0); }, [i]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") setI((x) => (x + 1) % items.length);
      else if (e.key === "ArrowLeft") setI((x) => (x - 1 + items.length) % items.length);
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [items.length, onClose]);
  if (!m) return null;
  const url = urls[Math.min(u, urls.length - 1)] ?? "";
  const failed = u >= urls.length;
  const when = new Date(m.capturedAt).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });
  return (
    <div className="an-gal" onClick={onClose}>
      <div className="an-gal-box" onClick={(e) => e.stopPropagation()}>
        <div className="an-gal-head">
          <div className="an-gal-title">{title}<span>{i + 1} / {items.length}</span></div>
          <div className="an-gal-meta">
            🕐 {when}
            {m.latitude != null && m.longitude != null
              ? <a href={`https://maps.google.com/?q=${m.latitude},${m.longitude}`} target="_blank" rel="noreferrer">📍 GPS {m.latitude.toFixed(5)}, {m.longitude.toFixed(5)}</a>
              : <span className="an-gal-nogps">No GPS</span>}
            <a href={url} target="_blank" rel="noreferrer">Open ↗</a>
            <a href={url} download={m.fileName}>⬇ Download</a>
          </div>
          <button type="button" className="an-gal-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="an-gal-stage">
          {items.length > 1 && <button type="button" className="an-gal-nav an-gal-prev" aria-label="Previous"
            onClick={() => setI((x) => (x - 1 + items.length) % items.length)}>‹</button>}
          {isImageType(m.fileType) && !failed
            ? <img key={url} src={url} alt={m.fileName} onError={() => setU((x) => x + 1)}/>
            : isVideoType(m.fileType)
              ? <video key={url} src={url} controls autoPlay/>
              : <div className="an-gal-file">
                  <div style={{ fontSize: 48 }}>{isImageType(m.fileType) ? "🖼" : mediaIconFor(m.fileType)}</div>
                  <div className="an-gal-fname">{m.fileName}</div>
                  <div style={{ fontSize: 12, color: "#94a3b8", marginBottom: 12 }}>
                    {isImageType(m.fileType) ? "This image format can't be previewed in the browser." : "Preview not available."}</div>
                  <a href={resolveMediaUrl(m.fileUrl)} target="_blank" rel="noreferrer">Open / Download ↗</a>
                </div>}
          {items.length > 1 && <button type="button" className="an-gal-nav an-gal-next" aria-label="Next"
            onClick={() => setI((x) => (x + 1) % items.length)}>›</button>}
        </div>
        <div className="an-gal-name">{m.fileName}</div>
        {items.length > 1 && (
          <div className="an-gal-strip">
            {items.map((x, k) => (
              <div key={x.id} className={`an-gal-strip-item${k === i ? " is-active" : ""}`}>
                <MediaThumb m={x} size={52} onClick={() => setI(k)}/>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

interface StateRow { state:string; proposals:number; budget:number; approved:number; lead:number; retail:number; cac:number; }
interface ActivityRow { name:string; count:number; budget:number; lead:number; retail:number; atl:number; btl:number; }
interface MonthRow { month:string; proposals:number; budget:number; lead:number; retail:number; }

interface DailySummaryRow {
  sr: number; dealer: string; location: string; state: string;
  zone: string; bgMember: string; canopy: number; setupCount: number,
  enquiryPlanned: number; enquiryActual: number; perCanopy: number; hot: number;
  trPlanned: number; trActual: number; trPerCanopy: number;
  bookToday: number; bookInHand: number;
  retailToday: number; retailMtdAct: number; retailMtd: number; retailRatePerCanopy: number;
  activityDay: number; closingStock: number;
  leads: number; punched: number; gap: number; convPct: number;
  proposalId: string; activityId: string; activityType: string;
  postDone: boolean;   // [BTL-2026-12-08] same rule as Approver page: actual dates + non-zero daily figures
  dailyEntries: DailyEntry[]; media: ProofMedia[];
  allEntries: DailyEntry[]; allMedia: ProofMedia[];   // [BTL-2026-10-26] unfiltered — PPT needs MTD
}

interface LeadReportRow {
  state: string;
  // Per-channel: Target (month), MTD Target, MTD Achieved
  walkinTarget: number; walkinMtdT: number; walkinMtdA: number;
  btlTarget: number; btlMtdT: number; btlMtdA: number;
  referralTarget: number; referralMtdT: number; referralMtdA: number;
  atlTarget: number; atlMtdT: number; atlMtdA: number;
  digitalTarget: number; digitalMtdT: number; digitalMtdA: number;
  // Rollups
  leadsMonthTarget: number;   // sum of 5 channel Targets
  leadsMtdTarget: number;     // sum of 5 channel MTD Targets
  totalReceived: number;      // sum of 5 channel MTD Ach.
  variance: number;           // totalReceived - leadsMonthTarget
  achPct: number;             // totalReceived / leadsMonthTarget * 100
  achPctMtd: number;          // totalReceived / leadsMtdTarget * 100
  // Retail
  retailTarget: number;       // manual open field
  mtdRetailTarget: number;    // pro-rated till-date target
  mtdRetailAchieved: number;  // actual achieved to date (from BTL data)
  mtdRetailAchPct: number;    // mtdRetailAchieved / mtdRetailTarget * 100
  retailEnqPct: number;       // mtdRetailAchieved / totalReceived * 100
}

// ═══════════════════════════════════════════════════════════════════════════════
export default function AnalyticsDashboard() {
  const { instance } = useMsal();
  const { user } = useAuthStore();
  const isAdmin = user?.role === "Admin" || user?.role === "Manager";
  const currentUserEmail = user?.email?.toLowerCase() ?? "";

  const [proposals, setProposals] = useState<ProposalResponse[]>([]);
  const [loading,   setLoading]   = useState(true);
  const [error,     setError]     = useState<string|null>(null);
  // ── [BTL-2026-10-26c] header filters: multi-select (empty = All); Month & Year default to the current month ──
  const [yearSel,   setYearSel]   = useState<string[]>([String(CURRENT_YEAR)]);
  const [monthSel,  setMonthSel]  = useState<string[]>([MONTHS[new Date().getMonth()]]);
  const [statusSel, setStatusSel] = useState<string[]>([]);
  const [dealerStatusSel, setDealerStatusSel] = useState<string[]>([]);
  const [isDealerInactive, setIsDealerInactive] =
    useState<(code?: string | null, name?: string | null) => boolean>(() => () => false);
  useEffect(() => {
    fetchDealerStatus(instance).then((rows) => setIsDealerInactive(() => buildInactiveMatcher(rows))).catch(() => {});
  }, [instance]);
  // single-value views kept for the KPI cards / month bars (one selected = that value, else "All")
  const one = (a: string[]) => (a.length === 1 ? a[0] : "All");
  const yearFilter = one(yearSel), monthFilter = one(monthSel), statusFilter = one(statusSel);
  const setMonthFilter  = (v: string) => setMonthSel(v === "All" ? [] : [v]);
  const setStatusFilter = (v: string) => setStatusSel(v === "All" ? [] : [v]);
  const [activeTab,   setActiveTab]   = useState<"overview"|"region"|"activity"|"daily"|"budget"|"daily-activity"|"lead-report">("overview");
  const [activeKpi,    setActiveKpi]    = useState<string|null>(null);
  const [stateFilter,  setStateFilter]  = useState<string|null>(null);
  const [actFilter,    setActFilter]    = useState<string|null>(null);
  const [rsmFilter,    setRsmFilter]    = useState<string|null>(null);
  const [dealerFilter, setDealerFilter] = useState<string|null>(null);
  const [selectedDealerDaily, setSelectedDealerDaily] = useState<DailySummaryRow|null>(null);
  const [reportSubTab, setReportSubTab] = useState<"summary"|"dealer-daily">("summary");
  const [dailySearch, setDailySearch] = useState("");
  // ── [BTL-2026-10-26] Daily Activity Report filters: multi-select (empty = All) + custom date range ──
  const [dailyStateSel,   setDailyStateSel]   = useState<string[]>([]);
  const [dailyDealerSel,  setDailyDealerSel]  = useState<string[]>([]);
  const [dailyActTypeSel, setDailyActTypeSel] = useState<string[]>([]);
  const [dailyFrom,       setDailyFrom]       = useState(() => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth()+1).padStart(2,"0")}-01`; });   // yyyy-MM-dd, "" = no lower bound
  const [dailyTo,         setDailyTo]         = useState(() => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth()+1).padStart(2,"0")}-${String(t.getDate()).padStart(2,"0")}`; });   // yyyy-MM-dd, "" = no upper bound
  const [pptBusy,         setPptBusy]         = useState<string | null>(null);
  const dailyRangeActive = !!(dailyFrom || dailyTo);
  const toLocalIso = (s: string) => {
    const d = new Date(s);
    if (isNaN(d.getTime())) return (s || "").slice(0, 10);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  };
  // [BTL-2026-12-10] "till today": today's entries count, future-dated rows (tomorrow onwards) never show
  const todayLocalIso = () => toLocalIso(new Date().toISOString());
  const notFuture = (iso: string) => (iso || "").slice(0, 10) <= todayLocalIso();
  const inDailyRange = (iso: string) => {
    const d = (iso || "").slice(0, 10);
    const lo = dailyFrom && dailyTo && dailyFrom > dailyTo ? dailyTo : dailyFrom;
    const hi = dailyFrom && dailyTo && dailyFrom > dailyTo ? dailyFrom : dailyTo;
    return (!lo || d >= lo) && (!hi || d <= hi);
  };
  // ── [BTL-2026-10-31] keep the Daily Activity From–To in step with the header Year / Month ──
  //    one month  → 1st … last day of that month (today if it is the running month)
  //    many months→ 1st of the earliest … last day of the latest selected month
  //    no month   → the whole selected year(s);  nothing selected → no date limit
  useEffect(() => {
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
    const today = new Date();
    const yrs = yearSel.map(Number).filter(Boolean);
    const mIdx = monthSel.map(m => MONTHS.indexOf(m)).filter(i => i >= 0);
    if (!yrs.length && !mIdx.length) { setDailyFrom(""); setDailyTo(""); return; }
    const yMin = yrs.length ? Math.min(...yrs) : today.getFullYear();
    const yMax = yrs.length ? Math.max(...yrs) : today.getFullYear();
    const from = new Date(yMin, mIdx.length ? Math.min(...mIdx) : 0, 1);
    let to     = new Date(yMax, mIdx.length ? Math.max(...mIdx) + 1 : 12, 0);
    if (to > today && from <= today) to = today;   // running month → up to today
    setDailyFrom(iso(from));
    setDailyTo(iso(to));
  }, [monthSel, yearSel]);
  const dailyRowMatches = useMemo(() => (row: DailySummaryRow) => {
    if (dailyStateSel.length   && !dailyStateSel.includes(row.state))         return false;
    if (dailyDealerSel.length  && !dailyDealerSel.includes(row.dealer))       return false;
    if (dailyActTypeSel.length && !dailyActTypeSel.includes(row.activityType)) return false;
    if (dailySearch) {
      const q = dailySearch.toLowerCase();
      return (row.dealer+row.location+row.state+row.bgMember).toLowerCase().includes(q);
    }
    return true;
  }, [dailyStateSel, dailyDealerSel, dailyActTypeSel, dailySearch]);
  const [anGallery, setAnGallery] = useState<{ items: ProofMedia[]; index: number; title: string } | null>(null);   // [BTL-2026-10-27b]
  // ── Hooks must stay ABOVE the early loading / error returns (Rules of Hooks) ──
  const [manualRetailTargets, setManualRetailTargets] = useState<Record<string,string>>({});
  const [lmsLeadReport,        setLmsLeadReport]        = useState<LeadReportApiRow[]|null>(null);
  const [lmsLeadReportLoading, setLmsLeadReportLoading] = useState(false);
  const [lmsLeadReportError,   setLmsLeadReportError]   = useState<string|null>(null);
  const toggleKpi = (key: string, filter: () => void, reset: () => void) => {
    if (activeKpi === key) { setActiveKpi(null); reset(); }
    else { setActiveKpi(key); filter(); }
  };
  const toggleFilter = <T extends string>(
    current: T | null, value: T, setter: (v: T | null) => void
  ) => setter(current === value ? null : value);

  useEffect(() => {
    fetchProposals(instance)
      .then(data => {
        // Role-based filter: Admin/Manager sees ALL proposals;
        // RSM/other users see only proposals they submitted
        if (isAdmin) {
          setProposals(data);
        } else {
          setProposals(data.filter(p =>
            (p.submittedBy ?? "").toLowerCase() === currentUserEmail ||
            (p.rsmName ?? "").toLowerCase().includes(currentUserEmail.split("@")[0].toLowerCase())
          ));
        }
      })
      .catch(e => setError(e instanceof Error ? e.message : "Failed to load"))
      .finally(() => setLoading(false));
  }, [instance]);

  useEffect(() => {
    const now = new Date();
    const monthIdx = monthFilter === "All" ? now.getMonth() : MONTHS.indexOf(monthFilter);
    const year = yearFilter === "All" ? now.getFullYear() : parseInt(yearFilter) || now.getFullYear();

    setLmsLeadReportLoading(true);
    setLmsLeadReportError(null);
    fetchLeadReport(instance, { month: monthIdx + 1, year })
      .then(res => setLmsLeadReport(res.rows))
      .catch(e => setLmsLeadReportError(e instanceof Error ? e.message : "Failed to load LMS lead data"))
      .finally(() => setLmsLeadReportLoading(false));
  }, [instance, monthFilter, yearFilter]);

  // ── Filtered proposals ──────────────────────────────────────────────────────
  const filtered = useMemo(() => proposals.filter(p => {
    if (yearSel.length   && !yearSel.includes(String((p as any).year ?? ""))) return false;
    if (monthSel.length  && !monthSel.includes(p.month)) return false;
    if (statusSel.length && !statusSel.includes(p.status)) return false;
    if (dealerStatusSel.length && !dealerStatusSel.includes(isDealerInactive((p as any).dealerCode, p.dealerName) ? "Inactive" : "Active")) return false;
    if (stateFilter  !== null   && p.state  !== stateFilter)          return false;
    if (rsmFilter    !== null   && p.rsmName !== rsmFilter)           return false;
    if (dealerFilter !== null   && p.dealerName !== dealerFilter)     return false;
    if (actFilter !== null) {
      if (actFilter === "ATL_FILTER") { if (!p.activities.some(a => (a as any).category === "ATL")) return false; }
      else if (actFilter === "BTL_FILTER") { if (!p.activities.some(a => (a as any).category !== "ATL")) return false; }
      else { if (!p.activities.some(a => a.activityType === actFilter)) return false; }
    }
    return true;
  }), [proposals, yearSel, monthSel, statusSel, dealerStatusSel, isDealerInactive, stateFilter, rsmFilter, dealerFilter, actFilter]);

  const approved  = useMemo(() => filtered.filter(p => p.status === "Approved"),  [filtered]);
  // [BTL-2026-10-26c] Daily Activity Report uses its own date range, so it ignores the header Month / Year / Status
  const approvedAnyPeriod = useMemo(() => proposals.filter((p) => p.status === "Approved" &&
    (!stateFilter || p.state === stateFilter) && (!rsmFilter || p.rsmName === rsmFilter) &&
    (!dealerFilter || p.dealerName === dealerFilter) &&
    (!dealerStatusSel.length || dealerStatusSel.includes(isDealerInactive((p as any).dealerCode, p.dealerName) ? "Inactive" : "Active"))),
    [proposals, stateFilter, rsmFilter, dealerFilter, dealerStatusSel, isDealerInactive]);
  const pending   = useMemo(() => filtered.filter(p => p.status === "Pending"),   [filtered]);
  const rejected  = useMemo(() => filtered.filter(p => p.status === "Rejected"),  [filtered]);
  const revision  = useMemo(() => filtered.filter(p => p.status === "NeedsRevision"), [filtered]);

  const years = useMemo(() =>
    ["All", ...Array.from(new Set(proposals.map(p => (p as any).year).filter(Boolean))).sort()],
    [proposals]);

  // ── KPI numbers ──────────────────────────────────────────────────────────────
  const totalBudget   = useMemo(() => filtered.reduce((s,p) => s + p.totalBudget, 0), [filtered]);
  const approvedBudget = useMemo(() => approved.reduce((s,p) => s + p.totalBudget, 0), [approved]);
  const totalLead     = useMemo(() => filtered.reduce((s,p) => s + p.totalLeadTarget, 0), [filtered]);
  const totalRetail   = useMemo(() => filtered.reduce((s,p) => s + p.totalRetailTarget, 0), [filtered]);
  const avgCac        = useMemo(() => {
    const list = filtered.filter(p => p.cac > 0).map(p => p.cac);
    return list.length ? list.reduce((a,b) => a+b,0)/list.length : 0;
  }, [filtered]);

  // ── All daily data aggregated ─────────────────────────────────────────────────
  const dailyAgg = useMemo(() => {
    const map: Record<string, DailyEntry> = {};
    for (const p of approved) {
      for (const a of p.activities) {
        const raw = (a as any).dailyData;
        if (!raw) continue;
        try {
          const entries: DailyEntry[] = JSON.parse(raw);
          for (const e of entries) {
            if (!map[e.date]) map[e.date] = { date:e.date, enquiryPlanned:0, enquiryActual:0,
              testDrivePlanned:0, testDriveActual:0, bookingActual:0, retailActual:0, leadsPunched:0 };
            const d = map[e.date];
            d.setupCount       = (d.setupCount||0) + ((e as any).setupCount || 0);
            d.enquiryPlanned  += e.enquiryPlanned  || 0;
            d.enquiryActual   += e.enquiryActual   || 0;
            d.testDrivePlanned += e.testDrivePlanned || 0;
            d.testDriveActual += e.testDriveActual || 0;
            d.bookingActual   += e.bookingActual   || 0;
            d.retailActual    += e.retailActual    || 0;
            d.lmsLeads         = (d.lmsLeads||0) + ((e as any).lmsLeads || 0);
            d.leadsPunched    += e.leadsPunched    || 0;
          }
        } catch {}
      }
    }
    return Object.values(map).sort((a,b) => a.date.localeCompare(b.date));
  }, [approved]);

  const dailyTotals = useMemo(() => ({
    setupCount:      dailyAgg.reduce((s,d) => s + (d.setupCount||0), 0),
    enquiryActual:  dailyAgg.reduce((s,d) => s + d.enquiryActual, 0),
    testDriveActual: dailyAgg.reduce((s,d) => s + d.testDriveActual, 0),
    bookingActual:  dailyAgg.reduce((s,d) => s + d.bookingActual, 0),
    retailActual:   dailyAgg.reduce((s,d) => s + d.retailActual, 0),
    lmsLeads:       dailyAgg.reduce((s,d) => s + ((d as any).lmsLeads||0), 0),
    leadsPunched:   dailyAgg.reduce((s,d) => s + d.leadsPunched, 0),
  }), [dailyAgg]);

  // ── State-wise aggregation ───────────────────────────────────────────────────
  const stateRows: StateRow[] = useMemo(() => {
    const map: Record<string,StateRow> = {};
    for (const p of filtered) {
      const s = p.state || "Unknown";
      if (!map[s]) map[s] = { state:s, proposals:0, budget:0, approved:0, lead:0, retail:0, cac:0 };
      map[s].proposals++;
      map[s].budget += p.totalBudget;
      if (p.status === "Approved") map[s].approved++;
      map[s].lead   += p.totalLeadTarget;
      map[s].retail += p.totalRetailTarget;
    }
    for (const r of Object.values(map)) {
      r.cac = r.retail > 0 ? Math.round(r.budget / r.retail) : 0;
    }
    return Object.values(map).sort((a,b) => b.budget - a.budget);
  }, [filtered]);

  // ── Activity-wise aggregation ─────────────────────────────────────────────────
  const activityRows: ActivityRow[] = useMemo(() => {
    const map: Record<string,ActivityRow> = {};
    for (const p of filtered) {
      for (const a of p.activities) {
        // when ATL/BTL KPI filter is active, only include activities matching that category
        if (actFilter === "ATL_FILTER" && (a as any).category !== "ATL") continue;
        if (actFilter === "BTL_FILTER" && (a as any).category === "ATL") continue;

        const n = a.activityType || "Unknown";
        if (!map[n]) map[n] = { name:n, count:0, budget:0, lead:0, retail:0, atl:0, btl:0 };
        map[n].count++;
        map[n].budget += a.budget || 0;
        map[n].lead   += a.leadTarget   || 0;
        map[n].retail += a.retailTarget || 0;
        if ((a as any).category === "ATL") map[n].atl++;
        else map[n].btl++;
      }
    }
    return Object.values(map).sort((a,b) => b.budget - a.budget);
  }, [filtered, actFilter]);

  const maxActBudget = Math.max(...activityRows.map(r => r.budget), 1);

  // ── Month-wise aggregation ────────────────────────────────────────────────────
  const monthRows: MonthRow[] = useMemo(() => {
    const map: Record<string,MonthRow> = {};
    for (const p of filtered) {
      const m = p.month || "Unknown";
      if (!map[m]) map[m] = { month:m, proposals:0, budget:0, lead:0, retail:0 };
      map[m].proposals++;
      map[m].budget += p.totalBudget;
      map[m].lead   += p.totalLeadTarget;
      map[m].retail += p.totalRetailTarget;
    }
    return MONTHS.map(m => map[m] || { month:m, proposals:0, budget:0, lead:0, retail:0 });
  }, [filtered]);

  const maxMonthBudget = Math.max(...monthRows.map(r => r.budget), 1);
  const monthSparkBudget = monthRows.map(r => r.budget);
  const monthSparkLead   = monthRows.map(r => r.lead);

  // ── Daily Activity Summary (same as DashboardPage) ─────────────────────────
  const liveDailySummary = useMemo((): DailySummaryRow[] => {
    const approvedProposals = approvedAnyPeriod;
    const rows: DailySummaryRow[] = [];
    let sr = 1;
    for (const p of approvedProposals) {
      for (const a of p.activities) {
        const dailyData = (a as any).dailyData;
        let allEntries: DailyEntry[] = [];
        if (dailyData) { try { allEntries = JSON.parse(dailyData); } catch {} }
        // [BTL-2026-10-26] custom date range — rows, totals and the dealer sheet use only days inside the range
        const entries = allEntries.filter(e => inDailyRange(e.date) && notFuture(e.date));   // [BTL-2026-12-10] up to today

        const totalEnqPlanned = entries.reduce((s,e)=>s+(e.enquiryPlanned||0),0);
        const totalEnqActual  = entries.reduce((s,e)=>s+(e.enquiryActual||0),0);
        const totalTrPlanned  = entries.reduce((s,e)=>s+(e.testDrivePlanned||0),0);
        const totalTrActual   = entries.reduce((s,e)=>s+(e.testDriveActual||0),0);
        const totalBookToday  = entries.reduce((s,e)=>s+(e.bookingActual||0),0);
        const totalRetail     = entries.reduce((s,e)=>s+(e.retailActual||0),0);
        const totalPunched    = entries.reduce((s,e)=>s+(e.leadsPunched||0),0);
        const totalLmsLeads   = entries.reduce((s,e)=>s+((e as any).lmsLeads||0),0);

        const rawMedia = (a as any).mediaFiles ?? [];
        const allMedia: ProofMedia[] = rawMedia.map((m: any) => ({
          id: m.id, fileUrl: m.fileUrl, fileName: m.fileName, fileType: m.fileType ?? null,
          capturedAt: m.capturedAt ?? new Date().toISOString(),
          latitude: m.latitude ?? null, longitude: m.longitude ?? null,
        }));
        const media = allMedia.filter(m => inDailyRange(toLocalIso(m.capturedAt)));
        if (dailyRangeActive && entries.length === 0 && media.length === 0) continue;   // [BTL-2026-10-26]

        const canopy = (a as any).qty || 1;
        const totalSetupCount = entries.reduce((s,e)=>s+((e as any).setupCount||0),0);
        const totalHot        = entries.reduce((s,e)=>s+((e as any).enquiryHot||0),0);
        const lastBookInHand = [...entries].reverse().find(e=>((e as any).bookingInHand||0)>0) as any;
        const bookInHandVal = lastBookInHand?.bookingInHand ?? 0;
        const lastMtdActivity = [...entries].reverse().find(e=>((e as any).retailMtdActivity||0)>0) as any;
        const retailMtdActivityVal = lastMtdActivity?.retailMtdActivity ?? 0;
        const lastClosingStock = [...entries].reverse().find(e=>((e as any).closingStock||0)>0) as any;
        const closingStockVal = lastClosingStock?.closingStock ?? 0;
        // Retail MTD and Retail Rate/Canopy are MANUAL per-day fields — latest non-zero value
        const lastRetailMtd = [...entries].reverse().find(e=>((e as any).retailMtd||0)>0) as any;
        const retailMtdVal = lastRetailMtd?.retailMtd ?? 0;
        const lastRetailRate = [...entries].reverse().find(e=>((e as any).retailRatePerCanopy||0)>0) as any;
        const retailRatePerCanopyVal = lastRetailRate?.retailRatePerCanopy ?? 0;
        const activityDayCount = entries.filter(e =>
          (e.enquiryActual||0) > 0 || (e.testDriveActual||0) > 0 ||
          (e.bookingActual||0) > 0 || (e.retailActual||0) > 0 ||
          (e.leadsPunched||0) > 0 || ((e as any).setupCount||0) > 0
        ).length;

        rows.push({
          sr, dealer: p.dealerName||"", location: p.location||"",
          state: p.state||"", zone: (p as any).zone||"", bgMember: p.commandoName||"",
          canopy, setupCount: totalSetupCount,
          enquiryPlanned: totalEnqPlanned, enquiryActual: totalEnqActual,
          perCanopy: totalSetupCount>0?Math.round(totalEnqActual/totalSetupCount):0,
          hot: totalHot,
          trPlanned: totalTrPlanned, trActual: totalTrActual,
          trPerCanopy: totalSetupCount>0?Math.round(totalTrActual/totalSetupCount):0,
          bookToday: totalBookToday, bookInHand: bookInHandVal,
          retailToday: totalRetail, retailMtdAct: retailMtdActivityVal, retailMtd: retailMtdVal,
          retailRatePerCanopy: retailRatePerCanopyVal,
          activityDay: activityDayCount, closingStock: closingStockVal,
          leads: totalLmsLeads, punched: totalPunched,
          gap: totalLmsLeads - totalPunched,
          convPct: totalLmsLeads > 0 ? Math.round((retailMtdActivityVal/totalLmsLeads)*100) : 0,
          photos: media.filter(m => isImageType(m.fileType) || isVideoType(m.fileType)).length,   // [BTL-2026-10-27b]
          proposalId: p.id, activityId: a.id, activityType: a.activityType,
          // [BTL-2026-12-08] Post-activity submitted = actual start + end AND at least one non-zero
          // daily figure (Opening/Closing Stock and MTD Retail don't count) — same as /approver.
          postDone: !!a.actualStartDate && !!a.actualEndDate && allEntries.some((e) =>
            Object.entries(e as any).some(([k, v]) =>
              !["date", "openingstock", "closingstock", "retailmtd"].includes(k.toLowerCase()) &&
              (typeof v === "number" || typeof v === "string") && Number(v) > 0)),
          dailyEntries: entries, media, allEntries, allMedia,
        } as DailySummaryRow & { photos: number });
        sr++;
      }
    }
    return rows;
  }, [approvedAnyPeriod, dailyFrom, dailyTo]);

  const dsTotals = useMemo(() => {
    const src = liveDailySummary.filter(dailyRowMatches);
    const totalCanopy  = src.reduce((s, r) => s + r.canopy, 0);
    const totalSetupCount = src.reduce((s, r) => s + (r.setupCount||0), 0);
    const totalEnqAct  = src.reduce((s, r) => s + r.enquiryActual, 0);
    const totalTrAct   = src.reduce((s, r) => s + r.trActual, 0);
    const totalRetail  = src.reduce((s, r) => s + r.retailMtd, 0);
    const totalLeads   = src.reduce((s, r) => s + r.leads, 0);
    return {
      canopy:         totalCanopy,
      setupCount:     totalSetupCount,
      enquiryPlanned: src.reduce((s, r) => s + r.enquiryPlanned, 0),
      enquiryActual:  totalEnqAct,
      // ── Sum each dealer row's own Per Canopy / Conv% value,
      // not a single ratio recomputed from combined totals. ──
      perCanopy:      src.reduce((s, r) => s + (r.perCanopy||0), 0),
      hot:            src.reduce((s, r) => s + r.hot, 0),
      trPlanned:      src.reduce((s, r) => s + r.trPlanned, 0),
      trActual:       totalTrAct,
      trPerCanopy:    src.reduce((s, r) => s + (r.trPerCanopy||0), 0),
      bookToday:      src.reduce((s, r) => s + r.bookToday, 0),
      bookInHand:     src.reduce((s, r) => s + r.bookInHand, 0),
      retailToday:    src.reduce((s, r) => s + r.retailToday, 0),
      retailMtdAct:   src.reduce((s, r) => s + r.retailMtdAct, 0),
      retailMtd:      totalRetail,
      leads:          totalLeads,
      punched:        src.reduce((s, r) => s + r.punched, 0),
      gap:            src.reduce((s, r) => s + r.gap, 0),
      convPct:        src.reduce((s, r) => s + (r.convPct||0), 0),
    };
  }, [liveDailySummary, dailyRowMatches]);

  // ── RSM-wise aggregation ─────────────────────────────────────────────────────
  const rsmRows = useMemo(() => {
    const map: Record<string,{ rsm:string; proposals:number; budget:number; approved:number; lead:number; }> = {};
    for (const p of filtered) {
      const r = p.rsmName || "Unknown";
      if (!map[r]) map[r] = { rsm:r, proposals:0, budget:0, approved:0, lead:0 };
      map[r].proposals++;
      map[r].budget   += p.totalBudget;
      map[r].lead     += p.totalLeadTarget;
      if (p.status === "Approved") map[r].approved++;
    }
    return Object.values(map).sort((a,b) => b.budget - a.budget).slice(0,12);
  }, [filtered]);

  const maxRsmBudget = Math.max(...rsmRows.map(r => r.budget), 1);

  // ── Top dealers by budget ─────────────────────────────────────────────────────
  const dealerRows = useMemo(() => {
    const map: Record<string,{ dealer:string; proposals:number; budget:number; retail:number; }> = {};
    for (const p of filtered) {
      const d = p.dealerName || "Unknown";
      if (!map[d]) map[d] = { dealer:d, proposals:0, budget:0, retail:0 };
      map[d].proposals++;
      map[d].budget += p.totalBudget;
      map[d].retail += p.totalRetailTarget;
    }
    return Object.values(map).sort((a,b) => b.budget - a.budget).slice(0,10);
  }, [filtered]);

  const dailyActivityTypes = useMemo(() => {
    const types = Array.from(new Set(liveDailySummary.map(r => r.activityType).filter(Boolean))).sort();
    return ["All", ...types];
  }, [liveDailySummary]);

  const filteredDailySummary = useMemo(
    () => liveDailySummary.filter(dailyRowMatches), [liveDailySummary, dailyRowMatches]);   // [BTL-2026-10-26]
  const dailyStateOptions = useMemo(
    () => Array.from(new Set(liveDailySummary.map(r => r.state).filter(Boolean))).sort(), [liveDailySummary]);
  const dailyDealerOptions = useMemo(() => Array.from(new Set(liveDailySummary
    .filter(r => !dailyStateSel.length || dailyStateSel.includes(r.state))
    .map(r => r.dealer).filter(Boolean))).sort(), [liveDailySummary, dailyStateSel]);

  const maxDealerBudget = Math.max(...dealerRows.map(r => r.budget), 1);

  const leadReportExportRows = useMemo((): LeadReportRow[] => {
    const now = new Date();
    const daysElapsed = now.getDate();
    const daysInMonth = new Date(now.getFullYear(), now.getMonth()+1, 0).getDate();
    const monthFrac = daysElapsed / daysInMonth;
    const stateRetailAchieved: Record<string, number> = {};
    for (const p of approved) {
      const st = p.state || "Unknown";
      for (const a of p.activities) {
        const raw = (a as any).dailyData;
        if (!raw) continue;
        try {
          const entries: DailyEntry[] = JSON.parse(raw);
          const sum = entries.reduce((s,e)=>s+(e.retailActual||0),0);
          stateRetailAchieved[st] = (stateRetailAchieved[st]||0) + sum;
        } catch {}
      }
    }
    return stateRows.map(sr => {
      const lmsRow = lmsLeadReport?.find(r => r.state === sr.state);
      const walkinTarget = lmsRow?.walkinTarget ?? 0;
      const walkinMtdT   = lmsRow?.walkinMtdTarget ?? 0;
      const walkinMtdA   = lmsRow?.walkinMtdAch ?? 0;
      const btlTarget = lmsRow?.btlTarget ?? sr.lead;
      const btlMtdT   = lmsRow?.btlMtdTarget ?? Math.round(sr.lead * monthFrac);
      const btlMtdA   = lmsRow?.btlMtdAch ?? 0;
      const referralTarget = lmsRow?.referralTarget ?? 0;
      const referralMtdT   = lmsRow?.referralMtdTarget ?? 0;
      const referralMtdA   = lmsRow?.referralMtdAch ?? 0;
      const atlTarget = lmsRow?.atlTarget ?? 0;
      const atlMtdT   = lmsRow?.atlMtdTarget ?? 0;
      const atlMtdA   = lmsRow?.atlMtdAch ?? 0;
      const digitalTarget = lmsRow?.digitalTarget ?? 0;
      const digitalMtdT   = lmsRow?.digitalMtdTarget ?? 0;
      const digitalMtdA   = lmsRow?.digitalMtdAch ?? 0;
      const leadsMonthTarget = walkinTarget+btlTarget+referralTarget+atlTarget+digitalTarget;
      const leadsMtdTarget = walkinMtdT+btlMtdT+referralMtdT+atlMtdT+digitalMtdT;
      const totalReceived = walkinMtdA+btlMtdA+referralMtdA+atlMtdA+digitalMtdA;
      const variance = totalReceived - leadsMonthTarget;
      const achPct    = leadsMonthTarget>0 ? Math.round((totalReceived/leadsMonthTarget)*100) : 0;
      const achPctMtd = leadsMtdTarget>0   ? Math.round((totalReceived/leadsMtdTarget)*100)   : 0;
      const retailTarget = parseFloat(manualRetailTargets[sr.state] ?? "0") || 0;
      const mtdRetailTarget = Math.round(retailTarget * monthFrac);
      const mtdRetailAchieved = stateRetailAchieved[sr.state] || 0;
      const mtdRetailAchPct = mtdRetailTarget>0 ? Math.round((mtdRetailAchieved/mtdRetailTarget)*100) : 0;
      const retailEnqPct = totalReceived>0 ? Math.round((mtdRetailAchieved/totalReceived)*100) : 0;
      return {
        state: sr.state,
        walkinTarget, walkinMtdT, walkinMtdA, btlTarget, btlMtdT, btlMtdA,
        referralTarget, referralMtdT, referralMtdA, atlTarget, atlMtdT, atlMtdA,
        digitalTarget, digitalMtdT, digitalMtdA,
        leadsMonthTarget, leadsMtdTarget, totalReceived, variance, achPct, achPctMtd,
        retailTarget, mtdRetailTarget, mtdRetailAchieved, mtdRetailAchPct, retailEnqPct,
      };
    });
  }, [stateRows, lmsLeadReport, approved, manualRetailTargets]);

  // ── [BTL-2026-10-28] Lead Report table rows (same formulas as before; moved out of the
  //    JSX so the table can be sorted and paged). BTL MTD-A falls back to the
  //    post-activity estimate when LMS has no row for the state. ──
  const leadTableRows = useMemo((): LeadReportRow[] => {
    const totalPunchedAll = dailyAgg.reduce((s,d)=>s+d.leadsPunched,0);
    return leadReportExportRows.map((r) => {
      const lmsRow = lmsLeadReport?.find(x => x.state === r.state);
      if (lmsRow?.btlMtdAch != null) return r;
      const sr = stateRows.find(x => x.state === r.state);
      const btlMtdA = totalPunchedAll > 0 && sr ? Math.round(totalPunchedAll * (sr.lead / Math.max(totalLead,1))) : 0;
      const totalReceived = r.totalReceived - r.btlMtdA + btlMtdA;
      const variance = totalReceived - r.leadsMonthTarget;
      return {
        ...r, btlMtdA, totalReceived, variance,
        achPct:    r.leadsMonthTarget>0 ? Math.round((totalReceived/r.leadsMonthTarget)*100) : 0,
        achPctMtd: r.leadsMtdTarget>0   ? Math.round((totalReceived/r.leadsMtdTarget)*100)   : 0,
        retailEnqPct: totalReceived>0 ? Math.round((r.mtdRetailAchieved/totalReceived)*100) : 0,
      };
    });
  }, [leadReportExportRows, lmsLeadReport, stateRows, dailyAgg, totalLead]);

  // ── [BTL-2026-10-28] extra columns needed for sorting the Region / Activity / Budget tables ──
  const regionRows = useMemo(() => stateRows.map((r) => ({
    ...r,
    pendingCount:   filtered.filter(p => p.state===r.state && p.status==="Pending").length,
    approvedBudget: filtered.filter(p => p.state===r.state && p.status==="Approved").reduce((s,p) => s+p.totalBudget,0),
    rate:           pct(r.approved, r.proposals),
  })), [stateRows, filtered]);
  const totalAllActBudget = activityRows.reduce((s,a) => s+a.budget,0);
  const activityTableRows = useMemo(() => activityRows.map((r) => ({
    ...r, share: pct(r.budget, totalAllActBudget), cac: r.retail > 0 ? Math.round(r.budget / r.retail) : 0,
  })), [activityRows, totalAllActBudget]);
  const monthTableRows = useMemo(() => monthRows.filter(r => r.proposals > 0).map((r) => ({
    ...r, monthIdx: MONTHS.indexOf(r.month),
    cpl: r.lead > 0 ? Math.round(r.budget / r.lead) : 0,
    cac: r.retail > 0 ? Math.round(r.budget / r.retail) : 0,
  })), [monthRows]);
  const topStateRows = useMemo(() => stateRows.slice(0, 8), [stateRows]);

  // ── [BTL-2026-10-28] one sort + page state per table ──
  const headerFilterKey = [yearSel, monthSel, statusSel, dealerStatusSel, stateFilter, rsmFilter, dealerFilter, actFilter];
  const topStateTbl = useSortPage(topStateRows, useMemo(() => byKeys<StateRow>(["state","proposals","approved","budget","lead","retail","cac"]), []),
    { storageKey: "an_top_states", pageSize: 100 });
  const regionTbl = useSortPage(regionRows,
    useMemo(() => byKeys<(typeof regionRows)[number]>(["state","proposals","approved","pendingCount","budget","approvedBudget","lead","retail","cac","rate"]), []),
    { storageKey: "an_region", pageSize: 25, resetOn: headerFilterKey });
  const actTbl = useSortPage(activityTableRows,
    useMemo(() => byKeys<(typeof activityTableRows)[number]>(["name","count","atl","btl","share","budget","lead","retail","cac"]), []),
    { storageKey: "an_activity", pageSize: 25, resetOn: headerFilterKey });
  const monthTbl = useSortPage(monthTableRows,
    useMemo(() => byKeys<(typeof monthTableRows)[number]>(["monthIdx","proposals","budget","lead","retail","cpl","cac"]), []),
    { storageKey: "an_month", pageSize: 25, resetOn: headerFilterKey });
  const dsTbl = useSortPage(filteredDailySummary,
    useMemo(() => byKeys<DailySummaryRow>(["sr","dealer","activityType","location","state","setupCount","enquiryPlanned","enquiryActual","perCanopy","hot",
      "trPlanned","trActual","trPerCanopy","bookToday","bookInHand","retailToday","retailMtdAct","retailMtd","retailRatePerCanopy",
      "activityDay","closingStock","leads","punched","gap","convPct","photos"]), []),
    { storageKey: "an_daily", pageSize: 25, resetOn: [dailySearch, dailyStateSel, dailyDealerSel, dailyActTypeSel, dailyFrom, dailyTo] });
  // [BTL-2026-12-10] Dealer daily sheet = the activity's post-activity for the selected From–To
  // (default: this month up to today; "All dates" = everything up to today) + one row for each date
  // on which photos / invoices were uploaded but no figures were entered.
  const sheetEntries = useMemo<DailyEntry[]>(() => {
    const r = selectedDealerDaily;
    if (!r) return EMPTY_ENTRIES;
    const byDate = new Map<string, DailyEntry>();
    const today = todayLocalIso();
    for (const e of r.allEntries ?? []) {
      const d = (e.date || "").slice(0, 10);
      if (d && d <= today && inDailyRange(d)) byDate.set(d, { ...e, date: d });   // in From–To, up to today
    }
    for (const m of r.allMedia ?? []) {
      const d = toLocalIso(m.capturedAt);
      if (d && d <= today && inDailyRange(d) && !byDate.has(d)) byDate.set(d, { date: d, enquiryPlanned: 0, enquiryActual: 0,
        testDrivePlanned: 0, testDriveActual: 0, bookingActual: 0, retailActual: 0, leadsPunched: 0 });
    }
    return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDealerDaily, dailyFrom, dailyTo]);
  const ddTbl = useSortPage<DailyEntry>(sheetEntries,
    useMemo(() => byKeys<DailyEntry>(["date","openingStock","setupCount","enquiryPlanned","enquiryActual","walkIn","inLms","enquiryGap","enquiryHot","revisedHot",
      "testDrivePlanned","testDriveActual","bookingActual","bookingInHand","retailMtdActivity","retailMtd"]), []),
    { storageKey: "an_dealer_daily", pageSize: 50, resetOn: [selectedDealerDaily, dailyFrom, dailyTo] });
  // [BTL-2026-12-10] From–To + quick chips, also shown on the dealer daily sheet (same state as the summary)
  const renderDailyRangeBar = () => {
    const t = new Date();
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
    const y = new Date(t); y.setDate(t.getDate() - 1);
    const chip = (lbl: string, f: string, to: string) => (
      <button key={lbl} type="button" onClick={() => { setDailyFrom(f); setDailyTo(to); }}
        style={{ height:28,padding:"0 10px",borderRadius:14,border:"1px solid #e2e8f0",fontSize:11,fontWeight:600,cursor:"pointer",
          background:dailyFrom===f&&dailyTo===to?"#0a2540":"#fff",color:dailyFrom===f&&dailyTo===to?"#fff":"#374151" }}>{lbl}</button>);
    return (
      <div style={{ display:"flex",alignItems:"center",gap:6,flexWrap:"wrap" }}>
        <div style={{ display:"flex",alignItems:"center",gap:6,height:34,padding:"0 8px",border:`1.5px solid ${dailyRangeActive?"#2563eb":"#e2e8f0"}`,
          borderRadius:8,background:dailyRangeActive?"#eff6ff":"#fff" }}>
          <span style={{ fontSize:11,color:"#64748b",fontWeight:700 }}>From</span>
          <input type="date" value={dailyFrom} max={dailyTo||undefined} onChange={e=>setDailyFrom(e.target.value)}
            style={{ border:"none",background:"transparent",fontSize:12,fontFamily:"inherit",outline:"none" }}/>
          <span style={{ fontSize:11,color:"#64748b",fontWeight:700 }}>To</span>
          <input type="date" value={dailyTo} min={dailyFrom||undefined} onChange={e=>setDailyTo(e.target.value)}
            style={{ border:"none",background:"transparent",fontSize:12,fontFamily:"inherit",outline:"none" }}/>
        </div>
        {chip("Today", iso(t), iso(t))}
        {chip("Yesterday", iso(y), iso(y))}
        {chip("MTD", iso(new Date(t.getFullYear(), t.getMonth(), 1)), iso(t))}
        {chip("All dates", "", "")}
      </div>
    );
  };
  const leadTbl = useSortPage(leadTableRows,
    useMemo(() => byKeys<LeadReportRow>(["state","leadsMonthTarget","leadsMtdTarget","walkinTarget","walkinMtdT","walkinMtdA","btlTarget","btlMtdT","btlMtdA",
      "referralTarget","referralMtdT","referralMtdA","atlTarget","atlMtdT","atlMtdA","digitalTarget","digitalMtdT","digitalMtdA",
      "totalReceived","variance","achPct","achPctMtd","retailTarget","mtdRetailTarget","mtdRetailAchieved","mtdRetailAchPct","retailEnqPct"]), []),
    { storageKey: "an_lead", pageSize: 50, resetOn: headerFilterKey });
  const spOf = (t: { sortKey: string | null; sortDir: "asc" | "desc"; onSort: (k: string) => void }) =>
    ({ sortKey: t.sortKey, sortDir: t.sortDir, onSort: t.onSort });

  // ── [BTL-2026-10-26] Daily PPT — same format as "Project_Towns_<date>.pptx" ──
  // Report day = "To" date (or today). Uses the State / Dealer / Activity filters.
  // [BTL-2026-10-26b] same report as PPT, PDF (with photos) or Excel (with photos)
  const exportDailyReport = async (format: "ppt" | "pdf" | "xlsx") => {
    const t = new Date();
    const today = `${t.getFullYear()}-${String(t.getMonth()+1).padStart(2,"0")}-${String(t.getDate()).padStart(2,"0")}`;
    const reportDate = dailyTo || dailyFrom || today;
    setPptBusy("Preparing…");
    try {
      const opts = {
        reportDate,
        activities: filteredDailySummary.map(r => ({
          dealer: r.dealer, location: r.location, state: r.state, zone: r.zone, bgMember: r.bgMember,
          activityType: r.activityType, entries: r.allEntries, media: r.allMedia,
        })),
        leadRows: leadReportExportRows.filter(lr => !dailyStateSel.length || dailyStateSel.includes(lr.state)),
        resolveUrl: resolveMediaUrl,
        assetBase: `${import.meta.env.BASE_URL ?? "/"}ppt-assets/`,
        // [BTL-2026-10-27d] photos = EVERY photo captured inside the From–To range shown on screen
        ...(dailyFrom || dailyTo ? {
          photoFrom: dailyFrom && dailyTo && dailyFrom > dailyTo ? dailyTo : (dailyFrom || undefined),
          photoTo:   dailyFrom && dailyTo && dailyFrom > dailyTo ? dailyFrom : (dailyTo || reportDate),
        } : {}),
        onProgress: (m: string) => setPptBusy(m),
      };
      if (format === "ppt") await buildDailyReportPpt(opts);
      else if (format === "pdf") await buildDailyReportPdf(opts);
      else await buildDailyReportExcel(opts);
    } catch (e) {
      alert(`Report could not be created: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setPptBusy(null);
    }
  };

  if (loading) return (
    <div className="an-loading">
      <div className="an-spinner"/>
      <p>Loading analytics…</p>
    </div>
  );

  if (error) return (
    <div className="an-error">
      <h3>Failed to load data</h3>
      <p>{error}</p>
      <button onClick={() => window.location.reload()}>Retry</button>
    </div>
  );

  const approvalRate = pct(approved.length, filtered.length);

  return (
    <div className="an-root">

      {/* ── Page Header ──────────────────────────────────────────────────────── */}
      <div className="an-header">
        <div>
          <h1 className="an-title">Analytics Dashboard</h1>
          <p className="an-subtitle">
            {filtered.length} proposals · {stateRows.length} states ·{" "}
            {activityRows.length} activity types · {approved.length} approved
          </p>
          <div style={{ marginTop:6, display:"flex", gap:8, flexWrap:"wrap" }}>
            {isAdmin ? (
              <span style={{ background:"#0a2540", color:"#fff", borderRadius:12,
                padding:"2px 10px", fontSize:11, fontWeight:700 }}>
                👑 Admin — All proposals visible
              </span>
            ) : (
              <span style={{ background:"#eff6ff", color:"#1e40af", borderRadius:12,
                border:"1px solid #bfdbfe", padding:"2px 10px", fontSize:11, fontWeight:700 }}>
                👤 {user?.displayName ?? "My"} — Your proposals only
              </span>
            )}
          </div>
        </div>
        <div className="an-filters">
          {/* [BTL-2026-10-26c] multi-select header filters */}
          <MultiSelectDropdown label="Years" options={Array.from(new Set([...years.filter(y=>y!=="All"), String(CURRENT_YEAR)])).sort()} value={yearSel} onChange={setYearSel} width={120}/>
          <MultiSelectDropdown label="Months" options={MONTHS} value={monthSel} onChange={setMonthSel} width={150}/>
          <MultiSelectDropdown label="Statuses" options={["Approved","Pending","Rejected","NeedsRevision"]} value={statusSel} onChange={setStatusSel} width={150}/>
          <MultiSelectDropdown label="Dealer Status" options={["Active","Inactive"]} value={dealerStatusSel} onChange={setDealerStatusSel} width={150}/>
          {(yearSel.length > 0 || monthSel.length > 0 || statusSel.length > 0 || dealerStatusSel.length > 0 || stateFilter || rsmFilter || dealerFilter || actFilter) && (
            <button className="an-clear" onClick={() => {
              setYearSel([]); setMonthSel([]); setStatusSel([]); setDealerStatusSel([]);
              setStateFilter(null); setRsmFilter(null); setDealerFilter(null); setActFilter(null);
            }}>
              Clear all ✕
            </button>
          )}
          {stateFilter   && <span className="an-active-pill">📍 {stateFilter}   <button onClick={() => setStateFilter(null)}>✕</button></span>}
          {rsmFilter     && <span className="an-active-pill">👤 {rsmFilter}     <button onClick={() => setRsmFilter(null)}>✕</button></span>}
          {dealerFilter  && <span className="an-active-pill">🏪 {dealerFilter}  <button onClick={() => setDealerFilter(null)}>✕</button></span>}
          {actFilter     && <span className="an-active-pill">🎯 {actFilter}     <button onClick={() => setActFilter(null)}>✕</button></span>}
        </div>
      </div>

      {/* ── Tab Nav ──────────────────────────────────────────────────────────── */}
      <div className="an-tabs">
        {([
          ["overview",      "📊 Overview"],
          ["region",        "🗺 Region"],
          ["activity",      "🎯 Activities"],
          ["budget",        "💰 Budget"],
          ["daily-activity","📅 Daily Activity Report"],
          ["lead-report",   "🎯 Lead Report"],
        ] as [typeof activeTab, string][]).map(([tab, label]) => (
          <button key={tab} className={`an-tab ${activeTab === tab ? "an-tab--active" : ""}`}
            onClick={() => setActiveTab(tab)}>{label}</button>
        ))}
      </div>

      {/* ════════════════════════════════════════════════════════════════════════
          OVERVIEW TAB
      ════════════════════════════════════════════════════════════════════════ */}
      {activeTab === "overview" && (
        <>
          {/* KPI row */}
          <div className="an-kpi-grid">
            <KPI label="Total Proposals"    value={String(filtered.length)}    color="#0a2540" sub={`${stateRows.length} states`} spark={monthSparkBudget} active={activeKpi==="total"} onClick={()=>toggleKpi("total",()=>setStatusFilter("All"),()=>setStatusFilter("All"))}/>
            <KPI label="Total Budget"        value={inrL(totalBudget)}          color="#2563eb" sub={`Approved: ${inrL(approvedBudget)}`} active={activeKpi==="budget_kpi"} onClick={()=>toggleKpi("budget_kpi",()=>setActiveTab("budget"),()=>setActiveTab("overview"))}/>
            <KPI label="Approval Rate"       value={`${approvalRate}%`}         color="#16a34a" sub={`${approved.length} of ${filtered.length}`} active={activeKpi==="approved"} onClick={()=>toggleKpi("approved",()=>setStatusFilter("Approved"),()=>setStatusFilter("All"))}/>
            <KPI label="Lead Target"         value={String(totalLead)}          color="#7c3aed" sub={`Retail: ${totalRetail}`} spark={monthSparkLead} active={activeKpi==="lead"} onClick={()=>toggleKpi("lead",()=>setActiveTab("activity"),()=>setActiveTab("overview"))}/>
            <KPI label="Avg CAC"             value={inrL(avgCac)}               color="#f59e0b" sub="per retail" active={activeKpi==="cac"} onClick={()=>toggleKpi("cac",()=>setActiveTab("budget"),()=>setActiveTab("overview"))}/>
            <KPI label="Pending"             value={String(pending.length)}     color="#f59e0b" sub={inrL(pending.reduce((s,p)=>s+p.totalBudget,0))} active={activeKpi==="pending"} onClick={()=>toggleKpi("pending",()=>setStatusFilter("Pending"),()=>setStatusFilter("All"))}/>
            <KPI label="Enquiries (Actual)"  value={String(dailyTotals.enquiryActual)}  color="#0891b2" sub="from post-activity" active={activeKpi==="enq_ov"} onClick={()=>toggleKpi("enq_ov",()=>setActiveTab("daily-activity"),()=>setActiveTab("overview"))}/>
            <KPI label="LMS Leads Punched"   value={String(dailyTotals.leadsPunched)}   color="#6366f1" sub="from post-activity" active={activeKpi==="lms_ov"} onClick={()=>toggleKpi("lms_ov",()=>setActiveTab("daily-activity"),()=>setActiveTab("overview"))}/>
          </div>

          {/* Status donut + month trend side by side */}
          <div className="an-row-2">
            {/* Status breakdown */}
            <Section title="Proposal Status Breakdown" subtitle="All filtered proposals">
              {[
                { label:"Approved",       count:approved.length,  color:"#16a34a", bg:"#f0fdf4", status:"Approved"      },
                  { label:"Pending",        count:pending.length,   color:"#f59e0b", bg:"#fefce8", status:"Pending"       },
                  { label:"Rejected",       count:rejected.length,  color:"#dc2626", bg:"#fef2f2", status:"Rejected"      },
                  { label:"Needs Revision", count:revision.length,  color:"#f97316", bg:"#fff7ed", status:"NeedsRevision" },
              ].map(s => { const isS = statusFilter===s.status; return (
                <div key={s.label}
                  className={`an-status-row an-clickable${isS?" an-active-row":""}`}
                  style={{ background:s.bg, cursor:"pointer", outline:isS?`2px solid ${s.color}`:"none", borderRadius:8 }}
                  onClick={() => setStatusFilter(isS?"All":s.status)}
                  title={`Filter: ${s.label}`}>
                  <div className="an-status-dot" style={{ background:s.color }}/>
                  <span className="an-status-label">{s.label}</span>
                  <Bar value={s.count} max={filtered.length} color={s.color}/>
                  <span className="an-status-count" style={{ color:s.color }}>{s.count}</span>
                  <span className="an-status-pct">{pct(s.count, filtered.length)}%</span>
                </div>
              );})}
              <div className="an-status-total">
                <span>Total</span>
                <span style={{ fontWeight:800 }}>{filtered.length}</span>
              </div>
            </Section>

            {/* Month trend bars */}
            <Section title="Monthly Budget Trend" subtitle="Total budget per month">
              <div className="an-month-bars">
                {monthRows.map((m, i) => { const isMon = monthFilter===m.month; return (
                  <div key={m.month}
                    className={`an-month-col an-clickable${m.proposals===0?" an-month-empty":""}`}
                    onClick={() => m.proposals>0 && setMonthFilter(isMon?"All":m.month)}
                    style={{ cursor:m.proposals>0?"pointer":"default" }}
                    title={m.proposals>0?`${m.month}: ${inrL(m.budget)} · ${m.proposals} proposals`:m.month}>
                    <div className="an-month-bar-wrap">
                      <div className="an-month-bar"
                        style={{ height:`${clamp(pct(m.budget, maxMonthBudget), 100)}%`,
                          background:isMon?"#16a34a":"#2563eb",
                          boxShadow:isMon?"0 0 0 2px #16a34a":"none" }}/>
                    </div>
                    <div className="an-month-lbl" style={{ color:isMon?"#16a34a":"#94a3b8",fontWeight:isMon?800:600 }}>{MONTH_SHORT[i]}</div>
                    {m.proposals>0&&<div className="an-month-count" style={{ color:isMon?"#16a34a":"#64748b" }}>{m.proposals}</div>}
                  </div>
                );})}
              </div>
            </Section>
          </div>

          {/* Top states + top activities */}
          <div className="an-row-2">
            <Section title="Top States by Budget" subtitle={`${stateRows.length} total states · click a header to sort the top 8`}>
              <table className="an-table">
                <thead><tr>
                  <SortTh k="state"     label="State"     {...spOf(topStateTbl)}/>
                  <SortTh k="proposals" label="Proposals" align="center" {...spOf(topStateTbl)}/>
                  <SortTh k="approved"  label="Approved"  align="center" {...spOf(topStateTbl)}/>
                  <SortTh k="budget"    label="Budget"    align="right"  {...spOf(topStateTbl)}/>
                  <SortTh k="lead"      label="Lead"      align="center" {...spOf(topStateTbl)}/>
                  <SortTh k="retail"    label="Retail"    align="center" {...spOf(topStateTbl)}/>
                  <SortTh k="cac"       label="CAC"       align="right"  {...spOf(topStateTbl)}/>
                </tr></thead>
                <tbody>
                  {topStateTbl.pageRows.map(r => { const isSt=stateFilter===r.state; return (
                    <tr key={r.state} onClick={()=>toggleFilter(stateFilter,r.state,setStateFilter)} className="an-tr-click" style={{ background:isSt?"#eff6ff":undefined,outline:isSt?"2px solid #2563eb":"none" }} title={`Drill into ${r.state}`}>
                      <td className="an-td-bold">{r.state}</td>
                      <td className="an-td-center">{r.proposals}</td>
                      <td className="an-td-center">
                        <span style={{ color:"#16a34a",fontWeight:700 }}>{r.approved}</span>
                      </td>
                      <td className="an-td-right an-td-bold" style={{ whiteSpace:"nowrap" }}>{inrL(r.budget)}</td>
                      <td className="an-td-center">{r.lead}</td>
                      <td className="an-td-center">{r.retail}</td>
                      <td className="an-td-right" style={{ whiteSpace:"nowrap", color: r.cac > 4000 ? "#dc2626" : "#374151", fontWeight: r.cac > 4000 ? 700 : 400 }}>
                        {inrL(r.cac)}
                        {r.cac > 4000 && " ⚠"}
                      </td>
                    </tr>
                  );})
                }
                </tbody>
              </table>
            </Section>

            <Section title="Top Activities by Budget" subtitle={`${activityRows.length} activity types`}>
              <div style={{ display:"flex",flexDirection:"column",gap:8 }}>
                {activityRows.slice(0,8).map(r => { const isAct=actFilter===r.name; return (
                  <div key={r.name}
                    className={`an-act-row an-clickable${isAct?" an-active-row":""}`}
                    onClick={()=>toggleFilter(actFilter,r.name,setActFilter)}
                    style={{ outline:isAct?"2px solid #2563eb":"none",borderRadius:8,cursor:"pointer" }}
                    title={`Filter by ${r.name}`}>
                    <div className="an-act-name">{r.name}</div>
                    <div style={{ display:"flex",flexDirection:"column",gap:2,flex:1 }}>
                      <Bar value={r.budget} max={maxActBudget} color="#2563eb" height={6}/>
                      <div className="an-act-meta">
                        <span>{inrL(r.budget)}</span>
                        <span>×{r.count}</span>
                        <span style={{ color:"#7c3aed" }}>Lead:{r.lead}</span>
                        <span style={{ color:"#16a34a" }}>Retail:{r.retail}</span>
                      </div>
                    </div>
                    <div className="an-act-badges">
                      {r.atl > 0 && <span className="an-badge-atl">ATL×{r.atl}</span>}
                      {r.btl > 0 && <span className="an-badge-btl">BTL×{r.btl}</span>}
                    </div>
                  </div>
                );})
              }
              </div>
            </Section>
          </div>
        </>
      )}

      {/* ════════════════════════════════════════════════════════════════════════
          REGION TAB
      ════════════════════════════════════════════════════════════════════════ */}
      {activeTab === "region" && (
        <>
          <Section title="State-wise Performance" subtitle={`${stateRows.length} states · all metrics · click a header to sort`}>
            <Pager page={regionTbl.page} pageSize={regionTbl.pageSize} total={regionTbl.total} onPage={regionTbl.setPage} onPageSize={regionTbl.setPageSize}/>
            <div className="an-table-wrap" id="an-region-wrap">
              <table className="an-table an-table-full">
                <thead><tr>
                  <th>#</th>
                  <SortTh k="state"          label="State"           {...spOf(regionTbl)}/>
                  <SortTh k="proposals"      label="Proposals"       align="center" {...spOf(regionTbl)}/>
                  <SortTh k="approved"       label="Approved"        align="center" {...spOf(regionTbl)}/>
                  <SortTh k="pendingCount"   label="Pending"         align="center" {...spOf(regionTbl)}/>
                  <SortTh k="budget"         label="Budget"          align="right"  {...spOf(regionTbl)}/>
                  <SortTh k="approvedBudget" label="Approved Budget" align="right"  {...spOf(regionTbl)}/>
                  <SortTh k="lead"           label="Lead Target"     align="center" {...spOf(regionTbl)}/>
                  <SortTh k="retail"         label="Retail Target"   align="center" {...spOf(regionTbl)}/>
                  <SortTh k="cac"            label="CAC"             align="right"  {...spOf(regionTbl)}/>
                  <SortTh k="rate"           label="Approval Rate"   {...spOf(regionTbl)}/>
                </tr></thead>
                <tbody>
                  {regionTbl.pageRows.map((r,i) => { const isSt2=stateFilter===r.state; const rate = r.rate;
                    return (
                      <tr key={r.state} onClick={()=>toggleFilter(stateFilter,r.state,setStateFilter)} className="an-tr-click" style={{ background:isSt2?"#eff6ff":undefined }} title={`Drill: ${r.state}`}>
                        <td className="an-td-muted">{(regionTbl.page-1)*regionTbl.pageSize+i+1}</td>
                        <td className="an-td-bold">{r.state}</td>
                        <td className="an-td-center">{r.proposals}</td>
                        <td className="an-td-center" style={{ color:"#16a34a",fontWeight:700 }}>{r.approved}</td>
                        <td className="an-td-center" style={{ color:"#f59e0b" }}>{r.pendingCount}</td>
                        <td className="an-td-right an-td-bold" style={{ whiteSpace:"nowrap" }}>{inrL(r.budget)}</td>
                        <td className="an-td-right" style={{ color:"#16a34a", whiteSpace:"nowrap" }}>{inrL(r.approvedBudget)}</td>
                        <td className="an-td-center">{r.lead}</td>
                        <td className="an-td-center">{r.retail}</td>
                        <td className="an-td-right" style={{ whiteSpace:"nowrap", color:r.cac>4000?"#dc2626":"#374151", fontWeight:r.cac>4000?700:400 }}>
                          {inrL(r.cac)}{r.cac>4000?" ⚠":""}
                        </td>
                        <td>
                          <div style={{ display:"flex",alignItems:"center",gap:6 }}>
                            <Bar value={rate} max={100} color={rate>=70?"#16a34a":rate>=40?"#f59e0b":"#dc2626"} height={6}/>
                            <span style={{ fontSize:11,fontWeight:700,color:rate>=70?"#16a34a":rate>=40?"#f59e0b":"#dc2626",minWidth:32 }}>{rate}%</span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={2} style={{ fontWeight:800,color:"#0a2540",padding:"8px 12px" }}>TOTAL</td>
                    <td className="an-td-center" style={{ fontWeight:700 }}>{filtered.length}</td>
                    <td className="an-td-center" style={{ fontWeight:700,color:"#16a34a" }}>{approved.length}</td>
                    <td className="an-td-center" style={{ fontWeight:700,color:"#f59e0b" }}>{pending.length}</td>
                    <td className="an-td-right" style={{ fontWeight:700, whiteSpace:"nowrap" }}>{inrL(totalBudget)}</td>
                    <td className="an-td-right" style={{ fontWeight:700,color:"#16a34a", whiteSpace:"nowrap" }}>{inrL(approvedBudget)}</td>
                    <td className="an-td-center" style={{ fontWeight:700 }}>{totalLead}</td>
                    <td className="an-td-center" style={{ fontWeight:700 }}>{totalRetail}</td>
                    <td className="an-td-right" style={{ fontWeight:700, whiteSpace:"nowrap" }}>{inrL(avgCac)}</td>
                    <td style={{ fontWeight:700,color:"#16a34a" }}>{approvalRate}%</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            {regionTbl.total > regionTbl.pageSize && <Pager page={regionTbl.page} pageSize={regionTbl.pageSize} total={regionTbl.total} onPage={regionTbl.setPage} onPageSize={regionTbl.setPageSize} scrollTo="#an-region-wrap"/>}
          </Section>

          {/* RSM-wise */}
          <Section title="RSM-wise Performance" subtitle="Top 12 RSMs by budget">
            <div style={{ display:"flex",flexDirection:"column",gap:6 }}>
              {rsmRows.map((r,i) => { const isRsm=rsmFilter===r.rsm; return (
                <div key={r.rsm}
                  className={`an-rsm-row an-clickable${isRsm?" an-active-row":""}`}
                  onClick={()=>toggleFilter(rsmFilter,r.rsm,setRsmFilter)}
                  style={{ outline:isRsm?"2px solid #2563eb":"none",cursor:"pointer" }}
                  title={`Filter by ${r.rsm}`}>
                  <div className="an-rsm-rank">{i+1}</div>
                  <div className="an-rsm-name">{r.rsm}</div>
                  <div style={{ flex:1 }}>
                    <Bar value={r.budget} max={maxRsmBudget} color="#2563eb"/>
                  </div>
                  <div className="an-rsm-stats">
                    <span className="an-rsm-budget">{inrL(r.budget)}</span>
                    <span className="an-rsm-meta">{r.proposals} props</span>
                    <span style={{ color:"#16a34a",fontSize:11,fontWeight:700 }}>{r.approved} approved</span>
                  </div>
                </div>
              );})
              }
            </div>
          </Section>
        </>
      )}

      {/* ════════════════════════════════════════════════════════════════════════
          ACTIVITY TAB
      ════════════════════════════════════════════════════════════════════════ */}
      {activeTab === "activity" && (
        <>
          {/* ATL vs BTL summary */}
          <div className="an-kpi-grid" style={{ gridTemplateColumns:"repeat(4,1fr)" }}>
            {(() => {
              const allActs = filtered.flatMap(p => p.activities);
              const atl = allActs.filter(a => (a as any).category === "ATL");
              const btl = allActs.filter(a => (a as any).category !== "ATL");
              const atlBudget = atl.reduce((s,a) => s+(a.budget||0),0);
              const btlBudget = btl.reduce((s,a) => s+(a.budget||0),0);
              return [
                <KPI key="tot" label="Total Activities"  value={String(allActs.length)} color="#0a2540" sub={`${activityRows.length} types`} active={activeKpi==="act_tot"} onClick={()=>toggleKpi("act_tot",()=>setActFilter(null),()=>setActFilter(null))}/>,
                <KPI key="atl" label="ATL Activities" value={String(atl.length)} color="#1e40af" sub={inrL(atlBudget)} active={activeKpi==="atl"} onClick={()=>toggleKpi("atl",()=>setActFilter("ATL_FILTER"),()=>setActFilter(null))}/>,
                <KPI key="btl" label="BTL Activities" value={String(btl.length)} color="#166534" sub={inrL(btlBudget)} active={activeKpi==="btl"} onClick={()=>toggleKpi("btl",()=>setActFilter("BTL_FILTER"),()=>setActFilter(null))}/>,
                <KPI key="cac" label="Overall CAC"       value={inrL(avgCac)}          color="#f59e0b" sub="avg per retail" active={activeKpi==="cac_act"} onClick={()=>toggleKpi("cac_act",()=>setActiveTab("budget"),()=>setActiveTab("activity"))}/>,
              ];
            })()}
          </div>

          <Section title="Activity Type Breakdown" subtitle="Budget, count and lead/retail by activity · click a header to sort">
            <Pager page={actTbl.page} pageSize={actTbl.pageSize} total={actTbl.total} onPage={actTbl.setPage} onPageSize={actTbl.setPageSize}/>
            <div className="an-table-wrap" id="an-activity-wrap">
              <table className="an-table an-table-full">
                <thead><tr>
                  <th>#</th>
                  <SortTh k="name"   label="Activity Name" {...spOf(actTbl)}/>
                  <SortTh k="count"  label="Count"         align="center" {...spOf(actTbl)}/>
                  <SortTh k="atl"    label="ATL"           align="center" {...spOf(actTbl)}/>
                  <SortTh k="btl"    label="BTL"           align="center" {...spOf(actTbl)}/>
                  <SortTh k="share"  label="Budget Share"  {...spOf(actTbl)}/>
                  <SortTh k="budget" label="Total Budget"  align="right"  {...spOf(actTbl)}/>
                  <SortTh k="lead"   label="Lead Target"   align="center" {...spOf(actTbl)}/>
                  <SortTh k="retail" label="Retail Target" align="center" {...spOf(actTbl)}/>
                  <SortTh k="cac"    label="CAC"           align="right"  {...spOf(actTbl)}/>
                </tr></thead>
                <tbody>
                  {actTbl.pageRows.map((r,i) => { const isAct2=actFilter===r.name; const cac = r.cac;
                    return (
                      <tr key={r.name} onClick={()=>toggleFilter(actFilter,r.name,setActFilter)} className="an-tr-click" style={{ background:isAct2?"#eff6ff":undefined }} title={`Drill: ${r.name}`}>
                        <td className="an-td-muted">{(actTbl.page-1)*actTbl.pageSize+i+1}</td>
                        <td className="an-td-bold">{r.name}</td>
                        <td className="an-td-center">{r.count}</td>
                        <td className="an-td-center">
                          {r.atl > 0 && <span className="an-badge-atl">ATL×{r.atl}</span>}
                        </td>
                        <td className="an-td-center">
                          {r.btl > 0 && <span className="an-badge-btl">BTL×{r.btl}</span>}
                        </td>
                        <td>
                          <div style={{ display:"flex",alignItems:"center",gap:6 }}>
                            <Bar value={r.budget} max={totalAllActBudget} color="#2563eb" height={6}/>
                            <span style={{ fontSize:11,color:"#64748b",minWidth:30 }}>{r.share}%</span>
                          </div>
                        </td>
                        <td className="an-td-right an-td-bold" style={{ whiteSpace:"nowrap" }}>{inrL(r.budget)}</td>
                        <td className="an-td-center">{r.lead}</td>
                        <td className="an-td-center">{r.retail}</td>
                        <td className="an-td-right" style={{ whiteSpace:"nowrap", color:cac>4000?"#dc2626":"#374151",fontWeight:cac>4000?700:400 }}>
                          {inrL(cac)}{cac>4000?" ⚠":""}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {actTbl.total > actTbl.pageSize && <Pager page={actTbl.page} pageSize={actTbl.pageSize} total={actTbl.total} onPage={actTbl.setPage} onPageSize={actTbl.setPageSize} scrollTo="#an-activity-wrap"/>}
          </Section>

          {/* Top dealers */}
          <Section title="Top Dealers by Budget" subtitle="Top 10 dealers">
            <div style={{ display:"flex",flexDirection:"column",gap:6 }}>
              {dealerRows.map((d,i) => { const isDlr=dealerFilter===d.dealer; return (
                <div key={d.dealer}
                  className={`an-rsm-row an-clickable${isDlr?" an-active-row":""}`}
                  onClick={()=>toggleFilter(dealerFilter,d.dealer,setDealerFilter)}
                  style={{ outline:isDlr?"2px solid #7c3aed":"none",cursor:"pointer" }}
                  title={`Filter by ${d.dealer}`}>
                  <div className="an-rsm-rank">{i+1}</div>
                  <div className="an-rsm-name" style={{ flex:2 }}>{d.dealer}</div>
                  <div style={{ flex:2 }}>
                    <Bar value={d.budget} max={maxDealerBudget} color="#7c3aed"/>
                  </div>
                  <div className="an-rsm-stats">
                    <span className="an-rsm-budget">{inrL(d.budget)}</span>
                    <span className="an-rsm-meta">{d.proposals} props</span>
                    <span style={{ color:"#7c3aed",fontSize:11 }}>Retail:{d.retail}</span>
                  </div>
                </div>
              );})}
            </div>
          </Section>
        </>
      )}

      {/* ════════════════════════════════════════════════════════════════════════
          BUDGET TAB
      ════════════════════════════════════════════════════════════════════════ */}
      {activeTab === "budget" && (
        <>
          <div className="an-kpi-grid" style={{ gridTemplateColumns:"repeat(4,1fr)" }}>
            <KPI label="Total Budget"     value={inrL(totalBudget)}   color="#2563eb" sub="all proposals" active={activeKpi==="b_total"} onClick={()=>toggleKpi("b_total",()=>setStatusFilter("All"),()=>setStatusFilter("All"))}/>
            <KPI label="Approved Budget"  value={inrL(approvedBudget)} color="#16a34a" sub={pct(approvedBudget,totalBudget)+"% of total"} active={activeKpi==="b_approved"} onClick={()=>toggleKpi("b_approved",()=>setStatusFilter("Approved"),()=>setStatusFilter("All"))}/>
            <KPI label="Pending Budget"   value={inrL(pending.reduce((s,p)=>s+p.totalBudget,0))} color="#f59e0b" sub="awaiting approval" active={activeKpi==="b_pending"} onClick={()=>toggleKpi("b_pending",()=>setStatusFilter("Pending"),()=>setStatusFilter("All"))}/>
            <KPI label="Average CAC"      value={inrL(avgCac)}        color="#7c3aed" sub="per retail unit" active={activeKpi==="b_cac"} onClick={()=>toggleKpi("b_cac",()=>{},()=>{})}/>
          </div>

          {/* Month budget table */}
          <Section title="Month-wise Budget Analysis" subtitle="Budget and lead breakdown per month · click a header to sort">
            <Pager page={monthTbl.page} pageSize={monthTbl.pageSize} total={monthTbl.total} onPage={monthTbl.setPage} onPageSize={monthTbl.setPageSize}/>
            <div className="an-table-wrap">
              <table className="an-table an-table-full">
                <thead><tr>
                  <SortTh k="monthIdx"  label="Month"         {...spOf(monthTbl)}/>
                  <SortTh k="proposals" label="Proposals"     align="center" {...spOf(monthTbl)}/>
                  <SortTh k="budget"    label="Budget Share"  {...spOf(monthTbl)}/>
                  <SortTh k="budget"    label="Total Budget"  align="right"  {...spOf(monthTbl)}/>
                  <SortTh k="lead"      label="Lead Target"   align="center" {...spOf(monthTbl)}/>
                  <SortTh k="retail"    label="Retail Target" align="center" {...spOf(monthTbl)}/>
                  <SortTh k="cpl"       label="CPL"           align="right"  {...spOf(monthTbl)}/>
                  <SortTh k="cac"       label="CAC"           align="right"  {...spOf(monthTbl)}/>
                </tr></thead>
                <tbody>
                  {monthTbl.pageRows.map(r => { const isMon2=monthFilter===r.month;
                    const cpl = r.cpl;
                    const cac = r.cac;
                    return (
                      <tr key={r.month} onClick={()=>setMonthFilter(isMon2?"All":r.month)} className="an-tr-click" style={{ background:isMon2?"#eff6ff":undefined }} title={`Drill: ${r.month}`}>
                        <td className="an-td-bold">{r.month}</td>
                        <td className="an-td-center">{r.proposals}</td>
                        <td>
                          <div style={{ display:"flex",alignItems:"center",gap:6 }}>
                            <Bar value={r.budget} max={maxMonthBudget} color="#2563eb" height={6}/>
                            <span style={{ fontSize:11,color:"#64748b",minWidth:30 }}>{pct(r.budget,totalBudget)}%</span>
                          </div>
                        </td>
                        <td className="an-td-right an-td-bold" style={{ whiteSpace:"nowrap" }}>{inrL(r.budget)}</td>
                        <td className="an-td-center">{r.lead}</td>
                        <td className="an-td-center">{r.retail}</td>
                        <td className="an-td-right" style={{ color:"#7c3aed", whiteSpace:"nowrap" }}>{inrL(cpl)}</td>
                        <td className="an-td-right" style={{ whiteSpace:"nowrap", color:cac>4000?"#dc2626":"#374151",fontWeight:cac>4000?700:400 }}>
                          {inrL(cac)}{cac>4000?" ⚠":""}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <td style={{ fontWeight:800,padding:"8px 12px" }}>TOTAL</td>
                    <td className="an-td-center" style={{ fontWeight:700 }}>{filtered.length}</td>
                    <td/>
                    <td className="an-td-right" style={{ fontWeight:700, whiteSpace:"nowrap" }}>{inrL(totalBudget)}</td>
                    <td className="an-td-center" style={{ fontWeight:700 }}>{totalLead}</td>
                    <td className="an-td-center" style={{ fontWeight:700 }}>{totalRetail}</td>
                    <td className="an-td-right" style={{ fontWeight:700,color:"#7c3aed", whiteSpace:"nowrap" }}>
                      {inrL(totalLead>0?Math.round(totalBudget/totalLead):0)}
                    </td>
                    <td className="an-td-right" style={{ fontWeight:700, whiteSpace:"nowrap" }}>{inrL(avgCac)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </Section>

          {/* CAC by state */}
          <Section title="CAC Analysis by State" subtitle="Cost per acquisition — flag >₹4,000">
            <div style={{ display:"flex",flexDirection:"column",gap:6 }}>
              {stateRows.filter(r => r.cac > 0).sort((a,b) => a.cac-b.cac).map((r,i) => { const isSt3=stateFilter===r.state; return (
                <div key={r.state} className={`an-rsm-row an-clickable${isSt3?" an-active-row":""}`} onClick={()=>toggleFilter(stateFilter,r.state,setStateFilter)} style={{ outline:isSt3?"2px solid #2563eb":"none",cursor:"pointer" }} title={`Drill: ${r.state}`}>
                  <div className="an-rsm-rank" style={{ color:r.cac>4000?"#dc2626":"#16a34a" }}>
                    {r.cac>4000?"⚠":i+1}
                  </div>
                  <div className="an-rsm-name">{r.state}</div>
                  <div style={{ flex:1 }}>
                    <Bar value={r.cac} max={Math.max(...stateRows.map(s=>s.cac),1)}
                      color={r.cac>4000?"#dc2626":"#16a34a"}/>
                  </div>
                  <div className="an-rsm-stats">
                    <span style={{ fontWeight:700,color:r.cac>4000?"#dc2626":"#16a34a" }}>{inrL(r.cac)}</span>
                    <span className="an-rsm-meta">Retail:{r.retail}</span>
                  </div>
                </div>
              );})}
            </div>
          </Section>
        </>
      )}

      {/* ════════════════════════════════════════════════════════════════════════
          DAILY ACTIVITY REPORT TAB  (mirrors DashboardPage daily-summary tab)
      ════════════════════════════════════════════════════════════════════════ */}
      {activeTab === "daily-activity" && (
        <>
        {reportSubTab === "summary" ? (
          <>
        {/* Search + filter bar for daily activity */}
        <div style={{ display:"flex",gap:8,marginBottom:12,flexWrap:"wrap",alignItems:"center" }}>
          <input value={dailySearch} onChange={e=>setDailySearch(e.target.value)}
            placeholder="🔍 Search dealer, location, state…"
            style={{ flex:"1 1 220px",height:36,padding:"0 12px",border:"1.5px solid #e2e8f0",
              borderRadius:8,fontSize:13,outline:"none",fontFamily:"inherit" }}/>
          {/* [BTL-2026-10-26] multi-select filters + custom date range */}
          <MultiSelectDropdown label="States" options={dailyStateOptions} value={dailyStateSel}
            onChange={(v)=>{ setDailyStateSel(v); setDailyDealerSel(prev=>prev.filter(d=>!v.length||liveDailySummary.some(r=>r.dealer===d&&v.includes(r.state)))); }} width={170}/>
          <MultiSelectDropdown label="Dealers" options={dailyDealerOptions} value={dailyDealerSel} onChange={setDailyDealerSel} width={200}/>
          <MultiSelectDropdown label="Activity Types" options={dailyActivityTypes.filter(t=>t!=="All")} value={dailyActTypeSel} onChange={setDailyActTypeSel} width={190}/>
          <div style={{ display:"flex",alignItems:"center",gap:6,height:36,padding:"0 8px",border:`1.5px solid ${dailyRangeActive?"#2563eb":"#e2e8f0"}`,
            borderRadius:8,background:dailyRangeActive?"#eff6ff":"#fff" }}>
            <span style={{ fontSize:11,color:"#64748b",fontWeight:700 }}>From</span>
            <input type="date" value={dailyFrom} max={dailyTo||undefined} onChange={e=>setDailyFrom(e.target.value)}
              style={{ border:"none",background:"transparent",fontSize:12,fontFamily:"inherit",outline:"none" }}/>
            <span style={{ fontSize:11,color:"#64748b",fontWeight:700 }}>To</span>
            <input type="date" value={dailyTo} min={dailyFrom||undefined} onChange={e=>setDailyTo(e.target.value)}
              style={{ border:"none",background:"transparent",fontSize:12,fontFamily:"inherit",outline:"none" }}/>
          </div>
          {(()=>{ const t=new Date(); const iso=(d:Date)=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
            const y=new Date(t); y.setDate(t.getDate()-1);
            const chip=(lbl:string,f:string,to:string)=>(
              <button key={lbl} type="button" onClick={()=>{setDailyFrom(f);setDailyTo(to);}}
                style={{ height:28,padding:"0 10px",borderRadius:14,border:"1px solid #e2e8f0",fontSize:11,fontWeight:600,cursor:"pointer",
                  background:dailyFrom===f&&dailyTo===to?"#0a2540":"#fff",color:dailyFrom===f&&dailyTo===to?"#fff":"#374151" }}>{lbl}</button>);
            return (<>{chip("Today",iso(t),iso(t))}{chip("Yesterday",iso(y),iso(y))}{chip("MTD",iso(new Date(t.getFullYear(),t.getMonth(),1)),iso(t))}</>);
          })()}
          {(dailySearch||dailyStateSel.length>0||dailyDealerSel.length>0||dailyActTypeSel.length>0||dailyRangeActive)&&(
            <button onClick={()=>{setDailySearch("");setDailyStateSel([]);setDailyDealerSel([]);setDailyActTypeSel([]);setDailyFrom("");setDailyTo("");}}
              style={{ height:36,padding:"0 14px",background:"none",border:"1.5px solid #e2e8f0",
                borderRadius:8,fontSize:12,cursor:"pointer",color:"#64748b" }}>Clear ✕</button>
          )}
          <span style={{ fontSize:12,color:"#64748b" }}>
            {filteredDailySummary.length} of {liveDailySummary.length} entries
          </span>
          <div style={{ marginLeft:"auto",display:"flex",alignItems:"center",gap:8 }}>
            {/* [BTL-2026-10-27] ONE Download menu: PPT · Excel · PDF in the Project-Towns report format, CSV = this table */}
            {pptBusy && <span className="an-busy-chip">⏳ {pptBusy}</span>}
            <DownloadReportButton
              filename="Daily_Activity_Report"
              title="Daily Activity Sheet Summary"
              subtitle={dailyFrom || dailyTo ? `${dailyFrom || "…"} to ${dailyTo || "…"}` : undefined}
              columns={dailySummaryExportColumns}
              rows={dsTbl.sorted as any}
              disabled={!!pptBusy}
              custom={{
                ppt:  () => exportDailyReport("ppt"),
                xlsx: () => exportDailyReport("xlsx"),
                pdf:  () => exportDailyReport("pdf"),
              }}
            />
          </div>
        </div>
        <div style={{ fontSize:11,color:"#64748b",margin:"-4px 0 10px" }}>
          📅 Dates follow the <b>Year / Month</b> filter at the top
          {dailyFrom || dailyTo ? <> — now <b>{dailyFrom ? dailyFrom.split("-").reverse().join(".") : "…"}</b> to <b>{dailyTo ? dailyTo.split("-").reverse().join(".") : "…"}</b></> : " — no date limit"}.
          {" "}PPT / PDF / Excel download this same period. Change From–To above for a custom range.
        </div>
        <Section title="Daily Activity Sheet Summary"
          subtitle={`Live · ${filteredDailySummary.length} activities · ${approved.length} approved proposals · click a header to sort`}>{liveDailySummary.length === 0 ? (
            <div style={{ textAlign:"center",padding:"60px 24px",color:"#9ca3af" }}>
              <div style={{ fontSize:40,marginBottom:12 }}>📅</div>
              <div style={{ fontWeight:700,fontSize:15,color:"#0a2540",marginBottom:6 }}>No post-activity data yet</div>
              <div style={{ fontSize:13 }}>Daily data appears here once RSMs fill post-activity entries for approved proposals.</div>
            </div>
          ) : (
            <>
              {/* Summary KPIs */}
              <div style={{ display:"grid",gridTemplateColumns:"repeat(7,1fr)",gap:10,marginBottom:16 }}>
                {[
                  {label:"Total Canopy",  value:String(dsTotals.canopy),      color:"#0a2540"},
                  {label:"Setup Count",   value:String(dsTotals.setupCount),  color:"#92400e"},
                  {label:"Enq Actual",    value:String(dsTotals.enquiryActual), color:"#16a34a"},
                  {label:"Hot",           value:String(dsTotals.hot),         color:"#dc2626"},
                  {label:"TD Actual",     value:String(dsTotals.trActual),      color:"#7c3aed"},
                  {label:"Retail MTD",    value:String(dsTotals.retailMtd),        color:"#f59e0b"},
                  // Retail Rate/Canopy = Σ Retail (daily) ÷ Σ Setup Count (Canopy)
                  {label:"Retail Rate/Canopy", value: dsTotals.setupCount>0
                    ? (Math.round((dsTotals.retailToday/dsTotals.setupCount)*10)/10).toFixed(1)
                    : "0.0", color:"#c2410c"},
                ].map(k=>(
                  <div key={k.label} className="an-kpi" style={{ borderTop:`3px solid ${k.color}` }}>
                    <div className="an-kpi-label">{k.label}</div>
                    <div className="an-kpi-value" style={{ color:k.color }}>{k.value}</div>
                  </div>
                ))}
              </div>

              {(()=>{
                // ── Excel-style banded colors (mirrors "Daily Summary Sheet" layout) ──
                const bandEnquiry = "#0e5f7a";   // dark teal
                const bandTestRide = "#0369a1";  // cyan-blue
                const bandBooking  = "#1d4ed8";  // blue
                const bandRetail   = "#c2410c";  // orange
                const bandLms      = "#be123c";  // rose
                const bandConv     = "#0891b2";  // cyan

                const perCanopyColor = (v:number) => v>=25?"#16a34a":v>=15?"#ca8a04":v>0?"#dc2626":"#94a3b8";
                const perCanopyBg    = (v:number) => v>=25?"#dcfce7":v>=15?"#fef9c3":v>0?"#fee2e2":"transparent";
                const convBg = (v:number) => v>=10?"#dcfce7":v>=5?"#fef9c3":"#fee2e2";
                const convColor = (v:number) => v>=10?"#166534":v>=5?"#854d0e":"#991b1b";
                const sp = spOf(dsTbl);
                const sub = (k: string, label: React.ReactNode, bg: string, color = "#e0f2fe") =>
                  <SortTh k={k} label={label} align="center" style={{ background:bg,color,fontSize:11 }} {...sp}/>;
                const top = (k: string, label: React.ReactNode, bg: string, align: "left"|"center" = "left") =>
                  <SortTh k={k} label={label} rowSpan={2} align={align} style={{ background:bg,color:"#fff",verticalAlign:"middle" }} {...sp}/>;

                return (
                  <>
                  <Pager page={dsTbl.page} pageSize={dsTbl.pageSize} total={dsTbl.total} onPage={dsTbl.setPage} onPageSize={dsTbl.setPageSize}/>
                  <div className="an-table-wrap" id="an-daily-wrap">
                    <table className="an-table an-table-full" style={{ minWidth:2000, borderCollapse:"separate", borderSpacing:0 }}>
                      <thead>
                        {/* Row 1 — grouped section bands */}
                        <tr>
                          {top("sr","Sr.No","#0a2540","center")}
                          {top("dealer","Dealer","#0a2540")}
                          {top("activityType","Activity Type","#0a2540")}
                          {top("location","Location","#0a2540")}
                          {top("state","State","#0a2540")}
                          <th colSpan={5} style={{ background:bandEnquiry,color:"#fff",padding:"6px 8px",textAlign:"center",borderBottom:"1px solid rgba(255,255,255,0.2)" }}>Enquiry</th>
                          <th colSpan={3} style={{ background:bandTestRide,color:"#fff",padding:"6px 8px",textAlign:"center",borderBottom:"1px solid rgba(255,255,255,0.2)" }}>Test Rides</th>
                          <th colSpan={2} style={{ background:bandBooking,color:"#fff",padding:"6px 8px",textAlign:"center",borderBottom:"1px solid rgba(255,255,255,0.2)" }}>Bookings</th>
                          <th colSpan={4} style={{ background:bandRetail,color:"#fff",padding:"6px 8px",textAlign:"center",borderBottom:"1px solid rgba(255,255,255,0.2)" }}>Retail</th>
                          {top("activityDay",<>Activity<br/>Day</>,"#334155","center")}
                          {top("closingStock",<>Closing<br/>Stock</>,"#334155","center")}
                          <th colSpan={3} style={{ background:bandLms,color:"#fff",padding:"6px 8px",textAlign:"center",borderBottom:"1px solid rgba(255,255,255,0.2)" }}>LMS</th>
                          {top("convPct","Conv%",bandConv,"center")}
                          {top("photos","Photos","#0a2540","center")}
                        </tr>
                        {/* Row 2 — individual column labels within each band (sortable) */}
                        <tr>
                          {sub("setupCount",<>Setup<br/>Count</>,bandEnquiry)}
                          {sub("enquiryPlanned","Planned",bandEnquiry)}
                          {sub("enquiryActual","Actual",bandEnquiry)}
                          {sub("perCanopy",<>Per<br/>Canopy</>,bandEnquiry)}
                          {sub("hot","Hot",bandEnquiry)}
                          {sub("trPlanned","Planned",bandTestRide)}
                          {sub("trActual","Actual",bandTestRide)}
                          {sub("trPerCanopy",<>Per<br/>Canopy</>,bandTestRide)}
                          {sub("bookToday","Today",bandBooking)}
                          {sub("bookInHand","In Hand",bandBooking)}
                          {sub("retailToday","Today",bandRetail,"#ffedd5")}
                          {sub("retailMtdAct",<>MTD Retail<br/>(Activity)</>,bandRetail,"#ffedd5")}
                          {sub("retailMtd","MTD",bandRetail,"#ffedd5")}
                          {sub("retailRatePerCanopy",<>Rate/<br/>Canopy</>,bandRetail,"#ffedd5")}
                          {sub("leads","Leads",bandLms,"#ffe4e6")}
                          {sub("punched","Punched",bandLms,"#ffe4e6")}
                          {sub("gap","Gap",bandLms,"#ffe4e6")}
                        </tr>
                      </thead>
                      <tbody>
                        {dsTbl.pageRows.map((row,i)=>(
                          <tr key={row.activityId} className="an-tr-click"
                            onClick={()=>{ setSelectedDealerDaily(row); setReportSubTab("dealer-daily"); }}
                            style={{ background:i%2===0?"#fff":"#f8fafc" }}
                            title={`View ${row.dealer} daily sheet`}>
                            <td className="an-td-muted">{row.sr}</td>
                            <td className="an-td-bold">{row.dealer}</td>
                            <td className="an-td-bold">{row.activityType}
                              {/* [BTL-2026-12-10] figures exist, but on dates outside From–To */}
                              {(()=>{ if (row.dailyEntries.length>0) return null;
                                const n=(row.allEntries??[]).filter(e=>Object.entries(e).some(([k,v])=>k!=="date"&&typeof v==="number"&&v>0)).length;
                                return n>0 ? <div style={{ fontSize:10,color:"#64748b",fontWeight:600,marginTop:2 }}>
                                  📅 {n} day{n!==1?"s":""} entered outside the selected dates — click to view</div> : null; })()}
                              {/* [BTL-2026-12-08] post-activity status */}
                              <div style={{ marginTop:3 }}>
                                <span style={{ fontSize:10,fontWeight:700,padding:"1px 7px",borderRadius:9,whiteSpace:"nowrap",
                                  background:row.postDone?"#ccfbf1":"#ffedd5",color:row.postDone?"#0f766e":"#c2410c" }}>
                                  {row.postDone?"✓ Post-activity submitted":"⏳ Post-activity pending"}</span>
                              </div>
                            </td>
                            <td style={{ fontSize:11,color:"#6b7280" }}>{row.location}</td>
                            <td style={{ fontSize:11 }}>{row.state}</td>
                            {/* Enquiry */}
                            <td className="an-td-center" style={{ fontWeight:700,background:"#fefce8" }}>{row.setupCount||"—"}</td>
                            <td className="an-td-center" style={{ color:"#0369a1" }}>{row.enquiryPlanned||"—"}</td>
                            <td className="an-td-center" style={{ fontWeight:700,color:"#0e7490" }}>{row.enquiryActual||"—"}</td>
                            <td className="an-td-center" style={{ fontWeight:700,background:perCanopyBg(row.perCanopy),color:perCanopyColor(row.perCanopy) }}>{row.perCanopy||"—"}</td>
                            <td className="an-td-center" style={{ color:row.hot>0?"#dc2626":"#94a3b8",fontWeight:row.hot>0?700:400 }}>{row.hot||"—"}</td>
                            {/* Test Rides */}
                            <td className="an-td-center" style={{ color:"#0369a1" }}>{row.trPlanned||"—"}</td>
                            <td className="an-td-center" style={{ fontWeight:700,color:"#0369a1" }}>{row.trActual||"—"}</td>
                            <td className="an-td-center" style={{ fontWeight:700,background:perCanopyBg(row.trPerCanopy),color:perCanopyColor(row.trPerCanopy) }}>{row.trPerCanopy||"—"}</td>
                            {/* Bookings */}
                            <td className="an-td-center" style={{ color:"#1d4ed8",fontWeight:row.bookToday>0?700:400 }}>{row.bookToday||"—"}</td>
                            <td className="an-td-center" style={{ color:"#1d4ed8" }}>{row.bookInHand||"—"}</td>
                            {/* Retail */}
                            <td className="an-td-center" style={{ color:"#c2410c",fontWeight:700 }}>{row.retailToday||"—"}</td>
                            <td className="an-td-center" style={{ color:"#c2410c" }}>{row.retailMtdAct||"—"}</td>
                            <td className="an-td-center" style={{ color:"#c2410c",fontWeight:700 }}>{row.retailMtd||"—"}</td>
                            <td className="an-td-center" style={{ fontWeight:700,background:row.retailRatePerCanopy>=1?"#dcfce7":row.retailRatePerCanopy>0?"#fef9c3":"#fee2e2",color:row.retailRatePerCanopy>=1?"#166534":row.retailRatePerCanopy>0?"#854d0e":"#991b1b" }}>{row.retailRatePerCanopy||"0.0"}</td>
                            {/* Activity Day / Closing Stock */}
                            <td className="an-td-center" style={{ color:"#64748b" }}>{row.activityDay||"—"}</td>
                            <td className="an-td-center" style={{ color:"#64748b" }}>{row.closingStock||"—"}</td>
                            {/* LMS */}
                            <td className="an-td-center" style={{ color:"#be123c" }}>{row.leads||"—"}</td>
                            <td className="an-td-center" style={{ color:"#be123c",fontWeight:700 }}>{row.punched||"—"}</td>
                            <td className="an-td-center" style={{ color:"#be123c" }}>{row.gap||"0"}</td>
                            {/* Conv% */}
                            <td className="an-td-center" style={{ fontWeight:700,background:convBg(row.convPct),color:convColor(row.convPct) }}>{row.convPct}%</td>
                            {/* Photos */}
                            <td className="an-td-center">
                              {(row as any).photos>0?<span style={{ color:"#16a34a",fontWeight:700,fontSize:11 }}>📸 {(row as any).photos}</span>:<span style={{ color:"#e2e8f0",fontSize:11 }}>—</span>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr>
                          <td colSpan={5} style={{ padding:"8px 12px",fontWeight:800,color:"#0a2540",background:"#fce7d6" }}>Total ({filteredDailySummary.length})</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>{dsTotals.setupCount}</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>{dsTotals.enquiryPlanned}</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>{dsTotals.enquiryActual}</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>{dsTotals.perCanopy}</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>{dsTotals.hot}</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>{dsTotals.trPlanned}</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>{dsTotals.trActual}</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>{dsTotals.trPerCanopy}</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>{dsTotals.bookToday}</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>{dsTotals.bookInHand}</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>{dsTotals.retailToday}</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>{dsTotals.retailMtdAct}</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>{dsTotals.retailMtd}</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>
                            {dsTotals.setupCount>0?(Math.round((dsTotals.retailMtd/dsTotals.setupCount)*10)/10):"0.0"}
                          </td>
                          <td style={{ background:"#fce7d6" }}/>
                          <td style={{ background:"#fce7d6" }}/>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>{dsTotals.leads}</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>{dsTotals.punched}</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>{dsTotals.gap}</td>
                          <td className="an-td-center" style={{ fontWeight:700,color:"#0a2540",background:"#fce7d6" }}>
                            {dsTotals.convPct}%
                          </td>
                          <td style={{ background:"#fce7d6" }}/>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  {dsTbl.total > dsTbl.pageSize && <Pager page={dsTbl.page} pageSize={dsTbl.pageSize} total={dsTbl.total} onPage={dsTbl.setPage} onPageSize={dsTbl.setPageSize} scrollTo="#an-daily-wrap"/>}
                  </>
                );
              })()}
            </>
          )}
        </Section>
        </>
        ) : (
      // ── dealer detail view, shown when reportSubTab === "dealer-daily" ──
      selectedDealerDaily && (
        <>
          {anGallery && <MediaGallery items={anGallery.items} index={anGallery.index} title={anGallery.title} onClose={() => setAnGallery(null)}/>}

          <div style={{ marginBottom:14, display:"flex", justifyContent:"space-between", alignItems:"center", gap:12, flexWrap:"wrap" }}>
             <button
              onClick={() => { setReportSubTab("summary"); setSelectedDealerDaily(null); }}
              style={{ background:"#f1f5f9", border:"1px solid #e2e8f0", borderRadius:7,
                padding:"6px 14px", fontSize:12, fontWeight:600, cursor:"pointer", color:"#374151" }}>
              ← Back to summary
            </button>
            <span style={{ fontSize:12, color:"#64748b" }}>
              {selectedDealerDaily.state} · {selectedDealerDaily.activityType} ·{" "}
              {dailyFrom || dailyTo
                ? <>{dailyFrom ? dailyFrom.split("-").reverse().join(".") : "…"} to {dailyTo ? dailyTo.split("-").reverse().join(".") : "today"}</>
                : "All dates up to today"} · incl. photo / invoice upload days
            </span>
            {renderDailyRangeBar()}
            <div style={{ marginLeft:"auto" }}>
              <DownloadReportButton
                filename={`${selectedDealerDaily.dealer.replace(/[^a-z0-9]/gi,"_")}_Daily_Activity`}
                title={`${selectedDealerDaily.dealer}, ${selectedDealerDaily.location} — Daily Activity`}
                columns={dealerDailyExportColumns.map((c) => c.key === "setupCount"
                  ? { ...c, header: selectedDealerDaily.activityType || c.header } : c)}
                rows={sheetEntries.map((entry) => ({
                  date: entry.date,
                  openingStock: entry.openingStock || 0,
                  setupCount: entry.setupCount || 0,
                  enquiryPlanned: entry.enquiryPlanned || 0,
                  enquiryActual: entry.enquiryActual || 0,
                  walkIn: entry.walkIn || 0,
                  inLms: entry.inLms || 0,
                  enquiryGap: entry.enquiryGap || 0,
                  enquiryHot: entry.enquiryHot || 0,
                  revisedHot: entry.revisedHot || 0,
                  testDrivePlanned: entry.testDrivePlanned || 0,
                  testDriveActual: entry.testDriveActual || 0,
                  bookingActual: entry.bookingActual || 0,
                  bookingInHand: entry.bookingInHand || 0,
                  retailMtdActivity: entry.retailMtdActivity || 0,
                  retailMtd: entry.retailMtd || 0,
                }))}
              />
            </div>
          </div>

          {/* ── Everything below (banner, KPI cards, table) is computed from
              ONE shared `totals` object so the KPI cards, the Total row, and
              the Avg row always agree. Totals cover ALL days, not just the page. ── */}
          {(() => {
            const entries = sheetEntries;   // [BTL-2026-12-10] full history, not the From–To slice
            // [BTL-2026-10-27b] photos grouped by LOCAL (IST) date → day counts + "other dates" = Total
            const inSheet = (m: ProofMedia) => { const d = toLocalIso(m.capturedAt); return inDailyRange(d) && notFuture(d); };
            const sheetPhotos = selectedDealerDaily.allMedia
              .filter(m => inSheet(m) && (isImageType(m.fileType) || isVideoType(m.fileType)))
              .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
            const sheetFiles = selectedDealerDaily.allMedia.filter(m => inSheet(m) && !isImageType(m.fileType) && !isVideoType(m.fileType));
            const entryDates = new Set(entries.map(e => (e.date || "").slice(0, 10)));
            const photosOn = (d: string) => sheetPhotos.filter(m => toLocalIso(m.capturedAt) === d);
            const filesOn  = (d: string) => sheetFiles.filter(m => toLocalIso(m.capturedAt) === d);
            const otherDayPhotos = sheetPhotos.filter(m => !entryDates.has(toLocalIso(m.capturedAt)));
            const sheetName = `${selectedDealerDaily.dealer}, ${selectedDealerDaily.location}`;
            const openGallery = (items: ProofMedia[], start: ProofMedia | number, title: string) =>
              setAnGallery({ items, index: typeof start === "number" ? start : Math.max(0, items.indexOf(start)), title });
            const dayCount = entries.length || 1;
            const sum = (fn: (e: DailyEntry) => number) => entries.reduce((s,e)=>s+(fn(e)||0),0);
            const lastNonZero = (fn: (e: DailyEntry) => number) => {
              const found = [...entries].reverse().find(e => (fn(e)||0) > 0);
              return found ? fn(found) : 0;
            };

            // ── Same field set + same totals logic as ApproverDashboard's
            // Post-Activity History table. ──
            const totals = {
              openingStock: lastNonZero(e => e.openingStock || 0),
              canopy:       sum(e => e.setupCount || 0),
              planned:      sum(e => e.enquiryPlanned),
              actual:       sum(e => e.enquiryActual),
              walkIn:       sum(e => e.walkIn || 0),
              inLms:        sum(e => e.inLms || 0),
              gap:          sum(e => e.enquiryGap || 0),
              hot:          sum(e => e.enquiryHot || 0),
              revisedHot:   sum(e => e.revisedHot || 0),
              tdPlanned:    sum(e => e.testDrivePlanned),
              tdActual:     sum(e => e.testDriveActual),
              bookToday:    sum(e => e.bookingActual),
              bookInHand:   sum(e => e.bookingInHand || 0),
              retail:       sum(e => e.retailMtdActivity || 0),
              retailMtd:    sum(e => e.retailMtd || 0),
            };

            const avgRow = {
              canopy:     Math.round((totals.canopy / dayCount) * 10) / 10,
              planned:    Math.round(totals.planned / dayCount),
              actual:     Math.round(totals.actual / dayCount),
              walkIn:     Math.round((totals.walkIn / dayCount) * 10) / 10,
              inLms:      Math.round((totals.inLms / dayCount) * 10) / 10,
              gap:        Math.round((totals.gap / dayCount) * 10) / 10,
              hot:        Math.round((totals.hot / dayCount) * 10) / 10,
              revisedHot: Math.round((totals.revisedHot / dayCount) * 10) / 10,
              tdPlanned:  Math.round(totals.tdPlanned / dayCount),
              tdActual:   Math.round(totals.tdActual / dayCount),
              bookToday:  Math.round((totals.bookToday / dayCount) * 10) / 10,
              bookInHand: Math.round((totals.bookInHand / dayCount) * 10) / 10,
              retail:     Math.round((totals.retail / dayCount) * 10) / 10,
              retailMtd:  Math.round((totals.retailMtd / dayCount) * 10) / 10,
            };

            const ddSp = spOf(ddTbl);
            // sortable sub-header (light blue) / sortable rowSpan header
            const th = (k: string, label:React.ReactNode, extra:React.CSSProperties = {}) => (
              <SortTh k={k} label={label} align="center"
                style={{ fontSize:11, fontWeight:700, border:"1px solid #cbd5e1", background:"#bfdbfe", color:"#0a2540", ...extra }} {...ddSp}/>
            );
            const td = (val: React.ReactNode, extra:React.CSSProperties = {}) => (
              <td style={{ padding:"5px 8px", fontSize:12, textAlign:"center",
                border:"1px solid #e2e8f0", ...extra }}>{val ?? ""}</td>
            );

            return (
              <>
                {/* ── Title banner ── */}
                <div style={{
                  background:"#0a2540", borderRadius:8,
                  padding:"14px 28px", textAlign:"center", marginBottom:16,
                  boxShadow:"0 4px 10px rgba(22,163,74,0.25)"
                }}>
                  <span style={{ color:"#fff", fontWeight:800, fontSize:20, letterSpacing:"0.02em" }}>
                    {selectedDealerDaily.dealer}, {selectedDealerDaily.location}
                  </span>
                </div>

                {/* ── KPI summary cards ── */}
                <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fill,minmax(140px,1fr))", gap:10, marginBottom:16 }}>
                  {[
                    { label:selectedDealerDaily.activityType||"Canopy", value: totals.canopy },
                    { label:"Opening Stock", value: totals.openingStock },
                    { label:"Enq Actual", value: totals.actual },
                    { label:"Walk In", value: totals.walkIn },
                    { label:"In LMS", value: totals.inLms },
                    { label:"Gap", value: totals.gap },
                    { label:"Hot", value: totals.hot },
                    { label:"Revised Hot", value: totals.revisedHot },
                    { label:"TD Actual", value: totals.tdActual },
                    { label:"Booking In Hand", value: totals.bookInHand },
                    { label:"Retail", value: totals.retail },
                    { label:"MTD Retail", value: totals.retailMtd },
                    { label:"Retail Rate/Canopy", value: totals.canopy > 0
                          ? (Math.round((totals.retail / totals.canopy) * 10) / 10).toFixed(1)
                          : "0.0" },
                    { label:"Activity Days", value: entries.length },
                    { label:"Photos", value: sheetPhotos.length },
                  ].map((f) => (
                    <div key={f.label} style={{ background:"#fff", border:"1px solid #e2e8f0", borderRadius:8, padding:"10px 12px" }}>
                      <div style={{ fontSize:10, color:"#6b7280", fontWeight:700, textTransform:"uppercase", letterSpacing:"0.05em" }}>{f.label}</div>
                      <div style={{ fontSize:18, fontWeight:700, color:"#0a2540", marginTop:4 }}>{f.value}</div>
                    </div>
                  ))}
                </div>

                {entries.length === 0 ? (
                  <div className="an-card" style={{ textAlign:"center",padding:"40px 20px",color:"#9ca3af" }}>
                    <div style={{ fontSize:32,marginBottom:10 }}>📋</div>
                    <div style={{ fontWeight:700,fontSize:14,color:"#0a2540" }}>No post-activity figures or uploads for the selected dates</div>
                    {(selectedDealerDaily.allEntries?.length ?? 0) > 0 && (dailyFrom || dailyTo) && (
                      <button type="button" onClick={() => { setDailyFrom(""); setDailyTo(""); }}
                        style={{ marginTop:10,height:30,padding:"0 14px",borderRadius:15,border:"1px solid #2563eb",background:"#eff6ff",
                          color:"#1d4ed8",fontSize:12,fontWeight:700,cursor:"pointer" }}>Show all dates</button>)}
                  </div>
                ) : (
              <>
              <Pager page={ddTbl.page} pageSize={ddTbl.pageSize} total={ddTbl.total} onPage={ddTbl.setPage} onPageSize={ddTbl.setPageSize}/>
              <div className="an-table-wrap" id="an-dealer-daily-wrap">
                <table style={{ width:"100%", borderCollapse:"collapse", minWidth:1700, background:"#fff" }}>
                  <thead>
                    {/* Row 0 — dealer / BG member strip */}
                    <tr>
                      <th colSpan={2} style={{ background:"#e5e7eb", padding:"6px 8px", fontWeight:700,
                        fontSize:13, textAlign:"left", border:"1px solid #cbd5e1" }}>
                        {selectedDealerDaily.dealer}, {selectedDealerDaily.location}
                      </th>
                      <th colSpan={13} style={{ background:"#e5e7eb", border:"1px solid #cbd5e1" }}/>
                      <th colSpan={2} style={{ background:"#e5e7eb", padding:"6px 8px", fontWeight:700,
                        fontSize:13, textAlign:"center", border:"1px solid #cbd5e1" }}>
                        BG- {selectedDealerDaily.bgMember || "—"}
                      </th>
                    </tr>
                    {/* Row 1 — grouped bands */}
                    <tr>
                      <SortTh k="date" label="Date" rowSpan={2} align="center"
                        style={{ background:"#93c5fd", fontSize:11, fontWeight:700, border:"1px solid #cbd5e1", color:"#0a2540" }} {...ddSp}/>
                      <SortTh k="openingStock" label={<>Opening<br/>Stock</>} rowSpan={2} align="center"
                        style={{ background:"#e2e8f0", fontSize:11, fontWeight:700, border:"1px solid #cbd5e1", color:"#0a2540" }} {...ddSp}/>
                      <th colSpan={8} style={{ background:"#93c5fd", padding:"5px 8px", fontSize:12,
                        fontWeight:700, textAlign:"center", border:"1px solid #cbd5e1" }}>Enquiry</th>
                      <th colSpan={2} style={{ background:"#fbbf24", padding:"5px 8px", fontSize:12,
                        fontWeight:700, textAlign:"center", border:"1px solid #cbd5e1" }}>Test Drive</th>
                      <th colSpan={2} style={{ background:"#93c5fd", padding:"5px 8px", fontSize:12,
                        fontWeight:700, textAlign:"center", border:"1px solid #cbd5e1" }}>Booking</th>
                      <th colSpan={2} style={{ background:"#fbbf24", padding:"5px 8px", fontSize:12,
                        fontWeight:700, textAlign:"center", border:"1px solid #cbd5e1" }}>Retail</th>
                      <th rowSpan={2} style={{ background:"#c4b5fd", padding:"6px 8px", fontSize:11,
                        fontWeight:700, textAlign:"center", border:"1px solid #cbd5e1" }}>Media</th>
                    </tr>
                    <tr>
                      {th("setupCount",selectedDealerDaily.activityType||"Canopy")}{th("enquiryPlanned","Planned")}{th("enquiryActual","Actual")}{th("walkIn","Walk in")}
                      {th("inLms","In LMS")}{th("enquiryGap","Gap")}{th("enquiryHot","Hot")}{th("revisedHot","Revised Hot")}
                      {th("testDrivePlanned","Planned")}{th("testDriveActual","Actual")}
                      {th("bookingActual","Today")}{th("bookingInHand","In hand")}
                      {th("retailMtdActivity","Retail")}{th("retailMtd","MTD Retail")}
                    </tr>
                  </thead>
                  <tbody>
                    {ddTbl.pageRows.map((entry, i) => {
                      const photosOnDay   = photosOn((entry.date || "").slice(0, 10));   // [BTL-2026-10-27b]
                      const invoicesOnDay = filesOn((entry.date || "").slice(0, 10));
                      const hasData = entry.enquiryActual>0||entry.testDriveActual>0||entry.bookingActual>0||(entry.retailMtdActivity||0)>0||photosOnDay.length>0||invoicesOnDay.length>0;
                      const gapColor = (entry.enquiryGap||0) < 0 ? "#dc2626" : (entry.enquiryGap||0) > 0 ? "#16a34a" : "#64748b";
                      return (
                        <tr key={entry.date} style={{ background:i%2===0?"#fff":"#f8fafc", opacity:hasData?1:0.6 }}>
                          {td(entry.date, { textAlign:"left", fontWeight:600, color:"#374151", whiteSpace:"nowrap" })}
                          {td(entry.openingStock || "", { color:"#374151" })}
                          {td(entry.setupCount || "", { fontWeight:700, background:"#fefce8" })}
                          {td(entry.enquiryPlanned || 0)}
                          {td(entry.enquiryActual || "", { fontWeight:700 })}
                          {td(entry.walkIn || "", { color:"#166534" })}
                          {td(entry.inLms || "", { color:"#166534", fontWeight:700 })}
                          {td(entry.enquiryGap ?? 0, { color:gapColor, fontWeight:700 })}
                          {td(entry.enquiryHot || "", { color:(entry.enquiryHot||0)>0?"#b91c1c":undefined, fontWeight:(entry.enquiryHot||0)>0?700:400 })}
                          {td(entry.revisedHot || "", { color:(entry.revisedHot||0)>0?"#b91c1c":undefined, fontWeight:(entry.revisedHot||0)>0?700:400 })}
                          {td(entry.testDrivePlanned || 0)}
                          {td(entry.testDriveActual || "", { fontWeight:700 })}
                          {td(entry.bookingActual || "", { color:"#1d4ed8", fontWeight:(entry.bookingActual||0)>0?700:400 })}
                          {td(entry.bookingInHand || "", { color:"#7c3aed", fontWeight:700 })}
                          {td(entry.retailMtdActivity || "", { color:"#c2410c", fontWeight:700 })}
                          {td(entry.retailMtd || "", { color:"#92400e", fontWeight:700 })}
                          {td(
                            <div className="an-media-cell">
                              {photosOnDay.slice(0, 3).map(m => (
                                <MediaThumb key={m.id} m={m} size={30}
                                  onClick={() => openGallery(photosOnDay, m, `${sheetName} · ${entry.date}`)}/>
                              ))}
                              {photosOnDay.length > 3 && (
                                <button type="button" className="an-media-more" title={`View all ${photosOnDay.length} photos of ${entry.date}`}
                                  onClick={() => openGallery(photosOnDay, 3, `${sheetName} · ${entry.date}`)}>+{photosOnDay.length - 3}</button>
                              )}
                              {invoicesOnDay.length > 0 && (
                                <button type="button" className="an-media-more an-media-more--file" title={`${invoicesOnDay.length} invoice / file(s)`}
                                  onClick={() => openGallery(invoicesOnDay, 0, `${sheetName} · ${entry.date} · invoices`)}>🧾{invoicesOnDay.length}</button>
                              )}
                              {photosOnDay.length === 0 && invoicesOnDay.length === 0 && <span style={{ color:"#cbd5e1",fontSize:10 }}>—</span>}
                            </div>
                          )}
                        </tr>
                      );
                    })}

                    {/* ── Total row (all days) ── */}
                    <tr style={{ background:"#93c5fd", fontWeight:800 }}>
                      {td("Total", { textAlign:"left", background:"#93c5fd" })}
                      {td(totals.openingStock, { background:"#93c5fd" })}
                      {td(totals.canopy, { background:"#93c5fd" })}
                      {td(totals.planned, { background:"#93c5fd" })}
                      {td(totals.actual, { background:"#93c5fd" })}
                      {td(totals.walkIn, { background:"#93c5fd" })}
                      {td(totals.inLms, { background:"#93c5fd" })}
                      {td(totals.gap, { background:"#93c5fd" })}
                      {td(totals.hot, { background:"#93c5fd" })}
                      {td(totals.revisedHot, { background:"#93c5fd" })}
                      {td(totals.tdPlanned, { background:"#93c5fd" })}
                      {td(totals.tdActual, { background:"#93c5fd" })}
                      {td(totals.bookToday, { background:"#93c5fd" })}
                      {td(totals.bookInHand, { background:"#93c5fd" })}
                      {td(totals.retail, { background:"#93c5fd" })}
                      {td(totals.retailMtd, { background:"#93c5fd" })}
                      {td(sheetPhotos.length > 0
                        ? <button type="button" className="an-media-total" title="View all photos of this sheet"
                            onClick={() => openGallery(sheetPhotos, 0, `${sheetName} · all photos`)}>📸 {sheetPhotos.length} · View all</button>
                        : "📸 0", { background:"#93c5fd", fontSize:10 })}
                    </tr>

                    {/* ── Average row (all days) ── */}
                    <tr style={{ fontWeight:700 }}>
                      {td("Average", { textAlign:"left" })}
                      {td("—", { fontSize:10, color:"#94a3b8" })}
                      {td(avgRow.canopy, { background:"#fef9c3" })}
                      {td(avgRow.planned, { background:"#fef9c3" })}
                      {td(avgRow.actual, { background:"#fef9c3" })}
                      {td(avgRow.walkIn, { background:"#fef9c3" })}
                      {td(avgRow.inLms, { background:"#fef9c3" })}
                      {td(avgRow.gap, { background:"#fef9c3" })}
                      {td(avgRow.hot, { background:"#fef9c3" })}
                      {td(avgRow.revisedHot, { background:"#fef9c3" })}
                      {td(avgRow.tdPlanned, { background:"#fef9c3" })}
                      {td(avgRow.tdActual, { background:"#fef9c3" })}
                      {td(avgRow.bookToday, { background:"#fef9c3" })}
                      {td(avgRow.bookInHand, { background:"#fef9c3" })}
                      {td(avgRow.retail, { background:"#fef9c3" })}
                      {td(avgRow.retailMtd, { background:"#fef9c3" })}
                      {td(otherDayPhotos.length > 0
                        ? <button type="button" className="an-media-more an-media-more--other"
                            title="Photos whose capture date has no row in this sheet"
                            onClick={() => openGallery(otherDayPhotos, 0, `${sheetName} · other dates`)}>📅 {otherDayPhotos.length} on other dates</button>
                        : "—", { fontSize:10, color:"#94a3b8" })}
                    </tr>
                  </tbody>
                </table>
              </div>
              {ddTbl.total > ddTbl.pageSize && <Pager page={ddTbl.page} pageSize={ddTbl.pageSize} total={ddTbl.total} onPage={ddTbl.setPage} onPageSize={ddTbl.setPageSize} scrollTo="#an-dealer-daily-wrap"/>}
              </>
                )}
              </>
            );
          })()}
        </>
      )
    )}
    </>
)}

      {/* ════════════════════════════════════════════════════════════════════════
          LEAD REPORT TAB
      ════════════════════════════════════════════════════════════════════════ */}
      {activeTab === "lead-report" && (
        <Section title="Lead Report — State-wise"
          subtitle="Planned vs Actual leads by source · click a header to sort"
          action={
            <div style={{ display:"flex", alignItems:"center", gap:10 }}>
              {lmsLeadReportLoading && <span style={{ fontSize:11, color:"#64748b" }}>⏳ Syncing LMS data…</span>}
              {lmsLeadReportError && <span style={{ fontSize:11, color:"#dc2626" }} title={lmsLeadReportError}>⚠ LMS sync failed — showing local estimate</span>}
              {!lmsLeadReportLoading && !lmsLeadReportError && lmsLeadReport && (
                <span style={{ fontSize:11, background:"#dcfce7", color:"#166534", padding:"3px 10px", borderRadius:20, fontWeight:700 }}>
                  🟢 Live from LMS
                </span>
              )}
              <DownloadReportButton
                filename="Lead_Report_Statewise"
                title="Lead Report — State-wise"
                columns={leadReportExportColumns}
                rows={leadTbl.sorted}
              />
            </div>
          }>
          <Pager page={leadTbl.page} pageSize={leadTbl.pageSize} total={leadTbl.total} onPage={leadTbl.setPage} onPageSize={leadTbl.setPageSize}/>
          <div className="an-table-wrap" id="an-lead-wrap">
            <table className="an-table an-table-full">
              <thead>
                {(() => {
                  const sp = spOf(leadTbl);
                  const big = (k: string, label: React.ReactNode, color: string, align: "left"|"center" = "center") =>
                    <SortTh k={k} label={label} rowSpan={2} align={align} style={{ color, verticalAlign:"middle", fontSize:11 }} {...sp}/>;
                  const small = (k: string, label: string) =>
                    <SortTh key={k} k={k} label={label} align="center" style={{ fontSize:9, color:"#94a3b8" }} {...sp}/>;
                  return (<>
                    <tr style={{ background:"#0a2540" }}>
                      {big("state","State","#e2e8f0","left")}
                      {big("leadsMonthTarget",<>Leads Month<br/>Target</>,"#fde68a")}
                      {big("leadsMtdTarget",<>Leads MTD<br/>Target</>,"#fde68a")}
                      <th colSpan={3} style={{ padding:"6px 8px",color:"#93c5fd",textAlign:"center",borderBottom:"1px solid #1e3a5f" }}>Walk-in</th>
                      <th colSpan={3} style={{ padding:"6px 8px",color:"#6ee7b7",textAlign:"center",borderBottom:"1px solid #1e3a5f" }}>BTL</th>
                      <th colSpan={3} style={{ padding:"6px 8px",color:"#c4b5fd",textAlign:"center",borderBottom:"1px solid #1e3a5f" }}>Referral</th>
                      <th colSpan={3} style={{ padding:"6px 8px",color:"#f472b6",textAlign:"center",borderBottom:"1px solid #1e3a5f" }}>ATL</th>
                      <th colSpan={3} style={{ padding:"6px 8px",color:"#fbbf24",textAlign:"center",borderBottom:"1px solid #1e3a5f" }}>Digital</th>
                      {big("totalReceived",<>Total Leads<br/>Received</>,"#e2e8f0")}
                      {big("variance",<>Leads<br/>Variance</>,"#e2e8f0")}
                      {big("achPct",<>Leads<br/>Ach%</>,"#67e8f9")}
                      {big("achPctMtd",<>Leads<br/>Ach% MTD</>,"#67e8f9")}
                      {big("retailTarget",<>Retail<br/>Target</>,"#fca5a5")}
                      {big("mtdRetailTarget",<>MTD Retail<br/>Target</>,"#e2e8f0")}
                      {big("mtdRetailAchieved",<>MTD Retail<br/>Achieved</>,"#e2e8f0")}
                      {big("mtdRetailAchPct",<>MTD Retail<br/>Ach%</>,"#86efac")}
                      {big("retailEnqPct",<>Retails/<br/>Enquiries%</>,"#86efac")}
                    </tr>
                    <tr style={{ background:"#0f172a" }}>
                      {small("walkinTarget","Tgt")}{small("walkinMtdT","MTD-T")}{small("walkinMtdA","MTD-A")}
                      {small("btlTarget","Tgt")}{small("btlMtdT","MTD-T")}{small("btlMtdA","MTD-A")}
                      {small("referralTarget","Tgt")}{small("referralMtdT","MTD-T")}{small("referralMtdA","MTD-A")}
                      {small("atlTarget","Tgt")}{small("atlMtdT","MTD-T")}{small("atlMtdA","MTD-A")}
                      {small("digitalTarget","Tgt")}{small("digitalMtdT","MTD-T")}{small("digitalMtdA","MTD-A")}
                    </tr>
                  </>);
                })()}
              </thead>
              <tbody>
                {(()=>{
                  const leadRows = leadTableRows;   // all states — totals / averages
                  const totals = {
                    leadsMonthTarget: leadRows.reduce((s,r)=>s+r.leadsMonthTarget,0),
                    leadsMtdTarget:   leadRows.reduce((s,r)=>s+r.leadsMtdTarget,0),
                    walkinTarget: leadRows.reduce((s,r)=>s+r.walkinTarget,0),
                    walkinMtdT:   leadRows.reduce((s,r)=>s+r.walkinMtdT,0),
                    walkinMtdA:   leadRows.reduce((s,r)=>s+r.walkinMtdA,0),
                    btlTarget: leadRows.reduce((s,r)=>s+r.btlTarget,0),
                    btlMtdT:   leadRows.reduce((s,r)=>s+r.btlMtdT,0),
                    btlMtdA:   leadRows.reduce((s,r)=>s+r.btlMtdA,0),
                    referralTarget: leadRows.reduce((s,r)=>s+r.referralTarget,0),
                    referralMtdT:   leadRows.reduce((s,r)=>s+r.referralMtdT,0),
                    referralMtdA:   leadRows.reduce((s,r)=>s+r.referralMtdA,0),
                    atlTarget: leadRows.reduce((s,r)=>s+r.atlTarget,0),
                    atlMtdT:   leadRows.reduce((s,r)=>s+r.atlMtdT,0),
                    atlMtdA:   leadRows.reduce((s,r)=>s+r.atlMtdA,0),
                    digitalTarget: leadRows.reduce((s,r)=>s+r.digitalTarget,0),
                    digitalMtdT:   leadRows.reduce((s,r)=>s+r.digitalMtdT,0),
                    digitalMtdA:   leadRows.reduce((s,r)=>s+r.digitalMtdA,0),
                    totalReceived: leadRows.reduce((s,r)=>s+r.totalReceived,0),
                    retailTarget: leadRows.reduce((s,r)=>s+r.retailTarget,0),
                    mtdRetailTarget: leadRows.reduce((s,r)=>s+r.mtdRetailTarget,0),
                    mtdRetailAchieved: leadRows.reduce((s,r)=>s+r.mtdRetailAchieved,0),
                  };
                  const totalVariance   = totals.totalReceived - totals.leadsMonthTarget;
                  const totalAchPct     = totals.leadsMonthTarget>0 ? Math.round((totals.totalReceived/totals.leadsMonthTarget)*100) : 0;
                  const totalAchPctMtd  = totals.leadsMtdTarget>0   ? Math.round((totals.totalReceived/totals.leadsMtdTarget)*100)   : 0;
                  const totalRetailAchPct = totals.mtdRetailTarget>0 ? Math.round((totals.mtdRetailAchieved/totals.mtdRetailTarget)*100) : 0;
                  const totalRetailEnqPct = totals.totalReceived>0   ? Math.round((totals.mtdRetailAchieved/totals.totalReceived)*100)   : 0;
                  // Row-average versions (for an "Avg" row, matching per-row % averages rather than portfolio ratios)
                  const rowCount = leadRows.length || 1;
                  const avgAchPct       = Math.round(leadRows.reduce((s,r)=>s+r.achPct,0)/rowCount);
                  const avgAchPctMtd    = Math.round(leadRows.reduce((s,r)=>s+r.achPctMtd,0)/rowCount);
                  const avgRetailAchPct = Math.round(leadRows.reduce((s,r)=>s+r.mtdRetailAchPct,0)/rowCount);
                  const avgRetailEnqPct = Math.round(leadRows.reduce((s,r)=>s+r.retailEnqPct,0)/rowCount);

                  return (<>{leadTbl.pageRows.map((r, i: number)=>(
                      <tr key={r.state} style={{ background:i%2===0?"#fff":"#f8fafc" }}>
                        <td className="an-td-bold">{r.state}</td>
                        <td className="an-td-center" style={{ fontWeight:700,color:"#92400e" }}>{r.leadsMonthTarget}</td>
                        <td className="an-td-center" style={{ fontSize:11,color:"#92400e" }}>{r.leadsMtdTarget}</td>
                        <td className="an-td-center" style={{ fontSize:11 }}>{r.walkinTarget}</td>
                        <td className="an-td-center" style={{ fontSize:11 }}>{r.walkinMtdT}</td>
                        <td className="an-td-center" style={{ fontWeight:700,color:"#2563eb" }}>{r.walkinMtdA}</td>
                        <td className="an-td-center" style={{ fontSize:11 }}>{r.btlTarget}</td>
                        <td className="an-td-center" style={{ fontSize:11 }}>{r.btlMtdT}</td>
                        <td className="an-td-center" style={{ fontWeight:700,color:"#16a34a" }}>{r.btlMtdA}</td>
                        <td className="an-td-center" style={{ fontSize:11 }}>{r.referralTarget}</td>
                        <td className="an-td-center" style={{ fontSize:11 }}>{r.referralMtdT}</td>
                        <td className="an-td-center" style={{ fontWeight:700,color:"#7c3aed" }}>{r.referralMtdA}</td>
                        <td className="an-td-center" style={{ fontSize:11 }}>{r.atlTarget}</td>
                        <td className="an-td-center" style={{ fontSize:11 }}>{r.atlMtdT}</td>
                        <td className="an-td-center" style={{ fontWeight:700,color:"#db2777" }}>{r.atlMtdA}</td>
                        <td className="an-td-center" style={{ fontSize:11 }}>{r.digitalTarget}</td>
                        <td className="an-td-center" style={{ fontSize:11 }}>{r.digitalMtdT}</td>
                        <td className="an-td-center" style={{ fontWeight:700,color:"#f59e0b" }}>{r.digitalMtdA}</td>
                        <td className="an-td-center" style={{ fontWeight:800,color:"#0a2540" }}>{r.totalReceived}</td>
                        <td className="an-td-center" style={{ fontWeight:700,color:r.variance<0?"#dc2626":"#16a34a" }}>{r.variance<0?r.variance:`+${r.variance}`}</td>
                        <td className="an-td-center" style={{ fontWeight:700,color:r.achPct>=80?"#16a34a":r.achPct>=50?"#f59e0b":"#dc2626" }}>{r.achPct}%</td>
                        <td className="an-td-center" style={{ fontWeight:700,color:r.achPctMtd>=80?"#16a34a":r.achPctMtd>=50?"#f59e0b":"#dc2626" }}>{r.achPctMtd}%</td>
                        <td className="an-td-center">
                          <input type="number" min={0} value={manualRetailTargets[r.state] ?? ""} placeholder="0"
                            style={{ width:60,textAlign:"center",border:"1px solid #fecaca",borderRadius:4,padding:"3px",fontSize:11,outline:"none",background:"#fef2f2" }}
                            onChange={(e)=>setManualRetailTargets(prev=>({...prev,[r.state]:e.target.value}))}/>
                        </td>
                        <td className="an-td-center" style={{ fontSize:11 }}>{r.mtdRetailTarget}</td>
                        <td className="an-td-center" style={{ fontWeight:700 }}>{r.mtdRetailAchieved}</td>
                        <td className="an-td-center" style={{ fontWeight:700,color:r.mtdRetailAchPct>=80?"#16a34a":r.mtdRetailAchPct>=50?"#f59e0b":"#dc2626" }}>{r.mtdRetailAchPct}%</td>
                        <td className="an-td-center" style={{ fontWeight:700,color:r.retailEnqPct>=10?"#16a34a":r.retailEnqPct>=5?"#f59e0b":"#dc2626" }}>{r.retailEnqPct}%</td>
                      </tr>
                    ))}
                    <tr style={{ background:"#0a2540", fontWeight:800 }}>
                      <td style={{ padding:"8px 10px",color:"#fbbf24" }}>Grand Total</td>
                      <td className="an-td-center" style={{ color:"#fde68a" }}>{totals.leadsMonthTarget}</td>
                      <td className="an-td-center" style={{ color:"#fde68a" }}>{totals.leadsMtdTarget}</td>
                      <td className="an-td-center" style={{ color:"#93c5fd" }}>{totals.walkinTarget}</td>
                      <td className="an-td-center" style={{ color:"#93c5fd" }}>{totals.walkinMtdT}</td>
                      <td className="an-td-center" style={{ color:"#93c5fd" }}>{totals.walkinMtdA}</td>
                      <td className="an-td-center" style={{ color:"#6ee7b7" }}>{totals.btlTarget}</td>
                      <td className="an-td-center" style={{ color:"#6ee7b7" }}>{totals.btlMtdT}</td>
                      <td className="an-td-center" style={{ color:"#6ee7b7" }}>{totals.btlMtdA}</td>
                      <td className="an-td-center" style={{ color:"#c4b5fd" }}>{totals.referralTarget}</td>
                      <td className="an-td-center" style={{ color:"#c4b5fd" }}>{totals.referralMtdT}</td>
                      <td className="an-td-center" style={{ color:"#c4b5fd" }}>{totals.referralMtdA}</td>
                      <td className="an-td-center" style={{ color:"#f472b6" }}>{totals.atlTarget}</td>
                      <td className="an-td-center" style={{ color:"#f472b6" }}>{totals.atlMtdT}</td>
                      <td className="an-td-center" style={{ color:"#f472b6" }}>{totals.atlMtdA}</td>
                      <td className="an-td-center" style={{ color:"#fbbf24" }}>{totals.digitalTarget}</td>
                      <td className="an-td-center" style={{ color:"#fbbf24" }}>{totals.digitalMtdT}</td>
                      <td className="an-td-center" style={{ color:"#fbbf24" }}>{totals.digitalMtdA}</td>
                      <td className="an-td-center" style={{ color:"#e2e8f0" }}>{totals.totalReceived}</td>
                      <td className="an-td-center" style={{ color:totalVariance<0?"#fca5a5":"#86efac" }}>{totalVariance<0?totalVariance:`+${totalVariance}`}</td>
                      <td className="an-td-center" style={{ color:"#67e8f9" }}>{totalAchPct}%</td>
                      <td className="an-td-center" style={{ color:"#67e8f9" }}>{totalAchPctMtd}%</td>
                      <td className="an-td-center" style={{ color:"#fca5a5" }}>{totals.retailTarget}</td>
                      <td className="an-td-center" style={{ color:"#e2e8f0" }}>{totals.mtdRetailTarget}</td>
                      <td className="an-td-center" style={{ color:"#e2e8f0" }}>{totals.mtdRetailAchieved}</td>
                      <td className="an-td-center" style={{ color:"#86efac" }}>{totalRetailAchPct}%</td>
                      <td className="an-td-center" style={{ color:"#86efac" }}>{totalRetailEnqPct}%</td>
                    </tr>
                    <tr style={{ background:"#1e293b", fontWeight:700 }}>
                      <td style={{ padding:"7px 10px",color:"#94a3b8" }}>Avg</td>
                      <td colSpan={18}/>
                      <td/>
                      <td className="an-td-center" style={{ color:"#67e8f9",fontSize:11 }}>{avgAchPct}%</td>
                      <td className="an-td-center" style={{ color:"#67e8f9",fontSize:11 }}>{avgAchPctMtd}%</td>
                      <td colSpan={2}/>
                      <td/>
                      <td className="an-td-center" style={{ color:"#86efac",fontSize:11 }}>{avgRetailAchPct}%</td>
                      <td className="an-td-center" style={{ color:"#86efac",fontSize:11 }}>{avgRetailEnqPct}%</td>
                    </tr>
                    </>
                  );
                })()}
              </tbody>
            </table>
          </div>
          {leadTbl.total > leadTbl.pageSize && <Pager page={leadTbl.page} pageSize={leadTbl.pageSize} total={leadTbl.total} onPage={leadTbl.setPage} onPageSize={leadTbl.setPageSize} scrollTo="#an-lead-wrap"/>}
        </Section>
      )}

      {/* Bottom padding */}
      <div style={{ height:40 }}/>
    </div>
  );
}