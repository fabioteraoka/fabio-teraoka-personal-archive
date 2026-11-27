import type { ReactNode } from 'react';
import { Lock, Moon, Sun } from 'lucide-react';
import { useTheme } from '../components/ThemeContext';

interface PublicShellProps {
  onOpenPrivateArea: () => void;
  onNavigatePublicHome: () => void;
  children: ReactNode;
}

export function PublicShell({
  onOpenPrivateArea,
  onNavigatePublicHome,
  children,
}: PublicShellProps) {
  const { theme, toggleTheme } = useTheme();

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-[#090D16] dark:text-slate-100">
      <header className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0F1623]">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-8 px-4 py-4 sm:px-6">
          <button
            type="button"
            onClick={onNavigatePublicHome}
            className="font-display text-base font-semibold tracking-tight text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400 whitespace-nowrap shrink-0"
          >
            Fábio Teraoka Personal Archive
          </button>

          <nav className="hidden items-center gap-6 text-sm font-medium text-slate-600 sm:flex dark:text-slate-300">
            <button
              type="button"
              onClick={onNavigatePublicHome}
              className="hover:text-slate-900 dark:hover:text-white whitespace-nowrap shrink-0"
            >
              Consulta pública
            </button>
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro'}
              className="rounded-lg border border-slate-200 p-2 text-slate-600 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={onOpenPrivateArea}
              className="flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-700 whitespace-nowrap shrink-0"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>Área privada</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">{children}</main>

      <footer className="mt-12 border-t border-slate-200 py-6 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
        Área pública de consulta somente leitura · Exibição restrita a conteúdos explicitamente autorizados pelo proprietário.
      </footer>
    </div>
  );
}
