import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";

const pool = new Pool({
  connectionString:
    process.env["DATABASE_URL"] ||
    "postgresql://admin:password@127.0.0.1:5432/arika-db",
  max: 5,
});

export const adapter = new PrismaPg(pool);
export const prisma = new PrismaClient({ adapter });
