import { AlertCircle, Globe, Lock, Moon, ShieldCheck, Sun } from 'lucide-react';
import { useAuth } from '../components/AuthContext';
import { useTheme } from '../components/ThemeContext';

interface LoginPageProps {
  onOpenPublicArea: () => void;
}

export function LoginPage({ onOpenPublicArea }: LoginPageProps) {
  const { loginWithGoogle, loading, authError, systemStatus, firebaseUser, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();

  const firebaseReady =
    Boolean(systemStatus?.auth.firebaseClientConfigured) &&
    Boolean(systemStatus?.auth.firebaseServerConfigured);

  return (
    <div className="flex min-h-screen flex-col justify-between bg-slate-50 text-slate-900 dark:bg-[#090D16] dark:text-slate-100">
      <header className="flex items-center justify-between gap-8 border-b border-slate-200 bg-white px-6 py-4 dark:border-slate-800 dark:bg-[#0F1623]">
        <span className="font-display text-base font-semibold tracking-tight whitespace-nowrap shrink-0">
          Fábio Teraoka Personal Archive
        </span>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label="Alternar tema"
            className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={onOpenPublicArea}
            className="flex items-center gap-2 rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <Globe className="h-3.5 w-3.5" />
            <span>Consultar área pública</span>
          </button>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center px-4 py-12">
        <div className="rounded-xl border border-slate-200 bg-white p-8 dark:border-slate-800 dark:bg-[#0F1623]">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            <Lock className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
            <span>Acesso privado por padrão</span>
            <span aria-hidden="true">·</span>
            <span>Verificação server-side</span>
          </div>

          <h1 className="mt-3 font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Arquivo Pessoal Digital
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            Ambiente privado de gestão do conhecimento pessoal de Fábio Teraoka. Entre com a conta Google autorizada para acessar conversas de IA, documentos, projetos e decisões.
          </p>

          {authError && (
            <div className="mt-5 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="space-y-2">
                <p>{authError}</p>
                {firebaseUser && (
                  <button
                    type="button"
                    onClick={() => void logout()}
                    className="text-xs font-medium underline hover:no-underline"
                  >
                    Encerrar sessão desta conta Google
                  </button>
                )}
              </div>
            </div>
          )}

          {systemStatus && !firebaseReady && (
            <div className="mt-5 rounded-lg border border-amber-200 bg-amber-50/70 p-4 text-xs leading-relaxed text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/20 dark:text-amber-200">
              <p className="font-semibold">Firebase Authentication ainda não configurado</p>
              <p className="mt-1">
                Para habilitar o login com Google, configure as variáveis{' '}
                <code className="font-mono">VITE_FIREBASE_API_KEY</code>,{' '}
                <code className="font-mono">VITE_FIREBASE_AUTH_DOMAIN</code>,{' '}
                <code className="font-mono">VITE_FIREBASE_PROJECT_ID</code>,{' '}
                <code className="font-mono">VITE_FIREBASE_APP_ID</code>,{' '}
                <code className="font-mono">FIREBASE_PROJECT_ID</code> e{' '}
                <code className="font-mono">ADMIN_EMAIL</code> /{' '}
                <code className="font-mono">ADMIN_FIREBASE_UID</code>.
              </p>
            </div>
          )}

          <div className="mt-6 space-y-3">
            <button
              type="button"
              onClick={() => void loginWithGoogle()}
              disabled={loading || (systemStatus !== null && !firebaseReady)}
              className="flex w-full items-center justify-center gap-3 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>{loading ? 'Validando credenciais...' : 'Entrar com Google'}</span>
            </button>
          </div>

          <div className="mt-6 border-t border-slate-200 pt-5 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            {systemStatus?.database.provider === 'firestore' ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  Banco de dados:{' '}
                  <strong className="font-medium text-emerald-700 dark:text-emerald-400">
                    Cloud Firestore (ativo)
                  </strong>
                </span>
                <span>
                  Autenticação:{' '}
                  <strong className="font-medium text-slate-700 dark:text-slate-300">
                    Google (Firebase Auth)
                  </strong>
                </span>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  PostgreSQL:{' '}
                  <strong className="font-medium text-slate-700 dark:text-slate-300">
                    {systemStatus?.database.connected
                      ? 'Conectado'
                      : systemStatus?.database.configured
                      ? 'Erro de conexão'
                      : 'Aguardando configuração'}
                  </strong>
                </span>
                <span>
                  Armazenamento:{' '}
                  <strong className="font-medium text-slate-700 dark:text-slate-300">
                    {systemStatus?.storage.configured ? 'GCS conectado' : 'Aguardando GCS'}
                  </strong>
                </span>
              </div>
            )}
          </div>
        </div>
      </main>

      <footer className="border-t border-slate-200 py-4 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
        Fábio Teraoka Personal Archive · Privado por padrão
      </footer>
    </div>
  );
}
