# Procedimento de Validação dos Backups Reais (ChatGPT, Grok e Google Takeout)

Este procedimento valida os arquivos `.zip` de referência **antes** de publicar regras no Firestore, fazer deploy no Cloud Run ou executar uma importação real no arquivo pessoal.

## 1. Pré-requisitos locais

- Node.js 22+ instalado no ambiente onde os arquivos `.zip` estão armazenados.
- Dependências do projeto instaladas (`npm ci` ou `npm install`).
- Nenhuma credencial do Firestore ou GCS é necessária para o *dry-run* local (a ferramenta lê os ZIPs localmente em streaming por faixa de bytes e não grava dados em nuvem).

## 2. Execução do validador local em streaming

Execute apontando para os três arquivos de referência (ou um por vez):

```bash
npm run validate:backups -- \
  --chatgpt /caminho/para/chatgpt-backup.zip \
  --grok /caminho/para/grok-backup.zip \
  --takeout /caminho/para/takeout-gemini-notebooklm.zip \
  --out ./tmp/relatorio-validacao-backups.json
```

Para validar apenas um pacote específico:

```bash
npm run validate:backups -- --chatgpt /caminho/para/chatgpt-backup.zip
```

## 3. Critérios obrigatórios de aceitação por plataforma

### 3.1. ChatGPT
- `autoDetectedOrigin === "chatgpt"` (sem precisar forçar seleção manual, inclusive para `conversations.json` > 25 MB via inspeção de prefixo).
- Contagem de `conversations` e `messages` condizente com a exportação do ChatGPT (múltiplos arquivos `conversations-000.json`, `conversations-001.json` ou `conversations.json` único).
- Preservação de ramificações (`parentMessageId`, `childrenIds`, `isActiveBranch`, `alternativeBranchMessages`).
- Todos os anexos referenciados nas mensagens com entrada correspondente no ZIP apresentam `status: "ok"` no streaming de validação (SHA-256 calculado e `attachmentsError === 0`).
- Checar `unrecognizedFiles` para confirmar que não há nenhum diretório novo de mídia/dados do ChatGPT sendo ignorado sem necessidade.

### 3.2. Grok
- `autoDetectedOrigin === "grok"`.
- Extração completa de conversas e respostas (`prod-grok-backend.json`), inclusive quando encapsuladas em `{ response: ... }` e com datas Mongo `$date` / `$numberLong`.
- Confirmação em `securityIgnoredSample` de que arquivos sensíveis (`prod-mc-auth-mgmt-api.json`, `prod-mc-billing.json`, cookies, tokens) foram explicitamente bloqueados.
- `attachmentsError === 0` e nenhuma falha silenciosa de parsing.

### 3.3. Google Takeout (Gemini + NotebookLM)
- `autoDetectedOrigin === "google_takeout"`.
- **Gemini**: Conversas/atividades do Gemini (incluindo pastas PT-BR como `Apps do Gemini`) convertidas com fidelidade e separadas dos cadernos do NotebookLM.
- **NotebookLM**: Todos os cadernos (`Takeout/NotebookLM/<Caderno>/...` ou `Takeout/NotebookLM/Notebooks/<Caderno>/...`) aparecem com `notebooks`, `notebookSources` e `notebookArtifacts` completos, sem mistura com Gemini.
- Fontes binárias (PDF/PPTX/DOCX/áudio/imagem) preservadas como anexos em streaming (`attachmentsStreamedOk`) com `limitationNote` explícito quando não houver texto puro extraído.

## 4. Verificação de memória e limites operacionais

Observe no relatório a linha:
`Memória RSS: ... MiB (Heap: ... MiB)`

- Os anexos são verificados via `streamZipEntryBytes` sem acumular o arquivo binário em memória.
- Se `rss` ou `heapUsed` crescer de forma atípica ou algum arquivo JSON estrutural gigante (ex.: `conversations.json` muito acima de 200 MB) ultrapassar `maxEntryBytes` (`512 MiB` por padrão), revise `BACKUP_ZIP_MAX_ENTRY_MB` antes da importação em produção.

## 5. Checklist antes de liberar importação real no Cloud Run

1. Todas as validações locais acima retornaram `APROVADO` (`exit code 0`), sem erros de adaptador nem desvios de contagem.
2. As regras atualizadas em `firestore.rules` (incluindo `backup_import_sessions`) foram publicadas com sua autorização expressa.
3. As variáveis de ambiente de produção estão configuradas no Cloud Run:
   - `GCS_BUCKET_NAME` (bucket privado dedicado)
   - `BACKUP_SESSION_SECRET` (chave estável de 32+ caracteres para proteção AES-256-GCM das URIs de upload retomável entre instâncias)
   - `MAX_BACKUP_ZIP_MB` (conforme tamanho máximo dos seus backups)
4. Teste de ponta a ponta em staging/produção com **1 ZIP real** acompanhando retomada após recarregamento da página e conferindo os objetos no GCS e documentos no Firestore antes de importar o conjunto completo.
