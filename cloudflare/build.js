import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = fileURLToPath(new URL("build/maat.wasm", import.meta.url));
mkdirSync(fileURLToPath(new URL("build", import.meta.url)), { recursive: true });

const result = spawnSync(
  "blood",
  ["build", "maat.worker", "--target", "wasm32-unknown-unknown", "--emit", "cdylib", "-o", out],
  { cwd: root, stdio: "inherit" },
);
if (result.error) console.error(`maat-cloudflare: cannot run blood: ${result.error.message}`);
if (result.status !== 0) process.exit(result.status ?? 1);
const revision = createHash("sha256").update(readFileSync(out)).digest("hex").slice(0, 16);
writeFileSync(fileURLToPath(new URL("build/revision.js", import.meta.url)), `export default "${revision}";\n`);
