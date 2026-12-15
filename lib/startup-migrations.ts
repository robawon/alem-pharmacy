import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";

export async function runStartupMigrations() {
  if (
    process.env.NODE_ENV !== "production" ||
    process.env.NEXT_PHASE === "phase-production-build" ||
    !process.env.DATABASE_URL
  ) {
    return;
  }

  try {
    const scriptPath = [
      process.cwd(),
      "database",
      "deploy-migrations.mjs",
    ].join(path.sep);

    if (!fs.existsSync(scriptPath)) {
      console.warn("[startup] deploy-migrations.mjs not found; skipping.");
      return;
    }

    console.log("[startup] Running database preflight and migrations...");
    const result = spawnSync(process.execPath, [scriptPath], {
      stdio: "inherit",
      env: process.env,
    });

    if (result.error) {
      console.error(
        "[startup] Failed to run deploy-migrations.mjs:",
        result.error.message,
      );
    } else if (result.status !== 0) {
      console.error(
        `[startup] deploy-migrations.mjs exited with code ${result.status}`,
      );
    } else {
      console.log("[startup] Database preflight and migrations completed.");
    }
  } catch (error) {
    console.error(
      "[startup] Database migration check error:",
      error instanceof Error ? error.message : String(error),
    );
  }
}
