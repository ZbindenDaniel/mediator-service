// Reconciles Artikelnummern that differ only by leading zeros / whitespace ("14002" vs "014002") into the
// canonical form from models/artikel-nummer.ts. Run via `npm run artikelnummer:reconcile` (dry run) and
// `npm run artikelnummer:reconcile -- --apply`.
//
// Decisions (operator, 2026-12-21):
// - The canonical (padded) ref wins; only its empty fields are filled from the variant. Differing
//   values are reported, not merged.
// - One agentic run survives (agentic_runs is unique per number): approved > auto_approved > review >
//   anything else, then the newest; a tie keeps the canonical ref's run.
// - Two different ShopwareProductIds can't both survive: the variant's shop product is reported for
//   manual cleanup in Shopware.
// - The planner is pure (unit-tested); the DB part only executes a plan, all groups in one transaction.
import type { PoolClient } from 'pg';
import { normalizeArtikelNummer } from '../../models/artikel-nummer';
import { AGENTIC_RUN_STATUS_APPROVED, AGENTIC_RUN_STATUS_AUTO_APPROVED, AGENTIC_RUN_STATUS_REVIEW } from '../../models/agentic-statuses';

export type RefRow = { Artikel_Nummer: string } & Record<string, unknown>;

export interface RunRow {
  Id: number;
  Artikel_Nummer: string;
  Status: string;
  ReviewState?: string | null;
  LastModified: string;
}

export interface FieldConflict {
  column: string;
  kept: unknown;
  dropped: unknown;
}

export type ReconcileStep =
  | { kind: 'rename'; from: string; to: string; instances: number }
  | {
      kind: 'merge';
      from: string;
      to: string;
      instances: number;
      /** Columns of the canonical ref that are empty and get the variant's value. */
      fill: Record<string, unknown>;
      conflicts: FieldConflict[];
      /** Which ref's agentic run survives; 'none' when neither has one. */
      keepRun: 'to' | 'from' | 'none';
      /** The variant's Shopware product, left orphaned in the shop because the canonical ref has its own. */
      shopwareOrphan: string | null;
    };

export interface ReconcilePlan {
  steps: ReconcileStep[];
  /** Canonical numbers whose merge needs a human look (field conflicts, a run kept from the variant, a shop orphan). */
  needsReview: string[];
}

// Columns that are identity or sync bookkeeping, not article data.
const NON_DATA_COLUMNS = new Set(['Artikel_Nummer', 'LastSyncedAt']);

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
}

function sameValue(a: unknown, b: unknown): boolean {
  return String(a).trim() === String(b).trim();
}

const RUN_RANK: Record<string, number> = {
  [AGENTIC_RUN_STATUS_APPROVED]: 3,
  [AGENTIC_RUN_STATUS_AUTO_APPROVED]: 2,
  [AGENTIC_RUN_STATUS_REVIEW]: 1
};

/** True when the variant's run should replace the canonical ref's run. */
export function variantRunWins(canonical: RunRow | undefined, variant: RunRow | undefined): boolean {
  if (!variant) return false;
  if (!canonical) return true;
  const rc = RUN_RANK[canonical.Status] ?? 0;
  const rv = RUN_RANK[variant.Status] ?? 0;
  if (rv !== rc) return rv > rc;
  return variant.LastModified > canonical.LastModified;
}

/**
 * Groups refs by canonical number and plans renames/merges. Pure: works on snapshots and simulates each
 * step on them, so several variants of one number ("14002", " 14002") merge correctly in sequence.
 */
export function planReconciliation(
  refs: RefRow[],
  runs: RunRow[],
  instanceCountsInput: Map<string, number>
): ReconcilePlan {
  const instanceCounts = new Map(instanceCountsInput);
  const refsByNumber = new Map(refs.map((r) => [r.Artikel_Nummer, { ...r }]));
  const runsByNumber = new Map(runs.map((r) => [r.Artikel_Nummer, r]));
  const groups = new Map<string, string[]>();
  for (const ref of refs) {
    const canonical = normalizeArtikelNummer(ref.Artikel_Nummer);
    if (canonical === ref.Artikel_Nummer || !canonical) continue;
    groups.set(canonical, [...(groups.get(canonical) ?? []), ref.Artikel_Nummer]);
  }

  const steps: ReconcileStep[] = [];
  const needsReview = new Set<string>();
  for (const canonical of [...groups.keys()].sort()) {
    // Most instances first: when no canonical ref exists, the busiest variant is renamed and the rest merge into it.
    const variants = groups.get(canonical)!.sort(
      (a, b) => (instanceCounts.get(b) ?? 0) - (instanceCounts.get(a) ?? 0) || a.localeCompare(b)
    );
    for (const from of variants) {
      const instances = instanceCounts.get(from) ?? 0;
      const target = refsByNumber.get(canonical);
      const source = refsByNumber.get(from)!;
      if (!target) {
        steps.push({ kind: 'rename', from, to: canonical, instances });
        refsByNumber.set(canonical, { ...source, Artikel_Nummer: canonical });
        const run = runsByNumber.get(from);
        if (run) runsByNumber.set(canonical, { ...run, Artikel_Nummer: canonical });
      } else {
        const fill: Record<string, unknown> = {};
        const conflicts: FieldConflict[] = [];
        let shopwareOrphan: string | null = null;
        for (const [column, value] of Object.entries(source)) {
          if (NON_DATA_COLUMNS.has(column) || isEmpty(value)) continue;
          const current = target[column];
          if (isEmpty(current)) {
            fill[column] = value;
            target[column] = value;
          } else if (!sameValue(current, value)) {
            if (column === 'ShopwareProductId') shopwareOrphan = String(value);
            else conflicts.push({ column, kept: current, dropped: value });
          }
        }
        const canonicalRun = runsByNumber.get(canonical);
        const variantRun = runsByNumber.get(from);
        const keepRun: 'to' | 'from' | 'none' = variantRunWins(canonicalRun, variantRun)
          ? 'from'
          : canonicalRun ? 'to' : 'none';
        if (keepRun === 'from') runsByNumber.set(canonical, { ...variantRun!, Artikel_Nummer: canonical });
        steps.push({ kind: 'merge', from, to: canonical, instances, fill, conflicts, keepRun, shopwareOrphan });
        if (conflicts.length || keepRun === 'from' || shopwareOrphan) needsReview.add(canonical);
      }
      refsByNumber.delete(from);
      runsByNumber.delete(from);
      instanceCounts.set(canonical, (instanceCounts.get(canonical) ?? 0) + instances);
    }
  }
  return { steps, needsReview: [...needsReview] };
}

// ---------------------------------------------------------------------------
// DB side
// ---------------------------------------------------------------------------

const quoteIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** Loads every ref whose number isn't canonical, plus the canonical refs they collide with. */
export async function loadReconcileInput(client: PoolClient): Promise<{
  refs: RefRow[];
  runs: RunRow[];
  instanceCounts: Map<string, number>;
}> {
  const all = await client.query<{ Artikel_Nummer: string }>(`SELECT "Artikel_Nummer" FROM item_refs`);
  const involved = new Set<string>();
  for (const { Artikel_Nummer: nr } of all.rows) {
    const canonical = normalizeArtikelNummer(nr);
    if (canonical !== nr) {
      involved.add(nr);
      involved.add(canonical);
    }
  }
  const numbers = [...involved];
  if (!numbers.length) return { refs: [], runs: [], instanceCounts: new Map() };
  const refs = await client.query<RefRow>(`SELECT * FROM item_refs WHERE "Artikel_Nummer" = ANY($1)`, [numbers]);
  const runs = await client.query<RunRow>(
    `SELECT "Id","Artikel_Nummer","Status","ReviewState","LastModified" FROM agentic_runs WHERE "Artikel_Nummer" = ANY($1)`,
    [numbers]
  );
  const counts = await client.query<{ Artikel_Nummer: string; c: string }>(
    `SELECT "Artikel_Nummer", COUNT(*) AS c FROM items WHERE "Artikel_Nummer" = ANY($1) GROUP BY 1`,
    [numbers]
  );
  return {
    refs: refs.rows,
    runs: runs.rows,
    instanceCounts: new Map(counts.rows.map((r) => [r.Artikel_Nummer, parseInt(r.c, 10) || 0]))
  };
}

// Tables that carry an Artikelnummer without an FK (no ON UPDATE CASCADE), so both renames and merges re-point them.
async function repointLooseReferences(client: PoolClient, from: string, to: string): Promise<void> {
  // item_ref_relations is UNIQUE(parent, child): drop the variant's rows the canonical ref already has.
  await client.query(
    `DELETE FROM item_ref_relations r WHERE r."ParentArtikel_Nummer" = $1 AND EXISTS (
       SELECT 1 FROM item_ref_relations x WHERE x."ParentArtikel_Nummer" = $2 AND x."ChildArtikel_Nummer" = r."ChildArtikel_Nummer")`,
    [from, to]
  );
  await client.query(`UPDATE item_ref_relations SET "ParentArtikel_Nummer" = $2 WHERE "ParentArtikel_Nummer" = $1`, [from, to]);
  await client.query(
    `DELETE FROM item_ref_relations r WHERE r."ChildArtikel_Nummer" = $1 AND EXISTS (
       SELECT 1 FROM item_ref_relations x WHERE x."ChildArtikel_Nummer" = $2 AND x."ParentArtikel_Nummer" = r."ParentArtikel_Nummer")`,
    [from, to]
  );
  await client.query(`UPDATE item_ref_relations SET "ChildArtikel_Nummer" = $2 WHERE "ChildArtikel_Nummer" = $1`, [from, to]);
  // A relation between the two variants would now point at itself.
  await client.query(`DELETE FROM item_ref_relations WHERE "ParentArtikel_Nummer" = "ChildArtikel_Nummer"`);
  await client.query(`UPDATE item_attachments SET "Artikel_Nummer" = $2 WHERE "Artikel_Nummer" = $1`, [from, to]);
  // Agentic events use EntityType 'Item' with the Artikelnummer as id; ItemUUIDs are prefixed, so no collision.
  await client.query(
    `UPDATE events SET "EntityId" = $2 WHERE "EntityType" IN ('Item','Reference') AND "EntityId" = $1`,
    [from, to]
  );
}

async function applyStep(client: PoolClient, step: ReconcileStep, actor: string): Promise<void> {
  const { from, to } = step;
  if (step.kind === 'rename') {
    // items, agentic_runs, review history and snapshots follow via ON UPDATE CASCADE.
    await client.query(`UPDATE item_refs SET "Artikel_Nummer" = $2 WHERE "Artikel_Nummer" = $1`, [from, to]);
  } else {
    const columns = Object.keys(step.fill);
    if (columns.length) {
      const sets = columns.map((c, i) => `${quoteIdent(c)} = $${i + 2}`).join(', ');
      await client.query(`UPDATE item_refs SET ${sets} WHERE "Artikel_Nummer" = $1`, [to, ...columns.map((c) => step.fill[c])]);
    }
    if (step.keepRun === 'from') {
      await client.query(`DELETE FROM agentic_runs WHERE "Artikel_Nummer" = $1`, [to]);
      await client.query(`UPDATE agentic_runs SET "Artikel_Nummer" = $2 WHERE "Artikel_Nummer" = $1`, [from, to]);
    } else {
      await client.query(`DELETE FROM agentic_runs WHERE "Artikel_Nummer" = $1`, [from]);
    }
    await client.query(`UPDATE items SET "Artikel_Nummer" = $2 WHERE "Artikel_Nummer" = $1`, [from, to]);
    await client.query(`UPDATE agentic_run_review_history SET "Artikel_Nummer" = $2 WHERE "Artikel_Nummer" = $1`, [from, to]);
    await client.query(`UPDATE agentic_run_snapshots SET "Artikel_Nummer" = $2 WHERE "Artikel_Nummer" = $1`, [from, to]);
  }
  await repointLooseReferences(client, from, to);
  if (step.kind === 'merge') {
    await client.query(`DELETE FROM item_refs WHERE "Artikel_Nummer" = $1`, [from]);
  }
  // Never-synced makes the nightly ERP sync push the canonical number with its merged data.
  await client.query(`UPDATE item_refs SET "LastSyncedAt" = NULL WHERE "Artikel_Nummer" = $1`, [to]);
  const meta = step.kind === 'merge'
    ? { from, mode: 'merge', instances: step.instances, filled: Object.keys(step.fill), conflicts: step.conflicts, keptRun: step.keepRun, shopwareOrphan: step.shopwareOrphan }
    : { from, mode: 'rename', instances: step.instances };
  await client.query(
    `INSERT INTO events ("CreatedAt","Actor","EntityType","EntityId","Event","Level","Meta") VALUES ($1,$2,'Reference',$3,$4,'important',$5)`,
    [new Date().toISOString(), actor, to, 'ArtikelNummerMerged', JSON.stringify(meta)]
  );
}

export async function applyReconcilePlan(client: PoolClient, plan: ReconcilePlan, actor: string): Promise<void> {
  for (const step of plan.steps) await applyStep(client, step, actor);
}
