import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  type Firestore,
} from 'firebase/firestore';
import firebaseAppletConfig from '../../firebase-applet-config.json';

function cleanVal(val: string | undefined): string | undefined {
  const trimmed = val?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

const appletHasValidConfig = Boolean(
  cleanVal(firebaseAppletConfig?.projectId) &&
    firebaseAppletConfig.projectId !== 'remixed-project-id' &&
    cleanVal(firebaseAppletConfig?.apiKey) &&
    cleanVal(firebaseAppletConfig?.authDomain) &&
    cleanVal(firebaseAppletConfig?.appId)
);

const firebaseConfig = {
  apiKey: cleanVal(import.meta.env.VITE_FIREBASE_API_KEY as string | undefined) ?? (appletHasValidConfig ? firebaseAppletConfig.apiKey : undefined),
  authDomain: cleanVal(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined) ?? (appletHasValidConfig ? firebaseAppletConfig.authDomain : undefined),
  projectId: cleanVal(import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined) ?? (appletHasValidConfig ? firebaseAppletConfig.projectId : undefined),
  appId: cleanVal(import.meta.env.VITE_FIREBASE_APP_ID as string | undefined) ?? (appletHasValidConfig ? firebaseAppletConfig.appId : undefined),
};

export const firestoreDatabaseId: string | undefined = appletHasValidConfig
  ? cleanVal(firebaseAppletConfig?.firestoreDatabaseId)
  : undefined;

export const isFirebaseClientConfigured = Boolean(
  firebaseConfig.apiKey &&
    firebaseConfig.authDomain &&
    firebaseConfig.projectId &&
    firebaseConfig.appId
);

export const isFirestoreClientConfigured = Boolean(
  isFirebaseClientConfigured && firestoreDatabaseId
);

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let cachedDb: Firestore | null = null;

function getFirebaseAppInstance(): FirebaseApp | null {
  if (!isFirebaseClientConfigured) {
    return null;
  }
  if (!cachedApp) {
    cachedApp = getApps().length ? getApp() : initializeApp(firebaseConfig);
  }
  return cachedApp;
}

export function getFirebaseAuthInstance(): Auth | null {
  const app = getFirebaseAppInstance();
  if (!app) {
    return null;
  }
  if (!cachedAuth) {
    cachedAuth = getAuth(app);
  }
  return cachedAuth;
}

export function getFirestoreDb(): Firestore | null {
  const app = getFirebaseAppInstance();
  if (!app || !firestoreDatabaseId) {
    return null;
  }
  if (!cachedDb) {
    cachedDb = getFirestore(app, firestoreDatabaseId);
  }
  return cachedDb;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const auth = getFirebaseAuthInstance();
  const currentUser = auth?.currentUser ?? null;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: currentUser?.uid ?? null,
      email: currentUser?.email ?? null,
      emailVerified: currentUser?.emailVerified ?? null,
      isAnonymous: currentUser?.isAnonymous ?? null,
      tenantId: currentUser?.tenantId ?? null,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) ?? [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<{
  configured: boolean;
  connected: boolean;
  latencyMs?: number;
  error?: string;
}> {
  const db = getFirestoreDb();
  if (!db) {
    return { configured: false, connected: false, error: 'Firestore não configurado.' };
  }
  const startedAt = Date.now();
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return {
      configured: true,
      connected: true,
      latencyMs: Date.now() - startedAt,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    return {
      configured: true,
      connected: false,
      error: message,
    };
  }
}

if (typeof window !== 'undefined' && isFirestoreClientConfigured) {
  void testFirestoreConnection();
}

export function subscribeAuthState(callback: (user: User | null) => void): () => void {
  const auth = getFirebaseAuthInstance();
  if (!auth) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(auth, callback);
}

export async function signInWithGoogle(): Promise<User> {
  const auth = getFirebaseAuthInstance();
  if (!auth) {
    throw new Error(
      'Firebase Authentication não está configurado no cliente.'
    );
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const result = await signInWithPopup(auth, provider);
    return result.user;
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (code === 'auth/popup-blocked') {
      throw new Error(
        'O navegador bloqueou a janela de login do Google. Permita pop-ups para este site e tente novamente.'
      );
    }
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      throw new Error('A janela de login com o Google foi fechada antes da conclusão.');
    }
    if (code === 'auth/unauthorized-domain') {
      throw new Error(
        'Este domínio ainda não está autorizado no Firebase Authentication para login com Google.'
      );
    }
    if (code === 'auth/network-request-failed') {
      throw new Error('Falha de conexão ao contatar o serviço de autenticação do Google.');
    }
    throw err;
  }
}

export async function signOutFirebase(): Promise<void> {
  const auth = getFirebaseAuthInstance();
  if (auth) {
    await signOut(auth);
  }
}

export async function getCurrentIdToken(forceRefresh = false): Promise<string | null> {
  const auth = getFirebaseAuthInstance();
  if (!auth || !auth.currentUser) {
    return null;
  }
  return auth.currentUser.getIdToken(forceRefresh);
}
