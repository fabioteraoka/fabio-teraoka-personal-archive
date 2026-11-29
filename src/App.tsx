import { useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './components/AuthContext';
import { LoadingState } from './components/EmptyState';
import { ThemeProvider } from './components/ThemeContext';
import { AppShell, type NavSectionId } from './layouts/AppShell';
import { PublicShell } from './layouts/PublicShell';
import { AdminPage } from './pages/AdminPage';
import { AiIntegrationsPage } from './pages/AiIntegrationsPage';
import { ArchiveBrowserPage } from './pages/ArchiveBrowserPage';
import { BackupImporterPage } from './pages/BackupImporterPage';
import { CategoriesPage } from './pages/CategoriesPage';
import { ConversationsPage } from './pages/ConversationsPage';
import { DashboardPage } from './pages/DashboardPage';
import { DecisionsPage } from './pages/DecisionsPage';
import { DocumentsPage } from './pages/DocumentsPage';
import { KnowledgePage } from './pages/KnowledgePage';
import { LoginPage } from './pages/LoginPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { PublicAreaPage } from './pages/PublicAreaPage';
import { SearchPage } from './pages/SearchPage';
import { SharesPage } from './pages/SharesPage';
import { TimelinePage } from './pages/TimelinePage';

const SECTION_PATH_MAP: Record<NavSectionId, string> = {
  dashboard: '/',
  archive: '/arquivo',
  conversations: '/conversas',
  documents: '/documentos',
  projects: '/projetos',
  knowledge: '/conhecimentos',
  decisions: '/decisoes',
  timeline: '/linha-do-tempo',
  categories: '/categorias',
  search: '/pesquisa',
  shares: '/compartilhamentos',
  backup_imports: '/importar-backups',
  ai_integrations: '/integracoes-ia',
  admin: '/admin',
};

function resolveSectionFromPath(pathname: string): NavSectionId {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/integracoes-ia' || clean === '/integracoes-ias' || clean === '/admin/integracoes-ia') {
    return 'ai_integrations';
  }
  if (clean === '/importar-backups' || clean === '/importar-backups-ias') {
    return 'backup_imports';
  }
  if (clean === '/notebooklm' || clean === '/cadernos') {
    return 'documents';
  }
  const match = (Object.entries(SECTION_PATH_MAP) as Array<[NavSectionId, string]>).find(
    ([, routePath]) => routePath === clean
  );
  return match ? match[0] : 'dashboard';
}

function parseInitialRoute(): {
  mode: 'private' | 'public';
  shareToken: string | null;
  section: NavSectionId;
} {
  const path = window.location.pathname;
  if (path.startsWith('/compartilhado/')) {
    const token = path.slice('/compartilhado/'.length).split('/')[0] || null;
    return { mode: 'public', shareToken: token, section: 'dashboard' };
  }
  if (path === '/publico') {
    return { mode: 'public', shareToken: null, section: 'dashboard' };
  }
  return {
    mode: 'private',
    shareToken: null,
    section: resolveSectionFromPath(path),
  };
}

function AppRouter() {
  const { authUser, isAuthorized, devAuthBypass, loading } = useAuth();
  const [routeState, setRouteState] = useState(parseInitialRoute);
  const [activeSection, setActiveSection] = useState<NavSectionId>(
    () => parseInitialRoute().section
  );
  const [searchSeed, setSearchSeed] = useState('');

  useEffect(() => {
    const onPopState = () => {
      const next = parseInitialRoute();
      setRouteState(next);
      if (next.mode === 'private') {
        setActiveSection(next.section);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const openPublicArea = (shareToken: string | null = null) => {
    const nextUrl = shareToken ? `/compartilhado/${shareToken}` : '/publico';
    window.history.pushState({}, '', nextUrl);
    setRouteState({ mode: 'public', shareToken, section: activeSection });
  };

  const openPrivateArea = () => {
    const targetUrl = SECTION_PATH_MAP[activeSection] ?? '/';
    window.history.pushState({}, '', targetUrl);
    setRouteState({ mode: 'private', shareToken: null, section: activeSection });
  };

  const handleNavigate = (section: NavSectionId, initialQuery?: string) => {
    if (typeof initialQuery === 'string') {
      setSearchSeed(initialQuery);
    }
    setActiveSection(section);
    const targetUrl = SECTION_PATH_MAP[section] ?? '/';
    if (window.location.pathname !== targetUrl) {
      window.history.pushState({}, '', targetUrl);
    }
  };

  if (routeState.mode === 'public') {
    return (
      <PublicShell
        onOpenPrivateArea={openPrivateArea}
        onNavigatePublicHome={() => openPublicArea(null)}
      >
        <PublicAreaPage
          shareToken={routeState.shareToken}
          onSelectShareToken={(token) => openPublicArea(token)}
        />
      </PublicShell>
    );
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6 dark:bg-[#090D16]">
        <div className="w-full max-w-md">
          <LoadingState label="Verificando sessão privada..." />
        </div>
      </div>
    );
  }

  if (!isAuthorized && !devAuthBypass) {
    return <LoginPage onOpenPublicArea={() => openPublicArea(null)} />;
  }

  return (
    <AppShell
      key={authUser?.firebaseUid ?? 'guest'}
      activeSection={activeSection}
      onSelectSection={(sec) => handleNavigate(sec)}
      onOpenPublicArea={() => openPublicArea(null)}
    >
      {activeSection === 'dashboard' && <DashboardPage onNavigate={handleNavigate} />}
      {activeSection === 'archive' && <ArchiveBrowserPage onNavigate={handleNavigate} />}
      {activeSection === 'conversations' && <ConversationsPage />}
      {activeSection === 'documents' && (
        <DocumentsPage
          initialTab={
            window.location.pathname.replace(/\/+$/, '') === '/notebooklm' ||
            window.location.pathname.replace(/\/+$/, '') === '/cadernos'
              ? 'notebooks'
              : 'documents'
          }
          onOpenBackupImporter={() => handleNavigate('backup_imports')}
        />
      )}
      {activeSection === 'projects' && <ProjectsPage />}
      {activeSection === 'knowledge' && <KnowledgePage />}
      {activeSection === 'decisions' && <DecisionsPage />}
      {activeSection === 'timeline' && <TimelinePage />}
      {activeSection === 'categories' && <CategoriesPage />}
      {activeSection === 'search' && <SearchPage initialQuery={searchSeed} />}
      {activeSection === 'shares' && <SharesPage />}
      {activeSection === 'backup_imports' && <BackupImporterPage />}
      {activeSection === 'ai_integrations' && <AiIntegrationsPage />}
      {activeSection === 'admin' && <AdminPage />}
    </AppShell>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <AppRouter />
      </AuthProvider>
    </ThemeProvider>
  );
}
