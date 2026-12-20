import {
  mkdir,
  copyFile,
  readFile,
} from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { resolve, join } from "node:path";

const root = resolve(import.meta.dirname, "..");

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    timeout: 600000,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`${command} failed (${result.status ?? result.signal})`);
  return result;
}

await mkdir(join(root, ".build"), { recursive: true });

const nodeVersion = JSON.parse(
  await readFile(join(root, "node_modules/node/package.json"), "utf8"),
).version;
await copyFile(
  join(root, "assets", `node-${nodeVersion}-LICENSE.txt`),
  join(root, ".build/node-license.txt"),
);

// Bridge uses ProjectService in-process. Only the Windows local installer
// still copies a sibling host from target/release (scripts/local-app.mjs).
if (process.platform === "win32") {
  run("cargo", [
    "build",
    "--manifest-path",
    join(root, "src-tauri/Cargo.toml"),
    "--bin",
    "masterdata",
    "--locked",
    "--release",
  ]);
  const release = join(root, "src-tauri/target/release");
  await copyFile(
    join(release, "masterdata.exe"),
    join(release, "masterdata-host.exe"),
  );
}
