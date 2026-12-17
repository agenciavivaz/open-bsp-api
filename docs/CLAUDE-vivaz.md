# CLAUDE.md da Vivaz

Regras para qualquer sessão que trabalhe na camada Vivaz deste fork do OpenBSP.
O PRD está em `docs/PRD.md` e o mapa do OpenBSP em `docs/openbsp-map.md`.

## Não alterar o OpenBSP

O fork precisa continuar recebendo merge do upstream. Código da Vivaz só em:

- `supabase/functions/vivaz-*` (Edge Functions em Deno/TypeScript)
- `supabase/schemas/07_vivaz/` (schema declarativo das tabelas `vivaz_*`)
- `supabase/migrations/<timestamp>_vivaz_*.sql` (geradas com
  `npx supabase db diff --use-migra -f vivaz_<nome>`)
- `scripts/` (CLI em Deno, tasks em `scripts/deno.json`)
- `clients/` (um YAML por cliente, sem segredos)
- `docs/`

Precisa mexer em arquivo do OpenBSP? Pare, explique o motivo ao Diego e espere o
OK. Exceção já aprovada: a linha que referencia este arquivo no `CLAUDE.md`
raiz.

## Segurança

- Segredos só no Supabase Vault. Nunca em YAML, `.env` commitado, log ou
  mensagem de commit. Nomes padronizados: `vivaz/<slug>/<tool_type>`.
- Multi-tenant de verdade: toda tabela `vivaz_*` tem `organization_id` (FK para
  `organizations.id`), RLS e índice em `organization_id`. Nenhuma tool lê
  credenciais ou dados de outra organização. O `organization_id` vem de
  credencial autenticada, nunca do texto do usuário.
- `vivaz_tool_runs` guarda resumo da saída, nunca o dado bruto completo.

## Forma de trabalhar

- Por fases (ver PRD). Não começar a fase seguinte sem aprovação do Diego. No
  fim de cada fase: o que mudou, como testar e resultado dos testes.
- Perguntar quando houver ambiguidade real. Não inventar campos, endpoints ou
  comportamentos do OpenBSP: ler o código.
- Português nos textos para o usuário final e na documentação; código e
  identificadores em inglês, exceto o prefixo `vivaz_`.
- Rodar os checks de CI do `CLAUDE.md` raiz antes de dar push.
