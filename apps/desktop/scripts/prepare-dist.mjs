// Make sure the engine resources folder exists (electron-builder copies it into the installer).
import fs from "node:fs";
import path from "node:path";
import { repoRoot } from "./engine-resolve.mjs";
const dir = path.join(repoRoot, "packages/engine/resources");
fs.mkdirSync(dir, { recursive: true });
const readme = path.join(dir, "README.txt");
if (!fs.existsSync(readme)) fs.writeFileSync(readme, "Native engine resources (FFmpeg etc.) are downloaded here by `npm run fetch-resources -w @apex/engine`.\n");
console.log("[prepare-dist] engine resources:", fs.readdirSync(dir).join(", "));
