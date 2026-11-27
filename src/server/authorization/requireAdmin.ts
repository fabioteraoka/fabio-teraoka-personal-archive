import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { AuthenticatedUser } from '../../types/archive.ts';
import { isFirebaseServerConfigured, verifyFirebaseIdToken } from '../authentication/firebaseAdmin.ts';
import { getServerConfig, type AppServerConfig } from '../config/env.ts';
import { isDatabaseConfigured, query } from '../database/pool.ts';

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isDatabaseUuid(value: string | null | undefined): string | null {
  if (!value) return null;
  return UUID_REGEX.test(value) ? value : null;
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthenticatedUser;
  isDevBypass?: boolean;
  verifiedByIdToken?: boolean;
  userSyncError?: string;
}

export class UserSyncError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserSyncError';
  }
}

export class UserInactiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserInactiveError';
  }
}

export interface TokenEvaluationResult {
  allowed: boolean;
  statusCode?: number;
  error?: string;
  message?: string;
  email?: string | null;
}

export function evaluateDecodedAdminToken(
  decoded: Pick<DecodedIdToken, 'uid' | 'email' | 'email_verified' | 'firebase'>,
  config: Pick<AppServerConfig, 'adminFirebaseUid' | 'adminEmail'>
): TokenEvaluationResult {
  const tokenEmail = decoded.email?.trim().toLowerCase() ?? null;
  const provider = decoded.firebase?.sign_in_provider;

  if (provider !== 'google.com') {
    return {
      allowed: false,
      statusCode: 403,
      error: 'PROVIDER_NOT_ALLOWED',
      message: 'Apenas autenticação via conta Google é permitida nesta versão.',
      email: tokenEmail,
    };
  }

  if (!tokenEmail) {
    return {
      allowed: false,
      statusCode: 403,
      error: 'EMAIL_REQUIRED',
      message: 'A conta Google autenticada não forneceu um endereço de e-mail válido.',
      email: null,
    };
  }

  if (decoded.email_verified === false) {
    return {
      allowed: false,
      statusCode: 403,
      error: 'EMAIL_NOT_VERIFIED',
      message: 'O e-mail da conta Google precisa estar verificado.',
      email: tokenEmail,
    };
  }

  const uidConfigured = Boolean(config.adminFirebaseUid);
  const emailConfigured = Boolean(config.adminEmail);

  const uidMatches = uidConfigured ? decoded.uid === config.adminFirebaseUid : true;
  const emailMatches = emailConfigured ? tokenEmail === config.adminEmail : true;

  const authorized = (uidConfigured || emailConfigured) && uidMatches && emailMatches;

  if (!authorized) {
    return {
      allowed: false,
      statusCode: 403,
      error: 'FORBIDDEN',
      message: 'Esta conta Google não possui autorização de administrador neste arquivo.',
      email: tokenEmail,
    };
  }

  return { allowed: true, email: tokenEmail };
}

export interface RequireAdminDependencies {
  getConfig?: () => AppServerConfig;
  isServerConfigured?: () => boolean;
  verifyToken?: (idToken: string) => Promise<DecodedIdToken>;
  syncUser?: (decoded: DecodedIdToken, tokenEmail: string | null) => Promise<string | null>;
}

async function defaultSyncUser(
  decoded: DecodedIdToken,
  tokenEmail: string | null
): Promise<string | null> {
  // Sem PostgreSQL configurado, nenhum UUID existe — nunca utilizar Firebase UID como UUID.
  if (!isDatabaseConfigured()) {
    return null;
  }

  if (!tokenEmail) {
    throw new UserSyncError(
      'Não foi possível sincronizar o usuário no PostgreSQL porque a conta não informou e-mail válido.'
    );
  }

  let row: { id: string; role: 'owner' | 'admin'; is_active: boolean } | undefined;
  try {
    const upserted = await query<{ id: string; role: 'owner' | 'admin'; is_active: boolean }>(
      `INSERT INTO users (firebase_uid, email, display_name, photo_url, role, last_login_at)
       VALUES ($1, $2, $3, $4, 'owner', NOW())
       ON CONFLICT (firebase_uid) DO UPDATE SET
         email = EXCLUDED.email,
         display_name = COALESCE(EXCLUDED.display_name, users.display_name),
         photo_url = COALESCE(EXCLUDED.photo_url, users.photo_url),
         last_login_at = NOW(),
         updated_at = NOW()
       RETURNING id, role, is_active`,
      [decoded.uid, tokenEmail, decoded.name ?? null, decoded.picture ?? null]
    );
    row = upserted.rows[0];
  } catch (dbErr) {
    console.warn(
      '[Auth] Falha ao sincronizar usuário no PostgreSQL:',
      dbErr instanceof Error ? dbErr.message : dbErr
    );
    throw new UserSyncError(
      'Falha ao sincronizar o usuário autenticado no PostgreSQL. Operações no banco foram bloqueadas por segurança.'
    );
  }

  if (!row || !isDatabaseUuid(row.id)) {
    throw new UserSyncError(
      'A sincronização do usuário no PostgreSQL não retornou um identificador UUID válido.'
    );
  }

  if (row.is_active === false) {
    throw new UserInactiveError('Esta conta está desativada neste arquivo.');
  }

  return row.id;
}

export function createRequireAdminMiddleware(deps: RequireAdminDependencies = {}) {
  const readConfig = deps.getConfig ?? getServerConfig;
  const checkServerConfigured = deps.isServerConfigured ?? isFirebaseServerConfigured;
  const verifyToken = deps.verifyToken ?? verifyFirebaseIdToken;
  const syncUser = deps.syncUser ?? defaultSyncUser;

  return async function requireAdminMiddleware(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    const config = readConfig();
    const authHeader = req.headers.authorization;

    // Modo DEV_AUTH_BYPASS: somente em desenvolvimento explícito, quando nenhum token foi enviado.
    // Nunca define authUser nem verifiedByIdToken: não simula usuário nem autenticação real.
    if (!authHeader && config.devAuthBypass) {
      req.isDevBypass = true;
      req.verifiedByIdToken = false;
      req.authUser = undefined;
      req.userSyncError = undefined;
      next();
      return;
    }

    if (!checkServerConfigured()) {
      res.status(503).json({
        error: 'AUTH_NOT_CONFIGURED',
        message: 'A verificação do Firebase Authentication não está configurada no servidor.',
      });
      return;
    }

    if (!config.adminFirebaseUid && !config.adminEmail) {
      res.status(503).json({
        error: 'ADMIN_NOT_CONFIGURED',
        message:
          'Nenhum administrador autorizado foi configurado no servidor (ADMIN_FIREBASE_UID ou ADMIN_EMAIL).',
      });
      return;
    }

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Autenticação obrigatória para acessar o arquivo privado.',
      });
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Token de autenticação ausente.',
      });
      return;
    }

    let decoded: DecodedIdToken;
    try {
      decoded = await verifyToken(token);
    } catch {
      res.status(401).json({
        error: 'INVALID_TOKEN',
        message: 'Sessão inválida ou expirada. Faça login novamente com sua conta Google.',
      });
      return;
    }

    const evaluation = evaluateDecodedAdminToken(decoded, config);
    if (!evaluation.allowed) {
      res.status(evaluation.statusCode ?? 403).json({
        error: evaluation.error ?? 'FORBIDDEN',
        message: evaluation.message ?? 'Acesso negado.',
      });
      return;
    }

    const tokenEmail = evaluation.email ?? '';
    let dbUserId: string | null = null;
    let userSyncError: string | undefined;

    try {
      const synced = await syncUser(decoded, tokenEmail);
      if (synced !== null) {
        const validUuid = isDatabaseUuid(synced);
        if (!validUuid) {
          userSyncError =
            'Identificador de usuário inválido retornado pela sincronização no PostgreSQL.';
        } else {
          dbUserId = validUuid;
        }
      }
    } catch (syncErr) {
      if (syncErr instanceof UserInactiveError) {
        res.status(403).json({
          error: 'USER_INACTIVE',
          message: syncErr.message,
        });
        return;
      }
      userSyncError =
        syncErr instanceof Error
          ? syncErr.message
          : 'Falha ao sincronizar o usuário autorizado no PostgreSQL.';
    }

    req.isDevBypass = false;
    req.verifiedByIdToken = true;
    req.userSyncError = userSyncError;
    req.authUser = {
      id: dbUserId,
      firebaseUid: decoded.uid,
      email: tokenEmail,
      displayName: decoded.name ?? null,
      photoUrl: decoded.picture ?? null,
      role: 'owner',
    };

    next();
  };
}

export function createRequireSyncedDatabaseUser(
  checkDbConfigured: () => boolean = isDatabaseConfigured
) {
  return function requireSyncedDatabaseUserMiddleware(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): void {
    if (!checkDbConfigured()) {
      res.status(503).json({
        error: 'DATABASE_NOT_CONFIGURED',
        message:
          'O banco PostgreSQL (Neon) ainda não está configurado. Defina DATABASE_URL nas variáveis de ambiente do servidor.',
      });
      return;
    }

    if (!req.isDevBypass) {
      const dbUserId = isDatabaseUuid(req.authUser?.id);
      if (req.userSyncError || !dbUserId) {
        res.status(503).json({
          error: 'USER_SYNC_FAILED',
          message:
            req.userSyncError ??
            'Não foi possível sincronizar o usuário autenticado no PostgreSQL. Operação bloqueada para evitar referências inválidas.',
        });
        return;
      }
    }

    next();
  };
}

export const requireSyncedDatabaseUser = createRequireSyncedDatabaseUser();
export const requireAdmin = createRequireAdminMiddleware();
