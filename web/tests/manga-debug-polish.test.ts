import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const TP = require("../../VietLensExtension/manga/translation-pipeline.js");

const readExt = (rel: string) =>
  fs.readFileSync(path.resolve(import.meta.dirname, "../../VietLensExtension", rel), "utf8");

test("MANGA_JP_VI_POLISH_SYSTEM_PROMPT matches exact strict JP->VI contract", () => {
  const prompt = TP.MANGA_JP_VI_POLISH_SYSTEM_PROMPT;
  assert.match(prompt, /biên tập viên lời thoại truyện tranh Nhật → Việt/);
  assert.match(prompt, /"id": <số>, "jp_text": "<câu gốc nếu có>", "draft_vi": "<bản dịch thô offline>"/);
  assert.match(prompt, /"id": <số>, "polished_vi": "<bản đã làm mượt>"/);
  assert.match(prompt, /KHÔNG gộp 2 phần tử thành 1/);
  assert.match(prompt, /KHÔNG tách 1 phần tử thành 2/);
  assert.match(prompt, /KHÔNG bỏ sót hoặc đảo vị trí `id`/);
  assert.match(prompt, /"polished_vi": ""/);
});

test("buildMangaPolishRequest sends strict integer-ID JSON array with jp_text and draft_vi", () => {
  const req = TP.buildMangaPolishRequest([
    { id: 0, jp_text: "待ってよ！", raw_vi_text: "Đợi đã nào!" },
    { id: 1, sourceText: "行かないで…", translatedText: "Đừng đi mà..." },
    { id: 2, jp_text: "ノイズ", raw_vi_text: "" }
  ]);
  assert.deepEqual(req.expectedIds, [0, 1, 2]);
  const parsed = JSON.parse(req.userPrompt);
  assert.deepEqual(parsed, [
    { id: 0, jp_text: "待ってよ！", draft_vi: "Đợi đã nào!" },
    { id: 1, jp_text: "行かないで…", draft_vi: "Đừng đi mà..." },
    { id: 2, jp_text: "ノイズ", draft_vi: "" }
  ]);
  assert.equal(req.systemInstruction, TP.MANGA_JP_VI_POLISH_SYSTEM_PROMPT);
});

test("parseMangaPolishResponse: exact out-of-order match maps strictly by integer id without shifting", () => {
  const expected = [
    { id: 0, jp_text: "待って", draft_vi: "Đợi chút" },
    { id: 1, jp_text: "何？", draft_vi: "Cái gì?" },
    { id: 2, jp_text: "", draft_vi: "" }
  ];
  const raw = JSON.stringify([
    { id: 2, polished_vi: "" },
    { id: 0, polished_vi: "Khoan đã!" },
    { id: 1, polished_vi: "Hả?" }
  ]);
  const res = TP.parseMangaPolishResponse(raw, expected);
  assert.equal(res.exactMatch, true);
  assert.equal(res.errors.length, 0);
  assert.equal(res.resolvedById.get(0), "Khoan đã!");
  assert.equal(res.resolvedById.get(1), "Hả?");
  assert.equal(res.resolvedById.get(2), "");
});

test("parseMangaPolishResponse: missing, duplicate, extra, and wrong-type IDs never shift indices", () => {
  const expected = [
    { id: 0, jp_text: "A", draft_vi: "bản thô 0" },
    { id: 1, jp_text: "B", draft_vi: "bản thô 1" },
    { id: 2, jp_text: "C", draft_vi: "bản thô 2" },
    { id: 3, jp_text: "D", draft_vi: "bản thô 3" }
  ];
  const raw = [
    "```json",
    JSON.stringify([
      { id: 0, polished_vi: "bản mượt 0" },
      { id: 1, polished_vi: "trùng lần 1" },
      { id: 1, polished_vi: "trùng lần 2" },
      { id: 99, polished_vi: "thừa ID" },
      { id: "2", polished_vi: "sai kiểu chuỗi" }
    ]),
    "```"
  ].join("\n");

  const res = TP.parseMangaPolishResponse(raw, expected);
  assert.equal(res.exactMatch, false);
  assert.deepEqual(res.validIds, [0]);
  assert.deepEqual(res.duplicateIds, [1]);
  assert.deepEqual(res.extraIds, [99]);
  assert.ok(res.missingIds.includes(1));
  assert.ok(res.missingIds.includes(2));
  assert.ok(res.missingIds.includes(3));
  // Valid ID 0 updated; duplicate/missing/invalid keep exact raw draft_vi without shifting
  assert.equal(res.resolvedById.get(0), "bản mượt 0");
  assert.equal(res.resolvedById.get(1), "bản thô 1");
  assert.equal(res.resolvedById.get(2), "bản thô 2");
  assert.equal(res.resolvedById.get(3), "bản thô 3");
});

test("parseMangaPolishResponse: corrupted JSON falls back cleanly to raw draft_vi per ID", () => {
  const expected = [
    { id: 0, jp_text: "はい", draft_vi: "Vâng" },
    { id: 1, jp_text: "いいえ", draft_vi: "Không" }
  ];
  const res = TP.parseMangaPolishResponse("Sorry, I cannot do that", expected);
  assert.equal(res.ok, false);
  assert.equal(res.exactMatch, false);
  assert.deepEqual(res.validIds, []);
  assert.equal(res.resolvedById.get(0), "Vâng");
  assert.equal(res.resolvedById.get(1), "Không");
});

test("Layer 1 & Layer 2 integration guards in background.js, content.js, content.css", () => {
  const bg = readExt("background.js");
  const cs = readExt("content.js");
  const css = readExt("content.css");

  // 1) Opt-in debug flag defaults to false and generates all 3 debug artifacts when ON
  assert.match(bg, /debugMangaPipeline:\s*false/);
  assert.match(bg, /"01_detect_overlay\.png":\s*overlayDataUrl/);
  assert.match(bg, /"02_debug_map\.json":\s*JSON\.stringify\(debugMap/);
  assert.match(bg, /"03_polish_raw\.txt":\s*rawLines\.join\("\\n"\)/);

  // 2) Clean overlays run for ALL comic pages (including Layer 1 offline!)
  assert.match(bg, /const cleanOverlays =\s*imageSceneMode === "comic" && blocks\.length > 0/);

  // 3) Japanese manga routes through Layer 1 -> Layer 2 strict integer-ID polish (not Vision-First re-detect)
  assert.match(bg, /sourceLang !== "ja"/);
  assert.match(bg, /useStrictJpViPolish/);
  assert.match(bg, /MANGA_JP_VI_POLISH_SCHEMA/);

  // 4) Vertical JP dilation expanded & text_bbox separated from bubble_bbox
  assert.match(bg, /dx \* dx \+ dy \* dy > 9/);
  assert.match(bg, /text_bbox:\s*remappedTextBbox\.bbox/);
  assert.match(bg, /bubble_bbox:\s*remappedBubble/);

  // 5) Content renderer separates text_bbox vs bubble_bbox, raises readable minFont, and unifies stroke styling
  assert.match(cs, /var hardMinFont = isTinyBox \? 5\.5 : 7\.0;/);
  assert.match(cs, /var minFont = isTinyBox \? 6\.0 : isSmallBox \? 8\.0 : 9\.5;/);
  assert.match(cs, /var useOutlineStroke = isSfx \|\| \(!isFlatPaperBubble && \(hasTeleaWipe \|\| isUnboxedArtworkText\)\);/);
  assert.match(cs, /data-render-branch/);
  assert.match(cs, /globalThis\.__VIETLENS_LAST_DEBUG__/);

  // 6) CSS keeps stroke off flat bubbles and enables it only via .vl-bubble-outline-stroke
  assert.match(css, /\.vl-ext-img-bubble\.vl-bubble-outline-stroke/);
  assert.match(css, /\.vl-ext-img-bubble\.vl-bubble-no-stroke/);
  assert.doesNotMatch(css, /\.vl-ext-img-bubble\.vl-box-scream\s*\{[^}]*-webkit-text-stroke:\s*1\.5px/);

  // 7) Deep audit guards: Gemini rawText, OpenAI array mode (no json_object constraint), cache/storage safety, multi-utterance guard
  assert.match(bg, /return\s*\{\s*data:\s*parseJsonSafe\(text\),\s*rawText:\s*text,\s*model\s*\}/);
  assert.match(bg, /if\s*\(!expectArray\)\s*\{\s*reqBody\.response_format\s*=\s*\{\s*type:\s*"json_object"\s*\}/);
  assert.match(bg, /expectArray:\s*true/);
  assert.match(bg, /cleanOverlays:\s*cachedOverlays/);
  assert.match(bg, /delete\s+light\._ocrLineBoxesFull/);
  assert.match(cs, /isSingleUtteranceBubble/);

  const mu = readExt("manga-utils.js");
  assert.match(mu, /merged\.text_bbox\s*=/);
  assert.match(mu, /merged\._ocrLineBoxesFull\s*=/);
});

test("parseMangaPolishResponse: rejects empty polished_vi overwriting valid non-empty draft_vi while keeping empty noise empty", () => {
  const expected = [
    { id: 0, jp_text: "待ってよ！", draft_vi: "Đợi đã nào!" },
    { id: 1, jp_text: "ノイズ", draft_vi: "" }
  ];
  const raw = JSON.stringify([
    { id: 0, polished_vi: "" },
    { id: 1, polished_vi: "" }
  ]);
  const res = TP.parseMangaPolishResponse(raw, expected);
  assert.equal(res.exactMatch, false);
  assert.deepEqual(res.validIds, [1]);
  assert.ok(res.missingIds.includes(0));
  assert.equal(res.resolvedById.get(0), "Đợi đã nào!");
  assert.equal(res.resolvedById.get(1), "");
});

