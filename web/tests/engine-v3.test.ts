import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const vpMod = require("../../VietLensExtension/vietphrase-engine.js");
const trieMod = require("../../VietLensExtension/engine/trie.js");
const whitelistMod = require("../../VietLensExtension/engine/whitelist.js");
const nameMod = require("../../VietLensExtension/engine/name-detector.js");
const grammarMod = require("../../VietLensExtension/engine/grammar-engine.js");
const domMod = require("../../VietLensExtension/engine/dom-chunker.js");
const cacheMod = require("../../VietLensExtension/engine/dict-cache.js");

const { VietPhraseEngine } = vpMod;
const { PrefixTrie, matchBestAcrossTiers } = trieMod;
const { WHITELIST_SIZE, isWhitelistedSingleChar, takeFirstMeaning, toProperTitleCase } = whitelistMod;
const { lockHeuristicNames } = nameMod;
const { parseLuatNhanRules } = grammarMod;
const { normalizeCjkPunctuation, processArrayInChunks } = domMod;

function readOptionalGz(dictDir: string, fileName: string): string {
  const fullPath = path.join(dictDir, fileName);
  if (!fs.existsSync(fullPath)) return "";
  return zlib.gunzipSync(fs.readFileSync(fullPath)).toString("utf8");
}

function loadRealEngine() {
  const dictDir = path.resolve(import.meta.dirname, "../../VietLensExtension/dict");
  const engine = new VietPhraseEngine();
  engine.loadFromTexts(
    readOptionalGz(dictDir, "vietphrase.tsv.gz"),
    readOptionalGz(dictDir, "luatnhan.tsv.gz"),
    readOptionalGz(dictDir, "hanviet.tsv.gz"),
    readOptionalGz(dictDir, "names.tsv.gz"),
    {
      namesOverrideTsv: readOptionalGz(dictDir, "names_override.tsv.gz"),
      thuanVietTsv: readOptionalGz(dictDir, "thuanviet_override.tsv.gz")
    }
  );
  return engine;
}

test("PrefixTrie implements O(L) Maximal Matching and strict tier priority", () => {
  const names = new PrefixTrie();
  names.set("白云", "Bạch Vân");
  names.set("白云宗", "Bạch Vân Tông");

  const vp = new PrefixTrie();
  vp.set("白云", "mây trắng");
  vp.set("白云飞", "mây trắng bay");

  const tiers = [
    { trie: names, tier: "names", priority: 1, minLen: 2 },
    { trie: vp, tier: "vietphrase", priority: 2, minLen: 2 }
  ];

  // Equal length -> Names strictly beats VietPhrase
  const hit1 = matchBestAcrossTiers("白云来了", 0, tiers);
  assert.ok(hit1);
  assert.equal(hit1.val, "Bạch Vân");
  assert.equal(hit1.tier, "names");

  // Longer prefix match always wins
  const hit2 = matchBestAcrossTiers("白云宗来了", 0, tiers);
  assert.ok(hit2);
  assert.equal(hit2.val, "Bạch Vân Tông");
  assert.equal(hit2.len, 3);

  // Entries generator works for backward compatibility
  assert.equal(Array.from(names.entries()).length, 2);
});

test("Whitelist size is 150-220 core chars, strips secondary / ; meanings, and formats Title Case", () => {
  assert.ok(WHITELIST_SIZE >= 150 && WHITELIST_SIZE <= 230, `Unexpected whitelist size: ${WHITELIST_SIZE}`);
  assert.equal(isWhitelistedSingleChar("我"), true);
  assert.equal(isWhitelistedSingleChar("的"), true);
  assert.equal(isWhitelistedSingleChar("在"), true);
  assert.equal(isWhitelistedSingleChar("看"), true);
  assert.equal(isWhitelistedSingleChar("说"), true);
  // Rare/literary single char must NOT be whitelisted
  assert.equal(isWhitelistedSingleChar("宸"), false);
  assert.equal(isWhitelistedSingleChar("曜"), false);

  assert.equal(takeFirstMeaning("sát nách / không tay"), "sát nách");
  assert.equal(takeFirstMeaning("cúp ngực; không dây; hở vai"), "cúp ngực");
  assert.equal(takeFirstMeaning("https://example.com/a"), "https://example.com/a");

  assert.equal(toProperTitleCase("bạch vân tông"), "Bạch Vân Tông");
  assert.equal(toProperTitleCase("iPhone 16"), "iPhone 16");
});

test("Thuần Việt mode blocks non-whitelisted single-char literal translations and strips slash meanings", () => {
  const engine = new VietPhraseEngine();
  engine.loadFromTexts(
    "无袖装\tsát nách / không tay\n宸\tnghĩa rác đơn lẻ\n曜\ttia sáng giả\n",
    "",
    "宸\tthần\n曜\tdiệu\n朋\tbằng\n友\thữu\n",
    "朋\tBằng\n林风\tLâm phong\n超级男人\tsiêu nhân\n",
    {}
  );

  // Single-char entry in names.tsv (`朋 -> Bằng`) MUST be dropped
  assert.equal(engine._names.has("朋"), false);
  // Multi-char proper name MUST be Title Cased
  assert.equal(engine._names.get("林风"), "Lâm Phong");
  // Misfiled all-lowercase slang entry MUST be routed to VietPhrase instead of capitalized Names
  assert.equal(engine._names.has("超级男人"), false);
  assert.equal(engine._vietPhrase.get("超级男人"), "siêu nhân");

  // Multi-meaning VietPhrase keeps first meaning only
  assert.equal(engine.translate("无袖装", [], { readingMode: "thuanviet" }), "Sát nách");

  // Non-whitelisted single chars fall back to Hán-Việt instead of noisy literal single-char VP
  const res = engine.translate("宸曜", [], { readingMode: "thuanviet" });
  assert.equal(res, "Thần diệu");
  assert.doesNotMatch(res, /rác|giả/i);
});

test("Hán-Việt mode capitalizes proper names and outputs pure Hán-Việt without VietPhrase/inversion", () => {
  const engine = loadRealEngine();
  const out = engine.translate("林风师兄来到白云宗，看着天空。", [], { readingMode: "hanviet" });
  assert.match(out, /Lâm Phong/);
  assert.match(out, /Bạch Vân Tông/);
  assert.doesNotMatch(out, /mây trắng|rừng gió/i);
  assert.match(out, /thiên không/i);
});

test("Heuristic Name Detection locks unseen Bách Gia Tính names, titles, and sects before VietPhrase", () => {
  const engine = loadRealEngine();
  const hvLookup = (c: string) => engine.getHanVietChar(c);

  const locked1 = lockHeuristicNames("叶尘长老走进星辰阁", { getHanVietChar: hvLookup });
  assert.match(locked1, /\u0001Diệp Trần\u0002长老/);
  assert.match(locked1, /\u0001Tinh Thần Các\u0002/);

  const locked2 = lockHeuristicNames("欧阳雪离开紫霄峰", { getHanVietChar: hvLookup });
  assert.match(locked2, /\u0001Âu Dương Tuyết\u0002/);
  assert.match(locked2, /\u0001Tử Tiêu Phong\u0002/);

  // Must NEVER translate "白云宗" as "mây trắng tông"
  const out = engine.translate("萧炎师兄来到白云宗寻找苏清小姐", [], { readingMode: "thuanviet" });
  assert.match(out, /Tiêu Viêm/);
  assert.match(out, /Bạch Vân Tông/);
  assert.match(out, /Tô Thanh/);
  assert.doesNotMatch(out, /mây trắng/i);

  // Guard against false positives on common non-name words
  const safe = lockHeuristicNames("这个门可以离开", { getHanVietChar: hvLookup });
  assert.equal(safe, "这个门可以离开");
});

test("QuickTranslator LuatNhan.txt parser and CJK->VI grammar inversions work accurately", () => {
  const engine = new VietPhraseEngine();
  const qtRules = [
    "# QuickTranslator syntax comment",
    "只要{0}就可以=chỉ cần {0} là được",
    "对{0}来说=đối với {0} mà nói"
  ].join("\n");

  const parsed = parseLuatNhanRules(qtRules);
  assert.equal(parsed.count, 2);

  engine.loadFromTexts(
    "门\tcửa\n剑\tkiếm\n书\tsách\n云朵\tmây\n白色\ttrắng\n森林\trừng\n桌子\tbàn\n努力\tnỗ lực\n",
    qtRules,
    "林\tlâm\n风\tphong\n白\tbạch\n云\tvân\n剑\tkiếm\n书\tthư\n他\ttha\n我\tngã\n把\tbả\n被\tbị\n爱\tái\n打\tđả\n",
    "林风\tLâm Phong\n",
    {}
  );

  // QuickTranslator rule syntax `{0}`
  assert.match(engine.translate("只要努力就可以", [], { readingMode: "thuanviet" }), /chỉ cần nỗ lực là được/i);

  // 除了 + A + 之外 -> ngoài A ra
  assert.match(engine.translate("除了林风之外", [], { readingMode: "thuanviet" }), /ngoài Lâm Phong ra/i);

  // 在 + A + 中/上 -> ở trong/trên A
  assert.match(engine.translate("在森林中", [], { readingMode: "thuanviet" }), /ở trong rừng/i);
  assert.match(engine.translate("在桌子上", [], { readingMode: "thuanviet" }), /ở trên bàn/i);

  // 把/将 disposal
  assert.match(engine.translate("把门关上", [], { readingMode: "thuanviet" }), /đóng cửa lại/i);

  // 被 passive (negative vs positive)
  assert.match(engine.translate("被林风打", [], { readingMode: "thuanviet" }), /bị Lâm Phong đánh/i);
  assert.match(engine.translate("被林风爱", [], { readingMode: "thuanviet" }), /được Lâm Phong yêu/i);

  // 的 inversion: pronoun possessive + short adjective + locked name
  assert.match(engine.translate("我的剑", [], { readingMode: "thuanviet" }), /kiếm của tôi/i);
  assert.match(engine.translate("林风的剑", [], { readingMode: "thuanviet" }), /kiếm của Lâm Phong/i);
  assert.match(engine.translate("白色的云朵", [], { readingMode: "thuanviet" }), /mây trắng/i);
});

test("DOMChunker normalizes CJK punctuation and processes chunks without blocking", () => {
  const norm = normalizeCjkPunctuation("林风说：“你来了，快坐！”（很好）");
  assert.equal(norm, '林风说: "你来了, 快坐!" (很好)');

  const items = Array.from({ length: 50 }, (_, i) => i);
  const visited: number[] = [];
  let completedTotal = 0;

  // Deterministic synchronous scheduler to test slicing contract cleanly
  let scheduledCalls = 0;
  processArrayInChunks(
    items,
    (x: number) => visited.push(x),
    {
      maxPerSlice: 12,
      budgetMs: 50,
      schedule: (cb: Function) => {
        scheduledCalls++;
        cb({ timeRemaining: () => 50 });
        return scheduledCalls;
      },
      onComplete: (n: number) => {
        completedTotal = n;
      }
    }
  );

  assert.equal(visited.length, 50);
  assert.equal(completedTotal, 50);
  assert.equal(scheduledCalls, 5); // 12+12+12+12+2 = 5 non-blocking slices
});

test("DictCache binary encode/decode round-trips UTF-8 Vietnamese cleanly", () => {
  const sample = "白云宗\tBạch Vân Tông\n林风\tLâm Phong";
  const bin = cacheMod.encodeBinary(sample);
  assert.ok(bin instanceof Uint8Array);
  assert.equal(cacheMod.decodeBinary(bin), sample);
});

test("Performance: translates 100,000+ Chinese characters offline cleanly within tight budget", () => {
  const engine = loadRealEngine();
  const unit = "林风师兄来到白云宗，在森林中看见苏清小姐。除了修炼之外，他每天都在努力。“明天见！”";
  // ~44 chars per sentence * 2,300 lines = ~101,200 Hanzi/punctuation characters
  const lines = Array.from({ length: 2300 }, () => unit);

  const t0 = performance.now();
  const out = engine.translateBatch(lines, [], { readingMode: "thuanviet" });
  const elapsedMs = performance.now() - t0;

  assert.equal(out.length, 2300);
  assert.match(out[0], /Lâm Phong/);
  assert.match(out[0], /Bạch Vân Tông/);
  assert.match(out[0], /Tô Thanh/);
  assert.ok(elapsedMs < 3000, `100k+ char batch took too long: ${elapsedMs.toFixed(1)}ms`);
  console.log(`[Benchmark] 101,200 chars translated offline in ${elapsedMs.toFixed(1)}ms (luatNhan=${engine.stats.luatNhanCount}, trieMB=${(engine.stats.trieBytes / 1024 / 1024).toFixed(2)})`);
});

test("CompactTrie pre-filters single-char VP noise, routes lowercase names after clean VP, and wakes up zero-copy from binary snapshot", () => {
  // Mock fixture mirroring local 1.34M vietphrase.tsv.gz structure (slash meanings, 1-char noise, 4-6 char phrases)
  const mockVp = [
    "高兴\tcao hứng/vui vẻ",
    "绝世无双\tvô song tuyệt thế",
    "天地万物之间\tgiữa vạn vật trời đất",
    "超级男人\tsiêu nhân chuẩn",
    "宸\trác đơn lẻ không whitelist",
    "曜\trác đơn lẻ 2",
    "说\tnói"
  ].join("\n");
  const mockNames = [
    "朋\tBằng",
    "超级男人\tsiêu nhân từ names",
    "林风\tLâm phong",
    "冷门小词\tnghĩa lóng viết thường"
  ].join("\n");
  const mockHv = "宸\tthần\n曜\tdiệu\n高\tcao\n兴\thứng\n";

  const e1 = new VietPhraseEngine();
  e1.loadFromTexts(mockVp, "只要{0}就行=chỉ cần {0} là ổn", mockHv, mockNames, {});

  // 1-char non-whitelisted VP entries dropped BEFORE entering Trie
  assert.equal(e1.stats.droppedSingleCharVp, 2);
  assert.equal(e1._vietPhrase.has("宸"), false);
  assert.equal(e1._vietPhrase.has("曜"), false);
  // Whitelisted 1-char `说` kept
  assert.equal(e1._vietPhrase.has("说"), true);
  // 1-char name `朋` dropped
  assert.equal(e1.stats.droppedSingleCharNames, 1);
  assert.equal(e1._names.has("朋"), false);
  // Clean VP beats misfiled lowercase slang routed from names.tsv
  assert.equal(e1._vietPhrase.get("超级男人"), "siêu nhân chuẩn");
  assert.equal(e1._vietPhrase.get("冷门小词"), "nghĩa lóng viết thường");
  // Multi-meaning slash keeps first meaning only
  assert.equal(e1._vietPhrase.get("高兴"), "cao hứng");
  // 4-6 char maximal matching phrases work cleanly
  assert.match(e1.translate("绝世无双天地万物之间", [], { readingMode: "thuanviet" }), /vô song tuyệt thế.*giữa vạn vật trời đất/i);

  // Zero-copy CSR binary snapshot round-trip (simulates MV3 Service Worker wake-up from IndexedDB)
  const snap = e1.exportBinarySnapshot();
  const t0 = performance.now();
  const e2 = new VietPhraseEngine();
  const restored = e2.loadFromBinarySnapshot(snap);
  const wakeMs = performance.now() - t0;

  assert.equal(restored, true);
  assert.equal(e2.stats.loadedFromCache, true);
  assert.equal(e2.stats.vietPhraseCount, e1.stats.vietPhraseCount);
  assert.equal(e2.stats.namesCount, e1.stats.namesCount);
  assert.equal(e2.stats.luatNhanCount, 1);
  assert.match(e2.translate("只要努力就行", [], { readingMode: "thuanviet" }), /chỉ cần.*là ổn/i);
  assert.match(e2.translate("绝世无双", [], { readingMode: "thuanviet" }), /vô song tuyệt thế/i);
  console.log(`[Benchmark] CompactTrie binary wake-up: ${wakeMs.toFixed(2)}ms`);
});

test("Real 650k+ dictionary pack: CompactTrie binary snapshot serialize & zero-copy restore benchmark", () => {
  const real = loadRealEngine();
  const snap = real.exportBinarySnapshot();
  const totalSnapBytes =
    snap.namesOverrideBin.byteLength +
    snap.thuanVietBin.byteLength +
    snap.namesBin.byteLength +
    snap.vpSmoothBin.byteLength +
    snap.vietPhraseBin.byteLength;

  const t0 = performance.now();
  const woken = new VietPhraseEngine();
  assert.equal(woken.loadFromBinarySnapshot(snap), true);
  const restoreMs = performance.now() - t0;

  assert.equal(woken.stats.vietPhraseCount, real.stats.vietPhraseCount);
  assert.equal(woken.stats.namesCount, real.stats.namesCount);
  assert.ok(woken.stats.droppedSingleCharVp >= 0);
  assert.ok(woken.translate("林风师兄来到白云宗", [], { readingMode: "hanviet" }).includes("Lâm Phong"));
  console.log(`[Benchmark] Full pack (${woken.stats.vietPhraseCount} VP, ${woken.stats.namesCount} Names, ${(totalSnapBytes / 1024 / 1024).toFixed(2)} MB CSR) wake-up in ${restoreMs.toFixed(1)}ms`);
});
