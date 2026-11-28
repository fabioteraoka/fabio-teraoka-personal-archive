import { useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './components/AuthContext';
import { LoadingState } from './components/EmptyState';
import { ThemeProvider } from './components/ThemeContext';
import { AppShell, type NavSectionId } from './layouts/AppShell';
import { PublicShell } from './layouts/PublicShell';
import { AdminPage } from './pages/AdminPage';
import { ArchiveBrowserPage } from './pages/ArchiveBrowserPage';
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

function parseInitialRoute(): { mode: 'private' | 'public'; shareToken: string | null } {
  const path = window.location.pathname;
  if (path.startsWith('/compartilhado/')) {
    const token = path.slice('/compartilhado/'.length).split('/')[0] || null;
    return { mode: 'public', shareToken: token };
  }
  if (path === '/publico') {
    return { mode: 'public', shareToken: null };
  }
  return { mode: 'private', shareToken: null };
}

function AppRouter() {
  const { authUser, isAuthorized, devAuthBypass, loading } = useAuth();
  const [routeState, setRouteState] = useState(parseInitialRoute);
  const [activeSection, setActiveSection] = useState<NavSectionId>('dashboard');
  const [searchSeed, setSearchSeed] = useState('');

  useEffect(() => {
    const onPopState = () => {
      setRouteState(parseInitialRoute());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const openPublicArea = (shareToken: string | null = null) => {
    const nextUrl = shareToken ? `/compartilhado/${shareToken}` : '/publico';
    window.history.pushState({}, '', nextUrl);
    setRouteState({ mode: 'public', shareToken });
  };

  const openPrivateArea = () => {
    window.history.pushState({}, '', '/');
    setRouteState({ mode: 'private', shareToken: null });
  };

  const handleNavigate = (section: NavSectionId, initialQuery?: string) => {
    if (typeof initialQuery === 'string') {
      setSearchSeed(initialQuery);
    }
    setActiveSection(section);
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
      {activeSection === 'documents' && <DocumentsPage />}
      {activeSection === 'projects' && <ProjectsPage />}
      {activeSection === 'knowledge' && <KnowledgePage />}
      {activeSection === 'decisions' && <DecisionsPage />}
      {activeSection === 'timeline' && <TimelinePage />}
      {activeSection === 'categories' && <CategoriesPage />}
      {activeSection === 'search' && <SearchPage initialQuery={searchSeed} />}
      {activeSection === 'shares' && <SharesPage />}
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
