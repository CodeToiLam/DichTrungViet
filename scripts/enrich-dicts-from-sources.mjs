#!/usr/bin/env node
/**
 * Enrich VietLensExtension offline dictionaries (Hán-Việt, Thuần Việt, Nhật-Việt)
 * from locally cloned open-source Vietnamese & CJK repositories:
 *   1. CVDICT (CVDICT.u8) - Chinese -> Vietnamese dictionary
 *   2. xue-hanzi (dictionary.json, sinoViet-overrides.json, kVietnamese.json) - Hanzi SV & VI
 *   3. vntk-dict (data/dictionary.json, data/Viet74K.txt) - Vietnamese lexicon validation
 *   4. underthesea-dict (dictionary/words.txt) - Multi-source Vietnamese vocabulary
 *   5. tu-dien-tieng-viet (data/source-policy.json, source-registry.json) - Source priority policy
 *   6. fvdp-exporter - Free Vietnamese Dictionary Project structure reference
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(import.meta.dirname, "..");
const extDictDir = path.join(rootDir, "VietLensExtension", "dict");
const vpMod = require(path.join(rootDir, "VietLensExtension", "vietphrase-engine.js"));
const { toSimplifiedChinese, isHanziCode } =
  vpMod && typeof vpMod.toSimplifiedChinese === "function"
    ? vpMod
    : globalThis.VietLensVietPhrase;

const DEFAULT_REPOS_DIR =
  process.env.DICT_REPOS_DIR ||
  "C:\\Users\\tungPC\\.gemini\\antigravity\\brain\\ce5f7754-61de-4f2d-85c4-3f0dfa59330e\\scratch\\dict_repos";

if (!fs.existsSync(DEFAULT_REPOS_DIR)) {
  console.error(`Dictionary repos directory not found: ${DEFAULT_REPOS_DIR}`);
  process.exit(1);
}

const VI_SYLLABLE_RE =
  /^[a-zàáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]+$/;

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
  return gz.length;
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
  for (const k of namesOv.keys()) {
    protectedKeys.add(toSimplifiedChinese(k));
  }
  // Protect core numbers, units, grammatical particles, and e-commerce terms tested in novel/thuanviet
  for (const k of [
    "的", "了", "吗", "呢", "吧", "啊", "嘛", "啦", "呀", "着", "过", "和", "与", "跟",
    "万", "千", "百", "十", "亿", "元", "万元", "亿元", "千万", "千万不要", "女装", "男装",
    "女鞋", "男鞋", "童装", "维达", "清风", "心相印", "洁柔", "声音", "身影"
  ]) {
    protectedKeys.add(toSimplifiedChinese(k));
  }
  return protectedKeys;
}

// ---------------------------------------------------------------------------
// 1. Build verified Vietnamese lexical validator (vntk-dict + underthesea-dict + tu-dien-tieng-viet)
// ---------------------------------------------------------------------------
function buildVietnameseValidator(reposDir) {
  const viWords = new Set();
  const viSyllables = new Set();

  const addViEntry = (phrase) => {
    const norm = String(phrase || "")
      .toLowerCase()
      .replace(/[-_]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!norm) return;
    const tokens = norm.split(" ");
    if (tokens.some((t) => !VI_SYLLABLE_RE.test(t))) return;
    viWords.add(norm);
    for (const t of tokens) viSyllables.add(t);
  };

  // Reference tu-dien-tieng-viet source-policy if present
  const policyPath = path.join(reposDir, "tu-dien-tieng-viet", "data", "source-policy.json");
  const hasPolicy = fs.existsSync(policyPath);

  // vntk-dict: data/dictionary.json & data/Viet74K.txt
  const vntkJsonPath = path.join(reposDir, "vntk-dict", "data", "dictionary.json");
  let vntkCount = 0;
  if (fs.existsSync(vntkJsonPath)) {
    const vt = JSON.parse(fs.readFileSync(vntkJsonPath, "utf8"));
    for (const k of Object.keys(vt)) {
      addViEntry(k);
      vntkCount++;
    }
  }
  const viet74kPath = path.join(reposDir, "vntk-dict", "data", "Viet74K.txt");
  let viet74kCount = 0;
  if (fs.existsSync(viet74kPath)) {
    for (const line of fs.readFileSync(viet74kPath, "utf8").split(/\r?\n/)) {
      const w = line.trim();
      if (w) {
        addViEntry(w);
        viet74kCount++;
      }
    }
  }

  // underthesea-dict: dictionary/words.txt
  const utPath = path.join(reposDir, "underthesea-dict", "dictionary", "words.txt");
  let utCount = 0;
  if (fs.existsSync(utPath)) {
    for (const line of fs.readFileSync(utPath, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        if (obj && obj.text) {
          addViEntry(obj.text);
          utCount++;
        }
      } catch {
        // skip malformed line
      }
    }
  }

  console.log(
    `[Validator] tu-dien-tieng-viet policy=${hasPolicy}, vntk=${vntkCount}, Viet74K=${viet74kCount}, underthesea=${utCount} -> ${viWords.size} VI phrases, ${viSyllables.size} VI syllables`
  );
  return { viWords, viSyllables };
}

function isPureViPhrase(text, viWords, viSyllables) {
  const norm = String(text || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!norm || norm.length < 2 || norm.length > 26) return false;
  const tokens = norm.split(" ");
  if (tokens.length === 0 || tokens.length > 4) return false;
  if (!tokens.every((t) => VI_SYLLABLE_RE.test(t))) return false;
  if (tokens.length === 1) return viWords.has(norm) || viSyllables.has(norm);
  if (viWords.has(norm)) return true;
  // Multi-word phrase: every syllable must exist in verified Vietnamese syllable bank
  return tokens.every((t) => viSyllables.has(t));
}

// ---------------------------------------------------------------------------
// 2. Enrich hanviet.tsv.gz from xue-hanzi (sv, sinoViet-overrides, kVietnamese)
// ---------------------------------------------------------------------------
function enrichHanViet(reposDir) {
  const hvPath = path.join(extDictDir, "hanviet.tsv.gz");
  const hvMap = readTsvGz(hvPath);
  const before = hvMap.size;

  const xhDictPath = path.join(reposDir, "xue-hanzi", "public", "data", "dictionary.json");
  const xhSvoPath = path.join(reposDir, "xue-hanzi", "src", "data", "sinoViet-overrides.json");
  const xhKvPath = path.join(reposDir, "xue-hanzi", "src", "data", "kVietnamese.json");

  let addedSv = 0;
  let addedKv = 0;

  if (fs.existsSync(xhDictPath)) {
    const xhList = JSON.parse(fs.readFileSync(xhDictPath, "utf8"));
    for (const item of xhList) {
      if (!item || !item.sv) continue;
      const reading = String(item.sv).split(/[,;/]/)[0].trim().toLowerCase();
      if (!VI_SYLLABLE_RE.test(reading)) continue;
      for (const field of [item.s, item.t]) {
        if (!field || field.length !== 1) continue;
        if (!isHanziCode(field.charCodeAt(0))) continue;
        if (!hvMap.has(field)) {
          hvMap.set(field, reading);
          addedSv++;
        }
      }
    }
  }

  if (fs.existsSync(xhSvoPath)) {
    const svo = JSON.parse(fs.readFileSync(xhSvoPath, "utf8"));
    for (const [ch, readings] of Object.entries(svo)) {
      if (!ch || ch.length !== 1 || hvMap.has(ch) || !Array.isArray(readings) || !readings[0]) continue;
      const reading = String(readings[0]).trim().toLowerCase();
      if (VI_SYLLABLE_RE.test(reading)) {
        hvMap.set(ch, reading);
        addedSv++;
      }
    }
  }

  if (fs.existsSync(xhKvPath)) {
    const kv = JSON.parse(fs.readFileSync(xhKvPath, "utf8"));
    for (const [ch, readings] of Object.entries(kv)) {
      if (!ch || ch.length !== 1 || hvMap.has(ch) || !Array.isArray(readings) || !readings[0]) continue;
      const reading = String(readings[0]).trim().toLowerCase();
      if (VI_SYLLABLE_RE.test(reading)) {
        hvMap.set(ch, reading);
        addedKv++;
      }
    }
  }

  const gzBytes = writeTsvGz(hvPath, hvMap);
  console.log(
    `[Hán-Việt] ${before} -> ${hvMap.size} entries (+${addedSv} Sino-Viet, +${addedKv} kVietnamese) (${gzBytes} bytes gz)`
  );
  return hvMap;
}

// ---------------------------------------------------------------------------
// 3. Extract clean Thuần Việt phrases from CVDICT + xue-hanzi (vi)
// ---------------------------------------------------------------------------
const META_GLOSS_RE =
  /[\[\]{}:"“”0-9?!@#$%^&*+=~`|\\]|^biến thể|^xem\s|^LT:|^lượng từ|^viết tắt|^tiếng lóng|^từ vay|^thuộc về|^chỉ\s|v\.v\.|ai đó|cái gì|làm gì/i;

// Stiff / classical Hán-Việt indicators when comparing against natural CVDICT gloss
const STIFF_HV_RE =
  /(?:^|\s)(?:bằng hữu|hài tử|biện pháp|thời điểm|địa phương|cao hứng|kỳ thật|xác thực|nữ tử|nam tử|phụ thân|mẫu thân|huynh đệ|tỷ muội|thê tử|trượng phu|y phục|thư tín|lữ hành|túc cầu|khẩu vị|thực vật|ẩm thực|cư nhiên|bất quá|tức khắc|lập khắc|đốn thời|nhân loại|thế gian|vô luận|tuy nhiên|như thử|thử nhân|giả sử|nhược|chi|hồ|tai|hĩ|dữ)(?=\s|$)/i;

// Avoid ambiguous single-verb / archaic / bad multi-meaning CVDICT senses
const SKIP_GLOSS_EXACT = new Set([
  "là", "có", "của", "và", "một", "những", "các", "cái", "chiếc", "con", "bức", "tờ",
  "đã", "đang", "sẽ", "bị", "được", "cho", "với", "từ", "đến", "về", "trong", "ngoài",
  "trên", "dưới", "này", "kia", "đó", "nào", "ai", "gì", "sao", "đâu", "khi",
  "người mới", "khách"
]);

function pickCleanCvdictGloss(rawMeaning, hvStr, vpVal, viWords, viSyllables) {
  const candidates = String(rawMeaning || "")
    .split(/[\/;]/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Check primary meanings only (first 2 candidates) so obscure 3rd/4th senses don't hijack common words
  for (let idx = 0; idx < Math.min(2, candidates.length); idx++) {
    let cand = candidates[idx];
    // Reject dictionary cross-reference pointers outright
    if (/^(?:biến thể|xem\s|LT:|lượng từ|tức là)/i.test(cand)) continue;
    // Remove clarifying parenthetical annotations while keeping core Vietnamese phrase
    cand = cand.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
    if (!cand || META_GLOSS_RE.test(cand)) continue;
    const cleaned = cand.replace(/[.,]+$/g, "").trim().toLowerCase();
    if (!cleaned || SKIP_GLOSS_EXACT.has(cleaned)) continue;
    if (cleaned === hvStr) continue;
    if (vpVal && cleaned === vpVal.toLowerCase()) continue;
    if (!isPureViPhrase(cleaned, viWords, viSyllables)) continue;
    return cleaned;
  }
  return "";
}

function extractThuanVietFromSources(reposDir, hvMap, viWords, viSyllables, protectedKeys) {
  const vpMap = readTsvGz(path.join(extDictDir, "vietphrase.tsv.gz"));

  const toHvString = (simp) => {
    const parts = [];
    for (let i = 0; i < simp.length; i++) {
      const r = hvMap.get(simp[i]);
      if (!r) return "";
      parts.push(r.toLowerCase());
    }
    return parts.join(" ");
  };

  const extracted = new Map();
  let cvReplacedRawHv = 0;
  let cvReplacedStiffVp = 0;
  let cvFilledGap = 0;
  let xhFilled = 0;

  // Source A: CVDICT.u8
  const cvPath = path.join(reposDir, "CVDICT", "CVDICT.u8");
  if (fs.existsSync(cvPath)) {
    for (const line of fs.readFileSync(cvPath, "utf8").split(/\r?\n/)) {
      if (!line || line.startsWith("#")) continue;
      const m = line.match(/^(\S+)\s+(\S+)\s+\[[^\]]+\]\s+\/(.+)\/\s*$/);
      if (!m) continue;
      const simp = toSimplifiedChinese(m[2]);
      if (simp.length < 2 || simp.length > 4) continue;
      let pureHanzi = true;
      for (let i = 0; i < simp.length; i++) {
        if (!isHanziCode(simp.charCodeAt(i))) {
          pureHanzi = false;
          break;
        }
      }
      if (!pureHanzi || protectedKeys.has(simp)) continue;

      const vpVal = vpMap.get(simp) || "";
      const vpLower = vpVal.toLowerCase().trim();
      const hvStr = toHvString(simp);
      const isRawHv = Boolean(vpLower && hvStr && vpLower === hvStr);
      const isStiffVp = Boolean(vpLower && STIFF_HV_RE.test(vpLower));
      const isMissing = !vpLower;

      if (!isRawHv && !isStiffVp && !isMissing) continue;

      const gloss = pickCleanCvdictGloss(m[3], hvStr, vpVal, viWords, viSyllables);
      if (!gloss) continue;

      // Avoid replacing a shorter natural VP gloss with a longer clunky one unless VP was raw HV
      if (!isMissing && !isRawHv && gloss.length > vpLower.length + 6) continue;

      if (!extracted.has(simp)) {
        extracted.set(simp, gloss);
        if (isRawHv) cvReplacedRawHv++;
        else if (isStiffVp) cvReplacedStiffVp++;
        else cvFilledGap++;
      }
    }
  }

  // Source B: xue-hanzi dictionary.json (vi field for gaps CVDICT didn't catch)
  const xhDictPath = path.join(reposDir, "xue-hanzi", "public", "data", "dictionary.json");
  if (fs.existsSync(xhDictPath)) {
    const xhList = JSON.parse(fs.readFileSync(xhDictPath, "utf8"));
    for (const item of xhList) {
      if (!item || !item.s || !item.vi) continue;
      const simp = toSimplifiedChinese(item.s);
      if (simp.length < 2 || simp.length > 4 || protectedKeys.has(simp) || extracted.has(simp)) continue;
      let pureHanzi = true;
      for (let i = 0; i < simp.length; i++) {
        if (!isHanziCode(simp.charCodeAt(i))) {
          pureHanzi = false;
          break;
        }
      }
      if (!pureHanzi) continue;

      const vpVal = vpMap.get(simp) || "";
      const vpLower = vpVal.toLowerCase().trim();
      const hvStr = toHvString(simp);
      const isRawHv = Boolean(vpLower && hvStr && vpLower === hvStr);
      const isMissing = !vpLower;
      if (!isRawHv && !isMissing) continue;

      const gloss = pickCleanCvdictGloss(item.vi, hvStr, vpVal, viWords, viSyllables);
      if (!gloss) continue;
      extracted.set(simp, gloss);
      xhFilled++;
    }
  }

  const outPath = path.join(rootDir, "scripts", "cvdict_thuanviet_extracted.txt");
  const outLines = [
    "# Auto-extracted everyday Thuần Việt overrides from CVDICT + xue-hanzi (validated via vntk-dict + underthesea-dict)"
  ];
  for (const [k, v] of extracted.entries()) {
    outLines.push(`${k}=${v}`);
  }
  fs.writeFileSync(outPath, outLines.join("\n") + "\n", "utf8");
  console.log(
    `[Thuần Việt Extract] Wrote ${extracted.size} entries to ${path.relative(rootDir, outPath)} (rawHV=${cvReplacedRawHv}, stiffVP=${cvReplacedStiffVp}, gaps=${cvFilledGap}, xueHanzi=${xhFilled})`
  );
}

// ---------------------------------------------------------------------------
// 4. Write core curated Thuần Việt conversational layer (including safe 1-char everyday pronouns/verbs)
// ---------------------------------------------------------------------------
function writeCoreEverydayThuanViet() {
  const coreEntries = [
    "# Safe high-frequency 1-char pronouns, demonstratives & everyday conversational words",
    "# (Only matched in longest-match DP when not part of a longer 2+ char phrase)",
    "我=tôi",
    "你=bạn",
    "您=anh/chị",
    "他=anh ấy",
    "她=cô ấy",
    "它=nó",
    "咱=mình",
    "谁=ai",
    "这=này",
    "那=kia",
    "哪=nào",
    "看=nhìn",
    "说=nói",
    "讲=nói",
    "想=muốn",
    "做=làm",
    "吃=ăn",
    "喝=uống",
    "买=mua",
    "卖=bán",
    "穿=mặc",
    "等=chờ",
    "找=tìm",
    "问=hỏi",
    "笑=cười",
    "哭=khóc",
    "怕=sợ",
    "爱=yêu",
    "恨=ghét",
    "懂=hiểu",
    "忘=quên",
    "记=nhớ",
    "给=đưa",
    "拿=cầm",
    "放=đặt",
    "来=đến",
    "去=đi",
    "走=đi",
    "跑=chạy",
    "站=đứng",
    "坐=ngồi",
    "睡=ngủ",
    "住=sống",
    "太=quá",
    "很=rất",
    "真=thật",
    "好=tốt",
    "坏=xấu",
    "美=đẹp",
    "丑=xấu",
    "冷=lạnh",
    "热=nóng",
    "贵=đắt",
    "新=mới",
    "旧=cũ",
    "快=nhanh",
    "慢=chậm",
    "痛=đau",
    "痒=ngứa",
    "家=nhà",
    "钱=tiền",
    "话=lời",
    "事=chuyện",
    "人=người",
    "水=nước",
    "饭=cơm",
    "菜=món ăn",
    "书=sách",
    "手=tay",
    "眼=mắt",
    "心=tim",
    "脸=mặt",
    "头=đầu",
    "嘴=miệng",
    "车=xe",
    "路=đường",
    "天=trời",
    "",
    "# High-frequency conversational & comic/dialogue 2-4 char Thuần Việt phrases",
    "我们=chúng tôi",
    "你们=các bạn",
    "他们=họ",
    "她们=các cô ấy",
    "咱们=chúng mình",
    "自己=bản thân",
    "别人=người khác",
    "大家=mọi người",
    "这个=cái này",
    "那个=cái kia",
    "这些=những thứ này",
    "那些=những thứ kia",
    "这里=ở đây",
    "那里=ở đó",
    "这边=bên này",
    "那边=bên kia",
    "怎么=làm sao",
    "怎么样=thế nào",
    "什么=cái gì",
    "为什么=tại sao",
    "多少=bao nhiêu",
    "时候=lúc",
    "地方=chỗ",
    "东西=đồ vật",
    "事情=chuyện",
    "朋友=bạn bè",
    "孩子=đứa trẻ",
    "父母=bố mẹ",
    "爸爸=bố",
    "妈妈=mẹ",
    "哥哥=anh trai",
    "姐姐=chị gái",
    "弟弟=em trai",
    "妹妹=em gái",
    "老公=chồng",
    "老婆=vợ",
    "先生=anh",
    "小姐=cô",
    "医生=bác sĩ",
    "老师=thầy cô",
    "学生=học sinh",
    "办法=cách",
    "原因=lý do",
    "意思=ý nghĩa",
    "高兴=vui vẻ",
    "开心=vui",
    "难过=buồn",
    "伤心=đau lòng",
    "生气=tức giận",
    "害怕=sợ hãi",
    "担心=lo lắng",
    "清楚=rõ ràng",
    "漂亮=xinh đẹp",
    "觉得=cảm thấy",
    "以为=tưởng rằng",
    "知道=biết",
    "明白=hiểu rồi",
    "认识=quen biết",
    "喜欢=thích",
    "讨厌=ghét",
    "需要=cần",
    "应该=nên",
    "必须=phải",
    "可以=có thể",
    "可能=có lẽ",
    "一定=nhất định",
    "其实=thật ra",
    "大概=chắc là",
    "确实=đúng là",
    "果然=quả nhiên",
    "居然=thế mà lại",
    "竟然=vậy mà lại",
    "突然=tự nhiên",
    "忽然=bỗng nhiên",
    "马上=ngay lập tức",
    "立刻=ngay tức khắc",
    "刚才=vừa nãy",
    "现在=bây giờ",
    "以前=trước đây",
    "以后=sau này",
    "今天=hôm nay",
    "明天=ngày mai",
    "昨天=hôm qua",
    "早上=buổi sáng",
    "中午=buổi trưa",
    "晚上=buổi tối",
    "睡觉=đi ngủ",
    "起床=dậy",
    "吃饭=ăn cơm",
    "说话=nói chuyện",
    "工作=làm việc",
    "休息=nghỉ ngơi",
    "帮忙=giúp đỡ",
    "对不起=xin lỗi",
    "没关系=không sao đâu",
    "谢谢=cảm ơn",
    "不客气=đừng khách sáo",
    "拜托=làm ơn",
    "等一下=đợi một chút",
    "快点=nhanh lên",
    "小心=cẩn thận",
    "加油=cố lên",
    "真的=thật sự",
    "真的吗=thật sao",
    "今天老师=hôm nay thầy cô",
    "没错=đúng rồi",
    "不是=không phải",
    "不会=không đời nào",
    "不要=đừng",
    "别动=đừng nhúc nhích",
    "住手=dừng tay lại",
    "停下=dừng lại",
    "救命=cứu với",
    "好痛=đau quá",
    "好痒=ngứa quá",
    "受不了=không chịu nổi nữa",
    "不行=không được",
    "糟糕=chết dở",
    "可恶=đáng ghét"
  ];
  const outPath = path.join(rootDir, "scripts", "thuanviet_core_everyday.txt");
  fs.writeFileSync(outPath, coreEntries.join("\n") + "\n", "utf8");
  console.log(`[Core Everyday] Wrote core everyday layer to ${path.relative(rootDir, outPath)}`);
}

// ---------------------------------------------------------------------------
// 5. Enrich javi.tsv.gz with common conversational & comic Japanese vocabulary
// ---------------------------------------------------------------------------
function enrichJaVi() {
  const jvPath = path.join(extDictDir, "javi.tsv.gz");
  const jvMap = readTsvGz(jvPath);
  const before = jvMap.size;

  const extraJa = [
    ["つぶる", "nhắm chặt"],
    ["つぶって", "nhắm lại"],
    ["そらす", "lảng tránh"],
    ["目をそらす", "ngoảnh mặt đi"],
    ["くすぐり", "cù lét"],
    ["くすぐる", "cù lét"],
    ["くすぐったい", "nhột quá"],
    ["ぶ厚い", "dày cộp"],
    ["厚い", "dày"],
    ["残念", "tiếc thật"],
    ["手始め", "bước khởi đầu"],
    ["手始めに", "đầu tiên là"],
    ["拘束", "trói buộc"],
    ["実践", "thực chiến"],
    ["訓練", "huấn luyện"],
    ["拷問", "tra tấn"],
    ["スパイ", "gián điệp"],
    ["マニュアル", "cẩm nang"],
    ["シナリオ", "kịch bản"],
    ["敏感", "nhạy cảm"],
    ["我慢", "nhịn"],
    ["限界", "giới hạn"],
    ["嘘", "nói dối"],
    ["うそ", "nói xạo"],
    ["本当", "thật sự"],
    ["ほんと", "thật à"],
    ["絶対", "tuyệt đối"],
    ["大丈夫", "ổn không"],
    ["ごめん", "xin lỗi"],
    ["ごめんなさい", "xin lỗi nhé"],
    ["ありがとう", "cảm ơn"],
    ["お願い", "làm ơn đi"],
    ["助けて", "cứu với"],
    ["待って", "đợi đã"],
    ["ちょっと待って", "đợi chút đã"],
    ["止めて", "dừng lại"],
    ["やめて", "dừng lại đi"],
    ["ダメ", "không được"],
    ["だめ", "không được"],
    ["無理", "không thể nào"],
    ["むり", "chịu thôi"],
    ["痛い", "đau quá"],
    ["いたい", "đau"],
    ["気持ちいい", "sướng quá"],
    ["秘密", "bí mật"],
    ["任務", "nhiệm vụ"],
    ["準備", "chuẩn bị"],
    ["確認", "xác nhận"],
    ["開始", "bắt đầu"],
    ["終了", "kết thúc"],
    ["危険", "nguy hiểm"],
    ["安全", "an toàn"],
    ["一緒", "cùng nhau"],
    ["全部", "toàn bộ"],
    ["少し", "một chút"],
    ["ちょっと", "một chút"],
    ["もっと", "nữa đi"],
    ["まだ", "vẫn chưa"],
    ["もう", "đã rồi"],
    ["ずっと", "suốt"],
    ["ちゃんと", "tử tế"],
    ["しっかり", "chắc chắn"],
    ["やっぱり", "quả nhiên"],
    ["まさか", "không thể nào"],
    ["なぜ", "tại sao"],
    ["どうして", "vì sao"],
    ["どこ", "ở đâu"],
    ["いつ", "khi nào"],
    ["誰", "ai"],
    ["だれ", "ai"],
    ["何", "cái gì"],
    ["なに", "gì thế"],
    ["どう", "sao rồi"],
    ["こんな", "thế này"],
    ["そんな", "như vậy"],
    ["あんな", "như kia"],
    ["ここ", "ở đây"],
    ["そこ", "ở đó"],
    ["あそこ", "ở kia"],
    ["今", "bây giờ"],
    ["いま", "lúc này"],
    ["今日", "hôm nay"],
    ["明日", "ngày mai"],
    ["昨日", "hôm qua"],
    ["時間", "thời gian"],
    ["身体", "cơ thể"],
    ["体", "cơ thể"],
    ["顔", "khuôn mặt"],
    ["声", "giọng nói"],
    ["目", "mắt"],
    ["口", "miệng"],
    ["手", "tay"],
    ["指", "ngón tay"],
    ["足", "chân"],
    ["胸", "ngực"],
    ["背中", "lưng"],
    ["腰", "eo"],
    ["お尻", "mông"],
    ["首", "cổ"],
    ["耳", "tai"],
    ["唇", "môi"],
    ["肌", "làn da"],
    ["汗", "mồ hôi"],
    ["涙", "nước mắt"],
    ["息", "hơi thở"],
    ["心", "trái tim"],
    ["気持ち", "cảm giác"],
    ["好き", "thích"],
    ["嫌い", "ghét"],
    ["怖い", "đáng sợ"],
    ["恥ずかしい", "xấu hổ quá"],
    ["嬉しい", "vui quá"],
    ["悲しい", "buồn"],
    ["楽しい", "vui vẻ"],
    ["苦しい", "khó chịu quá"],
    ["すごい", "kinh thật"],
    ["やばい", "nguy to rồi"],
    ["ひどい", "quá đáng"],
    ["かわいい", "dễ thương"],
    ["可愛い", "dễ thương"],
    ["綺麗", "xinh đẹp"],
    ["きれい", "đẹp"],
    ["変態", "biến thái"],
    ["バカ", "đồ ngốc"],
    ["馬鹿", "đồ ngốc"],
    ["クソ", "chết tiệt"],
    ["くそ", "chết tiệt"],
    ["ちくしょう", "khốn kiếp"],
    ["うるさい", "ồn ào quá"],
    ["黙れ", "im đi"],
    ["離せ", "buông ra"],
    ["逃げろ", "chạy mau"],
    ["見る", "nhìn"],
    ["見て", "nhìn kìa"],
    ["聞く", "nghe"],
    ["言う", "nói"],
    ["話す", "kể"],
    ["知る", "biết"],
    ["分かる", "hiểu"],
    ["わかる", "hiểu rồi"],
    ["わからない", "không hiểu"],
    ["忘れる", "quên"],
    ["思い出す", "nhớ ra"],
    ["信じる", "tin"],
    ["逃げる", "chạy trốn"],
    ["触る", "chạm vào"],
    ["触らないで", "đừng chạm vào"],
    ["動く", "cử động"],
    ["動くな", "đừng nhúc nhích"],
    ["笑う", "cười"],
    ["泣く", "khóc"],
    ["叫ぶ", "hét lên"],
    ["寝る", "ngủ"],
    ["起きる", "thức dậy"],
    ["食べる", "ăn"],
    ["飲む", "uống"],
    ["殺す", "giết"],
    ["死ぬ", "chết"],
    ["負ける", "thua"],
    ["勝つ", "thắng"],
    ["助ける", "cứu"],
    ["守る", "bảo vệ"],
    ["許す", "tha thứ"],
    ["許して", "tha cho tôi"],
    ["頼む", "xin đấy"],
    ["教えて", "nói cho biết đi"],
    ["吐く", "nôn ra"],
    ["しゃべる", "khai ra"],
    ["まてよ", "đợi đã"],
    ["わかってん", "hiểu rõ"],
    ["蹂躙", "chà đạp"],
    ["しつこい", "dai dẳng"],
    ["モテません", "không được chuộng"],
    ["あんま", "quá mức"],
    ["やぁ", "á á"],
    ["はっ", "hả"],
    ["っつ", "hự"]
  ];

  let added = 0;
  for (const [k, v] of extraJa) {
    if (!jvMap.has(k)) {
      jvMap.set(k, v);
      added++;
    }
  }
  const gzBytes = writeTsvGz(jvPath, jvMap);
  console.log(`[Nhật-Việt] ${before} -> ${jvMap.size} entries (+${added}) (${gzBytes} bytes gz)`);
}

function main() {
  const { viWords, viSyllables } = buildVietnameseValidator(DEFAULT_REPOS_DIR);
  const protectedKeys = loadProtectedKeys();
  const hvMap = enrichHanViet(DEFAULT_REPOS_DIR);
  extractThuanVietFromSources(DEFAULT_REPOS_DIR, hvMap, viWords, viSyllables, protectedKeys);
  writeCoreEverydayThuanViet();
  enrichJaVi();
}

main();
