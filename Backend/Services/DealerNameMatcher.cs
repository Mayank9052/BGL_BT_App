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

    // [BTL-2026-12-21] titles are not part of the name: "Mr. Saurabh Jauhari" == "Saurabh Jauhari"
    private static readonly HashSet<string> Titles = new() { "mr", "mrs", "ms", "miss", "dr", "shri", "smt" };

    private static (string core, string initials) PersonParts(string s)
    {
        var toks = Regex.Split(s.ToLowerInvariant(), "[^a-z0-9]+").Where(t => t.Length > 0 && !Titles.Contains(t)).ToList();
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
            var byCode = Pick(rows.Where(r =>
                string.Equals(r.DealerCode?.Trim(), dealerCode.Trim(), StringComparison.OrdinalIgnoreCase)).ToList(),
                sameCodeIsSameDealer: true);
            if (byCode is not null) return byCode;
        }

        var key = Normalize(dealerName);
        if (key.Length == 0) return null;
        return Pick(rows.Where(r => Normalize(r.DealerName) == key).ToList(), sameCodeIsSameDealer: false);
    }

    // [BTL-2026-12-21] Several Dealer Mapping rows can carry the same dealer (e.g. "Divya E V Corporation Llp"
    // and "Divya EV Corporation LLP" — both CUS0588). Before, any second row made the match "ambiguous" and the
    // proposal showed "RSM not mapped". Now:
    //   1. Inactive rows are ignored when an active one exists.
    //   2. Rows that are clearly the same dealer (same dealer code, or same RSM email) → the most recently
    //      updated one (with an RSM email preferred).
    //   3. Rows that are really different dealers with the same name → still no match (never guess).
    private static DealerTeamMapping? Pick(List<DealerTeamMapping> matches, bool sameCodeIsSameDealer)
    {
        if (matches.Count == 0) return null;
        if (matches.Count == 1) return matches[0];
        var active = matches.Where(r => r.IsActive).ToList();
        var pool = active.Count > 0 ? active : matches;
        if (pool.Count == 1) return pool[0];

        static List<string> Distinct(IEnumerable<string?> v) => v
            .Select(x => (x ?? "").Trim().ToLowerInvariant()).Where(x => x.Length > 0).Distinct().ToList();
        var codes = Distinct(pool.Select(r => r.DealerCode));
        var rsms  = Distinct(pool.Select(r => r.RsmEmail));
        var sameDealer = sameCodeIsSameDealer
            || (codes.Count == 1 && pool.All(r => !string.IsNullOrWhiteSpace(r.DealerCode)))   // every row has the same code
            || (rsms.Count == 1 && pool.All(r => !string.IsNullOrWhiteSpace(r.RsmEmail)));     // every row has the same RSM
        if (!sameDealer) return null;

        return pool.OrderByDescending(r => !string.IsNullOrWhiteSpace(r.RsmEmail))
                   .ThenByDescending(r => r.UpdatedAt)
                   .First();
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
