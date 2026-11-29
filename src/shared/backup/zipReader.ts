import {
  DEFAULT_BACKUP_ZIP_LIMITS,
  type BackupZipLimits,
  type ZipEntryMeta,
} from './types.ts';
import {
  checkArchiveCumulativeLimits,
  checkZipExpansionSafety,
  validateZipEntryPath,
  ZipSecurityError,
} from './zipSecurity.ts';

export interface RandomAccessSource {
  readonly size: number;
  readRange(start: number, endExclusive: number): Promise<Uint8Array>;
}

export function createBufferRandomAccessSource(data: Uint8Array): RandomAccessSource {
  return {
    size: data.byteLength,
    async readRange(start: number, endExclusive: number): Promise<Uint8Array> {
      const s = Math.max(0, Math.min(start, data.byteLength));
      const e = Math.max(s, Math.min(endExclusive, data.byteLength));
      return data.subarray(s, e);
    },
  };
}

export function createBlobRandomAccessSource(blob: Blob): RandomAccessSource {
  return {
    size: blob.size,
    async readRange(start: number, endExclusive: number): Promise<Uint8Array> {
      const s = Math.max(0, Math.min(start, blob.size));
      const e = Math.max(s, Math.min(endExclusive, blob.size));
      const ab = await blob.slice(s, e).arrayBuffer();
      return new Uint8Array(ab);
    },
  };
}

const SIG_LOCAL_FILE_HEADER = 0x04034b50;
const SIG_CENTRAL_DIR_HEADER = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_EOCD_LOCATOR = 0x07064b50;
const SIG_ZIP64_EOCD = 0x06064b50;

function readUint64(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 4294967296 + lo;
}

function decodeZipFilename(bytes: Uint8Array, utf8Flag: boolean): string {
  try {
    return new TextDecoder(utf8Flag ? 'utf-8' : 'utf-8', { fatal: false }).decode(bytes);
  } catch {
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
      out += String.fromCharCode(bytes[i]);
    }
    return out;
  }
}

export interface ParsedZipDirectory {
  entries: ZipEntryMeta[];
  entryByPath: Map<string, ZipEntryMeta>;
  totalUncompressedBytes: number;
}

export async function readZipCentralDirectory(
  source: RandomAccessSource,
  limits: BackupZipLimits = DEFAULT_BACKUP_ZIP_LIMITS
): Promise<ParsedZipDirectory> {
  if (source.size > limits.maxCompressedBytes) {
    throw new ZipSecurityError(
      'ZIP_ARCHIVE_SIZE_EXCEEDED',
      `Arquivo ZIP (${source.size} bytes) excede o limite máximo configurado (${limits.maxCompressedBytes} bytes).`
    );
  }

  if (source.size < 22) {
    throw new ZipSecurityError('ZIP_CORRUPT', 'Arquivo muito pequeno para ser um ZIP válido.');
  }

  // Lê os últimos até 65.557 bytes para localizar o End of Central Directory (EOCD)
  const tailSize = Math.min(source.size, 65557);
  const tailStart = source.size - tailSize;
  const tail = await source.readRange(tailStart, source.size);
  const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

  let eocdOffsetInTail = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tailView.getUint32(i, true) === SIG_EOCD) {
      const commentLen = tailView.getUint16(i + 20, true);
      if (i + 22 + commentLen === tail.byteLength) {
        eocdOffsetInTail = i;
        break;
      }
    }
  }

  if (eocdOffsetInTail === -1) {
    throw new ZipSecurityError(
      'ZIP_CORRUPT',
      'Assinatura End of Central Directory (EOCD) não encontrada: arquivo ZIP corrompido ou truncado.'
    );
  }

  let totalEntries = tailView.getUint16(eocdOffsetInTail + 10, true);
  let cdSize = tailView.getUint32(eocdOffsetInTail + 12, true);
  let cdOffset = tailView.getUint32(eocdOffsetInTail + 16, true);

  // Verifica ZIP64 EOCD Locator imediatamente antes do EOCD
  const needsZip64 =
    totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff;
  if (needsZip64 || eocdOffsetInTail >= 20) {
    const locOffset = eocdOffsetInTail - 20;
    if (locOffset >= 0 && tailView.getUint32(locOffset, true) === SIG_ZIP64_EOCD_LOCATOR) {
      const zip64EocdOffset = readUint64(tailView, locOffset + 8);
      if (zip64EocdOffset < 0 || zip64EocdOffset + 56 > source.size) {
        throw new ZipSecurityError('ZIP_CORRUPT', 'Ponteiro ZIP64 EOCD inválido ou truncado.');
      }
      const z64 = await source.readRange(zip64EocdOffset, zip64EocdOffset + 56);
      const z64View = new DataView(z64.buffer, z64.byteOffset, z64.byteLength);
      if (z64View.getUint32(0, true) !== SIG_ZIP64_EOCD) {
        throw new ZipSecurityError('ZIP_CORRUPT', 'Assinatura ZIP64 EOCD inválida.');
      }
      totalEntries = readUint64(z64View, 32);
      cdSize = readUint64(z64View, 40);
      cdOffset = readUint64(z64View, 48);
    }
  }

  if (totalEntries > limits.maxEntryCount) {
    throw new ZipSecurityError(
      'ZIP_ENTRY_COUNT_EXCEEDED',
      `Quantidade de entradas declarada no ZIP (${totalEntries}) excede o limite de ${limits.maxEntryCount}.`
    );
  }

  if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > source.size) {
    throw new ZipSecurityError(
      'ZIP_CORRUPT',
      'Central Directory do ZIP possui deslocamento ou tamanho inválido.'
    );
  }

  // Limite defensivo para o buffer do Central Directory em memória (até 128 MiB)
  if (cdSize > 128 * 1024 * 1024) {
    throw new ZipSecurityError(
      'ZIP_ENTRY_COUNT_EXCEEDED',
      'Central Directory excede o limite máximo de 128 MiB.'
    );
  }

  const cdBytes = await source.readRange(cdOffset, cdOffset + cdSize);
  const cdView = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);

  const entries: ZipEntryMeta[] = [];
  const entryByPath = new Map<string, ZipEntryMeta>();
  let pos = 0;

  while (pos < cdBytes.byteLength) {
    if (pos + 46 > cdBytes.byteLength) {
      throw new ZipSecurityError('ZIP_CORRUPT', 'Entrada truncada no Central Directory do ZIP.');
    }
    const sig = cdView.getUint32(pos, true);
    if (sig !== SIG_CENTRAL_DIR_HEADER) {
      throw new ZipSecurityError('ZIP_CORRUPT', 'Cabeçalho inválido no Central Directory do ZIP.');
    }

    const flags = cdView.getUint16(pos + 8, true);
    const compressionMethod = cdView.getUint16(pos + 10, true);
    const crc32 = cdView.getUint32(pos + 16, true);
    let compressedSize = cdView.getUint32(pos + 20, true);
    let uncompressedSize = cdView.getUint32(pos + 24, true);
    const nameLen = cdView.getUint16(pos + 28, true);
    const extraLen = cdView.getUint16(pos + 30, true);
    const commentLen = cdView.getUint16(pos + 32, true);
    let localHeaderOffset = cdView.getUint32(pos + 42, true);

    const recordEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdBytes.byteLength) {
      throw new ZipSecurityError('ZIP_CORRUPT', 'Metadados de entrada truncados no Central Directory.');
    }

    const nameBytes = cdBytes.subarray(pos + 46, pos + 46 + nameLen);
    const rawPath = decodeZipFilename(nameBytes, (flags & 0x0800) !== 0);

    // Extra fields (ZIP64 & AES)
    let hasAesExtra = false;
    let extraPos = pos + 46 + nameLen;
    const extraEnd = extraPos + extraLen;
    while (extraPos + 4 <= extraEnd) {
      const headerId = cdView.getUint16(extraPos, true);
      const dataSize = cdView.getUint16(extraPos + 2, true);
      const dataStart = extraPos + 4;
      if (dataStart + dataSize > extraEnd) break;

      if (headerId === 0x0001) {
        let zPos = dataStart;
        if (uncompressedSize === 0xffffffff && zPos + 8 <= dataStart + dataSize) {
          uncompressedSize = readUint64(cdView, zPos);
          zPos += 8;
        }
        if (compressedSize === 0xffffffff && zPos + 8 <= dataStart + dataSize) {
          compressedSize = readUint64(cdView, zPos);
          zPos += 8;
        }
        if (localHeaderOffset === 0xffffffff && zPos + 8 <= dataStart + dataSize) {
          localHeaderOffset = readUint64(cdView, zPos);
        }
      } else if (headerId === 0x9901) {
        hasAesExtra = true;
      }

      extraPos = dataStart + dataSize;
    }

    const isEncrypted =
      (flags & 0x0001) !== 0 ||
      (flags & 0x0040) !== 0 ||
      compressionMethod === 99 ||
      hasAesExtra;

    if (isEncrypted) {
      throw new ZipSecurityError(
        'ZIP_ENCRYPTED_NOT_SUPPORTED',
        `Arquivo ZIP contém entrada criptografada ou protegida por senha ("${rawPath}"), o que não é suportado.`
      );
    }

    const pathCheck = validateZipEntryPath(rawPath);
    if (!pathCheck.valid) {
      throw new ZipSecurityError(
        pathCheck.reason?.includes('ZIP Slip') ? 'ZIP_SLIP_DETECTED' : 'ZIP_CORRUPT',
        pathCheck.reason ?? `Caminho inválido no ZIP: "${rawPath}".`
      );
    }

    const isDirectory = rawPath.endsWith('/');
    if (!isDirectory) {
      if (entryByPath.has(pathCheck.normalized)) {
        throw new ZipSecurityError(
          'ZIP_DUPLICATE_PATH',
          `Caminho duplicado detectado no arquivo ZIP: "${pathCheck.normalized}".`
        );
      }
      const meta: ZipEntryMeta = {
        path: pathCheck.normalized,
        rawPath,
        compressionMethod,
        flags,
        compressedSize,
        uncompressedSize,
        crc32,
        localHeaderOffset,
        isDirectory: false,
        isEncrypted: false,
      };
      entries.push(meta);
      entryByPath.set(meta.path, meta);
    }

    pos = recordEnd;
  }

  checkArchiveCumulativeLimits(entries, limits);

  const totalUncompressedBytes = entries.reduce((sum, e) => sum + e.uncompressedSize, 0);
  return { entries, entryByPath, totalUncompressedBytes };
}

async function getCompressedDataSpan(
  source: RandomAccessSource,
  entry: ZipEntryMeta
): Promise<{ dataStart: number; dataEnd: number }> {
  if (entry.localHeaderOffset < 0 || entry.localHeaderOffset + 30 > source.size) {
    throw new ZipSecurityError(
      'ZIP_CORRUPT',
      `Local File Header inválido para "${entry.path}".`
    );
  }
  const lfh = await source.readRange(entry.localHeaderOffset, entry.localHeaderOffset + 30);
  const lfhView = new DataView(lfh.buffer, lfh.byteOffset, lfh.byteLength);
  if (lfhView.getUint32(0, true) !== SIG_LOCAL_FILE_HEADER) {
    throw new ZipSecurityError(
      'ZIP_CORRUPT',
      `Assinatura Local File Header corrompida em "${entry.path}".`
    );
  }
  const lfhFlags = lfhView.getUint16(6, true);
  if ((lfhFlags & 0x0001) !== 0 || (lfhFlags & 0x0040) !== 0) {
    throw new ZipSecurityError(
      'ZIP_ENCRYPTED_NOT_SUPPORTED',
      `Entrada criptografada detectada no cabeçalho local: "${entry.path}".`
    );
  }
  const nameLen = lfhView.getUint16(26, true);
  const extraLen = lfhView.getUint16(28, true);
  const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > source.size) {
    throw new ZipSecurityError(
      'ZIP_CORRUPT',
      `Dados compactados truncados para a entrada "${entry.path}".`
    );
  }
  return { dataStart, dataEnd };
}

export async function streamZipEntryBytes(
  source: RandomAccessSource,
  entry: ZipEntryMeta,
  onChunk: (chunk: Uint8Array) => Promise<void> | void,
  limits: BackupZipLimits = DEFAULT_BACKUP_ZIP_LIMITS
): Promise<{ totalBytesRead: number }> {
  if (entry.isEncrypted) {
    throw new ZipSecurityError(
      'ZIP_ENCRYPTED_NOT_SUPPORTED',
      `Entrada criptografada "${entry.path}" não é suportada.`
    );
  }

  checkZipExpansionSafety({
    compressedSize: entry.compressedSize,
    uncompressedSize: entry.uncompressedSize,
    limits,
    entryPath: entry.path,
  });

  if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
    throw new ZipSecurityError(
      'ZIP_UNSUPPORTED_COMPRESSION',
      `Método de compressão (${entry.compressionMethod}) não suportado em "${entry.path}".`
    );
  }

  const { dataStart, dataEnd } = await getCompressedDataSpan(source, entry);
  const readChunkSize = 2 * 1024 * 1024; // 2 MiB por vez

  if (entry.compressionMethod === 0) {
    let offset = dataStart;
    let totalBytesRead = 0;
    while (offset < dataEnd) {
      const end = Math.min(dataEnd, offset + readChunkSize);
      const slice = await source.readRange(offset, end);
      totalBytesRead += slice.byteLength;
      if (totalBytesRead > limits.maxEntryBytes) {
        throw new ZipSecurityError(
          'ZIP_ENTRY_SIZE_EXCEEDED',
          `Entrada "${entry.path}" excede limite de ${limits.maxEntryBytes} bytes.`
        );
      }
      await onChunk(slice);
      offset = end;
    }
    return { totalBytesRead };
  }

  // Deflate (método 8): usa DecompressionStream('deflate-raw') em streaming com verificação ativa de ZIP bomb
  if (typeof DecompressionStream === 'undefined') {
    throw new ZipSecurityError(
      'ZIP_UNSUPPORTED_COMPRESSION',
      'DecompressionStream não está disponível neste runtime para descompactar deflate-raw.'
    );
  }

  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  let totalBytesRead = 0;
  let abortedError: Error | null = null;

  const consumePromise = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          totalBytesRead += value.byteLength;
          checkZipExpansionSafety({
            compressedSize: entry.compressedSize,
            uncompressedSize: totalBytesRead,
            limits,
            entryPath: entry.path,
          });
          await onChunk(value);
        }
      }
    } catch (err) {
      if (err instanceof ZipSecurityError) {
        abortedError = err;
      } else {
        abortedError = new ZipSecurityError(
          'ZIP_CORRUPT',
          `Fluxo deflate corrompido em "${entry.path}": ${err instanceof Error ? err.message : String(err)}`
        );
      }
      await reader.cancel(abortedError).catch(() => undefined);
      throw abortedError;
    }
  })();

  const feedPromise = (async () => {
    try {
      let offset = dataStart;
      while (offset < dataEnd) {
        if (abortedError) break;
        const end = Math.min(dataEnd, offset + readChunkSize);
        const slice = await source.readRange(offset, end);
        // Copia para ArrayBuffer padrão compatível com BufferSource
        const copy = new Uint8Array(slice.byteLength);
        copy.set(slice);
        await writer.write(copy);
        offset = end;
      }
      await writer.close();
    } catch (err) {
      if (!abortedError) {
        await writer.abort(err).catch(() => undefined);
      }
    }
  })();

  await Promise.all([feedPromise, consumePromise]);
  if (abortedError) throw abortedError;

  return { totalBytesRead };
}

export async function readZipEntryBytes(
  source: RandomAccessSource,
  entry: ZipEntryMeta,
  limits: BackupZipLimits = DEFAULT_BACKUP_ZIP_LIMITS
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  await streamZipEntryBytes(
    source,
    entry,
    (chunk) => {
      total += chunk.byteLength;
      chunks.push(chunk);
    },
    limits
  );

  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

export async function readZipEntryText(
  source: RandomAccessSource,
  entry: ZipEntryMeta,
  limits: BackupZipLimits = DEFAULT_BACKUP_ZIP_LIMITS
): Promise<string> {
  const bytes = await readZipEntryBytes(source, entry, limits);
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

export async function readZipEntryPrefixText(
  source: RandomAccessSource,
  entry: ZipEntryMeta,
  maxBytes = 65536,
  limits: BackupZipLimits = DEFAULT_BACKUP_ZIP_LIMITS
): Promise<string> {
  if (entry.isEncrypted) {
    throw new ZipSecurityError(
      'ZIP_ENCRYPTED_NOT_SUPPORTED',
      `Entrada criptografada "${entry.path}" não é suportada.`
    );
  }
  if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
    throw new ZipSecurityError(
      'ZIP_UNSUPPORTED_COMPRESSION',
      `Método de compressão (${entry.compressionMethod}) não suportado em "${entry.path}".`
    );
  }

  const { dataStart, dataEnd } = await getCompressedDataSpan(source, entry);
  if (entry.compressionMethod === 0) {
    const end = Math.min(dataEnd, dataStart + maxBytes);
    const slice = await source.readRange(dataStart, end);
    return new TextDecoder('utf-8', { fatal: false }).decode(slice);
  }

  if (typeof DecompressionStream === 'undefined') {
    const bytes = await readZipEntryBytes(source, entry, limits);
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, maxBytes));
  }

  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  const chunks: Uint8Array[] = [];
  let totalRead = 0;
  let stopEarly = false;

  const consume = (async () => {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        const remaining = maxBytes - totalRead;
        if (remaining <= 0) {
          stopEarly = true;
          await reader.cancel().catch(() => undefined);
          break;
        }
        const piece = value.byteLength > remaining ? value.subarray(0, remaining) : value;
        chunks.push(piece);
        totalRead += piece.byteLength;
        if (totalRead >= maxBytes) {
          stopEarly = true;
          await reader.cancel().catch(() => undefined);
          break;
        }
      }
    }
  })();

  const feed = (async () => {
    try {
      const sliceStep = 64 * 1024;
      let offset = dataStart;
      while (offset < dataEnd && !stopEarly) {
        const end = Math.min(dataEnd, offset + sliceStep);
        const slice = await source.readRange(offset, end);
        const copy = new Uint8Array(slice.byteLength);
        copy.set(slice);
        await writer.write(copy);
        offset = end;
      }
      if (!stopEarly) {
        await writer.close().catch(() => undefined);
      } else {
        await writer.abort().catch(() => undefined);
      }
    } catch {
      await writer.abort().catch(() => undefined);
    }
  })();

  await Promise.allSettled([feed, consume]);
  const out = new Uint8Array(totalRead);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(out);
}
