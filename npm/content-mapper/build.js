"use strict";

const { spawnSync } = require("node:child_process");
const path = require("node:path");

const host = `${process.platform}-${process.arch}`;
if (host !== "darwin-arm64" && host !== "linux-x64") {
  process.stderr.write(`maat-content-mapper: unsupported platform ${host}\n`);
  process.exit(1);
}
const out = path.join(__dirname, "bin", host, "maat-content-mapper");
const result = spawnSync("blood", ["build", "maat.mapper.main", "-o", out], {
  cwd: path.join(__dirname, "../.."),
  stdio: "inherit",
});
if (result.error) {
  process.stderr.write(`maat-content-mapper: cannot run blood: ${result.error.message}\n`);
}
process.exit(result.status ?? 1);
