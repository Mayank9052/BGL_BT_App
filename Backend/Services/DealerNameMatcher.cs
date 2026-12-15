// Backend/Services/DealerNameMatcher.cs
using System.Text.RegularExpressions;
using BGL_BT_App.Backend.Data;
using BGL_BT_App.Backend.Models;
using Microsoft.EntityFrameworkCore;

namespace BGL_BT_App.Backend.Services;

// Single matching rule for "which dealer is this": Dealer Code first, else
// dealer name normalised (lower-case, letters+digits only). Ambiguous → no match.
// "GREEN MOTOR'S" == "Green Motors" ; "GREEN MOTORS" != "GREEN MOTORS PVT LTD".
public static class DealerNameMatcher
{
    private static readonly Regex NonAlnum = new("[^a-z0-9]", RegexOptions.Compiled);

    public static string Normalize(string? s) =>
        string.IsNullOrWhiteSpace(s) ? "" : NonAlnum.Replace(s.ToLowerInvariant(), "");

    // [BTL-2026-12-15] Person-name match tolerant of initials and spacing:
    // "R Karthigaiselvan" == "Karthigai Selvan" == "KARTHIGAISELVAN R".
    // Single-letter tokens are initials. If BOTH names carry initials they must agree,
    // so "R Kumarswamy" != "S Kumarswamy". Core name must be >= 5 letters.
    public static bool SamePerson(string? a, string? b)
    {
        if (string.IsNullOrWhiteSpace(a) || string.IsNullOrWhiteSpace(b)) return false;
        if (Normalize(a) is var na && na.Length > 0 && na == Normalize(b)) return true;
        var (ca, ia) = PersonParts(a);
        var (cb, ib) = PersonParts(b);
        if (ca.Length < 5 || ca != cb) return false;
        return ia.Length == 0 || ib.Length == 0 || ia == ib;
    }

    private static (string core, string initials) PersonParts(string s)
    {
        var toks = Regex.Split(s.ToLowerInvariant(), "[^a-z0-9]+").Where(t => t.Length > 0).ToList();
        var core = string.Concat(toks.Where(t => t.Length > 1));
        var ini  = string.Concat(toks.Where(t => t.Length == 1).OrderBy(t => t));
        return (core, ini);
    }

    public static bool SameDealer(string? a, string? b)
    {
        var na = Normalize(a);
        return na.Length > 0 && na == Normalize(b);
    }

    public static async Task<DealerTeamMapping?> FindMappingAsync(
        AppDbContext db, string? dealerName, string? dealerCode = null)
    {
        var rows = await db.Set<DealerTeamMapping>().AsNoTracking().ToListAsync();

        if (!string.IsNullOrWhiteSpace(dealerCode))
        {
            var byCode = rows.FirstOrDefault(r =>
                string.Equals(r.DealerCode?.Trim(), dealerCode.Trim(), StringComparison.OrdinalIgnoreCase));
            if (byCode is not null) return byCode;
        }

        var key = Normalize(dealerName);
        if (key.Length == 0) return null;
        var matches = rows.Where(r => Normalize(r.DealerName) == key).ToList();
        return matches.Count == 1 ? matches[0] : null;   // ambiguous → null, never guess
    }

    public static List<string> TeamEmails(DealerTeamMapping? m) =>
        m is null ? new List<string>() :
        new[] { m.RsmEmail, m.TsmEmail, m.CommandoEmail }
            .SelectMany(e => (e ?? "").Split(',', ';'))
            .Select(e => e.Trim())
            .Where(e => e.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
}
