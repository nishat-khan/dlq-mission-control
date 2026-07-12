import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import * as schema from './schema.js';

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgres://dlq:dlq@localhost:5433/dlqmc',
  max: 10,
});

export const db = drizzle(pool, { schema });
export { schema };

const migrationsFolder = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../drizzle');

/** Run pending migrations on boot (retrying while postgres finishes starting). */
export async function migrateDb(): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await migrate(db, { migrationsFolder });
      return;
    } catch (err) {
      if (attempt >= 15) throw err;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}
