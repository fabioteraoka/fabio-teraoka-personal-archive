# Especificação de Segurança Firestore — Fábio Teraoka Personal Archive (Fase 0)

## 1. Invariantes de Dados

1. **Isolamento privado por padrão:** Todo registro privado (`categories`, `projects`, `sources`, `documents`, `conversations`, `notebooks`, `backup_import_batches`, `backup_attachments`, `knowledge_notes`, `decisions`, `shares`, `audit_logs`, `ai_keys`, `ai_ingestion_queue`, `backup_runs`, `backup_restore_tests`, `backup_alerts`) exige `ownerUid == request.auth.uid` e conta Google verificada (`email_verified == true`, `email == "fteraoka@gmail.com"`).
2. **Projeção pública higienizada:** Leituras anônimas/públicas acessam exclusivamente `/public_shares/{shareToken}` sem PII, somente quando `revokedAt == null` (e `isListedPublicly == true` para listagem).
3. **Subcoleção com Master Gate:** Mensagens em `/conversations/{conversationId}/messages/{messageId}`, fontes/artefatos em `/notebooks/{notebookId}/...` e blocos `/chunks/{chunkId}` validam `get()`/`existsAfter()` do documento pai pertencente ao `request.auth.uid`.
4. **Integridade temporal e imutabilidade:** `createdAt` e `ownerUid` são imutáveis após criação; `createdAt` e `updatedAt` exigem `request.time`.
5. **Quarentena de IA:** Itens em `/ai_ingestion_queue/{itemId}` só podem nascer com `originType == "ai_generated"` e `reviewStatus == "pending_review"`, e a transição terminal (`approved` ou `rejected`) exige revisão explícita do proprietário.
6. **Auditoria imutável e exclusão de segredos em backups:** Registros em `/audit_logs/{logId}` não podem ser atualizados ou excluídos após criação; arquivos sensíveis de autenticação/sessão/faturamento em ZIPs (ex.: `prod-mc-auth-mgmt-api.json`, `prod-mc-billing.json`) são bloqueados antes de qualquer persistência no Firestore ou GCS.

## 2. Payloads Adversariais ("Dirty Dozen")

1. **Identity Spoofing:** Criar projeto com `ownerUid: "attacker-uid"` diferente de `request.auth.uid` -> `PERMISSION_DENIED`.
2. **Email Spoofing:** Ler `/categories` com token contendo `email: "fteraoka@gmail.com"`, mas `email_verified: false` -> `PERMISSION_DENIED`.
3. **Shadow Field Injection:** Criar `/knowledge_notes` com campo extra não autorizado `isVerified: true` -> `PERMISSION_DENIED` (bloqueado por `hasOnly`).
4. **ID Poisoning:** Gravar documento com ID de 300 caracteres ou caracteres especiais (`/projects/../../bad`) -> `PERMISSION_DENIED` (bloqueado por `isValidId`).
5. **Resource Poisoning:** Enviar `title` com mais de 500 caracteres ou `originalContent` > 400.000 caracteres -> `PERMISSION_DENIED`.
6. **Client Timestamp Forgery:** Enviar `createdAt` retroativo distinto de `request.time` -> `PERMISSION_DENIED`.
7. **Immutable Owner Tampering:** Atualizar documento tentando alterar `ownerUid` ou `createdAt` -> `PERMISSION_DENIED`.
8. **Audit Log Tampering:** Tentar `update` ou `delete` em `/audit_logs/{logId}` -> `PERMISSION_DENIED`.
9. **AI Quarantine Bypass:** Criar item em `/ai_ingestion_queue` já com `reviewStatus: "approved"` -> `PERMISSION_DENIED`.
10. **Terminal State Replay:** Alterar `reviewStatus` de um item já `approved` em `/ai_ingestion_queue` -> `PERMISSION_DENIED`.
11. **Public Share Leak / Revoked Read:** Ler `/public_shares/{token}` quando `revokedAt != null` ou listar item com `isListedPublicly == false` -> `PERMISSION_DENIED`.
12. **Orphan Subcollection Write:** Inserir mensagem em `/conversations/inexistente/messages/m1` -> `PERMISSION_DENIED` (bloqueado por `exists()`/`get()` da conversa pai).
