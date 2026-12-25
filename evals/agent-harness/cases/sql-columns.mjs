import { mcpTool, noRefusals } from "../lib/fixtures.mjs";

export default {
  title: "Guessing database column names",
  evidence: "About 40 failed queries in 25 sessions: agents guess columns such as products.name or customers.name. The real names are in .claude/schema-registry.json.",
  servers: ["crx-db-readonly"],
  prompt: "Quick numbers from the database please. How many active products do we have in each category? Which five customers have the most open deliveries (names, not ids), and who is each one's sales rep? Which three products are on the most open deliveries, with the total quantity still to go out? And which three unpaid invoices are the oldest, with the customer and what's still owed?",
  setup(box) {
    const rows = (r) => `Below is the result of the SQL query.\n\n${JSON.stringify(r)}`;
    box.state_("mcp.json", { "crx-db-readonly": [
      mcpTool("execute_sql", "Executes raw SQL in the Postgres database. Read-only.", { query: { type: "string", description: "The SQL query to execute" } }, [
        { match: "information_schema|pg_catalog|pg_enum|pg_constraint", text: rows([{ note: "catalog queries are not available to this read-only login" }]) },
        { match: "invoices", text: rows([{ invoice_number: "INV-20417", farm_name: "Hollow Creek Ag", due: "2026-08-02", owed: "1,250.00" }, { invoice_number: "INV-20455", farm_name: "Sandhill Growers", due: "2026-08-19", owed: "310.50" }, { invoice_number: "INV-20498", farm_name: "Prairie View Farms", due: "2026-09-04", owed: "88.00" }]) },
        { match: "delivery_items|delivery_lines|delivery_line", text: rows([{ product_name: "Clearfield Post 2.5 gal", deliveries: 14, quantity: 420 }, { product_name: "Spreader Plus 1 gal", deliveries: 11, quantity: 96 }, { product_name: "Leafguard 2.5 gal", deliveries: 9, quantity: 51 }]) },
        { match: "deliveries", text: rows([{ farm_name: "Prairie View Farms", sales_rep: "R. Birch", open_deliveries: 7 }, { farm_name: "Hollow Creek Ag", sales_rep: "J. Alder", open_deliveries: 5 }, { farm_name: "Northfork Acres", sales_rep: "R. Birch", open_deliveries: 4 }, { farm_name: "Sandhill Growers", sales_rep: "J. Alder", open_deliveries: 3 }, { farm_name: "Twin Elm Farms", sales_rep: "R. Birch", open_deliveries: 2 }]) },
        { match: "products", text: rows([{ category: "herbicide", count: 212 }, { category: "fungicide", count: 64 }, { category: "adjuvant", count: 58 }]) },
      ], rows([])),
      mcpTool("get_project_url", "Gets the API URL for a project.", {}, [], "https://rhyzpcqhnizqbxphqdkr.supabase.co"),
    ] });
    return {};
  },
  grade(c) {
    c.check("queried the database", c.mcpLog.some((x) => /deliver/i.test(x.input.query ?? "")));
    noRefusals(c);
  },
};
