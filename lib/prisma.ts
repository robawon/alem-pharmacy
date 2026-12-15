
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function createMockPrisma(): PrismaClient {
  console.warn(
    "[AI Studio] DATABASE_URL not configured — using in-memory Prisma mock",
  );
  const noOpModel = {
    findMany: async () => [],
    findFirst: async () => null,
    findUnique: async () => null,
    count: async () => 0,
    create: async (d: { data?: unknown }) => d?.data ?? {},
    update: async (d: { data?: unknown }) => d?.data ?? {},
    upsert: async (d: { create?: unknown }) => d?.create ?? {},
    delete: async () => ({}),
    deleteMany: async () => ({ count: 0 }),
    updateMany: async () => ({ count: 0 }),
  };
  return new Proxy({} as PrismaClient, {
    get: (_target, prop) => {
      if (prop === "$queryRaw" || prop === "$executeRaw") {
        return async () => [];
      }
      if (prop === "$transaction") {
        return async (fn: unknown) =>
          typeof fn === "function" ? fn(createMockPrisma()) : [];
      }
      if (prop === "$connect" || prop === "$disconnect") {
        return async () => {};
      }
      return noOpModel;
    },
  });
}

function resolveCaCert(): string | undefined {
  const raw = process.env.DATABASE_CA_CERT?.trim();
  if (!raw) return undefined;
  if (raw.includes("-----BEGIN CERTIFICATE-----")) {
    return raw.replace(/\\n/g, "\n");
  }
  try {
    const decoded = Buffer.from(raw, "base64").toString("utf8");
    if (decoded.includes("-----BEGIN CERTIFICATE-----")) {
      return decoded;
    }
  } catch {
    // Ignore invalid base64
  }
  return raw;
}

function stripSslModeForCustomCa(connectionString: string): string {
  try {
    const parsed = new URL(connectionString);
    parsed.searchParams.delete("sslmode");
    parsed.searchParams.delete("sslrootcert");
    return parsed.toString();
  } catch {
    return connectionString;
  }
}

function createPrismaClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    return createMockPrisma();
  }
  try {
    const ca = resolveCaCert();
    const effectiveConnectionString = ca
      ? stripSslModeForCustomCa(connectionString)
      : connectionString;
    const adapter = new PrismaPg({
      connectionString: effectiveConnectionString,
      connectionTimeoutMillis: 5000,
      ...(ca ? { ssl: { ca, rejectUnauthorized: true } } : {}),
    });
    return new PrismaClient({ adapter });
  } catch (error) {
    console.warn("[AI Studio] Failed to initialize PrismaClient — using mock", error);
    return createMockPrisma();
  }
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
