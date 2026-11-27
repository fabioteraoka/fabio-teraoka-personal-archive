import type { NextFunction, Request, Response } from 'express';
import type { AuthenticatedUser } from '../../types/archive.ts';
import { isFirebaseServerConfigured, verifyFirebaseIdToken } from '../authentication/firebaseAdmin.ts';
import { getServerConfig } from '../config/env.ts';
import { isDatabaseConfigured, query } from '../database/pool.ts';

export interface AuthenticatedRequest extends Request {
  authUser?: AuthenticatedUser;
  isDevBypass?: boolean;
}

export async function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const config = getServerConfig();
  const authHeader = req.headers.authorization;

  // Modo DEV_AUTH_BYPASS: somente em desenvolvimento explícito, quando nenhum token foi enviado
  if (!authHeader && config.devAuthBypass) {
    req.isDevBypass = true;
    req.authUser = undefined;
    next();
    return;
  }

  if (!isFirebaseServerConfigured()) {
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
    const decoded = await verifyFirebaseIdToken(token);
    const tokenEmail = decoded.email?.toLowerCase() ?? null;
    const isGoogleSignIn =
      decoded.firebase?.sign_in_provider === 'google.com' || !decoded.firebase?.sign_in_provider;

    if (!isGoogleSignIn) {
      res.status(403).json({
        error: 'PROVIDER_NOT_ALLOWED',
        message: 'Apenas autenticação via conta Google é permitida nesta versão.',
      });
      return;
    }

    if (decoded.email && decoded.email_verified === false) {
      res.status(403).json({
        error: 'EMAIL_NOT_VERIFIED',
        message: 'O e-mail da conta Google precisa estar verificado.',
      });
      return;
    }

    const uidMatches = config.adminFirebaseUid
      ? decoded.uid === config.adminFirebaseUid
      : true;
    const emailMatches = config.adminEmail
      ? tokenEmail === config.adminEmail
      : true;

    const authorized =
      (Boolean(config.adminFirebaseUid) && decoded.uid === config.adminFirebaseUid) ||
      (Boolean(config.adminEmail) && tokenEmail === config.adminEmail && uidMatches && emailMatches);

    if (!authorized) {
      res.status(403).json({
        error: 'FORBIDDEN',
        message: 'Esta conta Google não possui autorização de administrador neste arquivo.',
      });
      return;
    }

    let userId = decoded.uid;

    if (isDatabaseConfigured()) {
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
        if (upserted.rows[0]) {
          userId = upserted.rows[0].id;
        }
      } catch (dbErr) {
        console.warn('[Auth] Aviso ao sincronizar usuário no PostgreSQL:', dbErr instanceof Error ? dbErr.message : dbErr);
      }
    }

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
}
