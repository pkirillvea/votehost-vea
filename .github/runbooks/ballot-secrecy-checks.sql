-- Ballot-secrecy deploy checks (.github/runbooks/ballot-secrecy-deploy.md).
-- Read-only: the session refuses writes. Run with psql against the app database.
-- Before the deploy, section 10 errors (the column doesn't exist yet); that's expected.
SET default_transaction_read_only = on;
\pset footer off
\echo '== 1. Schema: Vote/BallotReceipt createdAt nullable (YES = scrub ran); ballotRewritePending column exists'
SELECT table_name, column_name, is_nullable, column_default
  FROM information_schema.columns
 WHERE (table_name IN ('Vote','BallotReceipt') AND column_name = 'createdAt')
    OR (table_name = 'Election' AND column_name = 'ballotRewritePending')
 ORDER BY 1, 2;

\echo '== 2. Cast times left on ballot rows (expect 0, 0)'
SELECT (SELECT count(*) FROM "Vote" WHERE "createdAt" IS NOT NULL) AS votes_with_time,
       (SELECT count(*) FROM "BallotReceipt" WHERE "createdAt" IS NOT NULL) AS receipts_with_time;

\echo '== 3. Row ids that are not random UUIDs, i.e. time-ordered cuids (expect 0, 0)'
SELECT (SELECT count(*) FROM "Vote" WHERE id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') AS vote_ids_not_uuid,
       (SELECT count(*) FROM "BallotReceipt" WHERE id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') AS receipt_ids_not_uuid;

\echo '== 4. Superseded receipts: all must be the dateless marker with no hash or ballot id (expect bad = 0, distinct_values <= 1)'
SELECT count(*) AS superseded,
       count(*) FILTER (WHERE "supersededAt" <> '1970-01-01T00:00:00Z' OR "ballotHash" <> 'superseded' OR "ballotId" IS NOT NULL) AS bad,
       count(DISTINCT "supersededAt") AS distinct_values
  FROM "BallotReceipt" WHERE "supersededAt" IS NOT NULL;

\echo '== 5. Voters sharing a Postgres transaction id (xmin) with a ballot row of their election (expect 0, 0)'
SELECT (SELECT count(DISTINCT v.id) FROM "Voter" v JOIN "Vote" b ON b."electionId" = v."electionId" AND b.xmin = v.xmin) AS voters_xmin_eq_vote,
       (SELECT count(DISTINCT v.id) FROM "Voter" v JOIN "BallotReceipt" r ON r."electionId" = v."electionId" AND r.xmin = v.xmin) AS voters_xmin_eq_receipt;

\echo '== 6. Distinct transaction ids among ballot rows, per election (right after the deploy, 1 per table for elections with ballots; votes cast after the deploy add more until close)'
SELECT e.status, e.id AS election,
       (SELECT count(*) FROM "Vote" b WHERE b."electionId" = e.id) AS votes,
       (SELECT count(DISTINCT b.xmin::text) FROM "Vote" b WHERE b."electionId" = e.id) AS vote_xmins,
       (SELECT count(*) FROM "BallotReceipt" r WHERE r."electionId" = e.id) AS receipts,
       (SELECT count(DISTINCT r.xmin::text) FROM "BallotReceipt" r WHERE r."electionId" = e.id) AS receipt_xmins
  FROM "Election" e
 WHERE EXISTS (SELECT 1 FROM "Vote" b WHERE b."electionId" = e.id)
 ORDER BY e.status, e.id;

\echo '== 7. Dead row versions per the statistics collector (informational: the counter can lag behind a VACUUM)'
SELECT relname, n_live_tup, n_dead_tup, last_vacuum, last_autovacuum
  FROM pg_stat_user_tables WHERE relname IN ('Vote','BallotReceipt') ORDER BY relname;

\echo '== 8. Replacements made before the upgrade whose voter is still named by votedAt (informational: known residual, see SECURITY.md; reveals only that the voter replaced)'
SELECT count(*) AS replacements_naming_a_voter
  FROM "ActivityLog" a
 WHERE a.action = 'ballot.replaced'
   AND EXISTS (SELECT 1 FROM "Voter" v WHERE v."electionId" = a."electionId"
                AND abs(extract(epoch FROM (v."votedAt" - a."createdAt"))) < 0.25);

\echo '== 9. Published tally hashes of closed elections (must be identical before and after)'
SELECT id, status, "tallyHash" FROM "Election" WHERE "tallyHash" IS NOT NULL ORDER BY id;

\echo '== 10. Elections still waiting for their close-time rewrite (expect 0 rows; errors before the deploy, when the column is not there yet)'
SELECT id, status FROM "Election" WHERE "ballotRewritePending";
