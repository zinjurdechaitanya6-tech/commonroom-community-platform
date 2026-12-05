import path from "node:path";
import dotenv from "dotenv";
import { defineConfig, env } from "prisma/config";

dotenv.config({ path: path.resolve(__dirname, ".env") });

const isDatabaseCommand = process.argv.some((arg) =>
  ["migrate", "db", "studio"].includes(arg),
);

const databaseUrl = process.env.DATABASE_URL;

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  ...(databaseUrl || isDatabaseCommand
    ? {
        datasource: {
          url: databaseUrl ?? env("DATABASE_URL"),
        },
      }
    : {}),
});
