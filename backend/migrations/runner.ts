import { createHash } from 'crypto';
import type { PoolClient } from 'pg';
import { getPoolInstance } from '../db-client';
import type { Migration } from './types';
import { migrations as registeredMigrations } from './index';

// Fixed key for pg_advisory_lock: two containers booting at once must not both apply a migration.
const MIGRATION_LOCK_KEY = 727_1107;
const ID_PATTERN = /^\d{4}_[a-z0-9_]+$/;

type Logger = Pick<Console, 'info' | 'warn' | 'error'>;
type Connectable = { connect(): Promise<PoolClient> };

export interface MigrationOptions {
  pool?: Connectable;
  migrations?: Migration[];
  logger?: Logger;
}

export interface MigrationStatusEntry {
  id: string;
  state: 'applied' | 'pending' | 'checksum-mismatch' | 'unknown';
  appliedAt: string | null;
}

interface AppliedRow { id: string; checksum: string | null; applied_at: string | Date | null }

export function checksumOf(migration: Migration): string | null {
  return typeof migration.up === 'string'
    ? createHash('sha256').update(migration.up).digest('hex')
    : null;
}

export function validateRegistry(list: Migration[]): void {
  const seen = new Set<string>();
  let previous = '';
  for (const m of list) {
    if (!ID_PATTERN.test(m.id)) throw new Error(`[migrations] Invalid migration id "${m.id}" (expected NNNN_snake_name)`);
    if (seen.has(m.id)) throw new Error(`[migrations] Duplicate migration id "${m.id}"`);
    if (m.id <= previous) throw new Error(`[migrations] Migration "${m.id}" is out of order after "${previous}"`);
    seen.add(m.id);
    previous = m.id;
  }
}

async function ensureTable(client: PoolClient): Promise<void> {
  await client.query(`
CREATE TABLE IF NOT EXISTS schema_migrations (
  id          TEXT PRIMARY KEY,
  checksum    TEXT,
  applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  duration_ms INTEGER
)`);
}

async function readApplied(client: PoolClient): Promise<Map<string, AppliedRow>> {
  const result = await client.query(`SELECT id, checksum, applied_at FROM schema_migrations ORDER BY id`);
  return new Map((result.rows as AppliedRow[]).map((row) => [row.id, row]));
}

function toIso(value: string | Date | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function classify(list: Migration[], applied: Map<string, AppliedRow>): MigrationStatusEntry[] {
  const known = new Set(list.map((m) => m.id));
  const entries: MigrationStatusEntry[] = list.map((m) => {
    const row = applied.get(m.id);
    if (!row) return { id: m.id, state: 'pending', appliedAt: null };
    const expected = checksumOf(m);
    const drifted = expected !== null && row.checksum !== null && row.checksum !== expected;
    return { id: m.id, state: drifted ? 'checksum-mismatch' : 'applied', appliedAt: toIso(row.applied_at) };
  });
  for (const [id, row] of applied) {
    if (!known.has(id)) entries.push({ id, state: 'unknown', appliedAt: toIso(row.applied_at) });
  }
  return entries;
}

async function withLockedClient<T>(options: MigrationOptions, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const pool = options.pool ?? getPoolInstance();
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    try {
      await ensureTable(client);
      return await fn(client);
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}

/** Applies every pending migration in order, each in its own transaction. Returns the ids applied. */
export async function runMigrations(options: MigrationOptions = {}): Promise<string[]> {
  const list = options.migrations ?? registeredMigrations;
  const logger = options.logger ?? console;
  validateRegistry(list);

  return withLockedClient(options, async (client) => {
    const entries = classify(list, await readApplied(client));
    const drifted = entries.filter((e) => e.state === 'checksum-mismatch').map((e) => e.id);
    if (drifted.length) {
      // Fail hard: an applied migration was edited, so this database no longer matches the code's history.
      throw new Error(`[migrations] Applied migration(s) changed since they ran: ${drifted.join(', ')}. ` +
        'Revert the edit and put the change in a new migration.');
    }
    const unknown = entries.filter((e) => e.state === 'unknown').map((e) => e.id);
    if (unknown.length) {
      // Warn only: rolling back to an older image must still boot against a newer (additive) schema.
      logger.warn('[migrations] Database has migrations this build does not know (newer build ran here?)', { unknown });
    }

    const pending = list.filter((m) => entries.find((e) => e.id === m.id)?.state === 'pending');
    if (!pending.length) {
      logger.info('[migrations] Schema up to date', { latest: list[list.length - 1]?.id ?? null });
      return [];
    }

    const applied: string[] = [];
    for (const migration of pending) {
      const started = Date.now();
      logger.info('[migrations] Applying', { id: migration.id });
      await client.query('BEGIN');
      try {
        if (typeof migration.up === 'string') {
          await client.query(migration.up);
        } else {
          await migration.up(client);
        }
        const durationMs = Date.now() - started;
        await client.query(
          'INSERT INTO schema_migrations (id, checksum, duration_ms) VALUES ($1, $2, $3)',
          [migration.id, checksumOf(migration), durationMs]
        );
        await client.query('COMMIT');
        logger.info('[migrations] Applied', { id: migration.id, durationMs });
        applied.push(migration.id);
      } catch (error) {
        await client.query('ROLLBACK');
        logger.error('[migrations] Failed, rolled back', { id: migration.id, error });
        throw new Error(`[migrations] ${migration.id} failed: ${(error as Error).message}`);
      }
    }
    return applied;
  });
}

/** Read-only overview for the CLI; takes the lock only to create the history table if missing. */
export async function getMigrationStatus(options: MigrationOptions = {}): Promise<MigrationStatusEntry[]> {
  const list = options.migrations ?? registeredMigrations;
  validateRegistry(list);
  return withLockedClient(options, async (client) => classify(list, await readApplied(client)));
}
