#!/bin/sh
set -e

echo "Waiting for Postgres..."
until nc -z db 5432 2>/dev/null; do
  sleep 1
done
echo "Postgres is ready."

# Data migration: if an existing database has the old plaintext 'token' column on
# Voter, backfill a SHA-256 'tokenHash' before db push drops the original column.
# This script is a no-op on fresh installs (table doesn't exist yet).
echo "Running pre-push data migrations..."
node -e "
const { Client } = require('pg');
async function main() {
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    const hasToken = await c.query(
      \"SELECT 1 FROM information_schema.columns WHERE table_name='Voter' AND column_name='token' LIMIT 1\"
    );
    if (hasToken.rowCount > 0) {
      await c.query('ALTER TABLE \"Voter\" ADD COLUMN IF NOT EXISTS \"tokenHash\" TEXT');
      await c.query(
        'UPDATE \"Voter\" SET \"tokenHash\" = encode(sha256(token::bytea), \\'hex\\') WHERE \"tokenHash\" IS NULL'
      );
      console.log('Voter.token → Voter.tokenHash backfill complete');
    }
  } catch (e) {
    // Table does not exist yet (fresh install) — safe to ignore
  }
  await c.end();
}
main().catch(err => { console.error('Pre-push migration error:', err); process.exit(1); });
"

echo "Running pre-push migration: voter token history backfill..."
node -e "
const { Client } = require('pg');
async function main() {
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    const hasTokenHash = await c.query(
      \"SELECT 1 FROM information_schema.columns WHERE table_name='Voter' AND column_name='tokenHash' LIMIT 1\"
    );
    const hasHistory = await c.query(
      \"SELECT 1 FROM information_schema.tables WHERE table_name='VoterTokenHistory' LIMIT 1\"
    );
    if (hasTokenHash.rowCount > 0 && hasHistory.rowCount === 0) {
      await c.query(\`
        CREATE TABLE \"VoterTokenHistory\" (
          \"id\" TEXT PRIMARY KEY,
          \"voterId\" TEXT NOT NULL REFERENCES \"Voter\"(\"id\") ON DELETE CASCADE,
          \"tokenHash\" TEXT NOT NULL UNIQUE,
          \"createdAt\" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      \`);
      await c.query('CREATE INDEX \"VoterTokenHistory_voterId_idx\" ON \"VoterTokenHistory\"(\"voterId\")');
      await c.query(\`
        INSERT INTO \"VoterTokenHistory\" (\"id\", \"voterId\", \"tokenHash\", \"createdAt\")
        SELECT
          'mig_' || md5(\"id\" || '_' || \"tokenHash\"),
          \"id\",
          \"tokenHash\",
          COALESCE(\"invitedAt\", NOW())
        FROM \"Voter\"
        WHERE \"tokenHash\" IS NOT NULL
      \`);
      console.log('Voter.tokenHash to VoterTokenHistory backfill complete');
    }
  } catch (e) {
    // Table does not exist yet (fresh install) - safe to ignore
  }
  await c.end();
}
main().catch(err => { console.error('Pre-push history migration error:', err); process.exit(1); });
"

echo "Running pre-push migration: QuestionType WRITE_IN → COMMENT rename..."
node -e "
const { Client } = require('pg');
async function main() {
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    const hasOld = await c.query(
      \"SELECT 1 FROM pg_enum e JOIN pg_type t ON e.enumtypid=t.oid WHERE t.typname='QuestionType' AND e.enumlabel='WRITE_IN' LIMIT 1\"
    );
    const hasNew = await c.query(
      \"SELECT 1 FROM pg_enum e JOIN pg_type t ON e.enumtypid=t.oid WHERE t.typname='QuestionType' AND e.enumlabel='COMMENT' LIMIT 1\"
    );
    if (hasOld.rowCount > 0 && hasNew.rowCount === 0) {
      await c.query('ALTER TYPE \"QuestionType\" RENAME VALUE \\'WRITE_IN\\' TO \\'COMMENT\\'');
      console.log('QuestionType WRITE_IN → COMMENT rename complete');
    } else {
      console.log('QuestionType WRITE_IN → COMMENT: no action needed');
    }
  } catch (e) {
    // Type does not exist yet (fresh install) — safe to ignore
  }
  await c.end();
}
main().catch(err => { console.error('Pre-push enum migration error:', err); process.exit(1); });
"

echo "Running pre-push migration: AdminUser.global backfill..."
# Per-election permissions: ORGANIZER/VIEWER accounts are scoped to assigned elections
# unless AdminUser.global is true. The column defaults to false, so add it here first and
# mark every existing ORGANIZER/VIEWER global; otherwise db push would add it as false and
# they would lose access. Runs only while the column is missing (once per install).
node -e "
const { Client } = require('pg');
async function main() {
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    const hasTable = await c.query(
      \"SELECT 1 FROM information_schema.tables WHERE table_name='AdminUser' LIMIT 1\"
    );
    const hasColumn = await c.query(
      \"SELECT 1 FROM information_schema.columns WHERE table_name='AdminUser' AND column_name='global' LIMIT 1\"
    );
    if (hasTable.rowCount > 0 && hasColumn.rowCount === 0) {
      await c.query('BEGIN');
      await c.query('ALTER TABLE \"AdminUser\" ADD COLUMN \"global\" BOOLEAN NOT NULL DEFAULT false');
      const r = await c.query(
        \"UPDATE \\\"AdminUser\\\" SET \\\"global\\\" = true WHERE role IN ('ORGANIZER', 'VIEWER')\"
      );
      await c.query('COMMIT');
      console.log('AdminUser.global backfill complete: ' + r.rowCount + ' account(s) set to all elections');
    } else {
      console.log('AdminUser.global backfill: no action needed');
    }
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  }
  await c.end();
}
main().catch(err => { console.error('Pre-push global backfill error:', err); process.exit(1); });
"

echo "Running pre-push migration: ballot secrecy scrub..."
# Ballot secrecy (lib/ballotRows.ts): Vote and BallotReceipt rows must not record
# when, or in what order, a ballot was cast, because Voter.votedAt is written in
# the same transaction. For rows stored before this fix: clear createdAt, replace
# the time-ordered cuid ids with random UUIDs, reduce a superseded receipt to a
# dateless marker (dropping the replaced ballot's hash and id), and rewrite
# every row in random order (which also gives them one shared transaction id).
# The schema now has createdAt optional with no default; this makes the column
# match first. Runs only while Vote.createdAt is still
# NOT NULL, i.e. once per install. Contents and tally hashes are unchanged.
node - <<'NODE'
const { Client } = require('pg');
async function main() {
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  const col = async (t, name) => (await c.query(
    "SELECT is_nullable FROM information_schema.columns WHERE table_name = $1 AND column_name = $2", [t, name]
  )).rows[0];
  const vCreated = await col('Vote', 'createdAt');
  if (!vCreated || vCreated.is_nullable !== 'NO') {
    console.log('Ballot secrecy scrub: no action needed');
    await c.end();
    return;
  }
  const tables = [['Vote', '"electionId", "id"']];
  if (await col('BallotReceipt', 'createdAt')) tables.push(['BallotReceipt', '"electionId", "receiptCode"']);
  try {
    await c.query('BEGIN');
    for (const [t, order] of tables) {
      await c.query(`ALTER TABLE "${t}" ALTER COLUMN "createdAt" DROP NOT NULL, ALTER COLUMN "createdAt" DROP DEFAULT`);
      await c.query(`UPDATE "${t}" SET "createdAt" = NULL, "id" = gen_random_uuid()::text`);
      if (t === 'BallotReceipt' && await col('BallotReceipt', 'supersededAt')) {
        // Superseded receipts keep only the fact (SUPERSEDED_MARKER etc. in lib/ballotRows.ts).
        const clearBallotId = (await col('BallotReceipt', 'ballotId')) ? ', "ballotId" = NULL' : '';
        await c.query(`UPDATE "BallotReceipt" SET "supersededAt" = '1970-01-01T00:00:00Z', "ballotHash" = 'superseded'${clearBallotId} WHERE "supersededAt" IS NOT NULL`);
      }
      await c.query(`CREATE TEMP TABLE "_scrub_${t}" ON COMMIT DROP AS SELECT * FROM "${t}"`);
      await c.query(`DELETE FROM "${t}"`);
      const r = await c.query(`INSERT INTO "${t}" SELECT * FROM "_scrub_${t}" ORDER BY ${order}`);
      console.log(`Ballot secrecy scrub: ${t}: ${r.rowCount} row(s) rewritten`);
    }
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  }
  // Remove the old row versions now rather than at the next autovacuum.
  for (const [t] of tables) await c.query(`VACUUM "${t}"`).catch(() => {});
  await c.end();
}
main().catch(err => { console.error('Pre-push ballot secrecy scrub error:', err); process.exit(1); });
NODE

echo "Applying database schema..."
node node_modules/prisma/build/index.js db push --accept-data-loss
echo "Schema applied."

echo "Starting VoteHost Elections..."
exec node server.js
