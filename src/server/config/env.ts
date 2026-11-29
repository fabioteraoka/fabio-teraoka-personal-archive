import 'dotenv/config';
import firebaseAppletConfig from '../../../firebase-applet-config.json' with { type: 'json' };

export interface AppServerConfig {
  port: number;
  nodeEnv: string;
  isProduction: boolean;
  appUrl: string;
  databaseUrl: string | null;
  sqlHost: string | null;
  sqlUser: string | null;
  sqlPassword: string | null;
  sqlDbName: string | null;
  cloudSqlSocketConfigured: boolean;
  firestoreDatabaseId: string | null;
  firebaseProjectId: string | null;
  firebaseClientVars: {
    apiKey: boolean;
    authDomain: boolean;
    projectId: boolean;
    appId: boolean;
  };
  firebaseClientConfigured: boolean;
  adminFirebaseUid: string | null;
  adminEmail: string | null;
  devAuthBypass: boolean;
  storageDriver: string;
  gcsBucketName: string | null;
  googleCredentialsConfigured: boolean;
  maxUploadSizeMb: number;
  maxBackupZipMb?: number;
  zipLimits?: {
    maxCompressedBytes: number;
    maxUncompressedBytes: number;
    maxEntryCount: number;
    maxEntryBytes: number;
    maxExpansionRatio: number;
    minRatioCheckBytes: number;
    maxTextChunkBytes: number;
  };
  geminiApiKeyConfigured: boolean;
  backupEnabled: boolean;
  backupDestinationConfigured: boolean;
  backupRetentionDays: number;
  backupVersioningEnabled: boolean;
  backupMaxAgeHours: number;
  backupRunnerToken: string | null;
  backupRunnerTokenConfigured: boolean;
  backupSessionSecret?: string | null;
}

function cleanEnv(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

declare const __PRODUCTION_BUNDLE__: boolean | undefined;

export function isDevAuthBypassAllowed(): boolean {
  const isCompiledProductionBundle =
    typeof __PRODUCTION_BUNDLE__ !== 'undefined' && __PRODUCTION_BUNDLE__ === true;
  const nodeEnv = cleanEnv(process.env.NODE_ENV);
  const isDevelopment = !isCompiledProductionBundle && nodeEnv === 'development';
  const requested = cleanEnv(process.env.DEV_AUTH_BYPASS) === 'true';

  if (requested && !isDevelopment) {
    console.warn(
      '[Security] DEV_AUTH_BYPASS=true foi ignorado porque a aplicação está em compilação/ambiente de produção.'
    );
    return false;
  }

  return isDevelopment && requested;
}

export function getServerConfig(): AppServerConfig {
  const nodeEnv = cleanEnv(process.env.NODE_ENV) ?? 'production';
  const isProduction = nodeEnv === 'production' || Boolean(process.env.K_SERVICE);

  const appletProjectId = cleanEnv(firebaseAppletConfig?.projectId);
  const hasAppletConfig = Boolean(
    appletProjectId && appletProjectId !== 'remixed-project-id'
  );
  const firestoreDatabaseId = hasAppletConfig
    ? cleanEnv(firebaseAppletConfig?.firestoreDatabaseId)
    : null;

  const firebaseProjectId =
    cleanEnv(process.env.FIREBASE_PROJECT_ID) ??
    cleanEnv(process.env.VITE_FIREBASE_PROJECT_ID) ??
    (hasAppletConfig ? appletProjectId : null);

  const firebaseClientVars = {
    apiKey: Boolean(cleanEnv(process.env.VITE_FIREBASE_API_KEY) || (hasAppletConfig && cleanEnv(firebaseAppletConfig?.apiKey))),
    authDomain: Boolean(cleanEnv(process.env.VITE_FIREBASE_AUTH_DOMAIN) || (hasAppletConfig && cleanEnv(firebaseAppletConfig?.authDomain))),
    projectId: Boolean(cleanEnv(process.env.VITE_FIREBASE_PROJECT_ID) || (hasAppletConfig && appletProjectId)),
    appId: Boolean(cleanEnv(process.env.VITE_FIREBASE_APP_ID) || (hasAppletConfig && cleanEnv(firebaseAppletConfig?.appId))),
  };

  const firebaseClientConfigured =
    firebaseClientVars.apiKey &&
    firebaseClientVars.authDomain &&
    firebaseClientVars.projectId &&
    firebaseClientVars.appId;

  const parsedMaxMb = Number.parseInt(process.env.MAX_UPLOAD_SIZE_MB ?? '50', 10);
  const maxBackupZipMb = Math.min(
    parsePositiveInt(process.env.MAX_BACKUP_ZIP_MB, 2048),
    10240
  );
  const parsedRetentionDays = Number.parseInt(process.env.BACKUP_RETENTION_DAYS ?? '30', 10);
  const parsedMaxAgeHours = Number.parseInt(process.env.BACKUP_MAX_AGE_HOURS ?? '24', 10);
  const backupRunnerToken = cleanEnv(process.env.BACKUP_RUNNER_TOKEN);

  const sqlHost = cleanEnv(process.env.SQL_HOST);
  const sqlUser = cleanEnv(process.env.SQL_USER);
  const sqlPassword = cleanEnv(process.env.SQL_PASSWORD);
  const sqlDbName = cleanEnv(process.env.SQL_DB_NAME);
  const cloudSqlSocketConfigured = Boolean(sqlHost && sqlUser && sqlPassword && sqlDbName);

  return {
    port: Number.parseInt(process.env.PORT ?? '3000', 10) || 3000,
    nodeEnv,
    isProduction,
    appUrl: cleanEnv(process.env.APP_URL) ?? 'http://localhost:3000',
    databaseUrl: cleanEnv(process.env.DATABASE_URL),
    sqlHost,
    sqlUser,
    sqlPassword,
    sqlDbName,
    cloudSqlSocketConfigured,
    firestoreDatabaseId,
    firebaseProjectId,
    firebaseClientVars,
    firebaseClientConfigured,
    adminFirebaseUid: cleanEnv(process.env.ADMIN_FIREBASE_UID),
    adminEmail:
      cleanEnv(process.env.ADMIN_EMAIL)?.toLowerCase() ??
      (hasAppletConfig ? 'fteraoka@gmail.com' : null),
    devAuthBypass: isDevAuthBypassAllowed(),
    storageDriver: cleanEnv(process.env.STORAGE_DRIVER) ?? 'gcs',
    gcsBucketName: cleanEnv(process.env.GCS_BUCKET_NAME),
    googleCredentialsConfigured: Boolean(cleanEnv(process.env.GOOGLE_APPLICATION_CREDENTIALS)),
    maxUploadSizeMb: Number.isFinite(parsedMaxMb) && parsedMaxMb > 0 ? Math.min(parsedMaxMb, 250) : 50,
    maxBackupZipMb,
    zipLimits: {
      maxCompressedBytes: maxBackupZipMb * 1024 * 1024,
      maxUncompressedBytes: parsePositiveInt(process.env.MAX_ZIP_UNCOMPRESSED_MB, 6144) * 1024 * 1024,
      maxEntryCount: parsePositiveInt(process.env.MAX_ZIP_ENTRY_COUNT, 30000),
      maxEntryBytes: parsePositiveInt(process.env.MAX_ZIP_ENTRY_MB, 512) * 1024 * 1024,
      maxExpansionRatio: parsePositiveInt(process.env.MAX_ZIP_EXPANSION_RATIO, 120),
      minRatioCheckBytes: 2 * 1024 * 1024,
      maxTextChunkBytes: 180000,
    },
    geminiApiKeyConfigured: Boolean(cleanEnv(process.env.GEMINI_API_KEY)),
    backupEnabled: cleanEnv(process.env.BACKUP_ENABLED) === 'true',
    backupDestinationConfigured: Boolean(cleanEnv(process.env.BACKUP_DESTINATION)),
    backupRetentionDays:
      Number.isFinite(parsedRetentionDays) && parsedRetentionDays > 0 ? parsedRetentionDays : 30,
    backupVersioningEnabled: cleanEnv(process.env.BACKUP_VERSIONING_ENABLED) === 'true',
    backupMaxAgeHours:
      Number.isFinite(parsedMaxAgeHours) && parsedMaxAgeHours > 0 ? parsedMaxAgeHours : 24,
    backupRunnerToken,
    backupRunnerTokenConfigured: Boolean(backupRunnerToken),
    backupSessionSecret: cleanEnv(process.env.BACKUP_SESSION_SECRET),
  };
}
