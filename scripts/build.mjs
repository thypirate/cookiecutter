import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = path.join(root, "dist");
const tsc = path.join(root, "node_modules/typescript/lib/tsc.js");
const files = [
  "manifest.json",
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "src/banner-db.js",
  "src/popup.html",
  "src/popup.css",
];

rmSync(dist, { recursive: true, force: true });

const result = spawnSync(process.execPath, [tsc, "-p", path.join(root, "tsconfig.json")], {
  cwd: root,
  stdio: "inherit",
});

if (result.error || result.status !== 0) {
  rmSync(dist, { recursive: true, force: true });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} else {
  try {
    for (const file of files) {
      const source = path.join(root, file);
      const destination = path.join(dist, file);
      mkdirSync(path.dirname(destination), { recursive: true });
      copyFileSync(source, destination);
    }
    cpSync(path.join(root, "src/icons"), path.join(dist, "src/icons"), {
      recursive: true,
    });
  } catch (error) {
    rmSync(dist, { recursive: true, force: true });
    throw error;
  }
}
