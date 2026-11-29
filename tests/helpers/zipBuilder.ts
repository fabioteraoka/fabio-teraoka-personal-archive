import zlib from 'node:zlib';

export interface SyntheticZipEntryInput {
  path: string;
  data: Uint8Array | string;
  compress?: boolean;
  flags?: number;
  overrideUncompressedSize?: number;
  overrideCompressedSize?: number;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function buildSyntheticZip(entries: SyntheticZipEntryInput[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const item of entries) {
    const rawData =
      typeof item.data === 'string' ? new TextEncoder().encode(item.data) : item.data;
    const pathBytes = new TextEncoder().encode(item.path);
    const useDeflate = Boolean(item.compress);
    const payload = useDeflate ? new Uint8Array(zlib.deflateRawSync(rawData)) : rawData;
    const method = useDeflate ? 8 : 0;
    const flags = (item.flags ?? 0) | 0x0800; // UTF-8 bit
    const crc = crc32(rawData);
    const compSize = item.overrideCompressedSize ?? payload.byteLength;
    const uncompSize = item.overrideUncompressedSize ?? rawData.byteLength;

    // Local file header (30 bytes + filename)
    const lfh = new Uint8Array(30 + pathBytes.byteLength);
    const lfhView = new DataView(lfh.buffer);
    lfhView.setUint32(0, 0x04034b50, true);
    lfhView.setUint16(4, 20, true);
    lfhView.setUint16(6, flags, true);
    lfhView.setUint16(8, method, true);
    lfhView.setUint16(10, 0, true);
    lfhView.setUint16(12, 0x5421, true);
    lfhView.setUint32(14, crc, true);
    lfhView.setUint32(18, compSize, true);
    lfhView.setUint32(22, uncompSize, true);
    lfhView.setUint16(26, pathBytes.byteLength, true);
    lfhView.setUint16(28, 0, true);
    lfh.set(pathBytes, 30);

    localParts.push(lfh, payload);

    // Central directory header (46 bytes + filename)
    const cd = new Uint8Array(46 + pathBytes.byteLength);
    const cdView = new DataView(cd.buffer);
    cdView.setUint32(0, 0x02014b50, true);
    cdView.setUint16(4, 20, true);
    cdView.setUint16(6, 20, true);
    cdView.setUint16(8, flags, true);
    cdView.setUint16(10, method, true);
    cdView.setUint16(12, 0, true);
    cdView.setUint16(14, 0x5421, true);
    cdView.setUint32(16, crc, true);
    cdView.setUint32(20, compSize, true);
    cdView.setUint32(24, uncompSize, true);
    cdView.setUint16(28, pathBytes.byteLength, true);
    cdView.setUint16(30, 0, true);
    cdView.setUint16(32, 0, true);
    cdView.setUint16(34, 0, true);
    cdView.setUint16(36, 0, true);
    cdView.setUint32(38, 0, true);
    cdView.setUint32(42, offset, true);
    cd.set(pathBytes, 46);
    cdParts.push(cd);

    offset += lfh.byteLength + payload.byteLength;
  }

  const cdOffset = offset;
  let cdSize = 0;
  for (const c of cdParts) cdSize += c.byteLength;

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(4, 0, true);
  eocdView.setUint16(6, 0, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, cdSize, true);
  eocdView.setUint32(16, cdOffset, true);
  eocdView.setUint16(20, 0, true);

  const totalLen = offset + cdSize + eocd.byteLength;
  const out = new Uint8Array(totalLen);
  let cursor = 0;
  for (const part of localParts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  for (const part of cdParts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  out.set(eocd, cursor);
  return out;
}
