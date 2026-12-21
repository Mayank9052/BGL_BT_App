// Backend/Controllers/RemindersController.cs                              [BTL-2026-12-21]
// POST /api/reminders/post-activity/run — Admin only (Microsoft login). Runs today's
// post-activity reminders now instead of waiting for the daily time. Safe to repeat:
// an activity already mailed today is skipped.
using System.Security.Claims;
using BGL_BT_App.Backend.Data;
using BGL_BT_App.Backend.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace BGL_BT_App.Backend.Controllers;

[ApiController]
[Route("api/reminders")]
[Authorize(AuthenticationSchemes = "AzureAD")]
public class RemindersController : ControllerBase
{
    private readonly AppDbContext _db;
    private readonly PostActivityReminderService _reminders;

    public RemindersController(AppDbContext db, PostActivityReminderService reminders)
    {
        _db = db; _reminders = reminders;
    }

    [HttpPost("post-activity/run")]
    public async Task<IActionResult> RunPostActivity(CancellationToken ct)
    {
        var email = User.FindFirstValue("preferred_username") ?? User.FindFirstValue(ClaimTypes.Email)
                 ?? User.FindFirstValue(ClaimTypes.Upn) ?? "";
        var isAdmin = await _db.Users.AsNoTracking().AnyAsync(u => u.Email == email && u.Role == "Admin", ct);
        if (!isAdmin) return Forbid();

        var ist = TimeZoneInfo.FindSystemTimeZoneById(OperatingSystem.IsWindows() ? "India Standard Time" : "Asia/Kolkata");
        var today = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(DateTimeOffset.UtcNow, ist).Date);
        var sent = await _reminders.RunOnceAsync(today, ct);
        return Ok(new { sent, message = $"{sent} reminder mail(s) sent. Details are in the backend log." });
    }
}
