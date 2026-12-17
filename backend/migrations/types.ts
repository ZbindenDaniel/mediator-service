import type { PoolClient } from 'pg';

/**
 * One forward-only schema/data change. `up` is SQL (checksummed, so an applied file can't silently
 * change) or a function for data migrations that need code (not checksummed: compiled output varies).
 * Runs inside its own transaction; throw to abort and roll back.
 */
export interface Migration {
  /** `NNNN_snake_name`, equal to the file name; ordering is by this id. */
  id: string;
  up: string | ((client: PoolClient) => Promise<void>);
}
