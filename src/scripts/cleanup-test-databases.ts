/**
 * Sweeps and drops every leftover `sellos-test-*` scratch database — the
 * per-run, per-process databases `src/services/__test-helpers__/db.ts`
 * creates (named `sellos-test-<suffix>-<pid>`) for each `*.test.ts` file.
 *
 * Why this exists: each test file's own `after()` hook already calls
 * `disconnectTestDatabase()`, which drops its own scratch database before
 * disconnecting. In practice this sometimes doesn't take effect — no test
 * or hook ever reports a failure when it happens, the drop simply doesn't
 * persist for that one process, intermittently, even in isolation and even
 * under normal (non-concurrent) load. The exact mechanism wasn't pinned
 * down (suspected: a process-exit race on Windows between the local mongod
 * round trip and the test runner's own process teardown) — rather than
 * chase an intermittent, seemingly environment-level timing race, this
 * script makes cleanup deterministic instead: run it and every stale
 * scratch database is gone, regardless of why any individual run's
 * in-process teardown didn't take effect.
 *
 * Wired as both `pretest` and `posttest` (package.json) — `pretest` is what
 * actually guarantees bounded accumulation (it always runs before the next
 * suite, regardless of whether the previous run's own teardown succeeded or
 * whether that previous run even finished); `posttest` is a best-effort
 * immediate cleanup on top of that.
 *
 * SAFETY: only ever touches databases whose name starts with the literal
 * prefix `sellos-test-` — never `sellos` (the real dev/demo database),
 * never `admin`/`config`/`local`/`test`, and never any other project's
 * database that happens to share this local MongoDB instance.
 */
import mongoose from 'mongoose';
import { logger } from '../utils/logger';

const MONGO_HOST_URI = 'mongodb://127.0.0.1:27017/admin';
const STALE_DB_PREFIX = 'sellos-test-';

async function main(): Promise<void> {
  const connection = await mongoose.createConnection(MONGO_HOST_URI).asPromise();

  try {
    const admin = connection.db!.admin();
    const { databases } = await admin.listDatabases({ nameOnly: true });

    const staleNames = databases.map((d) => d.name).filter((name) => name.startsWith(STALE_DB_PREFIX));

    if (staleNames.length === 0) {
      logger.info('No stale sellos-test-* databases found.');
      return;
    }

    logger.info(`Dropping ${staleNames.length} stale sellos-test-* database(s)...`);
    for (const name of staleNames) {
      // Belt-and-suspenders: the filter above already guarantees this, but
      // never drop anything that isn't unambiguously a scratch test database.
      if (!name.startsWith(STALE_DB_PREFIX) || name === 'sellos') {
        continue;
      }
      await connection.useDb(name, { useCache: false }).dropDatabase();
      logger.info(`  dropped ${name}`);
    }
    logger.info(`Done — dropped ${staleNames.length} stale database(s).`);
  } finally {
    await connection.close();
  }
}

main().catch((error) => {
  // Never fail the npm lifecycle over cleanup — a mongod that's unreachable
  // here means the actual test run will fail on its own with a clearer error.
  logger.error('Stale test-database cleanup failed (non-fatal)', error);
});
