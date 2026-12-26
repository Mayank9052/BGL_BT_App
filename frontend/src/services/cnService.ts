// src/services/cnService.ts
// CN (Credit Note) workflow API. Works for Azure (staff) and local (Dealer / RSM / TSM / Commando) logins.
// [2026-11-16] Accounts actions (CN Pending / Reject / Revise / Cleared), email history, attachments.
import type { IPublicClientApplication } from "@azure/msal-browser";
import { apiRequest } from "../authConfig";
import { getDealerToken } from "./dealerAuthService";

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");

export type CnStatus =
  | "NotStarted" | "SentForRsmApproval" | "RsmApproved" | "RsmRejected" | "SentToAccounts" | "CnProcessed"
  | "CnPending" | "CnCleared" | "AccountsRejected" | "AccountsRevision";

export interface CnReportRow {
  proposalId: string; activityId: string; tokenNumber: string;
  dealerName: string; state: string; month: string; year: string; rsmName: string;
  activityName: string; category: string | null;
  approvedLeads: number; approvedRetail: number; approvedBudget: number; approvedCpl: number; approvedCac: number;
  actualLeads: number; actualRetail: number; actualBudget: number | null; actualCpl: number | null; actualCac: number | null;
  leadsAchievementPct: number; retailAchievementPct: number;
  leadsSource: string; retailSource: string;
  photoCount: number; vendorInvoiceCount: number; hasFinalInvoice: boolean;
  cnStatus: CnStatus; cnNumber: string | null;
  enteredActualBudget?: number | null;   // [BTL-2026-12-12] post-activity "Actual Budget"
}

export interface CnActivityState {
  activityId: string; proposalId: string;
  report: CnReportRow;
  cnStatus: CnStatus;
  approvedBgaussAmount: number;
  invoiceLimit?: number;               // [BTL-2026-12-22] max(approved BGauss, actual budget entered)
  enteredActualBudget?: number | null;
  rsmEmails: string[]; accountsEmails: string[];
  cnRequestedAt: string | null; cnRequestedByEmail: string | null;
  cnRsmDecidedAt: string | null; cnRsmDecidedByEmail: string | null; cnRsmDecisionNote: string | null;
  cnFinalInvoiceUrl: string | null; cnFinalInvoiceFileName: string | null; cnFinalInvoiceAt: string | null;
  cnInvoiceAmount: number | null;
  cnSentToAccountsAt: string | null; cnSentToAccountsByEmail: string | null;
  cnProcessedAt: string | null; cnNumber: string | null;
  // NEW
  cnAccountsNote: string | null; cnAccountsActionAt: string | null; cnAccountsActionByEmail: string | null;
  cnClearedAt: string | null;
  isChecker: boolean;
  canSendToRsm: boolean; sendToRsmBlockers: string[];
  canRsmDecide: boolean; rsmDecideOnBehalf: boolean;
  canUploadFinalInvoice: boolean; canSendToAccounts: boolean; canMarkProcessed: boolean;
  canAccountsAct: boolean; canClear: boolean;   // NEW
}

export interface CnActionResult {
  cn: CnActivityState;
  mailSent: boolean;
  mailMessage: string | null;
}

export interface CnEmailLogEntry {
  id: string; action: string; subject: string; toEmails: string; ccEmails: string;
  bodyHtml: string; attachmentNames: string | null; success: boolean; error: string | null;
  sentBy: string; sentAt: string;
}
export interface CnAttachment {
  id: string; url: string; name: string; type: string | null;
  capturedAt: string | null; latitude: number | null; longitude: number | null;
}
export interface CnAttachmentsResult {
  photoCount: number;
  photos: CnAttachment[];
  videos: CnAttachment[];
  vendorInvoices: CnAttachment[];
  finalInvoice: { url: string; name: string | null; amount: number | null; at: string | null } | null;
}

export type AccountsAction = "pending" | "reject" | "revise" | "cleared";
export type MsalLike = IPublicClientApplication | null | undefined;

async function authHeader(instance?: MsalLike): Promise<string> {
  if (instance) {
    const account = instance.getActiveAccount() ?? instance.getAllAccounts()[0];
    if (account) {
      const r = await instance.acquireTokenSilent({ ...apiRequest, account });
      return `Bearer ${r.accessToken}`;
    }
  }
  const t = getDealerToken();
  if (t) return `Bearer ${t}`;
  throw new Error("Not signed in — please log in again.");
}

async function errText(r: Response): Promise<string> {
  const t = await r.text();
  try { const j = JSON.parse(t); return j.message || t || `HTTP ${r.status}`; }
  catch { return t || `HTTP ${r.status}`; }
}

export async function call<T>(path: string, method: "GET" | "POST" | "PUT", body: unknown, instance?: MsalLike): Promise<T> {
  const auth = await authHeader(instance);
  const resp = await fetch(`${API_BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: auth },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!resp.ok) throw new Error(await errText(resp));
  return resp.json() as Promise<T>;
}

export const fetchCnForProposal = (proposalId: string, instance?: MsalLike) =>
  call<CnActivityState[]>(`/api/cn/proposals/${proposalId}`, "GET", undefined, instance);

export const cnSendToRsm = (activityId: string, instance?: MsalLike) =>
  call<CnActionResult>(`/api/cn/activities/${activityId}/send-to-rsm`, "POST", {}, instance);

export const cnRsmDecision = (activityId: string, approved: boolean, note: string, instance?: MsalLike) =>
  call<CnActionResult>(`/api/cn/activities/${activityId}/rsm-decision`, "POST", { approved, note }, instance);

export const cnSendToAccounts = (activityId: string, instance?: MsalLike) =>
  call<CnActionResult>(`/api/cn/activities/${activityId}/send-to-accounts`, "POST", {}, instance);

export const cnMarkProcessed = (activityId: string, cnNumber: string, instance?: MsalLike) =>
  call<CnActionResult>(`/api/cn/activities/${activityId}/mark-processed`, "POST", { cnNumber }, instance);

// NEW
export const cnAccountsAction = (activityId: string, action: AccountsAction, note: string, instance?: MsalLike) =>
  call<CnActionResult>(`/api/cn/activities/${activityId}/accounts-action`, "POST", { action, note }, instance);

export const fetchCnEmails = (activityId: string, instance?: MsalLike) =>
  call<CnEmailLogEntry[]>(`/api/cn/activities/${activityId}/emails`, "GET", undefined, instance);

export const fetchCnAttachments = (activityId: string, instance?: MsalLike) =>
  call<CnAttachmentsResult>(`/api/cn/activities/${activityId}/attachments`, "GET", undefined, instance);

export async function cnUploadFinalInvoice(
  activityId: string, file: File, amount: number, instance?: MsalLike,
): Promise<CnActionResult> {
  const auth = await authHeader(instance);
  const fd = new FormData();
  fd.append("file", file);
  const up = await fetch(`${API_BASE}/api/media/upload`, { method: "POST", headers: { Authorization: auth }, body: fd });
  if (!up.ok) throw new Error(await errText(up));
  const d = await up.json();
  return call<CnActionResult>(`/api/cn/activities/${activityId}/final-invoice`, "POST", {
    fileUrl: d.url || d.fileUrl,
    fileName: d.fileName || file.name,
    fileType: d.fileType || file.type,
    amount,
  }, instance);
}

export function fetchCnReport(
  filters: { month?: string; year?: string; status?: string; dealer?: string },
  instance?: MsalLike,
) {
  const q = new URLSearchParams();
  Object.entries(filters).forEach(([k, v]) => { if (v && v !== "All") q.set(k, v); });
  return call<CnReportRow[]>(`/api/cn/report${q.toString() ? `?${q}` : ""}`, "GET", undefined, instance);
}

export const resolveMediaUrl = (url: string | null | undefined) => {
  if (!url) return "";
  if (/^https?:\/\//i.test(url)) return url;
  return `${API_BASE}${url.startsWith("/") ? url : `/${url}`}`;
};

export const CN_STATUS_META: Record<CnStatus, { label: string; bg: string; color: string }> = {
  NotStarted:         { label: "Not started",            bg: "#f1f5f9", color: "#475569" },
  SentForRsmApproval: { label: "Awaiting RSM approval",  bg: "#fef3c7", color: "#92400e" },
  RsmApproved:        { label: "RSM approved",           bg: "#dbeafe", color: "#1e40af" },
  RsmRejected:        { label: "Rejected by RSM",        bg: "#fee2e2", color: "#991b1b" },
  SentToAccounts:     { label: "With Accounts",          bg: "#ede9fe", color: "#5b21b6" },
  CnProcessed:        { label: "CN processed",           bg: "#dcfce7", color: "#166534" },
  // NEW
  CnPending:          { label: "CN Pending",             bg: "#fef3c7", color: "#b45309" },
  CnCleared:          { label: "CN Cleared",             bg: "#d1fae5", color: "#065f46" },
  AccountsRejected:   { label: "Rejected by Accounts",   bg: "#fee2e2", color: "#991b1b" },
  AccountsRevision:   { label: "Revision (Accounts)",    bg: "#ffedd5", color: "#9a3412" },
};
