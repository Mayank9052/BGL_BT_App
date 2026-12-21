/* ════════════════════════════════════════════════════════════════════════════
   PostActivity_Forfeit_20261215.sql               BGauss BTL · 15.12.2026
   Run on RDS BEFORE deploying the new Backend (no EF migrations). Safe to re-run.
   Needs PostActivity_ActualBudget_20261212.sql to have been run first.
   ════════════════════════════════════════════════════════════════════════════ */

IF COL_LENGTH('dbo.ProposalActivities', 'Forfeited') IS NULL
    ALTER TABLE dbo.ProposalActivities ADD Forfeited bit NOT NULL
        CONSTRAINT DF_ProposalActivities_Forfeited DEFAULT (0);
GO
IF COL_LENGTH('dbo.ProposalActivities', 'ForfeitReason') IS NULL
    ALTER TABLE dbo.ProposalActivities ADD ForfeitReason nvarchar(500) NULL;
GO
IF COL_LENGTH('dbo.ProposalActivities', 'ForfeitedBy') IS NULL
    ALTER TABLE dbo.ProposalActivities ADD ForfeitedBy nvarchar(300) NULL;
GO
IF COL_LENGTH('dbo.ProposalActivities', 'ForfeitedAt') IS NULL
    ALTER TABLE dbo.ProposalActivities ADD ForfeitedAt datetimeoffset NULL;
GO

/* Verify: expect 6 (2 from 12.12.2026 + 4 from today). If less than 6, run the 12.12.2026 script too. */
SELECT COUNT(*) AS PostActivityColumnsFound
FROM sys.columns
WHERE object_id = OBJECT_ID('dbo.ProposalActivities')
  AND name IN ('ActualBudget', 'MissingInfoMailAt', 'Forfeited', 'ForfeitReason', 'ForfeitedBy', 'ForfeitedAt');
