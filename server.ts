import path from 'path';
import express from 'express';
import helmet from 'helmet';
import { getServerConfig } from './src/server/config/env.ts';
import { runMigrations } from './src/server/database/migrator.ts';
import { closePool, isDatabaseConfigured } from './src/server/database/pool.ts';
import { backupImportRoutes } from './src/server/routes/backupImportRoutes.ts';
import { integrationRoutes } from './src/server/routes/integrationRoutes.ts';
import { privateRoutes } from './src/server/routes/privateRoutes.ts';
import { publicRoutes } from './src/server/routes/publicRoutes.ts';
import { systemRoutes } from './src/server/routes/systemRoutes.ts';

async function bootstrapServer() {
  const config = getServerConfig();
  const app = express();

  app.set('trust proxy', 1);

  // Cabeçalhos de segurança compatíveis com iframe do AI Studio e popup Google Auth
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginOpenerPolicy: false,
      crossOriginEmbedderPolicy: false,
      frameguard: false,
    })
  );

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));

  // Rotas de API
  app.use('/api', systemRoutes);
  app.use('/api', publicRoutes);
  app.use('/api/integrations', integrationRoutes);
  app.use('/api/backup-imports', backupImportRoutes);
  app.use('/api', privateRoutes);

  // Qualquer rota /api não encontrada retorna JSON 404
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API_NOT_FOUND', message: 'Endpoint não encontrado.' });
  });

  if (config.nodeEnv === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  // Executa migrations automaticamente na inicialização apenas se DATABASE_URL estiver configurada
  if (isDatabaseConfigured()) {
    try {
      const migrationResult = await runMigrations();
      if (migrationResult.executed.length > 0) {
        console.log(`[Migrations] Aplicadas: ${migrationResult.executed.join(', ')}`);
      }
    } catch (err) {
      console.error(
        '[Migrations] Aviso: não foi possível executar migrations automaticamente:',
        err instanceof Error ? err.message : err
      );
    }
  }

  const server = app.listen(config.port, '0.0.0.0', () => {
    console.log(`[Server] Fábio Teraoka Personal Archive ativo em http://0.0.0.0:${config.port}`);
  });

  const shutdown = async () => {
    server.close();
    await closePool();
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

bootstrapServer().catch((err) => {
  console.error('[Server] Falha crítica ao iniciar:', err);
  process.exit(1);
});
