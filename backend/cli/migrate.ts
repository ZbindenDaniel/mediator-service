// Schema migrations (backend/migrations). The server also applies pending ones on startup.
//   npm run db:migrate   apply pending migrations
//   npm run db:status    list applied / pending migrations
import { getMigrationStatus, runMigrations } from '../migrations/runner';
import { closePool } from '../db-client';

async function main(command: string): Promise<void> {
  if (command === 'status') {
    const entries = await getMigrationStatus();
    for (const e of entries) console.log(`${e.state.padEnd(17)} ${e.id}${e.appliedAt ? `  (${e.appliedAt})` : ''}`);
    if (entries.some((e) => e.state === 'checksum-mismatch')) process.exitCode = 1;
    return;
  }
  if (command === 'up') {
    const applied = await runMigrations();
    console.log(applied.length ? `[db:migrate] applied ${applied.join(', ')}` : '[db:migrate] nothing to apply');
    return;
  }
  console.error(`[db] unknown command "${command}" (use "up" or "status")`);
  process.exitCode = 2;
}

main(process.argv[2] ?? 'up')
  .catch((err) => { console.error('[db] migration command failed', err); process.exitCode = 1; })
  .finally(() => closePool());
