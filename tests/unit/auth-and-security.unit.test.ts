import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateDecodedAdminToken,
  isDatabaseUuid,
} from '../../src/server/authorization/requireAdmin.ts';
import type { AppServerConfig } from '../../src/server/config/env.ts';
import {
  generatePlaintextApiKey,
  hashApiKey,
} from '../../src/server/services/aiIngestionService.ts';
import {
  isIndependentBackupDestination,
  verifyBackupRunnerToken,
} from '../../src/server/services/backupService.ts';
import { resolveDatabasePoolConfig } from '../../src/server/database/pool.ts';

function makeTestConfig(overrides: Partial<AppServerConfig> = {}): AppServerConfig {
  return {
    port: 3000,
    nodeEnv: 'production',
    isProduction: true,
    appUrl: 'http://localhost:3000',
    databaseUrl: null,
    sqlHost: null,
    sqlUser: null,
    sqlPassword: null,
    sqlDbName: null,
    cloudSqlSocketConfigured: false,
    firestoreDatabaseId: null,
    firebaseProjectId: 'test-project',
    firebaseClientVars: { apiKey: true, authDomain: true, projectId: true, appId: true },
    firebaseClientConfigured: true,
    adminFirebaseUid: 'owner-uid-1',
    adminEmail: 'fteraoka@gmail.com',
    devAuthBypass: false,
    storageDriver: 'gcs',
    gcsBucketName: 'primary-archive-bucket',
    googleCredentialsConfigured: false,
    maxUploadSizeMb: 50,
    geminiApiKeyConfigured: false,
    backupEnabled: true,
    backupDestinationConfigured: true,
    backupRetentionDays: 30,
    backupVersioningEnabled: true,
    backupMaxAgeHours: 24,
    backupRunnerToken: 'secret-backup-runner-token-123456',
    backupRunnerTokenConfigured: true,
    ...overrides,
  };
}

test('[Unitário] evaluateDecodedAdminToken: aceita token Google verificado do administrador', () => {
  const result = evaluateDecodedAdminToken(
    {
      uid: 'owner-uid-1',
      email: 'fteraoka@gmail.com',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com', identities: {} },
    },
    makeTestConfig()
  );

  assert.equal(result.allowed, true);
  assert.equal(result.email, 'fteraoka@gmail.com');
});

test('[Unitário] evaluateDecodedAdminToken: rejeita provedor não-Google, e-mail ausente, não verificado e conta não autorizada', () => {
  const cfg = makeTestConfig();

  const nonGoogle = evaluateDecodedAdminToken(
    {
      uid: 'owner-uid-1',
      email: 'fteraoka@gmail.com',
      email_verified: true,
      firebase: { sign_in_provider: 'password', identities: {} },
    },
    cfg
  );
  assert.equal(nonGoogle.allowed, false);
  assert.equal(nonGoogle.error, 'PROVIDER_NOT_ALLOWED');

  const missingEmail = evaluateDecodedAdminToken(
    {
      uid: 'owner-uid-1',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com', identities: {} },
    },
    cfg
  );
  assert.equal(missingEmail.allowed, false);
  assert.equal(missingEmail.error, 'EMAIL_REQUIRED');

  const unverified = evaluateDecodedAdminToken(
    {
      uid: 'owner-uid-1',
      email: 'fteraoka@gmail.com',
      email_verified: false,
      firebase: { sign_in_provider: 'google.com', identities: {} },
    },
    cfg
  );
  assert.equal(unverified.allowed, false);
  assert.equal(unverified.error, 'EMAIL_NOT_VERIFIED');

  const wrongUser = evaluateDecodedAdminToken(
    {
      uid: 'intruder-uid',
      email: 'intruder@gmail.com',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com', identities: {} },
    },
    cfg
  );
  assert.equal(wrongUser.allowed, false);
  assert.equal(wrongUser.error, 'FORBIDDEN');
});

test('[Unitário] isDatabaseUuid: aceita UUID RFC-4122 válido e rejeita Firebase UID', () => {
  assert.equal(
    isDatabaseUuid('11111111-1111-4111-8111-111111111111'),
    '11111111-1111-4111-8111-111111111111'
  );
  assert.equal(isDatabaseUuid('firebaseUidSemFormatoUuid12345'), null);
  assert.equal(isDatabaseUuid(null), null);
  assert.equal(isDatabaseUuid(undefined), null);
});

test('[Unitário] generatePlaintextApiKey / hashApiKey: gera chave prefixada ftia_ com hash SHA-256 consistente', () => {
  const generated = generatePlaintextApiKey();
  assert.ok(generated.rawKey.startsWith('ftia_'));
  assert.equal(generated.prefix, generated.rawKey.slice(0, 13));
  assert.equal(generated.keyHash, hashApiKey(generated.rawKey));
  assert.equal(generated.keyHash.length, 64);
});

test('[Unitário] Backup helpers: valida token timing-safe e exige destino independente do bucket primário', () => {
  const cfg = makeTestConfig();
  assert.equal(verifyBackupRunnerToken('Bearer secret-backup-runner-token-123456', cfg), true);
  assert.equal(verifyBackupRunnerToken('Bearer wrong-token', cfg), false);
  assert.equal(verifyBackupRunnerToken(undefined, cfg), false);

  assert.equal(isIndependentBackupDestination('gs://primary-archive-bucket/backups', 'primary-archive-bucket'), false);
  assert.equal(isIndependentBackupDestination('gs://primary-archive-bucket', 'primary-archive-bucket'), false);
  assert.equal(isIndependentBackupDestination('gs://dr-archive-bucket/pg', 'primary-archive-bucket'), true);
});

test('[Unitário] resolveDatabasePoolConfig: suporta Neon SSL, Cloud SQL Auth Proxy via DATABASE_URL e SQL_* sem quebrar ausência de config', () => {
  const neonCfg = resolveDatabasePoolConfig(
    makeTestConfig({
      databaseUrl: 'postgres://user:pass@ep-cool-host.us-east-2.aws.neon.tech/neondb?sslmode=require',
    }),
    undefined
  );
  assert.equal(neonCfg.connectionString?.includes('neon.tech'), true);
  assert.deepEqual(neonCfg.ssl, { rejectUnauthorized: true });

  const urlSocketCfg = resolveDatabasePoolConfig(
    makeTestConfig({
      databaseUrl: 'postgres://user:pass@localhost/archive?host=/cloudsql/fabio-teraoka-personal-archive:southamerica-east1:archive-pg',
    }),
    'require'
  );
  assert.equal(urlSocketCfg.ssl, undefined);

  const proxyObjCfg = resolveDatabasePoolConfig(
    makeTestConfig({
      sqlHost: '/cloudsql/fabio-teraoka-personal-archive:southamerica-east1:archive-pg',
      sqlUser: 'archive_app',
      sqlPassword: 'secret',
      sqlDbName: 'archive_db',
      cloudSqlSocketConfigured: true,
    }),
    'require'
  );
  assert.equal(proxyObjCfg.host, '/cloudsql/fabio-teraoka-personal-archive:southamerica-east1:archive-pg');
  assert.equal(proxyObjCfg.user, 'archive_app');
  assert.equal(proxyObjCfg.database, 'archive_db');
  assert.equal(proxyObjCfg.ssl, undefined);

  assert.throws(
    () => resolveDatabasePoolConfig(makeTestConfig(), undefined),
    /DATABASE_NOT_CONFIGURED/
  );
});
