import { Router } from 'express';
import { checkDatabaseConnection } from '../database/pool.ts';
import { getPublicShareByToken, listPublicApprovedShares } from '../repositories/shareRepository.ts';

export const publicRoutes = Router();

publicRoutes.get('/public/archive', async (_req, res) => {
  const db = await checkDatabaseConnection();
  if (!db.configured || !db.connected) {
    res.json({
      databaseReady: false,
      items: [],
    });
    return;
  }

  try {
    const items = await listPublicApprovedShares();
    res.json({
      databaseReady: true,
      items,
    });
  } catch (err) {
    console.error('[Public] Erro ao consultar área pública:', err instanceof Error ? err.message : err);
    res.status(500).json({
      error: 'PUBLIC_QUERY_FAILED',
      message: 'Não foi possível carregar o conteúdo público autorizado.',
    });
  }
});

publicRoutes.get('/public/share/:token', async (req, res) => {
  const token = req.params.token;
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(token)) {
    res.status(400).json({
      error: 'INVALID_SHARE_TOKEN',
      message: 'Identificador de compartilhamento inválido.',
    });
    return;
  }

  const db = await checkDatabaseConnection();
  if (!db.configured || !db.connected) {
    res.status(503).json({
      error: 'DATABASE_UNAVAILABLE',
      message: 'O banco de dados ainda não está disponível para consulta pública.',
    });
    return;
  }

  try {
    const share = await getPublicShareByToken(token);
    if (!share) {
      res.status(404).json({
        error: 'SHARE_NOT_FOUND',
        message: 'Conteúdo não encontrado, expirado ou revogado pelo proprietário.',
      });
      return;
    }

    res.json({ item: share });
  } catch (err) {
    console.error('[Public] Erro ao consultar token:', err instanceof Error ? err.message : err);
    res.status(500).json({
      error: 'PUBLIC_QUERY_FAILED',
      message: 'Erro ao consultar compartilhamento.',
    });
  }
});
