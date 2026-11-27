import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { getServerConfig } from '../config/env.ts';

let firebaseAdminApp: App | null = null;

export function isFirebaseServerConfigured(): boolean {
  return Boolean(getServerConfig().firebaseProjectId);
}

function getFirebaseAdminApp(): App {
  if (firebaseAdminApp) {
    return firebaseAdminApp;
  }

  const { firebaseProjectId } = getServerConfig();
  if (!firebaseProjectId) {
    throw new Error('FIREBASE_NOT_CONFIGURED');
  }

  firebaseAdminApp = getApps().length
    ? getApp()
    : initializeApp({ projectId: firebaseProjectId });

  return firebaseAdminApp;
}

export async function verifyFirebaseIdToken(idToken: string): Promise<DecodedIdToken> {
  const app = getFirebaseAdminApp();
  const auth = getAuth(app);
  return auth.verifyIdToken(idToken);
}
