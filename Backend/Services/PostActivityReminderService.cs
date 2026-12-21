// Backend/Services/PostActivityReminderService.cs                         [BTL-2026-12-21]
// Daily reminder for approved proposals whose activity is over but whose post-activity is
// still incomplete (or not started at all). One mail per proposal:
//   To  : dealer (proposal email + Dealer Mapping email)
//   Cc  : RSM, TSM, Commando (Dealer Mapping) + Checker (Smtp:ApproverEmail)
// Same mail and the same once-a-day stamp (ProposalActivity.MissingInfoMailAt) as the
// "details missing" mail sent on save, so nobody gets two reminders on one day.
//
// appsettings — OFF unless switched on (so a local/dev backend pointed at the live DB never mails dealers):
//   "Reminders": { "PostActivityEnabled": true, "PostActivityHourIst": 10, "PostActivityMaxDaysAfterEnd": 45 }
// Set PostActivityEnabled = true ONLY in the server's appsettings (or env var Reminders__PostActivityEnabled=true).
using BGL_BT_App.Backend.Controllers;
using BGL_BT_App.Backend.Data;
using BGL_BT_App.Backend.Models;
using Microsoft.EntityFrameworkCore;

namespace BGL_BT_App.Backend.Services;

public class PostActivityReminderService : BackgroundService
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly IConfiguration _cfg;
    private readonly ILogger<PostActivityReminderService> _logger;
    private DateOnly? _lastRun;

    // CN already accepted by RSM or with Accounts → post-activity is closed, no reminders.
    private static readonly HashSet<CnStatus> Closed = new()
    {
        CnStatus.RsmApproved, CnStatus.SentToAccounts, CnStatus.CnProcessed, CnStatus.CnPending, CnStatus.CnCleared,
    };

    public PostActivityReminderService(IServiceScopeFactory scopeFactory, IConfiguration cfg,
        ILogger<PostActivityReminderService> logger)
    {
        _scopeFactory = scopeFactory; _cfg = cfg; _logger = logger;
    }

    private static TimeZoneInfo Ist => TimeZoneInfo.FindSystemTimeZoneById(
        OperatingSystem.IsWindows() ? "India Standard Time" : "Asia/Kolkata");

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // let the app finish starting before the first check
        try { await Task.Delay(TimeSpan.FromMinutes(2), stoppingToken); } catch (TaskCanceledException) { return; }

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                var enabled = _cfg.GetValue("Reminders:PostActivityEnabled", false);   // [BTL-2026-12-21] off by default
                var hour    = _cfg.GetValue("Reminders:PostActivityHourIst", 10);
                var nowIst  = TimeZoneInfo.ConvertTime(DateTimeOffset.UtcNow, Ist);
                var today   = DateOnly.FromDateTime(nowIst.Date);
                if (enabled && nowIst.Hour >= hour && _lastRun != today)
                {
                    _lastRun = today;   // once per day, even if the run fails half-way
                    await RunOnceAsync(today, stoppingToken);
                }
            }
            catch (Exception ex) { _logger.LogError(ex, "Post-activity reminder run failed"); }

            try { await Task.Delay(TimeSpan.FromMinutes(15), stoppingToken); } catch (TaskCanceledException) { return; }
        }
    }

    /// <summary>Sends today's reminders. Returns how many mails were sent.</summary>
    public async Task<int> RunOnceAsync(DateOnly today, CancellationToken ct = default)
    {
        var maxDays   = _cfg.GetValue("Reminders:PostActivityMaxDaysAfterEnd", 45);
        var yesterday = today.AddDays(-1);
        var cutoff    = today.AddDays(-maxDays);

        using var scope = _scopeFactory.CreateScope();
        var db   = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var mail = scope.ServiceProvider.GetRequiredService<IEmailService>();

        var proposals = await db.Proposals
            .Include(p => p.Activities).ThenInclude(a => a.MediaFiles)
            .AsSplitQuery()
            .Where(p => p.Status == "Approved" && p.Activities.Any(a => !a.Forfeited &&
                ((a.ActualEndDate ?? a.EndDate) != null) &&
                (a.ActualEndDate ?? a.EndDate) <= yesterday &&
                (a.ActualEndDate ?? a.EndDate) >= cutoff))
            .ToListAsync(ct);

        int sent = 0, skippedNoMail = 0, failed = 0;
        foreach (var p in proposals)
        {
            if (ct.IsCancellationRequested) break;
            var items   = new List<(string Activity, IReadOnlyList<string> Missing)>();
            var toStamp = new List<ProposalActivity>();
            foreach (var a in p.Activities)
            {
                var end = a.ActualEndDate ?? a.EndDate;
                if (a.Forfeited || end is null || end > yesterday || end < cutoff || Closed.Contains(a.CnStatus)) continue;
                if (a.MissingInfoMailAt.HasValue &&
                    DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(a.MissingInfoMailAt.Value, Ist).Date) == today) continue;

                var miss = ProposalsController.PostActivityMissing(a);
                if (miss is null)   // nothing entered at all
                    miss = new List<string> { "Post-activity not submitted — dates, photos, vendor invoice, leads, retail and actual budget" };
                if (miss.Count == 0) continue;   // complete
                items.Add((a.ActivityType, miss));
                toStamp.Add(a);
            }
            if (items.Count == 0) continue;

            var map = await DealerNameMatcher.FindMappingAsync(db, p.DealerName);
            var to  = CnEmailService.Split(p.DealerEmail, map?.DealerEmail);
            var cc  = CnEmailService.Split(map?.RsmEmail, map?.TsmEmail, map?.CommandoEmail, _cfg["Smtp:ApproverEmail"]);

            foreach (var a in toStamp) a.MissingInfoMailAt = DateTimeOffset.UtcNow;   // stamp first: no double mails today
            await db.SaveChangesAsync(ct);

            var (ok, err) = await mail.SendPostActivityMissingInfoMailAsync(p, items, to, cc, "BTL Portal (daily reminder)", reminder: true);
            if (ok) sent++;
            else if (err?.StartsWith("No recipients") == true) { skippedNoMail++; _logger.LogWarning("Reminder skipped for {Token}: {Err}", p.TokenNumber, err); }
            else { failed++; _logger.LogWarning("Reminder not sent for {Token}: {Err}", p.TokenNumber, err); }

            try { await Task.Delay(800, ct); } catch (TaskCanceledException) { break; }   // stay well under Graph throttling
        }

        _logger.LogInformation("Post-activity reminders {Date}: {Sent} sent, {NoMail} without email in Dealer Mapping, {Failed} failed ({Checked} proposals checked)",
            today, sent, skippedNoMail, failed, proposals.Count);
        return sent;
    }
}
