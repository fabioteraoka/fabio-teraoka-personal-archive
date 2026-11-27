import { Router } from 'express';
import type { SystemStatus } from '../../types/archive.ts';
import { isFirebaseServerConfigured } from '../authentication/firebaseAdmin.ts';
import { getServerConfig } from '../config/env.ts';
import { getMigrationStatus } from '../database/migrator.ts';
import { checkDatabaseConnection } from '../database/pool.ts';
import { getStorageService } from '../storage/StorageService.ts';

export const systemRoutes = Router();

systemRoutes.get('/health', (_req, res) => {
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

systemRoutes.get('/system/status', async (_req, res) => {
  const config = getServerConfig();
  const dbCheck = await checkDatabaseConnection();
  let migrationsApplied = 0;
  let pendingMigrations = 0;

  if (dbCheck.connected) {
    try {
      const mStatus = await getMigrationStatus();
      migrationsApplied = mStatus.applied.length;
      pendingMigrations = mStatus.pending.length;
    } catch {
      // Ignora erro caso tabela de migrations ainda não exista
    }
  } else {
    const mStatus = await getMigrationStatus().catch(() => ({ applied: [], pending: [] }));
    pendingMigrations = mStatus.pending.length;
  }

  const storageStatus = getStorageService().getStatus();
  const usingFirestore = !dbCheck.configured && Boolean(config.firestoreDatabaseId);

  const status: SystemStatus = {
    appName: 'Fábio Teraoka Personal Archive',
    environment: config.nodeEnv,
    database: usingFirestore
      ? {
          provider: 'firestore',
          firestoreDatabaseId: config.firestoreDatabaseId,
          configured: true,
          connected: true,
          migrationsApplied: 0,
          pendingMigrations: 0,
        }
      : {
          provider: dbCheck.configured ? 'postgresql' : 'none',
          firestoreDatabaseId: config.firestoreDatabaseId,
          configured: dbCheck.configured,
          connected: dbCheck.connected,
          migrationsApplied,
          pendingMigrations,
          ...(dbCheck.error ? { error: 'Não foi possível conectar ao PostgreSQL configurado.' } : {}),
        },
    auth: {
      firebaseClientConfigured: config.firebaseClientConfigured,
      firebaseServerConfigured: isFirebaseServerConfigured(),
      adminConfigured: Boolean(config.adminFirebaseUid || config.adminEmail),
      devAuthBypass: config.devAuthBypass,
    },
    storage: storageStatus,
  };

  res.json(status);
});
