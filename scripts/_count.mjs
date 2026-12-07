import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";
neonConfig.webSocketConstructor = ws;
const pool = new Pool({ connectionString: process.env.DATABASE_URL_UNPOOLED });
const q = async (s) => (await pool.query(s)).rows;
const cols = (await q(`SELECT column_name FROM information_schema.columns WHERE table_name='SupplierListing'`)).map((r) => r.column_name);
console.log("listing cols:", cols.join(","));
console.log(JSON.stringify(await q(`SELECT left(p.title,40) t, p.published, p."complianceStatus", p."complianceReasons" FROM "SupplierListing" l JOIN "Supplier" s ON s.id=l."supplierId" JOIN "Product" p ON p.id=l."productId" WHERE s.code='cj' LIMIT 5`)).slice(0, 1500));
await pool.end();
