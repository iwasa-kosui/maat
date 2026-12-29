"use strict";

const { spawnSync } = require("node:child_process");
const path = require("node:path");

const binary = path.join(__dirname, "bin", `${process.platform}-${process.arch}`, "maat-content-mapper");
const result = spawnSync(binary, { stdio: "inherit" });
if (result.error) {
  process.stderr.write(`maat-content-mapper: cannot run ${binary}: ${result.error.message}\n`);
}
process.exit(result.status ?? 1);
