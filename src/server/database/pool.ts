import { Pool, type PoolClient, type PoolConfig, type QueryResult, type QueryResultRow } from 'pg';
import { getServerConfig, type AppServerConfig } from '../config/env.ts';

let pool: Pool | null = null;

export function isDatabaseConfigured(): boolean {
  const cfg = getServerConfig();
  return Boolean(cfg.databaseUrl || cfg.cloudSqlSocketConfigured);
}

export function resolveDatabasePoolConfig(
  cfg: Pick<
    AppServerConfig,
    'databaseUrl' | 'sqlHost' | 'sqlUser' | 'sqlPassword' | 'sqlDbName' | 'cloudSqlSocketConfigured'
  > = getServerConfig(),
  pgSslMode: string | undefined = process.env.PGSSLMODE
): PoolConfig {
  if (cfg.databaseUrl) {
    const isUnixSocket = cfg.databaseUrl.includes('/cloudsql/');
    const requiresSsl =
      !isUnixSocket &&
      (cfg.databaseUrl.includes('sslmode=require') ||
        cfg.databaseUrl.includes('neon.tech') ||
        pgSslMode === 'require');

    return {
      connectionString: cfg.databaseUrl,
      ssl: requiresSsl ? { rejectUnauthorized: true } : undefined,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    };
  }

  if (cfg.cloudSqlSocketConfigured && cfg.sqlHost && cfg.sqlUser && cfg.sqlPassword && cfg.sqlDbName) {
    const isUnixSocket = cfg.sqlHost.startsWith('/');
    return {
      host: cfg.sqlHost,
      user: cfg.sqlUser,
      password: cfg.sqlPassword,
      database: cfg.sqlDbName,
      ssl: !isUnixSocket && pgSslMode === 'require' ? { rejectUnauthorized: true } : undefined,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    };
  }

  throw new Error('DATABASE_NOT_CONFIGURED');
}

export function getPool(): Pool {
  if (!pool) {
    const poolConfig = resolveDatabasePoolConfig();
    pool = new Pool(poolConfig);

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
