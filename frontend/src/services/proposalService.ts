// src/services/proposalService.ts
import { IPublicClientApplication, InteractionRequiredAuthError } from "@azure/msal-browser";
import { apiRequest, graphMailRequest, API_BASE_URL } from "../authConfig";
import { getDealerToken } from "./dealerAuthService";

/* ── Types ────────────────────────────────────────────────────────────────── */
export interface ActivityMediaResponse {
  id:          string;
  fileUrl:     string;
  fileName:    string;
  fileType:    string;
  capturedAt?: string | null;   // ISO timestamp of when photo was taken
  latitude?:   number | null;   // GPS latitude
  longitude?:  number | null;   // GPS longitude
}

export interface ActivityResponse {
  id:               string;
  activityType:     string;
  category:         string | null;
  subcategory:      string | null;
  qty:              number;
  salesPercent:     number | null;
  leadTarget:       number;
  retailTarget:     number;
  startDate:        string | null;
  endDate:          string | null;
  budget:           number;
  additionalBudget: number;
  bgaussShare:      number;
  vendorId:         number | null;
  remarks:          string | null;
  actualStartDate:  string | null;
  actualEndDate:    string | null;
  mediaFileUrl:     string | null;
  mediaFileName:    string | null;
  mediaFileType:    string | null;
  mediaFiles:       ActivityMediaResponse[];
}

export interface ProposalResponse {
  id:                     string;
  state:                  string;
  location:               string;
  type:                   string;
  dealerName:             string;
  vendorId:               number | null;
  vendorName:             string | null;
  rsmName:                string;
  tsmName:                string;
  commandoName:           string | null;
  month:                  string;
  year:                   string;
  eligibility:            string;
  remarks:                string | null;
  totalBudget:            number;
  totalLeadTarget:        number;
  totalRetailTarget:      number;
  cac:                    number;
  cpl:                    number;
  allowedCac:             number;
  cacWarning:             string | null;
  submittedBy:            string;
  submittedByDisplayName: string | null;
  createdAt:              string;
  status:                 "Pending" | "Approved" | "Rejected" | "NeedsRevision";
  approverNote:           string | null;
  approvedBy:             string | null;
  decidedAt:              string | null;
  tokenNumber:            string | null;
  checkedByEmail:         string | null;
  checkedAt:              string | null;
  dealerNotified:         boolean;
  dealerEmail:            string | null;
  teamNotified:           boolean;
  teamNotifiedAt?:        string;
  activities:             ActivityResponse[];
}

export interface DealerSendBackPayload {
  dealerEmail: string;
  requestNote: string;
}

interface ActivityPayload {
  activityType:     string;
  category:         string | null;
  subcategory:      string | null;
  qty:              number;
  salesPercent:     number | null;
  leadTarget:       number;
  retailTarget:     number;
  startDate:        string;
  endDate:          string;
  budget:           number;
  additionalBudget: number;
  bgaussShare:      number;
  vendorId:         number | null;
  remarks?:         string;
  mediaFiles?: Array<{ fileUrl: string; fileName: string; fileType: string }>;
}

interface ProposalPayload {
  state:              string;
  location:           string;
  type:               string;
  dealerName:         string;
  vendorId:           number | null;
  vendorName:         string | null;
  rsmName:            string;
  tsmName:            string;
  commandoName:       string | null;
  month:              string;
  year:               string;
  eligibility:        string;
  remarks:            string;
  submittedBy:        string | null;
  docNumber:          string;
  activities:         ActivityPayload[];
  totalBudget:        number;
  totalLeadTarget:    number;
  totalRetailTarget:  number;
  cac:                number;
  cpl:                number;
}

export interface UpdateProposalPayload {
  dealerName:         string;
  vendorId:           number | null;
  vendorName:         string | null;
  location:           string;
  state:              string;
  type:               string;
  rsmName:            string;
  tsmName:            string;
  commandoName:       string | null;
  month:              string;
  eligibility:        string;
  remarks:            string;
  activities:         ActivityPayload[];
  totalBudget:        number;
  totalLeadTarget:    number;
  totalRetailTarget:  number;
  cac:                number;
  cpl:                number;
}

export interface DecidePayload {
  status:       "Approved" | "Rejected";
  approverNote: string | null;
  approvedBy:   string | null;
}

export interface SendBackPayload {
  note:       string | null;
  sentBackBy: string | null;
}

export interface ActivityActualsPayload {
  activityId:      string;
  actualStartDate: string | null;
  actualEndDate:   string | null;
  mediaFileUrl:    string | null;
  mediaFileName:   string | null;
  mediaFileType:   string | null;
  dailyData:       string | null;
}

/* ── Token helpers ────────────────────────────────────────────────────────── */
async function getAccessToken(instance: IPublicClientApplication): Promise<string> {
  const account = instance.getActiveAccount() ?? instance.getAllAccounts()[0];
  if (account) {
    const result = await instance.acquireTokenSilent({ ...apiRequest, account });
    return result.accessToken;
  }
  try {
    const raw = localStorage.getItem("bgauss_dealer_user");
    if (raw) { const d = JSON.parse(raw); if (d?.token) return d.token as string; }
  } catch {}
  throw new Error("Not signed in.");
}

async function getGraphToken(instance: IPublicClientApplication): Promise<string> {
  const account = instance.getActiveAccount() ?? instance.getAllAccounts()[0];
  if (!account) return "";
  try {
    const result = await instance.acquireTokenSilent({ ...graphMailRequest, account });
    return result.accessToken;
  } catch (err) {
    if (err instanceof InteractionRequiredAuthError) {
      const result = await instance.acquireTokenPopup({ ...graphMailRequest, account });
      return result.accessToken;
    }
    return "";
  }
}

/**
 * Exposed wrapper around getGraphToken so callers doing bulk operations
 * (e.g. notifying 100+ dealers) can acquire the Graph token ONCE up front
 * and reuse it for every request in the batch, instead of calling
 * acquireTokenSilent() once per item. Re-acquiring per item routinely
 * throttles against Azure AD's token endpoint on large batches, and
 * getGraphToken() silently returns "" on any non-interaction-required
 * failure — so those throttled calls fail invisibly downstream at Graph
 * with "No Graph token." instead of surfacing a clear error here.
 */
export async function getGraphTokenForBulk(instance: IPublicClientApplication): Promise<string> {
  return getGraphToken(instance);
}

/* ── API calls ────────────────────────────────────────────────────────────── */

export async function submitProposal(
  payload: ProposalPayload,
  instance: IPublicClientApplication,
): Promise<ProposalResponse> {
  const [apiToken, graphToken] = await Promise.all([
    getAccessToken(instance),
    getGraphToken(instance),
  ]);
  const res = await fetch(`${API_BASE_URL}/api/proposals`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization:  `Bearer ${apiToken}`,
      "X-Graph-Token": graphToken,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await res.text().catch(() => "") || `Failed (${res.status})`);
  return res.json();
}

export async function updateProposal(
  id: string,
  payload: UpdateProposalPayload,
  instance: IPublicClientApplication,
): Promise<ProposalResponse> {
  const [apiToken, graphToken] = await Promise.all([
    getAccessToken(instance),
    getGraphToken(instance),
  ]);
  const res = await fetch(`${API_BASE_URL}/api/proposals/${id}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization:  `Bearer ${apiToken}`,
      "X-Graph-Token": graphToken,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await res.text().catch(() => "") || `Failed (${res.status})`);
  return res.json();
}

export async function fetchProposalById(
  id: string,
  instance: IPublicClientApplication,
): Promise<ProposalResponse> {
  const token = await getAccessToken(instance);
  const res = await fetch(`${API_BASE_URL}/api/proposals/${id}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Failed to load proposal (${res.status})`);
  return res.json();
}

export async function fetchMyProposals(
  instance: IPublicClientApplication,
): Promise<ProposalResponse[]> {
  const token = await getAccessToken(instance);
  const res = await fetch(`${API_BASE_URL}/api/proposals/mine`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Failed to load your proposals (${res.status})`);
  return res.json();
}

export async function dealerSendBack(
  id: string,
  payload: DealerSendBackPayload,
): Promise<ProposalResponse> {
  const token = getDealerToken();
  if (!token) throw new Error("Not signed in as a dealer.");
  const res = await fetch(`${API_BASE_URL}/api/proposals/${id}/dealer-sendback`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await res.text().catch(() => "") || `Failed (${res.status})`);
  return res.json();
}

export async function fetchProposals(
  instance: IPublicClientApplication,
): Promise<ProposalResponse[]> {
  const token = await getAccessToken(instance);
  const res = await fetch(`${API_BASE_URL}/api/proposals`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Failed to load proposals (${res.status})`);
  return res.json();
}

export async function fetchProposalsByDealer(
  dealerName: string,
  instance: IPublicClientApplication,
): Promise<ProposalResponse[]> {
  const token = await getAccessToken(instance);
  const res = await fetch(
    `${API_BASE_URL}/api/proposals/by-dealer?name=${encodeURIComponent(dealerName)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) throw new Error(`Failed to load dealer history (${res.status})`);
  return res.json();
}

export async function fetchActivityTypesUsed(
  dealerName: string,
  month: string,
  instance: IPublicClientApplication,
): Promise<string[]> {
  const token = await getAccessToken(instance);
  const res = await fetch(
    `${API_BASE_URL}/api/proposals/activity-types-used` +
    `?dealerName=${encodeURIComponent(dealerName)}&month=${encodeURIComponent(month)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) throw new Error(`Failed to check activity types (${res.status})`);
  return res.json();
}

export async function decideProposal(
  id: string,
  payload: DecidePayload,
  instance: IPublicClientApplication,
): Promise<ProposalResponse> {
  const [apiToken, graphToken] = await Promise.all([
    getAccessToken(instance),
    getGraphToken(instance),
  ]);
  const res = await fetch(`${API_BASE_URL}/api/proposals/${id}/decide`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization:  `Bearer ${apiToken}`,
      "X-Graph-Token": graphToken,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await res.text().catch(() => "") || `Decision failed (${res.status})`);
  return res.json();
}

export async function sendBackProposal(
  id: string,
  payload: SendBackPayload,
  instance: IPublicClientApplication,
): Promise<ProposalResponse> {
  const [apiToken, graphToken] = await Promise.all([
    getAccessToken(instance),
    getGraphToken(instance),
  ]);
  const res = await fetch(`${API_BASE_URL}/api/proposals/${id}/sendback`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization:  `Bearer ${apiToken}`,
      "X-Graph-Token": graphToken,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await res.text().catch(() => "") || `Send-back failed (${res.status})`);
  return res.json();
}

export async function updateProposalActuals(
  id: string,
  actuals: ActivityActualsPayload[],
  instance: IPublicClientApplication,
): Promise<ProposalResponse> {
  const token = await getAccessToken(instance);
  const res = await fetch(`${API_BASE_URL}/api/proposals/${id}/actuals`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(actuals),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(text || `Failed to save actuals (${res.status})`);
  }
  return res.json();
}

export async function uploadActivityMedia(
  file: File,
  instance: IPublicClientApplication,
): Promise<{ url: string; fileName: string; fileType: string }> {
  const token = await getAccessToken(instance);
  const form  = new FormData();
  form.append("file", file);
  const res = await fetch(`${API_BASE_URL}/api/media/upload`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(text || `Upload failed (${res.status})`);
  }
  return res.json();
}

export async function fetchMyDealerProposals(): Promise<ProposalResponse[]> {
  const token = getDealerToken();
  if (!token) throw new Error("Not signed in as a dealer.");
  const res = await fetch(`${API_BASE_URL}/api/proposals/my-dealer-proposals`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(text || `Failed to load proposals (${res.status})`);
  }
  return res.json();
}

export async function addActivityMedia(
  proposalId: string,
  activityId: string,
  media: { fileUrl: string; fileName: string; fileType: string; capturedAt?: string|null; latitude?: number|null; longitude?: number|null },
  instance: IPublicClientApplication,
): Promise<ActivityMediaResponse> {
  const token = await getAccessToken(instance);
  const res = await fetch(
    `${API_BASE_URL}/api/proposals/${proposalId}/activities/${activityId}/media`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        fileUrl:    media.fileUrl,
        fileName:   media.fileName,
        fileType:   media.fileType,
        capturedAt: media.capturedAt ?? null,
        latitude:   media.latitude   ?? null,
        longitude:  media.longitude  ?? null,
      }),
    },
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(text || `Failed to attach media (${res.status})`);
  }
  return res.json();
}

export async function forwardProposalToApprover(
  id: string,
  instance: IPublicClientApplication,
): Promise<ProposalResponse> {
  const [apiToken, graphToken] = await Promise.all([
    getAccessToken(instance),
    getGraphToken(instance),
  ]);
  const res = await fetch(`${API_BASE_URL}/api/proposals/${id}/forward`, {
    method: "POST",
    headers: {
      Authorization:   `Bearer ${apiToken}`,
      "X-Graph-Token": graphToken,
    },
  });
  if (!res.ok) throw new Error(await res.text().catch(() => "") || `Failed (${res.status})`);
  return res.json();
}

/**
 * Bulk forward: marks all selected proposals as forwarded in ONE call.
 * Does NOT send individual emails — a single daily digest is sent at midnight.
 */
export async function forwardProposalsBulk(
  ids: string[],
  instance: IPublicClientApplication,
): Promise<{ forwarded: number; failed: number }> {
  const [apiToken, graphToken] = await Promise.all([
    getAccessToken(instance),
    getGraphToken(instance),
  ]);
  const res = await fetch(`${API_BASE_URL}/api/proposals/bulk-forward`, {
    method: "POST",
    headers: {
      Authorization:   `Bearer ${apiToken}`,
      "X-Graph-Token": graphToken,
      "Content-Type":  "application/json",
    },
    body: JSON.stringify({ proposalIds: ids }),
  });
  if (!res.ok) throw new Error(await res.text().catch(() => "") || `Bulk forward failed (${res.status})`);
  return res.json();
}

/**
 * Notify Dealer — To: dealer, Cc: Approver + RSM + TSM + Commando.
 * `preAcquiredGraphToken` lets bulk callers acquire the Graph token ONCE
 * (via getGraphTokenForBulk) and pass it in for every item in a batch,
 * instead of this function silently re-acquiring per call.
 */
export async function notifyDealer(
  id: string,
  dealerEmail: string,
  instance: IPublicClientApplication,
  teamEmails?: { rsmEmail?: string; tsmEmail?: string; commandoEmail?: string },
  preAcquiredGraphToken?: string,
): Promise<ProposalResponse> {
  const apiToken   = await getAccessToken(instance);
  const graphToken = preAcquiredGraphToken ?? await getGraphToken(instance);
  const res = await fetch(`${API_BASE_URL}/api/proposals/${id}/notify-dealer`, {
    method: "POST",
    headers: {
      "Content-Type":  "application/json",
      Authorization:   `Bearer ${apiToken}`,
      "X-Graph-Token": graphToken,
    },
    body: JSON.stringify({
      dealerEmail,
      rsmEmail: teamEmails?.rsmEmail || null,
      tsmEmail: teamEmails?.tsmEmail || null,
      commandoEmail: teamEmails?.commandoEmail || null,
    }),
  });
  if (!res.ok) throw new Error(await res.text().catch(() => "") || `Failed (${res.status})`);
  return res.json();
}

export async function removeActivityMedia(
  proposalId: string,
  activityId: string,
  mediaId: string,
  instance: IPublicClientApplication,
): Promise<void> {
  const token = await getAccessToken(instance);
  const res = await fetch(
    `${API_BASE_URL}/api/proposals/${proposalId}/activities/${activityId}/media/${mediaId}`,
    { method: "DELETE", headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(text || `Failed to remove media (${res.status})`);
  }
}

// ── [BTL-2026-10-26] Admin: permanently delete a proposal (DELETE /api/proposals/{id}) ──
export async function deleteProposal(
  id: string,
  instance: IPublicClientApplication,
): Promise<void> {
  const token = await getAccessToken(instance);
  const res = await fetch(`${API_BASE_URL}/api/proposals/${id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let msg = text;
    try { msg = JSON.parse(text)?.message ?? text; } catch {}
    throw new Error(msg || `Delete failed (${res.status})`);
  }
}

// ── [BTL-2026-10-26] Checker: ONE summary mail to the Final Approver (POST /api/proposals/forward-summary) ──
export async function sendForwardSummary(
  instance: IPublicClientApplication,
  since?: string,
): Promise<{ sent: boolean; proposals: number }> {
  const token = await getAccessToken(instance);
  const qs = since ? `?since=${encodeURIComponent(since)}` : "";
  const res = await fetch(`${API_BASE_URL}/api/proposals/forward-summary${qs}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let msg = text;
    try { msg = JSON.parse(text)?.message ?? text; } catch {}
    throw new Error(msg || `Summary failed (${res.status})`);
  }
  return res.json();
}
// [BTL-2026-12-15] post-activity forfeit / undo
async function forfeitCall(method: "POST" | "DELETE", id: string, activityId: string, instance: IPublicClientApplication, body?: unknown): Promise<ProposalResponse> {
  const token = await getAccessToken(instance);
  const res = await fetch(`${API_BASE_URL}/api/proposals/${id}/activities/${activityId}/forfeit`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    let msg = t; try { msg = JSON.parse(t)?.message || t; } catch { /* plain text */ }
    throw new Error(msg || `Request failed (${res.status})`);
  }
  return res.json();
}
export const forfeitActivity = (id: string, activityId: string, reason: string, instance: IPublicClientApplication) =>
  forfeitCall("POST", id, activityId, instance, { reason });
export const undoForfeitActivity = (id: string, activityId: string, instance: IPublicClientApplication) =>
  forfeitCall("DELETE", id, activityId, instance);
