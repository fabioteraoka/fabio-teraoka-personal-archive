import { AlertOctagon, Database, HardDrive, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { SystemStatus } from '../types/archive';
import { useAuth } from './AuthContext';

interface IntegrationNoticeProps {
  status: SystemStatus | null;
  onNavigateAdmin?: () => void;
}

export function IntegrationNotice({ status, onNavigateAdmin }: IntegrationNoticeProps) {
  const { authUser, loginWithGoogle } = useAuth();

  if (!status) return null;

  if (status.database.provider === 'firestore') {
    if (authUser) return null;

    return (
      <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 dark:border-blue-900/50 dark:bg-blue-950/20">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-blue-950 dark:text-blue-200">
              <Database className="h-4 w-4 shrink-0" />
              <span>Cloud Firestore ativo — entre com sua conta Google para gravar dados</span>
            </div>
            <p className="text-xs leading-relaxed text-blue-900/90 dark:text-blue-200/80">
              O banco de dados integrado já está provisionado e protegido pelas regras de segurança. Autentique-se com sua conta Google autorizada para consultar, importar e salvar seus registros privados.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loginWithGoogle()}
            className="inline-flex shrink-0 items-center gap-2 self-start rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-700 whitespace-nowrap sm:self-center"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>Entrar com Google</span>
          </button>
        </div>
      </div>
    );
  }

  const dbNotProvisioned = !status.database.configured;
  const dbConnectionFailed = status.database.configured && !status.database.connected;
  const storageNotProvisioned = !status.storage.configured;
  const pendingMigrations = status.database.connected && status.database.pendingMigrations > 0;

  if (!dbNotProvisioned && !dbConnectionFailed && !storageNotProvisioned && !pendingMigrations) {
    return null;
  }

  const hasConnectionError = dbConnectionFailed;

  return (
    <div
      className={`rounded-xl border p-4 ${
        hasConnectionError
          ? 'border-rose-200 bg-rose-50/70 dark:border-rose-900/50 dark:bg-rose-950/20'
          : 'border-amber-200 bg-amber-50/70 dark:border-amber-900/50 dark:bg-amber-950/20'
      }`}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-2">
          <div
            className={`flex items-center gap-2 text-sm font-semibold ${
              hasConnectionError
                ? 'text-rose-900 dark:text-rose-300'
                : 'text-amber-900 dark:text-amber-300'
            }`}
          >
            {hasConnectionError ? (
              <AlertOctagon className="h-4 w-4 shrink-0" />
            ) : (
              <ShieldAlert className="h-4 w-4 shrink-0" />
            )}
            <span>
              {hasConnectionError
                ? 'Falha de conexão em integração configurada'
                : 'Infraestrutura externa ainda não provisionada no ambiente'}
            </span>
          </div>
          <ul
            className={`space-y-1.5 text-xs leading-relaxed ${
              hasConnectionError
                ? 'text-rose-800 dark:text-rose-200/90'
                : 'text-amber-800 dark:text-amber-200/90'
            }`}
          >
            {dbNotProvisioned && (
              <li className="flex items-start gap-2">
                <Database className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  <strong>PostgreSQL (Neon / Cloud SQL) — não provisionado:</strong> Nenhuma
                  string ou socket de conexão (<code className="font-mono">DATABASE_URL</code> ou{' '}
                  <code className="font-mono">SQL_HOST</code>/<code className="font-mono">SQL_USER</code>/
                  <code className="font-mono">SQL_PASSWORD</code>/<code className="font-mono">SQL_DB_NAME</code>)
                  definida neste servidor. Não é erro de rede: o banco precisa ser provisionado e
                  vinculado ao ambiente para persistir dados.
                </span>
              </li>
            )}
            {dbConnectionFailed && (
              <li className="flex items-start gap-2">
                <Database className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  <strong>PostgreSQL (Neon / Cloud SQL) — falha de conexão:</strong> As variáveis
                  existem, porém o servidor não conseguiu conectar ao banco. Verifique instância
                  ativa, credenciais, SSL do Neon ou socket do Cloud SQL Auth Proxy.
                </span>
              </li>
            )}
            {pendingMigrations && (
              <li className="flex items-start gap-2">
                <Database className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  <strong>Migrations PostgreSQL — pendentes:</strong> Há{' '}
                  {status.database.pendingMigrations} migration(s) aguardando aplicação no banco.
                </span>
              </li>
            )}
            {storageNotProvisioned && (
              <li className="flex items-start gap-2">
                <HardDrive className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  <strong>Google Cloud Storage — não provisionado:</strong> Bucket privado ainda
                  não vinculado (<code className="font-mono">GCS_BUCKET_NAME</code> ausente). Não é
                  falha de permissão: uploads validam SHA-256 localmente sem simular gravação
                  externa até o bucket existir.
                </span>
              </li>
            )}
          </ul>
        </div>
        {onNavigateAdmin && (
          <button
            type="button"
            onClick={onNavigateAdmin}
            className={`shrink-0 self-start rounded-lg border bg-white px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              hasConnectionError
                ? 'border-rose-300 text-rose-900 hover:bg-rose-100 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-200 dark:hover:bg-rose-950/50'
                : 'border-amber-300 text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-200 dark:hover:bg-amber-950/50'
            }`}
          >
            Ver detalhes em Administração
          </button>
        )}
      </div>
    </div>
  );
}
