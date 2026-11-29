import { getCurrentIdToken, isFirestoreClientConfigured } from './firebaseClient';
import { handleFirestoreApiRequest } from './firestoreArchiveStore';

let devAuthBypassEnabled = false;
let firestoreModeEnabled = isFirestoreClientConfigured;

export function setDevAuthBypassClientFlag(active: boolean): void {
  devAuthBypassEnabled = Boolean(import.meta.env.DEV && active);
}

export function setFirestoreModeClientFlag(active: boolean): void {
  firestoreModeEnabled = Boolean(active && isFirestoreClientConfigured);
}

export function isFirestoreModeClientEnabled(): boolean {
  return firestoreModeEnabled;
}

function shouldUseFirestoreStore(path: string): boolean {
  if (!firestoreModeEnabled) return false;
  if (!path.startsWith('/api/')) return false;
  if (
    path.startsWith('/api/system/') ||
    path.startsWith('/api/health') ||
    path === '/api/me' ||
    path.startsWith('/api/integrations/') ||
    path.startsWith('/api/admin/ai-bridge/') ||
    path.startsWith('/api/backup-imports/')
  ) {
    return false;
  }
  return true;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code = 'API_ERROR') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function parseErrorResponse(res: Response): Promise<never> {
  let payload: { message?: string; error?: string } = {};
  try {
    payload = (await res.json()) as { message?: string; error?: string };
  } catch {
    // Corpo não JSON
  }
  throw new ApiError(
    payload.message || `Erro HTTP ${res.status} ao comunicar com o servidor.`,
    res.status,
    payload.error || 'HTTP_ERROR'
  );
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { requireAuth?: boolean } = {}
): Promise<T> {
  if (shouldUseFirestoreStore(path)) {
    try {
      return await handleFirestoreApiRequest<T>(path, options);
    } catch (err) {
      if (err instanceof ApiError) throw err;
      const message = err instanceof Error ? err.message : 'Erro ao acessar o Cloud Firestore.';
      const status = message.includes('Entrar com Google') ? 401 : 400;
      throw new ApiError(message, status, 'FIRESTORE_ERROR');
    }
  }

  const { requireAuth = true, headers: customHeaders, ...rest } = options;
  const headers = new Headers(customHeaders);

  if (requireAuth) {
    const token = await getCurrentIdToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    } else if (!(import.meta.env.DEV && devAuthBypassEnabled)) {
      throw new ApiError('Sessão não autenticada.', 401, 'UNAUTHORIZED');
    }
  }

  if (rest.body && !(rest.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...rest,
    headers,
  });

  if (!res.ok) {
    return parseErrorResponse(res);
  }

  return (await res.json()) as T;
}

export async function downloadPrivateBackupObject(
  objectKey: string,
  suggestedFilename?: string
): Promise<void> {
  const token = await getCurrentIdToken();
  if (!token) {
    throw new ApiError(
      'Sessão Google não autenticada para download de arquivo privado.',
      401,
      'AUTH_TOKEN_REQUIRED'
    );
  }

  const res = await fetch(
    `/api/backup-imports/objects/download?key=${encodeURIComponent(objectKey)}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );

  if (!res.ok) {
    return parseErrorResponse(res);
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = suggestedFilename || objectKey.split('/').pop() || 'arquivo-backup';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

