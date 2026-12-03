import { config } from "dotenv";
import { defineConfig } from "drizzle-kit";
import { MISSING_DB_MESSAGE, poolConnection, resolveMigrationUrl } from "./src/db/url";

config({ path: ".env.local" });
config();

const raw = resolveMigrationUrl();
if (!raw) throw new Error(MISSING_DB_MESSAGE);
// Same TLS rule as the app: sslmode=verify-full whenever the URL asks for TLS (D-023).
const url = poolConnection(raw).connectionString;

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: { url },
});
