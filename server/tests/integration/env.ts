// Loaded first by every integration test: points Prisma at a disposable PostgreSQL database.
// Run with: INTEGRATION_DATABASE_URL=postgresql://... npm run test:integration --workspace=server
// The database is WIPED by these tests. Never point it at production.
export const INTEGRATION_DB = process.env.INTEGRATION_DATABASE_URL ?? '';
if (INTEGRATION_DB) {
  process.env.DATABASE_URL = INTEGRATION_DB;
}
