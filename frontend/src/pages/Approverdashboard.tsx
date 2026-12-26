// src/pages/ApproverDashboard.tsx
// [BTL-2026-10-28] Proposal table: every header sortable (click ▲ → ▼ → off), pagination via TableTools,
//                  ₹ amounts never wrap ("₹1,15,000"). Select-all / bulk actions still cover ALL filtered rows.
import { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { useMsal } from "@azure/msal-react";
import { useNavigate } from "react-router-dom";
import { useAuthStore } from "../store/authStore";
import { useDealerTeamLookup, type DealerTeam } from "../hooks/useDealerTeamLookup";
import {
  fetchProposals, fetchMyProposals, decideProposal, updateProposal,
  sendBackProposal, updateProposalActuals, uploadActivityMedia,
  getGraphTokenForBulk,
  forwardProposalToApprover, notifyDealer, addActivityMedia, deleteProposal, sendForwardSummary, // [BTL-2026-10-26]
  forfeitActivity, undoForfeitActivity,   // [BTL-2026-12-15]
  type ActivityResponse, type ActivityMediaResponse, type ProposalResponse,
} from "../services/proposalService";
import {
  fetchActivityTypes, groupActivityTypes,
  type ActivityType, type ActivityGroup,
} from "../services/activityService";
import "./ApproverDashboard.css";
import { fetchDealerUsers } from "../services/dealerAuthService";
import CnPanel from "../components/CnPanel";
import { activityPaApproval, proposalPaApproval, PaBadge, paDetail, PA_LABEL } from "../components/PostActivityApproval";   // [BTL-2026-12-10]
import { ActualBudgetInput, MissingInfoModal, missingFromForm, budgetsFrom, budgetPayload, type MissingItem, ForfeitControl } from "../components/PostActivityChecks";   // [BTL-2026-12-12]
import { forwardNow, type ForwardSummaryMailResult } from "../services/forwardSummaryService";   // [BTL-2026-10-27e]
import ForwardSummaryStatus from "../components/ForwardSummaryStatus";
import MultiSelectDropdown from "../components/MultiSelectDropdown";   // [BTL-2026-10-26c]
import { fetchDealerStatus, buildInactiveMatcher } from "../services/dealerStatusService";
import { useSortPage, SortTh, Pager } from "../components/TableTools";   // [BTL-2026-10-28]
import CnAttachments from "../components/CnAttachments";
import CnEmailHistory from "../components/CnEmailHistory";
import { MediaStack, MediaLightbox, type MediaItem } from "../components/MediaGallery"; // [BTL-2026-12-15]

// ─── Formatters ───────────────────────────────────────────────────────────────
// [BTL-2026-10-28] no space after ₹ so the amount never splits onto two lines
const inr     = (v: number) => "₹" + Math.round(v).toLocaleString("en-IN");
// [BTL-2026-12-08] Post-activity "Submitted" = approved proposal where EVERY activity has
// Actual Start + Actual End dates AND at least one real (non-zero) daily figure.
// Dates alone are not enough — rows of 0s were being counted as "Submitted".
// Same rule as the backend mail trigger (ProposalsController.IsPostActivityDone).
const NOT_ACTIVITY_DATA = new Set(["date", "openingstock", "closingstock", "retailmtd"]);
const dailyCache = new Map<string, boolean>();
const hasDailyFigures = (json: string | null | undefined): boolean => {
  if (!json) return false;
  const hit = dailyCache.get(json);
  if (hit !== undefined) return hit;
  let ok = false;
  try {
    const arr = JSON.parse(json);
    if (Array.isArray(arr)) ok = arr.some((e) => e && typeof e === "object" &&
      Object.entries(e).some(([k, v]) => !NOT_ACTIVITY_DATA.has(k.toLowerCase()) &&
        (typeof v === "number" || typeof v === "string") && Number(v) > 0));
  } catch { ok = false; }
  if (dailyCache.size > 5000) dailyCache.clear();
  dailyCache.set(json, ok);
  return ok;
};
const isActivityPostDone = (a: ProposalResponse["activities"][number]) =>
  !!a.actualStartDate && !!a.actualEndDate && hasDailyFigures((a as any).dailyData);
// [BTL-2026-12-15] forfeited activities count as closed; at least one non-forfeited activity must be done
const isPostDone = (p: ProposalResponse) =>
  p.status === "Approved" && (p.activities ?? []).some((a: any) => !a.forfeited) &&
  p.activities.every((a: any) => a.forfeited || isActivityPostDone(a));
// [BTL-2026-12-10] post-activity APPROVAL (RSM decision in the CN workflow), whole proposal
const proposalPa = (p: ProposalResponse) => p.status !== "Approved" ? "NotSubmitted" as const
  : proposalPaApproval((p.activities ?? []).map((a) => activityPaApproval(a, isActivityPostDone(a))));
// [BTL-2026-12-15] Year of a proposal: saved Year, else from the token (BG-YYYYMM-…), else the submit date.
// Some old proposals have an empty Year (e.g. BG-202610-6336) and vanished under every Year filter.
const propYear = (p: ProposalResponse): string => {
  const y = String((p as any).year ?? "").trim();
  if (y) return y;
  const m = /^BG-(\d{4})\d{2}-/i.exec(p.tokenNumber ?? "");
  if (m) return m[1];
  return p.createdAt ? String(new Date(p.createdAt).getFullYear()) : "";
};
const PA_OPTIONS = [PA_LABEL.Approved, PA_LABEL.Pending, PA_LABEL.Rejected, PA_LABEL.NotSubmitted, PA_LABEL.Forfeited];
const num     = (v: string | number) => { const n = parseFloat(String(v)); return Number.isFinite(n) ? n : 0; };
const fmtDate = (iso: string | null | undefined) => {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
};
const eligClass   = (e: string) =>
  e === "Eligible" ? "ap-elig-yes" : e === "Not Eligible" ? "ap-elig-no" : "ap-elig-pend";
const statusClass = (s: string) =>
  s === "Approved"        ? "ap-badge ap-badge-approved"
  : s === "Rejected"      ? "ap-badge ap-badge-rejected"
  : s === "NeedsRevision" ? "ap-badge ap-badge-revision"
  : "ap-badge ap-badge-pending";

const API_BASE   = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");
const resolveUrl = (url: string | null | undefined): string => {
  if (!url) return "";
  if (url.startsWith("http://") || url.startsWith("https://")) return url;
  return `${API_BASE}${url.startsWith("/") ? url : `/${url}`}`;
};

const MONTHS      = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const ELIGIBILITY = ["Eligible","Not Eligible","Pending Approval"];
const LOC_TYPES   = ["Old","New"];
const BGAUSS_OPTS = ["100","70","50"];
const CURRENT_YEAR = new Date().getFullYear();
const YEARS = [CURRENT_YEAR, CURRENT_YEAR + 1].map(String);
// ── local-date ISO helper (avoids the UTC shift bug where toISOString()
// could roll a date back by one day) ──
const isoDate = (d: Date) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};
const TODAY_ISO = isoDate(new Date());

const safeBgaussShare = (v: number | null | undefined): string => {
  if (v == null || v === 0) return "100";
  if (v <= 50) return "50";
  if (v <= 70) return "70";
  return "100";
};

// ─── GPS helper — never blocks UI ────────────────────────────────────────────
function captureGeo(): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    if (!("geolocation" in navigator)) { resolve(null); return; }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      ()  => resolve(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 },
    );
  });
}
const mapsUrl = (lat: number, lng: number) => `https://maps.google.com/?q=${lat},${lng}`;
// [BTL-2026-12-15] list helper for the media gallery (prev/next)
const toGallery = (arr: Array<{fileUrl:string;fileName:string;fileType:string|null}>): MediaItem[] =>
  arr.map((m) => ({ url: m.fileUrl.startsWith("http") ? m.fileUrl : `${API_BASE}${m.fileUrl}`, name: m.fileName, type: m.fileType }));


// ─── Media helpers ────────────────────────────────────────────────────────────
function mediaIcon(t: string | null) {
  if (!t) return "📎";
  if (t.startsWith("image/")) return "🖼";
  if (t.includes("pdf")) return "📄";
  if (t.startsWith("video/")) return "🎬";
  return "📎";
}

// ── RSM/TSM/Commando emails for a proposal's dealer, from the live
// DealerTeamMappings table. Used as "cc" when notifying the dealer.
// Submitter and Checker are NOT cc'd (filtered on the backend). ──
function makeGetTeamEmailsFor(
  findDealerTeam: (dealerCode: string, dealerName: string) => DealerTeam | null,
) {
  return function getTeamEmailsFor(p: ProposalResponse): { rsmEmail: string; tsmEmail: string; commandoEmail: string } {
    const team = findDealerTeam((p as any).dealerCode ?? "", p.dealerName);
    return {
      rsmEmail: team?.rsmEmail ?? "",
      tsmEmail: team?.tsmEmail ?? "",
      commandoEmail: team?.commandoEmail ?? "",
    };
  };
}

function isImage(t: string | null) { return !!t?.startsWith("image/"); }
function isVideo(t: string | null) { return !!t?.startsWith("video/"); }

function collectMedia(a: ActivityResponse) {
  const all: Array<{ id:string; url:string; name:string; type:string|null }> = [];
  const multiUrls = new Set((a.mediaFiles??[]).map((m: ActivityMediaResponse) => m.fileUrl));
  if (a.mediaFileUrl && !multiUrls.has(a.mediaFileUrl))
    all.push({ id:`legacy-${a.id}`, url:resolveUrl(a.mediaFileUrl), name:a.mediaFileName??"Media file", type:a.mediaFileType??null });
  (a.mediaFiles??[]).forEach((m: ActivityMediaResponse) =>
    all.push({ id:m.id, url:resolveUrl(m.fileUrl), name:m.fileName, type:m.fileType }));
  return all;
}

function MediaViewer({ url, name, type, onClose }: { url:string; name:string; type:string|null; onClose:()=>void }) {
  return (
    <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.92)",zIndex:10000,
      display:"flex",alignItems:"center",justifyContent:"center" }} onClick={onClose}>
      <div style={{ maxWidth:"92vw",maxHeight:"92vh",position:"relative" }} onClick={(e)=>e.stopPropagation()}>
        <button onClick={onClose} style={{ position:"absolute",top:-40,right:0,
          background:"rgba(255,255,255,0.15)",border:"1px solid rgba(255,255,255,0.2)",
          color:"#fff",fontSize:18,cursor:"pointer",borderRadius:6,width:32,height:32,
          display:"flex",alignItems:"center",justifyContent:"center" }}>✕</button>
        {isImage(type) ? <img src={url} alt={name} style={{ maxWidth:"88vw",maxHeight:"82vh",borderRadius:8,display:"block" }}/>
         : isVideo(type) ? <video src={url} controls autoPlay style={{ maxWidth:"88vw",maxHeight:"82vh",borderRadius:8 }}/>
         : <div style={{ background:"#fff",borderRadius:12,padding:"40px 56px",textAlign:"center",minWidth:300 }}>
             <div style={{ fontSize:52,marginBottom:14 }}>{mediaIcon(type)}</div>
             <p style={{ fontWeight:600,marginBottom:18,color:"#0a2540" }}>{name}</p>
             <a href={url} target="_blank" rel="noopener noreferrer"
               style={{ display:"inline-block",background:"#1e3a5f",color:"#fff",
                 padding:"11px 28px",borderRadius:8,textDecoration:"none",fontWeight:600 }}>
               Open / Download ↗
             </a>
           </div>}
        <div style={{ textAlign:"center",marginTop:10 }}>
          <a href={url} target="_blank" rel="noopener noreferrer"
            style={{ color:"#94a3b8",fontSize:11,textDecoration:"underline" }}>{name}</a>
        </div>
      </div>
    </div>
  );
}

function ActivityMediaStrip({ activity }: { activity: ActivityResponse }) {
  // [BTL-2026-12-15] one thumbnail + "+N"; click opens gallery with prev/next
  return <MediaStack items={collectMedia(activity)}/>;
}
// ═══════════════════════════════════════════════════════════════════════════════
// INTERFACES
// ═══════════════════════════════════════════════════════════════════════════════
interface EditMediaFile { id:string; fileUrl:string; fileName:string; fileType:string; }
interface EditActivity {
  id?:string; activityType:string; category:string; categoryLocked?:boolean;
  subcategory:string; qty:string; leadTarget:string; salesPercent:string;
  retailTarget:string; retailLocked:boolean; startDate:string; endDate:string;
  budget:string; additionalBudget:string; bgaussShare:string;
  vendorId:string; remarks:string; mediaFiles:EditMediaFile[];
}
interface EditableProposal {
  dealerName:string; location:string; state:string; type:string;
  rsmName:string; tsmName:string; commandoName:string; month:string; year:string;
  eligibility:string; remarks:string; vendorId:string; vendorName:string;
  activities:EditActivity[]; checkerRemarks:string;
}

// Post-Activity v2
interface ProofMedia {
  id:string; fileUrl:string; fileName:string; fileType:string;
  capturedAt:string; latitude?:number|null; longitude?:number|null;
}
const DEFAULT_ENQ_PLAN_PER_SETUP = 35; // Enquiry Plan = 35 × setupCount
const DEFAULT_TD_PLAN_PER_SETUP  = 30; // Test Drive Plan = 30 × setupCount
interface DailyEntry {
  date:string;
  openingStock:number;
  setupCount:number;          // "Canopy" column
  enquiryPlanned:number; enquiryActual:number;
  walkIn:number;
  inLms:number;
  enquiryGap:number;           // computed: inLms − enquiryActual
  enquiryHot:number;
  revisedHot:number;
  testDrivePlanned:number; testDriveActual:number; testDrivePerCanopy:number;
  bookingActual:number; bookingInHand:number;
  retailActual:number; retailMtdActivity:number; closingStock:number;
  retailMtd:number; retailRatePerCanopy:number;
  lmsLeads:number;
  leadsPunched:number;
}
interface ActualEntry {
  actualStartDate:string; actualEndDate:string;
  mediaFile:File|null; mediaFileUrl:string|null;
  mediaFileName:string|null; mediaFileType:string|null;
  uploading:boolean;
  proofUploading:boolean;
  invoiceUploading:boolean;
  proofMedia:ProofMedia[];
  invoiceMedia:ProofMedia[];
  dailyEntries:DailyEntry[];
}

// Gap = In LMS − Enquiry Actual
function recalcEnquiryGap(entries: DailyEntry[]): DailyEntry[] {
  return entries.map((e) => ({ ...e, enquiryGap: (e.inLms || 0) - (e.enquiryActual || 0) }));
}

function recalcBookingInHand(entries: DailyEntry[]): DailyEntry[] {
  let running = 0;
  return entries.map((e) => {
    const pending = (e.bookingActual || 0) - ((e as any).retailMtdActivity || 0);
    running += pending;
    return { ...e, bookingInHand: running } as DailyEntry;
  });
}

function recalcRetailMtd(entries: DailyEntry[]): DailyEntry[] {
  let running = 0;
  return entries.map((e, i) => {
    if (i === 0) {
      running = e.retailMtd || 0;
      return e;
    }
    running += (e.retailMtdActivity || 0);
    return { ...e, retailMtd: running };
  });
}

function toEditable(p: ProposalResponse): EditableProposal {
  return {
    dealerName:p.dealerName, location:p.location, state:p.state, type:p.type,
    rsmName:p.rsmName, tsmName:(p as any).tsmName??"", commandoName:p.commandoName??"", month:p.month,
    year:(p as any).year??String(CURRENT_YEAR),
    eligibility:p.eligibility, remarks:p.remarks??"",
    vendorId:String(p.vendorId??""), vendorName:p.vendorName??"", checkerRemarks:"",
    activities:p.activities.map((a)=>({
      id:a.id, activityType:a.activityType, category:a.category??"", categoryLocked:false,
      subcategory:(a as any).subcategory??"", qty:String((a as any).qty??1),
      leadTarget:String(a.leadTarget??0),
      salesPercent:String((a as any).salesPercent??""),
      retailTarget:String(a.retailTarget??0),
      retailLocked:!!((a as any).salesPercent)&&parseFloat(String((a as any).salesPercent??0))>0,
      startDate:a.startDate?.split("T")[0]??"", endDate:a.endDate?.split("T")[0]??"",
      budget:String(a.budget), additionalBudget:String(a.additionalBudget??0),
      bgaussShare:safeBgaussShare(a.bgaussShare as any),
      vendorId:String(a.vendorId??""), remarks:a.remarks??"",
      mediaFiles:(a.mediaFiles??[]).map((m:ActivityMediaResponse)=>({
        id:m.id,fileUrl:m.fileUrl,fileName:m.fileName,fileType:m.fileType,
      })),
    })),
  };
}

function buildDailyEntries(start?: string|null, end?: string|null): DailyEntry[] {
  if (!start||!end) return [];
  const entries:DailyEntry[]=[];
  const s=new Date(start), e=new Date(end);
  for (const d=new Date(s);d<=e;d.setDate(d.getDate()+1)) {
     entries.push({ date:d.toISOString().split("T")[0],
      openingStock:0, setupCount:0,
      enquiryPlanned:0,enquiryActual:0,walkIn:0,inLms:0,enquiryGap:0,enquiryHot:0,revisedHot:0,
      testDrivePlanned:0,testDriveActual:0,testDrivePerCanopy:0,
      bookingActual:0,bookingInHand:0,
      retailActual:0,retailMtdActivity:0,closingStock:0,
      retailMtd:0,retailRatePerCanopy:0,
      lmsLeads:0,leadsPunched:0 });
  }
  return entries;
}

// ═══════════════════════════════════════════════════════════════════════════════
// POST-ACTIVITY DATE RANGE — proposal month + next month only.
// e.g. September 2026 → 2026-09-01 … 2026-10-31
//      December 2026  → 2026-12-01 … 2027-01-31
// Falls back to current + next month if the proposal has no valid month.
// ═══════════════════════════════════════════════════════════════════════════════
function getActualDateRange(month?: string | null, year?: string | number | null) {
  const mi = MONTHS.indexOf((month ?? "").trim());
  const y  = parseInt(String(year ?? ""), 10) || new Date().getFullYear();
  if (mi < 0) {
    const now = new Date();
    return {
      min: isoDate(new Date(now.getFullYear(), now.getMonth(), 1)),
      max: isoDate(new Date(now.getFullYear(), now.getMonth() + 2, 0)),
      label: "current and next month",
    };
  }
  const min = new Date(y, mi, 1);           // 1st of proposal month
  const max = new Date(y, mi + 2, 0);       // last day of next month
  const nextName = MONTHS[(mi + 1) % 12];
  const nextYear = mi === 11 ? y + 1 : y;
  return { min: isoDate(min), max: isoDate(max), label: `${MONTHS[mi]} ${y} – ${nextName} ${nextYear}` };
}

// ═══════════════════════════════════════════════════════════════════════════════
// MAIN COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════
export default function ApproverDashboard() {
  const { instance, accounts } = useMsal();
  const navigate  = useNavigate();
  const account   = accounts[0];
  const { findDealerTeam } = useDealerTeamLookup(instance);
  const getTeamEmailsFor = useMemo(() => makeGetTeamEmailsFor(findDealerTeam), [findDealerTeam]);
  const { user }  = useAuthStore();
  const isAdmin   = user?.role === "Admin" || user?.role === "Manager";
  const myEmail         = (account?.username ?? user?.email ?? "").toLowerCase();
  // [BTL-2026-12-21] Seema can also give the final decision (on behalf of Durgesh) once a proposal is forwarded.
  // She stays a Checker too, so she keeps Forward / bulk-forward.
  const DEPUTY_FINAL    = ["seema.shakya@bgauss.com"];
  const FINAL_APPROVERS = ["vijay.maurya@bgauss.com", "durgesh.guptaa@bgauss.com", ...DEPUTY_FINAL];
  const CHECKER_EMAILS  = ["seema.shakya@bgauss.com", "shivam.khandelwal@bgauss.com"];
  const isFinalApprover = FINAL_APPROVERS.includes(myEmail);
  const isDeputyFinal   = DEPUTY_FINAL.includes(myEmail);
  const isChecker       = isAdmin && CHECKER_EMAILS.includes(myEmail);
  const isForwardOnly   = isAdmin && !isFinalApprover;
  // ── [BTL-2026-10-26] Delete = Admin role only (not Manager) ──
  const isSuperAdmin    = user?.role === "Admin";
  const [deletingId,     setDeletingId]     = useState<string|null>(null);
  const [summarySending, setSummarySending] = useState(false);

  // ── State ──────────────────────────────────────────────────────────────────
  const [proposals,        setProposals]        = useState<ProposalResponse[]>([]);
  const [selected,         setSelected]         = useState<ProposalResponse|null>(null);
  // [BTL-2026-12-12] Actual Budget inputs + missing-details popup
  const [actualBudgets, setActualBudgets] = useState<Record<string,string>>({});
  const [missingPopup, setMissingPopup] = useState<MissingItem[]|null>(null);
  useEffect(()=>{ setActualBudgets(selected ? budgetsFrom(selected.activities) : {}); },[selected]);
  const [editData,         setEditData]         = useState<EditableProposal|null>(null);
  const [isEditing,        setIsEditing]        = useState(false);
  const [note,             setNote]             = useState("");
  // [BTL-2026-12-18] Final Approver may approve a CAC deviation: tick + mandatory reason
  const [cacOverride,      setCacOverride]      = useState(false);
  const [sendBackNote,     setSendBackNote]     = useState("");
  const [showSendBack,     setShowSendBack]     = useState(false);
  // ── [BTL-2026-10-26c] multi-select filters (empty = All); Month & Year default to the current month ──
  const [statusSel,       setStatusSel]       = useState<string[]>([]);
  const [monthSel,        setMonthSel]        = useState<string[]>([MONTHS[new Date().getMonth()]]);
  const [yearSel,         setYearSel]         = useState<string[]>([String(CURRENT_YEAR)]);
  const [stateSel,        setStateSel]        = useState<string[]>([]);
  const [dealerStatusSel, setDealerStatusSel] = useState<string[]>([]);
  const [isDealerInactive, setIsDealerInactive] =
    useState<(code?: string | null, name?: string | null) => boolean>(() => () => false);
  const [deleteSel,       setDeleteSel]       = useState<Set<string>>(new Set());
  const [bulkDeleting,    setBulkDeleting]    = useState<string | null>(null);
  // single-status view used by the stat cards (click a card = only that status)
  const filterStatus = statusSel.length === 1 ? statusSel[0] : "All";
  // [BTL-2026-12-02] post-activity view: "" = off, else Submitted / Pending (approved proposals only)
  const [postSel, setPostSel] = useState<"" | "Submitted" | "Pending">("");
  // [BTL-2026-12-10] post-activity approval filter (Approved / Approval pending / Rejected / Not submitted)
  const [paSel, setPaSel] = useState<string[]>([]);
  // [BTL-2026-12-15] per-column search (row under the table header)
  const [colQ, setColQ] = useState<Record<string, string>>({});
  const colQActive = Object.values(colQ).some((v) => v.trim() !== "");
  const setFilterStatus = (s: string) => { setPostSel(""); setPaSel([]); setStatusSel(s === "All" ? [] : [s]); };
  const showPost = (v: "Submitted" | "Pending") => {
    setPaSel([]);
    if (postSel === v) { setPostSel(""); return; }
    setPostSel(v); setStatusSel(["Approved"]);
  };
  const showPa = (label: string) => {
    setPostSel("");
    if (paSel.length === 1 && paSel[0] === label) { setPaSel([]); return; }
    setPaSel([label]); setStatusSel(["Approved"]);
  };
  useEffect(() => {
    fetchDealerStatus(instance).then((rows) => setIsDealerInactive(() => buildInactiveMatcher(rows))).catch(() => {});
  }, [instance]);
  const [search,           setSearch]           = useState("");
  const [loading,          setLoading]          = useState(true);
  const [fetchError,       setFetchError]       = useState<string|null>(null);
  const [actionLoading,    setActionLoading]    = useState(false);
  const [saveLoading,      setSaveLoading]      = useState(false);
  const [toast,            setToast]            = useState<{msg:string;ok:boolean}|null>(null);
  const [forwardLoading,   setForwardLoading]   = useState(false);
  const [dealerEmailInput, setDealerEmailInput] = useState("");
  const [dealerEmailMode,  setDealerEmailMode]  = useState<"dealer"|"vendor"|"custom">("dealer");
  const [showNotifyDealer, setShowNotifyDealer] = useState(false);
  const [notifyLoading,    setNotifyLoading]    = useState(false);
  const [dealerEmailFetching, setDealerEmailFetching] = useState(false);
  const [actualsData,      setActualsData]      = useState<Record<string,ActualEntry>>({});
  const [actualsLoading,   setActualsLoading]   = useState(false);
  const [uploadingMedia,   setUploadingMedia]   = useState<Record<string,boolean>>({});
  const [openActualsId,    setOpenActualsId]    = useState<string|null>(null);
  const [openActualsPanel, setOpenActualsPanel] = useState<Record<string,"photos"|"invoices"|"history">>({});
  const toggleActualsPanel = (activityId:string, panel:"photos"|"invoices"|"history") =>
    setOpenActualsPanel(prev => ({
      ...prev,
      [activityId]: prev[activityId] === panel ? undefined as any : panel
    }));
  const [mediaViewer,      setMediaViewer]      = useState<{url:string;name:string;type:string;list?:MediaItem[]}|null>(null);
  const [, setActivityMasterList] = useState<ActivityType[]>([]);
  const [activityGroups,     setActivityGroups]     = useState<ActivityGroup[]>([]);
  // Bulk approve
  const [selectedIds,       setSelectedIds]       = useState<Set<string>>(new Set());
  const [notifySelectedIds, setNotifySelectedIds] = useState<Set<string>>(new Set());
  const [bulkNotifying,     setBulkNotifying]     = useState(false);
  const [bulkForwarding,    setBulkForwarding]    = useState(false);
  const [fwdDateFilter,     setFwdDateFilter]     = useState("");
  const [submittedFrom, setSubmittedFrom] = useState("");   // [BTL-2026-10-26c] Submitted date range (createdAt)
  const [submittedTo,   setSubmittedTo]   = useState("");
  const [bulkApproving, setBulkApproving] = useState(false);
  const [bulkNote,      setBulkNote]      = useState("");
  const [showBulkPanel, setShowBulkPanel] = useState(false);
  // Budget Addition
  const [showBudgetAddPanel, setShowBudgetAddPanel] = useState(false);
  const [budgetAddAmounts,   setBudgetAddAmounts]   = useState<Record<string,string>>({});
  const [budgetAddNote,      setBudgetAddNote]      = useState("");
  const [budgetAddLoading,   setBudgetAddLoading]   = useState(false);
  const [highlightedFromEmail, setHighlightedFromEmail] = useState<Set<string>>(new Set());

  const scrollBodyRef = useRef<HTMLDivElement|null>(null);
  const showToast = (msg:string, ok:boolean) => { setToast({msg,ok}); setTimeout(()=>setToast(null),3500); };

  // ── Data loading ───────────────────────────────────────────────────────────
  const loadProposals = useCallback(async () => {
    setLoading(true); setFetchError(null);
    try {
      let data: ProposalResponse[];
      try {
        data = isAdmin ? await fetchProposals(instance) : await fetchMyProposals(instance);
      } catch {
        await new Promise(r => setTimeout(r, 2000));
        data = isAdmin ? await fetchProposals(instance) : await fetchMyProposals(instance);
      }
      setProposals(data);
      if (isFinalApprover && !isDeputyFinal) {
        const forwarded = data.filter(
          (p: ProposalResponse) => p.checkedByEmail && p.status === "Pending"
        );
        if (forwarded.length > 0) {
          setSelectedIds(new Set(forwarded.map((p: ProposalResponse) => p.id)));
        }
      }
    } catch (err) { setFetchError(err instanceof Error ? err.message : "Failed to load. Please click Refresh to try again."); }
    finally { setLoading(false); }
  }, [instance, isAdmin, isFinalApprover, isDeputyFinal]);

  useEffect(()=>{ loadProposals(); },[loadProposals]);
  useEffect(()=>{
    fetchActivityTypes(instance)
      .then((types)=>{ setActivityMasterList(types); setActivityGroups(groupActivityTypes(types)); })
      .catch(()=>{});
  },[instance]);
  useEffect(()=>{
    document.body.style.overflow = selected ? "hidden" : "";
    return ()=>{ document.body.style.overflow=""; };
  },[selected]);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    // [BTL-2026-12-15] links from the Dashboard: ?open=<proposal id or token> opens it, ?search=<text> searches all months
    const openParam = params.get("open"), searchParam = params.get("search");
    if ((openParam || searchParam) && proposals.length > 0) {
      if (searchParam) setSearch(searchParam);
      const hit = openParam ? proposals.find((p) => p.id === openParam || p.tokenNumber === openParam) : undefined;
      if (hit) { setSearch(hit.tokenNumber ?? ""); openModal(hit); }
      window.history.replaceState({}, "", window.location.pathname);
      return;
    }
    const highlightParam = params.get("highlight");
    if (highlightParam && proposals.length > 0) {
      const ids = highlightParam.split(",").filter(Boolean);
      const validIds = ids.filter(id => proposals.some(p => p.id === id));
      if (validIds.length > 0) {
        setSelectedIds(new Set(validIds));
        setHighlightedFromEmail(new Set(validIds));
        window.history.replaceState({}, "", window.location.pathname);
      }
    }
  }, [proposals]);

  // ── Computed ───────────────────────────────────────────────────────────────
  const months   = useMemo(()=>{ const s=new Set(proposals.map(p=>p.month).filter(Boolean)); s.add(MONTHS[new Date().getMonth()]); return MONTHS.filter(m=>s.has(m)); },[proposals]);
  const years    = useMemo(()=>Array.from(new Set([...proposals.map(propYear).filter(Boolean), String(CURRENT_YEAR)])).sort(),[proposals]);
  const statesList = useMemo(
    () => ["All", ...Array.from(new Set(proposals.map((p) => p.state).filter(Boolean))).sort()],
    [proposals]
  );
  // [BTL-2026-12-02] every filter EXCEPT Status — the KPI cards count from this, so they
  // follow Month / Year / State / Dealer Status / search / dates (each card is itself a status).
  // [BTL-2026-12-15] typing in Search (or the Token column) searches ALL months / years —
  // a November token used to appear only when the Month filter happened to include November.
  const searchingAll = search.trim() !== "" || (colQ.token ?? "").trim() !== "";
  const scopeFiltered = useMemo(()=>proposals.filter((p)=>{
    if (!searchingAll && monthSel.length && !monthSel.includes(p.month)) return false;
    if (!searchingAll && yearSel.length  && !yearSel.includes(propYear(p))) return false;
    if (stateSel.length  && !stateSel.includes(p.state)) return false;
    if (dealerStatusSel.length) {
      const st = isDealerInactive((p as any).dealerCode, p.dealerName) ? "Inactive" : "Active";
      if (!dealerStatusSel.includes(st)) return false;
    }
    if (fwdDateFilter) {
      if (!p.checkedAt) return false;
      if (isoDate(new Date(p.checkedAt)) !== fwdDateFilter) return false;
    }
    // Submitted column (createdAt) — From / To, inclusive
    if (submittedFrom || submittedTo) {
      if (!p.createdAt) return false;
      const d = isoDate(new Date(p.createdAt));
      if (submittedFrom && d < submittedFrom) return false;
      if (submittedTo   && d > submittedTo)   return false;
    }
    if (search.trim()){ const q=search.trim().toLowerCase();
      return (p.dealerName??"").toLowerCase().includes(q)||(p.rsmName??"").toLowerCase().includes(q)||
            ((p as any).tsmName??"").toLowerCase().includes(q)||
            (p.location??"").toLowerCase().includes(q)||(p.tokenNumber??"").toLowerCase().includes(q); }
    return true;
  }),[proposals,monthSel,yearSel,stateSel,dealerStatusSel,isDealerInactive,search,fwdDateFilter,submittedFrom,submittedTo,searchingAll]);
  const baseFiltered = useMemo(()=>!statusSel.length ? scopeFiltered
    : scopeFiltered.filter((p)=>statusSel.includes(p.status)),[scopeFiltered,statusSel]);
  const filtered = useMemo(() => {
    // [BTL-2026-12-15] column search: every word typed must appear in that column's text
    const n = (v: number | null | undefined) => v == null ? "" : `${v} ${Math.round(v).toLocaleString("en-IN")}`;
    const d = (iso?: string | null) => {
      if (!iso) return ""; const x = new Date(iso); if (isNaN(x.getTime())) return iso;
      const dd = String(x.getDate()).padStart(2, "0"), mm = String(x.getMonth() + 1).padStart(2, "0");
      return `${x.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })} ${dd}.${mm}.${x.getFullYear()} ${iso.slice(0, 10)}`;
    };
    const colText: Record<string, (p: ProposalResponse) => string> = {
      token:      (p) => p.tokenNumber ?? "",
      submitted:  (p) => `${d(p.createdAt)} ${p.submittedByDisplayName ?? ""} ${p.submittedBy ?? ""}`,
      vendor:     (p) => `${p.vendorName ?? ""} ${(p.activities ?? []).map((a: any) => a.vendorName ?? "").join(" ")}`,
      rsm:        (p) => `${p.rsmName ?? ""} ${p.tsmName ?? ""} ${(p as any).commandoName ?? ""}`,
      dealer:     (p) => `${p.dealerName ?? ""} ${p.location ?? ""} ${p.state ?? ""}`,
      month:      (p) => p.month ?? "",
      year:       (p) => String((p as any).year ?? ""),
      activities: (p) => (p.activities ?? []).map((a) => `${a.activityType} ${a.category ?? ""}`).join(" "),
      budget:     (p) => n(p.totalBudget),
      lead:       (p) => n(p.totalLeadTarget),
      retail:     (p) => n(p.totalRetailTarget),
      cac:        (p) => n(p.cac),
      cpl:        (p) => n(p.cpl),
      dealerReq:  (p) => (p as any).dealerSentBack ? `yes requested ${(p as any).dealerSendBackNote ?? ""}` : "no",
      status:     (p) => `${p.status === "NeedsRevision" ? "Needs revision" : p.status} ${p.checkedByEmail ? "forwarded" : ""}`,
      paApproval: (p) => p.status === "Approved" ? PA_LABEL[proposalPa(p)] : "",
    };
    const terms = Object.entries(colQ)
      .map(([k, v]) => [k, v.trim().toLowerCase().split(/\s+/).filter(Boolean)] as const)
      .filter(([k, t]) => t.length > 0 && colText[k]);
    return baseFiltered
      .filter((p) => !postSel || (p.status === "Approved" && (isPostDone(p) === (postSel === "Submitted"))))
      .filter((p) => !paSel.length || (p.status === "Approved" && paSel.includes(PA_LABEL[proposalPa(p)])))
      .filter((p) => terms.every(([k, t]) => { const s = colText[k](p).toLowerCase(); return t.every((w) => s.includes(w)); }));
  }, [baseFiltered, postSel, paSel, colQ]);
  // [BTL-2026-12-02] state-wise + dealer-wise post-activity breakdown (follows the filters above)
  const postBreakdown = useMemo(() => {
    const approved = baseFiltered.filter((p) => p.status === "Approved");
    const states = new Map<string, { done: number; pending: number }>();
    const dealers = new Map<string, { dealer: string; state: string; done: number; pending: number;
      actsDone: number; actsTotal: number; lastActual: string }>();
    for (const p of approved) {
      const done = isPostDone(p);
      const st = p.state || "—";
      const s = states.get(st) ?? { done: 0, pending: 0 };
      if (done) s.done++; else s.pending++;
      states.set(st, s);
      const key = `${st}|${(p.dealerName || "—").trim().toLowerCase()}`;
      const d = dealers.get(key) ?? { dealer: p.dealerName || "—", state: st, done: 0, pending: 0, actsDone: 0, actsTotal: 0, lastActual: "" };
      if (done) d.done++; else d.pending++;
      for (const a of p.activities ?? []) {
        d.actsTotal++;
        if (isActivityPostDone(a)) {
          d.actsDone++;
          if (a.actualEndDate! > d.lastActual) d.lastActual = a.actualEndDate!;
        }
      }
      dealers.set(key, d);
    }
    // [BTL-2026-12-08] Submitted view → only states with submitted > 0; Pending view → only pending > 0
    const stateRows = Array.from(states.entries()).map(([state, v]) => ({ state, ...v }))
      .filter((s) => postSel === "Submitted" ? s.done > 0 : postSel === "Pending" ? s.pending > 0 : true)
      .sort((a, b) => postSel === "Submitted" ? b.done - a.done || a.state.localeCompare(b.state)
                                              : b.pending - a.pending || a.state.localeCompare(b.state));
    const dealerRows = Array.from(dealers.values())
      .filter((d) => postSel === "Submitted" ? d.done > 0 : postSel === "Pending" ? d.pending > 0 : true)
      .sort((a, b) => postSel === "Submitted" ? b.done - a.done || a.dealer.localeCompare(b.dealer)
                                              : b.pending - a.pending || a.dealer.localeCompare(b.dealer));
    return { stateRows, dealerRows, approved: approved.length };
  }, [baseFiltered, postSel]);
  // Pending proposals hidden only by the Month / Year selection (shown as a hint)
  const pendingOutsidePeriod = useMemo(() => proposals.filter((p) => p.status === "Pending" && (
    (monthSel.length > 0 && !monthSel.includes(p.month)) ||
    (yearSel.length  > 0 && !yearSel.includes(propYear(p))))).length,
    [proposals, monthSel, yearSel]);
  const pendingFiltered = useMemo(()=>filtered.filter((p)=>p.status==="Pending"),[filtered]);
  // Approved AND not yet notified — the only rows the Checker can bulk-notify
  const notifiableFiltered = useMemo(
    ()=>filtered.filter((p)=>p.status==="Approved"&&!p.dealerNotified),[filtered]);
  const stats = useMemo(()=>{
    const src=scopeFiltered;                               // [BTL-2026-12-02] follows the filters
    const approved=src.filter((p)=>p.status==="Approved");
    return { total:src.length, pending:src.filter((p)=>p.status==="Pending").length,
      approved:approved.length, rejected:src.filter((p)=>p.status==="Rejected").length,
      needsRevision:src.filter((p)=>p.status==="NeedsRevision").length,
      postDone:approved.filter(isPostDone).length,
      postPending:approved.filter((p)=>!isPostDone(p)).length,
      paApproved:approved.filter((p)=>proposalPa(p)==="Approved").length,      // [BTL-2026-12-10]
      paPending:approved.filter((p)=>proposalPa(p)==="Pending").length,
      paRejected:approved.filter((p)=>proposalPa(p)==="Rejected").length,
      totalBudget:approved.reduce((s,p)=>s+p.totalBudget,0) };
  },[scopeFiltered]);
  const editTotals = useMemo(()=>{
    if (!editData) return {totalBudget:0,totalLeadTarget:0,totalRetailTarget:0,cac:0,cpl:0,totalBgauss:0};
    const tb =editData.activities.reduce((s,a)=>s+num(a.budget)+num(a.additionalBudget),0);
    const tlt=editData.activities.reduce((s,a)=>s+num(a.leadTarget),0);
    const trt=editData.activities.reduce((s,a)=>s+num(a.retailTarget),0);
    const tbg=editData.activities.reduce((s,a)=>
      s+Math.round((num(a.budget)+num(a.additionalBudget))*(num(a.bgaussShare||"100")/100)),0);
    return { totalBudget:tb,totalLeadTarget:tlt,totalRetailTarget:trt,
      cac:trt>0?tbg/trt:0,cpl:tlt>0?tbg/tlt:0,totalBgauss:tbg };
  },[editData]);

  const editActivityDateRange = useMemo(() => {
    if (!editData) return { min: TODAY_ISO, max: "" };
    const monthIdx = MONTHS.indexOf(editData.month);
    const year = parseInt(editData.year) || CURRENT_YEAR;
    if (monthIdx < 0 || !editData.month) return { min: TODAY_ISO, max: "" };
    const firstDay  = new Date(year, monthIdx, 1);
    const lastDay   = new Date(year, monthIdx + 1, 0);
    const todayDate = new Date();
    // [BTL-2026-12-15] Admin may correct past-month proposals → whole month allowed
    // [BTL-2026-12-15] Admin / Checker / Manager editing a past-month proposal (e.g. budget add-on on a
    // November proposal in December): whole month allowed — before, Save failed with "dates must fall within…"
    const minDate   = isAdmin || firstDay > todayDate ? firstDay : todayDate;
    return { min: isoDate(minDate), max: isoDate(lastDay) };
  }, [editData?.month, editData?.year, isAdmin]);

  const initActuals = useCallback((p:ProposalResponse)=>{
    const init:Record<string,ActualEntry>={};
    p.activities.forEach((a)=>{
      init[a.id]={
        actualStartDate:a.actualStartDate?.split("T")[0]??"",
        actualEndDate:a.actualEndDate?.split("T")[0]??"",
        mediaFile:null, mediaFileUrl:a.mediaFileUrl??null,
        mediaFileName:a.mediaFileName??null, mediaFileType:a.mediaFileType??null,
        uploading:false,
        proofUploading:false,
        invoiceUploading:false,
        invoiceMedia:(a.mediaFiles??[])
          .filter((m)=>m.fileType?.includes("pdf")||
            (!m.fileType?.startsWith("image/")&&!m.fileType?.startsWith("video/")))
          .map((m)=>({
            id:m.id,fileUrl:m.fileUrl,fileName:m.fileName,fileType:m.fileType,
            capturedAt:m.capturedAt??new Date().toISOString(),
            latitude:null, longitude:null,
          })),
        proofMedia:(a.mediaFiles??[])
          .filter((m)=>m.fileType?.startsWith("image/")||m.fileType?.startsWith("video/"))
          .map((m)=>({
          id:m.id,fileUrl:m.fileUrl,fileName:m.fileName,fileType:m.fileType,
          capturedAt:m.capturedAt??new Date().toISOString(),
          latitude:m.latitude??null, longitude:m.longitude??null,
        })),
        dailyEntries:(()=>{
          const serverDaily = (a as any).dailyData;
          if (serverDaily) {
            try {
              const parsed = JSON.parse(serverDaily) as DailyEntry[];
              if (Array.isArray(parsed) && parsed.length > 0) return parsed;
            } catch {}
          }
          return buildDailyEntries(a.actualStartDate??a.startDate,a.actualEndDate??a.endDate);
        })(),
      };
    });
    setActualsData(init);
  },[]);

  const initBudgetAdd = useCallback((p:ProposalResponse)=>{
    const init:Record<string,string>={};
    p.activities.forEach((a)=>{ init[a.id]=String(a.additionalBudget??0); });
    setBudgetAddAmounts(init); setBudgetAddNote("");
  },[]);

  const setActualField=(id:string,key:"actualStartDate"|"actualEndDate",v:string)=>
    setActualsData((prev)=>({...prev,[id]:{...prev[id],[key]:v}}));

  const setDailyField=(activityId:string,date:string,key:keyof DailyEntry,v:number)=>
    setActualsData((prev)=>{
      const acc=prev[activityId]; if(!acc) return prev;
      let entries=acc.dailyEntries.map((e)=>e.date===date?{...e,[key]:v}:e);
      if (key==="bookingActual" || (key as string)==="retailMtdActivity") {
        entries=recalcBookingInHand(entries);
      }
      if (key==="inLms" || key==="enquiryActual") {
        entries=recalcEnquiryGap(entries);
      }
      if ((key as string)==="retailMtdActivity" || (key as string)==="retailMtd") {
        entries=recalcRetailMtd(entries);
      }
      return {...prev,[activityId]:{...acc,dailyEntries:entries}};
  });

  const rebuildDailyEntries=(activityId:string,startDate:string,endDate:string)=>{
    const fresh=buildDailyEntries(startDate,endDate);
    setActualsData((prev)=>{
      const existing=prev[activityId]?.dailyEntries??[];
      // [BTL-2026-12-10] keep days outside the new range that already have figures (never drop data)
      const inRange=fresh.map((ne)=>existing.find((e)=>e.date===ne.date)??ne);
      const keptOutside=existing.filter((e)=>(e.date<startDate||e.date>endDate)&&
        Object.entries(e).some(([k,v])=>k!=="date"&&typeof v==="number"&&v>0));
      const merged=(startDate&&endDate)?[...keptOutside,...inRange].sort((x,y)=>x.date.localeCompare(y.date)):existing;
      return {...prev,[activityId]:{...prev[activityId],
        dailyEntries:recalcRetailMtd(recalcEnquiryGap(recalcBookingInHand(merged)))}};
    });
  };

  const handleProofUpload=async(activityId:string,files:FileList)=>{
    const proposalId = selected?.id;
    if (!proposalId) {
      showToast("Error: No proposal selected. Please close and reopen.", false);
      return;
    }
    const fileArray = Array.from(files);
    setActualsData((prev)=>({...prev,[activityId]:{...prev[activityId],proofUploading:true}}));
    try {
      const geo=await captureGeo();
      const capturedAt=new Date().toISOString();
      for (const file of fileArray){
        const uploaded = await uploadActivityMedia(file, instance);

        const saved = await addActivityMedia(proposalId, activityId, {
          fileUrl: uploaded.url,
          fileName: uploaded.fileName,
          fileType: uploaded.fileType,
          capturedAt,
          latitude: geo?.lat ?? null,
          longitude: geo?.lng ?? null,
        }, instance);

        const proof:ProofMedia={
          id: saved.id,
          fileUrl: saved.fileUrl,
          fileName: saved.fileName,
          fileType: saved.fileType,
          capturedAt: saved.capturedAt ?? capturedAt,
          latitude: saved.latitude ?? geo?.lat ?? null,
          longitude: saved.longitude ?? geo?.lng ?? null,
        };
        setActualsData((prev)=>({...prev,[activityId]:{...prev[activityId],
          proofMedia:[...prev[activityId].proofMedia,proof]}}));

        const mediaEntry: ActivityMediaResponse = {
          id: saved.id, fileUrl: saved.fileUrl, fileName: saved.fileName,
          fileType: saved.fileType, capturedAt: saved.capturedAt ?? capturedAt,
          latitude: saved.latitude ?? geo?.lat ?? null,
          longitude: saved.longitude ?? geo?.lng ?? null,
        };
        const syncMedia = (act: ActivityResponse) =>
          act.id === activityId
            ? { ...act, mediaFiles: [...(act.mediaFiles ?? []), mediaEntry] }
            : act;
        setProposals(prev => prev.map(pr =>
          pr.id === proposalId ? { ...pr, activities: pr.activities.map(syncMedia) } : pr));
        setSelected(prev => prev && prev.id === proposalId
          ? { ...prev, activities: prev.activities.map(syncMedia) } : prev);
      }

      showToast(geo?"Photo(s) saved with GPS 📍":"Photo(s) saved (no GPS)",true);

    } catch(err){
      showToast(err instanceof Error ? err.message : "Upload failed.", false);
    } finally {
      setActualsData((prev)=>({...prev,[activityId]:{...prev[activityId],proofUploading:false}}));
    }
  };

  const removeProof=(activityId:string,id:string)=>
    setActualsData((prev)=>({...prev,[activityId]:{...prev[activityId],
      proofMedia:prev[activityId].proofMedia.filter((m)=>m.id!==id)}}));

  const handleInvoiceUpload=async(activityId:string,files:FileList)=>{
    const proposalId=selected?.id;
    if(!proposalId) return;
    const fileArray=Array.from(files);
    setActualsData((prev)=>({...prev,[activityId]:{...prev[activityId],invoiceUploading:true}}));
    try {
      for(const file of fileArray){
        const uploaded=await uploadActivityMedia(file,instance);
        const saved=await addActivityMedia(proposalId,activityId,{
          fileUrl:uploaded.url,fileName:uploaded.fileName,fileType:uploaded.fileType,
          capturedAt:new Date().toISOString(),latitude:null,longitude:null,
        },instance);
        const inv:ProofMedia={
          id:saved.id,fileUrl:saved.fileUrl,fileName:saved.fileName,fileType:saved.fileType,
          capturedAt:saved.capturedAt??new Date().toISOString(),latitude:null,longitude:null,
        };
        setActualsData((prev)=>({...prev,[activityId]:{...prev[activityId],
          invoiceMedia:[...prev[activityId].invoiceMedia,inv]}}));

        const mediaEntry: ActivityMediaResponse = {
          id: saved.id, fileUrl: saved.fileUrl, fileName: saved.fileName,
          fileType: saved.fileType, capturedAt: saved.capturedAt ?? new Date().toISOString(),
          latitude: null, longitude: null,
        };
        const syncMedia = (act: ActivityResponse) =>
          act.id === activityId
            ? { ...act, mediaFiles: [...(act.mediaFiles ?? []), mediaEntry] }
            : act;
        setProposals(prev => prev.map(pr =>
          pr.id === proposalId ? { ...pr, activities: pr.activities.map(syncMedia) } : pr));
        setSelected(prev => prev && prev.id === proposalId
          ? { ...prev, activities: prev.activities.map(syncMedia) } : prev);
      }
      showToast(`${fileArray.length} invoice${fileArray.length>1?"s":""} uploaded.`,true);
    } catch(err){ showToast(err instanceof Error?err.message:"Upload failed.",false); }
    finally { setActualsData((prev)=>({...prev,[activityId]:{...prev[activityId],invoiceUploading:false}})); }
  };

  const removeInvoice=(activityId:string,id:string)=>
    setActualsData((prev)=>({...prev,[activityId]:{...prev[activityId],
      invoiceMedia:prev[activityId].invoiceMedia.filter((m)=>m.id!==id)}}));

  const handleEditMediaUpload=async(idx:number,files:FileList)=>{
    const actId=editData?.activities[idx]?.id??String(idx);
    setUploadingMedia((prev)=>({...prev,[actId]:true}));
    try {
      const uploaded:EditMediaFile[]=[];
      for (const file of Array.from(files)){
        const d=await uploadActivityMedia(file,instance);
        uploaded.push({id:crypto.randomUUID(),fileUrl:d.url,fileName:d.fileName,fileType:d.fileType});
      }
      setEditData((d)=>d?{...d,activities:d.activities.map((a,i)=>
        i===idx?{...a,mediaFiles:[...a.mediaFiles,...uploaded]}:a)}:d);
      showToast("Uploaded.",true);
    } catch(err){ showToast(err instanceof Error?err.message:"Upload failed.",false); }
    finally { setUploadingMedia((prev)=>({...prev,[actId]:false})); }
  };

  const removeEditMedia=(idx:number,mediaId:string)=>
    setEditData((d)=>d?{...d,activities:d.activities.map((a,i)=>
      i===idx?{...a,mediaFiles:a.mediaFiles.filter((m)=>m.id!==mediaId)}:a)}:d);

  // ── Save actuals — blocked if any actual date is outside proposal month + next month ──
  const saveActuals=async(opts?:{ skipCheck?:boolean })=>{
    if (!selected) return;
    const rng=getActualDateRange(selected.month,(selected as any).year);
    const bad=selected.activities.find((a)=>{
      const d=actualsData[a.id];
      return [d?.actualStartDate,d?.actualEndDate].some((v)=>!!v&&(v<rng.min||v>rng.max));
    });
    if (bad) {
      showToast(`"${bad.activityType}": actual dates must be within ${rng.label}.`,false);
      return;
    }
    const badOrder=selected.activities.find((a)=>{
      const d=actualsData[a.id];
      return !!d?.actualStartDate&&!!d?.actualEndDate&&d.actualEndDate<d.actualStartDate;
    });
    if (badOrder) {
      showToast(`"${badOrder.activityType}": Actual End cannot be before Actual Start.`,false);
      return;
    }
    // [BTL-2026-12-12] something missing → popup first (Go back / Save anyway & notify)
    if (!opts?.skipCheck) {
      const miss=missingFromForm(selected.activities as any, actualsData as any, actualBudgets);
      if (miss.length) { setMissingPopup(miss); return; }
    }
    setActualsLoading(true);
    try {
      const payload=selected.activities.map((a)=>{
        const d=actualsData[a.id];
        return {
          activityId:a.id,
          actualStartDate:d?.actualStartDate||null,
          actualEndDate:d?.actualEndDate||null,
          mediaFileUrl:d?.mediaFileUrl??null,
          mediaFileName:d?.mediaFileName??null,
          mediaFileType:d?.mediaFileType??null,
          dailyData: d?.dailyEntries?.length ? JSON.stringify(d.dailyEntries) : null,
          actualBudget: budgetPayload(actualBudgets[a.id]),   // [BTL-2026-12-12]
        };
      });
      const updated=await updateProposalActuals(selected.id,payload as any,instance);
      setProposals((prev)=>prev.map((p)=>p.id===updated.id?updated:p));
      setSelected(updated);
      showToast("Actuals saved.",true);
    } catch(err){ showToast(err instanceof Error?err.message:"Failed.",false); }
    finally { setActualsLoading(false); }
  };

  const openModal=(p:ProposalResponse)=>{
    setSelected(p); setEditData(toEditable(p)); setIsEditing(false); setShowSendBack(false); setCacOverride(false);
    setNote(p.approverNote??""); setSendBackNote("");
    setShowNotifyDealer(false); setDealerEmailMode("dealer");
    setDealerEmailInput(p.dealerEmail??"");
    initActuals(p); initBudgetAdd(p); setOpenActualsId(null);
    setShowBudgetAddPanel(false);
  };
  const closeModal=()=>{
    setSelected(null); setEditData(null); setIsEditing(false); setShowSendBack(false);
    setShowNotifyDealer(false); setDealerEmailInput(""); setActualsData({}); setOpenActualsId(null);
    setShowBudgetAddPanel(false);
  };

  const setF=(key:keyof Omit<EditableProposal,"activities">,v:string)=>
    setEditData((d)=>{
      if (!d) return d;
      const next = { ...d, [key]: v };
      if (key === "month") {
        next.activities = next.activities.map((a) => ({ ...a, startDate: "", endDate: "" }));
      }
      return next;
    });
  const setAF=(idx:number,key:keyof EditActivity,v:string)=>
    setEditData((d)=>d?{...d,activities:d.activities.map((a,i)=>i===idx?{...a,[key]:v}:a)}:d);
  const addRow=()=>setEditData((d)=>d?{...d,activities:[...d.activities,
    {activityType:"",category:"",categoryLocked:false,subcategory:"",qty:"1",
     leadTarget:"",salesPercent:"",retailTarget:"",retailLocked:false,startDate:"",endDate:"",
     budget:"",additionalBudget:"0",bgaussShare:"100",vendorId:"",remarks:"",mediaFiles:[]}]}:d);
  const removeRow=(idx:number)=>setEditData((d)=>(!d||d.activities.length<=1)?d:
    {...d,activities:d.activities.filter((_,i)=>i!==idx)});

  const handleEditActivityNameChange=(idx:number,activityName:string)=>{
    const group=activityGroups.find((g)=>g.activityName.toLowerCase()===activityName.toLowerCase());
    setEditData((d)=>d?{...d,activities:d.activities.map((a,i)=>i===idx?{
      ...a,activityType:activityName,category:group?group.activityType:a.category,
      categoryLocked:!!group,subcategory:"",qty:"1",
    }:a)}:d);
  };
  const handleEditSubcategoryChange=(idx:number,_activityName:string,subcategory:string)=>
    setEditData((d)=>d?{...d,activities:d.activities.map((a,i)=>
      i===idx?{...a,subcategory,qty:"1"}:a)}:d);

  const saveEdits=async()=>{
    if (!selected||!editData) return;
    const { min, max } = editActivityDateRange;
    const outOfRange = editData.activities.find(a =>
      (a.startDate && a.startDate < min) ||
      (max && a.startDate && a.startDate > max) ||
      (max && a.endDate && a.endDate > max)
    );
    if (outOfRange) {
      showToast(`All activity dates must fall within ${editData.month} ${editData.year}.`, false);
      return;
    }
    setSaveLoading(true);
    try {
      const payload={
        dealerName:editData.dealerName,location:editData.location,state:editData.state,
        type:editData.type,rsmName:editData.rsmName,tsmName:editData.tsmName||"",
        commandoName:editData.commandoName||null,checkerRemarks:editData.checkerRemarks||"",
        month:editData.month,year:editData.year,eligibility:editData.eligibility,remarks:editData.remarks,
        vendorId:editData.vendorId?Number(editData.vendorId):null,vendorName:editData.vendorName||null,
        activities:editData.activities.map((a)=>({
          activityType:a.activityType,category:a.category||null,
          subcategory:a.subcategory||null,qty:num(a.qty)||1,
          leadTarget:num(a.leadTarget),retailTarget:num(a.retailTarget),
          startDate:a.startDate,endDate:a.endDate,budget:num(a.budget),
          additionalBudget:num(a.additionalBudget),
          bgaussShare:num(a.bgaussShare)>0?num(a.bgaussShare):100,
          salesPercent:a.salesPercent.trim()?parseFloat(a.salesPercent):null,
          vendorId:a.vendorId?Number(a.vendorId):null,remarks:a.remarks,
          mediaFiles:a.mediaFiles.map((m)=>({fileUrl:m.fileUrl,fileName:m.fileName,fileType:m.fileType})),
        })),
        totalBudget:editTotals.totalBudget,totalLeadTarget:Math.round(editTotals.totalLeadTarget),
        totalRetailTarget:Math.round(editTotals.totalRetailTarget),cac:editTotals.cac,cpl:editTotals.cpl,
      };
      const updated=await updateProposal(selected.id,payload as any,instance);
      setProposals((prev)=>prev.map((p)=>p.id===updated.id?updated:p));
      setSelected(updated);
      const editable=toEditable(updated);
      editable.activities=editable.activities.map((ea,idx)=>({
        ...ea,bgaussShare:(()=>{
          const sent=payload.activities[idx]?.bgaussShare;
          const sv=(updated.activities[idx] as any)?.bgaussShare;
          return (sv&&sv>0)?safeBgaussShare(sv):sent?String(sent):"100";
        })(),
      }));
      setEditData(editable); setIsEditing(false); showToast("Proposal updated.",true);
      setTimeout(() => loadProposals(), 500);
    } catch(err){ showToast(err instanceof Error?err.message:"Save failed.",false); }
    finally { setSaveLoading(false); }
  };

  const decide=async(action:"Approved"|"Rejected")=>{
    if (!selected) return;
    // [BTL-2026-12-18] CAC deviation: the reason is required and is saved at the start of the approver note
    let finalNote = note.trim();
    const _bg = selected.activities.reduce((s,a)=>s+calcBgAmt(a.budget,a.additionalBudget,a.bgaussShare),0);
    const _rt = selected.totalRetailTarget;
    const cacInfo = _rt>0 && _bg/_rt > (selected.allowedCac??4000) ? { live:_bg/_rt, allowed:selected.allowedCac??4000 } : null;
    if (cacInfo && action==="Approved") {
      if (!cacOverride || finalNote.length < 10) { showToast("Tick 'Approve CAC deviation' and write the reason (min 10 characters).",false); return; }
      finalNote = `[CAC deviation approved: ₹${Math.round(cacInfo.live).toLocaleString("en-IN")} vs allowed ₹${cacInfo.allowed.toLocaleString("en-IN")}/vehicle] ${finalNote}`;
    }
    if (isDeputyFinal) finalNote = `[Final decision by ${account?.name ?? "Seema Shakya"} on behalf of Final Approver] ${finalNote}`.trim();   // [BTL-2026-12-21]
    setActionLoading(true);
    try {
      const updated=await decideProposal(selected.id,
        {status:action,approverNote:finalNote||null,approvedBy:account?.username??null},instance);
      setCacOverride(false);
      setProposals((prev)=>prev.map((p)=>p.id===updated.id?updated:p));
      setSelected(updated); initActuals(updated);
      showToast(action==="Approved"?"Approved.":"Rejected.",action==="Approved"); setNote("");
    } catch(err){ showToast(err instanceof Error?err.message:"Failed.",false); }
    finally { setActionLoading(false); }
  };

  const handleSendBack=async()=>{
    if (!selected) return; setActionLoading(true);
    try {
      const updated=await sendBackProposal(selected.id,
        {note:sendBackNote.trim()||null,sentBackBy:account?.username??null},instance);
      setProposals((prev)=>prev.map((p)=>p.id===updated.id?updated:p));
      setSelected(updated); setShowSendBack(false); setSendBackNote("");
      showToast("Sent back for revision.",true);
    } catch(err){ showToast(err instanceof Error?err.message:"Failed.",false); }
    finally { setActionLoading(false); }
  };

  const handleForward=async()=>{
    if (!selected) return; setForwardLoading(true);
    try {
      const updated=await forwardProposalToApprover(selected.id,instance);
      setProposals((prev)=>prev.map((p)=>p.id===updated.id?updated:p));
      setSelected(updated); showToast("Forwarded to Final Approver.",true);
    } catch(err){ showToast(err instanceof Error?err.message:"Forward failed.",false); }
    finally { setForwardLoading(false); }
  };

  // ── Notify Dealer — ONE-TIME. Once dealerNotified is true only the
  // "✓ Dealer notified" status is shown; the backend also rejects repeats (409). ──
  const handleNotifyDealer=async()=>{
    if (!selected||selected.dealerNotified||notifyLoading||!dealerEmailInput.trim()) return;
    setNotifyLoading(true);
    try {
      const teamEmails = getTeamEmailsFor(selected);
      const updated=await notifyDealer(selected.id,dealerEmailInput.trim(),instance,teamEmails);
      setProposals((prev)=>prev.map((p)=>p.id===updated.id?updated:p));
      setSelected(updated); setShowNotifyDealer(false);
      const ccCount = [teamEmails.rsmEmail, teamEmails.tsmEmail, teamEmails.commandoEmail].filter(Boolean).length;
      showToast(`Dealer notified${ccCount>0?` (cc'd ${ccCount} team member${ccCount>1?"s":""})`:""}.`,true);
    } catch(err){ showToast(err instanceof Error?err.message:"Notify failed.",false); }
    finally { setNotifyLoading(false); }
  };

  const handleBudgetAddSubmit=async()=>{
    if (!selected) return; setBudgetAddLoading(true);
    try {
      const updatedActivities=selected.activities.map((a)=>({
        activityType:a.activityType,category:a.category??null,
        subcategory:(a as any).subcategory??null,qty:(a as any).qty??1,
        leadTarget:a.leadTarget,retailTarget:a.retailTarget,
        startDate:a.startDate,endDate:a.endDate,budget:a.budget,
        additionalBudget:num(budgetAddAmounts[a.id]??"0"),
        bgaussShare:a.bgaussShare>0?a.bgaussShare:100,
        salesPercent:(a as any).salesPercent??null,
        vendorId:a.vendorId??null,remarks:a.remarks??"",
        mediaFiles:(a.mediaFiles??[]).map((m:ActivityMediaResponse)=>({
          fileUrl:m.fileUrl,fileName:m.fileName,fileType:m.fileType,
        })),
      }));
      const totalBudget=updatedActivities.reduce((s,a)=>s+a.budget+a.additionalBudget,0);
      const totalBgauss=updatedActivities.reduce((s,a)=>
        s+Math.round((a.budget+a.additionalBudget)*((a.bgaussShare??100)/100)),0);
      const payload={
        dealerName:selected.dealerName,location:selected.location,state:selected.state,
        type:selected.type,rsmName:selected.rsmName,tsmName:(selected as any).tsmName??"",
        commandoName:selected.commandoName??null,month:selected.month,
        eligibility:selected.eligibility,remarks:selected.remarks??"",
        vendorId:selected.vendorId??null,vendorName:selected.vendorName??null,
        checkerRemarks:budgetAddNote
          ?`[Budget Addition Request from Dealer] ${budgetAddNote}`
          :"[Budget Addition Request from Dealer] Additional budget added as per dealer request.",
        activities:updatedActivities,totalBudget,
        totalLeadTarget:selected.totalLeadTarget,totalRetailTarget:selected.totalRetailTarget,
        cac:selected.totalRetailTarget>0?totalBgauss/selected.totalRetailTarget:0,
        cpl:selected.totalLeadTarget>0?totalBgauss/selected.totalLeadTarget:0,
      };
      const updated=await updateProposal(selected.id,payload as any,instance);
      setProposals((prev)=>prev.map((p)=>p.id===updated.id?updated:p));
      setSelected(updated); initBudgetAdd(updated);
      showToast("Additional budget saved.",true);
      const forwarded=await forwardProposalToApprover(updated.id,instance);
      setProposals((prev)=>prev.map((p)=>p.id===forwarded.id?forwarded:p));
      setSelected(forwarded); setShowBudgetAddPanel(false);
      showToast("Budget addition forwarded to Final Approver for re-approval.",true);
    } catch(err){ showToast(err instanceof Error?err.message:"Failed to submit.",false); }
    finally { setBudgetAddLoading(false); }
  };

  // ── [BTL-2026-10-26] Admin: permanently delete a proposal (typed-token confirmation) ──
  const handleDeleteProposal = async (p: ProposalResponse) => {
    if (!isSuperAdmin || deletingId) return;
    const token = p.tokenNumber ?? p.id.slice(-6);
    const extra = p.status === "Approved"
      ? "\n\n⚠ This proposal is APPROVED — its post-activity data, photos, invoices and approval history will also be deleted."
      : "";
    const typed = window.prompt(
      `Delete proposal ${token} — ${p.dealerName} (${p.month} ${p.year})?${extra}\n\nThis cannot be undone. Type the token number to confirm:`);
    if (typed === null) return;
    if (typed.trim() !== token) { showToast("Token did not match — nothing was deleted.", false); return; }
    setDeletingId(p.id);
    try {
      await deleteProposal(p.id, instance);
      setProposals(prev => prev.filter(x => x.id !== p.id));
      setSelectedIds(prev => { const n = new Set(prev); n.delete(p.id); return n; });
      setNotifySelectedIds(prev => { const n = new Set(prev); n.delete(p.id); return n; });
      if (selected?.id === p.id) closeModal();
      showToast(`Proposal ${token} deleted.`, true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Delete failed.", false);
    } finally { setDeletingId(null); }
  };

  // ── [BTL-2026-10-26] Checker: ONE summary mail to the Final Approver (individual forward mails are off) ──
  const forwardedPendingCount = proposals.filter(p => p.checkedByEmail && p.status === "Pending").length;
  const handleSendForwardSummary = async () => {
    if (summarySending) return;
    if (!window.confirm(`Send ONE summary mail to the Final Approver covering ${forwardedPendingCount} forwarded proposal(s)?`)) return;
    setSummarySending(true);
    try {
      const r = await sendForwardSummary(instance);
      showToast(`Summary sent to Final Approver — ${r.proposals} proposal(s).`, true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Summary mail failed.", false);
    } finally { setSummarySending(false); }
  };

  // ── [BTL-2026-10-26c] Admin: delete many proposals (type DELETE to confirm) ──
  const handleBulkDelete = async () => {
    if (!isSuperAdmin || bulkDeleting || deleteSel.size === 0) return;
    const list = proposals.filter((p) => deleteSel.has(p.id));
    const approvedCount = list.filter((p) => p.status === "Approved").length;
    const typed = window.prompt(
      `Permanently delete ${list.length} proposal(s)?` +
      (approvedCount ? `\n\n⚠ ${approvedCount} of them are APPROVED — their post-activity data, photos, invoices and approval history will also be deleted.` : "") +
      "\n\nThis cannot be undone. Type DELETE to confirm:");
    if (typed === null) return;
    if (typed.trim().toUpperCase() !== "DELETE") { showToast("Not confirmed — nothing was deleted.", false); return; }
    let ok = 0; const failed: string[] = [];
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      setBulkDeleting(`Deleting ${i + 1}/${list.length}…`);
      try {
        await deleteProposal(p.id, instance);
        ok++;
        setProposals((prev) => prev.filter((x) => x.id !== p.id));
        setSelectedIds((prev) => { const n = new Set(prev); n.delete(p.id); return n; });
        setNotifySelectedIds((prev) => { const n = new Set(prev); n.delete(p.id); return n; });
      } catch (err) {
        failed.push(`${p.tokenNumber ?? p.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    setDeleteSel(new Set()); setBulkDeleting(null);
    if (selected && list.some((p) => p.id === selected.id)) closeModal();
    showToast(failed.length ? `${ok} deleted, ${failed.length} failed — see browser console.` : `✓ ${ok} proposal${ok !== 1 ? "s" : ""} deleted.`, failed.length === 0);
    if (failed.length) console.warn("[BULK-DELETE] failures:\n" + failed.join("\n"));
  };

  // ── [BTL-2026-10-28] sorting (every header) + pagination ──
  // Click a header: ▲ ascending → ▼ descending → back to normal order.
  // Page goes back to 1 whenever a filter or the search changes.
  const apGetters = useMemo(() => ({
    token:      (p: ProposalResponse) => p.tokenNumber ?? "",
    submitted:  (p: ProposalResponse) => p.createdAt ?? "",
    vendor:     (p: ProposalResponse) => p.vendorName ?? "",
    rsm:        (p: ProposalResponse) => p.rsmName ?? "",
    dealer:     (p: ProposalResponse) => p.dealerName ?? "",
    month:      (p: ProposalResponse) => MONTHS.indexOf(p.month),
    year:       (p: ProposalResponse) => Number((p as any).year) || 0,
    activities: (p: ProposalResponse) => p.activities.length,
    budget:     (p: ProposalResponse) => p.totalBudget,
    lead:       (p: ProposalResponse) => p.totalLeadTarget,
    retail:     (p: ProposalResponse) => p.totalRetailTarget,
    cac:        (p: ProposalResponse) => p.cac,
    cpl:        (p: ProposalResponse) => p.cpl,
    dealerReq:  (p: ProposalResponse) => ((p as any).dealerSentBack ? 1 : 0),
    status:     (p: ProposalResponse) => (p.status === "NeedsRevision" ? "Needs revision" : p.status),
    paApproval: (p: ProposalResponse) => (p.status === "Approved" ? PA_LABEL[proposalPa(p)] : ""),
  }), []);
  const tbl = useSortPage(filtered, apGetters, {
    storageKey: "approver", pageSize: 25,
    resetOn: [statusSel, monthSel, yearSel, stateSel, dealerStatusSel, search, submittedFrom, submittedTo, fwdDateFilter, paSel, postSel, colQ],
  });
  const sp = { sortKey: tbl.sortKey, sortDir: tbl.sortDir, onSort: tbl.onSort };

  const [lastForwardMail, setLastForwardMail] = useState<ForwardSummaryMailResult | null>(null);   // [BTL-2026-10-27e]
  const toggleActuals=(activityId:string)=>
    setOpenActualsId((prev)=>prev===activityId?null:activityId);
  const forwardablePending  = pendingFiltered.filter(p=>!p.checkedByEmail);
  const allPendingSelected  = forwardablePending.length>0 && forwardablePending.every(p=>selectedIds.has(p.id));
  const somePendingSelected = forwardablePending.some(p=>selectedIds.has(p.id));
  const toggleSelectAll=()=>{
    if (allPendingSelected) setSelectedIds(new Set());
    else setSelectedIds(new Set(forwardablePending.map((p)=>p.id)));
  };
  const toggleOne=(id:string,isPending:boolean)=>{
    const p = proposals.find(x=>x.id===id);
    if (p?.checkedByEmail) return;
    if (!isPending) return;
    setSelectedIds((prev)=>{ const n=new Set(prev); n.has(id)?n.delete(id):n.add(id); return n; });
  };
  const allNotifySelected = notifiableFiltered.length>0 && notifiableFiltered.every(p=>notifySelectedIds.has(p.id));
  const toggleNotifySelectAll=()=>{
    if (allNotifySelected) setNotifySelectedIds(new Set());
    else setNotifySelectedIds(new Set(notifiableFiltered.map(p=>p.id)));
  };
  const handleBulkApprove=async()=>{
    if (selectedIds.size===0) return; setBulkApproving(true);
    let ok=0,fail=0;
    for (const id of Array.from(selectedIds)){
      try {
        const updated=await decideProposal(id,
          {status:"Approved",approverNote:bulkNote.trim()||null,approvedBy:account?.username??null},instance);
        setProposals((prev)=>prev.map((p)=>p.id===updated.id?updated:p)); ok++;
      } catch { fail++; }
    }
    setSelectedIds(new Set()); setShowBulkPanel(false); setBulkNote("");
    showToast(fail===0?`✓ ${ok} proposal${ok>1?"s":""} approved.`:`${ok} approved, ${fail} failed.`,fail===0);
    setBulkApproving(false);
  };

  // ── Bulk Notify Dealer — same logic as the modal button, ONE-TIME per proposal.
  // Already-notified proposals are skipped (and cannot be selected in the table).
  const handleBulkNotifyDealer = async () => {
    if (notifySelectedIds.size === 0 || bulkNotifying) return;
    setBulkNotifying(true);
    let successCount = 0; let failCount = 0; let noEmailCount = 0; let alreadyCount = 0;
    const failedDetails: string[] = [];

    // Acquire the Graph token ONCE for the whole batch (avoids AAD throttling).
    let graphToken = "";
    try {
      graphToken = await getGraphTokenForBulk(instance);
    } catch {
      showToast("Could not get Microsoft Graph token — sign-in may have expired. Please refresh and try again.", false);
      setBulkNotifying(false);
      return;
    }
    if (!graphToken) {
      showToast("No Graph token available — grant mail permission and try again.", false);
      setBulkNotifying(false);
      return;
    }

    let dealerAccounts: Awaited<ReturnType<typeof fetchDealerUsers>> = [];
    const needsFetch = Array.from(notifySelectedIds).some(id => {
      const p = proposals.find(x => x.id === id);
      return p && !p.dealerNotified && !p.dealerEmail;
    });
    if (needsFetch) {
      try { dealerAccounts = await fetchDealerUsers(instance); } catch {}
    }

    const ids = Array.from(notifySelectedIds);
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      const p = proposals.find(x => x.id === id);
      if (!p) continue;
      if (p.dealerNotified) { alreadyCount++; continue; }
      let email = p.dealerEmail ?? "";
      if (!email) {
        const match = dealerAccounts.find(d =>
          d.dealerName?.trim().toLowerCase() === p.dealerName?.trim().toLowerCase() ||
          (d as any).dealerCode === (p as any).dealerCode
        );
        email = match?.email ?? "";
      }
      if (!email) { noEmailCount++; continue; }
      try {
        const teamEmails = getTeamEmailsFor(p);
        const updated = await notifyDealer(id, email, instance, teamEmails, graphToken);
        setProposals(prev => prev.map(x => x.id === updated.id ? updated : x));
        successCount++;
      } catch (err) {
        failCount++;
        const msg = err instanceof Error ? err.message : String(err);
        failedDetails.push(`${p.tokenNumber ?? id}: ${msg}`);
        console.error(`[BULK-NOTIFY] Failed for ${p.tokenNumber ?? id}:`, err);
      }
      // Gap between Graph sendMail calls (per-mailbox rate limit).
      if (i < ids.length - 1) await new Promise(r => setTimeout(r, 300));
    }

    setNotifySelectedIds(new Set());
    setBulkNotifying(false);
    const parts: string[] = [];
    if (successCount > 0) parts.push(`✓ ${successCount} dealer${successCount > 1 ? "s" : ""} notified`);
    if (failCount    > 0) parts.push(`${failCount} failed`);
    if (noEmailCount > 0) parts.push(`${noEmailCount} skipped (no email found)`);
    if (alreadyCount > 0) parts.push(`${alreadyCount} skipped (already notified)`);
    showToast(parts.join(" · ") || "Nothing to send.", failCount === 0 && noEmailCount === 0);
    if (failedDetails.length > 0) {
      console.warn("[BULK-NOTIFY] Failure details:\n" + failedDetails.join("\n"));
    }
  };

  const dealerSentBack    =(p:ProposalResponse)=>(p as any).dealerSentBack;
  const dealerSendBackNote=(p:ProposalResponse)=>(p as any).dealerSendBackNote;
  const calcBgAmt=(budget:number,add:number,share:number|null)=>
    Math.round((budget+add)*((share&&share>0?share:100)/100));

  const liveAdd = (activityId: string, savedAdd: number): number =>
    showBudgetAddPanel ? num(budgetAddAmounts[activityId] ?? String(savedAdd)) : savedAdd;

  const liveBudgetTotals = () => {
    const acts = selected?.activities ?? [];
    const tBudget = acts.reduce((s, a) => s + a.budget + liveAdd(a.id, a.additionalBudget), 0);
    const tBgauss = acts.reduce((s, a) =>
      s + calcBgAmt(a.budget, liveAdd(a.id, a.additionalBudget), a.bgaussShare), 0);
    const tRetail = selected?.totalRetailTarget ?? 0;
    const tLead   = selected?.totalLeadTarget   ?? 0;
    return {
      totalBudget:  tBudget,
      totalBgauss:  tBgauss,
      cac:          tRetail > 0 ? tBgauss / tRetail : 0,
      cpl:          tLead   > 0 ? tBgauss / tLead   : 0,
    };
  };

  const activityNameOptions=activityGroups.map((g)=>g.activityName);
  const NOWRAP = { whiteSpace: "nowrap" as const };   // [BTL-2026-10-28] ₹ cells never wrap

  return (
    <div className="ap-page">
      <main className="ap-main">
        <div className="ap-page-header">
          <div>
            <h1 className="ap-page-title">{isAdmin?"Approver Portal":"My Proposals"}</h1>
            <p className="ap-page-sub">{isAdmin?"Review, edit, approve or reject RSM activity proposals.":"Track the status of your submitted proposals."}</p>
          </div>
          {!isAdmin&&<button className="ap-new-btn" onClick={()=>navigate("/rsm-form")}>+ New Proposal</button>}
        </div>
        {loading&&<div className="ap-loading"><div className="ap-spinner"/><p>Loading proposals…</p></div>}
        {!loading&&fetchError&&(<div className="ap-error-state"><p className="ap-error-msg">⚠ {fetchError}</p><button className="ap-retry-btn" onClick={loadProposals}>Retry</button></div>)}
        {!loading&&!fetchError&&(
          <>
            {isFinalApprover&&proposals.filter(p=>p.checkedByEmail&&p.status==="Pending").length>0&&(
              <div style={{ background:"#f0fdf4",border:"2px solid #bbf7d0",borderRadius:10,
                padding:"12px 18px",marginBottom:12,display:"flex",alignItems:"center",
                gap:12,flexWrap:"wrap" }}>
                <span style={{ fontSize:22 }}>📋</span>
                <div>
                  <div style={{ fontWeight:700,color:"#166534",fontSize:14 }}>
                    {proposals.filter(p=>p.checkedByEmail&&p.status==="Pending").length} proposal{proposals.filter(p=>p.checkedByEmail&&p.status==="Pending").length!==1?"s":""} forwarded by Checker for your review
                  </div>
                  <div style={{ fontSize:12,color:"#16a34a",marginTop:2 }}>
                    Pre-selected below. Use Bulk Approve or open each to Approve / Reject.
                  </div>
                </div>
                <button onClick={()=>{
                  const fwd = proposals.filter(p=>p.checkedByEmail&&p.status==="Pending");
                  setSelectedIds(new Set(fwd.map(p=>p.id)));
                }} style={{ marginLeft:"auto",background:"#16a34a",color:"#fff",border:"none",
                  borderRadius:7,padding:"8px 18px",fontWeight:700,fontSize:13,cursor:"pointer" }}>
                  ☑ Select All Forwarded
                </button>
              </div>
            )}
            <div className={`ap-stats ap-stats--${isAdmin?"admin":"user"}`}>
              <StatCard label="Total" value={stats.total} color="navy" active={filterStatus==="All"} onClick={()=>setFilterStatus("All")}/>
              <StatCard label="Pending review" value={stats.pending} color="amber" active={filterStatus==="Pending"} onClick={()=>setFilterStatus("Pending")}/>
              <StatCard label="Approved" value={stats.approved} color="green" active={filterStatus==="Approved"&&!postSel} onClick={()=>setFilterStatus("Approved")}/>
              <StatCard label="Post-activity submitted" value={stats.postDone} color="teal" active={postSel==="Submitted"} onClick={()=>showPost("Submitted")}/>
              <StatCard label="Post-activity pending" value={stats.postPending} color="orange" active={postSel==="Pending"} onClick={()=>showPost("Pending")}/>
              {/* [BTL-2026-12-10] post-activity APPROVAL (RSM decision) */}
              <StatCard label="Post-activity approved" value={stats.paApproved} color="green" active={paSel.length===1&&paSel[0]===PA_LABEL.Approved} onClick={()=>showPa(PA_LABEL.Approved)}/>
              <StatCard label="Post-activity approval pending" value={stats.paPending} color="amber" active={paSel.length===1&&paSel[0]===PA_LABEL.Pending} onClick={()=>showPa(PA_LABEL.Pending)}/>
              <StatCard label="Post-activity rejected" value={stats.paRejected} color="red" active={paSel.length===1&&paSel[0]===PA_LABEL.Rejected} onClick={()=>showPa(PA_LABEL.Rejected)}/>
              <StatCard label="Rejected" value={stats.rejected} color="red" active={filterStatus==="Rejected"} onClick={()=>setFilterStatus("Rejected")}/>
              {isAdmin?<StatCard label="Approved budget" value={inr(stats.totalBudget)} color="navy" active={filterStatus==="Approved"&&!postSel} onClick={()=>setFilterStatus("Approved")}/>
                :<StatCard label="Needs revision" value={stats.needsRevision} color="orange" active={filterStatus==="NeedsRevision"} onClick={()=>setFilterStatus("NeedsRevision")}/>}
            </div>
            <div className="ap-filters">
              <input className="ap-search" placeholder="Search dealer, RSM, location, token…" value={search} onChange={(e)=>setSearch(e.target.value)}/>
              {/* [BTL-2026-10-26c] multi-select filters */}
              <MultiSelectDropdown label="Statuses" options={["Pending","Approved","Rejected","NeedsRevision"]} value={statusSel} onChange={setStatusSel} width={150}/>
              <MultiSelectDropdown label="Months" options={months} value={monthSel} onChange={setMonthSel} width={150}/>
              <MultiSelectDropdown label="Years" options={years} value={yearSel} onChange={setYearSel} width={120}/>
              <MultiSelectDropdown label="States" options={statesList.filter(s=>s!=="All")} value={stateSel} onChange={setStateSel} width={160}/>
              <MultiSelectDropdown label="Dealer Status" options={["Active","Inactive"]} value={dealerStatusSel} onChange={setDealerStatusSel} width={150}/>
              <MultiSelectDropdown label="Post-Activity Approval" options={PA_OPTIONS} value={paSel}
                onChange={(v)=>{ setPaSel(v); if (v.length) { setPostSel(""); setStatusSel(["Approved"]); } }} width={200}/>
              <button className="ap-refresh-btn" onClick={loadProposals}>↻ Refresh</button>
              {isChecker&&(
                <button type="button" onClick={handleSendForwardSummary} disabled={summarySending||forwardedPendingCount===0}
                  title="Send ONE summary mail to the Final Approver for all forwarded proposals pending approval"
                  style={{ height:32,padding:"0 12px",background:forwardedPendingCount?"#1e3a5f":"#cbd5e1",color:"#fff",border:"none",
                    borderRadius:6,fontSize:12,fontWeight:700,cursor:summarySending||!forwardedPendingCount?"not-allowed":"pointer" }}>
                  {summarySending?"Sending…":`📤 Send summary to Final Approver (${forwardedPendingCount})`}
                </button>
              )}
              <div style={{ display:"flex",alignItems:"center",gap:6 }}>
                <label style={{ fontSize:12,color:"#64748b",fontWeight:600 }}>Submitted:</label>
                <input type="date" value={submittedFrom} max={submittedTo||undefined} style={{ height:32,padding:"0 8px",border:"1px solid #e2e8f0",borderRadius:6,fontSize:12 }}
                  title="Submitted FROM (date the RSM submitted). Picking a date clears the Month / Year filter."
                  onChange={e=>{ setSubmittedFrom(e.target.value); if (e.target.value) { setMonthSel([]); setYearSel([]); } }}/>
                <span style={{ fontSize:12,color:"#64748b" }}>to</span>
                <input type="date" value={submittedTo} min={submittedFrom||undefined} style={{ height:32,padding:"0 8px",border:"1px solid #e2e8f0",borderRadius:6,fontSize:12 }}
                  title="Submitted TO (inclusive)"
                  onChange={e=>{ setSubmittedTo(e.target.value); if (e.target.value) { setMonthSel([]); setYearSel([]); } }}/>
                {(submittedFrom||submittedTo)&&<button onClick={()=>{setSubmittedFrom("");setSubmittedTo("");}}
                  style={{ background:"none",border:"none",color:"#64748b",cursor:"pointer",fontSize:12 }}>✕</button>}
              </div>
              <div style={{ display:"flex",alignItems:"center",gap:6 }}>
                <label style={{ fontSize:12,color:"#64748b",fontWeight:600 }}>Forward Date:</label>
                <input type="date" value={fwdDateFilter}
                  onChange={e=>setFwdDateFilter(e.target.value)}
                  style={{ height:32,padding:"0 8px",border:"1px solid #e2e8f0",borderRadius:6,fontSize:12 }}
                  title="Filter proposals by the date they were forwarded to Final Approver"/>
                {fwdDateFilter&&<button onClick={()=>setFwdDateFilter("")}
                  style={{ background:"none",border:"none",color:"#64748b",cursor:"pointer",fontSize:12 }}>✕</button>}
              </div>
            </div>
            {/* [BTL-2026-10-27e] was the summary mailed? + send anything still waiting */}
            {isAdmin&&(!isFinalApprover||isDeputyFinal)&&<ForwardSummaryStatus instance={instance} refreshKey={proposals} lastMail={lastForwardMail}/>}
            {isAdmin&&(!isFinalApprover||isDeputyFinal)&&selectedIds.size>0&&(
              <div style={{ background:"#1e3a5f",borderRadius:10,padding:"12px 18px",marginBottom:12,display:"flex",alignItems:"center",gap:14,flexWrap:"wrap" }}>
                <span style={{ color:"#e2e8f0",fontSize:13,fontWeight:600 }}>{selectedIds.size} proposal{selectedIds.size>1?"s":""} selected</span>
                <span style={{ color:"#93c5fd",fontSize:11 }}>📧 ONE state-wise summary mail goes to the Final Approver immediately (copy to you)</span>
                <button disabled={bulkForwarding} onClick={async()=>{
                  setBulkForwarding(true);
                  try {
                    // [BTL-2026-10-27e] forward + state-wise summary mail NOW (no midnight digest)
                    const result = await forwardNow(Array.from(selectedIds), instance);
                    setSelectedIds(new Set());
                    setLastForwardMail(result.mail);
                    const m = result.mail;
                    showToast(
                      `✓ ${result.forwarded} proposal${result.forwarded===1?"":"s"} forwarded` +
                      (result.failed>0 ? ` · ${result.failed} failed` : "") +
                      (result.skipped>0 ? ` · ${result.skipped} already forwarded` : "") +
                      (m ? (m.sent ? ` · summary mailed to ${m.to.join(", ")}` : " · ⚠ summary mail NOT sent — see banner") : ""),
                      result.failed===0 && (!m || m.sent));
                    if (result.failedDetails?.length) console.warn("[FORWARD-NOW] failures", result.failedDetails);
                    loadProposals();
                  } catch(err) {
                    showToast(err instanceof Error ? err.message : "Bulk forward failed.", false);
                  } finally {
                    setBulkForwarding(false);
                  }
                }} style={{ background:"#fff",color:"#1e3a5f",border:"none",borderRadius:7,padding:"8px 20px",fontWeight:700,fontSize:13,cursor:bulkForwarding?"not-allowed":"pointer",opacity:bulkForwarding?0.7:1 }}>
                  {bulkForwarding?"Forwarding…":"📤 Forward Selected to Final Approver"}
                </button>
                <button onClick={()=>setSelectedIds(new Set())} style={{ background:"rgba(255,255,255,0.1)",color:"#e2e8f0",border:"1px solid rgba(255,255,255,0.2)",borderRadius:7,padding:"8px 16px",fontSize:13,cursor:"pointer" }}>✕ Clear</button>
              </div>
            )}
            {isChecker&&notifySelectedIds.size>0&&(
              <div style={{ background:"#166534",borderRadius:10,padding:"12px 18px",marginBottom:12,
                display:"flex",alignItems:"center",gap:14,flexWrap:"wrap" }}>
                <span style={{ color:"#dcfce7",fontSize:13,fontWeight:600 }}>
                  📧 {notifySelectedIds.size} approved proposal{notifySelectedIds.size>1?"s":""} selected for dealer notification
                </span>
                <button onClick={handleBulkNotifyDealer} disabled={bulkNotifying}
                  style={{ background:"#fff",color:"#166534",border:"none",borderRadius:7,
                    padding:"8px 20px",fontWeight:700,fontSize:13,
                    cursor:bulkNotifying?"not-allowed":"pointer",opacity:bulkNotifying?0.7:1 }}>
                  {bulkNotifying?`Notifying ${notifySelectedIds.size}…`:"📧 Notify Dealers"}
                </button>
                <button onClick={()=>setNotifySelectedIds(new Set())} disabled={bulkNotifying}
                  style={{ background:"rgba(255,255,255,0.15)",color:"#dcfce7",
                    border:"1px solid rgba(255,255,255,0.25)",borderRadius:7,
                    padding:"8px 14px",fontSize:13,cursor:"pointer" }}>✕ Clear</button>
              </div>
            )}
            {isAdmin&&isFinalApprover&&!isDeputyFinal&&selectedIds.size>0&&(
              <div style={{ background:"#0a2540",borderRadius:10,padding:"12px 18px",marginBottom:12,display:"flex",alignItems:"center",gap:14,flexWrap:"wrap" }}>
                <div style={{ display:"flex",flexDirection:"column",gap:2 }}>
                  <span style={{ color:"#e2e8f0",fontSize:13,fontWeight:600 }}>
                    {selectedIds.size} proposal{selectedIds.size>1?"s":""} selected
                  </span>
                  {(() => {
                    const fwdCount = [...selectedIds].filter(id => {
                      const p = proposals.find(x => x.id === id);
                      return p?.checkedByEmail;
                    }).length;
                    return fwdCount > 0 ? (
                      <span style={{ color:"#86efac",fontSize:11 }}>
                        ✓ {fwdCount} forwarded by Checker — pre-selected for review
                      </span>
                    ) : null;
                  })()}
                </div>
                {!showBulkPanel?(
                  <>
                    <button onClick={()=>setShowBulkPanel(true)} style={{ background:"#16a34a",color:"#fff",border:"none",borderRadius:7,padding:"8px 20px",fontWeight:700,fontSize:13,cursor:"pointer" }}>✓ Approve Selected</button>
                    <button onClick={()=>{setSelectedIds(new Set());setShowBulkPanel(false);}} style={{ background:"rgba(255,255,255,0.1)",color:"#e2e8f0",border:"1px solid rgba(255,255,255,0.2)",borderRadius:7,padding:"8px 16px",fontSize:13,cursor:"pointer" }}>✕ Clear</button>
                  </>
                ):(
                  <div style={{ display:"flex",gap:10,alignItems:"center",flex:1,flexWrap:"wrap" }}>
                    <input style={{ flex:1,minWidth:200,border:"1px solid rgba(255,255,255,0.2)",borderRadius:7,padding:"7px 12px",fontSize:13,background:"rgba(255,255,255,0.1)",color:"#fff",outline:"none" }} placeholder="Approval note (optional)…" value={bulkNote} onChange={(e)=>setBulkNote(e.target.value)}/>
                    <button onClick={handleBulkApprove} disabled={bulkApproving} style={{ background:"#16a34a",color:"#fff",border:"none",borderRadius:7,padding:"8px 20px",fontWeight:700,fontSize:13,cursor:bulkApproving?"not-allowed":"pointer",opacity:bulkApproving?0.7:1 }}>{bulkApproving?`Approving ${selectedIds.size}…`:`✓ Confirm approve ${selectedIds.size}`}</button>
                    <button onClick={()=>setShowBulkPanel(false)} style={{ background:"transparent",color:"#94a3b8",border:"none",fontSize:13,cursor:"pointer" }}>Cancel</button>
                  </div>
                )}
              </div>
            )}
            {/* [BTL-2026-12-02] Post-activity: state-wise + dealer-wise (follows Month / Year / State filters) */}
            {postSel&&(
              <div className="ap-post">
                <div className="ap-post-head">
                  <div>
                    <strong>📋 Post-activity {postSel.toLowerCase()}</strong>
                    <span className="ap-post-sub">
                      {[monthSel.join(", "), yearSel.join(", "), stateSel.length ? stateSel.join(", ") : "All states"].filter(Boolean).join(" · ")}
                      {" · "}{postBreakdown.approved} approved proposal{postBreakdown.approved!==1?"s":""} · Submitted = actual dates + daily figures entered for every activity
                    </span>
                  </div>
                  <div className="ap-post-switch">
                    <button className={postSel==="Submitted"?"on":""} onClick={()=>showPost("Submitted")}>✓ Submitted</button>
                    <button className={postSel==="Pending"?"on":""} onClick={()=>showPost("Pending")}>⏳ Pending</button>
                    <button onClick={()=>setPostSel("")} title="Close">✕</button>
                  </div>
                </div>
                <div className="ap-post-states">
                  {postBreakdown.stateRows.length===0&&<span className="ap-post-empty">
                    {postSel==="Submitted"?"No post-activity submitted yet for these filters.":"No post-activity pending for these filters."}</span>}
                  {postBreakdown.stateRows.map((s)=>{
                    const on = stateSel.length===1&&stateSel[0]===s.state;
                    const isSub = postSel==="Submitted";
                    return (
                      <button key={s.state} className={`ap-post-state ap-post-state--${isSub?"ok":"pd"}${on?" on":""}`}
                        title={on?"Show all states":`Only ${s.state}`}
                        onClick={()=>setStateSel(on?[]:[s.state])}>
                        <span className="nm">{s.state}</span>
                        {isSub ? <span className="ok">✓ {s.done}</span> : <span className="pd">⏳ {s.pending}</span>}
                      </button>
                    );
                  })}
                </div>
                <div className="ap-post-tablewrap">
                  <table className="ap-post-table">
                    <thead><tr>
                      <th>Dealer</th><th>State</th>
                      {postSel==="Submitted"
                        ? <th className="c">Post-activity submitted</th>
                        : <th className="c">Post-activity pending</th>}
                      <th className="c">Activities done</th><th className="c">Last actual end</th>
                    </tr></thead>
                    <tbody>
                      {postBreakdown.dealerRows.length===0&&(
                        <tr><td colSpan={5} className="ap-post-empty">No dealers in this view.</td></tr>)}
                      {postBreakdown.dealerRows.map((d)=>(
                        <tr key={`${d.state}|${d.dealer}`} onClick={()=>setSearch(d.dealer)} title="Show this dealer's proposals below">
                          <td className="dl">{d.dealer}</td>
                          <td>{d.state}</td>
                          {postSel==="Submitted"
                            ? <td className="c"><span className="ap-post-pill ok">{d.done}</span></td>
                            : <td className="c"><span className="ap-post-pill pd">{d.pending}</span></td>}
                          <td className="c">{d.actsDone} / {d.actsTotal}</td>
                          <td className="c">{d.lastActual?`${d.lastActual.slice(8,10)}.${d.lastActual.slice(5,7)}.${d.lastActual.slice(0,4)}`:"—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            {/* [BTL-2026-10-26c] pending proposals outside the selected Month / Year */}
            {searchingAll&&(monthSel.length>0||yearSel.length>0)&&(
              <div style={{ background:"#eff6ff",border:"1px solid #bfdbfe",color:"#1e40af",borderRadius:8,padding:"8px 14px",fontSize:13,marginBottom:10 }}>
                🔎 Searching <strong>all months and years</strong> — the Month / Year filter is ignored while a search is typed.
              </div>
            )}
            {!searchingAll&&pendingOutsidePeriod>0&&(monthSel.length>0||yearSel.length>0)&&(
              <div style={{ background:"#fffbeb",border:"1px solid #fde68a",borderRadius:8,padding:"8px 14px",marginBottom:10,
                fontSize:12,color:"#92400e",display:"flex",alignItems:"center",gap:10,flexWrap:"wrap" }}>
                ⚠ {pendingOutsidePeriod} pending proposal{pendingOutsidePeriod!==1?"s":""} from other months / years {pendingOutsidePeriod!==1?"are":"is"} hidden by the Month / Year filter.
                <button onClick={()=>{setMonthSel([]);setYearSel([]);}}
                  style={{ background:"#f59e0b",color:"#fff",border:"none",borderRadius:6,padding:"4px 12px",fontSize:11,fontWeight:700,cursor:"pointer" }}>
                  Show all months</button>
              </div>
            )}
            {/* [BTL-2026-10-26c] Admin bulk delete */}
            {isSuperAdmin&&deleteSel.size>0&&(
              <div style={{ background:"#7f1d1d",borderRadius:10,padding:"12px 18px",marginBottom:12,display:"flex",alignItems:"center",gap:14,flexWrap:"wrap" }}>
                <span style={{ color:"#fee2e2",fontSize:13,fontWeight:700 }}>🗑 {deleteSel.size} proposal{deleteSel.size>1?"s":""} selected for deletion</span>
                <button onClick={handleBulkDelete} disabled={!!bulkDeleting}
                  style={{ background:"#fff",color:"#991b1b",border:"none",borderRadius:7,padding:"8px 18px",fontWeight:800,fontSize:13,
                    cursor:bulkDeleting?"wait":"pointer",opacity:bulkDeleting?0.7:1 }}>
                  {bulkDeleting ?? `Delete ${deleteSel.size} permanently`}
                </button>
                <button onClick={()=>setDeleteSel(new Set())} disabled={!!bulkDeleting}
                  style={{ background:"rgba(255,255,255,0.12)",color:"#fee2e2",border:"1px solid rgba(255,255,255,0.25)",borderRadius:7,padding:"8px 14px",fontSize:13,cursor:"pointer" }}>✕ Clear</button>
              </div>
            )}
            {/* [BTL-2026-10-28] pager (top) */}
            <Pager page={tbl.page} pageSize={tbl.pageSize} total={tbl.total} onPage={tbl.setPage} onPageSize={tbl.setPageSize}/>
            <div className="ap-table-wrap">
              <table className="ap-table">
                <thead><tr>
                  {isAdmin&&(
                    <th style={{ width:44,textAlign:"center",padding:"8px 6px" }}>
                      <div style={{ display:"flex",flexDirection:"column",alignItems:"center",gap:2 }}>
                        <input type="checkbox" checked={allPendingSelected}
                          ref={(el)=>{ if(el) el.indeterminate=!allPendingSelected&&somePendingSelected; }}
                          onChange={toggleSelectAll} style={{ width:15,height:15,cursor:"pointer" }}/>
                        {pendingFiltered.length>0&&<span style={{ fontSize:9,color:"#64748b",whiteSpace:"nowrap" }}>{pendingFiltered.length} pend.</span>}
                      </div>
                    </th>
                  )}
                  {isChecker&&(
                    <th style={{ width:44,textAlign:"center",padding:"8px 6px" }}>
                      <div style={{ display:"flex",flexDirection:"column",alignItems:"center",gap:2 }}>
                        <input type="checkbox"
                          checked={allNotifySelected}
                          disabled={notifiableFiltered.length===0}
                          onChange={toggleNotifySelectAll}
                          style={{ width:15,height:15,cursor:notifiableFiltered.length?"pointer":"not-allowed",accentColor:"#16a34a" }}
                          title="Select all Approved proposals not yet notified"/>
                        {notifiableFiltered.length>0&&(
                          <span style={{ fontSize:9,color:"#64748b",whiteSpace:"nowrap" }}>
                            {notifiableFiltered.length} to notify
                          </span>
                        )}
                      </div>
                    </th>
                  )}
                  {isSuperAdmin&&(
                    <th style={{ width:40,textAlign:"center",padding:"8px 6px" }} title="Select proposals to delete (Admin)">
                      <input type="checkbox" checked={filtered.length>0&&filtered.every(p=>deleteSel.has(p.id))}
                        onChange={(e)=>setDeleteSel(e.target.checked?new Set(filtered.map(p=>p.id)):new Set())}
                        style={{ width:15,height:15,cursor:"pointer",accentColor:"#dc2626" }}/>
                      <div style={{ fontSize:9,color:"#dc2626" }}>🗑 all</div>
                    </th>
                  )}
                  {/* [BTL-2026-10-28] sortable headers */}
                  <th>Action</th>
                  <SortTh k="token"      label="Token"             {...sp}/>
                  <SortTh k="submitted"  label="Submitted"         {...sp}/>
                  <SortTh k="vendor"     label="Vendor"            {...sp}/>
                  {isAdmin&&<SortTh k="rsm" label="RSM / TSM"      {...sp}/>}
                  <SortTh k="dealer"     label="Dealer & location" {...sp}/>
                  <SortTh k="month"      label="Month"             {...sp}/>
                  <SortTh k="year"       label="Year"              {...sp}/>
                  <SortTh k="activities" label="Activities"        {...sp}/>
                  <SortTh k="budget"     label="Budget" align="right" className="ap-num" {...sp}/>
                  <SortTh k="lead"       label="Lead"   align="right" className="ap-num" {...sp}/>
                  <SortTh k="retail"     label="Retail" align="right" className="ap-num" {...sp}/>
                  <SortTh k="cac"        label="CAC"    align="right" className="ap-num" {...sp}/>
                  <SortTh k="cpl"        label="CPL"    align="right" className="ap-num" {...sp}/>
                  {isAdmin&&<SortTh k="dealerReq" label="Dealer Req." {...sp}/>}
                  <SortTh k="status"     label="Status"            {...sp}/>
                  <SortTh k="paApproval" label="Post-Activity"     {...sp}/>
                </tr>
                {/* [BTL-2026-12-15] column search — type in the box under any column */}
                {(()=>{ const cs=(k:string,ph="🔍 Search")=>(
                    <th key={k} className="ap-colsearch-cell">
                      <input value={colQ[k]??""} placeholder={ph} onChange={(e)=>setColQ((prev)=>({ ...prev, [k]: e.target.value }))}
                        className={colQ[k]?.trim()?"on":""} aria-label={`Search ${k}`}/>
                    </th>);
                  return (
                    <tr className="ap-colsearch">
                      {isAdmin&&<th/>}{isChecker&&<th/>}{isSuperAdmin&&<th/>}
                      <th className="ap-colsearch-cell">{colQActive&&<button type="button" onClick={()=>setColQ({})} title="Clear column searches">✕ Clear</button>}</th>
                      {cs("token","🔍 BG-…")}{cs("submitted","🔍 date / name")}{cs("vendor")}{isAdmin&&cs("rsm","🔍 RSM / TSM")}
                      {cs("dealer","🔍 dealer / city")}{cs("month")}{cs("year")}{cs("activities")}
                      {cs("budget","🔍 ₹")}{cs("lead")}{cs("retail")}{cs("cac")}{cs("cpl")}
                      {isAdmin&&cs("dealerReq","🔍 yes/no")}{cs("status")}{cs("paApproval")}
                    </tr>);
                })()}
                </thead>
                <tbody>
                  {filtered.length===0&&(<tr><td colSpan={(isAdmin?(isChecker?18:17):13)+(isSuperAdmin?1:0)} className="ap-empty">{proposals.length===0?"No proposals yet.":"No results match."}</td></tr>)}
                  {tbl.pageRows.map((p)=>{
                    const isPending=p.status==="Pending"; const isChecked=selectedIds.has(p.id);
                    return (
                      <tr key={p.id}
                        className={`ap-row${isChecked?" ap-row--selected":""}${p.status==="NeedsRevision"?" ap-row--revision":""}${p.checkedByEmail&&isFinalApprover?" ap-row--forwarded":""}`}
                        style={
                          highlightedFromEmail.has(p.id)
                            ? { borderLeft:"4px solid #2563eb", background:"#eff6ff", boxShadow:"inset 0 0 0 2px #93c5fd" }
                            : p.status==="NeedsRevision"?{borderLeft:"4px solid #f59e0b",background:"#fffbeb"}
                            : p.checkedByEmail&&isFinalApprover?{borderLeft:"4px solid #16a34a",background:"#f0fdf4"}
                            : {}
                        }
                        onClick={()=>openModal(p)}>
                        {isAdmin&&(
                          <td style={{ textAlign:"center",padding:"8px 6px" }} onClick={(e)=>e.stopPropagation()}>
                            {isPending ? (
                              p.checkedByEmail ? (
                                <span title={`Already forwarded by ${p.checkedByEmail}`}
                                  style={{ fontSize:13,color:"#16a34a",fontWeight:700,cursor:"not-allowed",opacity:0.5 }}>✓</span>
                              ) : (
                                <input type="checkbox" checked={isChecked}
                                  onChange={()=>toggleOne(p.id,isPending)}
                                  style={{ width:15,height:15,cursor:"pointer",accentColor:"#16a34a" }}
                                  title="Select to forward to Final Approver"/>
                              )
                            ) : (
                              <span style={{ color:"#e2e8f0",fontSize:11 }}>—</span>
                            )}
                          </td>
                        )}
                        {/* Notify Dealer column — Checker only. Approved + not notified → checkbox.
                            Already notified → "✓ Sent" only (one-time, no resend). */}
                        {isChecker&&(
                          <td style={{ textAlign:"center",padding:"8px 6px" }} onClick={(e)=>e.stopPropagation()}>
                            {p.status!=="Approved" ? (
                              <span style={{ color:"#e2e8f0",fontSize:10 }}>—</span>
                            ) : p.dealerNotified ? (
                              <span title={`Dealer already notified${p.dealerEmail?` (${p.dealerEmail})`:""}`}
                                style={{ fontSize:10,color:"#16a34a",fontWeight:700,whiteSpace:"nowrap" }}>✓ Sent</span>
                            ) : (
                              <input type="checkbox"
                                checked={notifySelectedIds.has(p.id)}
                                disabled={bulkNotifying}
                                onChange={()=>setNotifySelectedIds(prev=>{
                                  const next=new Set(prev);
                                  next.has(p.id)?next.delete(p.id):next.add(p.id);
                                  return next;
                                })}
                                style={{ width:15,height:15,cursor:"pointer",accentColor:"#16a34a" }}
                                title="Select to bulk notify dealer"/>
                            )}
                          </td>
                        )}
                        {isSuperAdmin&&(
                          <td style={{ textAlign:"center",padding:"8px 6px" }} onClick={(e)=>e.stopPropagation()}>
                            <input type="checkbox" checked={deleteSel.has(p.id)} title="Select to delete"
                              onChange={()=>setDeleteSel(prev=>{ const n=new Set(prev); n.has(p.id)?n.delete(p.id):n.add(p.id); return n; })}
                              style={{ width:15,height:15,cursor:"pointer",accentColor:"#dc2626" }}/>
                          </td>
                        )}
                        {/* [BTL-2026-10-27] Review / View / Delete = icon buttons; meaning shows on hover */}
                        <td className="ap-action-cell" onClick={(e)=>e.stopPropagation()}>
                          <div className="ap-action-group">
                          {!isAdmin && p.status==="NeedsRevision"
                            ? <button type="button" className="ap-review-btn ap-icon-btn" style={{background:"#f59e0b",color:"#fff",fontWeight:700}} onClick={()=>{ window.location.href=`/rsm-form?edit=${p.id}`; }} aria-label="✏ Edit"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg><span className="ap-tip" role="tooltip">✏ Edit</span></button>
                            : <button type="button" className="ap-review-btn ap-icon-btn" onClick={()=>openModal(p)} aria-label={String(isAdmin?(isPending||p.status==="NeedsRevision"?"Review":"View"):"View")}>{/review/i.test(String(isAdmin?(isPending||p.status==="NeedsRevision"?"Review":"View"):"View")) ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 11l3 3 8-8"/><path d="M20 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg> : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>}<span className="ap-tip" role="tooltip">{isAdmin?(isPending||p.status==="NeedsRevision"?"Review":"View"):"View"}</span></button>}
                          {isSuperAdmin&&(
                            <button type="button" className="ap-icon-btn ap-icon-btn--danger" aria-label="Delete proposal"
                              disabled={deletingId===p.id} onClick={()=>handleDeleteProposal(p)}>
                              {deletingId===p.id ? <span className="ap-spin-sm"/> : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>}
                              <span className="ap-tip" role="tooltip">Delete proposal (Admin)</span>
                            </button>
                          )}
                          </div>
                        </td>
                        <td><span className="ap-id-chip">{p.tokenNumber??p.id.split("-").slice(-1)[0]}</span></td>
                        <td><span className="ap-cell-p">{fmtDate(p.createdAt)}</span>{isAdmin&&<span className="ap-cell-m">{p.submittedByDisplayName??p.submittedBy}</span>}</td>
                        <td><span className="ap-cell-p">{p.vendorName || <span style={{color:"#cbd5e1"}}>—</span>}</span></td>
                        {isAdmin&&<td><span className="ap-cell-p">{p.rsmName}</span><span className="ap-cell-m">{(p as any).tsmName||p.commandoName}</span></td>}
                        <td><span className="ap-cell-p">{p.dealerName}</span><span className="ap-cell-m">{p.location}, {p.state}</span></td>
                        <td>{p.month}</td><td>{p.year}</td>
                        <td>{p.activities.slice(0,2).map((a,i)=><span key={i} className="ap-act-chip">{a.activityType}</span>)}{p.activities.length>2&&<span className="ap-act-chip ap-act-chip--more">+{p.activities.length-2}</span>}</td>
                        <td className="ap-num ap-bold" style={NOWRAP}>{inr(p.totalBudget)}</td>
                        <td className="ap-num">{p.totalLeadTarget}</td>
                        <td className="ap-num">{p.totalRetailTarget}</td>
                        <td className="ap-num" style={NOWRAP}>{inr(p.cac)}</td>
                        <td className="ap-num" style={NOWRAP}>{inr(p.cpl)}</td>
                        {isAdmin&&<td>{dealerSentBack(p)?<span style={{ fontSize:11,color:"#92400e",background:"#fef9c3",padding:"2px 8px",borderRadius:10,fontWeight:600,cursor:"pointer",whiteSpace:"nowrap" }} onClick={(e)=>{ e.stopPropagation(); openModal(p); }}>↩ View request</span>:<span style={{ color:"#cbd5e1",fontSize:11 }}>—</span>}</td>}
                        <td><span className={statusClass(p.status)}>{p.status==="NeedsRevision"?"Needs revision":p.status}</span></td>
                        {/* [BTL-2026-12-10] post-activity approval — hover shows each activity, who decided, when, note */}
                        <td>{p.status==="Approved"
                          ? <PaBadge small status={proposalPa(p)}
                              title={(p.activities??[]).map((a)=>{ const s=activityPaApproval(a,isActivityPostDone(a));
                                const d=paDetail(a); return `${a.activityType}: ${PA_LABEL[s]}${d?` ${d}`:""}`; }).join("\n")}/>
                          : <span style={{ color:"#cbd5e1" }}>—</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {/* [BTL-2026-10-28] pager (bottom) */}
            {tbl.total > tbl.pageSize && <Pager page={tbl.page} pageSize={tbl.pageSize} total={tbl.total} onPage={tbl.setPage} onPageSize={tbl.setPageSize} scrollTo=".ap-table-wrap"/>}
          </>
        )}
      </main>

      {/* Lightbox */}
      {mediaViewer&&(()=>{ const list=mediaViewer.list?.length?mediaViewer.list:[{url:mediaViewer.url,name:mediaViewer.name,type:mediaViewer.type}]; return <MediaLightbox items={list} start={Math.max(0,list.findIndex(x=>x.url===mediaViewer.url))} onClose={()=>setMediaViewer(null)}/>; })()}

      {/* ══════════ FULLSCREEN MODAL ══════════ */}
      {selected&&editData&&(
        <div style={{ position:"fixed",inset:0,zIndex:900,background:"#f1f5f9",display:"flex",flexDirection:"column",overflow:"hidden" }}>
          {/* Top bar */}
          <div style={{ background:"#0a2540",color:"#fff",padding:"0 24px",height:58,flexShrink:0,display:"flex",alignItems:"center",justifyContent:"space-between",boxShadow:"0 2px 8px rgba(0,0,0,0.2)" }}>
            <div style={{ display:"flex",alignItems:"center",gap:14,minWidth:0 }}>
              <span style={{ fontSize:11,fontWeight:700,padding:"3px 10px",borderRadius:20,flexShrink:0,color:"#fff",
                background:selected.status==="Approved"?"#16a34a":selected.status==="Rejected"?"#dc2626":selected.status==="NeedsRevision"?"#f59e0b":"#64748b" }}>
                {selected.status==="NeedsRevision"?"Needs Revision":selected.status==="Pending"?"Pending Review":selected.status}
              </span>
              <div style={{ minWidth:0 }}>
                {isEditing?<input style={{ background:"rgba(255,255,255,0.12)",border:"1px solid rgba(255,255,255,0.2)",color:"#fff",borderRadius:6,padding:"4px 10px",fontSize:15,fontWeight:600,width:200 }} value={editData.dealerName} onChange={(e)=>setF("dealerName",e.target.value)}/>
                  :<span style={{ fontWeight:700,fontSize:16,color:"#fff" }}>{selected.dealerName}</span>}
                <span style={{ color:"#94a3b8",fontSize:12,marginLeft:12 }}>{selected.location}, {selected.state} · {selected.month}{selected.checkedByEmail&&<span style={{ marginLeft:8,color:"#86efac",fontSize:11 }}>✓ Forwarded</span>}{selected.dealerNotified&&<span style={{ marginLeft:8,color:"#86efac",fontSize:11 }}>✓ Dealer notified</span>}</span>
              </div>
            </div>
            <div style={{ display:"flex",alignItems:"center",gap:8,flexShrink:0 }}>
              {/* [BTL-2026-12-15] Admin: edit ANY proposal (any month / status) · Checker/Manager: Pending only */}
              {((isAdmin&&selected.status==="Pending")||isSuperAdmin)&&!isEditing&&<button onClick={()=>setIsEditing(true)} style={{ background:"rgba(255,255,255,0.12)",border:"1px solid rgba(255,255,255,0.2)",color:"#fff",borderRadius:7,padding:"6px 14px",fontSize:13,cursor:"pointer",fontWeight:600 }}>✏ Edit</button>}
              {isEditing&&<button onClick={()=>{ setEditData(toEditable(selected)); setIsEditing(false); }} style={{ background:"rgba(255,255,255,0.08)",border:"1px solid rgba(255,255,255,0.15)",color:"#94a3b8",borderRadius:7,padding:"6px 14px",fontSize:13,cursor:"pointer" }}>✕ Cancel edit</button>}
              {isSuperAdmin&&<button onClick={()=>handleDeleteProposal(selected)} disabled={deletingId===selected.id}
                style={{ background:"#dc2626",border:"1px solid #ef4444",color:"#fff",borderRadius:7,padding:"6px 14px",fontSize:13,
                  cursor:deletingId===selected.id?"wait":"pointer",fontWeight:700 }}>
                {deletingId===selected.id?"Deleting…":"🗑 Delete"}</button>}
              <button onClick={closeModal} style={{ background:"rgba(255,255,255,0.1)",border:"1px solid rgba(255,255,255,0.2)",color:"#fff",borderRadius:7,padding:"6px 14px",fontSize:13,cursor:"pointer",fontWeight:600 }}>✕ Close</button>
            </div>
          </div>
          {isEditing&&<div style={{ background:"#1e40af",color:"#fff",padding:"8px 24px",fontSize:13,flexShrink:0 }}>✏ Edit mode — modify fields below, then save before deciding.</div>}
          {!isAdmin&&selected.status==="NeedsRevision"&&selected.approverNote&&(
            <div style={{ background:"#fef9c3",borderBottom:"1px solid #fde68a",flexShrink:0,padding:"10px 24px",fontSize:13,color:"#92400e" }}>
              <strong>Revision requested:</strong> {selected.approverNote}
              <button onClick={()=>navigate(`/rsm-form?edit=${selected.id}`)} style={{ marginLeft:14,background:"#92400e",color:"#fff",border:"none",borderRadius:6,padding:"4px 12px",fontSize:12,cursor:"pointer",fontWeight:600 }}>✏ Edit &amp; resubmit →</button>
            </div>
          )}
          {isAdmin&&dealerSentBack(selected)&&dealerSendBackNote(selected)&&(
            <div style={{ background:"#fef9c3",borderBottom:"1px solid #fde68a",flexShrink:0,padding:"10px 24px",fontSize:13,display:"flex",gap:12,alignItems:"flex-start" }}>
              <span style={{ fontSize:18 }}>↩</span>
              <div>
                <strong style={{ color:"#92400e" }}>Dealer Budget Add-On Request{(selected as any).dealerSentBackAt&&<span style={{ fontWeight:400,color:"#78350f",marginLeft:8,fontSize:11 }}>· {fmtDate((selected as any).dealerSentBackAt)}</span>}</strong>
                <p style={{ margin:"3px 0 0",color:"#78350f",fontSize:12,whiteSpace:"pre-wrap" }}>{dealerSendBackNote(selected)}</p>
                {selected.dealerEmail&&<p style={{ margin:"3px 0 0",fontSize:11,color:"#92400e" }}>Dealer: <a href={`mailto:${selected.dealerEmail}`} style={{ color:"#1e3a5f" }}>{selected.dealerEmail}</a></p>}
              </div>
            </div>
          )}

          {/* Scrollable body */}
          <div ref={scrollBodyRef} style={{ flex:1,overflowY:"auto",padding:"24px 24px 40px" }}>
            <div style={{ maxWidth:1280,margin:"0 auto" }}>

              {/* Meta cards */}
              <div style={{ display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(180px,1fr))",gap:10,marginBottom:20 }}>
                {([{key:"rsmName",label:"RSM Name",edit:"text"},{key:"tsmName",label:"TSM Name",edit:"text"},
                  {key:"commandoName",label:"Commando",edit:"text"},{key:"type",label:"Dealer Type",edit:"select",opts:LOC_TYPES},
                  {key:"eligibility",label:"Eligibility",edit:"select",opts:ELIGIBILITY},{key:"month",label:"Month",edit:"select",opts:MONTHS},
                  {key:"year",label:"Year",edit:"select",opts:YEARS},
                  {key:"dealerName",label:"Dealer Name",edit:"text"},{key:"location",label:"City",edit:"text"},{key:"state",label:"State",edit:"text"},
                ] as {key:string;label:string;edit:string;opts?:string[]}[]).map(({key,label,edit,opts})=>(
                  <div key={key} style={{ background:"#fff",border:"1px solid #e2e8f0",borderRadius:8,padding:"10px 12px" }}>
                    <div style={{ fontSize:10,color:"#6b7280",fontWeight:700,textTransform:"uppercase",letterSpacing:"0.04em",marginBottom:4 }}>{label}</div>
                    {isAdmin&&isEditing&&key==="year"?(
                      <div style={{ display:"flex",alignItems:"center",gap:8,background:"#f8fafc",
                        border:"1.5px solid #e2e8f0",borderRadius:6,padding:"6px 8px",fontSize:13,
                        color:"#0a2540",minHeight:30 }}>
                        <span style={{ flex:1 }}>{(editData as any)[key] || "—"}</span>
                        <span style={{ fontSize:11,color:"#9ca3af" }} title="Year is locked and cannot be changed here">🔒</span>
                      </div>
                    ):isAdmin&&isEditing?(
                      edit==="select"&&opts?<select style={{ width:"100%",border:"1px solid #d1d5db",borderRadius:6,padding:"5px 8px",fontSize:13,outline:"none",background:"#fff" }} value={(editData as any)[key]} onChange={(e)=>setF(key as any,e.target.value)}>{opts.map((o)=><option key={o} value={o}>{o}</option>)}</select>
                      :<input style={{ width:"100%",border:"1px solid #d1d5db",borderRadius:6,padding:"5px 8px",fontSize:13,outline:"none",boxSizing:"border-box" as const }} value={(editData as any)[key]} onChange={(e)=>setF(key as any,e.target.value)}/>
                    ):key==="eligibility"?<span className={`ap-elig ${eligClass((selected as any)[key])}`}>{(selected as any)[key]}</span>
                    :<div style={{ fontWeight:600,fontSize:13,color:"#0a2540",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap" }}>{(selected as any)[key]||"—"}</div>}
                  </div>
                ))}
              </div>

              {/* RSM Remarks */}
              {(selected.remarks||(isAdmin&&isEditing))&&(
                <div style={{ background:"#fffbeb",border:"1px solid #fde68a",borderLeft:"3px solid #f59e0b",borderRadius:8,padding:"10px 14px",marginBottom:16,fontSize:13 }}>
                  <span style={{ fontWeight:600,color:"#92400e",fontSize:11,textTransform:"uppercase",letterSpacing:"0.04em",display:"block",marginBottom:4 }}>RSM Remarks</span>
                  {isAdmin&&isEditing?<textarea rows={2} style={{ width:"100%",border:"1px solid #fde68a",borderRadius:6,padding:"6px 8px",fontSize:13,resize:"vertical",background:"#fff",outline:"none",boxSizing:"border-box" as const }} value={editData.remarks} onChange={(e)=>setF("remarks",e.target.value)}/>
                  :<p style={{ margin:0,color:"#78350f" }}>{selected.remarks}</p>}
                </div>
              )}

              {/* Checker Notes */}
              {isAdmin&&isEditing&&(
                <div style={{ marginBottom:16,background:"#fffbeb",border:"1.5px solid #fde68a",borderRadius:8,padding:"12px 14px" }}>
                  <label style={{ fontSize:12,fontWeight:700,color:"#92400e",display:"block",marginBottom:6 }}>📝 Checker Notes (shown to Maker when saved)</label>
                  <textarea rows={2} placeholder="Describe what you changed and why…"
                    style={{ width:"100%",fontSize:13,border:"1px solid #fde68a",borderRadius:6,padding:"6px 8px",resize:"vertical",background:"#fff",boxSizing:"border-box" as const }}
                    value={editData.checkerRemarks}
                    onChange={(e)=>setEditData((prev)=>prev?{...prev,checkerRemarks:e.target.value}:prev)}/>
                </div>
              )}

              {/* Activities table */}
              <div style={{ background:"#fff",border:"1px solid #e2e8f0",borderRadius:10,overflow:"hidden",marginBottom:20 }}>
                <div style={{ background:"#0a2540",padding:"12px 16px",display:"flex",justifyContent:"space-between",alignItems:"center" }}>
                  <span style={{ color:"#fff",fontWeight:700,fontSize:14 }}>Activities ({selected.activities.length})</span>
                  {isAdmin&&isEditing&&<button onClick={addRow} style={{ background:"rgba(255,255,255,0.12)",border:"1px solid rgba(255,255,255,0.2)",color:"#fff",borderRadius:6,padding:"5px 12px",fontSize:12,cursor:"pointer",fontWeight:600 }}>+ Add row</button>}
                </div>
                <div style={{ overflowX:"auto" }}>
                  <table style={{ width:"100%",borderCollapse:"collapse",fontSize:13,minWidth:isEditing?1400:960 }}>
                    <thead>
                      <tr style={{ background:"#f8fafc",borderBottom:"2px solid #e2e8f0" }}>
                        <th style={{ padding:"9px 10px",textAlign:"left",width:32,fontSize:11,fontWeight:700,color:"#374151" }}>#</th>
                        <th style={{ padding:"9px 10px",textAlign:"left",width:isEditing?170:160,fontSize:11,fontWeight:700,color:"#374151" }}>Activity Name</th>
                        <th style={{ padding:"9px 10px",textAlign:"left",width:90,fontSize:11,fontWeight:700,color:"#374151" }}>Type</th>
                        <th style={{ padding:"9px 10px",textAlign:"left",width:isEditing?155:145,fontSize:11,fontWeight:700,color:"#374151" }}>Subcategory</th>
                        <th style={{ padding:"9px 10px",textAlign:"center",width:60,fontSize:11,fontWeight:700,color:"#374151" }}>QTY</th>
                        <th style={{ padding:"9px 10px",textAlign:"right",width:68,fontSize:11,fontWeight:700,color:"#374151" }}>Lead</th>
                        <th style={{ padding:"9px 10px",textAlign:"center",width:72,fontSize:11,fontWeight:700,color:"#374151" }}>Sales%</th>
                        <th style={{ padding:"9px 10px",textAlign:"right",width:68,fontSize:11,fontWeight:700,color:"#374151" }}>Retail</th>
                        <th style={{ padding:"9px 10px",textAlign:"left",width:isEditing?250:170,fontSize:11,fontWeight:700,color:"#374151" }}>Dates</th>
                        <th style={{ padding:"9px 10px",textAlign:"right",width:105,fontSize:11,fontWeight:700,color:"#374151" }}>Budget (₹)</th>
                        <th style={{ padding:"9px 10px",textAlign:"right",width:100,fontSize:11,fontWeight:700,color:"#374151" }}>Add. Budget</th>
                        <th style={{ padding:"9px 10px",textAlign:"center",width:100,fontSize:11,fontWeight:700,color:"#374151" }}>BGauss%</th>
                        <th style={{ padding:"9px 10px",textAlign:"right",width:105,fontSize:11,fontWeight:700,color:"#1e40af" }}>BGauss Amt</th>
                        <th style={{ padding:"9px 10px",textAlign:"right",width:95,fontSize:11,fontWeight:700,color:"#374151" }}>Total (₹)</th>
                        {!isEditing&&selected.status==="Approved"&&<th style={{ padding:"9px 10px",textAlign:"center",width:120,fontSize:11,fontWeight:700,color:"#16a34a" }}>Post-Activity</th>}
                        {!isEditing&&selected.status!=="Approved"&&<th style={{ padding:"9px 10px",textAlign:"left",width:140,fontSize:11,fontWeight:700,color:"#374151" }}>Media</th>}
                        {isAdmin&&isEditing&&<th style={{ width:36 }}></th>}
                      </tr>
                    </thead>
                    <tbody>
                      {(isEditing?editData.activities:selected.activities).map((a,i)=>
                        isAdmin&&isEditing?([
                          <tr key={`edit-${i}`} style={{ background:i%2===0?"#fff":"#f8fafc",borderBottom:"1px solid #f1f5f9",verticalAlign:"top" }}>
                            <td style={{ padding:"10px",color:"#6b7280",fontSize:11,paddingTop:14 }}>{i+1}</td>
                            <td style={{ padding:"8px" }}>
                              <input list={`al-${i}`} style={{ width:"100%",border:"1px solid #d1d5db",borderRadius:6,padding:"6px 8px",fontSize:12,outline:"none",boxSizing:"border-box" as const }} value={(a as EditActivity).activityType} onChange={(e)=>handleEditActivityNameChange(i,e.target.value)} placeholder="Select activity name…"/>
                              <datalist id={`al-${i}`}>{activityNameOptions.map((n)=><option key={n} value={n}/>)}</datalist>
                            </td>
                            <td style={{ padding:"8px" }}>
                              {(a as EditActivity).categoryLocked?
                                <div style={{ display:"flex",alignItems:"center",gap:4,background:(a as EditActivity).category==="ATL"?"#eff6ff":"#f0fdf4",border:`1.5px solid ${(a as EditActivity).category==="ATL"?"#bfdbfe":"#bbf7d0"}`,borderRadius:6,padding:"5px 8px",height:32,fontSize:12,fontWeight:700,color:(a as EditActivity).category==="ATL"?"#1e40af":"#166534",minWidth:62,whiteSpace:"nowrap" }}><span>{(a as EditActivity).category}</span><span style={{ fontSize:10,color:"#9ca3af",marginLeft:"auto" }}>🔒</span></div>
                                :<select style={{ border:"1px solid #d1d5db",borderRadius:6,padding:"6px 8px",fontSize:12,outline:"none",background:"#fff",width:84 }} value={(a as EditActivity).category} onChange={(e)=>setAF(i,"category",e.target.value)}><option value="">—</option><option value="ATL">ATL</option><option value="BTL">BTL</option></select>}
                            </td>
                            <td style={{ padding:"8px" }}>
                              {(()=>{ const grp=activityGroups.find(g=>g.activityName.toLowerCase()===(a as EditActivity).activityType.toLowerCase()); const subs=grp?.subcategories??[];
                                return subs.length>0?<select style={{ width:"100%",border:"1px solid #d1d5db",borderRadius:6,padding:"5px 6px",fontSize:12,outline:"none",background:"#fff" }} value={(a as EditActivity).subcategory} onChange={(e)=>handleEditSubcategoryChange(i,(a as EditActivity).activityType,e.target.value)}><option value="">Select subcategory…</option>{subs.map((s)=><option key={s.subcategory} value={s.subcategory}>{s.subcategory}</option>)}</select>
                                :<input type="text" style={{ width:"100%",border:"1px solid #d1d5db",borderRadius:6,padding:"5px 6px",fontSize:12,outline:"none",background:(a as EditActivity).activityType?"#fff":"#f9fafb" }} placeholder={(a as EditActivity).activityType?"Type subcategory…":"Select name first"} disabled={!(a as EditActivity).activityType} value={(a as EditActivity).subcategory} onChange={(e)=>setAF(i,"subcategory",e.target.value)}/>;
                              })()}
                            </td>
                            <td style={{ padding:"8px",textAlign:"center" }}>
                              {(()=>{ const grp=activityGroups.find(g=>g.activityName.toLowerCase()===(a as EditActivity).activityType.toLowerCase()); const sub=grp?.subcategories.find(s=>s.subcategory===(a as EditActivity).subcategory); const maxQty=sub?.maxQty??5;
                                return <select style={{ width:52,textAlign:"center",border:"1px solid #d1d5db",borderRadius:6,padding:"5px 4px",fontSize:12,outline:"none",background:"#fff" }} value={(a as EditActivity).qty} onChange={(e)=>setAF(i,"qty",e.target.value)} disabled={!(a as EditActivity).subcategory&&(grp?.subcategories.length??0)>0}>{Array.from({length:maxQty},(_,k)=>String(k+1)).map(q=><option key={q} value={q}>{q}</option>)}</select>;
                              })()}
                            </td>
                            <td style={{ padding:"8px",textAlign:"right" }}><input type="number" min={0} style={{ width:58,textAlign:"right",border:"1px solid #d1d5db",borderRadius:6,padding:"5px 6px",fontSize:12,outline:"none" }} value={(a as EditActivity).leadTarget} onChange={(e)=>{ const lead=e.target.value; const pct=(a as EditActivity).salesPercent.trim(); const retail=pct&&parseFloat(pct)>0?String(Math.round(parseFloat(lead||"0")*parseFloat(pct)/100)):""; setEditData(d=>d?{...d,activities:d.activities.map((act,k)=>k===i?{...act,leadTarget:lead,retailTarget:retail||act.retailTarget,retailLocked:!!(retail)}:act)}:d); }}/></td>
                            <td style={{ padding:"8px",textAlign:"center" }}><input type="number" min={0} max={100} step="0.1" style={{ width:58,textAlign:"center",border:"1px solid #d1d5db",borderRadius:6,padding:"5px 4px",fontSize:12,outline:"none" }} placeholder="e.g. 3" value={(a as EditActivity).salesPercent} onChange={(e)=>{ const pct=e.target.value; const lead=(a as EditActivity).leadTarget; const retail=pct&&parseFloat(pct)>0&&lead?String(Math.round(parseFloat(lead)*parseFloat(pct)/100)):""; setEditData(d=>d?{...d,activities:d.activities.map((act,k)=>k===i?{...act,salesPercent:pct,retailTarget:retail||act.retailTarget,retailLocked:!!(retail)}:act)}:d); }}/></td>
                            <td style={{ padding:"8px",textAlign:"right" }}>{(a as EditActivity).retailLocked?<div title="Auto-calculated" style={{ display:"flex",alignItems:"center",gap:4,background:"#eff6ff",border:"1.5px solid #bfdbfe",borderRadius:6,padding:"4px 6px",fontSize:12,fontWeight:600,color:"#1e40af",width:58,height:30,justifyContent:"space-between" }}><span>{(a as EditActivity).retailTarget||"0"}</span><span style={{ fontSize:9,color:"#93c5fd" }}>🔒</span></div>:<input type="number" min={0} style={{ width:58,textAlign:"right",border:"1px solid #d1d5db",borderRadius:6,padding:"5px 6px",fontSize:12,outline:"none" }} value={(a as EditActivity).retailTarget} onChange={(e)=>setAF(i,"retailTarget",e.target.value)}/>}</td>
                            <td style={{ padding:"8px" }}>
                              <div style={{ display:"flex",gap:4,alignItems:"center" }}>
                                <input type="date" lang="en-GB"
                                  style={{ border:"1px solid #d1d5db",borderRadius:6,padding:"5px 6px",fontSize:11,outline:"none",width:118 }}
                                  value={(a as EditActivity).startDate}
                                  min={editActivityDateRange.min}
                                  max={editActivityDateRange.max || undefined}
                                  onChange={(e)=>setAF(i,"startDate",e.target.value)}/>
                                <span style={{ color:"#6b7280" }}>→</span>
                                <input type="date" lang="en-GB"
                                  style={{ border:"1px solid #d1d5db",borderRadius:6,padding:"5px 6px",fontSize:11,outline:"none",width:118 }}
                                  value={(a as EditActivity).endDate}
                                  min={(a as EditActivity).startDate || editActivityDateRange.min}
                                  max={editActivityDateRange.max || undefined}
                                  onChange={(e)=>setAF(i,"endDate",e.target.value)}/>
                              </div>
                              {editActivityDateRange.max && (
                                <div style={{ fontSize:9,color:"#9ca3af",marginTop:2 }}>
                                  Must fall within {editData.month} {editData.year}
                                </div>
                              )}
                            </td>
                            <td style={{ padding:"8px",textAlign:"right" }}><input type="number" min={0} style={{ width:90,textAlign:"right",border:"1px solid #d1d5db",borderRadius:6,padding:"5px 6px",fontSize:12,outline:"none" }} value={(a as EditActivity).budget} onChange={(e)=>setAF(i,"budget",e.target.value)}/></td>
                            <td style={{ padding:"8px",textAlign:"right" }}><input type="number" min={0} style={{ width:88,textAlign:"right",border:"1px solid #d1d5db",borderRadius:6,padding:"5px 6px",fontSize:12,outline:"none" }} value={(a as EditActivity).additionalBudget} onChange={(e)=>setAF(i,"additionalBudget",e.target.value)}/></td>
                            <td style={{ padding:"8px",textAlign:"center" }}><select style={{ border:"1px solid #d1d5db",borderRadius:6,padding:"5px 8px",fontSize:12,outline:"none",background:"#fff",width:80 }} value={(a as EditActivity).bgaussShare} onChange={(e)=>setAF(i,"bgaussShare",e.target.value)}>{BGAUSS_OPTS.map(o=><option key={o} value={o}>{o}%</option>)}</select></td>
                            <td style={{ padding:"8px",textAlign:"right" }}><div style={{ fontSize:12,fontWeight:600,color:"#1e40af",background:"#eff6ff",border:"1px solid #bfdbfe",borderRadius:6,padding:"5px 8px",whiteSpace:"nowrap" }}>{inr(Math.round((num((a as EditActivity).budget)+num((a as EditActivity).additionalBudget))*(num((a as EditActivity).bgaussShare||"100")/100)))}</div></td>
                            <td style={{ padding:"8px",textAlign:"right",fontWeight:700,color:"#0a2540",paddingTop:14,whiteSpace:"nowrap" }}>{inr(num((a as EditActivity).budget)+num((a as EditActivity).additionalBudget))}</td>
                            <td style={{ padding:"8px",textAlign:"center",paddingTop:14 }}><button onClick={()=>removeRow(i)} disabled={editData.activities.length===1} style={{ background:"#fee2e2",border:"none",color:"#991b1b",width:24,height:24,borderRadius:"50%",cursor:"pointer",fontWeight:700,fontSize:14,display:"flex",alignItems:"center",justifyContent:"center",margin:"0 auto" }}>×</button></td>
                          </tr>,
                          <tr key={`media-${i}`} style={{ background:i%2===0?"#fff":"#f8fafc",borderBottom:"2px solid #f1f5f9" }}>
                            <td></td>
                            <td colSpan={12} style={{ padding:"0 8px 10px" }}>
                              <div style={{ display:"flex",alignItems:"center",gap:8,flexWrap:"wrap" }}>
                                <label style={{ display:"inline-flex",alignItems:"center",gap:5,background:"#f1f5f9",border:"1px dashed #cbd5e1",borderRadius:6,padding:"4px 10px",cursor:"pointer",fontSize:11,color:"#1e3a5f",fontWeight:600,whiteSpace:"nowrap" }}>
                                  {uploadingMedia[(a as EditActivity).id??String(i)]?"⏳ Uploading…":`📎 Upload files${(a as EditActivity).mediaFiles.length>0?` (${(a as EditActivity).mediaFiles.length} attached)`:""}`}
                                  <input type="file" multiple accept="image/*,application/pdf,video/*" style={{ display:"none" }} disabled={!!uploadingMedia[(a as EditActivity).id??String(i)]} onChange={(e)=>{ if(e.target.files) handleEditMediaUpload(i,e.target.files); e.target.value=""; }}/>
                                </label>
                                {(a as EditActivity).mediaFiles.map((m)=>{ const fu=resolveUrl(m.fileUrl); return (
                                  <div key={m.id} style={{ display:"flex",alignItems:"center",gap:4,background:"#f8fafc",border:"1px solid #e2e8f0",borderRadius:5,padding:"2px 6px",fontSize:11,maxWidth:160 }}>
                                    {isImage(m.fileType)?<a href={fu} target="_blank" rel="noopener noreferrer"><img src={fu} alt={m.fileName} style={{ width:22,height:22,objectFit:"cover",borderRadius:3 }}/></a>:<a href={fu} target="_blank" rel="noopener noreferrer" style={{ fontSize:16 }}>{mediaIcon(m.fileType)}</a>}
                                    <span style={{ overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",maxWidth:90,color:"#374151",fontSize:10 }}>{m.fileName}</span>
                                    <button type="button" onClick={()=>removeEditMedia(i,m.id)} style={{ background:"none",border:"none",color:"#9ca3af",cursor:"pointer",fontSize:13,padding:"0 2px",flexShrink:0 }}>×</button>
                                  </div>
                                );})}
                              </div>
                            </td>
                            <td></td>
                          </tr>
                        ]):(
                          <tr key={`view-${i}`} style={{ background:i%2===0?"#fff":"#f8fafc",borderBottom:"1px solid #f1f5f9" }}>
                            <td style={{ padding:"8px 10px",color:"#6b7280",fontSize:11 }}>{i+1}</td>
                            <td style={{ padding:"8px 10px",fontWeight:600,color:"#0a2540" }}>{(a as ActivityResponse).activityType}</td>
                            <td style={{ padding:"8px 10px" }}>{(a as ActivityResponse).category?<span style={{ fontSize:11,fontWeight:700,padding:"2px 8px",borderRadius:4,background:(a as ActivityResponse).category==="ATL"?"#eff6ff":"#f0fdf4",color:(a as ActivityResponse).category==="ATL"?"#1e40af":"#166534",border:`1px solid ${(a as ActivityResponse).category==="ATL"?"#bfdbfe":"#bbf7d0"}` }}>{(a as ActivityResponse).category}</span>:<span style={{ color:"#cbd5e1" }}>—</span>}</td>
                            <td style={{ padding:"8px 10px",fontSize:12,color:"#374151" }}>{(a as any).subcategory||<span style={{ color:"#cbd5e1" }}>—</span>}</td>
                            <td style={{ padding:"8px 10px",textAlign:"center",fontSize:12,fontWeight:600 }}>{(a as any).qty??1}</td>
                            <td style={{ padding:"8px 10px",textAlign:"right" }}>{(a as ActivityResponse).leadTarget}</td>
                            <td style={{ padding:"8px 10px",textAlign:"center",fontSize:12 }}>{(a as any).salesPercent?`${(a as any).salesPercent}%`:<span style={{ color:"#cbd5e1" }}>—</span>}</td>
                            <td style={{ padding:"8px 10px",textAlign:"right" }}>{(a as ActivityResponse).retailTarget}</td>
                            <td style={{ padding:"8px 10px",color:"#475569",fontSize:12 }}>{fmtDate((a as ActivityResponse).startDate)} → {fmtDate((a as ActivityResponse).endDate)}</td>
                            <td style={{ padding:"8px 10px",textAlign:"right",whiteSpace:"nowrap" }}>{inr((a as ActivityResponse).budget)}</td>
                            <td style={{ padding:"8px 10px",textAlign:"right",whiteSpace:"nowrap",color:showBudgetAddPanel?"#f59e0b":"#6b7280",fontWeight:showBudgetAddPanel?700:400 }}>
                              {(()=>{
                                const lv=liveAdd((a as ActivityResponse).id,(a as ActivityResponse).additionalBudget);
                                const saved=(a as ActivityResponse).additionalBudget;
                                return (
                                  <>
                                    {inr(lv)}
                                    {showBudgetAddPanel&&lv!==saved&&(
                                      <div style={{ fontSize:9,color:"#9ca3af",fontWeight:400 }}>(was {inr(saved)})</div>
                                    )}
                                  </>
                                );
                              })()}
                            </td>
                            <td style={{ padding:"8px 10px",textAlign:"center" }}><span style={{ fontSize:11,fontWeight:600,background:"#eff6ff",color:"#1e40af",padding:"2px 8px",borderRadius:4 }}>{(a as ActivityResponse).bgaussShare>0?`${(a as ActivityResponse).bgaussShare}%`:"100%"}</span></td>
                            <td style={{ padding:"8px 10px",textAlign:"right",color:"#1e40af",fontWeight:600,fontSize:12,whiteSpace:"nowrap" }}>
                              {inr(calcBgAmt((a as ActivityResponse).budget,liveAdd((a as ActivityResponse).id,(a as ActivityResponse).additionalBudget),(a as ActivityResponse).bgaussShare))}
                            </td>
                            <td style={{ padding:"8px 10px",textAlign:"right",fontWeight:700,color:"#0a2540",whiteSpace:"nowrap" }}>
                              {inr((a as ActivityResponse).budget+liveAdd((a as ActivityResponse).id,(a as ActivityResponse).additionalBudget))}
                            </td>
                            {selected.status==="Approved"?<td style={{ padding:"8px 10px",textAlign:"center" }}><button onClick={()=>toggleActuals((a as ActivityResponse).id)} style={{ background:openActualsId===(a as ActivityResponse).id?"#0a2540":"#16a34a",color:"#fff",border:"none",borderRadius:6,padding:"5px 12px",fontSize:11,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap",display:"flex",alignItems:"center",gap:4,margin:"0 auto" }}>📋 {openActualsId===(a as ActivityResponse).id?"Close ▲":"Post-Activity ▼"}</button></td>
                            :<td style={{ padding:"8px 10px" }}><ActivityMediaStrip activity={a as ActivityResponse}/></td>}
                          </tr>
                        )
                      )}

                      {/* ══ POST-ACTIVITY ACCORDION v2 ══ */}
                      {!isEditing&&selected.status==="Approved"&&selected.activities.map((a)=>{
                        const d=actualsData[a.id];
                        if (openActualsId!==a.id||!d) return null;
                        // Actual dates allowed: proposal month + next month only
                        const range=getActualDateRange(selected.month,(selected as any).year);
                        const outOfRange=(v:string)=>!!v&&(v<range.min||v>range.max);
                        return (
                          <tr key={`actuals-${a.id}`}>
                            <td colSpan={14} style={{ padding:0,background:"#f0fdf4",borderBottom:"2px solid #bbf7d0" }}>
                              <div style={{ padding:"14px 20px" }}>
                                <div style={{ display:"flex",alignItems:"center",gap:10,marginBottom:8,flexWrap:"wrap" }}>
                                  <span style={{ background:"#16a34a",color:"#fff",borderRadius:4,padding:"2px 8px",fontSize:11,fontWeight:700 }}>📋 Post-Activity</span>
                                  <span style={{ fontWeight:700,fontSize:14,color:"#0a2540" }}>{a.activityType}</span>
                                  {a.category&&<span style={{ fontSize:10,fontWeight:700,padding:"2px 8px",borderRadius:3,background:a.category==="ATL"?"#eff6ff":"#dcfce7",color:a.category==="ATL"?"#1e40af":"#166534" }}>{a.category}</span>}
                                  {/* [BTL-2026-12-10] post-activity approval of this activity */}
                                  {selected.status==="Approved"&&(()=>{ const s=activityPaApproval(a,isActivityPostDone(a)); const d=paDetail(a);
                                    return <PaBadge status={s} title={`${PA_LABEL[s]}${d?` ${d}`:""}`}/>; })()}
                                  <span style={{ fontSize:11,color:"#6b7280",marginLeft:"auto" }}>Planned: {fmtDate(a.startDate)} → {fmtDate(a.endDate)}</span>
                                </div>

                                {(()=>{
                                  const totalLmsLeads = d.dailyEntries.reduce((s,e)=>s+((e as any).lmsLeads||0),0);
                                  const totalPunched = d.dailyEntries.reduce((s,e)=>s+(e.leadsPunched||0),0);
                                  const lmsGap = totalLmsLeads - totalPunched;
                                  return (
                                    <div style={{ display:"flex",gap:8,flexWrap:"wrap",marginBottom:12 }}>
                                      <span style={{ fontSize:11,background:"#eef2ff",color:"#4338ca",padding:"3px 9px",borderRadius:5,fontWeight:600 }}>LMS Leads: {totalLmsLeads}</span>
                                      <span style={{ fontSize:11,background:"#eef2ff",color:"#4338ca",padding:"3px 9px",borderRadius:5,fontWeight:600 }}>LMS Punched: {totalPunched}</span>
                                      <span style={{ fontSize:11,background:lmsGap>0?"#fef2f2":"#f0fdf4",color:lmsGap>0?"#b91c1c":"#166534",padding:"3px 9px",borderRadius:5,fontWeight:600 }}>LMS Gap: {lmsGap}</span>
                                    </div>
                                  );
                                })()}

                                {/* Saved dates fall outside the allowed window (entered before this rule) */}
                                {(outOfRange(d.actualStartDate)||outOfRange(d.actualEndDate))&&(
                                  <div style={{ background:"#fef2f2",border:"1px solid #fecaca",borderLeft:"4px solid #dc2626",borderRadius:8,padding:"8px 12px",marginBottom:10,fontSize:12,color:"#991b1b" }}>
                                    ⚠ Actual dates are outside <strong>{range.label}</strong>. Correct them before saving.
                                  </div>
                                )}

                                <div style={{ display:"flex",gap:12,flexWrap:"wrap",alignItems:"flex-end",marginBottom:12,background:"#ecfdf5",borderRadius:8,padding:"10px 12px",border:"1px solid #bbf7d0" }}>
                                  <div>
                                    <label style={{ fontSize:10,fontWeight:700,color:"#374151",textTransform:"uppercase",letterSpacing:"0.04em",display:"block",marginBottom:4 }}>Actual Start</label>
                                    <input type="date" value={d.actualStartDate}
                                      min={range.min} max={range.max}
                                      onChange={(e)=>{
                                        const v=e.target.value;
                                        if (outOfRange(v)) { showToast(`Actual dates must be within ${range.label}.`,false); return; }
                                        setActualField(a.id,"actualStartDate",v);
                                        rebuildDailyEntries(a.id,v,d.actualEndDate);
                                      }}
                                      style={{ border:`1px solid ${outOfRange(d.actualStartDate)?"#dc2626":"#bbf7d0"}`,borderRadius:6,padding:"6px 9px",fontSize:12,outline:"none",background:"#fff" }}/>
                                  </div>
                                  <div>
                                    <label style={{ fontSize:10,fontWeight:700,color:"#374151",textTransform:"uppercase",letterSpacing:"0.04em",display:"block",marginBottom:4 }}>Actual End</label>
                                    <input type="date" value={d.actualEndDate}
                                      min={d.actualStartDate&&!outOfRange(d.actualStartDate)?d.actualStartDate:range.min} max={range.max}
                                      onChange={(e)=>{
                                        const v=e.target.value;
                                        if (outOfRange(v)) { showToast(`Actual dates must be within ${range.label}.`,false); return; }
                                        if (v&&d.actualStartDate&&v<d.actualStartDate) { showToast("Actual End cannot be before Actual Start.",false); return; }
                                        setActualField(a.id,"actualEndDate",v);
                                        rebuildDailyEntries(a.id,d.actualStartDate,v);
                                      }}
                                      style={{ border:`1px solid ${outOfRange(d.actualEndDate)?"#dc2626":"#bbf7d0"}`,borderRadius:6,padding:"6px 9px",fontSize:12,outline:"none",background:"#fff" }}/>
                                  </div>
                                  {/* [BTL-2026-12-15] Forfeit + undo (Admin / Manager) */}
                                  {isAdmin&&<ForfeitControl activity={a} canUndo={isAdmin}
                                    onForfeit={async(reason)=>{ const u=await forfeitActivity(selected.id,a.id,reason,instance);
                                      setProposals((prev)=>prev.map((p)=>p.id===u.id?u:p)); setSelected(u); showToast(`"${a.activityType}" forfeited.`,true); }}
                                    onUndo={async()=>{ const u=await undoForfeitActivity(selected.id,a.id,instance);
                                      setProposals((prev)=>prev.map((p)=>p.id===u.id?u:p)); setSelected(u); showToast(`Forfeit undone for "${a.activityType}".`,true); }}/>}
                                  <ActualBudgetInput value={actualBudgets[a.id] ?? ""} approved={(a.budget||0)+(a.additionalBudget||0)}
                                    onChange={(v)=>setActualBudgets((prev)=>({ ...prev, [a.id]: v }))}/>
                                  <div style={{ fontSize:10,color:"#6b7280",alignSelf:"center",lineHeight:1.4 }}>
                                    Allowed:<br/><strong style={{ color:"#166534" }}>{range.label}</strong>
                                  </div>
                                  {(a.actualStartDate||a.actualEndDate)&&(
                                    <div style={{ fontSize:11,color:"#166534",fontWeight:600 }}>✓ {fmtDate(a.actualStartDate)} → {fmtDate(a.actualEndDate)}</div>
                                  )}

                                  <div style={{ display:"flex",gap:7,marginLeft:"auto",flexWrap:"wrap",alignItems:"center" }}>
                                    <button onClick={()=>toggleActualsPanel(a.id,"photos")}
                                      style={{ display:"flex",alignItems:"center",gap:5,
                                        background:openActualsPanel[a.id]==="photos"?"#16a34a":"#fff",
                                        color:openActualsPanel[a.id]==="photos"?"#fff":"#166534",
                                        border:"1.5px solid #16a34a",borderRadius:7,
                                        padding:"5px 12px",fontSize:12,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap" }}>
                                      📸 Photos{d.proofMedia.length>0&&<span style={{ background:"rgba(0,0,0,0.15)",borderRadius:10,padding:"0px 6px",fontSize:10,fontWeight:800,marginLeft:2 }}>{d.proofMedia.length}</span>}
                                      <span style={{ fontSize:9,opacity:0.7 }}>{openActualsPanel[a.id]==="photos"?"▲":"▼"}</span>
                                    </button>
                                    <button onClick={()=>toggleActualsPanel(a.id,"invoices")}
                                      style={{ display:"flex",alignItems:"center",gap:5,
                                        background:openActualsPanel[a.id]==="invoices"?"#1e3a5f":"#fff",
                                        color:openActualsPanel[a.id]==="invoices"?"#fff":"#374151",
                                        border:"1.5px solid #e2e8f0",borderRadius:7,
                                        padding:"5px 12px",fontSize:12,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap" }}>
                                      🧾 Invoices{d.invoiceMedia.length>0&&<span style={{ background:"rgba(0,0,0,0.15)",borderRadius:10,padding:"0px 6px",fontSize:10,fontWeight:800,marginLeft:2 }}>{d.invoiceMedia.length}</span>}
                                      <span style={{ fontSize:9,opacity:0.7 }}>{openActualsPanel[a.id]==="invoices"?"▲":"▼"}</span>
                                    </button>
                                    <button onClick={()=>{ if(d.actualStartDate&&d.actualEndDate) toggleActualsPanel(a.id,"history"); }}
                                      disabled={!d.actualStartDate||!d.actualEndDate}
                                      title={!d.actualStartDate||!d.actualEndDate?"Select actual start & end dates first":"View date-wise history"}
                                      style={{ display:"flex",alignItems:"center",gap:5,
                                        background:openActualsPanel[a.id]==="history"?"#0a2540":"#fff",
                                        color:openActualsPanel[a.id]==="history"?"#fff":(!d.actualStartDate||!d.actualEndDate)?"#cbd5e1":"#374151",
                                        border:`1.5px solid ${(!d.actualStartDate||!d.actualEndDate)?"#e2e8f0":"#0a2540"}`,
                                        borderRadius:7,padding:"5px 12px",fontSize:12,fontWeight:700,
                                        cursor:(!d.actualStartDate||!d.actualEndDate)?"not-allowed":"pointer",
                                        opacity:(!d.actualStartDate||!d.actualEndDate)?0.45:1,whiteSpace:"nowrap" }}>
                                      📊 History{d.dailyEntries.length>0&&<span style={{ background:"rgba(0,0,0,0.15)",borderRadius:10,padding:"0px 6px",fontSize:10,fontWeight:800,marginLeft:2 }}>{d.dailyEntries.length}d</span>}
                                      <span style={{ fontSize:9,opacity:0.7 }}>{openActualsPanel[a.id]==="history"?"▲":"▼"}</span>
                                    </button>
                                    <div style={{ width:"1px",height:24,background:"#d1d5db",margin:"0 2px" }}/>
                                    <button onClick={()=>saveActuals()} disabled={actualsLoading}
                                      style={{ background:"#16a34a",color:"#fff",border:"none",
                                        padding:"5px 16px",borderRadius:7,fontWeight:700,
                                        fontSize:12,cursor:actualsLoading?"not-allowed":"pointer",
                                        opacity:actualsLoading?0.7:1,whiteSpace:"nowrap" }}>
                                      {actualsLoading?"Saving…":"💾 Save"}
                                    </button>
                                    <button onClick={()=>{ setOpenActualsId(null); setOpenActualsPanel(prev=>({...prev,[a.id]:undefined as any})); }}
                                      style={{ background:"#f1f5f9",color:"#374151",border:"1px solid #e2e8f0",
                                        padding:"5px 10px",borderRadius:7,fontSize:12,cursor:"pointer" }}>✕</button>
                                  </div>
                                </div>

                                {/* ══ PHOTOS PANEL ══ */}
                                {openActualsPanel[a.id]==="photos"&&(
                                  <div style={{ background:"#fff",border:"1px solid #bbf7d0",borderRadius:9,padding:"12px 14px",marginBottom:10 }}>
                                    <div style={{ display:"flex",alignItems:"center",gap:10,marginBottom:10,flexWrap:"wrap" }}>
                                      <span style={{ fontSize:13,fontWeight:700,color:"#0a2540" }}>📸 Activity Proof / Photos</span>
                                      <span style={{ fontSize:11,color:"#6b7280" }}>GPS + timestamp auto-captured</span>
                                      <label style={{ marginLeft:"auto",display:"inline-flex",alignItems:"center",gap:6,
                                        background:d.proofUploading?"#f1f5f9":"#16a34a",
                                        color:d.proofUploading?"#6b7280":"#fff",
                                        border:d.proofUploading?"1px dashed #d1d5db":"none",
                                        borderRadius:7,padding:"5px 13px",cursor:d.proofUploading?"not-allowed":"pointer",
                                        fontSize:12,fontWeight:700,whiteSpace:"nowrap" }}>
                                        {d.proofUploading?"⏳ Uploading…":"＋ Add Photos"}
                                        <input type="file" multiple accept="image/*,video/*,.pdf" style={{ display:"none" }} disabled={d.proofUploading} onChange={(e)=>{
                                          if(e.target.files&&e.target.files.length) handleProofUpload(a.id,e.target.files);
                                          e.target.value="";
                                        }}/>
                                      </label>
                                    </div>
                                    {d.proofMedia.length===0?(
                                      <div style={{ border:"2px dashed #bbf7d0",borderRadius:8,padding:"18px",textAlign:"center",color:"#6b7280",fontSize:12 }}>
                                        <div style={{ fontSize:26,marginBottom:4 }}>📷</div>No photos uploaded yet.
                                      </div>
                                    ):(
                                      <div style={{ display:"flex",flexDirection:"column",gap:5 }}>
                                        {d.proofMedia.map((m,pi)=>{
                                          const url=m.fileUrl.startsWith("http")?m.fileUrl:`${API_BASE}${m.fileUrl}`;
                                          const uploadTime=new Date(m.capturedAt).toLocaleString("en-IN",{day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",hour12:true});
                                          return (
                                            <div key={m.id} style={{ display:"flex",alignItems:"center",gap:8,background:"#f0fdf4",border:"1px solid #bbf7d0",borderRadius:7,padding:"6px 10px" }}>
                                              <div style={{ width:38,height:38,flexShrink:0,borderRadius:5,overflow:"hidden",background:"#dcfce7",border:"1px solid #bbf7d0",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center" }} onClick={()=>setMediaViewer({url,name:m.fileName,type:m.fileType,list:toGallery(d.proofMedia)})}>
                                                {isImage(m.fileType)?<img src={url} alt={m.fileName} style={{ width:"100%",height:"100%",objectFit:"cover" }}/>:isVideo(m.fileType)?<video src={url} muted style={{ width:"100%",height:"100%",objectFit:"cover" }}/>:<span style={{ fontSize:20 }}>{mediaIcon(m.fileType)}</span>}
                                              </div>
                                              <div style={{ flex:1,minWidth:0 }}>
                                                <div style={{ fontSize:11,fontWeight:600,color:"#0a2540",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap" }}>#{pi+1} · {m.fileName}</div>
                                                <div style={{ fontSize:10,color:"#6b7280",marginTop:1 }}>🕐 {uploadTime}{m.latitude!=null&&m.longitude!=null&&<a href={mapsUrl(m.latitude!,m.longitude!)} target="_blank" rel="noreferrer" onClick={(e)=>e.stopPropagation()} style={{ marginLeft:8,color:"#16a34a",textDecoration:"none",fontWeight:600,fontSize:10 }}>📍 GPS</a>}{(m.latitude==null||m.longitude==null)&&<span style={{ marginLeft:8,color:"#9ca3af",fontSize:10 }}>No GPS</span>}</div>
                                              </div>
                                              <div style={{ display:"flex",gap:5,flexShrink:0 }}>
                                                <button type="button" onClick={()=>setMediaViewer({url,name:m.fileName,type:m.fileType,list:toGallery(d.proofMedia)})} style={{ background:"#eff6ff",border:"1px solid #bfdbfe",color:"#1e40af",borderRadius:5,padding:"3px 7px",fontSize:10,fontWeight:600,cursor:"pointer" }}>View</button>
                                                <button type="button" onClick={()=>removeProof(a.id,m.id)} style={{ background:"#fee2e2",border:"none",color:"#991b1b",borderRadius:5,padding:"3px 7px",fontSize:10,fontWeight:600,cursor:"pointer" }}>✕</button>
                                              </div>
                                            </div>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </div>
                                )}

                                {/* ══ INVOICES PANEL ══ */}
                                {openActualsPanel[a.id]==="invoices"&&(
                                  <div style={{ background:"#fff",border:"1px solid #e2e8f0",borderRadius:9,padding:"12px 14px",marginBottom:10 }}>
                                    <div style={{ display:"flex",alignItems:"center",gap:10,marginBottom:10,flexWrap:"wrap" }}>
                                      <span style={{ fontSize:13,fontWeight:700,color:"#0a2540" }}>🧾 Invoice / Bill Upload</span>
                                      <span style={{ fontSize:11,color:"#6b7280" }}>PDF / image · multiple files supported</span>
                                      <label style={{ marginLeft:"auto",display:"inline-flex",alignItems:"center",gap:6,
                                        background:d.invoiceUploading?"#f1f5f9":"#1e3a5f",
                                        color:d.invoiceUploading?"#6b7280":"#fff",
                                        border:d.invoiceUploading?"1px dashed #d1d5db":"none",
                                        borderRadius:7,padding:"5px 13px",cursor:d.invoiceUploading?"not-allowed":"pointer",
                                        fontSize:12,fontWeight:700,whiteSpace:"nowrap" }}>
                                        {d.invoiceUploading?"⏳ Uploading…":"＋ Add Invoice"}
                                        <input type="file" multiple accept="application/pdf,image/*" style={{ display:"none" }} disabled={d.invoiceUploading} onChange={(e)=>{ if(e.target.files&&e.target.files.length) handleInvoiceUpload(a.id,e.target.files); e.target.value=""; }}/>
                                      </label>
                                    </div>
                                    {d.invoiceMedia.length===0?(
                                      <div style={{ border:"2px dashed #e2e8f0",borderRadius:8,padding:"18px",textAlign:"center",color:"#9ca3af",fontSize:12 }}>
                                        <div style={{ fontSize:22,marginBottom:4 }}>🧾</div>No invoices uploaded yet.
                                      </div>
                                    ):(
                                      <div style={{ display:"flex",flexDirection:"column",gap:5 }}>
                                        {d.invoiceMedia.map((inv,ii)=>{
                                          const url=inv.fileUrl.startsWith("http")?inv.fileUrl:`${API_BASE}${inv.fileUrl}`;
                                          const icon=inv.fileType?.includes("pdf")?"📄":inv.fileType?.startsWith("image/")?"🖼":"📎";
                                          return (
                                            <div key={inv.id} style={{ display:"flex",alignItems:"center",gap:8,background:"#f8fafc",border:"1px solid #e2e8f0",borderRadius:7,padding:"6px 10px" }}>
                                              <span style={{ fontSize:18,flexShrink:0 }}>{icon}</span>
                                              <div style={{ flex:1,minWidth:0 }}>
                                                <div style={{ fontSize:11,fontWeight:600,color:"#0a2540",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap" }}>#{ii+1} · {inv.fileName}</div>
                                                <div style={{ fontSize:10,color:"#6b7280",marginTop:1 }}>{new Date(inv.capturedAt).toLocaleString("en-IN",{day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",hour12:true})}</div>
                                              </div>
                                              <a href={url} target="_blank" rel="noopener noreferrer" style={{ fontSize:11,color:"#2563eb",fontWeight:600,textDecoration:"none",flexShrink:0 }}>View ↗</a>
                                              <button type="button" onClick={()=>removeInvoice(a.id,inv.id)} style={{ background:"#fee2e2",border:"none",color:"#991b1b",borderRadius:5,padding:"3px 7px",fontSize:10,fontWeight:600,cursor:"pointer",flexShrink:0 }}>✕</button>
                                            </div>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </div>
                                )}

                                {/* ══ HISTORY PANEL ══ */}
                                {openActualsPanel[a.id]==="history"&&d.actualStartDate&&d.actualEndDate&&(
                                  <div style={{ background:"#fff",border:"1px solid #e2e8f0",borderRadius:9,overflow:"hidden",marginBottom:10 }}>
                                    <div style={{ background:"#0a2540",padding:"9px 14px",display:"flex",alignItems:"center",gap:10 }}>
                                      <span style={{ color:"#fff",fontWeight:700,fontSize:13 }}>📊 Daily Activity History</span>
                                      <span style={{ color:"#94a3b8",fontSize:11 }}>{fmtDate(d.actualStartDate)} → {fmtDate(d.actualEndDate)}</span>
                                      {d.dailyEntries.length>0&&<span style={{ marginLeft:"auto",fontSize:11,color:"#86efac",fontWeight:600 }}>{d.dailyEntries.length} day{d.dailyEntries.length!==1?"s":""}</span>}
                                    </div>
                                    {d.dailyEntries.length===0?(
                                      <div style={{ padding:"24px",textAlign:"center",color:"#9ca3af",fontSize:13 }}>No entries yet for this date range.</div>
                                    ):(
                                      <div style={{ overflowX:"auto" }}>
                                        <table style={{ width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:1600 }}>
                                          <thead>
                                            <tr style={{ background:"#1e293b" }}>
                                              <th style={{ padding:"8px 10px",textAlign:"left",color:"#e2e8f0",fontSize:10,fontWeight:700,width:95 }}>Date</th>
                                              <th style={{ padding:"8px 8px",textAlign:"center",color:"#e2e8f0",fontSize:10,fontWeight:700 }}>Opening<br/>Stock</th>
                                              <th style={{ padding:"8px 8px",textAlign:"center",color:"#fde68a",fontSize:10,fontWeight:700 }}>{a.activityType||"Canopy"}</th>
                                              <th style={{ padding:"8px 8px",textAlign:"center",color:"#93c5fd",fontSize:10,fontWeight:700 }}>Planned</th>
                                              <th style={{ padding:"8px 8px",textAlign:"center",color:"#6ee7b7",fontSize:10,fontWeight:700 }}>Actual</th>
                                              <th style={{ padding:"8px 8px",textAlign:"center",color:"#a7f3d0",fontSize:10,fontWeight:700 }}>Walk in</th>
                                              <th style={{ padding:"8px 8px",textAlign:"center",color:"#a7f3d0",fontSize:10,fontWeight:700 }}>In LMS</th>
                                              <th style={{ padding:"8px 8px",textAlign:"center",color:"#fca5a5",fontSize:10,fontWeight:700 }}>Gap</th>
                                              <th style={{ padding:"8px 8px",textAlign:"center",color:"#fca5a5",fontSize:10,fontWeight:700 }}>Hot</th>
                                              <th style={{ padding:"8px 8px",textAlign:"center",color:"#fca5a5",fontSize:10,fontWeight:700 }}>Revised<br/>Hot</th>
                                              <th style={{ padding:"8px 8px",textAlign:"center",color:"#93c5fd",fontSize:10,fontWeight:700 }}>TD<br/>Planned</th>
                                              <th style={{ padding:"8px 8px",textAlign:"center",color:"#6ee7b7",fontSize:10,fontWeight:700 }}>TD<br/>Actual</th>
                                              <th style={{ padding:"8px 8px",textAlign:"center",color:"#c4b5fd",fontSize:10,fontWeight:700 }}>Booking<br/>Today</th>
                                              <th style={{ padding:"8px 8px",textAlign:"center",color:"#c4b5fd",fontSize:10,fontWeight:700 }}>Booking<br/>In Hand</th>
                                              <th style={{ padding:"8px 8px",textAlign:"center",color:"#fbbf24",fontSize:10,fontWeight:700 }}>Retail</th>
                                              <th style={{ padding:"8px 8px",textAlign:"center",color:"#fcd34d",fontSize:10,fontWeight:700 }}>MTD<br/>Retail</th>
                                              <th style={{ padding:"8px 8px",textAlign:"center",color:"#e2e8f0",fontSize:10,fontWeight:700 }}>Media</th>
                                            </tr>
                                          </thead>
                                          <tbody>
                                            {d.dailyEntries.map((entry,ei)=>{
                                              const entryDate=entry.date;
                                              const photosOnDay=d.proofMedia.filter(m=>m.capturedAt.startsWith(entryDate));
                                              const invoicesOnDay=d.invoiceMedia.filter(m=>m.capturedAt.startsWith(entryDate));
                                              const hasAnyData=entry.enquiryActual>0||entry.testDriveActual>0||entry.bookingActual>0||entry.retailActual>0||photosOnDay.length>0||invoicesOnDay.length>0;
                                              const setupCount=entry.setupCount||0;
                                              const gapColor = entry.enquiryGap < 0 ? "#dc2626" : entry.enquiryGap > 0 ? "#16a34a" : "#64748b";
                                              return (
                                                <tr key={entry.date} style={{ background:ei%2===0?"#fff":"#f8fafc",borderBottom:"1px solid #f1f5f9",opacity:hasAnyData?1:0.5 }}>
                                                  <td style={{ padding:"5px 10px",fontWeight:600,color:"#374151",whiteSpace:"nowrap",fontSize:11 }}>{entry.date}</td>

                                                  <td style={{ padding:"4px 5px",textAlign:"center" }}>
                                                    <input type="number" min={0} style={{ width:48,textAlign:"center",border:"1px solid #e2e8f0",borderRadius:4,padding:"3px",fontSize:11,outline:"none",background:"#f8fafc" }}
                                                      value={entry.openingStock||""} placeholder="0"
                                                      onChange={(e)=>setDailyField(a.id,entry.date,"openingStock",parseInt(e.target.value)||0)}/>
                                                  </td>

                                                  <td style={{ padding:"4px 5px",textAlign:"center" }}>
                                                    <input type="number" min={0} max={20}
                                                      style={{ width:40,textAlign:"center",border:"1px solid #fde68a",borderRadius:4,padding:"2px",fontSize:11,outline:"none",background:"#fefce8",fontWeight:700 }}
                                                      value={setupCount||""} placeholder="0"
                                                      title={`${a.activityType||"Canopy"} — Enquiry Plan = 35 × count, TD Plan = 30 × count`}
                                                      onChange={(ev)=>{
                                                        const sc=parseInt(ev.target.value)||0;
                                                        setDailyField(a.id,entry.date,"setupCount",sc);
                                                        setDailyField(a.id,entry.date,"enquiryPlanned",sc*DEFAULT_ENQ_PLAN_PER_SETUP);
                                                        setDailyField(a.id,entry.date,"testDrivePlanned",sc*DEFAULT_TD_PLAN_PER_SETUP);
                                                      }}/>
                                                  </td>

                                                  <td style={{ padding:"4px 5px",textAlign:"center" }}>
                                                    <input type="number" min={0} style={{ width:48,textAlign:"center",border:"1px solid #e2e8f0",borderRadius:4,padding:"3px",fontSize:11,outline:"none",background:"#f8fafc",color:setupCount>0?"#1e40af":"inherit",fontWeight:setupCount>0?700:400 }}
                                                      value={entry.enquiryPlanned||""} placeholder="0" readOnly={setupCount>0}
                                                      onChange={(e)=>!setupCount&&setDailyField(a.id,entry.date,"enquiryPlanned",parseInt(e.target.value)||0)}/>
                                                  </td>

                                                  <td style={{ padding:"4px 5px",textAlign:"center" }}>
                                                    <input type="number" min={0} style={{ width:48,textAlign:"center",border:"1px solid #bbf7d0",borderRadius:4,padding:"3px",fontSize:11,outline:"none",fontWeight:entry.enquiryActual>0?700:400 }}
                                                      value={entry.enquiryActual||""} placeholder="0"
                                                      onChange={(e)=>setDailyField(a.id,entry.date,"enquiryActual",parseInt(e.target.value)||0)}/>
                                                  </td>

                                                  <td style={{ padding:"4px 5px",textAlign:"center" }}>
                                                    <input type="number" min={0} style={{ width:44,textAlign:"center",border:"1px solid #a7f3d0",borderRadius:4,padding:"3px",fontSize:11,outline:"none",background:entry.walkIn>0?"#ecfdf5":"#fff" }}
                                                      value={entry.walkIn||""} placeholder="0"
                                                      onChange={(e)=>setDailyField(a.id,entry.date,"walkIn",parseInt(e.target.value)||0)}/>
                                                  </td>

                                                  <td style={{ padding:"4px 5px",textAlign:"center" }}>
                                                    <input type="number" min={0} style={{ width:48,textAlign:"center",border:"1px solid #a7f3d0",borderRadius:4,padding:"3px",fontSize:11,outline:"none",background:entry.inLms>0?"#ecfdf5":"#fff",fontWeight:entry.inLms>0?700:400 }}
                                                      value={entry.inLms||""} placeholder="0" title="Manual — drives Gap = In LMS − Actual"
                                                      onChange={(e)=>setDailyField(a.id,entry.date,"inLms",parseInt(e.target.value)||0)}/>
                                                  </td>

                                                  <td style={{ padding:"4px 5px",textAlign:"center",fontSize:11,fontWeight:700,color:gapColor }}>
                                                    {entry.enquiryGap ?? 0}
                                                  </td>

                                                  <td style={{ padding:"4px 5px",textAlign:"center" }}>
                                                    <input type="number" min={0} style={{ width:44,textAlign:"center",border:"1px solid #fecaca",borderRadius:4,padding:"3px",fontSize:11,outline:"none",background:entry.enquiryHot>0?"#fef2f2":"#fff",fontWeight:entry.enquiryHot>0?700:400,color:entry.enquiryHot>0?"#b91c1c":"inherit" }}
                                                      value={entry.enquiryHot||""} placeholder="0"
                                                      onChange={(e)=>setDailyField(a.id,entry.date,"enquiryHot",parseInt(e.target.value)||0)}/>
                                                  </td>

                                                  <td style={{ padding:"4px 5px",textAlign:"center" }}>
                                                    <input type="number" min={0} style={{ width:44,textAlign:"center",border:"1px solid #fecaca",borderRadius:4,padding:"3px",fontSize:11,outline:"none",background:entry.revisedHot>0?"#fef2f2":"#fff",fontWeight:entry.revisedHot>0?700:400,color:entry.revisedHot>0?"#b91c1c":"inherit" }}
                                                      value={entry.revisedHot||""} placeholder="0"
                                                      onChange={(e)=>setDailyField(a.id,entry.date,"revisedHot",parseInt(e.target.value)||0)}/>
                                                  </td>

                                                  <td style={{ padding:"4px 5px",textAlign:"center" }}>
                                                    <input type="number" min={0} style={{ width:48,textAlign:"center",border:"1px solid #e2e8f0",borderRadius:4,padding:"3px",fontSize:11,outline:"none",background:"#f8fafc" }}
                                                      value={entry.testDrivePlanned||""} placeholder="0"
                                                      onChange={(e)=>setDailyField(a.id,entry.date,"testDrivePlanned",parseInt(e.target.value)||0)}/>
                                                  </td>

                                                  <td style={{ padding:"4px 5px",textAlign:"center" }}>
                                                    <input type="number" min={0} style={{ width:48,textAlign:"center",border:"1px solid #bbf7d0",borderRadius:4,padding:"3px",fontSize:11,outline:"none",fontWeight:entry.testDriveActual>0?700:400 }}
                                                      value={entry.testDriveActual||""} placeholder="0"
                                                      onChange={(e)=>setDailyField(a.id,entry.date,"testDriveActual",parseInt(e.target.value)||0)}/>
                                                  </td>

                                                  <td style={{ padding:"4px 5px",textAlign:"center" }}>
                                                    <input type="number" min={0} style={{ width:48,textAlign:"center",border:"1px solid #e9d5ff",borderRadius:4,padding:"3px",fontSize:11,outline:"none",background:entry.bookingActual>0?"#fdf4ff":"#fff",fontWeight:entry.bookingActual>0?700:400,color:entry.bookingActual>0?"#7c3aed":"inherit" }}
                                                      value={entry.bookingActual||""} placeholder="0"
                                                      onChange={(e)=>setDailyField(a.id,entry.date,"bookingActual",parseInt(e.target.value)||0)}/>
                                                  </td>

                                                  <td style={{ padding:"4px 5px",textAlign:"center" }}>
                                                    <div title="Auto: running (Booking Today − Retail)"
                                                      style={{ width:48,margin:"0 auto",border:"1px solid #e9d5ff",borderRadius:4,padding:"3px",fontSize:11,
                                                        background:(entry.bookingInHand>0)?"#fdf4ff":"#fff",
                                                        fontWeight:(entry.bookingInHand>0)?700:400,
                                                        color:(entry.bookingInHand>0)?"#7c3aed":"#9ca3af" }}>
                                                      {entry.bookingInHand ?? 0} 🔒
                                                    </div>
                                                  </td>

                                                  <td style={{ padding:"4px 5px",textAlign:"center" }}>
                                                    <input type="number" min={0} style={{ width:50,textAlign:"center",border:"1px solid #fcd34d",borderRadius:4,padding:"3px",fontSize:11,outline:"none",background:"#fffbeb",fontWeight:entry.retailMtdActivity>0?700:400,color:entry.retailMtdActivity>0?"#92400e":"inherit" }}
                                                      value={entry.retailMtdActivity||""} placeholder="0" title="Manual — MTD Retail Activity"
                                                      onChange={(e)=>setDailyField(a.id,entry.date,"retailMtdActivity",parseInt(e.target.value)||0)}/>
                                                  </td>

                                                  <td style={{ padding:"4px 5px",textAlign:"center" }}>
                                                    {ei===0 ? (
                                                      <input type="number" min={0}
                                                        style={{ width:50,textAlign:"center",border:"1px solid #f59e0b",borderRadius:4,padding:"3px",fontSize:11,outline:"none",background:"#fffbeb",fontWeight:700,color:"#92400e" }}
                                                        value={entry.retailMtd||""} placeholder="0" title="Starting MTD Retail — this seeds the running total for all following days"
                                                        onChange={(e)=>setDailyField(a.id,entry.date,"retailMtd",parseInt(e.target.value)||0)}/>
                                                    ) : (
                                                      <div title="Auto: previous day's MTD Retail + today's Retail"
                                                        style={{ width:50,margin:"0 auto",border:"1px solid #fde68a",borderRadius:4,padding:"3px",fontSize:11,
                                                          background:(entry.retailMtd>0)?"#fffbeb":"#fff",
                                                          fontWeight:(entry.retailMtd>0)?700:400,
                                                          color:(entry.retailMtd>0)?"#92400e":"#9ca3af" }}>
                                                        {entry.retailMtd ?? 0} 🔒
                                                      </div>
                                                    )}
                                                  </td>

                                                  <td style={{ padding:"4px 8px",textAlign:"center" }}>
                                                    <div style={{ display:"flex",gap:3,flexWrap:"wrap",justifyContent:"center",alignItems:"center" }}>
                                                      {photosOnDay.slice(0,2).map(m=>{
                                                        const url=m.fileUrl.startsWith("http")?m.fileUrl:`${API_BASE}${m.fileUrl}`;
                                                        return (
                                                          <div key={m.id} style={{ width:26,height:26,borderRadius:3,overflow:"hidden",cursor:"pointer",border:"1px solid #bbf7d0",flexShrink:0 }} onClick={()=>setMediaViewer({url,name:m.fileName,type:m.fileType,list:toGallery(photosOnDay)})}>
                                                            {isImage(m.fileType)?<img src={url} alt={m.fileName} style={{ width:"100%",height:"100%",objectFit:"cover" }}/>:<span style={{ fontSize:14,lineHeight:"26px",display:"block",textAlign:"center" }}>{mediaIcon(m.fileType)}</span>}
                                                          </div>
                                                        );
                                                      })}
                                                      {photosOnDay.length>2&&<span style={{ fontSize:9,color:"#16a34a",fontWeight:700 }}>+{photosOnDay.length-2}</span>}
                                                      {invoicesOnDay.length>0&&<span style={{ fontSize:10,background:"#f1f5f9",border:"1px solid #e2e8f0",borderRadius:3,padding:"1px 4px",color:"#374151",whiteSpace:"nowrap" }}>🧾{invoicesOnDay.length}</span>}
                                                      {photosOnDay.length===0&&invoicesOnDay.length===0&&<span style={{ color:"#e2e8f0",fontSize:10 }}>—</span>}
                                                      <label title={`Upload photo for ${entryDate}`} style={{ cursor:"pointer",fontSize:11,color:"#60a5fa",marginLeft:2 }}>
                                                        📷
                                                        <input type="file" accept="image/*,video/*" multiple style={{ display:"none" }}
                                                          onChange={async(ev)=>{
                                                            if (!ev.target.files?.length) return;
                                                            const files = ev.target.files;
                                                            const geo = await captureGeo();
                                                            for (const file of Array.from(files)) {
                                                              try {
                                                                const data = await uploadActivityMedia(file, instance);
                                                                const capturedAtIso = `${entryDate}T12:00:00.000Z`;
                                                                const saved = await addActivityMedia(selected!.id, a.id, {
                                                                  fileUrl: data.url, fileName: data.fileName || file.name,
                                                                  fileType: data.fileType || file.type,
                                                                  capturedAt: capturedAtIso,
                                                                  latitude: geo?.lat ?? null, longitude: geo?.lng ?? null,
                                                                }, instance);
                                                                const proof:ProofMedia={ id:saved.id, fileUrl:saved.fileUrl, fileName:saved.fileName, fileType:saved.fileType,
                                                                  capturedAt:saved.capturedAt ?? capturedAtIso, latitude:saved.latitude ?? geo?.lat ?? null, longitude:saved.longitude ?? geo?.lng ?? null };
                                                                setActualsData(prev=>({...prev,[a.id]:{...prev[a.id],proofMedia:[...prev[a.id].proofMedia,proof]}}));
                                                                const mediaEntry: ActivityMediaResponse = { id: saved.id, fileUrl: saved.fileUrl, fileName: saved.fileName,
                                                                  fileType: saved.fileType, capturedAt: saved.capturedAt ?? capturedAtIso,
                                                                  latitude: saved.latitude ?? geo?.lat ?? null, longitude: saved.longitude ?? geo?.lng ?? null };
                                                                const syncMedia = (act: ActivityResponse) => act.id === a.id ? { ...act, mediaFiles: [...(act.mediaFiles ?? []), mediaEntry] } : act;
                                                                setProposals(prev => prev.map(pr => pr.id === selected!.id ? { ...pr, activities: pr.activities.map(syncMedia) } : pr));
                                                                setSelected(prev => prev ? { ...prev, activities: prev.activities.map(syncMedia) } : prev);
                                                              } catch (err) { console.error("Date-wise photo upload failed:", err); }
                                                            }
                                                          }}/>
                                                      </label>
                                                    </div>
                                                  </td>
                                                </tr>
                                              );
                                            })}
                                          </tbody>
                                          <tfoot>
                                            <tr style={{ background:"#0a2540",borderTop:"2px solid #1e3a5f" }}>
                                              <td style={{ padding:"7px 10px",fontWeight:800,color:"#fbbf24",fontSize:11 }}>TOTAL</td>
                                              <td style={{ padding:"7px 6px",textAlign:"center",fontWeight:700,fontSize:12,color:"#e2e8f0" }}>—</td>
                                              <td style={{ padding:"7px 6px",textAlign:"center",fontWeight:700,fontSize:12,color:"#fde68a" }}>{d.dailyEntries.reduce((s,e)=>s+(e.setupCount||0),0)}</td>
                                              <td style={{ padding:"7px 6px",textAlign:"center",fontWeight:700,fontSize:12,color:"#93c5fd" }}>{d.dailyEntries.reduce((s,e)=>s+(e.enquiryPlanned||0),0)}</td>
                                              <td style={{ padding:"7px 6px",textAlign:"center",fontWeight:700,fontSize:12,color:"#6ee7b7" }}>{d.dailyEntries.reduce((s,e)=>s+(e.enquiryActual||0),0)}</td>
                                              <td style={{ padding:"7px 6px",textAlign:"center",fontWeight:700,fontSize:12,color:"#a7f3d0" }}>{d.dailyEntries.reduce((s,e)=>s+(e.walkIn||0),0)}</td>
                                              <td style={{ padding:"7px 6px",textAlign:"center",fontWeight:700,fontSize:12,color:"#a7f3d0" }}>{d.dailyEntries.reduce((s,e)=>s+(e.inLms||0),0)}</td>
                                              <td style={{ padding:"7px 6px",textAlign:"center",fontWeight:700,fontSize:12,color:"#fca5a5" }}>{d.dailyEntries.reduce((s,e)=>s+(e.enquiryGap||0),0)}</td>
                                              <td style={{ padding:"7px 6px",textAlign:"center",fontWeight:700,fontSize:12,color:"#fca5a5" }}>{d.dailyEntries.reduce((s,e)=>s+(e.enquiryHot||0),0)}</td>
                                              <td style={{ padding:"7px 6px",textAlign:"center",fontWeight:700,fontSize:12,color:"#fca5a5" }}>{d.dailyEntries.reduce((s,e)=>s+(e.revisedHot||0),0)}</td>
                                              <td style={{ padding:"7px 6px",textAlign:"center",fontWeight:700,fontSize:12,color:"#93c5fd" }}>{d.dailyEntries.reduce((s,e)=>s+(e.testDrivePlanned||0),0)}</td>
                                              <td style={{ padding:"7px 6px",textAlign:"center",fontWeight:700,fontSize:12,color:"#6ee7b7" }}>{d.dailyEntries.reduce((s,e)=>s+(e.testDriveActual||0),0)}</td>
                                              <td style={{ padding:"7px 6px",textAlign:"center",fontWeight:700,fontSize:12,color:"#c4b5fd" }}>{d.dailyEntries.reduce((s,e)=>s+(e.bookingActual||0),0)}</td>
                                              <td style={{ padding:"7px 6px",textAlign:"center",fontWeight:700,fontSize:12,color:"#c4b5fd" }}>
                                                {d.dailyEntries.length ? (d.dailyEntries[d.dailyEntries.length-1].bookingInHand ?? 0) : 0}
                                              </td>
                                              <td style={{ padding:"7px 6px",textAlign:"center",fontWeight:700,fontSize:12,color:"#fbbf24" }}>{d.dailyEntries.reduce((s,e)=>s+(e.retailMtdActivity||0),0)}</td>
                                              <td></td>
                                              <td style={{ padding:"7px 8px",textAlign:"center" }}>
                                                <span style={{ fontSize:10,color:"#94a3b8" }}>
                                                  {d.proofMedia.length>0&&`📸${d.proofMedia.length} `}{d.invoiceMedia.length>0&&`🧾${d.invoiceMedia.length}`}
                                                </span>
                                              </td>
                                            </tr>

                                            <tr style={{ background:"#fef9c3" }}>
                                              <td style={{ padding:"6px 10px",fontWeight:700,color:"#92400e",fontSize:11 }}>Avg Per {a.activityType||"Canopy"}</td>
                                              <td/><td/>
                                              {(()=>{
                                                const totalCanopy = d.dailyEntries.reduce((s,e)=>s+(e.setupCount||0),0);
                                                const totalPlanned = d.dailyEntries.reduce((s,e)=>s+(e.enquiryPlanned||0),0);
                                                const totalActual = d.dailyEntries.reduce((s,e)=>s+(e.enquiryActual||0),0);
                                                const totalWalkIn = d.dailyEntries.reduce((s,e)=>s+(e.walkIn||0),0);
                                                const totalHot = d.dailyEntries.reduce((s,e)=>s+(e.enquiryHot||0),0);
                                                const totalRevisedHot = d.dailyEntries.reduce((s,e)=>s+(e.revisedHot||0),0);
                                                const totalTdActual = d.dailyEntries.reduce((s,e)=>s+(e.testDriveActual||0),0);
                                                const totalBookToday = d.dailyEntries.reduce((s,e)=>s+(e.bookingActual||0),0);
                                                const totalRetail = d.dailyEntries.reduce((s,e)=>s+(e.retailMtdActivity||0),0);
                                                const avg=(v:number)=> totalCanopy>0 ? (Math.round((v/totalCanopy)*10)/10) : 0;
                                                const td=(v:number|string,c="#92400e")=>(<td style={{ padding:"6px",textAlign:"center",fontWeight:700,fontSize:11,color:c,background:"#fef9c3" }}>{v}</td>);
                                                return (<>
                                                  {td(avg(totalPlanned))}
                                                  {td(avg(totalActual))}
                                                  {td(avg(totalWalkIn))}
                                                  <td style={{ background:"#fef9c3" }}/>
                                                  <td style={{ background:"#fef9c3" }}/>
                                                  {td(avg(totalHot))}
                                                  {td(avg(totalRevisedHot))}
                                                  <td style={{ background:"#fef9c3" }}/>
                                                  {td(avg(totalTdActual))}
                                                  {td(avg(totalBookToday))}
                                                  <td style={{ background:"#fef9c3" }}/>
                                                  {td(avg(totalRetail))}
                                                  <td style={{ background:"#fef9c3" }}/>
                                                  <td style={{ background:"#fef9c3" }}/>
                                                </>);
                                              })()}
                                            </tr>
                                          </tfoot>
                                        </table>
                                      </div>
                                    )}
                                    <div style={{ padding:"7px 14px",fontSize:11,color:"#6b7280",background:"#f8fafc",borderTop:"1px solid #e2e8f0" }}>
                                      ℹ Green ≥90% · Yellow ≥60% · Red &lt;60% · Dim rows = no data yet
                                    </div>
                                  </div>
                                )}

                                {/* ══ CREDIT NOTE (CN) — always last, after all Post-Activity panels ══ */}
                                <div style={{ marginTop:14 }}>
                                  <CnPanel proposalId={selected.id} activityId={a.id} instance={instance}
                                    refreshKey={`${d.proofMedia.length}-${d.invoiceMedia.length}-${a.actualEndDate ?? ""}`} />
                                </div>
                                <div style={{ marginTop:10 }}>
                                  <CnAttachments activityId={a.id} instance={instance}
                                    refreshKey={`${d.proofMedia.length}-${d.invoiceMedia.length}`} />
                                </div>
                                <div style={{ marginTop:10 }}>
                                  <CnEmailHistory activityId={a.id} instance={instance}
                                    refreshKey={`${a.actualEndDate ?? ""}`} />
                                </div>

                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Summary footer */}
                <div style={{ background:"#0a2540",padding:"10px 16px",display:"flex",gap:20,flexWrap:"wrap" }}>
                  {(()=>{
                    const lt = isEditing ? editTotals : (showBudgetAddPanel ? liveBudgetTotals() : null);
                    const footerTotalBudget  = lt ? lt.totalBudget : selected.totalBudget;
                    const footerBgauss       = lt ? lt.totalBgauss : selected.activities.reduce((s,a)=>s+calcBgAmt(a.budget,a.additionalBudget,a.bgaussShare),0);
                    const footerCac          = lt ? lt.cac : (selected.totalRetailTarget>0 ? footerBgauss/selected.totalRetailTarget : 0);
                    const footerCpl          = lt ? lt.cpl : (selected.totalLeadTarget>0   ? footerBgauss/selected.totalLeadTarget   : 0);
                    const rows = [
                      {label:"Lead",         value: isEditing?Math.round(editTotals.totalLeadTarget):selected.totalLeadTarget},
                      {label:"Retail",       value: isEditing?Math.round(editTotals.totalRetailTarget):selected.totalRetailTarget},
                      {label:"Total budget", value: inr(footerTotalBudget), hi:true},
                      {label:"BGauss budget",value: inr(footerBgauss), blue:true},
                      {label:"CAC",          value: inr(footerCac), blue:true,
                        warn: footerCac > (selected.allowedCac ?? 4000) && selected.totalRetailTarget > 0},
                      {label:"CPL",          value: inr(footerCpl), blue:true},
                    ];
                    return rows.map(({label,value,hi,blue,warn})=>(
                      <div key={label}>
                        <div style={{ fontSize:9,color:"#64748b",textTransform:"uppercase",letterSpacing:"0.05em" }}>{label}</div>
                        <div style={{ fontSize:14,fontWeight:700,color:warn?"#fca5a5":hi?"#86efac":blue?"#93c5fd":"#e2e8f0",whiteSpace:"nowrap" }}>{value}</div>
                        {warn&&<div style={{ fontSize:8,color:"#fca5a5" }}>⚠ over limit</div>}
                      </div>
                    ));
                  })()}
                </div>
              </div>

              {/* CAC banner + Decision panel */}
              {(()=>{
                const _lt    = isEditing ? editTotals : (showBudgetAddPanel ? liveBudgetTotals() : null);
                const bgAmt  = _lt ? _lt.totalBgauss : selected.activities.reduce((s,a)=>s+calcBgAmt(a.budget,a.additionalBudget,a.bgaussShare),0);
                const retail = isEditing ? editTotals.totalRetailTarget : selected.totalRetailTarget;
                const liveCAC = retail>0?bgAmt/retail:0;
                const allowedCac=selected.allowedCac??4000;
                const cacExceedsLimit=liveCAC>allowedCac&&retail>0;
                // [BTL-2026-12-18] lock applies to the Checker (must forward); the Final Approver IS the deviation approver
                const cacLocked = cacExceedsLimit && !isFinalApprover;
                return (
                  <>
                    {cacExceedsLimit?(<div style={{ background:"#fef2f2",border:"1px solid #fecaca",borderLeft:"4px solid #ef4444",borderRadius:8,padding:"12px 16px",marginBottom:16,fontSize:13 }}><div style={{ fontWeight:700,color:"#991b1b",marginBottom:4,fontSize:14 }}>⚠ CAC Limit Exceeded — Deviation Approval Required</div><div style={{ color:"#7f1d1d" }}>Live CAC <strong>₹{Math.round(liveCAC).toLocaleString("en-IN")}</strong> exceeds allowed <strong>₹{allowedCac.toLocaleString("en-IN")}/vehicle</strong> for a <strong>{selected.type} dealer</strong>.</div><div style={{ color:"#991b1b",fontSize:12,marginTop:6,fontWeight:500 }}>{isFinalApprover?<>As Final Approver you can approve the deviation below with a reason.</>:<>🔒 Approve / Reject / Send back disabled. <strong>Forward</strong> for deviation approval.</>}</div></div>):selected.cacWarning?(<div style={{ background:"#fefce8",border:"1px solid #fde68a",borderLeft:"3px solid #f59e0b",borderRadius:8,padding:"10px 14px",marginBottom:16,fontSize:13,color:"#92400e" }}>⚠ {selected.cacWarning}</div>):null}
                    {isAdmin&&selected.status==="Pending"&&!isEditing&&(
                      <div style={{ background:"#fff",border:"1px solid #e2e8f0",borderRadius:10,padding:"20px",marginBottom:20 }}>
                        <p style={{ fontWeight:700,fontSize:14,color:"#0a2540",marginBottom:4 }}>Actions</p>
                        <p style={{ fontSize:12,color:"#64748b",marginBottom:16 }}>{isForwardOnly?"You are reviewing as Manager. Forward for final decision.":"You are the Final Approver. Review and decide."}</p>
                        {(!isFinalApprover||isDeputyFinal)&&(
                          <div style={{ marginBottom:20,paddingBottom:20,borderBottom:"1px solid #e2e8f0" }}>
                            <p style={{ fontSize:13,color:"#6b7280",margin:"0 0 10px" }}>Forward to <strong>Final Approver</strong>{cacExceedsLimit&&<span style={{ marginLeft:6,fontSize:12,color:"#ef4444",fontWeight:600 }}>← Required (CAC exceeds limit)</span>}:</p>
                            {selected.checkedByEmail&&<div style={{ background:"#f0fdf4",border:"1px solid #bbf7d0",borderRadius:6,padding:"8px 14px",fontSize:13,color:"#166534",marginBottom:10 }}>✓ Already forwarded by {selected.checkedByEmail}{selected.checkedAt&&` on ${fmtDate(selected.checkedAt)}`}</div>}
                            <div style={{ display:"flex",gap:10,flexWrap:"wrap" }}>
                              <button onClick={handleForward}
                                  disabled={forwardLoading||!!selected.checkedByEmail}
                                  title={selected.checkedByEmail?`Already forwarded by ${selected.checkedByEmail} — cannot forward again`:undefined}
                                  style={{ background:selected.checkedByEmail?"#6b7280":cacExceedsLimit?"#dc2626":"#1e3a5f",
                                    color:"#fff",border:"none",padding:"10px 22px",borderRadius:8,fontWeight:600,fontSize:14,
                                    cursor:(forwardLoading||!!selected.checkedByEmail)?"not-allowed":"pointer",
                                    opacity:(forwardLoading||!!selected.checkedByEmail)?0.6:1 }}>
                                  {selected.checkedByEmail
                                    ? "✓ Forwarded"
                                    : forwardLoading ? "Forwarding…"
                                    : cacExceedsLimit ? "📤 Forward for Deviation Approval (Required)"
                                    : "📤 Forward to Final Approver"}
                                </button>
                              <button style={{ background:"#dc2626",color:"#fff",border:"none",padding:"10px 22px",borderRadius:8,fontWeight:600,fontSize:14,cursor:"pointer" }} onClick={async()=>{ const reason=window.prompt("Reason for rejection (shown to Maker):"); if(!reason||!reason.trim()) return; try { setActionLoading(true); await decideProposal(selected.id,{status:"Rejected",approverNote:reason.trim(),approvedBy:account?.username??null},instance); setProposals(prev=>prev.map(p=>p.id===selected.id?{...p,status:"Rejected",approverNote:reason.trim()}:p)); setSelected(prev=>prev?{...prev,status:"Rejected",approverNote:reason.trim()}:null); showToast("Proposal rejected.",true); } catch { showToast("Rejection failed.",false); } finally { setActionLoading(false); } }}>✕ Reject Proposal</button>
                            </div>
                          </div>
                        )}
                        <div className="ap-sendback-row" style={{ marginBottom:isForwardOnly?0:16 }}>
                          <button className="ap-sendback-trigger" disabled={cacLocked} onClick={()=>setShowSendBack(v=>!v)}>↩ Send back for revision</button>
                        </div>
                        {showSendBack&&(<div className="ap-sendback-box"><p className="ap-sendback-label">Explain what needs to be revised:</p><textarea className="ap-note-input" rows={3} placeholder="e.g. Please increase target for Road Show…" value={sendBackNote} onChange={(e)=>setSendBackNote(e.target.value)}/><div className="ap-btn-row"><button className="ap-sendback-btn" disabled={actionLoading} onClick={handleSendBack}>{actionLoading?"Sending…":"↩ Send for revision"}</button><button className="ap-discard-btn" onClick={()=>{setShowSendBack(false);setSendBackNote("");}}>Cancel</button></div></div>)}
                        {isDeputyFinal&&!selected.checkedByEmail&&(
                          <div style={{ marginTop:16,background:"#f8fafc",border:"1px solid #e2e8f0",borderRadius:8,padding:"10px 14px",fontSize:12,color:"#64748b" }}>
                            ℹ️ Forward this proposal first — after that you can also give the final decision on behalf of the Final Approver.</div>
                        )}
                        {isFinalApprover&&(!isDeputyFinal||!!selected.checkedByEmail)&&(
                          <div style={{ marginTop:20,paddingTop:20,borderTop:"1px solid #e2e8f0" }}>
                            {isDeputyFinal&&<div style={{ background:"#eff6ff",border:"1px solid #bfdbfe",borderRadius:8,padding:"9px 14px",marginBottom:12,fontSize:12,color:"#1e40af",fontWeight:600 }}>
                              You are giving the final decision on behalf of the Final Approver (Durgesh Gupta). This is recorded in the approver note.</div>}
                            {cacExceedsLimit&&(
                              <label style={{ display:"flex",gap:10,alignItems:"flex-start",background:cacOverride?"#fff7ed":"#fef2f2",border:`1px solid ${cacOverride?"#fdba74":"#fecaca"}`,borderRadius:8,padding:"12px 14px",marginBottom:14,cursor:"pointer" }}>
                                <input type="checkbox" checked={cacOverride} onChange={(e)=>setCacOverride(e.target.checked)} style={{ width:17,height:17,marginTop:2,accentColor:"#ea580c",flexShrink:0 }}/>
                                <span style={{ fontSize:13,color:"#7c2d12" }}>
                                  <strong>Approve CAC deviation</strong> — live CAC ₹{Math.round(liveCAC).toLocaleString("en-IN")} is above the allowed ₹{allowedCac.toLocaleString("en-IN")}/vehicle.
                                  <span style={{ display:"block",fontSize:12,color:"#9a3412",marginTop:3 }}>Write the reason below (required, min 10 characters). It is saved with the decision as the approver note.</span>
                                </span>
                              </label>
                            )}
                            <p style={{ fontSize:13,color:"#6b7280",margin:"0 0 8px" }}>Final decision:</p>
                            <textarea className="ap-note-input" rows={3}
                              placeholder={cacExceedsLimit?"Reason for approving the CAC deviation (required)…":"Add a note for RSM (optional)…"}
                              value={note} onChange={(e)=>setNote(e.target.value)}
                              style={cacExceedsLimit&&cacOverride&&note.trim().length<10?{ borderColor:"#f97316" }:undefined}/>
                            <div className="ap-btn-row">
                              <button className="ap-approve-btn" disabled={actionLoading||(cacExceedsLimit&&(!cacOverride||note.trim().length<10))}
                                title={cacExceedsLimit&&!cacOverride?"Tick 'Approve CAC deviation' first":cacExceedsLimit&&note.trim().length<10?"Write the deviation reason (min 10 characters)":undefined}
                                onClick={()=>decide("Approved")}>{actionLoading?"Processing…":cacExceedsLimit?"✓  Approve with CAC deviation":"✓  Approve"}</button>
                              <button className="ap-reject-btn" disabled={actionLoading} onClick={()=>decide("Rejected")}>{actionLoading?"Processing…":"✕  Reject"}</button>
                            </div>
                          </div>
                        )}
                        {isForwardOnly&&(<div style={{ marginTop:16,background:"#f8fafc",border:"1px solid #e2e8f0",borderRadius:8,padding:"12px 16px",fontSize:12,color:"#64748b" }}><span style={{ fontSize:16,marginRight:6 }}>ℹ️</span>After forwarding, <strong>Final Approver</strong> will give the final decision.</div>)}
                      </div>
                    )}
                  </>
                );
              })()}

              {/* ══ BUDGET ADDITION PANEL — activates when dealer sent a request ══ */}
              {isAdmin&&selected.status==="Approved"&&dealerSentBack(selected)&&(
                <div style={{ background:"#fff",border:"2px solid #f59e0b",borderRadius:10,padding:"20px",marginBottom:20,boxShadow:"0 2px 12px rgba(245,158,11,0.12)" }}>
                  <div style={{ display:"flex",alignItems:"flex-start",justifyContent:"space-between",marginBottom:16,flexWrap:"wrap",gap:10 }}>
                    <div>
                      <div style={{ display:"flex",alignItems:"center",gap:8,marginBottom:4 }}>
                        <span style={{ background:"#f59e0b",color:"#fff",borderRadius:6,padding:"2px 10px",fontSize:11,fontWeight:700 }}>↩ DEALER BUDGET REQUEST</span>
                        {(selected as any).dealerSentBackAt&&<span style={{ fontSize:11,color:"#6b7280" }}>{fmtDate((selected as any).dealerSentBackAt)}</span>}
                      </div>
                      <p style={{ fontSize:14,fontWeight:700,color:"#0a2540",margin:0 }}>Additional Budget / Special Approval</p>
                      <p style={{ fontSize:12,color:"#6b7280",margin:"4px 0 0" }}>Dealer has requested additional budget. Fill amounts below then submit for re-approval.</p>
                    </div>
                    <button onClick={()=>{ setShowBudgetAddPanel(v=>!v); if(!showBudgetAddPanel) initBudgetAdd(selected); }}
                      style={{ background:showBudgetAddPanel?"#f1f5f9":"#f59e0b",color:showBudgetAddPanel?"#374151":"#fff",border:showBudgetAddPanel?"1px solid #e2e8f0":"none",padding:"9px 18px",borderRadius:8,fontWeight:600,fontSize:13,cursor:"pointer",whiteSpace:"nowrap" }}>
                      {showBudgetAddPanel?"▲ Collapse":"▼ Review & Fill Budget"}
                    </button>
                  </div>
                  {dealerSendBackNote(selected)&&(
                    <div style={{ background:"#fef9c3",border:"1px solid #fde68a",borderLeft:"4px solid #f59e0b",borderRadius:8,padding:"12px 16px",marginBottom:16,fontSize:13 }}>
                      <span style={{ fontWeight:700,color:"#92400e",fontSize:11,textTransform:"uppercase",letterSpacing:"0.04em",display:"block",marginBottom:4 }}>Dealer's Request</span>
                      <p style={{ margin:0,color:"#78350f",whiteSpace:"pre-wrap" }}>{dealerSendBackNote(selected)}</p>
                      {selected.dealerEmail&&<p style={{ margin:"6px 0 0",fontSize:11,color:"#92400e" }}>From: <a href={`mailto:${selected.dealerEmail}`} style={{ color:"#1e3a5f",fontWeight:600 }}>{selected.dealerEmail}</a></p>}
                    </div>
                  )}
                  {showBudgetAddPanel&&(
                    <div>
                      <p style={{ fontSize:12,fontWeight:700,color:"#374151",margin:"0 0 10px",textTransform:"uppercase",letterSpacing:"0.04em" }}>Additional Budget per Activity</p>
                      <div style={{ display:"flex",flexDirection:"column",gap:8,marginBottom:16 }}>
                        {selected.activities.map((a,i)=>{
                          const currentAdd=a.additionalBudget??0;
                          const newAdd=num(budgetAddAmounts[a.id]??"0");
                          const diff=newAdd-currentAdd;
                          return (
                            <div key={a.id} style={{ display:"flex",alignItems:"center",gap:14,background:"#f8fafc",border:"1px solid #e2e8f0",borderRadius:8,padding:"12px 16px",flexWrap:"wrap" }}>
                              <div style={{ flex:1,minWidth:160 }}>
                                <div style={{ display:"flex",alignItems:"center",gap:6 }}>
                                  <span style={{ fontWeight:700,color:"#0a2540",fontSize:13 }}>{String.fromCharCode(65+i)}) {a.activityType}</span>
                                  {a.category&&<span style={{ fontSize:10,fontWeight:700,padding:"1px 6px",borderRadius:3,background:a.category==="ATL"?"#eff6ff":"#f0fdf4",color:a.category==="ATL"?"#1e40af":"#166534" }}>{a.category}</span>}
                                </div>
                                <div style={{ fontSize:11,color:"#6b7280",marginTop:2 }}>Base: {inr(a.budget)}{currentAdd>0&&<span style={{ color:"#92400e",marginLeft:8 }}>+ Current add: {inr(currentAdd)}</span>}</div>
                              </div>
                              <div style={{ display:"flex",flexDirection:"column",gap:3,alignItems:"flex-end" }}>
                                <label style={{ fontSize:10,color:"#6b7280",fontWeight:600,textTransform:"uppercase",letterSpacing:"0.04em" }}>Additional Budget (₹)</label>
                                <input type="number" min={0} step={1000}
                                  style={{ width:120,textAlign:"right",border:"2px solid #f59e0b",borderRadius:7,padding:"7px 10px",fontSize:14,fontWeight:700,outline:"none",color:"#92400e",background:"#fffbeb" }}
                                  value={budgetAddAmounts[a.id]??"0"}
                                  onChange={(e)=>setBudgetAddAmounts(prev=>({...prev,[a.id]:e.target.value}))}/>
                              </div>
                              <div style={{ display:"flex",flexDirection:"column",gap:3,alignItems:"flex-end",minWidth:120 }}>
                                <span style={{ fontSize:10,color:"#6b7280",fontWeight:600,textTransform:"uppercase",letterSpacing:"0.04em" }}>New Total</span>
                                <span style={{ fontSize:14,fontWeight:700,color:"#0a2540",whiteSpace:"nowrap" }}>{inr(a.budget+newAdd)}</span>
                                {diff>0&&<span style={{ fontSize:11,color:"#16a34a",fontWeight:600 }}>+{inr(diff)} added</span>}
                                {diff<0&&<span style={{ fontSize:11,color:"#dc2626",fontWeight:600 }}>{inr(diff)} reduced</span>}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      {(()=>{
                        const totalNewAdd=selected.activities.reduce((s,a)=>s+num(budgetAddAmounts[a.id]??"0"),0);
                        const totalNewBudget=selected.activities.reduce((s,a)=>s+a.budget+num(budgetAddAmounts[a.id]??"0"),0);
                        const totalOldAdd=selected.activities.reduce((s,a)=>s+(a.additionalBudget??0),0);
                        const netNew=totalNewAdd-totalOldAdd;
                        return (
                          <div style={{ background:"#0a2540",borderRadius:8,padding:"12px 16px",display:"flex",gap:24,flexWrap:"wrap",marginBottom:16 }}>
                            {[{label:"Old Budget",val:inr(selected.totalBudget),c:"#e2e8f0"},{label:"Additional",val:`+${inr(totalNewAdd)}`,c:totalNewAdd>0?"#fbbf24":"#e2e8f0"},{label:"New Total Budget",val:inr(totalNewBudget),c:"#86efac"},...(netNew!==0?[{label:"Net Change",val:`${netNew>0?"+":""}${inr(netNew)}`,c:netNew>0?"#fbbf24":"#fca5a5"}]:[])].map(({label,val,c})=>(
                              <div key={label}><div style={{ fontSize:9,color:"#64748b",textTransform:"uppercase",letterSpacing:"0.05em" }}>{label}</div><div style={{ fontSize:14,fontWeight:700,color:c,whiteSpace:"nowrap" }}>{val}</div></div>
                            ))}
                          </div>
                        );
                      })()}
                      <div style={{ marginBottom:16 }}>
                        <label style={{ fontSize:12,fontWeight:700,color:"#374151",display:"block",marginBottom:4 }}>📝 Note to Final Approver (optional)</label>
                        <textarea rows={2} placeholder="Explain why this additional budget is justified…" style={{ width:"100%",border:"1px solid #d1d5db",borderRadius:7,padding:"8px 10px",fontSize:13,resize:"vertical",outline:"none",boxSizing:"border-box" as const }} value={budgetAddNote} onChange={(e)=>setBudgetAddNote(e.target.value)}/>
                      </div>
                      <div style={{ display:"flex",gap:10,alignItems:"center",flexWrap:"wrap" }}>
                        <button onClick={handleBudgetAddSubmit} disabled={budgetAddLoading} style={{ background:budgetAddLoading?"#9ca3af":"#f59e0b",color:"#fff",border:"none",padding:"11px 24px",borderRadius:8,fontWeight:700,fontSize:14,cursor:budgetAddLoading?"not-allowed":"pointer",opacity:budgetAddLoading?0.8:1 }}>{budgetAddLoading?"Submitting…":"📤 Save & Submit for Re-Approval"}</button>
                        <button onClick={()=>{setShowBudgetAddPanel(false);initBudgetAdd(selected);}} style={{ background:"#f1f5f9",color:"#374151",border:"1px solid #e2e8f0",padding:"11px 20px",borderRadius:8,fontWeight:500,fontSize:14,cursor:"pointer" }}>Cancel</button>
                        <span style={{ fontSize:11,color:"#6b7280" }}>Will be forwarded to Final Approver. Dealer notified after approval.</span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Notify Dealer — ONE-TIME. After sending, only the status is shown. */}
              {isAdmin&&selected.status==="Approved"&&(
                <div style={{ background:"#fff",border:"1px solid #e2e8f0",borderRadius:10,padding:"20px",marginBottom:20 }}>
                  <p style={{ fontWeight:700,fontSize:14,color:"#0a2540",marginBottom:8 }}>Notify Dealer</p>
                  {selected.dealerNotified ? (
                    <div style={{ background:"#f0fdf4",border:"1px solid #bbf7d0",borderRadius:6,padding:"8px 14px",fontSize:13,color:"#166534" }}>
                      ✓ Dealer notified{selected.dealerEmail&&<span style={{ color:"#6b7280" }}> ({selected.dealerEmail})</span>}
                    </div>
                  ) : !showNotifyDealer ? (
                    <button onClick={async()=>{
                      setShowNotifyDealer(true);
                      if(selected.dealerEmail){
                        setDealerEmailMode("dealer"); setDealerEmailInput(selected.dealerEmail);
                      } else {
                        setDealerEmailMode("custom"); setDealerEmailInput("");
                        setDealerEmailFetching(true);
                        try {
                          const dealers = await fetchDealerUsers(instance);
                          const match = dealers.find(d =>
                            d.dealerName?.trim().toLowerCase() === selected.dealerName?.trim().toLowerCase()
                            || d.dealerCode === (selected as any).dealerCode
                          );
                          if (match?.email) { setDealerEmailInput(match.email); setDealerEmailMode("dealer"); }
                        } catch {} finally { setDealerEmailFetching(false); }
                      }
                    }} style={{ background:"#0a2540",color:"#fff",border:"none",padding:"10px 22px",borderRadius:8,fontWeight:600,fontSize:14,cursor:"pointer" }}
                      title="Send activity details to dealer">📧 Notify Dealer</button>
                  ) : (
                    <div style={{ background:"#f8fafc",border:"1px solid #e2e8f0",borderRadius:8,padding:16 }}>
                      {(() => {
                        const team = getTeamEmailsFor(selected);
                        const names = [
                          team.rsmEmail && `RSM (${selected.rsmName})`,
                          team.tsmEmail && `TSM (${(selected as any).tsmName})`,
                          team.commandoEmail && `Commando (${selected.commandoName})`,
                        ].filter(Boolean);
                        return names.length > 0 ? (
                          <div style={{ fontSize:11,color:"#6b7280",marginBottom:12,background:"#f5f3ff",border:"1px solid #ddd6fe",borderRadius:6,padding:"6px 10px" }}>
                            Will also cc: {names.join(", ")}
                          </div>
                        ) : (
                          <div style={{ fontSize:11,color:"#92400e",marginBottom:12,background:"#fffbeb",border:"1px solid #fde68a",borderRadius:6,padding:"6px 10px" }}>
                            No RSM/TSM/Commando email found in Dealer Mapping for this dealer — only the dealer will be notified.
                          </div>
                        );
                      })()}
                      <div style={{ display:"flex",flexDirection:"column",gap:8,marginBottom:14 }}>
                        {selected.dealerEmail&&(<label style={{ display:"flex",alignItems:"center",gap:10,padding:"10px 12px",background:dealerEmailMode==="dealer"?"#eff6ff":"#fff",border:`1px solid ${dealerEmailMode==="dealer"?"#3b82f6":"#e2e8f0"}`,borderRadius:8,cursor:"pointer",fontSize:13 }}><input type="radio" name="emailMode" value="dealer" checked={dealerEmailMode==="dealer"} onChange={()=>{setDealerEmailMode("dealer");setDealerEmailInput(selected.dealerEmail??"");}}/><div><span style={{ fontWeight:600,color:"#0a2540" }}>Dealer (on file)</span> <span style={{ color:"#6b7280",fontSize:12 }}>{selected.dealerEmail}</span></div></label>)}
                        <label style={{ display:"flex",alignItems:"center",gap:10,padding:"10px 12px",background:dealerEmailMode==="custom"?"#eff6ff":"#fff",border:`1px solid ${dealerEmailMode==="custom"?"#3b82f6":"#e2e8f0"}`,borderRadius:8,cursor:"pointer",fontSize:13 }}><input type="radio" name="emailMode" value="custom" checked={dealerEmailMode==="custom"} onChange={()=>{setDealerEmailMode("custom");setDealerEmailInput("");}}/><span style={{ fontWeight:600,color:"#0a2540" }}>Enter email manually</span></label>
                      </div>
                      {dealerEmailFetching&&<div style={{ fontSize:12,color:"#2563eb",padding:"6px 0",marginBottom:6 }}>⏳ Looking up dealer email…</div>}
                      <input type="email" value={dealerEmailInput} onChange={(e)=>setDealerEmailInput(e.target.value)} placeholder="recipient@example.com"
                        style={{ width:"100%",padding:"9px 12px",borderRadius:7,border:`1px solid ${dealerEmailInput?"#16a34a":"#d1d5db"}`,fontSize:13,boxSizing:"border-box" as const,marginBottom:14 }}/>
                      <div style={{ display:"flex",gap:10 }}>
                        <button onClick={handleNotifyDealer} disabled={notifyLoading||!dealerEmailInput.trim()}
                          style={{ background:"#0a2540",color:"#fff",border:"none",padding:"10px 22px",borderRadius:8,fontWeight:600,fontSize:14,cursor:notifyLoading||!dealerEmailInput.trim()?"not-allowed":"pointer",opacity:notifyLoading||!dealerEmailInput.trim()?0.6:1 }}>
                          {notifyLoading?"Sending…":"📧 Send to Dealer"}</button>
                        <button onClick={()=>setShowNotifyDealer(false)} disabled={notifyLoading} style={{ background:"#f1f5f9",color:"#374151",border:"1px solid #e2e8f0",padding:"10px 20px",borderRadius:8,fontWeight:500,fontSize:14,cursor:"pointer" }}>Cancel</button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* RSM / Admin finalised banners */}
              {!isAdmin&&selected.status!=="Pending"&&(
                <div style={{ background:selected.status==="Approved"?"#f0fdf4":selected.status==="Rejected"?"#fef2f2":"#fef9c3",border:`1px solid ${selected.status==="Approved"?"#bbf7d0":selected.status==="Rejected"?"#fecaca":"#fde68a"}`,borderLeft:`4px solid ${selected.status==="Approved"?"#16a34a":selected.status==="Rejected"?"#dc2626":"#f59e0b"}`,borderRadius:10,padding:"16px 20px" }}>
                  <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:4 }}><strong style={{ fontSize:14,color:selected.status==="Approved"?"#166634":selected.status==="Rejected"?"#991b1b":"#92400e" }}>{selected.status==="NeedsRevision"?"Revision requested":selected.status}</strong>{selected.decidedAt&&<span style={{ fontSize:12,color:"#6b7280" }}>{fmtDate(selected.decidedAt)}{selected.approvedBy&&` · ${selected.approvedBy}`}</span>}</div>
                  {selected.approverNote&&<p style={{ margin:"4px 0 0",fontSize:13,color:"#374151" }}>{selected.approverNote}</p>}
                  {selected.status==="NeedsRevision"&&<button onClick={()=>navigate(`/rsm-form?edit=${selected.id}`)} style={{ marginTop:12,background:"#f59e0b",color:"#fff",border:"none",borderRadius:7,padding:"8px 18px",fontSize:13,fontWeight:600,cursor:"pointer" }}>✏ Edit &amp; resubmit →</button>}
                </div>
              )}
              {isAdmin&&(selected.status==="Approved"||selected.status==="Rejected")&&(
                <div style={{ background:selected.status==="Approved"?"#f0fdf4":"#fef2f2",border:`1px solid ${selected.status==="Approved"?"#bbf7d0":"#fecaca"}`,borderLeft:`4px solid ${selected.status==="Approved"?"#16a34a":"#dc2626"}`,borderRadius:10,padding:"14px 18px" }}>
                  <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between" }}><strong style={{ fontSize:14,color:selected.status==="Approved"?"#166634":"#991b1b" }}>{selected.status}</strong>{selected.decidedAt&&<span style={{ fontSize:12,color:"#6b7280" }}>{fmtDate(selected.decidedAt)}{selected.approvedBy&&` · ${selected.approvedBy}`}</span>}</div>
                  {selected.approverNote&&<p style={{ margin:"4px 0 0",fontSize:13,color:"#374151" }}>{selected.approverNote}</p>}
                </div>
              )}

            </div>
          </div>

          {/* Sticky save footer */}
          {isAdmin&&isEditing&&(
            <div style={{ background:"#fff",borderTop:"2px solid #e2e8f0",padding:"12px 24px",flexShrink:0,display:"flex",justifyContent:"flex-end",alignItems:"center",gap:12 }}>
              <span style={{ fontSize:12,color:"#f59e0b",fontWeight:600 }}>⚠ Unsaved changes</span>
              <button onClick={()=>{ setEditData(toEditable(selected)); setIsEditing(false); }} style={{ background:"#f1f5f9",color:"#374151",border:"1px solid #e2e8f0",borderRadius:7,padding:"9px 20px",fontWeight:500,fontSize:14,cursor:"pointer" }}>Discard</button>
              <button onClick={saveEdits} disabled={saveLoading} style={{ background:"#0a2540",color:"#fff",border:"none",borderRadius:7,padding:"9px 24px",fontWeight:600,fontSize:14,cursor:saveLoading?"not-allowed":"pointer",opacity:saveLoading?0.7:1 }}>{saveLoading?"Saving…":"💾 Save changes"}</button>
            </div>
          )}
        </div>
      )}

      {missingPopup&&<MissingInfoModal items={missingPopup} saving={actualsLoading} onBack={()=>setMissingPopup(null)}
        onSave={async()=>{ await saveActuals({ skipCheck:true }); setMissingPopup(null); }}/>}
      {toast&&(<div className={`ap-toast ${toast.ok?"ap-toast-ok":"ap-toast-err"}`}>{toast.ok?"✓":"✕"}&nbsp;{toast.msg}</div>)}
    </div>
  );
}

function StatCard({ label, value, color, onClick, active }: {
  label:string; value:string|number; color:string; onClick?:()=>void; active?:boolean;
}) {
  return (
    <div className={`ap-stat${onClick?" ap-stat--clickable":""}${active?" ap-stat--active":""}`}
      onClick={onClick} style={{ cursor:onClick?"pointer":"default" }}>
      <span className={`ap-stat-val ap-${color}`}>{value}</span>
      <span className="ap-stat-lbl">{label}</span>
      {active&&<span className="ap-stat-active-dot"/>}
    </div>
  );
}