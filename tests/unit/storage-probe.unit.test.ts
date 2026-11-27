import assert from 'node:assert/strict';
import test from 'node:test';
import { executeStorageProbe } from '../../src/server/storage/StorageService.ts';

// Estes testes validam exclusivamente a lógica interna da sonda (executeStorageProbe)
// com adaptadores em memória e NÃO comprovam conectividade real com o Google Cloud Storage.

test('[Unitário] executeStorageProbe: confirma gravação, leitura SHA-256 e remoção temporária em _diagnostics/', async () => {
  const bucketMem = new Map<string, Buffer>();
  const result = await executeStorageProbe({
    saveObject: async (key, content) => {
      assert.ok(key.startsWith('_diagnostics/probe_'));
      bucketMem.set(key, content);
    },
    readObject: async (key) => {
      const data = bucketMem.get(key);
      if (!data) throw new Error('Not found');
      return data;
    },
    deleteObject: async (key) => {
      bucketMem.delete(key);
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.writeOk, true);
  assert.equal(result.readOk, true);
  assert.equal(result.integrityOk, true);
  assert.equal(result.cleanupOk, true);
  assert.equal(bucketMem.size, 0);
});

test('[Unitário] executeStorageProbe: falha na gravação não confirma upload', async () => {
  const result = await executeStorageProbe({
    saveObject: async () => {
      throw new Error('Permission storage.objects.create denied');
    },
    readObject: async () => Buffer.alloc(0),
    deleteObject: async () => {},
  });

  assert.equal(result.ok, false);
  assert.equal(result.writeOk, false);
  assert.equal(result.readOk, false);
  assert.equal(result.integrityOk, false);
});

test('[Unitário] executeStorageProbe: detecta divergência de integridade SHA-256 na leitura', async () => {
  const result = await executeStorageProbe({
    saveObject: async () => {},
    readObject: async () => Buffer.from('conteudo-corrompido', 'utf8'),
    deleteObject: async () => {},
  });

  assert.equal(result.ok, false);
  assert.equal(result.writeOk, true);
  assert.equal(result.readOk, true);
  assert.equal(result.integrityOk, false);
  assert.match(result.error ?? '', /SHA-256/i);
});

test('[Unitário] executeStorageProbe: registra problema explícito quando falha a limpeza do objeto temporário', async () => {
  const bucketMem = new Map<string, Buffer>();
  const result = await executeStorageProbe({
    saveObject: async (key, content) => {
      bucketMem.set(key, content);
    },
    readObject: async (key) => bucketMem.get(key)!,
    deleteObject: async () => {
      throw new Error('Permission storage.objects.delete denied');
    },
  });

  assert.equal(result.writeOk, true);
  assert.equal(result.readOk, true);
  assert.equal(result.integrityOk, true);
  assert.equal(result.cleanupOk, false);
  assert.match(result.cleanupError ?? '', /limpeza falhou/i);
});
