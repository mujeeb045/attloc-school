import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { isUuid } from '@attloc/shared';
import * as schema from './schema/index.js';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export function createPool(connectionString: string, max = 10): pg.Pool {
  return new pg.Pool({ connectionString, max });
}

export function createDb(pool: pg.Pool): Db {
  return drizzle(pool, { schema, casing: 'snake_case' });
}

export interface RequestContext {
  schoolId: string;
  userId?: string;
}

/**
 * Run work for one school. Every query inside sees only that school's rows, because
 * row-level security reads `app.school_id`, which is set for this transaction only.
 * Use this for every school request; there is no other way for attloc_app to read school data.
 */
export async function withSchool<T>(
  db: Db,
  ctx: RequestContext,
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  if (!isUuid(ctx.schoolId)) {
    throw new Error('withSchool needs a school id');
  }
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.school_id', ${ctx.schoolId}, true), set_config('app.user_id', ${ctx.userId ?? ''}, true)`,
    );
    return work(tx);
  });
}
