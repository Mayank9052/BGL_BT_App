// Backend/Services/IEmailService.cs
// CN workflow mails moved to CnEmailService (app-only Graph token, large attachments).
// CnMailAttachment record now lives in CnEmailService.cs.
using BGL_BT_App.Backend.Models;

namespace BGL_BT_App.Backend.Services;

public interface IEmailService
{
    Task<(bool Sent, string? Error)> SendSubmissionMailAsync(Proposal p, string graphToken);
    Task<(bool Sent, string? Error)> SendCheckerForwardMailAsync(Proposal p, string graphToken);
    Task<(bool Sent, string? Error)> SendDecisionMailAsync(
        Proposal p, ApprovalDecision decision, string graphToken, IEnumerable<string>? teamCc = null);
    Task<(bool Sent, string? Error)> SendRevisionRequestMailAsync(Proposal p, string? note, string graphToken);
    Task<(bool Sent, string? Error)> SendResubmissionMailAsync(Proposal p, string graphToken);
    Task<(bool Sent, string? Error)> SendDealerNotificationMailAsync(
        Proposal p, string dealerEmail, string? rsmEmail, string? tsmEmail, string? commandoEmail, string graphToken);
    Task<(bool Sent, string? Error)> SendDealerSendBackMailAsync(Proposal p, string dealerEmail, string requestNote, string graphToken);
    Task<(bool Sent, string? Error)> SendActivitySheetSubmittedMailAsync(
        Proposal p, string? dealerEmail, string? rsmEmail, string? commandoEmail, string graphToken);
    Task<(bool Sent, string? Error)> SendTeamNotificationMailAsync(
        Proposal p, string? rsmEmail, string? tsmEmail, string? commandoEmail, string graphToken);

    // [BTL-2026-12-02] Post-activity submitted → Checker (ApproverEmail) + ApproverEmail2,
    // Cc + Reply-To = the login user who submitted it.
    Task<(bool Sent, string? Error)> SendPostActivitySubmittedMailAsync(
        Proposal p, string actorEmail, string actorName, string graphToken);

    // [BTL-2026-12-12] Post-activity saved with missing details → dealer + RSM/TSM/Commando + Checker
    Task<(bool Sent, string? Error)> SendPostActivityMissingInfoMailAsync(
        Proposal p, IReadOnlyList<(string Activity, IReadOnlyList<string> Missing)> items,
        IReadOnlyList<string> to, IReadOnlyList<string> cc, string actorName, bool reminder = false);  // [BTL-2026-12-21] reminder = daily reminder wording

    // Public/unauthenticated flows (forgot-password) — app-only token.
    Task<(bool Sent, string? Error)> SendPasswordResetEmailAsync(
        string toEmail, string displayName, string resetLink);
}
