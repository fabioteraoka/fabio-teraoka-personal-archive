import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  analyzeBackupPackage,
  extractBackupWithAdapter,
} from '../../src/shared/backup/adapters/index.ts';
import { parseTimestampFlexible } from '../../src/shared/backup/adapters/types.ts';
import {
  assertFirestoreDocWithinLimit,
  makeDeterministicId,
  paginateArray,
  runInBatches,
  SAFE_FIRESTORE_BATCH_MAX_OPS,
  SAFE_FIRESTORE_DOC_MAX_BYTES,
  splitTextIntoChunks,
} from '../../src/shared/backup/firestoreChunking.ts';
import {
  sha256BytesSync,
  sha256FileIncremental,
} from '../../src/shared/backup/sha256Stream.ts';
import { DEFAULT_BACKUP_ZIP_LIMITS } from '../../src/shared/backup/types.ts';
import {
  createBufferRandomAccessSource,
  readZipCentralDirectory,
  readZipEntryText,
} from '../../src/shared/backup/zipReader.ts';
import { ZipSecurityError } from '../../src/shared/backup/zipSecurity.ts';
import { buildSyntheticZip } from '../helpers/zipBuilder.ts';

// 1. Detecção de tipo de ZIP (ChatGPT, Grok, Takeout, Claude, Inconclusivo + override)
test('[Backup Unit] Detecta corretamente ChatGPT, Grok, Google Takeout, Claude e inconclusivo com override', async () => {
  // ChatGPT
  const gptZip = buildSyntheticZip([
    { path: 'export_manifest.json', data: '{"version":"1.0"}' },
    {
      path: 'conversations-000.json',
      data: JSON.stringify([{ id: 'c1', title: 'Teste GPT', mapping: {} }]),
    },
  ]);
  const gptSha = sha256BytesSync(gptZip);
  const gptAnalysis = await analyzeBackupPackage({
    source: createBufferRandomAccessSource(gptZip),
    zipFilename: 'chatgpt-export.zip',
    zipSha256: gptSha,
  });
  assert.equal(gptAnalysis.preAnalysis.detectedOrigin, 'chatgpt');
  assert.equal(gptAnalysis.preAnalysis.compatibleForAutoImport, true);

  // Grok
  const grokZip = buildSyntheticZip([
    {
      path: 'prod-grok-backend.json',
      data: JSON.stringify({ conversations: [] }),
    },
  ]);
  const grokAnalysis = await analyzeBackupPackage({
    source: createBufferRandomAccessSource(grokZip),
    zipFilename: 'grok-export.zip',
    zipSha256: sha256BytesSync(grokZip),
  });
  assert.equal(grokAnalysis.preAnalysis.detectedOrigin, 'grok');
  assert.equal(grokAnalysis.preAnalysis.compatibleForAutoImport, true);

  // Google Takeout (Gemini + NotebookLM no mesmo ZIP)
  const takeoutZip = buildSyntheticZip([
    { path: 'Takeout/archive_browser.html', data: '<html><body>Takeout</body></html>' },
    {
      path: 'Takeout/Minha atividade/Gemini/MinhaAtividade.json',
      data: JSON.stringify([{ title: 'Solicitou teste', time: '2025-05-01T10:00:00Z' }]),
    },
    {
      path: 'Takeout/NotebookLM/Caderno X/fonte.txt',
      data: 'Conteúdo da fonte do caderno.',
    },
  ]);
  const takeoutAnalysis = await analyzeBackupPackage({
    source: createBufferRandomAccessSource(takeoutZip),
    zipFilename: 'takeout-2025.zip',
    zipSha256: sha256BytesSync(takeoutZip),
  });
  assert.equal(takeoutAnalysis.preAnalysis.detectedOrigin, 'google_takeout');
  assert.ok(takeoutAnalysis.preAnalysis.detectedPlatforms.includes('gemini'));
  assert.ok(takeoutAnalysis.preAnalysis.detectedPlatforms.includes('notebooklm'));
  assert.equal(takeoutAnalysis.preAnalysis.compatibleForAutoImport, true);

  // Claude (adaptador futuro: não gera registros falsos)
  const claudeZip = buildSyntheticZip([
    {
      path: 'conversations.json',
      data: JSON.stringify([
        {
          uuid: 'claude-conv-1',
          name: 'Conversa Claude',
          chat_messages: [{ uuid: 'm1', sender: 'human', text: 'Olá' }],
        },
      ]),
    },
  ]);
  const claudeAnalysis = await analyzeBackupPackage({
    source: createBufferRandomAccessSource(claudeZip),
    zipFilename: 'claude-data.zip',
    zipSha256: sha256BytesSync(claudeZip),
  });
  assert.equal(claudeAnalysis.preAnalysis.detectedOrigin, 'claude');
  assert.equal(claudeAnalysis.preAnalysis.compatibleForAutoImport, false);
  const claudeExtract = await extractBackupWithAdapter({
    context: claudeAnalysis.context,
    origin: 'claude',
  });
  assert.equal(claudeExtract.result.conversations.length, 0);
  assert.equal(claudeExtract.result.documents.length, 0);

  // Inconclusivo + override manual
  const unknownZip = buildSyntheticZip([
    {
      path: 'dados/conversas_exportadas.json',
      data: JSON.stringify([{ id: 'c_manual', title: 'Manual GPT', mapping: {} }]),
    },
  ]);
  const unknownSha = sha256BytesSync(unknownZip);
  const incAnalysis = await analyzeBackupPackage({
    source: createBufferRandomAccessSource(unknownZip),
    zipFilename: 'desconhecido.zip',
    zipSha256: unknownSha,
  });
  assert.equal(incAnalysis.preAnalysis.detectedOrigin, 'inconclusive');
  assert.equal(incAnalysis.preAnalysis.compatibleForAutoImport, false);

  const overrideAnalysis = await analyzeBackupPackage({
    source: createBufferRandomAccessSource(unknownZip),
    zipFilename: 'desconhecido.zip',
    zipSha256: unknownSha,
    selectedOrigin: 'chatgpt',
  });
  assert.equal(overrideAnalysis.preAnalysis.detectedOrigin, 'chatgpt');
  assert.equal(overrideAnalysis.preAnalysis.confidence, 'high');
});

// 2. ZIP válido com múltiplas conversas e ramificações (ChatGPT mapping + ramos alternativos)
test('[Backup Unit] Extrai múltiplas conversas ChatGPT preservando árvore mapping, current_node e ramos alternativos', async () => {
  const convPayload = [
    {
      id: 'gpt-conv-1',
      title: 'Arquitetura com ramificação',
      create_time: 1710000000,
      update_time: 1710000300,
      current_node: 'node-b2',
      default_model_slug: 'gpt-4o',
      mapping: {
        'node-root': {
          id: 'node-root',
          parent: null,
          children: ['node-u1'],
          message: null,
        },
        'node-u1': {
          id: 'node-u1',
          parent: 'node-root',
          children: ['node-a1', 'node-b2'],
          message: {
            id: 'node-u1',
            author: { role: 'user' },
            create_time: 1710000010,
            content: { content_type: 'text', parts: ['Compare Postgres e Firestore.'] },
          },
        },
        'node-a1': {
          id: 'node-a1',
          parent: 'node-u1',
          children: [],
          message: {
            id: 'node-a1',
            author: { role: 'assistant' },
            create_time: 1710000020,
            metadata: { model_slug: 'gpt-4o-mini' },
            content: { content_type: 'text', parts: ['Ramo alternativo A (descartado).'] },
          },
        },
        'node-b2': {
          id: 'node-b2',
          parent: 'node-u1',
          children: [],
          message: {
            id: 'node-b2',
            author: { role: 'assistant' },
            create_time: 1710000030,
            metadata: { model_slug: 'gpt-4o' },
            content: { content_type: 'text', parts: ['Ramo ativo B (selecionado).'] },
          },
        },
      },
    },
    {
      id: 'gpt-conv-2',
      title: 'Segunda conversa com anexo',
      create_time: 1710001000,
      current_node: 'm2',
      mapping: {
        m1: {
          id: 'm1',
          parent: null,
          children: ['m2'],
          message: {
            id: 'm1',
            author: { role: 'user' },
            create_time: 1710001001,
            content: { content_type: 'text', parts: ['Veja o diagrama anexo.'] },
            metadata: {
              attachments: [{ id: 'file-img1', name: 'diagrama.png', mime_type: 'image/png', size: 12 }],
            },
          },
        },
        m2: {
          id: 'm2',
          parent: 'm1',
          children: [],
          message: {
            id: 'm2',
            author: { role: 'assistant' },
            create_time: 1710001005,
            content: { content_type: 'text', parts: ['Diagrama analisado.'] },
          },
        },
      },
    },
  ];

  const zip = buildSyntheticZip([
    { path: 'conversations-000.json', data: JSON.stringify(convPayload), compress: true },
    { path: 'file-img1-diagrama.png', data: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3]) },
  ]);

  const analyzed = await analyzeBackupPackage({
    source: createBufferRandomAccessSource(zip),
    zipFilename: 'chatgpt.zip',
    zipSha256: sha256BytesSync(zip),
  });
  const extracted = await extractBackupWithAdapter({
    context: analyzed.context,
    origin: 'chatgpt',
  });

  assert.equal(extracted.result.conversations.length, 2);
  const c1 = extracted.result.conversations.find((c) => c.externalConversationId === 'gpt-conv-1')!;
  assert.equal(c1.currentNodeId, 'node-b2');
  assert.equal(c1.messages.length, 3);

  const userMsg = c1.messages.find((m) => m.externalMessageId === 'node-u1')!;
  const altBranchMsg = c1.messages.find((m) => m.externalMessageId === 'node-a1')!;
  const activeBranchMsg = c1.messages.find((m) => m.externalMessageId === 'node-b2')!;

  assert.equal(userMsg.isActiveBranch, true);
  assert.deepEqual(userMsg.childrenIds, ['node-a1', 'node-b2']);
  assert.equal(altBranchMsg.parentMessageId, 'node-u1');
  assert.equal(altBranchMsg.isActiveBranch, false);
  assert.equal(altBranchMsg.siblingIndex, 0);
  assert.equal(activeBranchMsg.parentMessageId, 'node-u1');
  assert.equal(activeBranchMsg.isActiveBranch, true);
  assert.equal(activeBranchMsg.siblingIndex, 1);

  const c2 = extracted.result.conversations.find((c) => c.externalConversationId === 'gpt-conv-2')!;
  assert.equal(c2.messages[0].attachments.length, 1);
  assert.equal(c2.messages[0].attachments[0].zipEntryPath, 'file-img1-diagrama.png');
});

// 3. Rejeição de ZIP corrompido / truncado
test('[Backup Security] Rejeita arquivo ZIP corrompido ou truncado com ZIP_CORRUPT', async () => {
  const validZip = buildSyntheticZip([{ path: 'conversations.json', data: '[]' }]);
  const truncatedZip = validZip.subarray(0, Math.floor(validZip.byteLength / 2));

  await assert.rejects(
    () => readZipCentralDirectory(createBufferRandomAccessSource(truncatedZip)),
    (err: unknown) => err instanceof ZipSecurityError && err.code === 'ZIP_CORRUPT'
  );

  const garbage = new Uint8Array(64).fill(0xaa);
  await assert.rejects(
    () => readZipCentralDirectory(createBufferRandomAccessSource(garbage)),
    (err: unknown) => err instanceof ZipSecurityError && err.code === 'ZIP_CORRUPT'
  );
});

// 4. Rejeição de ZIP criptografado / protegido por senha
test('[Backup Security] Rejeita ZIP criptografado com ZIP_ENCRYPTED_NOT_SUPPORTED', async () => {
  const encryptedZip = buildSyntheticZip([
    { path: 'conversations.json', data: '[]', flags: 0x0001 },
  ]);

  await assert.rejects(
    () => readZipCentralDirectory(createBufferRandomAccessSource(encryptedZip)),
    (err: unknown) =>
      err instanceof ZipSecurityError && err.code === 'ZIP_ENCRYPTED_NOT_SUPPORTED'
  );
});

// 5. Rejeição de ZIP Slip (path traversal)
test('[Backup Security] Rejeita path traversal (../../etc/passwd) com ZIP_SLIP_DETECTED', async () => {
  const zipSlip = buildSyntheticZip([
    { path: '../../etc/passwd', data: 'root:x:0:0:root:/root:/bin/bash' },
  ]);

  await assert.rejects(
    () => readZipCentralDirectory(createBufferRandomAccessSource(zipSlip)),
    (err: unknown) => err instanceof ZipSecurityError && err.code === 'ZIP_SLIP_DETECTED'
  );
});

// 6. Rejeição de ZIP bomb (cabeçalho desproporcional + streaming deflate)
test('[Backup Security] Rejeita ZIP bomb por taxa de expansão no diretório e em streaming deflate', async () => {
  // 6a: Cabeçalho declarando 10 MiB descompactados com poucos bytes compactados
  const headerBomb = buildSyntheticZip([
    {
      path: 'bomb.txt',
      data: 'A',
      compress: true,
      overrideUncompressedSize: 10 * 1024 * 1024,
    },
  ]);

  await assert.rejects(
    () =>
      readZipCentralDirectory(createBufferRandomAccessSource(headerBomb), {
        ...DEFAULT_BACKUP_ZIP_LIMITS,
        minRatioCheckBytes: 1024 * 1024,
        maxExpansionRatio: 50,
      }),
    (err: unknown) => err instanceof ZipSecurityError && err.code === 'ZIP_BOMB_DETECTED'
  );

  // 6b: Streaming deflate real de 4 MiB de zeros comprimidos altamente (> 1000x ratio)
  const rawZeros = new Uint8Array(4 * 1024 * 1024);
  const realDeflateBomb = buildSyntheticZip([
    { path: 'zeros.txt', data: rawZeros, compress: true },
  ]);

  // Se limitarmos minRatioCheckBytes=1MB e maxExpansionRatio=20, já rejeita na checagem e no streaming
  await assert.rejects(
    () =>
      readZipCentralDirectory(createBufferRandomAccessSource(realDeflateBomb), {
        ...DEFAULT_BACKUP_ZIP_LIMITS,
        minRatioCheckBytes: 1024 * 1024,
        maxExpansionRatio: 20,
      }),
    (err: unknown) => err instanceof ZipSecurityError && err.code === 'ZIP_BOMB_DETECTED'
  );

  // Também testa o leitor em streaming quando o cabeçalho mente um tamanho pequeno mas o deflate expande além do limite
  const spoofedBomb = buildSyntheticZip([
    {
      path: 'spoofed.txt',
      data: rawZeros,
      compress: true,
      overrideUncompressedSize: 512,
    },
  ]);
  const src = createBufferRandomAccessSource(spoofedBomb);
  const dir = await readZipCentralDirectory(src, {
    ...DEFAULT_BACKUP_ZIP_LIMITS,
    minRatioCheckBytes: 1024 * 1024,
    maxExpansionRatio: 20,
  });

  await assert.rejects(
    () =>
      readZipEntryText(src, dir.entries[0], {
        ...DEFAULT_BACKUP_ZIP_LIMITS,
        minRatioCheckBytes: 1024 * 1024,
        maxExpansionRatio: 20,
      }),
    (err: unknown) => err instanceof ZipSecurityError && err.code === 'ZIP_BOMB_DETECTED'
  );
});

// 7 & 8. SHA-256 em streaming + idempotência determinística
test('[Backup Unit] Calcula SHA-256 incremental idêntico ao node:crypto e gera IDs determinísticos', async () => {
  const payload = crypto.randomBytes(3 * 1024 * 1024 + 137);
  const expectedSha = crypto.createHash('sha256').update(payload).digest('hex');

  const blob = new Blob([payload]);
  let progressUpdates = 0;
  const actualSha = await sha256FileIncremental(
    blob,
    () => {
      progressUpdates += 1;
    },
    1024 * 1024
  );

  assert.equal(actualSha, expectedSha);
  assert.ok(progressUpdates >= 3);
  assert.equal(sha256BytesSync(payload), expectedSha);

  const idA = makeDeterministicId('conv', 'owner1', 'chatgpt', 'ext-99');
  const idB = makeDeterministicId('conv', 'owner1', 'chatgpt', 'ext-99');
  const idC = makeDeterministicId('conv', 'owner2', 'chatgpt', 'ext-99');
  assert.equal(idA, idB);
  assert.notEqual(idA, idC);
});

// 11. Limite < 880 KB no Firestore + chunking e reassemblagem sem truncamento (> 400k chars)
test('[Backup Unit] Garante teto seguro < 880 KB e chunking/reassemblagem sem truncamento de textos longos', () => {
  const oversizeDoc = {
    ownerUid: 'u1',
    content: 'X'.repeat(920_000),
  };
  assert.throws(
    () => assertFirestoreDocWithinLimit(oversizeDoc, 'doc_gigante'),
    /excederia o limite seguro/
  );

  const hugeText = Array.from({ length: 450_000 }, (_, i) =>
    i % 100 === 0 ? 'á' : String.fromCharCode(65 + (i % 26))
  ).join('');
  const chunks = splitTextIntoChunks(hugeText);
  assert.ok(chunks.length >= 3);

  for (let i = 0; i < chunks.length; i++) {
    const chunkDoc = { ownerUid: 'u1', parentId: 'doc1', chunkIndex: i, content: chunks[i] };
    const bytes = assertFirestoreDocWithinLimit(chunkDoc, `chunk_${i}`);
    assert.ok(bytes < SAFE_FIRESTORE_DOC_MAX_BYTES);
  }

  const reassembled = chunks.join('');
  assert.equal(reassembled.length, hugeText.length);
  assert.equal(reassembled, hugeText);
});

// 12. Processamento em lotes (<= 400 ops) e paginação
test('[Backup Unit] Respeita teto de 400 operações por batch e pagina listas deterministicamente', async () => {
  const items = Array.from({ length: 950 }, (_, i) => i + 1);
  const batchLengths: number[] = [];

  await runInBatches(items, 500, async (slice) => {
    batchLengths.push(slice.length);
  });

  assert.deepEqual(batchLengths, [400, 400, 150]);
  assert.ok(batchLengths.every((len) => len <= SAFE_FIRESTORE_BATCH_MAX_OPS));

  const page1 = paginateArray(items, 1, 25);
  assert.equal(page1.items.length, 25);
  assert.equal(page1.page, 1);
  assert.equal(page1.total, 950);
  assert.equal(page1.totalPages, 38);
  assert.equal(page1.hasNextPage, true);

  const pageLast = paginateArray(items, 38, 25);
  assert.equal(pageLast.items.length, 25);
  assert.equal(pageLast.hasNextPage, false);
});

// 13 & 15. Filtro de segurança do Grok + parsing de datas ($date, epoch s/ms, ISO) + ordem de mensagens
test('[Backup Unit] Grok bloqueia arquivos de auth/billing e preserva árvore e datas Mongo $date', async () => {
  const grokBackend = {
    conversations: [
      {
        conversation: {
          id: 'grok-conv-1',
          title: 'Conversa Grok Segura',
          create_time: { $date: '2025-02-10T12:30:00Z' },
          update_time: { $date: { $numberLong: '1739191000000' } },
          model: 'grok-3',
        },
        responses: [
          {
            _id: 'r1',
            sender: 'human',
            message: 'Pergunta inicial',
            create_time: 1739190600,
            children: ['r2'],
          },
          {
            _id: 'r2',
            sender: 'assistant',
            parent_response_id: 'r1',
            message: 'Resposta Grok',
            create_time: 1739190610000,
            model: 'grok-3',
          },
        ],
      },
    ],
  };

  const grokZip = buildSyntheticZip([
    { path: 'prod-grok-backend.json', data: JSON.stringify(grokBackend) },
    { path: 'prod-mc-auth-mgmt-api.json', data: '{"sessionToken":"SECRET_TOKEN"}' },
    { path: 'prod-mc-billing.json', data: '{"cardLast4":"1234"}' },
    { path: 'cookies/session_cookies.json', data: '{"cookie":"abc"}' },
    { path: 'config/api_keys.txt', data: 'sk-super-secret' },
  ]);

  const analyzed = await analyzeBackupPackage({
    source: createBufferRandomAccessSource(grokZip),
    zipFilename: 'grok-backup.zip',
    zipSha256: sha256BytesSync(grokZip),
  });
  const extracted = await extractBackupWithAdapter({
    context: analyzed.context,
    origin: 'grok',
  });

  assert.equal(extracted.result.conversations.length, 1);
  assert.equal(extracted.result.securityIgnoredFiles.length, 4);
  const blockedPaths = extracted.result.securityIgnoredFiles.map((f) => f.path);
  assert.ok(blockedPaths.includes('prod-mc-auth-mgmt-api.json'));
  assert.ok(blockedPaths.includes('prod-mc-billing.json'));
  assert.ok(blockedPaths.includes('cookies/session_cookies.json'));
  assert.ok(blockedPaths.includes('config/api_keys.txt'));

  // Nenhum conteúdo sensível vaza para documentos, conversas ou anexos
  const allDocsText = JSON.stringify(extracted.result.documents);
  const allAttPaths = extracted.result.attachments.map((a) => a.zipEntryPath);
  assert.ok(!allDocsText.includes('SECRET_TOKEN'));
  assert.ok(!allDocsText.includes('sk-super-secret'));
  assert.ok(!allAttPaths.includes('prod-mc-auth-mgmt-api.json'));
  assert.ok(!allAttPaths.includes('prod-mc-billing.json'));

  const msgs = extracted.result.conversations[0].messages;
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].sequenceOrder, 1);
  assert.equal(msgs[0].role, 'user');
  assert.equal(msgs[0].rawSender, 'human');
  assert.equal(msgs[1].sequenceOrder, 2);
  assert.equal(msgs[1].parentMessageId, 'r1');
  assert.equal(msgs[1].role, 'assistant');

  // Datas heterogêneas
  assert.equal(parseTimestampFlexible(1739190600), '2025-02-10T12:30:00.000Z');
  assert.equal(parseTimestampFlexible(1739190610000), '2025-02-10T12:30:10.000Z');
  assert.equal(
    parseTimestampFlexible({ $date: '2025-02-10T12:30:00Z' }),
    '2025-02-10T12:30:00.000Z'
  );
  assert.equal(
    parseTimestampFlexible({ $date: { $numberLong: '1739191000000' } }),
    '2025-02-10T12:36:40.000Z'
  );
});

// 14. Takeout: separação Gemini vs NotebookLM e limitação honesta em PDF/PPTX binários
test('[Backup Unit] Google Takeout separa Gemini e NotebookLM e documenta limitação de PDF/PPTX sem inventar texto', async () => {
  const takeoutZip = buildSyntheticZip([
    { path: 'Takeout/archive_browser.html', data: '<html><body>Índice Takeout</body></html>' },
    {
      path: 'Takeout/Minha atividade/Gemini/MinhaAtividade.json',
      data: JSON.stringify([
        {
          header: 'Gemini Apps',
          title: 'Solicitou Resuma este projeto',
          time: '2025-04-01T09:00:00Z',
          safeHtmlItem: [{ html: '<p>Resumo estruturado pelo Gemini.</p>' }],
        },
      ]),
    },
    {
      path: 'Takeout/NotebookLM/Pesquisa Jurídica/fonte_texto.txt',
      data: 'Texto integral da fonte para o caderno NotebookLM.',
    },
    {
      path: 'Takeout/NotebookLM/Pesquisa Jurídica/acordao.pdf',
      data: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]), // %PDF-1.4 binário
    },
    {
      path: 'Takeout/NotebookLM/Pesquisa Jurídica/Notes/guia_estudo.md',
      data: '# Guia de Estudo\nPontos principais do caderno.',
    },
    {
      path: 'Takeout/OutroServico/desconhecido.bin',
      data: new Uint8Array([1, 2, 3, 4]),
    },
  ]);

  const analyzed = await analyzeBackupPackage({
    source: createBufferRandomAccessSource(takeoutZip),
    zipFilename: 'takeout-completo.zip',
    zipSha256: sha256BytesSync(takeoutZip),
  });
  const extracted = await extractBackupWithAdapter({
    context: analyzed.context,
    origin: 'google_takeout',
  });

  // Gemini separado em conversa
  assert.equal(extracted.result.conversations.length, 1);
  assert.equal(extracted.result.conversations[0].sourcePlatform, 'gemini');
  assert.equal(extracted.result.conversations[0].messages.length, 2);

  // NotebookLM separado em caderno dedicado
  assert.equal(extracted.result.notebooks.length, 1);
  const nb = extracted.result.notebooks[0];
  assert.equal(nb.sourcePlatform, 'notebooklm');
  assert.equal(nb.title, 'Pesquisa Jurídica');
  assert.equal(nb.sources.length, 2);
  assert.equal(nb.artifacts.length, 1);

  const txtSource = nb.sources.find((s) => s.title.includes('fonte_texto.txt'))!;
  assert.equal(txtSource.extractedText, 'Texto integral da fonte para o caderno NotebookLM.');
  assert.equal(txtSource.limitationNote, null);

  const pdfSource = nb.sources.find((s) => s.title.includes('acordao.pdf'))!;
  assert.equal(pdfSource.sourceType, 'pdf');
  assert.equal(pdfSource.extractedText, null);
  assert.ok(pdfSource.limitationNote && pdfSource.limitationNote.length > 10);

  // Arquivo não reconhecido não vira conversa falsa
  assert.ok(extracted.result.unrecognizedFiles.includes('Takeout/OutroServico/desconhecido.bin'));
});

// 15. Cifra AES-256-GCM de uploadUri + codificação Firestore REST v1
import {
  buildUploadUriAad,
  decodeFirestoreFields,
  decryptUploadUri,
  encodeFirestoreFields,
  encryptUploadUri,
} from '../../src/server/services/backupSessionStore.ts';
import { readZipEntryPrefixText } from '../../src/shared/backup/zipReader.ts';

test('[Backup Unit] Criptografa uploadUri com AES-256-GCM e valida AAD, adulteração e Firestore REST fields', () => {
  const key = crypto.randomBytes(32);
  const aad = buildUploadUriAad('sess-1', 'owner-1', 'originals/backups/2026/11/abc_test.zip');
  const plainUri = 'https://storage.googleapis.com/upload/storage/v1/b/bucket/o?upload_id=xyz123';

  const { encrypted, sha256 } = encryptUploadUri(plainUri, key, aad);
  assert.ok(encrypted.startsWith('enc:v1:'));
  assert.ok(!encrypted.includes(plainUri));

  const decrypted = decryptUploadUri(encrypted, key, aad, sha256);
  assert.equal(decrypted, plainUri);

  // Rejeita AAD de outra sessão/usuário
  const wrongAad = buildUploadUriAad('sess-2', 'owner-1', 'originals/backups/2026/11/abc_test.zip');
  assert.throws(() => decryptUploadUri(encrypted, key, wrongAad, sha256));

  // Round-trip Firestore REST v1 Value encoding/decoding
  const sample = {
    id: 'sess-1',
    expectedSizeBytes: 123456,
    ratio: 1.5,
    verified: true,
    verifiedObject: null,
    counts: { conversations: 12, attachments: 3 },
    tags: ['a', 'b'],
    createdAt: new Date('2026-11-29T08:00:00.000Z'),
  };
  const encoded = encodeFirestoreFields(sample);
  assert.deepEqual(encoded.expectedSizeBytes, { integerValue: '123456' });
  assert.deepEqual(encoded.ratio, { doubleValue: 1.5 });
  assert.deepEqual(encoded.createdAt, { timestampValue: '2026-11-29T08:00:00.000Z' });

  const decoded = decodeFirestoreFields(encoded);
  assert.deepEqual(decoded, {
    ...sample,
    createdAt: '2026-11-29T08:00:00.000Z',
  });
});

// 16. Edge cases dos adaptadores: Takeout PT-BR, NotebookLM/Notebooks/<Nome>, Grok envelope { response } e leitura de prefixo
test('[Backup Unit] Suporta NotebookLM Notebooks/<Nome>, Apps do Gemini PT-BR, envelope Grok e prefixo em streaming', async () => {
  const takeoutRealShape = buildSyntheticZip([
    {
      path: 'Takeout/Minha atividade/Apps do Gemini/MinhaAtividade.json',
      data: JSON.stringify([
        { title: 'Solicitou Analise este contrato', time: '2025-05-10T14:00:00Z', safeHtmlItem: [{ html: '<p>Análise concluída.</p>' }] },
      ]),
    },
    {
      path: 'Takeout/NotebookLM/Notebooks/Pesquisa 1/fontes/nota.txt',
      data: 'Fonte dentro de Notebooks/<Nome>.',
    },
    {
      path: 'Takeout/NotebookLM/Notebooks/Pesquisa 1/Notes/sintese.md',
      data: '# Síntese',
    },
  ]);

  const tAnalyzed = await analyzeBackupPackage({
    source: createBufferRandomAccessSource(takeoutRealShape),
    zipFilename: 'takeout-ptbr.zip',
    zipSha256: sha256BytesSync(takeoutRealShape),
  });
  assert.equal(tAnalyzed.preAnalysis.detectedOrigin, 'google_takeout');
  assert.ok(tAnalyzed.preAnalysis.detectedPlatforms.includes('gemini'));
  assert.ok(tAnalyzed.preAnalysis.detectedPlatforms.includes('notebooklm'));

  const tExtracted = await extractBackupWithAdapter({
    context: tAnalyzed.context,
    origin: 'google_takeout',
  });
  assert.equal(tExtracted.result.conversations.length, 1);
  assert.equal(tExtracted.result.notebooks.length, 1);
  assert.equal(tExtracted.result.notebooks[0].title, 'Pesquisa 1');
  assert.equal(tExtracted.result.notebooks[0].sources.length, 1);
  assert.equal(tExtracted.result.notebooks[0].artifacts.length, 1);

  // Grok envelope { response: { ... } }
  const grokEnvelopeZip = buildSyntheticZip([
    {
      path: 'prod-grok-backend.json',
      data: JSON.stringify({
        conversations: [
          {
            conversation: { id: 'g-env-1', title: 'Envelope Grok' },
            responses: [
              { response: { _id: 'e1', sender: 'human', message: 'Olá envelope', create_time: 1739190600 } },
              { response: { _id: 'e2', sender: 'assistant', parent_response_id: 'e1', message: 'Resposta envelope', create_time: 1739190605 } },
            ],
          },
        ],
      }),
    },
  ]);
  const gAnalyzed = await analyzeBackupPackage({
    source: createBufferRandomAccessSource(grokEnvelopeZip),
    zipFilename: 'grok-envelope.zip',
    zipSha256: sha256BytesSync(grokEnvelopeZip),
  });
  const gExtracted = await extractBackupWithAdapter({
    context: gAnalyzed.context,
    origin: 'grok',
  });
  assert.equal(gExtracted.result.conversations.length, 1);
  assert.equal(gExtracted.result.conversations[0].messages.length, 2);

  // Prefix reader limitado a N bytes
  const bigPrefixText = JSON.stringify([{ id: 'c1', mapping: { r1: { id: 'r1' } }, current_node: 'r1' }]);
  const prefZip = buildSyntheticZip([{ path: 'conversations.json', data: bigPrefixText, compress: true }]);
  const prefSrc = createBufferRandomAccessSource(prefZip);
  const prefDir = await readZipCentralDirectory(prefSrc);
  const prefix = await readZipEntryPrefixText(prefSrc, prefDir.entries[0], 32);
  assert.equal(prefix.length, 32);
  assert.ok(prefix.startsWith('[{"id":"c1","mapping":'));
});

