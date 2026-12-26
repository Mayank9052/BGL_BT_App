using BGL_BT_App.Backend.Data;
using BGL_BT_App.Backend.DTOs;
using BGL_BT_App.Backend.Helpers;
using BGL_BT_App.Backend.Models;
using BGL_BT_App.Backend.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using System.Security.Claims;

namespace BGL_BT_App.Backend.Controllers;

// ── Helper for H_EmployeeMaster raw rows ──────────────────────────────────────
internal class EmployeeRaw
{
    public string EmployeeCode { get; set; } = "";
    public string EmployeeName { get; set; } = "";
    public int    DesignationId { get; set; }
    public string EmailId      { get; set; } = "";
    public string MobileNo     { get; set; } = "";
    public string Status       { get; set; } = "";
    public string? BaseLocation { get; set; }
}

[ApiController]
[Route("api/employee-auth")]
public class EmployeeAuthController : ControllerBase
{
    private readonly AppDbContext  _db;
    private readonly BaplDbContext _bapl;
    private readonly JwtTokenService _jwt;
    private readonly ILogger<EmployeeAuthController> _logger;
    private readonly AuditLogService _audit;

    public EmployeeAuthController(
        AppDbContext db, BaplDbContext bapl,
        JwtTokenService jwt, ILogger<EmployeeAuthController> logger, AuditLogService audit)
    {
        _db = db; _bapl = bapl; _jwt = jwt; _logger = logger; _audit = audit;
    }

    // ── POST /api/employee-auth/login — public ────────────────────────────────
    // Uses the SAME DealerJwt scheme as dealer login, so no new auth
    // middleware or frontend changes are needed — just a different
    // Role claim ("RSM"/"TSM"/"ZSM"/"Commando") on the resulting token.
    [HttpPost("login")]
    public async Task<IActionResult> Login([FromBody] DealerLoginDto dto)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(dto.Email) || string.IsNullOrWhiteSpace(dto.Password))
                return BadRequest(new { message = "Email and password are required." });

            var user = await _db.Users.FirstOrDefaultAsync(u =>
                u.Email.ToLower() == dto.Email.Trim().ToLower()
                && u.AuthType == "Local"
                && (u.Role == "RSM" || u.Role == "TSM" || u.Role == "ZSM" || u.Role == "Commando"));

            if (user is null || user.PasswordHash is null)
                return Unauthorized(new { message = "Invalid email or password." });
            if (!user.IsActive)
                return Unauthorized(new { message = "This account has been deactivated. Contact admin." });
            if (!PasswordHasher.Verify(dto.Password, user.PasswordHash))
                return Unauthorized(new { message = "Invalid email or password." });

            user.LastLoginAt = DateTime.UtcNow;
            await _db.SaveChangesAsync();

            var token = _jwt.GenerateToken(user); // must embed user.Role as a claim — see note below

            return Ok(new DealerLoginResponseDto(
                token, user.Id, user.Email, user.DisplayName, user.Role,
                user.EmployeeCode, user.DisplayName
            ));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Employee login failed for {Email}", dto.Email);
            return StatusCode(500, new { message = ex.Message, inner = ex.InnerException?.Message });
        }
    }

    // ── POST /api/employee-auth/sso-exchange — Microsoft login → staff session ──  [BTL-2026-12-21]
    // An RSM/TSM/ZSM/Commando who signs in with their @bgauss.com Microsoft account gets the
    // SAME staff token as the password login, so they land on the same role dashboard, see the
    // same proposals and get the same mails. Only for the signed-in user's own Users row.
    // 404 = not a staff role → the frontend carries on with the normal Microsoft layout.
    [HttpPost("sso-exchange")]
    [Authorize(AuthenticationSchemes = "AzureAD")]
    public async Task<IActionResult> SsoExchange()
    {
        var email = (User.FindFirstValue("preferred_username") ?? User.FindFirstValue(ClaimTypes.Email)
                  ?? User.FindFirstValue("email") ?? User.FindFirstValue(ClaimTypes.Upn) ?? "").Trim().ToLower();
        if (email.Length == 0) return Unauthorized(new { message = "No email in the Microsoft token." });

        var user = await _db.Users.FirstOrDefaultAsync(u => u.Email.ToLower() == email
            && (u.Role == "RSM" || u.Role == "TSM" || u.Role == "ZSM" || u.Role == "Commando"));
        if (user is null) return NotFound(new { message = "Not a staff role." });
        if (!user.IsActive) return StatusCode(403, new { message = "This account has been deactivated. Contact admin." });

        user.LastLoginAt = DateTime.UtcNow;
        await _db.SaveChangesAsync();
        var token = _jwt.GenerateToken(user);
        return Ok(new DealerLoginResponseDto(
            token, user.Id, user.Email, user.DisplayName, user.Role,
            user.EmployeeCode, user.DisplayName));
    }

    // ── GET /api/employee-auth/bulk-preview — Admin only ──────────────────────
    [HttpGet("bulk-preview")]
    [Authorize(AuthenticationSchemes = "AzureAD")]
    public async Task<IActionResult> BulkPreview()
    {
        try
        {
            var guard = await EnsureCallerIsAdmin();
            if (guard.Error is not null) return guard.Error;

            var rows = await FetchEligibleEmployees();
            var existingCodes = await GetExistingEmployeeCodes();
            // [BTL-2026-11-30] people who already have a login under the same e-mail / name are NOT "to create"
            var allUsers = await _db.Users.AsNoTracking().ToListAsync();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            var toCreate = rows
                .Where(r => !existingCodes.Contains(r.EmployeeCode))
                .Where(r => StaffAccountMatcher.Match(allUsers, r.EmailId,
                                r.EmployeeName, EmployeeRoleMap.ToRole(r.DesignationId) ?? (r.DesignationId == 8 ? "RSM" : null)) is null)
                .Where(r => !StaffAccountMatcher.IsRealEmail(r.EmailId) || seen.Add(r.EmailId.Trim()))   // same e-mail twice in ERP → once
                .Select(r => new
                {
                    r.EmployeeCode,
                    r.EmployeeName,
                    role = EmployeeRoleMap.ToRole(r.DesignationId) ?? (r.DesignationId == 8 ? "RSM" : null),
                    r.EmailId,
                    hasRealEmail = !string.IsNullOrWhiteSpace(r.EmailId) && r.EmailId.Contains('@'),
                })
                .ToList();

            return Ok(new
            {
                totalEligible    = rows.Count,
                alreadyImported  = existingCodes.Count,
                toCreate         = toCreate.Count,
                employees        = toCreate,
            });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Bulk staff preview failed");
            return StatusCode(500, new { message = ex.Message, inner = ex.InnerException?.Message });
        }
    }

    // ── POST /api/employee-auth/bulk-import — Admin only ──────────────────────
    // Default password: same convention as dealer bulk import (Dealer@123
    // reused here as Auto@123 to avoid confusing the two groups).
    [HttpPost("bulk-import")]
    [Authorize(AuthenticationSchemes = "AzureAD")]
    public async Task<IActionResult> BulkImport()
    {
        try
        {
            var guard = await EnsureCallerIsAdmin();
            if (guard.Error is not null) return guard.Error;

            var rows          = await FetchEligibleEmployees();
            var existingCodes = await GetExistingEmployeeCodes();
            var allUsers      = await _db.Users.ToListAsync();   // [BTL-2026-11-30] tracked: a match gets its code linked
            int linked = 0;

            const string defaultPassword = "Auto@123";
            var passwordHash = PasswordHasher.Hash(defaultPassword);

            int created = 0, skipped = 0, failed = 0;
            var errors = new List<string>();
            var createdList = new List<object>();

            foreach (var row in rows)
            {
                if (existingCodes.Contains(row.EmployeeCode)) { skipped++; continue; }

                var role = EmployeeRoleMap.ToRole(row.DesignationId) ?? (row.DesignationId == 8 ? "RSM" : null);
                if (role is null) { skipped++; continue; } // not an RSM/TSM/ZSM/Commando/Manager designation

                // [BTL-2026-11-30] same person already has a login → link the ERP code, never a 2nd login
                var same = StaffAccountMatcher.Match(allUsers, row.EmailId, row.EmployeeName, role);
                if (same is not null)
                {
                    if (StaffAccountMatcher.Link(same, row.EmployeeCode)) { existingCodes.Add(row.EmployeeCode); linked++; }
                    skipped++;
                    continue;
                }

                try
                {
                    var email = StaffAccountMatcher.IsRealEmail(row.EmailId)
                        ? row.EmailId.Trim().ToLower()
                        : $"{row.EmployeeCode.Trim().ToLower()}@staff.bgauss.local";

                    if (allUsers.Any(u => string.Equals(u.Email, email, StringComparison.OrdinalIgnoreCase)))
                        email = $"{row.EmployeeCode.Trim().ToLower()}@staff.bgauss.local";

                    var nameParts = row.EmployeeName.Trim().Split(' ');
                    var user = new User
                    {
                        Email          = email,
                        DisplayName    = row.EmployeeName.Trim(),
                        FirstName      = nameParts[0],
                        LastName       = nameParts.Length > 1 ? string.Join(' ', nameParts.Skip(1)) : "",
                        Role           = role,
                        AuthType       = "Local",
                        PasswordHash   = passwordHash,
                        EmployeeCode   = row.EmployeeCode,
                        PhoneNumber    = row.MobileNo,
                        IsActive       = true,
                        CreatedByEmail = guard.CallerEmail,
                    };

                    _db.Users.Add(user);
                    allUsers.Add(user);
                    existingCodes.Add(row.EmployeeCode);
                    created++;
                    createdList.Add(new { row.EmployeeCode, row.EmployeeName, role, email });

                    if (created % 50 == 0) await _db.SaveChangesAsync();
                }
                catch (Exception ex)
                {
                    failed++;
                    errors.Add($"{row.EmployeeCode} ({row.EmployeeName}): {ex.Message}");
                }
            }

            if (created % 50 != 0 || linked > 0) await _db.SaveChangesAsync();

            _logger.LogInformation(
                "Bulk staff import by {Admin}: created={C}, skipped={S}, failed={F}",
                guard.CallerEmail, created, skipped, failed);

            return Ok(new
            {
                message = $"Import complete: {created} created, {skipped} already existed/ineligible" +
                          (linked > 0 ? $" ({linked} existing login(s) linked to their ERP code)" : "") + $", {failed} failed.",
                created, skipped, failed, linked, defaultPassword, errors, employees = createdList,
            });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Bulk staff import failed");
            return StatusCode(500, new { message = ex.Message, inner = ex.InnerException?.Message });
        }
    }

    // ── GET /api/employee-auth/list — Admin only ──────────────────────────────
    [HttpGet("list")]
    [Authorize(AuthenticationSchemes = "AzureAD")]
    public async Task<IActionResult> ListStaffUsers()
    {
        try
        {
            var guard = await EnsureCallerIsAdmin();
            if (guard.Error is not null) return guard.Error;

            var staff = await _db.Users
                .Where(u => u.Role == "RSM" || u.Role == "TSM" || u.Role == "ZSM" || u.Role == "Commando")
                .OrderBy(u => u.Role).ThenBy(u => u.DisplayName)
                .Select(u => new
                {
                    u.Id, u.Email, u.DisplayName, u.EmployeeCode, u.Role,
                    u.PhoneNumber, u.IsActive, u.LastLoginAt, u.CreatedByEmail, u.CreatedAt,
                })
                .ToListAsync();

            return Ok(staff);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to list staff users");
            return StatusCode(500, new { message = ex.Message, inner = ex.InnerException?.Message });
        }
    }

    // ── PATCH /api/employee-auth/{id}/toggle — Admin only ─────────────────────
    [HttpPatch("{id:int}/toggle")]
    [Authorize(AuthenticationSchemes = "AzureAD")]
    public async Task<IActionResult> ToggleStaffActive(int id)
    {
        try
        {
            var guard = await EnsureCallerIsAdmin();
            if (guard.Error is not null) return guard.Error;

            var staff = await _db.Users.FirstOrDefaultAsync(u =>
                u.Id == id && (u.Role == "RSM" || u.Role == "TSM" || u.Role == "ZSM" || u.Role == "Commando"));
            if (staff is null) return NotFound(new { message = "Staff account not found." });

            staff.IsActive = !staff.IsActive;
            await _db.SaveChangesAsync();
            return Ok(new { staff.Id, staff.IsActive });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to toggle staff {Id}", id);
            return StatusCode(500, new { message = ex.Message, inner = ex.InnerException?.Message });
        }
    }

    // ── DELETE /api/employee-auth/{id} — Admin only ───────────────────────────
    // [BTL-2026-11-30] Permanently removes a DUPLICATE staff login. Rules (server-side):
    //   • RSM / TSM / ZSM / Commando accounts only
    //   • must be Inactive (deactivate first)
    //   • another ACTIVE staff account with the same e-mail or the same name must exist
    //     → the real person keeps exactly one working login. Proposals / mappings store
    //       names & e-mails (not this Id), so nothing else is affected.
    [HttpDelete("{id:int}")]
    [Authorize(AuthenticationSchemes = "AzureAD")]
    public async Task<IActionResult> DeleteDuplicateStaff(int id)
    {
        try
        {
            var guard = await EnsureCallerIsAdmin();
            if (guard.Error is not null) return guard.Error;

            var staff = await _db.Users.FirstOrDefaultAsync(u => u.Id == id && StaffAccountMatcher.StaffRoles.Contains(u.Role));
            if (staff is null) return NotFound(new { message = "Staff account not found." });
            if (staff.IsActive)
                return Conflict(new { message = $"{staff.DisplayName} is Active — deactivate the duplicate first, then delete it." });

            var key = DealerNameMatcher.Normalize(staff.DisplayName);
            var others = await _db.Users.AsNoTracking()
                .Where(u => u.Id != id && u.IsActive && StaffAccountMatcher.StaffRoles.Contains(u.Role))
                .Select(u => new { u.Id, u.Email, u.DisplayName })
                .ToListAsync();
            var keeper = others.FirstOrDefault(o =>
                   string.Equals((o.Email ?? "").Trim(), (staff.Email ?? "").Trim(), StringComparison.OrdinalIgnoreCase)
                || (key.Length > 0 && DealerNameMatcher.Normalize(o.DisplayName) == key));
            if (keeper is null)
                return Conflict(new { message = $"{staff.DisplayName} is not a duplicate (no other active login with the same e-mail or name). Keep it Inactive instead of deleting." });

            var sessions = _db.Set<UserSession>().Where(s => s.UserId == id);
            _db.RemoveRange(sessions);
            _db.Users.Remove(staff);
            await _db.SaveChangesAsync();

            _logger.LogWarning("Admin {Admin} deleted duplicate staff login {Id} {Email} ({Name}); kept {KeepId}.",
                guard.CallerEmail, id, staff.Email, staff.DisplayName, keeper.Id);
            await _audit.LogAsync(guard.CallerEmail!, "Admin", "Admin", "AzureAD", "StaffDuplicateDeleted",
                targetEmail: staff.Email, details: $"Deleted duplicate login #{id} ({staff.DisplayName}, code {staff.EmployeeCode ?? "—"}); kept #{keeper.Id}");

            return Ok(new { deleted = true, id, keptId = keeper.Id });
        }
        catch (DbUpdateException ex)
        {
            _logger.LogWarning(ex, "Delete blocked for staff {Id}", id);
            return Conflict(new { message = "This login is still referenced by other records and cannot be deleted. It stays Inactive." });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to delete staff {Id}", id);
            return StatusCode(500, new { message = ex.Message, inner = ex.InnerException?.Message });
        }
    }

    // ── POST /api/employee-auth/{id}/admin-reset-password — Admin only ────────
    [HttpPost("{id:int}/admin-reset-password")]
    [Authorize(AuthenticationSchemes = "AzureAD")]
    public async Task<IActionResult> AdminResetStaffPassword(int id, [FromBody] AdminResetPasswordDto dto)
    {
        try
        {
            var guard = await EnsureCallerIsAdmin();
            if (guard.Error is not null) return guard.Error;

            if (string.IsNullOrWhiteSpace(dto.NewPassword) || dto.NewPassword.Length < 8)
                return BadRequest(new { message = "Password must be at least 8 characters." });

            var staff = await _db.Users.FirstOrDefaultAsync(u =>
                u.Id == id && (u.Role == "RSM" || u.Role == "TSM" || u.Role == "ZSM" || u.Role == "Commando"));
            if (staff is null) return NotFound(new { message = "Staff account not found." });

            staff.PasswordHash = PasswordHasher.Hash(dto.NewPassword);
            staff.UpdatedAt    = DateTime.UtcNow;
            await _db.SaveChangesAsync();

            _logger.LogInformation(
                "Admin {Admin} reset password for staff {Email}", guard.CallerEmail, staff.Email);
            
            await _audit.LogAsync(guard.CallerEmail!, "Admin", "Admin", "AzureAD", "PasswordAdminReset",
                targetEmail: staff.Email, details: $"Admin reset password for {staff.DisplayName}");

            return Ok(new { message = $"Password reset successfully for {staff.DisplayName}." });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Admin password reset failed for staff {Id}", id);
            return StatusCode(500, new { message = ex.Message, inner = ex.InnerException?.Message });
        }
    }

    // ── PRIVATE HELPERS ────────────────────────────────────────────────────
    private async Task<List<EmployeeRaw>> FetchEligibleEmployees() =>
        await _bapl.Database
            .SqlQueryRaw<EmployeeRaw>(@"
                SELECT
                    EmployeeCode,
                    EmployeeName,
                    DesignationId,
                    ISNULL(EmailId, '')   AS EmailId,
                    ISNULL(MobileNo, '')  AS MobileNo,
                    Status,
                    BaseLocation
                FROM [dbo].[H_EmployeeMaster]
                WHERE Status = 'Y'
                  AND DesignationId IN (8, 24, 25, 26, 36)")
            .ToListAsync();

    private async Task<HashSet<string>> GetExistingEmployeeCodes() =>
        (await _db.Users
            .Where(u => u.EmployeeCode != null)
            .Select(u => u.EmployeeCode!)
            .ToListAsync())
            .ToHashSet();

    private async Task<(IActionResult? Error, string? CallerEmail)> EnsureCallerIsAdmin()
    {
        var oid = User.FindFirstValue("http://schemas.microsoft.com/identity/claims/objectidentifier")
               ?? User.FindFirstValue("oid");
        if (string.IsNullOrEmpty(oid))
            return (Unauthorized(new { message = "Missing identity claim." }), null);

        var caller = await _db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.AzureObjectId == oid);
        if (caller is null)
            return (Unauthorized(new { message = "Caller not found in Users table." }), null);
        if (!string.Equals(caller.Role, "Admin", StringComparison.OrdinalIgnoreCase))
            return (Forbid(), null);

        return (null, caller.Email);
    }
}