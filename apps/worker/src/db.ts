import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

const databaseUrl = process.env.DATABASE_URL ?? 'postgresql://localhost:5432/brandpilot';
const client = postgres(databaseUrl);
export const db = drizzle(client);

export { contentItems, generationTasks, brands, assets, publishJobs, publishRuns, auditLogs, platformAccounts } from '../../api/src/db/schema.js';
