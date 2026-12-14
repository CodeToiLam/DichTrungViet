#!/usr/bin/env node
/**
 * Imports ACGN / Pixiv / NSFW tags & anime/game characters/works from
 * `wangjue520/danbooru-zh-dict` (`danbooru_zh_dict.csv`), producing:
 *   1) scripts/danbooru_acgn_expanded.txt (merged into thuanviet_override.tsv.gz)
 *   2) VietLensExtension/dict/names_override.tsv.gz (base + popular characters & works)
 *
 * Usage:
 *   node scripts/import-public-dicts.mjs [path/to/danbooru_zh_dict.csv]
 */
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

const defaultCsvPaths = [
  process.argv[2],
  path.join(rootDir, "danbooru_zh_dict.csv"),
  "C:\\Users\\tungPC\\.gemini\\antigravity\\brain\\0942dc1d-bf9b-4e1a-a152-4699e61d5b9a\\scratch\\dict_sources\\danbooru-zh-dict\\dist\\danbooru_zh_dict.csv"
].filter(Boolean);

const csvPath = defaultCsvPaths.find((p) => fs.existsSync(p));
if (!csvPath) {
  console.error("Could not find danbooru_zh_dict.csv. Pass its path as argv[2].");
  process.exit(1);
}

function countHanzi(str) {
  let c = 0;
  for (let i = 0; i < str.length; i++) {
    if (isHanziCode(str.charCodeAt(i))) c++;
  }
  return c;
}

function parseCsvRow(line) {
  const cols = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cols.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  cols.push(cur);
  return cols;
}

function loadExistingKeysSet(gzPath) {
  if (!fs.existsSync(gzPath)) return new Set();
  const txt = zlib.gunzipSync(fs.readFileSync(gzPath)).toString("utf8");
  const set = new Set();
  for (const line of txt.split(/\r?\n/)) {
    const tab = line.indexOf("\t");
    if (tab > 0) set.add(line.slice(0, tab).trim());
  }
  return set;
}

// ============================================================================
// 1. COMPREHENSIVE DANBOORU TAG -> NATURAL VIETNAMESE MAP & COMPOSER
// ============================================================================

const DIRECT_TAG_VI = {
  // People / counts
  "1girl": "1 cô gái",
  "2girls": "2 cô gái",
  "3girls": "3 cô gái",
  "4girls": "4 cô gái",
  "5girls": "5 cô gái",
  "6+girls": "nhiều cô gái",
  "multiple_girls": "nhiều cô gái",
  "1boy": "1 chàng trai",
  "2boys": "2 chàng trai",
  "multiple_boys": "nhiều chàng trai",
  "solo": "một mình",
  "1other": "1 nhân vật khác",
  "couple": "cặp đôi",

  // Meta / Pixiv / Comic format
  "highres": "độ phân giải cao",
  "absurdres": "siêu nét (4K+)",
  "incredibly_absurdres": "cực kỳ sắc nét",
  "lowres": "độ phân giải thấp",
  "commentary_request": "chờ dịch ghi chú",
  "commentary": "ghi chú tác giả",
  "english_commentary": "ghi chú tiếng Anh",
  "chinese_commentary": "ghi chú tiếng Trung",
  "untranslatable_commentary": "ghi chú không cần dịch",
  "bad_id": "nguồn lỗi",
  "bad_pixiv_id": "link Pixiv hỏng",
  "translated": "đã dịch",
  "translation_request": "cần dịch",
  "comic": "truyện tranh",
  "4koma": "truyện 4 khung",
  "doujinshi": "truyện đồng nhân (doujinshi)",
  "cover": "trang bìa",
  "monochrome": "trắng đen",
  "greyscale": "thang xám",
  "sketch": "phác thảo",
  "lineart": "nét vẽ (lineart)",
  "pixel_art": "tranh pixel",
  "chibi": "chibi",
  "wallpaper": "hình nền",
  "official_art": "tranh chính thức",
  "fanart": "tranh fanart",
  "game_asset": "tài nguyên game",
  "simple_background": "nền đơn giản",
  "transparent_background": "nền trong suốt",
  "gradient_background": "nền chuyển sắc",
  "pattern_background": "nền họa tiết",
  "blurry": "mờ nhòe",
  "blurry_background": "xóa phông",
  "depth_of_field": "hiệu ứng chiều sâu",
  "watermark": "dính watermark",
  "signature": "chữ ký tác giả",
  "artist_name": "tên họa sĩ",

  // Censorship & R18 / NSFW Core
  "uncensored": "không che (uncensored)",
  "censored": "có che",
  "mosaic_censoring": "che mờ ô vuông (mosaic)",
  "bar_censor": "che bằng thanh đen",
  "light_censoring": "che bằng tia sáng",
  "steam_censoring": "che bằng hơi nước",
  "convenient_censoring": "che khéo (không lộ)",
  "nsfw": "18+ (NSFW)",
  "r18": "18+",
  "nude": "khỏa thân",
  "completely_nude": "khỏa thân hoàn toàn",
  "topless": "cởi trần phần trên",
  "bottomless": "không mặc đồ dưới",
  "half-undressed": "cởi một nửa",
  "undressing": "đang cởi đồ",
  "clothes_lift": "vén áo",
  "skirt_lift": "vén váy",
  "dress_lift": "vén váy",
  "shirt_lift": "vén áo sơ mi",
  "clothes_pull": "kéo áo",
  "torn_clothes": "quần áo rách",
  "disheveled": "xộc xệch",
  "wet": "ướt sũng",
  "wet_clothes": "quần áo ướt",
  "steam": "hơi nước",
  "sweat": "mồ hôi",
  "sweatdrop": "giọt mồ hôi",
  "flying_sweatdrops": "văng giọt mồ hôi",
  "saliva": "nước bọt",
  "drooling": "chảy nước miếng",

  // Anatomy & Breasts / NSFW Body Parts
  "breasts": "vòng một",
  "flat_chest": "ngực phẳng (lép)",
  "small_breasts": "ngực nhỏ",
  "medium_breasts": "ngực vừa",
  "large_breasts": "ngực lớn",
  "huge_breasts": "ngực khủng",
  "gigantic_breasts": "ngực siêu khủng",
  "cleavage": "khe ngực",
  "cleavage_cutout": "áo khoét ngực",
  "sideboob": "lộ mép ngực",
  "underboob": "lộ chân ngực",
  "breasts_out": "lộ hết ngực",
  "one_breast_out": "lộ một bên ngực",
  "nipples": "núm vú",
  "covered_nipples": "hằn núm vú qua áo",
  "erect_nipples": "núm vú cương cứng",
  "areola": "quầng vú",
  "areola_slip": "hở quầng vú",
  "nipple_slip": "lộ núm vú",
  "bouncing_breasts": "ngực nảy",
  "breast_grab": "bóp ngực",
  "breast_press": "ép ngực",
  "navel": "rốn",
  "covered_navel": "hằn rốn qua áo",
  "midriff": "eo trần",
  "collarbone": "xương quai xanh",
  "armpits": "nách",
  "thighs": "đùi",
  "thick_thighs": "đùi mật",
  "thigh_gap": "khe đùi",
  "ass": "mông",
  "hips": "hông",
  "wide_hips": "hông nở",
  "cameltoe": "hằn khe",
  "pussy": "chỗ kín nữ",
  "pussy_juice": "dịch tình ái",
  "spread_pussy": "banh chỗ kín",
  "penis": "dương vật",
  "erection": "cương cứng",
  "veiny_penis": "dương vật nổi gân",
  "testicles": "tinh hoàn",
  "anus": "hậu môn",
  "feet": "bàn chân",
  "barefoot": "chân trần",
  "soles": "lòng bàn chân",
  "toes": "ngón chân",
  "pectorals": "cơ ngực",
  "abs": "cơ bụng",

  // NSFW Acts, Positions & Fetishes
  "sex": "làm tình",
  "group_sex": "làm tình tập thể",
  "threesome": "chơi ba",
  "gangbang": "tập thể",
  "orgy": "tiệc sex tập thể",
  "sex_from_behind": "tư thế doggy",
  "doggystyle": "tư thế doggy",
  "missionary": "tư thế truyền thống",
  "cowgirl_position": "cưỡi ngựa (cowgirl)",
  "reverse_cowgirl_position": "cưỡi ngựa quay lưng",
  "mating_press": "tư thế ép hông",
  "straddling": "ngồi dạng chân lên người",
  "spread_legs": "dạng rộng hai chân",
  "after_sex": "sau khi làm tình",
  "clothed_sex": "làm tình nguyên đồ",
  "cum": "tinh dịch",
  "ejaculation": "xuất tinh",
  "cum_in_pussy": "xuất trong",
  "creampie": "xuất trong",
  "cum_on_body": "bắn lên người",
  "cum_on_breasts": "bắn lên ngực",
  "cum_on_face": "bắn lên mặt",
  "facial": "bắn lên mặt",
  "bukkake": "bắn đầy mặt/người",
  "cumdrip": "trào tinh dịch",
  "excessive_cum": "cực nhiều tinh dịch",
  "oral": "bú mút (oral)",
  "fellatio": "thổi kèn (blowjob)",
  "deepthroat": "ngậm sâu cổ họng",
  "irrumatio": "thúc họng",
  "cunnilingus": "vét máng",
  "paizuri": "kẹp ngực (paizuri)",
  "handjob": "sục tay",
  "footjob": "dùng chân kích thích",
  "thigh_sex": "kẹp đùi",
  "fingering": "móc tay",
  "masturbation": "thủ dâm",
  "female_masturbation": "nữ tự sướng",
  "anal": "chơi cửa sau (anal)",
  "anal_sex": "quan hệ cửa sau",
  "double_penetration": "hai lỗ cùng lúc",
  "sex_toy": "đồ chơi người lớn",
  "vibrator": "máy rung",
  "dildo": "dương vật giả",
  "anal_beads": "chuỗi hạt cửa sau",
  "egg_vibrator": "trứng rung",
  "nipple_clamps": "kẹp đầu ti",
  "orgasm": "lên đỉnh",
  "forced_orgasm": "ép lên đỉnh",
  "multiple_orgasms": "lên đỉnh liên tục",
  "ahegao": "mặt phê lòi mắt (ahegao)",
  "rolling_eyes": "trợn ngược mắt",
  "tongue_out": "lè lưỡi",
  "futanari": "futanari (futa)",
  "netorare": "NTR (cắm sừng)",
  "cheating": "ngoại tình",
  "cuckold": "bị cắm sừng",
  "yuri": "bách hợp (yuri)",
  "yaoi": "đam mỹ (BL)",
  "bara": "trai cơ bắp (bara)",
  "harem": "hậu cung",
  "loli": "loli",
  "shota": "shota",
  "trap": "giả gái (trap)",
  "otoko_no_ko": "trai xinh giả gái",
  "crossdressing": "giả trang khác giới",
  "milf": "quý cô quyến rũ (MILF)",
  "lactation": "tiết sữa",
  "breastfeeding": "cho bú sữa",
  "pregnant": "mang thai",
  "impregnation": "làm có bầu",
  "stomach_bulge": "bụng đội lên",
  "x-ray": "nhìn xuyên thấu (X-ray)",
  "cross-section": "mặt cắt bên trong",
  "internal_cumshot": "cảnh bắn vào trong",
  "bondage": "trói buộc (bondage)",
  "bdsm": "BDSM",
  "shibari": "trói nghệ thuật (shibari)",
  "rope": "dây thừng",
  "restrained": "bị trói",
  "handcuffs": "còng tay",
  "shackles": "xiềng xích",
  "blindfold": "bịt mắt",
  "gag": "bịt miệng",
  "ball_gag": "bịt miệng bóng tròn",
  "collar": "vòng cổ",
  "leash": "dây xích cổ",
  "spanking": "đánh mông",
  "whip": "roi da",
  "tentacles": "xúc tu",
  "slime": "chất nhờn (slime)",
  "groping": "sờ soạng",
  "molestation": "sàm sỡ",
  "chikan": "sàm sỡ nơi công cộng",
  "rape": "cưỡng hiếp",
  "mind_break": "suy sụp tâm lý",
  "mind_control": "khống chế tâm trí",
  "hypnosis": "thôi miên",
  "corruption": "sa đọa",
  "corruption_magic": "ma pháp sa đọa",
  "time_stop": "ngưng đọng thời gian",
  "exhibitionism": "thích khoe thân",
  "public_use": "dùng chung công khai",
  "voyeurism": "nhìn trộm",
  "peeping": "nhìn lén",
  "incest": "loạn luân",
  "female_domination": "nữ thống trị (femdom)",
  "male_focus": "tập trung nhân vật nam",
  "male_pov": "góc nhìn nam",
  "female_pov": "góc nhìn nữ",
  "pov": "góc nhìn thứ nhất (POV)",
  "embarrassed": "xấu hổ",
  "upskirt": "góc nhìn dưới váy",
  "pantyshot": "lộ quần lót",
  "no_panties": "không mặc quần lót",
  "no_bra": "không mặc áo ngực",
  "bra_pull": "kéo áo ngực",
  "panties_aside": "vén quần lót sang bên",
  "panties_around_one_leg": "quần lót vướng 1 chân",

  // Underwear / Swimwear / Costumes
  "underwear": "đồ lót",
  "underwear_only": "chỉ mặc đồ lót",
  "lingerie": "đồ lót gợi cảm",
  "panties": "quần lót",
  "bra": "áo ngực",
  "bikini": "bikini",
  "micro_bikini": "bikini siêu nhỏ",
  "sling_bikini": "bikini dây chữ V",
  "side-tie_bikini_bottom": "quần bikini buộc dây hông",
  "swimsuit": "đồ bơi",
  "school_swimsuit": "đồ bơi học sinh (sukumizu)",
  "one-piece_swimsuit": "đồ bơi liền thân",
  "competitive_swimsuit": "đồ bơi thi đấu",
  "leotard": "đồ bó sát liền thân",
  "strapless_leotard": "đồ bó không dây",
  "bodysuit": "đồ bó toàn thân (bodysuit)",
  "plugsuit": "đồ bó phi công",
  "bunny_girl": "gái thỏ (bunny girl)",
  "playboy_bunny": "trang phục bunny girl",
  "maid": "hầu gái",
  "maid_headdress": "mũ hầu gái",
  "maid_apron": "tạp dề hầu gái",
  "waist_apron": "tạp dề ngang eo",
  "school_uniform": "đồng phục học sinh",
  "serafuku": "đồng phục thủy thủ",
  "sailor_collar": "cổ áo thủy thủ",
  "detached_collar": "cổ áo rời",
  "wing_collar": "cổ áo cánh",
  "collared_shirt": "áo sơ mi có cổ",
  "shirt": "áo sơ mi",
  "t-shirt": "áo thun",
  "sweater": "áo len",
  "ribbed_sweater": "áo len tăm",
  "turtleneck": "áo cổ lọ",
  "hoodie": "áo hoodie",
  "jacket": "áo khoác",
  "coat": "áo choàng dài",
  "blazer": "áo vest",
  "dress": "váy liền",
  "strapless_dress": "váy cúp ngực",
  "wedding_dress": "váy cưới",
  "china_dress": "sườn xám",
  "cheongsam": "sườn xám",
  "kimono": "kimono",
  "yukata": "yukata",
  "miko": "nữ vu (miko)",
  "nun": "nữ tu",
  "nurse": "y tá",
  "idol": "thần tượng (idol)",
  "magical_girl": "ma pháp thiếu nữ",
  "skirt": "chân váy",
  "pleated_skirt": "váy xếp ly",
  "miniskirt": "váy siêu ngắn",
  "shorts": "quần ngắn",
  "short_shorts": "quần siêu ngắn",
  "denim_shorts": "quần short bò",
  "pants": "quần dài",
  "jeans": "quần jeans",
  "thighhighs": "tất qua gối",
  "single_thighhigh": "một bên tất qua gối",
  "striped_thighhighs": "tất qua gối kẻ sọc",
  "pantyhose": "tất quần",
  "fishnets": "tất lưới",
  "fishnet_pantyhose": "tất quần lưới",
  "kneehighs": "tất tới đầu gối",
  "socks": "tất (vớ)",
  "loose_socks": "tất ống rộng",
  "garter_straps": "dây nịt tất",
  "garter_belt": "đai nịt tất",
  "thigh_strap": "vòng đeo đùi",
  "thigh_boots": "bốt cao quá gối",
  "boots": "giày bốt",
  "high_heels": "giày cao gót",
  "shoes": "giày",
  "loafers": "giày lười học sinh",
  "gloves": "găng tay",
  "fingerless_gloves": "găng tay hở ngón",
  "elbow_gloves": "găng tay dài quá khuỷu",
  "glasses": "kính mắt",
  "sunglasses": "kính râm",
  "choker": "vòng cổ choker",
  "jewelry": "trang sức",
  "earrings": "khuyên tai",
  "necklace": "vòng cổ",
  "ribbon": "ruy băng",
  "bow": "nơ",
  "hair_ribbon": "ruy băng buộc tóc",
  "hair_bow": "nơ cài tóc",
  "hair_ornament": "phụ kiện tóc",
  "hairclip": "kẹp tóc",
  "hairband": "băng đô",
  "hat": "mũ",
  "beret": "mũ nồi",
  "cap": "mũ lưỡi trai",
  "strapless": "cúp ngực / không dây",
  "bare_shoulders": "hở vai",
  "off_shoulder": "trễ vai",
  "sleeveless": "sát nách / không tay",
  "long_sleeves": "tay dài",
  "short_sleeves": "tay ngắn",
  "wide_sleeves": "tay áo rộng",
  "striped_clothes": "đồ kẻ sọc",
  "floral_print": "họa tiết hoa",
  "buttons": "cúc áo",
  "zipper": "khóa kéo",
  "tassel": "tua rua",
  "frills": "diềm bèo",
  "lace": "ren",

  // Hair, Eyes, Species & Monster Girl
  "hair_between_eyes": "tóc mái rũ giữa mắt",
  "bangs": "tóc mái",
  "blunt_bangs": "mái bằng",
  "parted_bangs": "mái rẽ ngôi",
  "swept_bangs": "mái hất sang bên",
  "sidelocks": "tóc mai hai bên",
  "ahoge": "cọng tóc ngố (ahoge)",
  "twintails": "tóc hai chùm",
  "low_twintails": "tóc hai chùm thấp",
  "short_twintails": "tóc hai chùm ngắn",
  "ponytail": "tóc đuôi ngựa",
  "side_ponytail": "tóc buộc lệch bên",
  "high_ponytail": "tóc đuôi ngựa cao",
  "braid": "tóc tết",
  "twin_braids": "hai bím tóc tết",
  "side_braid": "tóc tết một bên",
  "hair_bun": "tóc búi",
  "double_bun": "tóc búi hai bên",
  "drill_hair": "tóc xoăn lọn mũi khoan",
  "messy_hair": "tóc rối",
  "floating_hair": "tóc bay bồng bềnh",
  "multicolored_hair": "tóc nhuộm nhiều màu",
  "two-tone_hair": "tóc hai màu",
  "gradient_hair": "tóc ombre chuyển màu",
  "inner_color_hair": "tóc nhuộm gáy",
  "pointy_ears": "tai nhọn (elf)",
  "elf": "tiên tộc (elf)",
  "animal_ears": "tai thú",
  "cat_ears": "tai mèo",
  "fox_ears": "tai cáo",
  "dog_ears": "tai chó",
  "wolf_ears": "tai sói",
  "bunny_ears": "tai thỏ",
  "rabbit_ears": "tai thỏ",
  "horse_ears": "tai ngựa",
  "tail": "đuôi",
  "cat_tail": "đuôi mèo",
  "fox_tail": "đuôi cáo",
  "demon_tail": "đuôi quỷ",
  "dragon_tail": "đuôi rồng",
  "horns": "sừng",
  "demon_horns": "sừng quỷ",
  "wings": "cánh",
  "angel_wings": "cánh thiên thần",
  "demon_wings": "cánh quỷ",
  "bat_wings": "cánh dơi",
  "halo": "vòng hào quang",
  "monster_girl": "thiếu nữ quái vật",
  "succubus": "nữ quỷ dâm dục (succubus)",
  "vampire": "ma cà rồng",
  "android": "người máy (android)",
  "robot": "người máy",
  "mecha": "người máy khổng lồ (mecha)",

  // Expressions & Framing
  "smile": "mỉm cười",
  "grin": "cười toe toét",
  "smirk": "cười nhếch mép",
  "evil_smile": "cười nham hiểm",
  "seductive_smile": "cười quyến rũ",
  "blush": "đỏ mặt",
  "light_blush": "ửng hồng nhẹ",
  "nose_blush": "đỏ chóp mũi",
  "blush_stickers": "vệt đỏ má anime",
  "full-face_blush": "đỏ bừng cả mặt",
  "open_mouth": "há miệng",
  "closed_mouth": "ngậm miệng",
  "closed_eyes": "nhắm mắt",
  "one_eye_closed": "nháy một mắt",
  "wink": "nháy mắt",
  "half-closed_eyes": "mắt lim dim",
  "narrowed_eyes": "nheo mắt",
  "wide-eyed": "trợn tròn mắt",
  "heart-shaped_pupils": "đồng tử hình trái tim",
  "tears": "nước mắt",
  "crying": "đang khóc",
  "looking_at_viewer": "nhìn thẳng ống kính",
  "looking_back": "ngoái lại nhìn",
  "looking_away": "nhìn đi chỗ khác",
  "looking_to_the_side": "nhìn sang bên",
  "looking_up": "ngước nhìn lên",
  "looking_down": "cúi nhìn xuống",
  "standing": "đứng",
  "sitting": "ngồi",
  "lying": "nằm",
  "on_back": "nằm ngửa",
  "on_stomach": "nằm sấp",
  "on_side": "nằm nghiêng",
  "kneeling": "quỳ",
  "all_fours": "chống bốn chi",
  "squatting": "ngồi xổm",
  "floating": "lơ lửng",
  "jumping": "nhảy lên",
  "full_body": "toàn thân",
  "upper_body": "nửa thân trên",
  "cowboy_shot": "góc máy ngang đùi",
  "portrait": "chân dung",
  "close-up": "cận cảnh",
  "from_behind": "từ phía sau",
  "from_above": "từ trên xuống",
  "from_below": "từ dưới lên",
  "dutch_angle": "góc máy nghiêng",
  "holding": "đang cầm",
  "hug": "ôm",
  "kiss": "hôn",
  "french_kiss": "hôn sâu",
  "hand_to_own_mouth": "đưa tay lên miệng",
  "arms_behind_back": "chắp tay sau lưng",
  "arms_up": "giơ tay lên",
  "peace_sign": "giơ tay chữ V",
  "heart": "trái tim",
  "flower": "bông hoa",
  "grass": "bãi cỏ",
  "sky": "bầu trời",
  "cloud": "đám mây",
  "night": "ban đêm",
  "sunset": "hoàng hôn",
  "indoors": "trong nhà",
  "outdoors": "ngoài trời",
  "bedroom": "phòng ngủ",
  "bathroom": "phòng tắm",
  "classroom": "lớp học",
  "beach": "bãi biển",
  "tsundere": "tsundere",
  "yandere": "yandere",
  "kuudere": "kuudere",
  "feet_out_of_frame": "chân ngoài khung hình",
  "ass_visible_through_thighs": "lộ mông qua khe đùi",
  "dark_skin": "da ngăm",
  "tan": "da rám nắng",
  "tanlines": "vết cháy nắng đồ bơi",
  "shiny_skin": "da bóng mượt",
  "thigh_high_boots": "bốt cao quá gối"
};

const COLOR_MAP = {
  black: "đen",
  white: "trắng",
  red: "đỏ",
  blue: "xanh dương",
  light_blue: "xanh da trời",
  dark_blue: "xanh đậm",
  aqua: "xanh ngọc",
  green: "xanh lá",
  yellow: "vàng",
  blonde: "vàng kim",
  pink: "hồng",
  purple: "tím",
  orange: "cam",
  brown: "nâu",
  light_brown: "nâu nhạt",
  grey: "xám",
  gray: "xám",
  silver: "bạc",
  gold: "vàng ánh kim",
  golden: "vàng ánh kim",
  crimson: "đỏ thẫm"
};

const COLOR_NOUN_MAP = {
  hair: "tóc",
  eyes: "mắt",
  pupils: "đồng tử",
  background: "nền",
  shirt: "áo sơ mi",
  dress: "váy liền",
  skirt: "chân váy",
  panties: "quần lót",
  bra: "áo ngực",
  bikini: "bikini",
  swimsuit: "đồ bơi",
  leotard: "đồ bó liền thân",
  bodysuit: "đồ bó toàn thân",
  lingerie: "đồ lót gợi cảm",
  thighhighs: "tất qua gối",
  pantyhose: "tất quần",
  stockings: "tất dài",
  kneehighs: "tất tới gối",
  socks: "tất",
  gloves: "găng tay",
  shoes: "giày",
  boots: "giày bốt",
  high_heels: "giày cao gót",
  ribbon: "ruy băng",
  bow: "nơ",
  jacket: "áo khoác",
  hoodie: "áo hoodie",
  sweater: "áo len",
  coat: "áo choàng",
  shorts: "quần ngắn",
  pants: "quần dài",
  wings: "cánh",
  tail: "đuôi",
  horns: "sừng",
  collar: "vòng cổ",
  choker: "vòng cổ choker",
  sailor_collar: "cổ áo thủy thủ",
  necktie: "cà vạt",
  hat: "mũ",
  cape: "áo choàng vai",
  scarf: "khăn quàng",
  skin: "da",
  nails: "móng tay",
  lipstick: "son môi",
  rose: "hoa hồng",
  flower: "hoa"
};

const MOD_NOUN_MAP = {
  long: "dài",
  short: "ngắn",
  very_long: "siêu dài",
  very_short: "siêu ngắn",
  medium: "vừa",
  tied: "buộc",
  striped: "kẻ sọc",
  plaid: "kẻ caro",
  checkered: "caro",
  polka_dot: "chấm bi",
  sheer: "xuyên thấu mỏng",
  see_through: "xuyên thấu",
  transparent: "trong suốt",
  torn: "rách",
  wet: "ướt",
  frilled: "xếp bèo",
  lace: "ren",
  latex: "cao su bóng (latex)",
  leather: "da bóng",
  denim: "vải bò",
  oversized: "form rộng",
  tight: "bó sát",
  open: "mở phanh",
  unzipped: "kéo khóa mở",
  unbuttoned: "cởi cúc",
  sleeveless: "không tay",
  strapless: "cúp ngực",
  backless: "hở lưng",
  high_waist: "cạp cao",
  lowleg: "cạp trễ",
  folded: "gấp",
  pleated: "xếp ly"
};

const HOLD_ITEM_MAP = {
  sword: "kiếm",
  katana: "kiếm katana",
  gun: "súng",
  handgun: "súng lục",
  rifle: "súng trường",
  staff: "trượng phép",
  wand: "đũa phép",
  knife: "dao",
  book: "sách",
  phone: "điện thoại",
  smartphone: "điện thoại",
  cup: "tách / cốc",
  mug: "cốc",
  glass: "ly thủy tinh",
  bottle: "chai",
  flower: "hoa",
  bouquet: "bó hoa",
  umbrella: "ô (dù)",
  bag: "túi xách",
  guitar: "đàn guitar",
  microphone: "micro",
  camera: "máy ảnh",
  penis: "cầm dương vật",
  breasts: "ôm ngực",
  own_breasts: "tự ôm ngực",
  candy: "kẹo",
  lollipop: "kẹo mút",
  ice_cream: "kem",
  food: "đồ ăn",
  plushie: "thú nhồi bông",
  stuffed_toy: "thú nhồi bông",
  pillow: "gối",
  shield: "khiên",
  spear: "giáo",
  bow: "cung tên",
  fan: "quạt",
  paper_fan: "quạt giấy",
  brush: "cọ vẽ",
  pen: "bút",
  cigarette: "điếu thuốc",
  wine_glass: "ly rượu vang",
  chopsticks: "đũa",
  spoon: "thìa",
  fork: "dĩa"
};

function translateDanbooruTagToVi(rawTag) {
  const tag = String(rawTag || "").trim().toLowerCase();
  if (!tag) return "";
  if (DIRECT_TAG_VI[tag]) return DIRECT_TAG_VI[tag];

  // <color>_<noun>
  for (const [colKey, colVi] of Object.entries(COLOR_MAP)) {
    const prefix = colKey + "_";
    if (tag.startsWith(prefix)) {
      const rest = tag.slice(prefix.length);
      if (COLOR_NOUN_MAP[rest]) {
        return `${COLOR_NOUN_MAP[rest]} ${colVi}`;
      }
      if (DIRECT_TAG_VI[rest] && !DIRECT_TAG_VI[rest].includes("(")) {
        return `${DIRECT_TAG_VI[rest]} ${colVi}`;
      }
    }
  }

  // <modifier>_<noun>
  for (const [modKey, modVi] of Object.entries(MOD_NOUN_MAP)) {
    const prefix = modKey + "_";
    if (tag.startsWith(prefix)) {
      const rest = tag.slice(prefix.length);
      if (COLOR_NOUN_MAP[rest]) {
        return `${COLOR_NOUN_MAP[rest]} ${modVi}`;
      }
    }
  }

  // holding_<item>
  if (tag.startsWith("holding_")) {
    const rest = tag.slice("holding_".length);
    if (HOLD_ITEM_MAP[rest]) {
      return HOLD_ITEM_MAP[rest].startsWith("cầm ") || HOLD_ITEM_MAP[rest].includes("ôm ")
        ? HOLD_ITEM_MAP[rest]
        : `cầm ${HOLD_ITEM_MAP[rest]}`;
    }
  }

  return "";
}

// Tags where VietPhrase gives stiff Han-Viet or wrong meanings and primary Chinese terms SHOULD override VP
const SAFE_VP_OVERRIDE_TAGS = new Set([
  "breasts", "large_breasts", "huge_breasts", "gigantic_breasts", "small_breasts", "flat_chest",
  "cleavage", "nipples", "covered_nipples", "areola", "areola_slip", "nipple_slip",
  "pussy", "pussy_juice", "penis", "erection", "cum", "cum_in_pussy", "cum_on_body",
  "cum_on_breasts", "cum_on_face", "bukkake", "creampie", "paizuri", "fellatio", "cunnilingus",
  "handjob", "footjob", "fingering", "masturbation", "orgasm", "ahegao", "futanari", "netorare",
  "yuri", "yaoi", "harem", "trap", "loli", "shota", "milf", "bondage", "bdsm", "shibari",
  "tentacles", "censored", "uncensored", "mosaic_censoring", "bar_censor", "school_swimsuit",
  "thighhighs", "pantyhose", "fishnets", "garter_straps", "garter_belt", "twintails", "ahoge",
  "animal_ears", "cat_ears", "fox_ears", "bunny_ears", "maid", "miko", "succubus",
  "anal", "oral", "lactation", "sex", "nude", "completely_nude", "upskirt", "pantyshot",
  "cameltoe", "chikan", "mind_break", "corruption", "hypnosis", "time_stop", "x-ray", "cross-section"
]);

// Common Chinese words that MUST NOT become generic anime character/series name overrides
const COMMON_NOUN_STOPLIST = new Set([
  "原创", "先生", "老师", "博士", "提督", "司令官", "制作人", "指挥官", "开拓者", "旅行者",
  "舰长", "主人公", "主角", "少女", "少年", "男人", "女人", "女孩", "男孩", "笨蛋",
  "天使", "恶魔", "神明", "魔王", "骑士", "巫女", "女仆", "公主", "大小姐", "二小姐",
  "方舟", "明日", "英雄", "传说", "幻想", "境界", "深渊", "记忆", "时光", "夏天", "冬天",
  "星空", "海洋", "世界", "未来", "希望", "命运", "奇迹", "魔法", "偶像", "灰姑娘",
  "虚拟主播", "舰娘", "马娘", "红白", "黑白", "双子", "兄妹", "姐妹", "前辈", "后辈",
  "学姐", "学妹", "同桌", "青梅竹马", "幼驯染", "路人", "香草", "苹果", "柠檬", "草莓",
  "玫瑰", "樱花", "白雪", "月亮", "太阳", "官方", "同人", "表情", "背景", "原图",
  "动画", "游戏", "设计", "衣服", "鞋子", "袜子", "头发", "眼睛", "帽子", "手套",
  "花朵", "草地", "天空", "夜晚", "房间", "教室", "海滩", "医院", "学校", "学生",
  "医生", "护士", "修女", "妈妈", "爸爸", "哥哥", "姐姐", "弟弟", "妹妹", "女儿",
  "儿子", "妻子", "丈夫", "朋友", "恋人", "情侣", "人类", "怪物", "动物", "植物"
]);

const WHITELISTED_WORK_KEYS = new Set([
  "原神", "明日方舟", "宝可梦", "赛马娘", "碧蓝档案", "蔚蓝档案", "绝区零",
  "碧蓝航线", "舰队collection", "东方project", "火影忍者", "海贼王", "死神",
  "鬼灭之刃", "咒术回战", "进击的巨人", "电锯人", "葬送的芙莉莲", "孤独摇滚",
  "间谍过家家", "败犬女主太多了", "偶像大师", "崩坏学园", "星穹铁道"
]);

function formatProperTitle(rawPrompt) {
  let s = String(rawPrompt || "")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/_/g, " ")
    .trim();
  // Strip trailing qualifier tag e.g. "artoria pendragon (fate)" -> "artoria pendragon"
  s = s.replace(/\s*\([^)]+\)\s*$/, "").trim();
  if (!s) return "";

  const preserveExact = {
    "vocaloid": "VOCALOID",
    "hololive": "hololive",
    "nijisanji": "NIJISANJI",
    "love live!": "Love Live!",
    "fate/grand order": "Fate/Grand Order",
    "fate/stay night": "Fate/stay night",
    "re:zero": "Re:Zero",
    "steins;gate": "Steins;Gate",
    "k-on!": "K-On!",
    "bang dream!": "BanG Dream!"
  };
  const lower = s.toLowerCase();
  if (preserveExact[lower]) return preserveExact[lower];

  return s
    .split(/(\s+|\/|-|:)/)
    .map((tok) => {
      if (!tok || /^(\s+|\/|-|:)$/.test(tok)) return tok;
      if (/^(of|the|and|in|on|at|to|for|no|ni|wa|ga|wo|de|to)$/i.test(tok)) {
        return tok.toLowerCase();
      }
      if (/^[a-z]/i.test(tok)) {
        return tok[0].toUpperCase() + tok.slice(1);
      }
      return tok;
    })
    .join("")
    .replace(/^([a-z])/, (m) => m.toUpperCase())
    .trim();
}

function cleanZhCandidate(raw) {
  let s = String(raw || "")
    .replace(/（[^）]*）/g, "")
    .replace(/\([^)]*\)/g, "")
    .trim();
  s = toSimplifiedChinese(s);
  return s;
}

// ============================================================================
// 2. READ SOURCES & GENERATE EXPANDED OUTPUTS
// ============================================================================

const existingVpKeys = loadExistingKeysSet(path.join(rootDir, "VietLensExtension", "dict", "vietphrase.tsv.gz"));
const manualTvKeys = new Set();
if (fs.existsSync(path.join(rootDir, "thuanviet.txt"))) {
  for (const raw of fs.readFileSync(path.join(rootDir, "thuanviet.txt"), "utf8").split(/\r?\n/)) {
    const eq = raw.indexOf("=");
    if (eq > 0 && !raw.trim().startsWith("#")) {
      manualTvKeys.add(toSimplifiedChinese(raw.slice(0, eq).trim()));
    }
  }
}

const baseNamesMap = new Map();
const baseNamesPath = path.join(rootDir, "scripts", "names_override_base.tsv");
if (fs.existsSync(baseNamesPath)) {
  for (const line of fs.readFileSync(baseNamesPath, "utf8").split(/\r?\n/)) {
    const tab = line.indexOf("\t");
    if (tab > 0) {
      baseNamesMap.set(toSimplifiedChinese(line.slice(0, tab).trim()), line.slice(tab + 1).trim());
    }
  }
}

const csvLines = fs.readFileSync(csvPath, "utf8").split(/\r?\n/);
const danbooruTvMap = new Map();
const danbooruNamesMap = new Map();
let matchedTagsCount = 0;

for (let i = 1; i < csvLines.length; i++) {
  const line = csvLines[i];
  if (!line) continue;
  const cols = parseCsvRow(line);
  if (cols.length < 5) continue;

  const rawTag = (cols[0] || "").trim();
  const promptWrite = (cols[1] || rawTag).trim();
  const cat = (cols[2] || "").trim();
  const postCount = Number(cols[3]) || 0;
  const zhPrimary = (cols[4] || "").trim();
  const zhSyns = (cols[5] || "").split("|").map((s) => s.trim()).filter(Boolean);

  if (cat === "通用" || cat === "元标签") {
    if (postCount < 1000) continue;
    const vi = translateDanbooruTagToVi(rawTag);
    if (!vi) continue;
    matchedTagsCount++;

    const candidates = [zhPrimary, ...zhSyns];
    const allowOverrideVp = SAFE_VP_OVERRIDE_TAGS.has(rawTag.toLowerCase());
    for (let c = 0; c < candidates.length; c++) {
      const k = cleanZhCandidate(candidates[c]);
      if (!k || k.length < 2 || k.length > 14) continue;
      if (/[a-zA-Z0-9]/.test(k) && countHanzi(k) === 0) continue;
      const hc = countHanzi(k);
      if (hc < 2 && !(hc >= 1 && /[A-Za-z0-9]/.test(k))) continue;
      if (COMMON_NOUN_STOPLIST.has(k)) continue;
      if (manualTvKeys.has(k)) continue;
      // Never clobber everyday Chinese words already well-covered by VietPhrase unless explicit ACGN/NSFW tag
      if (existingVpKeys.has(k)) {
        if (c > 0 && !(allowOverrideVp && hc >= 3)) continue;
        if (c === 0 && !allowOverrideVp && hc < 3) continue;
      }
      // Primary entry always wins; synonym fills only if unseen so specific terms don't get overwritten by loose synonyms
      if (c === 0 || !danbooruTvMap.has(k)) {
        danbooruTvMap.set(k, vi);
      }
    }
  } else if (cat === "作品" || cat === "角色") {
    const minCount = cat === "作品" ? 600 : 1200;
    if (postCount < minCount) continue;
    const properName = formatProperTitle(promptWrite);
    if (!properName || properName.length < 2) continue;

    // 1) Primary Chinese name
    const primKey = cleanZhCandidate(zhPrimary);
    if (
      primKey &&
      primKey.length >= 2 &&
      countHanzi(primKey) >= 2 &&
      !COMMON_NOUN_STOPLIST.has(primKey) &&
      !baseNamesMap.has(primKey) &&
      (!existingVpKeys.has(primKey) || primKey.length >= 3 || primKey.includes("·") || WHITELISTED_WORK_KEYS.has(primKey))
    ) {
      if (!danbooruNamesMap.has(primKey)) {
        danbooruNamesMap.set(primKey, properName);
      }
    }

    // 2) Unambiguous aliases (>= 3 Hanzi or contains ASCII/middle-dot, and NOT in general VP)
    for (let sIdx = 0; sIdx < zhSyns.length; sIdx++) {
      const alias = cleanZhCandidate(zhSyns[sIdx]);
      if (!alias || alias.length < 2 || alias.length > 18) continue;
      const hc = countHanzi(alias);
      if (hc < 2) continue;
      if (COMMON_NOUN_STOPLIST.has(alias) || baseNamesMap.has(alias)) continue;
      const isDistinctive =
        hc >= 3 || alias.includes("·") || /[A-Za-z0-9]/.test(alias) || WHITELISTED_WORK_KEYS.has(alias);
      if (!isDistinctive) continue;
      if (existingVpKeys.has(alias) && !WHITELISTED_WORK_KEYS.has(alias)) continue;
      if (!danbooruNamesMap.has(alias)) {
        danbooruNamesMap.set(alias, properName);
      }
    }
  }
}

// Write scripts/danbooru_acgn_expanded.txt
const acgnLines = [
  "# Auto-generated from wangjue520/danbooru-zh-dict via scripts/import-public-dicts.mjs",
  "# Do not edit manually; re-run import script or override entries in thuanviet.txt"
];
for (const [k, v] of danbooruTvMap.entries()) {
  acgnLines.push(`${k}=${v}`);
}
const expandedPath = path.join(rootDir, "scripts", "danbooru_acgn_expanded.txt");
fs.writeFileSync(expandedPath, acgnLines.join("\n") + "\n", "utf8");

// Merge base + Danbooru works/characters into VietLensExtension/dict/names_override.tsv.gz
const mergedNames = new Map(baseNamesMap);
for (const [k, v] of danbooruNamesMap.entries()) {
  if (!mergedNames.has(k)) mergedNames.set(k, v);
}
const namesTsvLines = [];
for (const [k, v] of mergedNames.entries()) {
  namesTsvLines.push(`${k}\t${v}`);
}
const namesGz = zlib.gzipSync(Buffer.from(namesTsvLines.join("\n") + "\n", "utf8"), { level: 9 });
const namesOutPath = path.join(rootDir, "VietLensExtension", "dict", "names_override.tsv.gz");
fs.writeFileSync(namesOutPath, namesGz);

console.log(`Matched ${matchedTagsCount} Danbooru general/meta tags -> ${danbooruTvMap.size} Chinese ACGN/Pixiv/NSFW entries written to scripts/danbooru_acgn_expanded.txt`);
console.log(`Built ${path.relative(rootDir, namesOutPath)}: ${mergedNames.size} entries (${baseNamesMap.size} base + ${danbooruNamesMap.size} Danbooru works/chars, ${namesGz.length} bytes gz)`);
