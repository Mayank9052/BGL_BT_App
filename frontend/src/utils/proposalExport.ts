// src/utils/proposalExport.ts                                  [BTL-2026-12-15]
// One row per activity, for the role dashboards' "⬇ Download" (Dealer / RSM / TSM / Commando).
// Only the proposals that login can already see are passed in, so the file never
// contains another team's data. Columns use DownloadReportButton's ExportColumn shape.
import type { ExportColumn } from "./exportReport";
import type { ProposalResponse } from "../services/proposalService";
import { activityPostDone, activityPaApproval, PA_LABEL } from "../components/PostActivityApproval";

export const proposalExportColumns: ExportColumn[] = [
  { key: "token", header: "Token" },
  { key: "dealer", header: "Dealer" },
  { key: "dealerCode", header: "Dealer Code" },
  { key: "city", header: "City" },
  { key: "state", header: "State" },
  { key: "month", header: "Month" },
  { key: "year", header: "Year" },
  { key: "status", header: "Proposal Status" },
  { key: "activity", header: "Activity Name" },
  { key: "category", header: "Category" },
  { key: "subcategory", header: "Subcategory" },
  { key: "qty", header: "QTY" },
  { key: "planStart", header: "Plan Start" },
  { key: "planEnd", header: "Plan End" },
  { key: "leadTarget", header: "Lead Target" },
  { key: "retailTarget", header: "Retail Target" },
  { key: "budget", header: "Budget (₹)" },
  { key: "addBudget", header: "Add-on Budget (₹)" },
  { key: "bgShare", header: "BGauss %" },
  { key: "bgAmt", header: "BGauss Amt (₹)" },
  { key: "total", header: "Total (₹)" },
  { key: "actualStart", header: "Actual Start" },
  { key: "actualEnd", header: "Actual End" },
  { key: "enquiry", header: "Enquiry (Actual)" },
  { key: "inLms", header: "In LMS" },
  { key: "testDrive", header: "Test Drives" },
  { key: "booking", header: "Bookings" },
  { key: "retail", header: "Retail (Actual)" },
  { key: "actualBudget", header: "Actual Budget (₹)" },
  { key: "photos", header: "Media Files" },
  { key: "postActivity", header: "Post-Activity" },
  { key: "paApproval", header: "Post-Activity Approval" },
  { key: "forfeitReason", header: "Forfeit Reason" },
  { key: "rsm", header: "RSM" },
  { key: "tsm", header: "TSM" },
  { key: "commando", header: "Commando" },
  { key: "submittedBy", header: "Submitted By" },
  { key: "submittedOn", header: "Submitted On" },
  { key: "decidedOn", header: "Decided On" },
];

const pad = (n: number) => String(n).padStart(2, "0");
/** DD.MM.YYYY (org standard); blank when missing/invalid. */
function d(v: string | null | undefined): string {
  if (!v) return "";
  const x = new Date(v);
  return isNaN(x.getTime()) ? "" : `${pad(x.getDate())}.${pad(x.getMonth() + 1)}.${x.getFullYear()}`;
}

function sumDaily(raw: unknown) {
  const t = { enquiry: 0, inLms: 0, testDrive: 0, booking: 0, retail: 0 };
  if (typeof raw !== "string" || !raw) return t;
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return t;
    for (const e of arr) {
      if (!e || typeof e !== "object") continue;
      const n = (k: string) => Number((e as Record<string, unknown>)[k]) || 0;
      t.enquiry += n("enquiryActual");
      t.inLms += n("inLms");
      t.testDrive += n("testDriveActual");
      t.booking += n("bookingActual");
      t.retail += n("retailMtdActivity") || n("retailActual");
    }
  } catch { /* bad JSON → zeros */ }
  return t;
}

const STATUS_LABEL: Record<string, string> = { NeedsRevision: "Needs Revision" };

export function proposalExportRows(proposals: ProposalResponse[]): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const p of proposals) {
    const px = p as ProposalResponse & Record<string, any>;
    for (const a of p.activities ?? []) {
      const ax = a as typeof a & Record<string, any>;
      const budget = Number(a.budget) || 0;
      const add = Number(a.additionalBudget) || 0;
      const total = budget + add;
      const share = a.bgaussShare ?? 100;
      const done = activityPostDone(ax);
      const daily = sumDaily(ax.dailyData);
      const approved = p.status === "Approved";
      rows.push({
        token: p.tokenNumber ?? "",
        dealer: p.dealerName,
        dealerCode: px.dealerCode ?? "",
        city: p.location ?? "",
        state: p.state ?? "",
        month: p.month,
        year: p.year ?? "",
        status: STATUS_LABEL[p.status] ?? p.status,
        activity: a.activityType,
        category: a.category ?? "",
        subcategory: a.subcategory ?? "",
        qty: a.qty ?? "",
        planStart: d(a.startDate),
        planEnd: d(a.endDate),
        leadTarget: a.leadTarget ?? 0,
        retailTarget: a.retailTarget ?? 0,
        budget,
        addBudget: add,
        bgShare: share,
        bgAmt: Math.round(total * share / 100),
        total,
        actualStart: d(a.actualStartDate),
        actualEnd: d(a.actualEndDate),
        enquiry: daily.enquiry,
        inLms: daily.inLms,
        testDrive: daily.testDrive,
        booking: daily.booking,
        retail: daily.retail,
        actualBudget: ax.actualBudget ?? "",
        photos: (a.mediaFiles ?? []).length,
        postActivity: !approved ? "" : ax.forfeited ? "Forfeited" : done ? "Submitted" : "Pending",
        paApproval: !approved ? "" : PA_LABEL[activityPaApproval(ax, done)],
        forfeitReason: ax.forfeitReason ?? "",
        rsm: p.rsmName ?? "",
        tsm: p.tsmName ?? "",
        commando: p.commandoName ?? "",
        submittedBy: p.submittedByDisplayName || p.submittedBy || "",
        submittedOn: d(p.createdAt),
        decidedOn: d(p.decidedAt),
      });
    }
  }
  return rows;
}
