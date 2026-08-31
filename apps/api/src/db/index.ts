import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.js';

const databaseUrl = process.env.DATABASE_URL ?? 'postgresql://localhost:5432/brandpilot';
const client = postgres(databaseUrl);
export const db = drizzle(client, { schema });
export type DB = typeof db;

// 幂等确保 RBAC 表存在（不虚构，仅建表）
export async function ensureSchema() {
  await client`CREATE TABLE IF NOT EXISTS "workspace_members" (
    "id" varchar(80) PRIMARY KEY NOT NULL,
    "display_name" varchar(120) NOT NULL,
    "role" varchar(20) DEFAULT 'editor' NOT NULL,
    "permissions_json" jsonb DEFAULT '[]' NOT NULL,
    "created_at" timestamptz DEFAULT now() NOT NULL
  )`;
  await client`CREATE TABLE IF NOT EXISTS "connector_configs" (
    "id" varchar(80) PRIMARY KEY NOT NULL,
    "config_json" jsonb DEFAULT '{}' NOT NULL,
    "updated_at" timestamptz DEFAULT now() NOT NULL
  )`;
}