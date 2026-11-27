import { Database, HardDrive, ShieldAlert } from 'lucide-react';
import type { SystemStatus } from '../types/archive';

interface IntegrationNoticeProps {
  status: SystemStatus | null;
  onNavigateAdmin?: () => void;
}

export function IntegrationNotice({ status, onNavigateAdmin }: IntegrationNoticeProps) {
  if (!status) return null;

  const missingDb = !status.database.configured || !status.database.connected;
  const missingStorage = !status.storage.configured;
  const pendingMigrations = status.database.connected && status.database.pendingMigrations > 0;

  if (!missingDb && !missingStorage && !pendingMigrations) {
    return null;
  }

  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-900/50 dark:bg-amber-950/20">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-300">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>Integrações externas pendentes de configuração</span>
          </div>
          <ul className="space-y-1.5 text-xs leading-relaxed text-amber-800 dark:text-amber-200/90">
            {!status.database.configured && (
              <li className="flex items-center gap-2">
                <Database className="h-3.5 w-3.5 shrink-0" />
                <span>
                  <strong>PostgreSQL (Neon):</strong> Variável <code className="font-mono">DATABASE_URL</code> não configurada no servidor. Os registros não podem ser persistidos até configurar o banco.
                </span>
              </li>
            )}
            {status.database.configured && !status.database.connected && (
              <li className="flex items-center gap-2">
                <Database className="h-3.5 w-3.5 shrink-0" />
                <span>
                  <strong>PostgreSQL (Neon):</strong> Variável definida, porém a conexão falhou. Verifique a string de conexão SSL do Neon.
                </span>
              </li>
            )}
            {pendingMigrations && (
              <li className="flex items-center gap-2">
                <Database className="h-3.5 w-3.5 shrink-0" />
                <span>
                  <strong>Migrations PostgreSQL:</strong> Há {status.database.pendingMigrations} migration(s) pendente(s) de execução.
                </span>
              </li>
            )}
            {missingStorage && (
              <li className="flex items-center gap-2">
                <HardDrive className="h-3.5 w-3.5 shrink-0" />
                <span>
                  <strong>Google Cloud Storage:</strong> Variável <code className="font-mono">GCS_BUCKET_NAME</code> não configurada. Uploads validam integridade SHA-256 e metadados sem simular envio ao bucket externo.
                </span>
              </li>
            )}
          </ul>
        </div>
        {onNavigateAdmin && (
          <button
            type="button"
            onClick={onNavigateAdmin}
            className="shrink-0 self-start rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 transition-colors hover:bg-amber-100 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-200 dark:hover:bg-amber-950/50 whitespace-nowrap"
          >
            Ver detalhes em Administração
          </button>
        )}
      </div>
    </div>
  );
}
