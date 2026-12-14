/** Superuser connection used only to build the test database (CI and local Postgres). */
export const adminUrl =
  process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';

export const testDbName = process.env.TEST_DATABASE_NAME ?? 'attloc_test';

export function urlFor(database: string, user?: { name: string; password: string }): string {
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  if (user) {
    url.username = user.name;
    url.password = user.password;
  }
  return url.toString();
}

export const ownerUrl = urlFor(testDbName);
export const appUrl = urlFor(testDbName, { name: 'attloc_app_test', password: 'test' });
export const platformUrl = urlFor(testDbName, { name: 'attloc_platform_test', password: 'test' });
