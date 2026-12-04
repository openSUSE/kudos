import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const schemaPath = path.join(repoRoot, "backend", "prisma", "schema.prisma");
const prismaCli = path.join(repoRoot, "node_modules", "prisma", "build", "index.js");

export async function withTemporaryDatabase(callback) {
  // SQLite resolves relative URLs from the Prisma schema directory. Keep this
  // disposable test database there so Prisma's Windows schema engine handles
  // the path consistently, and remove the whole uniquely named directory.
  const prismaDirectory = path.join(repoRoot, "backend", "prisma");
  const directory = await mkdtemp(path.join(prismaDirectory, ".alias-test-"));
  const folderName = path.basename(directory);
  const databaseUrl = `file:./${folderName}/test.db`;
  const env = { ...process.env, DATABASE_URL: databaseUrl };

  try {
    // On Windows, Prisma's SQLite schema engine returns an empty "Schema
    // engine error" when db push is asked to create a new file in a nested
    // directory. Pre-create an empty SQLite file; db push then initializes it.
    await writeFile(path.join(directory, "test.db"), new Uint8Array());
    const pushSchema = () => execFileSync(
      process.execPath,
      [prismaCli, "db", "push", "--schema", schemaPath, "--skip-generate"],
      {
        cwd: repoRoot,
        env,
        stdio: "pipe",
      }
    );
    pushSchema();
    const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    try {
      await callback(prisma, pushSchema);
    } finally {
      await prisma.$disconnect();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
