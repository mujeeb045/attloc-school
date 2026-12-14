import pg from 'pg';

export type RuntimeRole = 'attloc_app' | 'attloc_platform';

const IDENT = /^[a-z_][a-z0-9_]*$/;

/**
 * Create (or update the password of) a login user that is a member of one runtime role.
 * For local development and tests; production users are created by hand at WBS 1.5.1.
 */
export async function ensureLoginUser(
  ownerConnectionString: string,
  login: string,
  password: string,
  role: RuntimeRole,
): Promise<void> {
  if (!IDENT.test(login)) throw new Error(`Bad login name: ${login}`);
  const client = new pg.Client({ connectionString: ownerConnectionString });
  await client.connect();
  try {
    const { rows } = await client.query('select 1 from pg_roles where rolname = $1', [login]);
    const quotedPassword = (
      await client.query<{ q: string }>('select quote_literal($1) as q', [password])
    ).rows[0]!.q;
    if (rows.length === 0) {
      try {
        await client.query(`create role ${login} login password ${quotedPassword} in role ${role}`);
        return;
      } catch (err) {
        // Roles are shared by the whole server, so a parallel test run may have just made it.
        if ((err as { code?: string }).code !== '42710') throw err;
      }
    }
    await client.query(`alter role ${login} with login password ${quotedPassword}`);
    await client.query(`grant ${role} to ${login}`);
  } finally {
    await client.end();
  }
}
