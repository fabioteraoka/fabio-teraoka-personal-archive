import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { AuthenticatedUser } from '../../types/archive.ts';
import { isFirebaseServerConfigured, verifyFirebaseIdToken } from '../authentication/firebaseAdmin.ts';
import { getServerConfig, type AppServerConfig } from '../config/env.ts';
import { isDatabaseConfigured, query } from '../database/pool.ts';

export interface AuthenticatedRequest extends Request {
  authUser?: AuthenticatedUser;
  isDevBypass?: boolean;
  verifiedByIdToken?: boolean;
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
  const tokenEmail = decoded.email?.toLowerCase() ?? null;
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

  if (decoded.email && decoded.email_verified === false) {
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

  const authorized =
    (uidConfigured || emailConfigured) && uidMatches && emailMatches;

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
  syncUser?: (decoded: DecodedIdToken, tokenEmail: string | null) => Promise<string>;
}

async function defaultSyncUser(decoded: DecodedIdToken, tokenEmail: string | null): Promise<string> {
  if (!isDatabaseConfigured()) {
    return decoded.uid;
  }
  try {
    const upserted = await query<{ id: string; role: 'owner' | 'admin' }>(
      `INSERT INTO users (firebase_uid, email, display_name, photo_url, role, last_login_at)
       VALUES ($1, $2, $3, $4, 'owner', NOW())
       ON CONFLICT (firebase_uid) DO UPDATE SET
         email = EXCLUDED.email,
         display_name = COALESCE(EXCLUDED.display_name, users.display_name),
         photo_url = COALESCE(EXCLUDED.photo_url, users.photo_url),
         last_login_at = NOW(),
         updated_at = NOW()
       RETURNING id, role`,
      [decoded.uid, tokenEmail ?? `${decoded.uid}@unknown`, decoded.name ?? null, decoded.picture ?? null]
    );
    return upserted.rows[0]?.id ?? decoded.uid;
  } catch (dbErr) {
    console.warn('[Auth] Aviso ao sincronizar usuário no PostgreSQL:', dbErr instanceof Error ? dbErr.message : dbErr);
    return decoded.uid;
  }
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

    try {
      const decoded = await verifyToken(token);
      const evaluation = evaluateDecodedAdminToken(decoded, config);

      if (!evaluation.allowed) {
        res.status(evaluation.statusCode ?? 403).json({
          error: evaluation.error ?? 'FORBIDDEN',
          message: evaluation.message ?? 'Acesso negado.',
        });
        return;
      }

      const tokenEmail = evaluation.email ?? null;
      const userId = await syncUser(decoded, tokenEmail);

      req.isDevBypass = false;
      req.verifiedByIdToken = true;
      req.authUser = {
        id: userId,
        firebaseUid: decoded.uid,
        email: tokenEmail ?? '',
        displayName: decoded.name ?? null,
        photoUrl: decoded.picture ?? null,
        role: 'owner',
      };

      next();
    } catch {
      res.status(401).json({
        error: 'INVALID_TOKEN',
        message: 'Sessão inválida ou expirada. Faça login novamente com sua conta Google.',
      });
    }
  };
}

export const requireAdmin = createRequireAdminMiddleware();
