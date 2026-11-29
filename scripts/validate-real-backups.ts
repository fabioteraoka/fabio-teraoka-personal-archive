import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  analyzeBackupPackage,
  extractBackupWithAdapter,
} from '../src/shared/backup/adapters/index.ts';
import { DEFAULT_BACKUP_ZIP_LIMITS } from '../src/shared/backup/types.ts';
import {
  streamZipEntryBytes,
  type RandomAccessSource,
} from '../src/shared/backup/zipReader.ts';

type TargetOrigin = 'chatgpt' | 'grok' | 'google_takeout';

interface CliOptions {
  files: Array<{ origin: TargetOrigin; filePath: string }>;
  outPath: string | null;
  help: boolean;
}

interface AttachmentAuditResult {
  externalId: string;
  zipEntryPath: string;
  filename: string;
  mimeType: string;
  streamedBytes: number;
  sha256: string;
  status: 'ok' | 'missing_in_zip' | 'error';
  errorMessage?: string;
}

interface BackupValidationReport {
  originRequested: TargetOrigin;
  filePath: string;
  fileSizeBytes: number;
  zipSha256: string;
  autoDetectedOrigin: string;
  autoDetectionConfidence: string;
  detectionReasons: string[];
  adapterVersion: string;
  zipEntriesCount: number;
  counts: {
    conversations: number;
    messages: number;
    activeBranchMessages: number;
    alternativeBranchMessages: number;
    notebooks: number;
    notebookSources: number;
    notebookArtifacts: number;
    documents: number;
    attachmentsTotal: number;
    attachmentsStreamedOk: number;
    attachmentsMissingInZip: number;
    attachmentsError: number;
    securityIgnoredFiles: number;
    unrecognizedFiles: number;
    skippedFiles: number;
    warnings: number;
    errors: number;
  };
  sampleTitles: {
    conversations: string[];
    notebooks: string[];
    documents: string[];
  };
  securityIgnoredSample: Array<{ path: string; reason: string }>;
  unrecognizedSample: string[];
  warningsSample: string[];
  errorsSample: Array<{ itemKey: string; message: string }>;
  attachmentsSample: AttachmentAuditResult[];
  timingMs: number;
  memoryMb: {
    rss: number;
    heapUsed: number;
    external: number;
  };
  passed: boolean;
  failureReasons: string[];
}

function parseCliArgs(argv: string[]): CliOptions {
  const files: Array<{ origin: TargetOrigin; filePath: string }> = [];
  let outPath: string | null = null;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--chatgpt' && argv[i + 1]) {
      files.push({ origin: 'chatgpt', filePath: path.resolve(argv[++i]) });
      continue;
    }
    if (arg === '--grok' && argv[i + 1]) {
      files.push({ origin: 'grok', filePath: path.resolve(argv[++i]) });
      continue;
    }
    if (arg === '--takeout' && argv[i + 1]) {
      files.push({ origin: 'google_takeout', filePath: path.resolve(argv[++i]) });
      continue;
    }
    if (arg === '--out' && argv[i + 1]) {
      outPath = path.resolve(argv[++i]);
      continue;
    }
    throw new Error(`Argumento inválido ou sem valor: ${arg}`);
  }

  return { files, outPath, help };
}

function printUsage(): void {
  console.log(`
Uso:
  npm run validate:backups -- [--chatgpt <arquivo.zip>] [--grok <arquivo.zip>] [--takeout <arquivo.zip>] [--out <relatorio.json>]

Exemplos:
  npm run validate:backups -- --chatgpt ./backups/chatgpt.zip
  npm run validate:backups -- --chatgpt ./backups/chatgpt.zip --grok ./backups/grok.zip --takeout ./backups/takeout.zip --out ./relatorio-validacao.json

Observações:
  - Executa leitura local por faixa de bytes (RandomAccessSource) e SHA-256 em streaming, sem subir o ZIP inteiro para a RAM e sem gravar no Firestore/GCS.
  - Valida detecção automática de origem, contagem de conversas/mensagens/ramos, cadernos/fontes NotebookLM, anexos por streaming e arquivos bloqueados/não reconhecidos.
`.trim());
}

async function computeFileSha256Streaming(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('error', reject);
    rs.on('end', () => resolve(hash.digest('hex')));
  });
}

async function createFileRandomAccessSource(
  fh: fsp.FileHandle,
  sizeBytes: number
): Promise<RandomAccessSource> {
  return {
    size: sizeBytes,
    async readRange(start: number, endExclusive: number): Promise<Uint8Array> {
      const s = Math.max(0, Math.min(start, sizeBytes));
      const e = Math.max(s, Math.min(endExclusive, sizeBytes));
      const length = e - s;
      if (length <= 0) return new Uint8Array(0);
      const buffer = Buffer.allocUnsafe(length);
      let totalRead = 0;
      while (totalRead < length) {
        const { bytesRead } = await fh.read(buffer, totalRead, length - totalRead, s + totalRead);
        if (bytesRead === 0) break;
        totalRead += bytesRead;
      }
      return totalRead === length ? buffer : buffer.subarray(0, totalRead);
    },
  };
}

function mb(bytes: number): number {
  return Math.round((bytes / (1024 * 1024)) * 100) / 100;
}

async function validateSingleZip(
  originRequested: TargetOrigin,
  filePath: string
): Promise<BackupValidationReport> {
  const startedAt = Date.now();
  const stat = await fsp.stat(filePath);
  if (!stat.isFile()) {
    throw new Error(`Caminho não é arquivo regular: ${filePath}`);
  }

  const zipSha256 = await computeFileSha256Streaming(filePath);
  const fh = await fsp.open(filePath, 'r');

  try {
    const source = await createFileRandomAccessSource(fh, stat.size);
    const limits = {
      ...DEFAULT_BACKUP_ZIP_LIMITS,
      // Permite validar pacotes reais grandes localmente mantendo proteções de ZIP bomb
      maxCompressedBytes: Math.max(DEFAULT_BACKUP_ZIP_LIMITS.maxCompressedBytes, stat.size + 1024),
    };

    const autoAnalyzed = await analyzeBackupPackage({
      source,
      zipFilename: path.basename(filePath),
      zipSha256,
      selectedOrigin: 'auto',
      limits,
    });

    const analyzed =
      autoAnalyzed.preAnalysis.detectedOrigin === originRequested
        ? autoAnalyzed
        : await analyzeBackupPackage({
            source,
            zipFilename: path.basename(filePath),
            zipSha256,
            selectedOrigin: originRequested,
            limits,
          });

    const { adapterVersion, result } = await extractBackupWithAdapter({
      context: analyzed.context,
      origin: originRequested,
    });

    let messagesCount = 0;
    let activeBranchMessages = 0;
    let alternativeBranchMessages = 0;

    for (const conv of result.conversations) {
      messagesCount += conv.messages.length;
      for (const m of conv.messages) {
        if (m.isActiveBranch) {
          activeBranchMessages += 1;
        } else {
          alternativeBranchMessages += 1;
        }
      }
    }

    let notebookSources = 0;
    let notebookArtifacts = 0;
    for (const nb of result.notebooks) {
      notebookSources += nb.sources.length;
      notebookArtifacts += nb.artifacts.length;
    }

    let attachmentsStreamedOk = 0;
    let attachmentsMissingInZip = 0;
    let attachmentsError = 0;
    const attachmentsSample: AttachmentAuditResult[] = [];

    for (const att of result.attachments) {
      if (!att.zipEntryPath) {
        attachmentsMissingInZip += 1;
        if (attachmentsSample.length < 15) {
          attachmentsSample.push({
            externalId: att.externalId,
            zipEntryPath: '',
            filename: att.filename,
            mimeType: att.mimeType,
            streamedBytes: 0,
            sha256: '',
            status: 'missing_in_zip',
            errorMessage: 'Referência de anexo sem zipEntryPath resolvido.',
          });
        }
        continue;
      }

      const entry = analyzed.context.entryByPath.get(att.zipEntryPath);
      if (!entry) {
        attachmentsMissingInZip += 1;
        if (attachmentsSample.length < 15) {
          attachmentsSample.push({
            externalId: att.externalId,
            zipEntryPath: att.zipEntryPath,
            filename: att.filename,
            mimeType: att.mimeType,
            streamedBytes: 0,
            sha256: '',
            status: 'missing_in_zip',
            errorMessage: 'Entrada ausente no diretório central do ZIP.',
          });
        }
        continue;
      }

      try {
        const hash = crypto.createHash('sha256');
        let streamedBytes = 0;
        await streamZipEntryBytes(
          source,
          entry,
          (chunk) => {
            streamedBytes += chunk.byteLength;
            hash.update(chunk);
          },
          limits
        );
        const sha = hash.digest('hex');
        attachmentsStreamedOk += 1;
        if (attachmentsSample.length < 15) {
          attachmentsSample.push({
            externalId: att.externalId,
            zipEntryPath: att.zipEntryPath,
            filename: att.filename,
            mimeType: att.mimeType,
            streamedBytes,
            sha256: sha,
            status: 'ok',
          });
        }
      } catch (err) {
        attachmentsError += 1;
        if (attachmentsSample.length < 15) {
          attachmentsSample.push({
            externalId: att.externalId,
            zipEntryPath: att.zipEntryPath,
            filename: att.filename,
            mimeType: att.mimeType,
            streamedBytes: 0,
            sha256: '',
            status: 'error',
            errorMessage: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    const failureReasons: string[] = [];
    if (autoAnalyzed.preAnalysis.detectedOrigin !== originRequested) {
      failureReasons.push(
        `Detecção automática retornou "${autoAnalyzed.preAnalysis.detectedOrigin}" em vez de "${originRequested}".`
      );
    }
    if (
      originRequested === 'chatgpt' &&
      (result.conversations.length === 0 || messagesCount === 0)
    ) {
      failureReasons.push('Nenhuma conversa ou mensagem extraída para ChatGPT.');
    }
    if (originRequested === 'grok' && (result.conversations.length === 0 || messagesCount === 0)) {
      failureReasons.push('Nenhuma conversa ou mensagem extraída para Grok.');
    }
    if (
      originRequested === 'google_takeout' &&
      result.conversations.length === 0 &&
      result.notebooks.length === 0 &&
      result.documents.length === 0
    ) {
      failureReasons.push(
        'Nenhum conteúdo Gemini (conversas), NotebookLM (cadernos) ou documento extraído do Google Takeout.'
      );
    }
    if (attachmentsError > 0) {
      failureReasons.push(`${attachmentsError} anexo(s) falharam na leitura em streaming/CRC.`);
    }
    if (result.errors.length > 0) {
      failureReasons.push(`${result.errors.length} erro(s) reportado(s) pelo adaptador.`);
    }

    const mem = process.memoryUsage();
    return {
      originRequested,
      filePath,
      fileSizeBytes: stat.size,
      zipSha256,
      autoDetectedOrigin: autoAnalyzed.preAnalysis.detectedOrigin,
      autoDetectionConfidence: autoAnalyzed.preAnalysis.confidence,
      detectionReasons: autoAnalyzed.preAnalysis.detectionReasons,
      adapterVersion,
      zipEntriesCount: analyzed.context.entries.length,
      counts: {
        conversations: result.conversations.length,
        messages: messagesCount,
        activeBranchMessages,
        alternativeBranchMessages,
        notebooks: result.notebooks.length,
        notebookSources,
        notebookArtifacts,
        documents: result.documents.length,
        attachmentsTotal: result.attachments.length,
        attachmentsStreamedOk,
        attachmentsMissingInZip,
        attachmentsError,
        securityIgnoredFiles: result.securityIgnoredFiles.length,
        unrecognizedFiles: result.unrecognizedFiles.length,
        skippedFiles: result.skippedFiles.length,
        warnings: result.warnings.length,
        errors: result.errors.length,
      },
      sampleTitles: {
        conversations: result.conversations.slice(0, 10).map((c) => `${c.title} (${c.messages.length} msgs)`),
        notebooks: result.notebooks
          .slice(0, 10)
          .map((n) => `${n.title} (${n.sources.length} fontes, ${n.artifacts.length} artefatos)`),
        documents: result.documents.slice(0, 10).map((d) => d.title),
      },
      securityIgnoredSample: result.securityIgnoredFiles.slice(0, 20),
      unrecognizedSample: result.unrecognizedFiles.slice(0, 20),
      warningsSample: result.warnings.slice(0, 20),
      errorsSample: result.errors.slice(0, 20),
      attachmentsSample,
      timingMs: Date.now() - startedAt,
      memoryMb: {
        rss: mb(mem.rss),
        heapUsed: mb(mem.heapUsed),
        external: mb(mem.external),
      },
      passed: failureReasons.length === 0,
      failureReasons,
    };
  } finally {
    await fh.close();
  }
}

async function main(): Promise<void> {
  let opts: CliOptions;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    printUsage();
    process.exit(1);
  }

  if (opts.help || opts.files.length === 0) {
    printUsage();
    process.exit(opts.help ? 0 : 1);
  }

  const reports: BackupValidationReport[] = [];
  for (const target of opts.files) {
    console.log(`\n[Validando ${target.origin}] ${target.filePath}`);
    const report = await validateSingleZip(target.origin, target.filePath);
    reports.push(report);

    console.log(`  SHA-256: ${report.zipSha256} | Tamanho: ${mb(report.fileSizeBytes)} MiB`);
    console.log(
      `  Origem auto-detectada: ${report.autoDetectedOrigin} (${report.autoDetectionConfidence}) | Adapter: ${report.adapterVersion}`
    );
    console.log(
      `  Conversas: ${report.counts.conversations} | Mensagens: ${report.counts.messages} (ativas=${report.counts.activeBranchMessages}, ramos alt.=${report.counts.alternativeBranchMessages})`
    );
    console.log(
      `  Cadernos NotebookLM: ${report.counts.notebooks} | Fontes: ${report.counts.notebookSources} | Artefatos: ${report.counts.notebookArtifacts} | Documentos: ${report.counts.documents}`
    );
    console.log(
      `  Anexos: total=${report.counts.attachmentsTotal}, ok_streaming=${report.counts.attachmentsStreamedOk}, ausentes=${report.counts.attachmentsMissingInZip}, erros=${report.counts.attachmentsError}`
    );
    console.log(
      `  Segurança ignorados: ${report.counts.securityIgnoredFiles} | Não reconhecidos: ${report.counts.unrecognizedFiles} | Avisos: ${report.counts.warnings} | Erros: ${report.counts.errors}`
    );
    console.log(
      `  Tempo: ${report.timingMs} ms | Memória RSS: ${report.memoryMb.rss} MiB (Heap: ${report.memoryMb.heapUsed} MiB)`
    );
    console.log(`  Resultado: ${report.passed ? 'APROVADO' : `REPROVADO (${report.failureReasons.join('; ')})`}`);
  }

  if (opts.outPath) {
    await fsp.mkdir(path.dirname(opts.outPath), { recursive: true });
    await fsp.writeFile(
      opts.outPath,
      JSON.stringify({ generatedAt: new Date().toISOString(), reports }, null, 2),
      'utf8'
    );
    console.log(`\nRelatório JSON salvo em: ${opts.outPath}`);
  }

  const allPassed = reports.every((r) => r.passed);
  process.exit(allPassed ? 0 : 2);
}

main().catch((err) => {
  console.error('Erro fatal na validação de backups:', err instanceof Error ? err.stack ?? err.message : err);
  process.exit(1);
});
