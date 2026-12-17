# 0001: Como o Claude roda o agente

- Data: 17/12/2026
- Status: aceita em 17/12/2026: A+ (agente nativo com proxy `vivaz-agent`)

## Contexto

O PRD propõe duas opções:

- **A, agente nativo do OpenBSP:** o `agent-client` com `api_url: anthropic` e o
  cliente MCP nativo apontando para as tools da Vivaz.
- **B, endpoint próprio:** uma Edge Function `vivaz-agent` que fala o protocolo
  que o `agent-client` espera e roda o loop de tools com o SDK da Anthropic.

Critério combinado: se a A acertar 3 perguntas que exigem 2 ou mais tools em
sequência, fica a A. Senão, B.

## Teste

Ambiente: projeto `Agentes_vivaz` (produção), organização de teste
`Vivaz Teste Fase 0`, agente nativo com `protocol: chat_completions`,
`api_url: anthropic`, `model: claude-sonnet-5-5`,
`multi_message_response: false`. Tools: o servidor MCP de teste `vivaz-test-mcp`
(dados fictícios), autenticado pela API key da organização. As mensagens foram
inseridas direto em `messages`, como o `whatsapp-webhook` faz, porque ainda não
há número da Meta.

| # | Pergunta                                                                     | Tools chamadas                                              | Resposta                                                             | Tempo |
| - | ---------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------- | ----- |
| 1 | Quem vendeu mais ontem e quanto falta pra essa pessoa bater a meta do mês?   | `sales_by_seller` → `seller_monthly_goal`                   | Bruno Lima, R$ 23.150; falta R$ 28.700 da meta de R$ 280.000. Certo. | 7,6 s |
| 2 | Qual o telefone do cliente do maior pedido de hoje?                          | `orders_of_day` → `customer`                                | P-1042, R$ 12.890, Mercado Bom Preço, +55 11 97777-1234. Certo.      | 6,6 s |
| 3 | O estoque do produto mais vendido da semana cobre os pedidos em aberto dele? | `top_products` → `stock` + `open_order_items` (em paralelo) | Não: 380 em estoque contra 420 em aberto, faltam 40. Certo.          | 8,6 s |

Resultado: **a A passou nas 3**, com datas certas (ontem = 16/12, semana a
partir de 14/12), respostas formatadas para WhatsApp e sem dado inventado.

## O que a A não cobre sem alterar o OpenBSP

1. **Allowlist:** o `agent-client` responde a qualquer contato. Não há como
   mandar uma resposta fixa sem chamar o Claude.
2. **Handoff:** não existe pausa por conversa (`conversations_agents` controla
   visibilidade, não pausa).
3. **"Consultando..." após 8 s:** o `agent-client` só grava a resposta final.
4. **Data atual:** o prompt é estático. No teste, a data foi escrita à mão nas
   instruções.
5. **Uso de tokens:** o `agent-client` não gravou consumo no `billing.ledger`
   neste teste, então não há base para `vivaz_usage`.

## Proposta: A com um proxy Vivaz na frente do Claude (A+)

Usar a A como está (loop de tools e cliente MCP do OpenBSP, já testados) e
apontar o `api_url` do agente para uma Edge Function `vivaz-agent` que fala Chat
Completions e repassa cada chamada ao Claude. Por chamada, o proxy:

- confere o remetente (header `contact-address`) em `vivaz_authorized_users`; se
  não estiver autorizado, devolve a mensagem padrão sem chamar o Claude;
- confere se a conversa está em handoff e, se estiver, devolve resposta vazia;
- monta o prompt: base Vivaz + data e hora atuais +
  `vivaz_clients.system_prompt`;
- escolhe o modelo de `vivaz_clients.model` (ou o padrão global);
- grava tokens em `vivaz_usage` e aplica o teto mensal;
- se já passou de 8 s desde a mensagem do usuário, grava o "consultando...".

Cada chamada é uma única rodada com o Claude, então o timeout de 30 s do
`agent-client` não pesa (diferente da B, que precisaria caber o loop inteiro em
30 s). Nada do OpenBSP é alterado.
