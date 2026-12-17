// Servidor MCP de teste da Fase 0 (decisão do runtime do agente, docs/decisions/0001).
// Serve dados fictícios de vendas para testar perguntas que exigem 2 ou mais
// chamadas de tool em sequência. Não lê nada do banco. Será removido quando o
// vivaz-tools-mcp da Fase 1 existir.
//
// Autenticação: API key da organização (tabela api_keys) no header `api-key`,
// guardada no vault do agente; o header `organization-id` que o agent-client
// envia tem de ser o da chave. É o mesmo desenho previsto para o
// vivaz-tools-mcp.
import { McpServer } from "npm:@modelcontextprotocol/sdk@1.25.3/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "npm:@modelcontextprotocol/sdk@1.25.3/server/webStandardStreamableHttp.js";
import { z } from "zod";

const SELLERS = [
  { seller_id: "v1", name: "Ana Souza" },
  { seller_id: "v2", name: "Bruno Lima" },
  { seller_id: "v3", name: "Carla Dias" },
];

const DAILY_SALES: Record<string, number> = { v1: 18400, v2: 23150, v3: 9900 };

const MONTHLY: Record<string, { goal: number; achieved: number }> = {
  v1: { goal: 300000, achieved: 214500 },
  v2: { goal: 280000, achieved: 251300 },
  v3: { goal: 200000, achieved: 121800 },
};

const ORDERS = [
  { order_id: "P-1041", customer_id: "c7", total: 4200, status: "aberto" },
  { order_id: "P-1042", customer_id: "c3", total: 12890, status: "aberto" },
  { order_id: "P-1043", customer_id: "c9", total: 7310, status: "faturado" },
];

const CUSTOMERS: Record<string, { name: string; phone: string; city: string }> =
  {
    c3: {
      name: "Mercado Bom Preço",
      phone: "+55 11 97777-1234",
      city: "Campinas",
    },
    c7: { name: "Padaria Central", phone: "+55 11 96666-4321", city: "Santos" },
    c9: {
      name: "Hotel Avenida",
      phone: "+55 11 95555-9876",
      city: "São Paulo",
    },
  };

const TOP_PRODUCTS = [
  { sku: "CAF-500", name: "Café torrado 500 g", units_sold: 640 },
  { sku: "ACU-1K", name: "Açúcar cristal 1 kg", units_sold: 410 },
];

const STOCK: Record<string, number> = { "CAF-500": 380, "ACU-1K": 900 };

const OPEN_ORDER_ITEMS: Record<string, { order_id: string; units: number }[]> =
  {
    "CAF-500": [
      { order_id: "P-1041", units: 120 },
      { order_id: "P-1042", units: 300 },
    ],
    "ACU-1K": [{ order_id: "P-1042", units: 150 }],
  };

const json = (data: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(data) }],
});

function createServer() {
  const server = new McpServer({ name: "vivaz-test-mcp", version: "0.1.0" });

  server.registerTool(
    "sales_by_seller",
    {
      description: "Total vendido por vendedor numa data (YYYY-MM-DD).",
      inputSchema: { date: z.string() },
    },
    ({ date }) =>
      json(
        SELLERS.map((s) => ({ ...s, date, total: DAILY_SALES[s.seller_id] })),
      ),
  );

  server.registerTool(
    "seller_monthly_goal",
    {
      description:
        "Meta e realizado de um vendedor no mês (YYYY-MM). Use o seller_id de sales_by_seller.",
      inputSchema: { seller_id: z.string(), month: z.string() },
    },
    ({ seller_id, month }) =>
      MONTHLY[seller_id]
        ? json({ seller_id, month, ...MONTHLY[seller_id] })
        : json({ error: `Vendedor ${seller_id} não encontrado` }),
  );

  server.registerTool("orders_of_day", {
    description:
      "Pedidos de uma data (YYYY-MM-DD) com customer_id e valor total.",
    inputSchema: { date: z.string() },
  }, ({ date }) => json(ORDERS.map((o) => ({ ...o, date }))));

  server.registerTool(
    "customer",
    {
      description: "Cadastro de um cliente pelo customer_id.",
      inputSchema: { customer_id: z.string() },
    },
    ({ customer_id }) =>
      CUSTOMERS[customer_id]
        ? json({ customer_id, ...CUSTOMERS[customer_id] })
        : json({ error: `Cliente ${customer_id} não encontrado` }),
  );

  server.registerTool("top_products", {
    description:
      "Produtos mais vendidos na semana que começa em week_start (YYYY-MM-DD).",
    inputSchema: { week_start: z.string() },
  }, () => json(TOP_PRODUCTS));

  server.registerTool("stock", {
    description: "Estoque disponível de um SKU.",
    inputSchema: { sku: z.string() },
  }, ({ sku }) => json({ sku, available: STOCK[sku] ?? 0 }));

  server.registerTool("open_order_items", {
    description: "Itens de um SKU em pedidos ainda não faturados.",
    inputSchema: { sku: z.string() },
  }, ({ sku }) => json({ sku, items: OPEN_ORDER_ITEMS[sku] ?? [] }));

  return server;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(
    new Uint8Array(digest),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}

// The organization of an API key, or null.
async function keyOrganization(key: string): Promise<string | null> {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return null;

  const res = await fetch(
    `${url}/rest/v1/api_keys?select=organization_id&key_hash=eq.${await sha256Hex(
      key,
    )}`,
    { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } },
  );
  if (!res.ok) return null;

  const rows = await res.json() as { organization_id: string }[];
  return rows[0]?.organization_id ?? null;
}

Deno.serve(async (req) => {
  const key = req.headers.get("api-key");
  const org = key ? await keyOrganization(key) : null;

  if (!org || req.headers.get("organization-id") !== org) {
    return new Response("Unauthorized", { status: 401 });
  }

  if (req.method !== "POST") {
    return new Response("Method not allowed", {
      status: 405,
      headers: { Allow: "POST" },
    });
  }

  const server = createServer();
  const transport = new WebStandardStreamableHTTPServerTransport();
  await server.connect(transport);
  return transport.handleRequest(req);
});
