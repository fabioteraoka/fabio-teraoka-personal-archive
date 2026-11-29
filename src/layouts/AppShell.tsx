import { useState, type ReactNode } from 'react';
import {
  Archive,
  BookOpen,
  Clock,
  FileText,
  FolderKanban,
  GitCommitHorizontal,
  Globe,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquareText,
  Moon,
  Search,
  Settings,
  Share2,
  ShieldCheck,
  Sun,
  Tags,
  Upload,
  X,
} from 'lucide-react';
import { useAuth } from '../components/AuthContext';
import { useTheme } from '../components/ThemeContext';

export type NavSectionId =
  | 'dashboard'
  | 'archive'
  | 'conversations'
  | 'documents'
  | 'projects'
  | 'knowledge'
  | 'decisions'
  | 'timeline'
  | 'categories'
  | 'search'
  | 'shares'
  | 'backup_imports'
  | 'ai_integrations'
  | 'admin';

export interface NavItem {
  id: NavSectionId;
  label: string;
  icon: typeof LayoutDashboard;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Visão geral', icon: LayoutDashboard },
  { id: 'archive', label: 'Meu arquivo', icon: Archive },
  { id: 'conversations', label: 'Conversas de IA', icon: MessageSquareText },
  { id: 'documents', label: 'Documentos', icon: FileText },
  { id: 'projects', label: 'Projetos', icon: FolderKanban },
  { id: 'knowledge', label: 'Conhecimentos', icon: BookOpen },
  { id: 'decisions', label: 'Decisões', icon: GitCommitHorizontal },
  { id: 'timeline', label: 'Linha do tempo', icon: Clock },
  { id: 'categories', label: 'Categorias', icon: Tags },
  { id: 'search', label: 'Pesquisa', icon: Search },
  { id: 'shares', label: 'Compartilhamentos', icon: Share2 },
  { id: 'backup_imports', label: 'Importar backups de IAs', icon: Upload },
  { id: 'ai_integrations', label: 'Integrações com IAs', icon: KeyRound },
  { id: 'admin', label: 'Administração', icon: ShieldCheck },
];

interface AppShellProps {
  activeSection: NavSectionId;
  onSelectSection: (section: NavSectionId) => void;
  onOpenPublicArea: () => void;
  children: ReactNode;
}

export function AppShell({
  activeSection,
  onSelectSection,
  onOpenPublicArea,
  children,
}: AppShellProps) {
  const { authUser, authError, devAuthBypass, systemStatus, loginWithGoogle, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const currentNav = NAV_ITEMS.find((item) => item.id === activeSection) ?? NAV_ITEMS[0];

  const handleNavClick = (id: NavSectionId) => {
    onSelectSection(id);
    setMobileMenuOpen(false);
  };

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between bg-white dark:bg-[#0F1623]">
      <div>
        <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5 dark:border-slate-800">
          <div className="min-w-0">
            <span className="block truncate font-display text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Fábio Teraoka
            </span>
            <span className="block truncate text-xs text-slate-500 dark:text-slate-400">
              Personal Archive
            </span>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden dark:text-slate-400 dark:hover:bg-slate-800"
            aria-label="Fechar menu"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav aria-label="Navegação principal" className="space-y-0.5 px-3 py-4">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = item.id === activeSection;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-600/10 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-slate-200 p-3 dark:border-slate-800">
        {authUser ? (
          <div className="mb-2 flex items-center gap-3 rounded-lg px-2 py-2">
            {authUser.photoUrl ? (
              <img
                src={authUser.photoUrl}
                alt={authUser.displayName ?? 'Usuário autenticado'}
                referrerPolicy="no-referrer"
                className="h-9 w-9 shrink-0 rounded-lg border border-slate-200 object-cover dark:border-slate-700"
              />
            ) : (
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-xs font-semibold text-white dark:bg-slate-700">
                FT
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                {authUser.displayName || 'Proprietário'}
              </p>
              <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                {authUser.email}
              </p>
            </div>
          </div>
        ) : (
          <div className="mb-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-800 dark:bg-slate-900/60">
            <p className="truncate text-xs font-medium text-slate-700 dark:text-slate-300">
              Sem usuário autenticado
            </p>
            <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
              Navegação de desenvolvimento
            </p>
          </div>
        )}

        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => handleNavClick('admin')}
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100 whitespace-nowrap"
          >
            <Settings className="h-4 w-4 shrink-0" />
            <span>Configurações</span>
          </button>
          {authUser ? (
            <button
              type="button"
              onClick={() => void logout()}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-red-50 hover:text-red-700 dark:text-slate-400 dark:hover:bg-red-950/30 dark:hover:text-red-300 whitespace-nowrap"
            >
              <LogOut className="h-4 w-4 shrink-0" />
              <span>Sair</span>
            </button>
          ) : systemStatus?.auth.firebaseClientConfigured ? (
            <button
              type="button"
              onClick={() => void loginWithGoogle()}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-blue-600 transition-colors hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/30 whitespace-nowrap"
            >
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>Entrar com Google</span>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900 dark:bg-[#090D16] dark:text-slate-100">
      {/* Sidebar Desktop */}
      <aside className="hidden w-[260px] shrink-0 border-r border-slate-200 lg:block dark:border-slate-800">
        <div className="sticky top-0 h-screen overflow-y-auto">{sidebarContent}</div>
      </aside>

      {/* Sidebar Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-[270px] border-r border-slate-200 dark:border-slate-800">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white/95 px-4 backdrop-blur-sm sm:px-6 dark:border-slate-800 dark:bg-[#0F1623]/95">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Abrir navegação"
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <span className="hidden text-slate-400 sm:inline dark:text-slate-500">
                Arquivo Privado
              </span>
              <span className="hidden text-slate-300 sm:inline dark:text-slate-700">/</span>
              <h1 className="truncate font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                {currentNav.label}
              </h1>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onOpenPublicArea}
              className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Globe className="h-3.5 w-3.5" />
              <span>Área pública</span>
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro'}
              className="rounded-lg border border-slate-200 p-2 text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </header>

        {devAuthBypass && (
          <div className="border-b border-amber-200/80 bg-amber-50/70 px-4 py-1.5 text-xs text-amber-900 sm:px-6 dark:border-amber-900/40 dark:bg-amber-950/25 dark:text-amber-200">
            Modo de desenvolvimento — autenticação temporariamente desativada
          </div>
        )}

        {authError && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-900 sm:px-6 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200">
            <span>{authError}</span>
            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => void loginWithGoogle()}
                className="font-semibold text-rose-700 hover:underline dark:text-rose-300"
              >
                Tentar outra conta Google
              </button>
              <button
                type="button"
                onClick={() => void logout()}
                className="text-slate-600 hover:underline dark:text-slate-300"
              >
                Limpar sessão
              </button>
            </div>
          </div>
        )}

        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8">
          {children}
        </main>
      </div>
    </div>
  );
}
