import fs from 'fs';
import path from 'path';
import type { PoolClient } from 'pg';
import { checksumOf, getMigrationStatus, runMigrations, validateRegistry } from '../runner';
import { migrations } from '../index';
import type { Migration } from '../types';

// Checksums of migrations that have shipped. Production refuses to boot when an applied migration's
// checksum changes, so CI must fail first. Add an entry when a new migration ships; never change one.
const SHIPPED_CHECKSUMS: Record<string, string> = {
  '0001_baseline': '71566d41a719ee1b5a6dc006874b7358f7f48f178b67468849d632a4e8de0ef7',
  '0002_backfill_item_location': '0d311c61cbb09767d9b2a0af2f05abef392abe50df02a02dc007254473fffef0',
};

const quietLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

/** In-memory stand-in for one pg connection: tracks schema_migrations and transaction boundaries. */
function fakePool(initial: Array<{ id: string; checksum: string | null }> = []) {
  const table = new Map(initial.map((r) => [r.id, { ...r, applied_at: '2026-01-01T00:00:00.000Z' }]));
  let pending: Array<{ id: string; checksum: string | null }> = [];
  const log: string[] = [];
  const client = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      const s = sql.trim();
      log.push(s.split(/\s+/).slice(0, 2).join(' '));
      if (s.startsWith('SELECT id, checksum')) return { rows: [...table.values()] };
      if (s.startsWith('INSERT INTO schema_migrations')) {
        pending.push({ id: params[0] as string, checksum: params[1] as string | null });
      } else if (s === 'COMMIT') {
        for (const r of pending) table.set(r.id, { ...r, applied_at: 'now' });
        pending = [];
      } else if (s === 'ROLLBACK') {
        pending = [];
      } else if (s.includes('BOOM')) {
        throw new Error('syntax error at BOOM');
      }
      return { rows: [] };
    }),
    release: jest.fn(),
  };
  return { pool: { connect: async () => client as unknown as PoolClient }, client, table, log };
}

const sqlMigration = (id: string, up = `SELECT '${id}'`): Migration => ({ id, up });

describe('migration registry', () => {
  it('is valid, ordered, and each id matches its file', () => {
    expect(() => validateRegistry(migrations)).not.toThrow();
    const files = fs.readdirSync(path.join(__dirname, '..'))
      .filter((f) => /^\d{4}_.*\.ts$/.test(f))
      .map((f) => f.replace(/\.ts$/, ''))
      .sort();
    expect(migrations.map((m) => m.id)).toEqual(files);
  });

  it('keeps shipped migrations byte-for-byte unchanged', () => {
    for (const [id, checksum] of Object.entries(SHIPPED_CHECKSUMS)) {
      const migration = migrations.find((m) => m.id === id);
      expect(migration).toBeDefined();
      expect(checksumOf(migration!)).toBe(checksum);
    }
  });

  it('rejects bad ids, duplicates and out-of-order entries', () => {
    expect(() => validateRegistry([sqlMigration('1_bad')])).toThrow(/Invalid/);
    expect(() => validateRegistry([sqlMigration('0001_a'), sqlMigration('0001_a')])).toThrow(/Duplicate/);
    expect(() => validateRegistry([sqlMigration('0002_b'), sqlMigration('0001_a')])).toThrow(/out of order/);
  });
});

describe('runMigrations', () => {
  it('applies pending migrations in order, each in its own transaction, under the advisory lock', async () => {
    const { pool, table, log, client } = fakePool();
    const applied = await runMigrations({ pool, migrations: [sqlMigration('0001_a'), sqlMigration('0002_b')], logger: quietLogger });
    expect(applied).toEqual(['0001_a', '0002_b']);
    expect([...table.keys()]).toEqual(['0001_a', '0002_b']);
    expect(log[0]).toBe('SELECT pg_advisory_lock($1)');
    expect(log[log.length - 1]).toBe('SELECT pg_advisory_unlock($1)');
    expect(log.filter((l) => l === 'BEGIN')).toHaveLength(2);
    expect(client.release).toHaveBeenCalled();
  });

  it('skips what is already applied', async () => {
    const first = sqlMigration('0001_a');
    const { pool } = fakePool([{ id: '0001_a', checksum: checksumOf(first) }]);
    expect(await runMigrations({ pool, migrations: [first, sqlMigration('0002_b')], logger: quietLogger })).toEqual(['0002_b']);
  });

  it('runs function migrations with the transaction client and stores no checksum', async () => {
    const up = jest.fn(async () => undefined);
    const { pool, table } = fakePool();
    await runMigrations({ pool, migrations: [{ id: '0001_code', up }], logger: quietLogger });
    expect(up).toHaveBeenCalledTimes(1);
    expect(table.get('0001_code')?.checksum).toBeNull();
  });

  it('rolls back and stops at a failing migration, leaving later ones pending', async () => {
    const { pool, table, log } = fakePool();
    await expect(runMigrations({
      pool,
      migrations: [sqlMigration('0001_a'), sqlMigration('0002_bad', 'BOOM'), sqlMigration('0003_c')],
      logger: quietLogger,
    })).rejects.toThrow('0002_bad failed: syntax error at BOOM');
    expect([...table.keys()]).toEqual(['0001_a']);
    expect(log).toContain('ROLLBACK');
    expect(log[log.length - 1]).toBe('SELECT pg_advisory_unlock($1)');
  });

  it('refuses to run when an applied migration was edited', async () => {
    const { pool, table } = fakePool([{ id: '0001_a', checksum: 'old' }]);
    await expect(runMigrations({ pool, migrations: [sqlMigration('0001_a'), sqlMigration('0002_b')], logger: quietLogger }))
      .rejects.toThrow(/changed since they ran: 0001_a/);
    expect(table.has('0002_b')).toBe(false);
  });

  it('only warns about migrations the build does not know (image rollback must still boot)', async () => {
    const first = sqlMigration('0001_a');
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const { pool } = fakePool([{ id: '0001_a', checksum: checksumOf(first) }, { id: '0009_newer', checksum: 'x' }]);
    await expect(runMigrations({ pool, migrations: [first], logger })).resolves.toEqual([]);
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('getMigrationStatus', () => {
  it('reports applied, pending, drifted and unknown entries', async () => {
    const a = sqlMigration('0001_a');
    const { pool } = fakePool([
      { id: '0001_a', checksum: checksumOf(a) },
      { id: '0002_b', checksum: 'drifted' },
      { id: '0009_newer', checksum: null },
    ]);
    const status = await getMigrationStatus({ pool, migrations: [a, sqlMigration('0002_b'), sqlMigration('0003_c')] });
    expect(status.map((e) => [e.id, e.state])).toEqual([
      ['0001_a', 'applied'],
      ['0002_b', 'checksum-mismatch'],
      ['0003_c', 'pending'],
      ['0009_newer', 'unknown'],
    ]);
  });
});
