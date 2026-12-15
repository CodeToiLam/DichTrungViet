#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(import.meta.dirname, "..");
const loadedMod = require(path.join(rootDir, "VietLensExtension", "vietphrase-engine.js"));
const vpMod =
  loadedMod && typeof loadedMod.toSimplifiedChinese === "function"
    ? loadedMod
    : globalThis.VietLensVietPhrase;
const { toSimplifiedChinese, isHanziCode } = vpMod;

const inputPath = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(rootDir, "thuanviet.txt");
const outputPath = process.argv[3]
  ? path.resolve(process.argv[3])
  : path.join(rootDir, "VietLensExtension", "dict", "thuanviet_override.tsv.gz");

function countHanzi(str) {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    if (isHanziCode(str.charCodeAt(i))) count++;
  }
  return count;
}

/**
 * Keep entries with >= 2 Hanzi characters OR clear mixed compounds (e.g. DOU音币, 7天无理由, UP主),
 * or explicitly curated safe 1-char everyday Thuần Việt pronouns/verbs/adjectives in thuanviet_core_everyday.txt / thuanviet.txt.
 */
function isSafeThuanVietKey(key, allowSingleChar = false) {
  if (!key) return false;
  if (key.length === 1) {
    return allowSingleChar && isHanziCode(key.charCodeAt(0));
  }
  const hanziCount = countHanzi(key);
  if (hanziCount >= 2) return true;
  if (hanziCount >= 1 && /[A-Za-z0-9]/.test(key) && key.length >= 2) return true;
  return false;
}

const cvdictPath = path.join(rootDir, "scripts", "cvdict_thuanviet_extracted.txt");
const expandedPath = path.join(rootDir, "scripts", "danbooru_acgn_expanded.txt");
const coreEverydayPath = path.join(rootDir, "scripts", "thuanviet_core_everyday.txt");
const map = new Map();
let skipped = 0;

function ingestKeyValueFile(filePath, { allowSingleChar = false } = {}) {
  if (!fs.existsSync(filePath)) return;
  const raw = fs.readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) {
      skipped++;
      continue;
    }
    const rawKey = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();
    if (!rawKey || !val) {
      skipped++;
      continue;
    }
    const simpKey = toSimplifiedChinese(rawKey);
    if (!isSafeThuanVietKey(simpKey, allowSingleChar)) {
      skipped++;
      continue;
    }
    map.set(simpKey, val);
  }
}

ingestKeyValueFile(cvdictPath, { allowSingleChar: false });
ingestKeyValueFile(expandedPath, { allowSingleChar: false });
ingestKeyValueFile(coreEverydayPath, { allowSingleChar: true });
ingestKeyValueFile(inputPath, { allowSingleChar: true });

const tsvLines = [];
for (const [k, v] of map.entries()) {
  tsvLines.push(`${k}\t${v}`);
}
const tsv = tsvLines.join("\n") + "\n";
const gz = zlib.gzipSync(Buffer.from(tsv, "utf8"), { level: 9 });

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, gz);

console.log(
  `Built ${path.relative(rootDir, outputPath)}: ${map.size} entries (${gz.length} bytes gz, ${skipped} skipped) from ${path.relative(rootDir, inputPath)}`
);
