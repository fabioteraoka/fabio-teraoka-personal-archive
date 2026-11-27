import fs from 'fs';
import path from 'path';
import { getPool, isDatabaseConfigured } from './pool.ts';

export interface MigrationStatus {
  applied: string[];
  pending: string[];
}

function getMigrationsDir(): string {
  return path.resolve(process.cwd(), 'migrations');
}

function listMigrationFiles(): string[] {
  const dir = getMigrationsDir();
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));
}

export async function ensureMigrationsTable(): Promise<void> {
  const pool = getPool();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

export async function getMigrationStatus(): Promise<MigrationStatus> {
  if (!isDatabaseConfigured()) {
    return { applied: [], pending: listMigrationFiles() };
  }
  await ensureMigrationsTable();
  const pool = getPool();
  const result = await pool.query<{ version: string }>(
    'SELECT version FROM schema_migrations ORDER BY version ASC'
  );
  const appliedSet = new Set(result.rows.map((r) => r.version));
  const files = listMigrationFiles();
  return {
    applied: files.filter((f) => appliedSet.has(f)),
    pending: files.filter((f) => !appliedSet.has(f)),
  };
}

export async function runMigrations(): Promise<{ executed: string[]; alreadyApplied: number }> {
  if (!isDatabaseConfigured()) {
    throw new Error('DATABASE_NOT_CONFIGURED');
  }

  await ensureMigrationsTable();
  const pool = getPool();
  const status = await getMigrationStatus();
  const executed: string[] = [];

  for (const filename of status.pending) {
    const filePath = path.join(getMigrationsDir(), filename);
    const sql = fs.readFileSync(filePath, 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [filename]);
      await client.query('COMMIT');
      executed.push(filename);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  return {
    executed,
    alreadyApplied: status.applied.length,
  };
}
