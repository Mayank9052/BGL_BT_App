/* ════════════════════════════════════════════════════════════════════════════
   PostActivity_ActualBudget_20261212.sql          BGauss BTL · 12.12.2026
   Run on RDS BEFORE deploying the new Backend (the project has no EF migrations).
   Safe to re-run.
   ════════════════════════════════════════════════════════════════════════════ */

/* 1 — Actual expense entered in the post-activity section */
IF COL_LENGTH('dbo.ProposalActivities', 'ActualBudget') IS NULL
    ALTER TABLE dbo.ProposalActivities ADD ActualBudget decimal(18,2) NULL;
GO

/* 2 — Last "missing post-activity details" mail (limits it to one mail a day) */
IF COL_LENGTH('dbo.ProposalActivities', 'MissingInfoMailAt') IS NULL
    ALTER TABLE dbo.ProposalActivities ADD MissingInfoMailAt datetimeoffset NULL;
GO

/* 3 — Verify: expect 2 */
SELECT COUNT(*) AS NewColumnsFound
FROM sys.columns
WHERE object_id = OBJECT_ID('dbo.ProposalActivities')
  AND name IN ('ActualBudget', 'MissingInfoMailAt');
