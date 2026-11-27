import { getCurrentIdToken } from './firebaseClient';

let devAuthBypassEnabled = false;

export function setDevAuthBypassClientFlag(active: boolean): void {
  devAuthBypassEnabled = Boolean(import.meta.env.DEV && active);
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
