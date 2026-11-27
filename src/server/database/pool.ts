import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { getServerConfig } from '../config/env.ts';

let pool: Pool | null = null;

export function isDatabaseConfigured(): boolean {
  return Boolean(getServerConfig().databaseUrl);
}

export function getPool(): Pool {
  if (!pool) {
    const { databaseUrl } = getServerConfig();
    if (!databaseUrl) {
      throw new Error('DATABASE_NOT_CONFIGURED');
    }

    const requiresSsl =
      databaseUrl.includes('sslmode=require') ||
      databaseUrl.includes('neon.tech') ||
      process.env.PGSSLMODE === 'require';

    pool = new Pool({
      connectionString: databaseUrl,
      ssl: requiresSsl ? { rejectUnauthorized: true } : undefined,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    });

    pool.on('error', (err) => {
      console.error('[PostgreSQL] Erro inesperado no pool de conexões:', err.message);
    });
  }
  return pool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = []
): Promise<QueryResult<T>> {
  const activePool = getPool();
  return activePool.query<T>(text, params);
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function checkDatabaseConnection(): Promise<{
  configured: boolean;
  connected: boolean;
  error?: string;
}> {
  if (!isDatabaseConfigured()) {
    return { configured: false, connected: false };
  }
  try {
    await query('SELECT 1 AS ok');
    return { configured: true, connected: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Falha na conexão PostgreSQL';
    return { configured: true, connected: false, error: message };
  }
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
