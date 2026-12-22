#!/usr/bin/env node
/**
 * Build & enrich ALL VietLensExtension offline dictionaries from public open-source repos:
 *   - truyencuatui/VietPhrase (VietPhrase.txt UTF-16LE 679k, LuatNhan.txt UTF-16LE 7k)
 *   - duongden/script-vietphrase-translator (Vietphrase.txt 628k, Names.txt 187k, ChinesePhienAmWords.txt 17k)
 *   - ph0ngp/CVDICT (CVDICT.u8 122k)
 *   - phucbm/xue-hanzi (dictionary.json, kVietnamese.json, sinoViet-overrides.json)
 *   - undertheseanlp/dictionary (words.txt 79k) + vntk/dictionary (Viet74K.txt 74k)
 *   - yenthanh132/avdict-database-sqlite-converter (anhviet109K.txt — Hồ Ngọc Đức FVDP)
 *
 * Keeps repo assets ultra-clean & fast for browser extensions:
 *   - Simplified Chinese keys only
 *   - First meaning only when separated by `/` or `;`
 *   - Zero single-char proper names in names.tsv.gz
 *   - Routes misfiled lowercase slang from Names -> VietPhrase
 *   - Preserves existing curated overrides (thuanviet.txt, names_override, core everyday, Danbooru)
 *   - Deduplicates redundant entries identical to Hán-Việt (for len >= 4) to keep Trie fast & compact
 *
 * Usage:
 *   DICT_SOURCES_DIR=/tmp/dict_sources node scripts/build-all-dicts-from-repos.mjs
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(import.meta.dirname, "..");
const extDictDir = path.join(rootDir, "VietLensExtension", "dict");
const sourcesDir = process.env.DICT_SOURCES_DIR || "/tmp/dict_sources";

const loadedVp = require(path.join(rootDir, "VietLensExtension", "vietphrase-engine.js"));
const vpMod =
  loadedVp && typeof loadedVp.toSimplifiedChinese === "function"
    ? loadedVp
    : globalThis.VietLensVietPhrase;
const { toSimplifiedChinese, isHanziCode, takeFirstMeaning, toProperTitleCase } = vpMod;

const VI_SYLLABLE_RE =
  /^[a-zàáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]+$/;

function isPureHanzi(str) {
  if (!str) return false;
  for (let i = 0; i < str.length; i++) {
    if (!isHanziCode(str.charCodeAt(i))) return false;
  }
  return true;
}

function isCleanNameKey(str) {
  if (!str || str.length < 2 || str.length > 18) return false;
  let hanzi = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const c = str.charCodeAt(i);
    if (isHanziCode(c)) {
      hanzi++;
    } else if (ch !== "·" && ch !== "•" && ch !== " ") {
      return false;
    }
  }
  return hanzi >= 2;
}

function isMisfiledLowercasePhrase(value) {
  if (!value) return false;
  if (/^[a-z][A-Z]/.test(value)) return false; // iPhone, eSports, YouTube
  return /^[a-zàáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]/.test(value);
}

function cleanValue(raw) {
  if (!raw) return "";
  let s = String(raw).replace(/^\uFEFF/, "").trim();
  // Strip wrapping curly/smart quotes from duongden Vietphrase.txt
  if (
    (s.startsWith("‘") && s.endsWith("’")) ||
    (s.startsWith("“") && s.endsWith("”")) ||
    (s.startsWith("'") && s.endsWith("'") && s.length > 2)
  ) {
    s = s.slice(1, -1).trim();
  }
  s = takeFirstMeaning(s);
  s = s.replace(/\s+/g, " ").replace(/[\t\r\n]/g, " ").trim();
  if (!s || s === "()" || s === "[]" || s.length > 64) return "";
  // Drop corrupted / unparsed / HTML / CJK-leaked values
  if (/[\u0000-\u001f\ufffd]|<\/?[a-z]+>/i.test(s)) return "";
  return s;
}

function readTsvGz(filePath) {
  const map = new Map();
  if (!fs.existsSync(filePath)) return map;
  const raw = zlib.gunzipSync(fs.readFileSync(filePath)).toString("utf8");
  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    const k = line.slice(0, tab);
    const v = line.slice(tab + 1);
    if (k && v) map.set(k, v);
  }
  return map;
}

function writeTsvGz(filePath, map) {
  const lines = [];
  for (const [k, v] of map.entries()) {
    lines.push(`${k}\t${v}`);
  }
  const gz = zlib.gzipSync(Buffer.from(lines.join("\n") + "\n", "utf8"), { level: 9 });
  fs.writeFileSync(filePath, gz);
  return { count: map.size, bytes: gz.length };
}

function readTextAuto(filePath, encoding = "utf8") {
  if (!fs.existsSync(filePath)) return "";
  return fs.readFileSync(filePath, encoding).replace(/^\uFEFF/, "");
}

function loadProtectedKeys() {
  const protectedKeys = new Set();
  for (const rel of ["thuanviet.txt", "scripts/danbooru_acgn_expanded.txt"]) {
    const fp = path.join(rootDir, rel);
    if (!fs.existsSync(fp)) continue;
    for (const raw of fs.readFileSync(fp, "utf8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq > 0) protectedKeys.add(toSimplifiedChinese(line.slice(0, eq).trim()));
    }
  }
  const namesOv = readTsvGz(path.join(extDictDir, "names_override.tsv.gz"));
  for (const k of namesOv.keys()) protectedKeys.add(toSimplifiedChinese(k));

  for (const k of [
    "的", "了", "吗", "呢", "吧", "啊", "嘛", "啦", "呀", "着", "过", "和", "与", "跟",
    "万", "千", "百", "十", "亿", "元", "万元", "亿元", "千万", "千万不要",
    "女装", "男装", "女鞋", "男鞋", "童装", "维达", "清风", "心相印", "洁柔",
    "声音", "身影", "高兴", "朋友", "孩子", "大号被夹", "孕婴可用", "烘被除螨"
  ]) {
    protectedKeys.add(toSimplifiedChinese(k));
  }
  return protectedKeys;
}

// ---------------------------------------------------------------------------
// 0. Build verified Vietnamese lexicon validator (underthesea + Viet74K)
// ---------------------------------------------------------------------------
function buildViValidator() {
  const viWords = new Set();
  const viSyllables = new Set();
  const addPhrase = (phrase) => {
    const norm = String(phrase || "").toLowerCase().replace(/[-_]/g, " ").replace(/\s+/g, " ").trim();
    if (!norm) return;
    const tokens = norm.split(" ");
    if (!tokens.every((t) => VI_SYLLABLE_RE.test(t))) return;
    viWords.add(norm);
    for (const t of tokens) viSyllables.add(t);
  };

  const utPath = path.join(sourcesDir, "ut_words.txt");
  if (fs.existsSync(utPath)) {
    for (const line of fs.readFileSync(utPath, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        if (obj && obj.text) addPhrase(obj.text);
      } catch {}
    }
  }

  const v74Path = path.join(sourcesDir, "viet74k.txt");
  if (fs.existsSync(v74Path)) {
    for (const line of fs.readFileSync(v74Path, "utf8").split(/\r?\n/)) {
      const w = line.trim();
      if (w) addPhrase(w);
    }
  }

  console.log(`[Validator] Loaded ${viWords.size} VI phrases, ${viSyllables.size} VI syllables`);
  return { viWords, viSyllables };
}

function isPureViPhrase(text, viWords, viSyllables) {
  const norm = String(text || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!norm || norm.length < 2 || norm.length > 28) return false;
  const tokens = norm.split(" ");
  if (tokens.length === 0 || tokens.length > 4) return false;
  if (!tokens.every((t) => VI_SYLLABLE_RE.test(t))) return false;
  if (tokens.length === 1) return viWords.has(norm) || viSyllables.has(norm);
  if (viWords.has(norm)) return true;
  return tokens.every((t) => viSyllables.has(t));
}

// ---------------------------------------------------------------------------
// 1. Enrich hanviet.tsv.gz (existing + duongden PhienAm + xue-hanzi)
// ---------------------------------------------------------------------------
function buildHanViet() {
  const hvPath = path.join(extDictDir, "hanviet.tsv.gz");
  const hvMap = readTsvGz(hvPath);
  const before = hvMap.size;
  let addedDd = 0, addedXh = 0, addedKv = 0;

  const hvDd = readTextAuto(path.join(sourcesDir, "hv_duongden.txt"), "utf8");
  for (const raw of hvDd.split(/\r?\n/)) {
    const eq = raw.indexOf("=");
    if (eq <= 0) continue;
    const ch = raw.slice(0, eq).trim();
    const reading = takeFirstMeaning(raw.slice(eq + 1)).toLowerCase();
    // Support BMP single Hanzi & surrogate-pair CJK Ext characters safely
    if ([...ch].length !== 1) continue;
    if (!VI_SYLLABLE_RE.test(reading)) continue;
    if (!hvMap.has(ch)) {
      hvMap.set(ch, reading);
      addedDd++;
    }
  }

  const xhDictPath = path.join(sourcesDir, "xh_dict.json");
  if (fs.existsSync(xhDictPath)) {
    const list = JSON.parse(fs.readFileSync(xhDictPath, "utf8"));
    for (const item of list) {
      if (!item || !item.sv) continue;
      const reading = String(item.sv).split(/[,;/]/)[0].trim().toLowerCase();
      if (!VI_SYLLABLE_RE.test(reading)) continue;
      for (const field of [item.s, item.t]) {
        if (!field || [...field].length !== 1) continue;
        if (!isHanziCode(field.charCodeAt(0))) continue;
        if (!hvMap.has(field)) {
          hvMap.set(field, reading);
          addedXh++;
        }
      }
    }
  }

  const xhSvoPath = path.join(sourcesDir, "xh_svo.json");
  if (fs.existsSync(xhSvoPath)) {
    const svo = JSON.parse(fs.readFileSync(xhSvoPath, "utf8"));
    for (const [ch, arr] of Object.entries(svo)) {
      if ([...ch].length !== 1 || hvMap.has(ch) || !Array.isArray(arr) || !arr[0]) continue;
      const reading = String(arr[0]).trim().toLowerCase();
      if (VI_SYLLABLE_RE.test(reading)) {
        hvMap.set(ch, reading);
        addedXh++;
      }
    }
  }

  const xhKvPath = path.join(sourcesDir, "xh_kv.json");
  if (fs.existsSync(xhKvPath)) {
    const kv = JSON.parse(fs.readFileSync(xhKvPath, "utf8"));
    for (const [ch, arr] of Object.entries(kv)) {
      if ([...ch].length !== 1 || hvMap.has(ch) || !Array.isArray(arr) || !arr[0]) continue;
      const reading = String(arr[0]).trim().toLowerCase();
      if (VI_SYLLABLE_RE.test(reading)) {
        hvMap.set(ch, reading);
        addedKv++;
      }
    }
  }

  const res = writeTsvGz(hvPath, hvMap);
  console.log(`[hanviet] ${before} -> ${res.count} (+${addedDd} PhienAm, +${addedXh} xue-hanzi, +${addedKv} kViet) | ${(res.bytes / 1024).toFixed(1)} KB`);
  return hvMap;
}

// ---------------------------------------------------------------------------
// 2. Build clean names.tsv.gz (existing + duongden Names.txt) & rescue slang
// ---------------------------------------------------------------------------
function buildNames() {
  const namesPath = path.join(extDictDir, "names.tsv.gz");
  const existing = readTsvGz(namesPath);
  const before = existing.size;
  const cleanNames = new Map();
  const rescuedSlang = new Map();
  let droppedSingle = 0, addedDd = 0, rescuedCount = 0;

  const ingest = (rawK, rawV, isNew) => {
    const k = toSimplifiedChinese(String(rawK || "").replace(/•/g, "·").replace(/\s+/g, "").trim());
    if (k.length < 2) {
      droppedSingle++;
      return;
    }
    if (!isCleanNameKey(k)) return;
    const v = cleanValue(rawV);
    if (!v) return;
    // Do not include entries whose target still leaks raw Hanzi
    if (/[\u4e00-\u9fff]/.test(v)) return;
    if (isMisfiledLowercasePhrase(v)) {
      if (isPureHanzi(k) && k.length <= 5 && !rescuedSlang.has(k)) {
        rescuedSlang.set(k, v);
        rescuedCount++;
      }
      return;
    }
    if (!cleanNames.has(k)) {
      cleanNames.set(k, toProperTitleCase(v));
      if (isNew) addedDd++;
    }
  };

  for (const [k, v] of existing.entries()) {
    ingest(k, v, false);
  }

  const ddRaw = readTextAuto(path.join(sourcesDir, "names_duongden.txt"), "utf8");
  for (const line of ddRaw.split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    ingest(line.slice(0, eq), line.slice(eq + 1), true);
  }

  const res = writeTsvGz(namesPath, cleanNames);
  console.log(`[names] ${before} -> ${res.count} (+${addedDd} duongden, droppedSingle=${droppedSingle}, rescuedSlang=${rescuedCount}) | ${(res.bytes / 1024).toFixed(1)} KB`);
  return { cleanNames, rescuedSlang };
}

// ---------------------------------------------------------------------------
// 3. Build vietphrase.tsv.gz (truyencuatui + duongden + rescued slang + CVDICT gaps)
// ---------------------------------------------------------------------------
function toHvString(simp, hvMap) {
  let out = "";
  for (let i = 0; i < simp.length; i++) {
    const r = hvMap.get(simp[i]);
    if (!r) return "";
    out += (i > 0 ? " " : "") + r;
  }
  return out.toLowerCase();
}

function buildVietPhrase(hvMap, rescuedSlang, viWords, viSyllables) {
  const vpPath = path.join(extDictDir, "vietphrase.tsv.gz");
  const vpMap = new Map();
  let fromTct = 0, fromDd = 0, fromSlang = 0, fromCv = 0, skippedRedundantHv = 0;

  const canKeep = (k, v, sourceMaxLen) => {
    if (!k || k.length < 2 || k.length > sourceMaxLen) return false;
    if (!isPureHanzi(k)) return false;
    if (!v || /[\u4e00-\u9fff]/.test(v)) return false;
    // Skip values with suspicious long prose
    if (v.split(" ").length > Math.max(6, k.length * 3)) return false;
    // For length >= 4, skip exact duplicates of raw Hán-Việt reading (Trie falls back to HV identically!)
    if (k.length >= 4) {
      const hv = toHvString(k, hvMap);
      if (hv && v.toLowerCase() === hv) {
        skippedRedundantHv++;
        return false;
      }
    }
    return true;
  };

  // Priority 1: truyencuatui/VietPhrase (classic crisp novel meanings — UTF-16LE!)
  // Keep 2..4 char phrases so long scraped clauses never shadow grammar inversions (X里的Y, 的, 把, 被)
  const tctRaw = readTextAuto(path.join(sourcesDir, "vp_truyencuatui.txt"), "utf16le");
  for (const line of tctRaw.split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const k = toSimplifiedChinese(line.slice(0, eq).trim());
    if (vpMap.has(k)) continue;
    const v = cleanValue(line.slice(eq + 1));
    if (canKeep(k, v, 4)) {
      vpMap.set(k, v);
      fromTct++;
    }
  }

  // Priority 2: duongden/script-vietphrase-translator (fills gaps not in truyencuatui)
  const ddRaw = readTextAuto(path.join(sourcesDir, "vp_duongden.txt"), "utf8");
  for (const line of ddRaw.split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const k = toSimplifiedChinese(line.slice(0, eq).trim());
    if (vpMap.has(k)) continue;
    const v = cleanValue(line.slice(eq + 1));
    if (canKeep(k, v, 4)) {
      vpMap.set(k, v);
      fromDd++;
    }
  }

  // Priority 3: Misfiled lowercase slang rescued from Names
  for (const [k, v] of rescuedSlang.entries()) {
    if (!vpMap.has(k) && canKeep(k, v, 5)) {
      vpMap.set(k, v);
      fromSlang++;
    }
  }

  // Priority 4: Modern CVDICT entries missing from classic VietPhrase
  const META_RE = /[\[\]{}:"“”0-9?!@#$%^&*+=~`|\\]|^biến thể|^xem\s|^LT:|^lượng từ|^viết tắt|v\.v\.|ai đó|cái gì|làm gì/i;
  const cvRaw = readTextAuto(path.join(sourcesDir, "cvdict.u8"), "utf8");
  for (const line of cvRaw.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(\S+)\s+(\S+)\s+\[[^\]]+\]\s+\/(.+)\/\s*$/);
    if (!m) continue;
    const k = toSimplifiedChinese(m[2]);
    if (k.length < 2 || k.length > 4 || vpMap.has(k) || !isPureHanzi(k)) continue;
    const first = cleanValue(m[3].replace(/\([^)]*\)/g, " "));
    if (!first || META_RE.test(first)) continue;
    const cleaned = first.replace(/[.,]+$/g, "").trim().toLowerCase();
    if (!isPureViPhrase(cleaned, viWords, viSyllables)) continue;
    vpMap.set(k, cleaned);
    fromCv++;
  }

  const res = writeTsvGz(vpPath, vpMap);
  console.log(
    `[vietphrase] 0 -> ${res.count} (tct=${fromTct}, dd=${fromDd}, slang=${fromSlang}, cvdict=${fromCv}, dedupHV=${skippedRedundantHv}) | ${(res.bytes / 1024 / 1024).toFixed(2)} MB`
  );
  return vpMap;
}

// ---------------------------------------------------------------------------
// 4. Enrich luatnhan.tsv.gz (existing + truyencuatui LuatNhan.txt UTF-16LE)
// ---------------------------------------------------------------------------
function buildLuatNhan() {
  const lnPath = path.join(extDictDir, "luatnhan.tsv.gz");
  const ruleMap = new Map(); // key = `${prefix}\0${suffix}` -> tpl
  const existingRaw = fs.existsSync(lnPath)
    ? zlib.gunzipSync(fs.readFileSync(lnPath)).toString("utf8")
    : "";
  let before = 0;

  for (const line of existingRaw.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const p = toSimplifiedChinese(parts[0]);
    const s = toSimplifiedChinese(parts[1]);
    const tpl = parts.slice(2).join("\t").trim();
    if (!tpl || (!p && !s)) continue;
    before++;
    const key = `${p}\u0000${s}`;
    if (!ruleMap.has(key)) ruleMap.set(key, { p, s, tpl });
  }

  let added = 0;
  const tctLn = readTextAuto(path.join(sourcesDir, "ln_truyencuatui.txt"), "utf16le");
  for (const line of tctLn.split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const pat = line.slice(0, eq).trim();
    const tpl = line.slice(eq + 1).trim();
    const ph = pat.indexOf("{0}");
    if (ph < 0 || !tpl) continue;
    const p = toSimplifiedChinese(pat.slice(0, ph));
    const s = toSimplifiedChinese(pat.slice(ph + 3));
    if (!p && !s) continue;
    const key = `${p}\u0000${s}`;
    if (!ruleMap.has(key)) {
      ruleMap.set(key, { p, s, tpl });
      added++;
    }
  }

  const lines = [];
  for (const r of ruleMap.values()) {
    lines.push(`${r.p}\t${r.s}\t${r.tpl}`);
  }
  const gz = zlib.gzipSync(Buffer.from(lines.join("\n") + "\n", "utf8"), { level: 9 });
  fs.writeFileSync(lnPath, gz);
  console.log(`[luatnhan] ${before} -> ${ruleMap.size} (+${added} truyencuatui) | ${(gz.length / 1024).toFixed(1)} KB`);
}

// ---------------------------------------------------------------------------
// 5. Enrich thuanviet_override.tsv.gz (CVDICT + xue-hanzi + Danbooru + core + thuanviet.txt)
// ---------------------------------------------------------------------------
function buildThuanViet(hvMap, vpMap, viWords, viSyllables, protectedKeys) {
  const tvPath = path.join(extDictDir, "thuanviet_override.tsv.gz");
  const existing = readTsvGz(tvPath);
  const before = existing.size;

  const META_GLOSS_RE =
    /[\[\]{}:"“”0-9?!@#$%^&*+=~`|\\]|^biến thể|^xem\s|^LT:|^lượng từ|^viết tắt|^tiếng lóng|^từ vay|^thuộc về|^chỉ\s|v\.v\.|ai đó|cái gì|làm gì/i;
  const STIFF_HV_RE =
    /(?:^|\s)(?:bằng hữu|hài tử|biện pháp|thời điểm|địa phương|cao hứng|kỳ thật|xác thực|nữ tử|nam tử|phụ thân|mẫu thân|huynh đệ|tỷ muội|thê tử|trượng phu|y phục|thư tín|lữ hành|túc cầu|khẩu vị|thực vật|ẩm thực|cư nhiên|bất quá|tức khắc|lập khắc|đốn thời|nhân loại|thế gian|vô luận|tuy nhiên|như thử|thử nhân|giả sử|nhược|chi|hồ|tai|hĩ|dữ)(?=\s|$)/i;
  const SKIP_EXACT = new Set([
    "là", "có", "của", "và", "một", "những", "các", "cái", "chiếc", "con", "bức", "tờ",
    "đã", "đang", "sẽ", "bị", "được", "cho", "với", "từ", "đến", "về", "trong", "ngoài",
    "trên", "dưới", "này", "kia", "đó", "nào", "ai", "gì", "sao", "đâu", "khi"
  ]);

  const pickGloss = (rawMeaning, hvStr, vpVal) => {
    const cands = String(rawMeaning || "").split(/[\/;]/).map((s) => s.trim()).filter(Boolean);
    for (let i = 0; i < Math.min(2, cands.length); i++) {
      let c = cands[i];
      if (/^(?:biến thể|xem\s|LT:|lượng từ|tức là)/i.test(c)) continue;
      c = c.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
      if (!c || META_GLOSS_RE.test(c)) continue;
      const cleaned = c.replace(/[.,]+$/g, "").trim().toLowerCase();
      if (!cleaned || SKIP_EXACT.has(cleaned)) continue;
      if (cleaned === hvStr) continue;
      if (vpVal && cleaned === vpVal.toLowerCase()) continue;
      if (!isPureViPhrase(cleaned, viWords, viSyllables)) continue;
      return cleaned;
    }
    return "";
  };

  // Start with cleaned existing entries (all stripped to first meaning!)
  const tvMap = new Map();
  for (const [k, v] of existing.entries()) {
    const sk = toSimplifiedChinese(k);
    const cv = cleanValue(v);
    if (sk && cv) tvMap.set(sk, cv);
  }

  let addedCv = 0, addedXh = 0;
  // CVDICT natural Thuần Việt extraction
  const cvRaw = readTextAuto(path.join(sourcesDir, "cvdict.u8"), "utf8");
  for (const line of cvRaw.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(\S+)\s+(\S+)\s+\[[^\]]+\]\s+\/(.+)\/\s*$/);
    if (!m) continue;
    const simp = toSimplifiedChinese(m[2]);
    if (simp.length < 2 || simp.length > 4 || !isPureHanzi(simp)) continue;
    if (protectedKeys.has(simp) || tvMap.has(simp)) continue;

    const vpVal = vpMap.get(simp) || "";
    const vpLower = vpVal.toLowerCase().trim();
    const hvStr = toHvString(simp, hvMap);
    const isRawHv = Boolean(vpLower && hvStr && vpLower === hvStr);
    const isStiff = Boolean(vpLower && STIFF_HV_RE.test(vpLower));
    if (!isRawHv && !isStiff && vpLower) continue;

    const gloss = pickGloss(m[3], hvStr, vpVal);
    if (!gloss) continue;
    if (!isRawHv && vpLower && gloss.length > vpLower.length + 6) continue;
    tvMap.set(simp, gloss);
    addedCv++;
  }

  // xue-hanzi vi field
  const xhPath = path.join(sourcesDir, "xh_dict.json");
  if (fs.existsSync(xhPath)) {
    const list = JSON.parse(fs.readFileSync(xhPath, "utf8"));
    for (const item of list) {
      if (!item || !item.s || !item.vi) continue;
      const simp = toSimplifiedChinese(item.s);
      if (simp.length < 2 || simp.length > 4 || !isPureHanzi(simp)) continue;
      if (protectedKeys.has(simp) || tvMap.has(simp)) continue;
      const vpVal = vpMap.get(simp) || "";
      const hvStr = toHvString(simp, hvMap);
      const isRawHv = Boolean(vpVal && hvStr && vpVal.toLowerCase() === hvStr);
      if (vpVal && !isRawHv) continue;
      const gloss = pickGloss(item.vi, hvStr, vpVal);
      if (!gloss) continue;
      tvMap.set(simp, gloss);
      addedXh++;
    }
  }

  // Re-assert highest priority curated layers from repo so nothing is ever overridden!
  for (const [rel, allow1] of [
    ["scripts/danbooru_acgn_expanded.txt", false],
    ["scripts/thuanviet_core_everyday.txt", true],
    ["thuanviet.txt", true]
  ]) {
    const fp = path.join(rootDir, rel);
    if (!fs.existsSync(fp)) continue;
    for (const raw of fs.readFileSync(fp, "utf8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const sk = toSimplifiedChinese(line.slice(0, eq).trim());
      const v = cleanValue(line.slice(eq + 1));
      if (!sk || !v) continue;
      if (sk.length === 1 && !allow1) continue;
      tvMap.set(sk, v);
    }
  }

  const res = writeTsvGz(tvPath, tvMap);
  console.log(`[thuanviet_override] ${before} -> ${res.count} (+${addedCv} CVDICT, +${addedXh} xue-hanzi) | ${(res.bytes / 1024).toFixed(1)} KB`);
}

// ---------------------------------------------------------------------------
// 6. Enrich envi.tsv.gz from Hồ Ngọc Đức FVDP anhviet109K.txt
// ---------------------------------------------------------------------------
function buildEnVi() {
  const envPath = path.join(extDictDir, "envi.tsv.gz");
  const envMap = readTsvGz(envPath);
  const before = envMap.size;
  const avPath = path.join(sourcesDir, "anhviet109K.txt");
  if (!fs.existsSync(avPath)) {
    console.log(`[envi] Skipped (anhviet109K.txt not found)`);
    return;
  }

  const raw = readTextAuto(avPath, "utf8");
  const blocks = raw.split(/\n@/);
  let added = 0;

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const nl = block.indexOf("\n");
    if (nl <= 0) continue;
    let head = block.slice(0, nl).trim().replace(/^@/, "");
    // Strip phonetic `/.../`
    const slash = head.indexOf(" /");
    if (slash > 0) head = head.slice(0, slash);
    head = head.trim().toLowerCase();
    // Keep clean English words & short 2-word phrases only
    if (!head || head.length < 2 || head.length > 26) continue;
    if (!/^[a-z][a-z' -]*[a-z]$/.test(head)) continue;
    if (head.split(" ").length > 2) continue;
    if (envMap.has(head)) continue;

    // Pick first clean definition line starting with `- `
    const body = block.slice(nl + 1);
    const lines = body.split(/\r?\n/);
    let gloss = "";
    for (const ln of lines) {
      const t = ln.trim();
      if (!t.startsWith("- ")) continue;
      let def = t.slice(2).trim();
      // Drop leading register tag like `(thông tục)` or `(y học)`
      def = def.replace(/^\([^)]+\)\s*/g, "").trim();
      // Take first meaning before `,` `;` `(` `:`
      def = def.split(/[,;(:=]/)[0].trim();
      def = def.replace(/\.+$/g, "").trim().toLowerCase();
      if (!def || def.length < 2 || def.length > 28) continue;
      if (def.split(/\s+/).length > 4) continue;
      if (/[0-9\[\]{}<>"*+]/.test(def)) continue;
      if (!def.split(/\s+/).every((tok) => VI_SYLLABLE_RE.test(tok))) continue;
      gloss = def;
      break;
    }
    if (gloss) {
      envMap.set(head, gloss);
      added++;
    }
  }

  const res = writeTsvGz(envPath, envMap);
  console.log(`[envi] ${before} -> ${res.count} (+${added} FVDP anhviet109K) | ${(res.bytes / 1024).toFixed(1)} KB`);
}

function main() {
  console.log(`Building VietLens dictionaries from: ${sourcesDir}`);
  const { viWords, viSyllables } = buildViValidator();
  const protectedKeys = loadProtectedKeys();
  const hvMap = buildHanViet();
  const { rescuedSlang } = buildNames();
  const vpMap = buildVietPhrase(hvMap, rescuedSlang, viWords, viSyllables);
  buildLuatNhan();
  buildThuanViet(hvMap, vpMap, viWords, viSyllables, protectedKeys);
  buildEnVi();
  console.log("DONE building all dictionaries.");
}

main();
