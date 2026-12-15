import { spawn } from "child_process";
import fs from "fs";
import path from "path";

const globalForStartup = globalThis as unknown as {
  __alemStartupMigrationsStarted?: boolean;
};

export async function runStartupMigrations() {
  if (
    globalForStartup.__alemStartupMigrationsStarted ||
    process.env.NODE_ENV !== "production" ||
    process.env.NEXT_PHASE === "phase-production-build" ||
    !process.env.DATABASE_URL
  ) {
    return;
  }
  globalForStartup.__alemStartupMigrationsStarted = true;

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
    const child = spawn(process.execPath, [scriptPath], {
      stdio: "inherit",
      env: process.env,
    });

    const killTimer = setTimeout(() => {
      console.error("[startup] deploy-migrations.mjs timed out after 60s.");
      child.kill("SIGTERM");
    }, 60000);

    child.on("error", (err) => {
      clearTimeout(killTimer);
      console.error("[startup] Failed to run deploy-migrations.mjs:", err.message);
    });

    child.on("exit", (code) => {
      clearTimeout(killTimer);
      if (code === 0) {
        console.log("[startup] Database preflight and migrations completed.");
      } else {
        console.error(`[startup] deploy-migrations.mjs exited with code ${code}`);
      }
    });
  } catch (error) {
    console.error(
      "[startup] Database migration check error:",
      error instanceof Error ? error.message : String(error),
    );
  }
}
