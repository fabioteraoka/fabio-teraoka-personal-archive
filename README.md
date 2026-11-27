# Fábio Teraoka Personal Archive

Arquivo pessoal digital privado para preservar, organizar, pesquisar e relacionar conversas com inteligências artificiais, documentos, projetos, conhecimentos e decisões, com área privada de administração e área pública isolada de consulta controlada.

---

## 1. Visão Geral

O **Fábio Teraoka Personal Archive** foi projetado com arquitetura limpa, código portável e foco em privacidade por padrão:

- **Privacidade por padrão**: Nenhum registro é exposto publicamente sem seleção explícita do proprietário.
- **Rastreabilidade de origem**: Separação clara entre conteúdo original, resumo, interpretação, decisão e informação confirmada pelo proprietário. Respostas de IA nunca são promovidas automaticamente a fatos.
- **Autenticação segura**: Login exclusivo via Google com Firebase Authentication no frontend e verificação criptográfica de ID Token (`verifyIdToken`) no backend.
- **Persistência relacional**: PostgreSQL (previsto para Neon) acessado exclusivamente pelo backend com queries parametrizadas e migrations SQL versionadas.
- **Abstração de arquivos**: Camada `StorageService` voltada para Google Cloud Storage em produção, com cálculo de integridade SHA-256 e sem simular conexão quando não houver credenciais.

---

## 2. Arquitetura e Estrutura de Pastas

```text
├── migrations/
│   ├── 001_initial_schema.sql      # 16 entidades UUID, relacionamentos, índices e FTS português
│   ├── 002_seed_categories.sql     # Seed idempotente das 12 categorias iniciais
│   └── 003_integrations_and_integrity.sql # Pipeline 5 etapas, chaves de IA, fila quarentena e backup
├── docs/
│   └── BACKUP_E_RESTAURACAO.md     # Procedimento real de backup e restauração isolada (PG + GCS)
├── tests/
│   ├── unit/                       # Testes unitários puros (sem rede/banco externos)
│   └── integration/                # Testes de integração de fluxos e rotas (sem simular conexão real)
├── server.ts                       # Servidor Express (API + Vite em dev / dist em produção)
├── src/
│   ├── server/
│   │   ├── authentication/         # Verificação Firebase ID Token (firebase-admin)
│   │   ├── authorization/          # Middleware requireAdmin (UID / e-mail autorizado no servidor)
│   │   ├── config/                 # Carregamento seguro de variáveis de ambiente
│   │   ├── database/               # Pool PostgreSQL (Neon SSL) e executor de migrations
│   │   ├── repositories/           # Acesso SQL parametrizado por domínio
│   │   ├── routes/                 # Rotas /api/system, /api/public e rotas privadas protegidas
│   │   ├── services/               # Regras de negócio e registro modular de importadores
│   │   ├── storage/                # Abstração StorageService (Google Cloud Storage + SHA-256)
│   │   └── validators/             # Schemas Zod e validação de uploads maliciosos
│   ├── components/                 # Contextos (Auth, Theme), modais, feedbacks de estado
│   ├── layouts/                    # AppShell (privado) e PublicShell (área pública)
│   ├── pages/                      # Páginas das 12 seções + Login + Área Pública
│   ├── services/                   # Cliente HTTP autenticado e Firebase Web SDK
│   ├── types/                      # Contratos TypeScript compartilhados
│   └── utilities/                  # Formatadores PT-BR e rótulos de rastreabilidade
├── .env.example                    # Modelo de variáveis sem valores secretos
└── package.json
```

---

## 3. Dependências Principais

### Runtime
- `react`, `react-dom`: Interface web modular em TypeScript.
- `express`, `helmet`, `multer`: API server-side, cabeçalhos de segurança e upload multipart com limite configurável.
- `pg`: Driver PostgreSQL para conexão com Neon exclusivamente no servidor.
- `firebase` e `firebase-admin`: Login Google no navegador e verificação de token JWT no backend.
- `@google-cloud/storage`: Armazenamento de arquivos originais e processados no GCS.
- `zod`: Validação estrita de entradas no backend.
- `lucide-react`, `tailwindcss`: Ícones e estilização responsiva com tema claro e escuro.

### Desenvolvimento
- `typescript`, `vite`, `tsx`, `esbuild`

---

## 4. Variáveis de Ambiente

Consulte `.env.example`. Nenhuma credencial deve ser gravada no código do frontend.

| Variável | Escopo | Obrigatória | Descrição |
| --- | --- | --- | --- |
| `PORT` | Servidor | Não (padrão `3000`) | Porta HTTP do Express |
| `APP_URL` | Servidor | Sim | URL pública da aplicação |
| `DATABASE_URL` | Servidor | Sim (para persistência) | String de conexão PostgreSQL do Neon (com `sslmode=require`) |
| `VITE_FIREBASE_API_KEY` | Cliente (pública) | Sim (para login) | API Key pública do app Web Firebase |
| `VITE_FIREBASE_AUTH_DOMAIN` | Cliente (pública) | Sim (para login) | Auth domain do Firebase (`<projeto>.firebaseapp.com`) |
| `VITE_FIREBASE_PROJECT_ID` | Cliente (pública) | Sim (para login) | ID do projeto Firebase |
| `VITE_FIREBASE_APP_ID` | Cliente (pública) | Sim (para login) | App ID Web do Firebase |
| `FIREBASE_PROJECT_ID` | Servidor | Sim (para login) | ID do projeto Firebase para validar tokens |
| `ADMIN_FIREBASE_UID` | Servidor | Recomendada | UID exato da conta Google autorizada |
| `ADMIN_EMAIL` | Servidor | Sim (se sem UID) | E-mail Google autorizado (ex.: `fteraoka@gmail.com`) |
| `DEV_AUTH_BYPASS` | Servidor | Não (padrão `false`) | Bypass temporário somente em `NODE_ENV=development` (ignorado em produção e sem acesso a dados reais) |
| `STORAGE_DRIVER` | Servidor | Não (padrão `gcs`) | Driver de armazenamento (`gcs`) |
| `GCS_BUCKET_NAME` | Servidor | Para uploads em nuvem | Nome do bucket no Google Cloud Storage |
| `GOOGLE_APPLICATION_CREDENTIALS` | Servidor (local) | Fora do Cloud Run | Caminho para JSON da conta de serviço GCS |
| `MAX_UPLOAD_SIZE_MB` | Servidor | Não (padrão `50`) | Limite máximo de upload por arquivo em MB |

---

## 5. Configuração dos Serviços Externos

### 5.1 Banco de Dados PostgreSQL (Neon)
1. Crie um projeto no **Neon** (`https://neon.tech`).
2. Copie a connection string PostgreSQL com SSL (`postgresql://usuario:senha@host/db?sslmode=require`).
3. Configure `DATABASE_URL` nas variáveis de ambiente / segredos do servidor.
4. Ao iniciar o servidor (ou clicando em **Executar migrations pendentes** na tela **Administração**), as migrations `001_initial_schema.sql` e `002_seed_categories.sql` são aplicadas automaticamente de forma idempotente.

### 5.2 Autenticação (Firebase Authentication - Google)
1. Crie um projeto no **Firebase Console** (`https://console.firebase.google.com`).
2. Em **Authentication -> Sign-in method**, ative exclusivamente o provedor **Google**.
3. Em **Authentication -> Settings -> Authorized domains**, adicione:
   - `localhost` (para desenvolvimento local)
   - O domínio de preview do Google AI Studio (`*.run.app`) ou domínio customizado do Cloud Run.
4. Registre um aplicativo **Web** no Firebase e preencha `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID` e `FIREBASE_PROJECT_ID`.
5. Configure `ADMIN_EMAIL` (e preferencialmente `ADMIN_FIREBASE_UID` após o primeiro login) no servidor.

### 5.3 Armazenamento de Arquivos (Google Cloud Storage)
1. Crie um bucket privado no **Google Cloud Storage** com acesso uniforme a nível de bucket (sem acesso público).
2. Configure `GCS_BUCKET_NAME` no ambiente.
3. No Cloud Run, vincule uma Service Account com permissão `roles/storage.objectAdmin` apenas nesse bucket. Localmente, defina `GOOGLE_APPLICATION_CREDENTIALS`.
4. Enquanto `GCS_BUCKET_NAME` não for informado, o sistema valida extensão, tamanho e hash SHA-256 do arquivo, registrando apenas os metadados no PostgreSQL sem simular envio externo.

### 5.4 Backup e Restauração (PostgreSQL + GCS)
1. O endpoint `POST /api/integrations/backup/report` recebe apenas o reporte autenticado (`BACKUP_RUNNER_TOKEN`) e registra execuções/alertas no PostgreSQL; ele **não** executa backups automaticamente.
2. O executor externo agendado (dump do PostgreSQL + sincronização do GCS para bucket independente) e os testes periódicos de restauração em ambiente isolado seguem o procedimento documentado em [`docs/BACKUP_E_RESTAURACAO.md`](docs/BACKUP_E_RESTAURACAO.md).

---

## 6. Como Executar Localmente

```bash
# 1. Instalar dependências
npm install

# 2. Copiar modelo de ambiente e preencher variáveis locais em .env
cp .env.example .env

# 3. Iniciar servidor full-stack (Express + Vite em modo desenvolvimento na porta 3000)
npm run dev
```

---

## 7. Verificação e Testes

```bash
# Testes unitários e de integração (em memória, sem simular conexão real externa)
npm test

# Verificação de tipos TypeScript
npm run lint

# Limpeza multiplataforma e build completo de produção (dist/ + dist/server.js)
npm run clean && npm run build

# Executar build de produção localmente
npm run start
```

### Checklist de verificação de segurança
- Acesse `GET /api/system/status`: confirma estado real de PostgreSQL, Firebase e GCS sem vazar segredos.
- Acesse `GET /api/dashboard` sem header `Authorization`: deve retornar `401` ou `503` (quando Firebase não configurado).
- Acesse `GET /api/public/archive`: retorna apenas registros explicitamente compartilhados e listados como públicos.

---

## 8. Publicação no Google Cloud Run

1. Garanta o build de produção:
   - Build command: `npm run build`
   - Start command: `npm run start`
   - Porta: `3000`
2. Configure as variáveis de ambiente e segredos no serviço do Cloud Run (preferencialmente via Secret Manager para `DATABASE_URL`).
3. Para domínio próprio futuro: mapeie o domínio customizado no Cloud Run (`Domain Mappings` ou Load Balancer HTTPS), atualize `APP_URL` e adicione o novo domínio em **Authorized domains** no Firebase Authentication.
