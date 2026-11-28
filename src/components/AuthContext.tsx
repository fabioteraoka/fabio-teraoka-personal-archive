import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { User } from 'firebase/auth';
import {
  ApiError,
  apiRequest,
  isFirestoreModeClientEnabled,
  setDevAuthBypassClientFlag,
  setFirestoreModeClientFlag,
} from '../services/apiClient';
import {
  isFirebaseClientConfigured,
  signInWithGoogle,
  signOutFirebase,
  subscribeAuthState,
} from '../services/firebaseClient';
import {
  ensureFirestoreUserProfile,
  syncFirestoreWithAiBridge,
} from '../services/firestoreArchiveStore';
import type { AuthenticatedUser, SystemStatus } from '../types/archive';

interface AuthContextValue {
  firebaseUser: User | null;
  authUser: AuthenticatedUser | null;
  systemStatus: SystemStatus | null;
  loading: boolean;
  authError: string | null;
  isAuthorized: boolean;
  devAuthBypass: boolean;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  refreshStatus: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authUser, setAuthUser] = useState<AuthenticatedUser | null>(null);
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [statusLoaded, setStatusLoaded] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);
  const [verifyingSession, setVerifyingSession] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const verificationInFlightRef = useRef<{ uid: string; promise: Promise<void> } | null>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const status = await apiRequest<SystemStatus>('/api/system/status', { requireAuth: false });
      setSystemStatus(status);
      setDevAuthBypassClientFlag(Boolean(import.meta.env.DEV && status.auth.devAuthBypass));
      setFirestoreModeClientFlag(status.database.provider === 'firestore');
    } catch {
      setDevAuthBypassClientFlag(false);
    } finally {
      setStatusLoaded(true);
    }
  }, []);

  const verifyBackendSession = useCallback(async (user: User | null) => {
    if (!user) {
      verificationInFlightRef.current = null;
      setAuthUser(null);
      setVerifyingSession(false);
      setAuthChecked(true);
      return;
    }

    if (verificationInFlightRef.current?.uid === user.uid) {
      return verificationInFlightRef.current.promise;
    }

    const promise = (async () => {
      setVerifyingSession(true);
      setAuthError(null);
      try {
        const res = await apiRequest<{ user: AuthenticatedUser | null }>('/api/me', {
          requireAuth: true,
        });
        setAuthUser(res.user);
        if (res.user && isFirestoreModeClientEnabled()) {
          await ensureFirestoreUserProfile();
          void syncFirestoreWithAiBridge().catch((err) => {
            console.warn('[AI Bridge Sync]', err);
          });
        }
      } catch (err) {
        setAuthUser(null);
        if (err instanceof ApiError) {
          setAuthError(err.message);
        } else {
          setAuthError('Não foi possível validar sua sessão no servidor.');
        }
      } finally {
        if (verificationInFlightRef.current?.uid === user.uid) {
          verificationInFlightRef.current = null;
        }
        setVerifyingSession(false);
        setAuthChecked(true);
      }
    })();

    verificationInFlightRef.current = { uid: user.uid, promise };
    return promise;
  }, []);

  useEffect(() => {
    void refreshStatus();
    const unsubscribe = subscribeAuthState((user) => {
      setFirebaseUser(user);
      void verifyBackendSession(user);
    });
    return () => unsubscribe();
  }, [refreshStatus, verifyBackendSession]);

  const loginWithGoogle = async () => {
    setAuthError(null);
    if (!isFirebaseClientConfigured) {
      setAuthError(
        'O Firebase Authentication ainda não foi configurado nas variáveis de ambiente (VITE_FIREBASE_*).'
      );
      return;
    }
    try {
      setVerifyingSession(true);
      const user = await signInWithGoogle();
      setFirebaseUser(user);
      await verifyBackendSession(user);
    } catch (err) {
      setVerifyingSession(false);
      const message =
        err instanceof Error
          ? err.message
          : 'Falha ao iniciar autenticação com o Google.';
      setAuthError(message);
    }
  };

  const logout = async () => {
    await signOutFirebase();
    setAuthUser(null);
    setFirebaseUser(null);
    setAuthError(null);
  };

  const devAuthBypass = Boolean(
    import.meta.env.DEV && systemStatus?.auth.devAuthBypass && !authUser
  );

  const loading = !statusLoaded || !authChecked || verifyingSession;

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        authUser,
        systemStatus,
        loading,
        authError,
        isAuthorized: Boolean(authUser),
        devAuthBypass,
        loginWithGoogle,
        logout,
        refreshStatus,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth deve ser usado dentro de AuthProvider');
  return ctx;
}
