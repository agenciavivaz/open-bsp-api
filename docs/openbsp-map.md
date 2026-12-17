# Mapa do OpenBSP para a camada Vivaz

Levantado em 17/12/2026 a partir do código deste fork (último commit do
upstream: `9e5cdf1`). Fonte de verdade: `supabase/schemas/` (declarativo, de
onde saem as migrations) e `supabase/functions/`. Onde este mapa e o código
divergirem, vale o código.

## 1. Tabelas

Todas em `public`, todas com RLS (`supabase/schemas/05_rls/`). Os campos `extra`
são jsonb com _merge-patch_ no update (trigger `merge_update('extra')`). Os
campos `vault`/`vault_id` seguem o padrão de segredos do OpenBSP (ver seção 6).

### organizations (`03-00_organizations.sql`)

| Campo                  | Tipo          | Observação                                                                        |
| ---------------------- | ------------- | --------------------------------------------------------------------------------- |
| id                     | uuid PK       |                                                                                   |
| name                   | text not null |                                                                                   |
| domain                 | text          | hostname em minúsculas                                                            |
| extra                  | jsonb         | até 64 KB; `retention_days` (1–365, padrão 90 em org nova); `media_preprocessing` |
| vault, vault_id        | jsonb, uuid   | segredos da org (ex.: `media_preprocessing.api_key`)                              |
| deleted_at             | timestamptz   | delete vira marcação; `reap_data` apaga os dados depois                           |
| created_at, updated_at | timestamptz   |                                                                                   |

Trigger `handle_new_organization` cria a assinatura de billing da org.

### organizations_addresses (`03-01`) — o número de WhatsApp

| Campo                              | Tipo                     | Observação                                                                                                                                                                           |
| ---------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| organization_id                    | uuid FK organizations    | PK composta (organization_id, service, address)                                                                                                                                      |
| service                            | enum `service`           | `whatsapp` para a Cloud API                                                                                                                                                          |
| address                            | text                     | **o `phone_number_id` da Meta**                                                                                                                                                      |
| agent_id                           | uuid FK agents           | dono de conta pessoal; null = caixa compartilhada da org                                                                                                                             |
| extra                              | jsonb                    | `waba_id`, `business_id`, `phone_number`, `verified_name`, `flow_type` (`only_waba`/`new_phone_number`/`existing_phone_number`), `callback_url`, `verify_token`, qualidade, limites… |
| vault, vault_id                    | jsonb, uuid              | **`access_token` do número** (constraint proíbe token em `extra`)                                                                                                                    |
| status                             | text default `connected` |                                                                                                                                                                                      |
| issue                              | jsonb                    | `{reason, until?, detail?}` quando a Meta quebra algo                                                                                                                                |
| deleted_at, created_at, updated_at | timestamptz              |                                                                                                                                                                                      |

Índices em `extra->>'waba_id'` e `extra->>'phone_number'`. Trigger
`move_account`: conectar o mesmo número em outra org desconecta na anterior.

### conversations (`03-03`)

`organization_id`, `id` (uuid PK), `service`, `organization_address` (o
phone_number_id), `address` (o telefone do contato, só dígitos), `external_id`,
`name`, `type` (`direct`/`group`/`channel`/`broadcast`/`publication`), `extra`
(até 16 KB: `memory`, `archived`, `pinned`…), `created_at`, `updated_at`. Única
por (organization_id, organization_address, service, address). Fora do serviço
`local`, membros não fazem UPDATE (só o service role).

### messages (`03-05`)

| Campo                                               | Observação                                                                                                |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| organization_id, conversation_id, id                | id uuid PK                                                                                                |
| external_id                                         | o `wamid`; **único por (organization_id, external_id)**                                                   |
| agent_id                                            | quem escreveu do nosso lado (agente humano ou IA)                                                         |
| service, organization_address, conversation_address |                                                                                                           |
| sender_address                                      | **preenchido = veio do contato; null = saiu da conta**                                                    |
| content                                             | jsonb v1: `{version:"1", type: text/file/data/parts, kind, text?, file?, data?, internal?, tool?, task?}` |
| status                                              | jsonb de timestamps: `pending`, `read`, `typing`, `sent`, `delivered`, `failed`…                          |
| timestamp, created_at, updated_at                   |                                                                                                           |

`content.internal = true` marca linhas só de registro (traces de tool, erro do
agente): nunca são enviadas ao contato.

### agents (`03-04`)

`organization_id`, `id`, `user_id` (**null = agente de IA**), `name`, `picture`,
`role` (`owner`/`admin`/`member`, controle de acesso), `extra` (até 128 KB,
config do agente, ver seção 3), `vault`/`vault_id` (chave do provedor e headers
das tools), `deleted_at`, `created_at`, `updated_at`.

### conversations_agents (`03-13`)

`organization_id`, `service`, `organization_address`, `conversation_id`,
`agent_id`, `extra`, `created_at`, `updated_at`. PK (conversation_id, agent_id).
**Serve para visibilidade de conversa** (quem participa de um canal do Slack ou
de um chat `local`), não para pausar agente.

### api_keys (`03-06`)

`id`, `organization_id`, `role`, `name`, `key_hash` (único), `vault`/`vault_id`
(a chave em claro, só para owners), `created_at`, `updated_at`. Uma API key age
como um usuário com o papel dado, sob RLS.

### webhooks (`03-07`)

`id`, `organization_id`, `tables` (`webhook_table[]`: `messages`,
`conversations`, `organizations_addresses`, `contacts_addresses`, `logs`),
`operations` (`insert`/`update`), `url` (https), `vault` (`token`,
`signing_secret`), `paused_at`, `last_delivered_at`, `last_failed_at`,
`last_error`, `failing_since`, `created_at`, `updated_at`. **No máximo 3 por
org.**

### logs (`03-10`)

`id`, `organization_id`, `organization_address`, `level` (`info`/`warning`/
`error`), `category`, `service`, `message`, `metadata` jsonb, `created_at`.

### Outras que importam para a Vivaz

- `contacts_addresses`: agenda do número (nome do contato em `extra`).
- `whatsapp_templates`: cópia sincronizada dos templates da WABA.
- `dispatch_queue`: fila de envio (cron a cada segundo).
- `campaigns`/`recipients`: envio de template em massa.
- schema `billing`: planos, limites e créditos de IA (ver seção 7).

## 2. Fluxo de uma mensagem

1. **`whatsapp-webhook`** (POST da Meta): valida `X-Hub-Signature-256` com
   `META_APP_SECRET`, acha a org pelo `metadata.phone_number_id` em
   `organizations_addresses` (status `connected`), grava contatos e faz **upsert
   em `messages` com `onConflict: organization_id,external_id`**. Um reenvio da
   Meta vira UPDATE, não INSERT, então não aciona o agente de novo.
2. **Trigger `handle_incoming_message_to_agent`** (AFTER INSERT em messages,
   quando `sender_address` não é null, serviço não é `local`/`slack` e
   `status.pending` existe) chama
   `public.edge_function('/agent-client','post')`, que faz `net.http_post` para
   `<vault edge_functions_url>/agent-client` com o service role
   (`vault edge_functions_token`).
3. **`agent-client`** (`supabase/functions/agent-client/index.ts`):
   - só aceita service role;
   - carrega conversa + org + todos os agentes da org;
   - **escolhe o agente: o agente de IA ativo mais antigo da org** (`user_id`
     null, `deleted_at` null, `extra.mode != inactive`). Não há escolha por
     conversa nem por remetente;
   - espera `response_delay_seconds` (padrão 3 s) e só segue se esta for a
     mensagem mais nova do contato (debounce);
   - lê até 50 mensagens dos últimos 7 dias; `/new` reinicia a sessão;
   - manda `welcome_message` na primeira conversa, se houver;
   - marca lida e mantém o "digitando";
   - **loop ReAct de até 10 iterações**: monta as tools, chama o LLM, executa as
     tool calls localmente, grava cada uso/resultado como mensagem `internal`,
     repete até não haver tool call;
   - se chegar mensagem nova do contato no meio, abandona a resposta;
   - erro vira mensagem `internal` (nunca chega ao contato).
4. **Saída**: a resposta é INSERT em `messages` com `sender_address` null. O
   trigger `queue_dispatches` põe na `dispatch_queue`; o cron
   `dispatch-messages` (a cada segundo) reivindica o lote e chama
   **`whatsapp-dispatcher`**, que envia à Graph API (v24.0) com o `access_token`
   do vault do número (ou `META_SYSTEM_USER_ACCESS_TOKEN`) e reporta em
   `finish_dispatches`. Status da Meta voltam pelo webhook.

## 3. Como um agente de IA é configurado

Linha em `agents` com `user_id` null. Config em `extra` (`AIAgentExtra`,
`_shared/types/extra_types.ts`):

| Campo                                                                                       | Uso                                                                                                              |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| mode                                                                                        | `active`/`inactive`                                                                                              |
| protocol                                                                                    | **`chat_completions`** (padrão) ou **`responses`** (com underscore)                                              |
| api_url                                                                                     | atalhos `anthropic`, `openai`, `groq`, `google`, ou uma URL base compatível com OpenAI                           |
| model                                                                                       | com `anthropic`, padrão `claude-haiku-5-5`                                                                       |
| instructions                                                                                | prompt de sistema                                                                                                |
| temperature, max_tokens, thinking, max_messages                                             |                                                                                                                  |
| multi_message_response                                                                      | padrão true (força a tool `respond`); **com Claude 5.5 deve ser `false`**, senão cada turno toma um 400 e repete |
| response_delay_seconds, welcome_message, description, role, send_inline_files_up_to_size_mb |                                                                                                                  |
| tools                                                                                       | lista de `ToolConfig` (abaixo)                                                                                   |

**A chave do provedor não fica em `extra`** (constraint
`agents_no_secrets_in_extra`): vai em `vault.api_key`. Sem chave própria, o
agent-client usa `ANTHROPIC_API_KEY` do ambiente e cobra créditos de IA da org
(seção 7).

Com `api_url: "anthropic"` o agent-client usa o **SDK da OpenAI contra o
endpoint compatível da Anthropic** (`https://api.anthropic.com/v1`), não o SDK
da Anthropic. Envia os headers `organization-id`, `organization-address`,
`conversation-id`, `agent-id` e `contact-address` em toda requisição.

Tools nativas (`provider: "local"`):

- `function`: `calculator` (mathjs) e afins, sem config.
- `mcp`: `{label, config: {url, headers?, allowed_tools?}}`. Cliente MCP
  Streamable HTTP (com fallback SSE). **Envia os mesmos headers de contexto**
  (`organization-id`, `conversation-id`, `contact-address`…) mais os `headers`
  do vault do agente em `vault.tools.<label>.headers`. Servidor inacessível não
  derruba o agente: ele responde sem aquelas tools e grava um `log` de warning.
- `sql`: cliente SQL para bancos externos (`config` com conexão; senha no
  vault).
- `http`: cliente HTTP com `url`, `methods` e `headers` (headers no vault).

## 4. Webhooks de saída

Assinatura por org de eventos de tabela (`insert`/`update` nas 5 tabelas do
enum). Entrega pelo `webhook-deliverer` via cron: POST
`{id, entity, action, data}`, `Authorization: Bearer <token>` se houver,
assinatura Standard Webhooks (`webhook-signature`), retry por 12 h com o mesmo
`id`. Não existe evento customizado (ex.: "handoff"): só mudanças nessas
tabelas.

## 5. Servidor MCP do OpenBSP (`supabase/functions/mcp`)

Servidor MCP Streamable HTTP, stateless, que expõe **o próprio OpenBSP** (inbox,
responder, métricas, API) para Claude/ChatGPT/Cursor. Autenticação: OAuth do
Supabase Auth (pessoas) ou **API key da org no header `api-key`** (servidores).
Não tem relação com as tools de dados do cliente; o padrão de autenticação por
API key é o que o `vivaz-tools-mcp` deve copiar.

## 6. Segredos (Vault)

Padrão do OpenBSP: a tabela tem `vault` jsonb; o trigger `store_vault` grava os
valores num segredo do Supabase Vault (um por linha, `vault_id`) e deixa `true`
no lugar. Quem pode lê-los seleciona `decrypted_vault`
(`select=*,decrypted_vault`): service role sempre, owners/admins conforme a
tabela. Segredos globais (`edge_functions_url`, `edge_functions_token`) estão em
`vault.secrets` por nome.

## 7. Billing (importa para produção)

- Cada org nova ganha assinatura no plano padrão. Se as tabelas de billing do
  projeto estiverem vazias, `check_limit` não limita nada; o `seed.sql` local
  traz planos com limite (free: 5.000 mensagens/ciclo, 3 números).
- **LLM sem chave própria no vault do agente**: o agent-client exige uma linha
  em `billing.costs` para `anthropic/<model>` e saldo de `ai_credits`, senão
  recusa. Com `vault.api_key` no agente, não é cobrado nem bloqueado.
- Um cron diário (`delete-inactive-organizations`) apaga orgs sem número
  conectado, sem login de membro e sem plano pago por 90 dias.

## 8. Ambiente local (como foi testado)

`npx supabase start` sobe o stack e aplica todas as migrations sem erro
(Postgres, Auth, REST, Storage, Realtime, Edge Runtime). Neste ambiente de nuvem
foi preciso puxar as imagens do Docker Hub
(`SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io`).

`supabase functions serve` sobe, mas as funções não inicializam aqui porque o
import map baixa módulos de `esm.sh`, que a rede deste ambiente bloqueia. Na
máquina do Diego ou no projeto Supabase isso não acontece.

## 9. Divergências entre o pedido e o OpenBSP

| #  | O pedido assume                                            | O OpenBSP faz                                                                                                                    | Impacto                                                                                                                             |
| -- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 1  | PRD em `docs/PRD.md`                                       | estava na raiz                                                                                                                   | movido para `docs/PRD.md`                                                                                                           |
| 2  | `AgentExtra.api_key`; protocolos `chat-completions`        | chave em `agents.vault.api_key`; valores `chat_completions`/`responses`                                                          | só nomenclatura                                                                                                                     |
| 3  | Opção A usa Claude "nativo"                                | o agent-client usa o SDK da OpenAI contra o endpoint compatível da Anthropic; já faz loop de até 10 rodadas de tool              | A é viável; exige `multi_message_response: false`                                                                                   |
| 4  | Allowlist checada "antes de chamar o agente"               | não há gancho: o agent-client responde a qualquer contato com o agente de IA da org                                              | na A, só dá para negar tools no MCP, e quem responde ao não autorizado é o Claude; resposta fixa sem LLM exige B ou mudar o OpenBSP |
| 5  | Handoff pausa via `conversations_agents`                   | essa tabela controla visibilidade; não existe pausa por conversa                                                                 | na A, exige mudar o agent-client; na B, uma flag Vivaz basta                                                                        |
| 6  | "Consultando..." após 8 s                                  | o agent-client só grava a resposta final (e mantém "digitando")                                                                  | na A, não dá sem mudar o OpenBSP; na B, o vivaz-agent pode inserir o aviso                                                          |
| 7  | Deduplicar pelo ID da mensagem                             | já existe: upsert em `(organization_id, external_id)`                                                                            | nada a construir                                                                                                                    |
| 8  | `extra` do número com "referência ao token no Vault"       | `extra` recusa tokens; o token vai em `organizations_addresses.vault.access_token`, ou no `META_SYSTEM_USER_ACCESS_TOKEN` global | o onboard usa o `vault` do OpenBSP                                                                                                  |
| 9  | Migrations escritas em `supabase/migrations/*_vivaz_*.sql` | o repo gera migrations com `db diff` a partir de `supabase/schemas/`                                                             | proposta: arquivos novos em `supabase/schemas/07_vivaz/` (nenhum arquivo do OpenBSP alterado)                                       |
| 10 | `deno task onboard`                                        | não há tasks na raiz; `deno.json` da raiz é do OpenBSP                                                                           | proposta: `scripts/deno.json` com as tasks                                                                                          |
| 11 | Webhook de handoff "para a Vivaz"                          | webhooks só emitem mudanças de 5 tabelas, máx. 3 por org                                                                         | o código Vivaz chama a URL direto                                                                                                   |
| 12 | B "implementa o protocolo do agent-client"                 | o agent-client chama a URL como API Chat Completions com timeout de 30 s e 2 retries                                             | o loop inteiro da B precisa caber em menos de 30 s, senão roda de novo                                                              |
| 13 | Logs de produção (CLAUDE.md)                               | o CLAUDE.md aponta para o projeto do upstream (`nheelwshzbgenpavwhcy`)                                                           | precisamos do projeto Supabase da Vivaz                                                                                             |
| 14 | Retenção configurável (LGPD) e áudio/imagem/PDF (RF-07)    | nativos: `organizations.extra.retention_days` e `media_preprocessing` (precisa de chave)                                         | só configurar                                                                                                                       |
