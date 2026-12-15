import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "cart-o-e2e-"));
const databasePath = path.join(temporaryDirectory, "test.db");
const result = spawnSync(process.execPath, ["node_modules/@playwright/test/cli.js", "test"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    DB_PATH: databasePath,
    SEED_DEMO_DATA: "true",
    NODE_ENV: "test"
  },
  stdio: "inherit"
});

fs.rmSync(temporaryDirectory, { recursive: true, force: true });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
