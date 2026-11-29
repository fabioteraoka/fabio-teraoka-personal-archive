import { DEFAULT_BACKUP_ZIP_LIMITS, type BackupZipLimits, type ZipEntryMeta } from './types.ts';

export class ZipSecurityError extends Error {
  readonly code:
    | 'ZIP_CORRUPT'
    | 'ZIP_ENCRYPTED_NOT_SUPPORTED'
    | 'ZIP_SLIP_DETECTED'
    | 'ZIP_BOMB_DETECTED'
    | 'ZIP_ENTRY_COUNT_EXCEEDED'
    | 'ZIP_ENTRY_SIZE_EXCEEDED'
    | 'ZIP_DUPLICATE_PATH'
    | 'ZIP_UNSUPPORTED_COMPRESSION'
    | 'ZIP_ARCHIVE_SIZE_EXCEEDED';

  constructor(code: ZipSecurityError['code'], message: string) {
    super(message);
    this.name = 'ZipSecurityError';
    this.code = code;
  }
}

export function validateZipEntryPath(rawPath: string): {
  valid: boolean;
  normalized: string;
  reason?: string;
} {
  if (!rawPath || typeof rawPath !== 'string') {
    return { valid: false, normalized: '', reason: 'Caminho de entrada vazio no arquivo ZIP.' };
  }
  if (rawPath.includes('\0')) {
    return { valid: false, normalized: '', reason: `Caminho contém byte nulo proibido: "${rawPath}".` };
  }
  if (/^[a-zA-Z]:/.test(rawPath)) {
    return { valid: false, normalized: '', reason: `Caminho absoluto com unidade de disco proibido: "${rawPath}".` };
  }
  const replaced = rawPath.replace(/\\/g, '/');
  if (replaced.startsWith('/')) {
    return { valid: false, normalized: '', reason: `Caminho absoluto proibido no ZIP: "${rawPath}".` };
  }
  // Verificar caracteres de controle
  for (let i = 0; i < replaced.length; i++) {
    const code = replaced.charCodeAt(i);
    if (code < 32) {
      return { valid: false, normalized: '', reason: `Caminho contém caractere de controle inválido.` };
    }
  }

  const parts = replaced.split('/');
  const safeParts: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') {
      continue;
    }
    if (part === '..') {
      return {
        valid: false,
        normalized: '',
        reason: `Tentativa de path traversal (ZIP Slip) detectada: "${rawPath}".`,
      };
    }
    safeParts.push(part);
  }

  const normalized = safeParts.join('/');
  if (!normalized && !replaced.endsWith('/')) {
    return { valid: false, normalized: '', reason: `Caminho inválido no ZIP: "${rawPath}".` };
  }

  return { valid: true, normalized };
}

export function checkZipExpansionSafety(params: {
  compressedSize: number;
  uncompressedSize: number;
  limits?: BackupZipLimits;
  entryPath?: string;
}): void {
  const limits = params.limits ?? DEFAULT_BACKUP_ZIP_LIMITS;
  if (params.uncompressedSize > limits.maxEntryBytes) {
    throw new ZipSecurityError(
      'ZIP_ENTRY_SIZE_EXCEEDED',
      `Entrada "${params.entryPath ?? 'arquivo'}" excede o tamanho máximo permitido (${limits.maxEntryBytes} bytes).`
    );
  }

  if (params.uncompressedSize >= limits.minRatioCheckBytes) {
    const denominator = Math.max(1, params.compressedSize);
    const ratio = params.uncompressedSize / denominator;
    if (ratio > limits.maxExpansionRatio) {
      throw new ZipSecurityError(
        'ZIP_BOMB_DETECTED',
        `Possível ZIP bomb detectado em "${params.entryPath ?? 'arquivo'}": taxa de expansão ${ratio.toFixed(1)}x excede o limite de ${limits.maxExpansionRatio}x.`
      );
    }
  }
}

export function checkArchiveCumulativeLimits(
  entries: ZipEntryMeta[],
  limits: BackupZipLimits = DEFAULT_BACKUP_ZIP_LIMITS
): void {
  if (entries.length > limits.maxEntryCount) {
    throw new ZipSecurityError(
      'ZIP_ENTRY_COUNT_EXCEEDED',
      `Quantidade de entradas no ZIP (${entries.length}) excede o limite de ${limits.maxEntryCount}.`
    );
  }

  let totalUncompressed = 0;
  let totalCompressed = 0;
  for (const entry of entries) {
    totalUncompressed += entry.uncompressedSize;
    totalCompressed += entry.compressedSize;
    checkZipExpansionSafety({
      compressedSize: entry.compressedSize,
      uncompressedSize: entry.uncompressedSize,
      limits,
      entryPath: entry.path,
    });
  }

  if (totalUncompressed > limits.maxUncompressedBytes) {
    throw new ZipSecurityError(
      'ZIP_BOMB_DETECTED',
      `Tamanho total descompactado (${totalUncompressed} bytes) excede o limite configurado (${limits.maxUncompressedBytes} bytes).`
    );
  }

  if (
    totalUncompressed >= limits.minRatioCheckBytes &&
    totalUncompressed / Math.max(1, totalCompressed) > limits.maxExpansionRatio
  ) {
    throw new ZipSecurityError(
      'ZIP_BOMB_DETECTED',
      `Taxa de expansão global do ZIP (${(totalUncompressed / Math.max(1, totalCompressed)).toFixed(1)}x) excede o limite seguro (${limits.maxExpansionRatio}x).`
    );
  }
}

const SENSITIVE_SECURITY_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /(^|\/)prod-mc-auth-mgmt-api\.json$/i,
    reason: 'Arquivo de gestão de autenticação/sessão Grok bloqueado por política de segurança.',
  },
  {
    pattern: /(^|\/)prod-mc-billing\.json$/i,
    reason: 'Arquivo de cobrança/faturamento Grok bloqueado por política de segurança.',
  },
  {
    pattern: /(^|\/).*(cookie|cookies|session|sessions|oauth|token|tokens|api[-_]?keys?|apikeys|secret|secrets|credential|credentials|billing|payment|credit[-_]?card|private[-_]?keys?|id_rsa|keystore)\b[^/]*\.(json|txt|csv|html|yaml|yml|env|pem|key)$/i,
    reason: 'Arquivo potencialmente sensível (credenciais, tokens, sessões, cookies ou faturamento) bloqueado automaticamente.',
  },
];

export function detectSensitiveSecurityFile(entryPath: string): {
  blocked: boolean;
  reason?: string;
} {
  const normalized = entryPath.replace(/\\/g, '/').trim();
  for (const rule of SENSITIVE_SECURITY_PATTERNS) {
    if (rule.pattern.test(normalized)) {
      return { blocked: true, reason: rule.reason };
    }
  }
  return { blocked: false };
}

export function isDangerousActiveContentFilename(entryPath: string): boolean {
  return /\.(js|mjs|cjs|ts|sh|bat|cmd|ps1|exe|dll|so|dylib|vbs|scr)$/i.test(entryPath);
}
