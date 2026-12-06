#!/usr/bin/env node
/**
 * Downloads a static FFmpeg + FFprobe for the platform this runs on into
 * packages/engine/resources/ffmpeg/, verifying each download against the
 * publisher's SHA-256 checksums. The installer then ships them in
 * resources/engine/ffmpeg/ (see apps/desktop electron-builder config).
 *
 *   Windows x64/arm64, Linux x64/arm64 : BtbN/FFmpeg-Builds (GPL; NVENC/NVDEC, QSV, AMF, VAAPI, Vulkan)
 *   macOS arm64/x64                    : ffmpeg.martin-riedl.de static release builds (VideoToolbox)
 *
 * Usage: node scripts/fetch-resources.mjs [--force] [--platform=win32|darwin|linux] [--arch=x64|arm64]
 * Set APEX_FFMPEG_DIR to copy binaries from a local folder instead of downloading.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, "../resources/ffmpeg");
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/, "").split("="); return [k, v ?? true]; }));
const platform = args.platform ?? process.platform;
const arch = args.arch ?? process.arch;
const exe = platform === "win32" ? ".exe" : "";
const BTBN = "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest";
/** Newest stable branch first; master is the last resort. */
const BTBN_VERSIONS = ["n9.0", "n8.1", "master"];

const log = (...m) => console.log("[fetch-resources]", ...m);
const fail = (m) => { console.error(`[fetch-resources] ERROR: ${m}`); process.exit(1); };

async function get(url) {
  const res = await fetch(url, { redirect: "follow", headers: { "User-Agent": "apex-edit-fetch-resources" } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res;
}

async function download(url, dest) {
  const res = await get(url);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
  return { finalUrl: res.url, sha256: createHash("sha256").update(buf).digest("hex"), bytes: buf.length };
}

function extract(archive, into) {
  fs.mkdirSync(into, { recursive: true });
  // bsdtar (Windows 10+, macOS) reads zip; GNU tar (Linux) reads tar.xz. unzip as a fallback for zips on Linux.
  let r = spawnSync("tar", ["-xf", archive, "-C", into], { stdio: "inherit" });
  if (r.status !== 0 && archive.endsWith(".zip")) r = spawnSync("unzip", ["-o", "-q", archive, "-d", into], { stdio: "inherit" });
  if (r.status !== 0) fail(`could not extract ${path.basename(archive)}`);
}

function findFile(dir, name) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const hit = findFile(p, name); if (hit) return hit; }
    else if (e.name === name) return p;
  }
  return null;
}

function install(srcDir) {
  fs.mkdirSync(outDir, { recursive: true });
  for (const tool of ["ffmpeg", "ffprobe"]) {
    const src = findFile(srcDir, tool + exe);
    if (!src) fail(`${tool}${exe} not found in the download`);
    const dst = path.join(outDir, tool + exe);
    fs.copyFileSync(src, dst);
    if (!exe) fs.chmodSync(dst, 0o755);
  }
}

async function fetchBtbn(tmp) {
  const target = platform === "win32" ? (arch === "arm64" ? "winarm64" : "win64") : arch === "arm64" ? "linuxarm64" : "linux64";
  const ext = platform === "win32" ? "zip" : "tar.xz";
  const sums = await (await get(`${BTBN}/checksums.sha256`)).text();
  const table = new Map(sums.split("\n").map((l) => l.trim().split(/\s+/)).filter((p) => p.length === 2).map(([h, f]) => [f.replace(/^\*/, ""), h.toLowerCase()]));
  for (const v of BTBN_VERSIONS) {
    const name = v === "master" ? `ffmpeg-master-latest-${target}-gpl.${ext}` : `ffmpeg-${v}-latest-${target}-gpl-${v.slice(1)}.${ext}`;
    const want = table.get(name);
    if (!want) continue;
    log(`downloading ${name}`);
    const file = path.join(tmp, name);
    const got = await download(`${BTBN}/${name}`, file);
    if (got.sha256 !== want) fail(`checksum mismatch for ${name}: expected ${want}, got ${got.sha256}`);
    log(`checksum ok (${(got.bytes / 1e6).toFixed(1)} MB)`);
    extract(file, path.join(tmp, "x"));
    install(path.join(tmp, "x"));
    return `BtbN ${name}`;
  }
  fail(`no BtbN build found for ${target} (tried ${BTBN_VERSIONS.join(", ")})`);
}

async function fetchMac(tmp) {
  const a = arch === "arm64" ? "arm64" : "amd64";
  const x = path.join(tmp, "x");
  let version = "";
  for (const tool of ["ffmpeg", "ffprobe"]) {
    const file = path.join(tmp, `${tool}.zip`);
    const got = await download(`https://ffmpeg.martin-riedl.de/redirect/latest/macos/${a}/release/${tool}.zip`, file);
    // The redirect resolves to .../download/macos/<arch>/<id>_<version>/<tool>.zip; its checksum sits next to it.
    const sumText = await (await get(`${got.finalUrl}.sha256`)).text();
    const want = sumText.trim().split(/\s+/)[0]?.toLowerCase();
    if (!want || got.sha256 !== want) fail(`checksum mismatch for ${tool}.zip: expected ${want}, got ${got.sha256}`);
    version = /\/\d+_([^/]+)\//.exec(got.finalUrl)?.[1] ?? version;
    log(`${tool}.zip checksum ok (${(got.bytes / 1e6).toFixed(1)} MB)`);
    extract(file, x);
  }
  install(x);
  return `martin-riedl.de macOS ${a} ${version}`;
}

async function main() {
  const marker = path.join(outDir, "SOURCE.txt");
  if (!args.force && fs.existsSync(path.join(outDir, "ffmpeg" + exe)) && fs.existsSync(path.join(outDir, "ffprobe" + exe))) {
    log(`already present in ${outDir} (use --force to re-download)`);
    return;
  }
  if (process.env.APEX_FFMPEG_DIR) {
    install(process.env.APEX_FFMPEG_DIR);
    fs.writeFileSync(marker, `Copied from ${process.env.APEX_FFMPEG_DIR}\n`);
    log("copied local FFmpeg");
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "apex-ffmpeg-"));
  try {
    const source = platform === "darwin" ? await fetchMac(tmp) : platform === "win32" || platform === "linux" ? await fetchBtbn(tmp) : fail(`unsupported platform ${platform}`);
    fs.writeFileSync(marker, `${source}\nFetched ${new Date().toISOString()} for ${platform}-${arch}.\nFFmpeg is licensed under the GPL; source: https://ffmpeg.org/download.html\n`);
    // Sanity check: the binary runs (only when it matches this machine).
    if (platform === process.platform && arch === process.arch) {
      const r = spawnSync(path.join(outDir, "ffmpeg" + exe), ["-hide_banner", "-version"], { encoding: "utf8" });
      if (r.status !== 0) fail(`downloaded ffmpeg does not run: ${r.stderr || r.error}`);
      log(r.stdout.split("\n")[0]);
    }
    log(`installed into ${outDir} (${source})`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
