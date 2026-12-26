/* ============================================================================================
   Proposals_FixTeamFromMapping_20261221.sql                                  BGauss BTL · 21.12.2026
   Copies RSM / TSM / Commando (and a missing Dealer Code / Dealer Email) from Admin → Dealer Mapping
   onto every proposal, using the SAME matching rules as the portal (DealerNameMatcher, 21.12.2026):
     1. Dealer Code first; otherwise the dealer name with only letters/digits ("Divya E V Corporation Llp"
        = "Divya EV Corporation LLP").
     2. Active mapping rows win over inactive ones.
     3. Several rows for the same dealer → the one with an RSM email, then the most recently updated.
     4. A field that is empty in the mapping (e.g. no Commando) keeps the proposal's existing value.
     5. Same name but DIFFERENT dealers (different RSM emails, no code to tell them apart) → NOT touched;
        listed as AMBIGUOUS so the mapping can be cleaned up first.
   Run step 1 (preview) first. Step 2 runs inside a transaction: check the counts, then COMMIT or ROLLBACK.
   ============================================================================================ */
SET NOCOUNT ON;

IF OBJECT_ID('tempdb..#Fix') IS NOT NULL DROP TABLE #Fix;

;WITH M AS (
    SELECT m.Id, m.DealerName, NULLIF(LTRIM(RTRIM(m.DealerCode)), '') AS DealerCode, m.Rsm, m.RsmEmail, m.Tsm, m.Commando,
           m.DealerEmail, m.IsActive, m.UpdatedAt,
           LOWER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
               m.DealerName,' ',''),'.',''),'-',''),'''',''),'&',''),',',''),'(',''),')',''),'/',''),'_',''),CHAR(9),'')) AS NKey
    FROM dbo.DealerTeamMappings m
),
P AS (
    SELECT p.Id, p.TokenNumber, p.DealerName, NULLIF(LTRIM(RTRIM(p.DealerCode)), '') AS DealerCode,
           p.RsmName, p.TsmName, p.CommandoName, p.DealerEmail, p.Month, p.Year, p.Status,
           LOWER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
               p.DealerName,' ',''),'.',''),'-',''),'''',''),'&',''),',',''),'(',''),')',''),'/',''),'_',''),CHAR(9),'')) AS NKey
    FROM dbo.Proposals p
),
C AS (   -- candidate mapping rows per proposal
    SELECT P.Id AS ProposalId, M.*,
           CASE WHEN P.DealerCode IS NOT NULL AND M.DealerCode = P.DealerCode THEN 1 ELSE 0 END AS ByCode
    FROM P JOIN M ON (P.DealerCode IS NOT NULL AND M.DealerCode = P.DealerCode) OR M.NKey = P.NKey
),
R AS (   -- rank: code match → active → has RSM email → newest
    SELECT C.*,
           ROW_NUMBER() OVER (PARTITION BY C.ProposalId
                              ORDER BY C.ByCode DESC, C.IsActive DESC,
                                       CASE WHEN NULLIF(C.RsmEmail,'') IS NULL THEN 0 ELSE 1 END DESC, C.UpdatedAt DESC) AS rn,
           MAX(C.ByCode)   OVER (PARTITION BY C.ProposalId) AS AnyCode,
           MAX(CAST(C.IsActive AS int)) OVER (PARTITION BY C.ProposalId) AS AnyActive
    FROM C
),
A AS (   -- ambiguity check among the rows that would be considered (same rules as the portal)
    SELECT R.ProposalId,
           COUNT(*)                                                         AS PoolRows,
           COUNT(DISTINCT LOWER(NULLIF(R.DealerCode,'')))                   AS Codes,
           SUM(CASE WHEN NULLIF(R.DealerCode,'') IS NULL THEN 1 ELSE 0 END) AS NoCode,
           COUNT(DISTINCT LOWER(NULLIF(R.RsmEmail,'')))                     AS Rsms,
           SUM(CASE WHEN NULLIF(R.RsmEmail,'') IS NULL THEN 1 ELSE 0 END)   AS NoRsm
    FROM R
    WHERE R.AnyCode = 0 AND (R.AnyActive = 0 OR R.IsActive = 1)
    GROUP BY R.ProposalId
)
SELECT P.Id, P.TokenNumber, P.DealerName, P.Month, P.Year, P.Status,
       P.RsmName AS OldRsm, P.TsmName AS OldTsm, P.CommandoName AS OldCommando, P.DealerCode AS OldCode, P.DealerEmail AS OldDealerEmail,
       R.Id AS MapId, R.DealerName AS MapDealer,
       COALESCE(NULLIF(R.Rsm,''), P.RsmName)           AS NewRsm,        -- empty in mapping → keep what the proposal has
       COALESCE(NULLIF(R.Tsm,''), P.TsmName)           AS NewTsm,
       COALESCE(NULLIF(R.Commando,''), P.CommandoName) AS NewCommando,
       COALESCE(P.DealerCode, R.DealerCode) AS NewCode,
       COALESCE(NULLIF(P.DealerEmail,''), R.DealerEmail) AS NewDealerEmail,
       CASE
         WHEN R.Id IS NULL THEN 'NO MAPPING'
         WHEN R.AnyCode = 0 AND A.PoolRows > 1
              AND NOT ((A.Codes = 1 AND A.NoCode = 0) OR (A.Rsms = 1 AND A.NoRsm = 0)) THEN 'AMBIGUOUS'
         WHEN (NULLIF(R.Rsm,'')      IS NOT NULL AND ISNULL(P.RsmName,'')      <> R.Rsm)
           OR (NULLIF(R.Tsm,'')      IS NOT NULL AND ISNULL(P.TsmName,'')      <> R.Tsm)
           OR (NULLIF(R.Commando,'') IS NOT NULL AND ISNULL(P.CommandoName,'') <> R.Commando)
           OR (P.DealerCode IS NULL AND R.DealerCode IS NOT NULL)
           OR (NULLIF(P.DealerEmail,'') IS NULL AND R.DealerEmail IS NOT NULL) THEN 'UPDATE'
         ELSE 'OK'
       END AS Action
INTO #Fix
FROM P
LEFT JOIN R ON R.ProposalId = P.Id AND R.rn = 1
LEFT JOIN A ON A.ProposalId = P.Id;

/* ── STEP 1 · PREVIEW ─────────────────────────────────────────────────────────────────────── */
SELECT Action, COUNT(*) AS Proposals FROM #Fix GROUP BY Action ORDER BY Action;

SELECT TokenNumber, DealerName, Month, Year, Status,
       OldRsm, NewRsm, OldTsm, NewTsm, OldCommando, NewCommando, OldCode, NewCode, MapId, MapDealer
FROM #Fix WHERE Action = 'UPDATE' ORDER BY DealerName, Year, Month;

-- Fix these in Dealer Mapping first (add the dealer, or give same-name dealers a Dealer Code):
SELECT Action, TokenNumber, DealerName, Month, Year, OldRsm FROM #Fix
WHERE Action IN ('NO MAPPING','AMBIGUOUS') ORDER BY Action, DealerName;

/* ── STEP 2 · UPDATE (inside a transaction) ───────────────────────────────────────────────── */
BEGIN TRAN;

UPDATE p
SET p.RsmName      = f.NewRsm,
    p.TsmName      = f.NewTsm,
    p.CommandoName = f.NewCommando,
    p.DealerCode   = f.NewCode,
    p.DealerEmail  = f.NewDealerEmail
FROM dbo.Proposals p
JOIN #Fix f ON f.Id = p.Id
WHERE f.Action = 'UPDATE';

SELECT @@ROWCOUNT AS ProposalsUpdated;   -- must equal the UPDATE count from step 1

/* ── STEP 3 · VERIFY (example: Divya) ─────────────────────────────────────────────────────── */
SELECT TokenNumber, DealerName, DealerCode, RsmName, TsmName, CommandoName, DealerEmail
FROM dbo.Proposals WHERE DealerName LIKE '%Divya%';

-- COMMIT;     -- run this if the numbers look right
-- ROLLBACK;   -- or this to undo
