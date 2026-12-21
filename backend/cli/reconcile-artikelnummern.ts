// Merges refs whose Artikelnummer differs only by leading zeros ("14002" → "014002"). Dry run by default:
//   npm run artikelnummer:reconcile              print the plan, change nothing
//   npm run artikelnummer:reconcile -- --apply   apply it, all-or-nothing in one transaction
// Deploy the write-side normalization first, then run it: otherwise an edit to an unpadded ref in between
// is saved under the padded number and the dry run's plan is stale.
import { getPoolInstance, closePool } from '../db-client';
import { applyReconcilePlan, loadReconcileInput, planReconciliation, type ReconcilePlan } from '../lib/artikel-nummer-reconcile';

const short = (value: unknown): string => {
  const text = String(value).replace(/\s+/g, ' ');
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
};

function printPlan(plan: ReconcilePlan): void {
  const renames = plan.steps.filter((s) => s.kind === 'rename');
  const merges = plan.steps.filter((s) => s.kind === 'merge');
  console.log(`[artikelnummer] ${renames.length} rename(s), ${merges.length} merge(s), ${plan.needsReview.length} to check by hand\n`);
  for (const step of plan.steps) {
    if (step.kind === 'rename') {
      console.log(`RENAME  "${step.from}" → "${step.to}"  (${step.instances} instance(s))`);
      continue;
    }
    const flag = plan.needsReview.includes(step.to) ? '  ⚠ check' : '';
    console.log(`MERGE   "${step.from}" → "${step.to}"  (${step.instances} instance(s) move)${flag}`);
    const filled = Object.keys(step.fill);
    if (filled.length) console.log(`        fills empty: ${filled.join(', ')}`);
    for (const c of step.conflicts) console.log(`        conflict ${c.column}: keeps "${short(c.kept)}", drops "${short(c.dropped)}"`);
    if (step.keepRun === 'from') console.log(`        KI run: keeps the one from "${step.from}" (better status/newer); fields still come from "${step.to}"`);
    if (step.shopwareOrphan) console.log(`        Shopware: product ${step.shopwareOrphan} of "${step.from}" is orphaned, delete it in the shop`);
  }
}

async function main(apply: boolean): Promise<void> {
  const client = await getPoolInstance().connect();
  try {
    await client.query('BEGIN');
    // Plan and apply inside one transaction so the applied plan is exactly the one printed.
    const input = await loadReconcileInput(client);
    const plan = planReconciliation(input.refs, input.runs, input.instanceCounts);
    printPlan(plan);
    if (!plan.steps.length) {
      await client.query('ROLLBACK');
      console.log('[artikelnummer] nothing to do');
      return;
    }
    if (!apply) {
      await client.query('ROLLBACK');
      console.log('\n[artikelnummer] dry run, nothing changed. Re-run with --apply to execute.');
      return;
    }
    await applyReconcilePlan(client, plan, 'artikelnummer-reconcile');
    await client.query('COMMIT');
    console.log(`\n[artikelnummer] applied ${plan.steps.length} step(s)`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

main(process.argv.includes('--apply'))
  .catch((err) => { console.error('[artikelnummer] failed, nothing changed', err); process.exitCode = 1; })
  .finally(() => closePool());
