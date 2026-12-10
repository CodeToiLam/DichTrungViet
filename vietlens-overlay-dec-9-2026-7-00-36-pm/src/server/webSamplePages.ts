/**
 * Built-in realistic foreign novel/manga catalog and chapter HTML pages
 * so users can immediately test native DOM web translation on dense grids
 * (thumbnails + closely packed titles, tags, and multi-line synopses)
 * and verify link navigation inside the live proxy.
 */

function coverSvgDataUri(bg1: string, bg2: string, glyph: string, accent: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="240" viewBox="0 0 180 240">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${bg1}"/>
        <stop offset="100%" stop-color="${bg2}"/>
      </linearGradient>
    </defs>
    <rect width="180" height="240" rx="8" fill="url(#g)"/>
    <circle cx="140" cy="48" r="56" fill="${accent}" opacity="0.22"/>
    <circle cx="32" cy="196" r="48" fill="${accent}" opacity="0.16"/>
    <rect x="14" y="14" width="152" height="212" rx="4" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="1.5"/>
    <text x="90" y="132" text-anchor="middle" font-family="serif" font-size="56" font-weight="700" fill="rgba(255,255,255,0.92)">${glyph}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

interface SampleBook {
  id: string;
  title: string;
  author: string;
  genre: string;
  status: string;
  latestChapter: string;
  updatedAt: string;
  summary: string;
  cover: string;
}

const SAMPLE_BOOKS: SampleBook[] = [
  {
    id: "jian-lai",
    title: "太虚剑尊：从外门杂役开始斩天",
    author: "作者：青云客",
    genre: "东方玄幻",
    status: "连载中",
    latestChapter: "最新：第128章 剑气冲霄",
    updatedAt: "10分钟前更新",
    summary:
      "少年林墨身怀残缺古剑，在宗门大比前夜觉醒太虚剑意。面对强敌压迫与宗门暗流，他一剑破万法，踏上问鼎九霄之路。",
    cover: coverSvgDataUri("#0f172a", "#1e3a8a", "剑", "#60a5fa"),
  },
  {
    id: "isekai-alchemist",
    title: "異世界転生した薬師の静かな辺境生活",
    author: "作者：白川ハル",
    genre: "異世界ファンタジー",
    status: "連載中",
    latestChapter: "最新：第42話 霧の森と青い薬草",
    updatedAt: "25分前更新",
    summary:
      "王都を追放された見習い薬師レンは、北の辺境の村で小さな薬局を開く。手作りの回復薬が冒険者たちの間で噂になり、やがて王国の運命を動かしていく。",
    cover: coverSvgDataUri("#064e3b", "#0f766e", "薬", "#34d399"),
  },
  {
    id: "cyber-tokyo",
    title: "ネオ東京2099：電脳探偵の記録",
    author: "作者：黒崎シン",
    genre: "SFミステリー",
    status: "連載中",
    latestChapter: "最新：第89話 消えた記憶チップ",
    updatedAt: "1時間前更新",
    summary:
      "雨が止まない高層都市の裏側で、義眼を持つ探偵が企業連合の陰謀を追う。ひとつの暗号通信から、眠っていた人工知能の秘密が明らかになる。",
    cover: coverSvgDataUri("#311042", "#581c87", "電", "#c084fc"),
  },
  {
    id: "xinghai-jijia",
    title: "星海机甲师：重铸帝国防线",
    author: "作者：铁血星辰",
    genre: "星际科幻",
    status: "连载中",
    latestChapter: "最新：第315章 跃迁舰队抵达",
    updatedAt: "2小时前更新",
    summary:
      "边境维修站的普通学徒意外修复了上古时代的零号核心机甲。虫族舰队逼近银河外环，人类文明最后的火种正等待新的指挥官点燃。",
    cover: coverSvgDataUri("#1e293b", "#334155", "星", "#38bdf8"),
  },
  {
    id: "hongchen-xiuxian",
    title: "红尘长生录：我在人间开茶馆",
    author: "作者：听雨阁主",
    genre: "仙侠日常",
    status: "已完结",
    latestChapter: "最新：第520章 岁月无声（大结局）",
    updatedAt: "昨日更新",
    summary:
      "隐居青石镇的茶馆掌柜其实已活过三千年。每天来往的剑客、书生与妖狐，都在一盏清茶之间留下各自的故事与因果。",
    cover: coverSvgDataUri("#7c2d12", "#b45309", "茶", "#fbbf24"),
  },
  {
    id: "dungeon-merchant",
    title: "Midnight Dungeon Merchant Guild",
    author: "Author: Elena Vance",
    genre: "LitRPG Fantasy",
    status: "Ongoing",
    latestChapter: "Latest: Chapter 74 — The Obsidian Auction",
    updatedAt: "Updated 3 hours ago",
    summary:
      "Instead of fighting the dungeon boss, Arthur buys wholesale potions from goblins and opens a midnight supply camp on the seventeenth floor.",
    cover: coverSvgDataUri("#3f1d2e", "#881337", "商", "#fb7185"),
  },
  {
    id: "guwu-dushi",
    title: "九霄雷帝重生都市",
    author: "作者：南山孤鹤",
    genre: "都市异能",
    status: "连载中",
    latestChapter: "最新：第204章 雷霆镇八方",
    updatedAt: "4小时前更新",
    summary:
      "渡劫失败的雷帝重回少年时代，灵气复苏的序幕才刚刚拉开。这一次，他不再留下遗憾，誓要守护家人并重登巅峰。",
    cover: coverSvgDataUri("#1e1b4b", "#3730a3", "雷", "#818cf8"),
  },
  {
    id: "winter-knight",
    title: "白銀の騎士と滅びの図書館",
    author: "作者：蒼井ミナト",
    genre: "ダークファンタジー",
    status: "完結済",
    latestChapter: "最新：最終話 夜明けの栞",
    updatedAt: "3日前更新",
    summary:
      "禁書を守る図書館司書と、名前を失った騎士の旅路。古い羊皮紙に記された予言を解き明かすたび、世界の真実が少しずつ書き換わっていく。",
    cover: coverSvgDataUri("#1f2937", "#4b5563", "書", "#e5e7eb"),
  },
];

export function renderSampleMangaListHtml(): string {
  const cardsHtml = SAMPLE_BOOKS.map(
    (book) => `
    <article class="book-card">
      <a class="cover-wrap" href="/api/web-sample/novel-chapter?book=${book.id}">
        <img src="${book.cover}" alt="${book.title}" width="112" height="150" />
        <span class="status-tag">${book.status}</span>
      </a>
      <div class="book-body">
        <div class="book-head">
          <h3><a href="/api/web-sample/novel-chapter?book=${book.id}">${book.title}</a></h3>
          <span class="genre-label">${book.genre}</span>
        </div>
        <div class="book-meta">
          <span>${book.author}</span>
          <span>·</span>
          <span>${book.updatedAt}</span>
        </div>
        <p class="book-summary">${book.summary}</p>
        <div class="book-footer">
          <a class="chapter-link" href="/api/web-sample/novel-chapter?book=${book.id}">${book.latestChapter}</a>
          <a class="read-btn" href="/api/web-sample/novel-chapter?book=${book.id}">立即阅读</a>
        </div>
      </div>
    </article>`
  ).join("\n");

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>书海漫阁 — 热门轻小说与漫画排行榜</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans", sans-serif;
      background: #f8fafc;
      color: #0f172a;
      line-height: 1.5;
    }
    .topbar {
      background: #0f172a;
      color: #f8fafc;
      padding: 14px 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }
    .brand {
      font-size: 19px;
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    .nav-links {
      display: flex;
      gap: 18px;
      font-size: 13.5px;
    }
    .nav-links a {
      color: #cbd5e1;
      text-decoration: none;
    }
    .nav-links a:hover, .nav-links a.active {
      color: #ffffff;
      font-weight: 600;
    }
    .container {
      max-width: 1120px;
      margin: 0 auto;
      padding: 24px 20px 48px;
    }
    .hero-strip {
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
      margin-bottom: 20px;
      padding-bottom: 14px;
      border-bottom: 1px solid #e2e8f0;
    }
    .hero-strip h1 {
      margin: 0 0 4px;
      font-size: 22px;
      line-height: 1.3;
    }
    .hero-strip p {
      margin: 0;
      font-size: 13.5px;
      color: #475569;
    }
    .filter-bar {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      margin-bottom: 20px;
    }
    .filter-chip {
      font-size: 12.5px;
      padding: 5px 11px;
      border-radius: 6px;
      border: 1px solid #cbd5e1;
      background: #ffffff;
      color: #334155;
      text-decoration: none;
    }
    .filter-chip.active {
      background: #1d4ed8;
      border-color: #1d4ed8;
      color: #ffffff;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
    }
    @media (max-width: 820px) {
      .grid { grid-template-columns: 1fr; }
    }
    .book-card {
      display: flex;
      gap: 14px;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 14px;
      transition: border-color 150ms ease, box-shadow 150ms ease;
    }
    .book-card:hover {
      border-color: #93c5fd;
      box-shadow: 0 6px 20px rgba(15, 23, 42, 0.06);
    }
    .cover-wrap {
      position: relative;
      flex: 0 0 104px;
      height: 140px;
      border-radius: 7px;
      overflow: hidden;
      display: block;
    }
    .cover-wrap img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .status-tag {
      position: absolute;
      left: 6px;
      top: 6px;
      background: rgba(15, 23, 42, 0.84);
      color: #f8fafc;
      font-size: 10.5px;
      font-weight: 600;
      padding: 2px 6px;
      border-radius: 4px;
    }
    .book-body {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .book-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
    }
    .book-head h3 {
      margin: 0;
      font-size: 15.5px;
      line-height: 1.35;
    }
    .book-head h3 a {
      color: #0f172a;
      text-decoration: none;
    }
    .book-head h3 a:hover {
      color: #1d4ed8;
    }
    .genre-label {
      flex-shrink: 0;
      font-size: 11px;
      font-weight: 600;
      color: #1d4ed8;
      background: #eff6ff;
      padding: 2px 7px;
      border-radius: 4px;
    }
    .book-meta {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 12px;
      color: #64748b;
    }
    .book-summary {
      margin: 0;
      font-size: 13px;
      color: #334155;
      line-height: 1.5;
    }
    .book-footer {
      margin-top: auto;
      padding-top: 6px;
      border-top: 1px dashed #e2e8f0;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
    }
    .chapter-link {
      color: #475569;
      text-decoration: none;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .chapter-link:hover {
      color: #1d4ed8;
    }
    .read-btn {
      flex-shrink: 0;
      background: #0f172a;
      color: #ffffff;
      text-decoration: none;
      padding: 4px 10px;
      border-radius: 5px;
      font-weight: 600;
      font-size: 12px;
    }
    .read-btn:hover {
      background: #1d4ed8;
    }
    .footer-note {
      margin-top: 28px;
      padding-top: 16px;
      border-top: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 12px;
      font-size: 12.5px;
      color: #64748b;
    }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand">书海漫阁 · 轻小说与漫画目录</div>
    <nav class="nav-links">
      <a class="active" href="/api/web-sample/manga-list">全部作品</a>
      <a href="/api/web-sample/novel-chapter?book=jian-lai">玄幻仙侠</a>
      <a href="/api/web-sample/novel-chapter?book=isekai-alchemist">日本轻小说</a>
      <a href="/api/web-sample/novel-chapter?book=dungeon-merchant">欧美奇幻</a>
    </nav>
  </header>

  <main class="container">
    <section class="hero-strip">
      <div>
        <h1>本周人气连载榜单</h1>
        <p>收录中文玄幻、日本轻小说与英文奇幻连载，点击任意作品封面或章节即可直接进入阅读页。</p>
      </div>
      <div style="font-size:12.5px;color:#475569;">共收录 8 部精选连载 · 按更新时间排序</div>
    </section>

    <div class="filter-bar">
      <a class="filter-chip active" href="/api/web-sample/manga-list">全部类型</a>
      <a class="filter-chip" href="/api/web-sample/novel-chapter?book=jian-lai">东方玄幻</a>
      <a class="filter-chip" href="/api/web-sample/novel-chapter?book=isekai-alchemist">異世界ファンタジー</a>
      <a class="filter-chip" href="/api/web-sample/novel-chapter?book=cyber-tokyo">科幻悬疑</a>
      <a class="filter-chip" href="/api/web-sample/novel-chapter?book=hongchen-xiuxian">已完结精选</a>
    </div>

    <section class="grid">
      ${cardsHtml}
    </section>

    <footer class="footer-note">
      <span>提示：向下滚动浏览更多作品，或点击「立即阅读」体验站内连续跳转自动翻译。</span>
      <span>书海漫阁示例站 · 多语言排版测试页</span>
    </footer>
  </main>
</body>
</html>`;
}

export function renderSampleNovelChapterHtml(bookId?: string): string {
  const isJapanese = bookId === "isekai-alchemist" || bookId === "cyber-tokyo" || bookId === "winter-knight";
  const title = isJapanese
    ? "第42話 霧の森と青い薬草 — 異世界薬師の日記"
    : "第128章 剑气冲霄 — 太虚剑尊";

  const paragraphs = isJapanese
    ? [
        "夜明け前の霧が、北の辺境の村を静かに包み込んでいた。レンは小さな薬局の木の扉を押し開け、冷たい朝の空気を深く吸い込んだ。",
        "昨夜のうちに調合を終えた青い回復薬の小瓶が、木の棚に二十本ほど並んでいる。冒険者ギルドからの依頼が急に増えたのは、東の霧の森に珍しい魔獣が現れたからだという。",
        "「おはよう、レン。もう起きていたのか」通りかかった老剣士ガルドが、錆びたランタンを揺らしながら声をかけた。",
        "「おはようございます、ガルドさん。今日は森の奥まで行くんですよね？ 凍傷を防ぐ軟膏も余分に作っておきましたよ」",
        "レンがカウンター越しに小さな陶器を差し出すと、ガルドは豪快に笑って受け取った。王都の大きな商会では決して手に入らないほど、この村の薬は効き目が優しいと評判だった。",
        "やがて朝日が山の稜線を越え、霧の粒が黄金色に輝き始める。遠くから響く馬車の鈴の音が、今日もまた新しい旅人の訪れを告げていた。",
        "レンはエプロンの紐を結び直し、机の上の古い薬草図鑑を開いた。そこには、まだ誰も見つけたことのない「星露草」の記録が残されていたのである。",
      ]
    : [
        "暮色四合，青云宗后山的寒潭之上忽然卷起一阵凌厉的剑风。水面原本平静如镜，此刻却被无形剑气划出数十道细密涟漪。",
        "林墨盘膝坐在青石之上，双目微闭，掌心那柄布满铁锈的古剑正发出一声低沉的嗡鸣。三年外门杂役生涯，他日夜以真元温养剑灵，终于在今夜触碰到了太虚剑意的第一重门槛。",
        "“这股气息……莫非有人在后山突破了筑基？”远处巡山的执法堂弟子猛然停下脚步，望着寒潭方向冲天而起的青色光柱，神色满是震惊。",
        "三日之后便是宗门外门大比，原本众人皆以为魁首之位必落入内门长老亲传弟子赵无极之手。却无人知晓，这个向来沉默寡言的少年，已经悄悄磨砺出了足以惊艳全场的锋芒。",
        "林墨缓缓睁开双眼，眸中似有一道冷电一闪而逝。他抬手轻挥，古剑表面斑驳的锈迹寸寸剥落，露出如秋水般澄澈的剑身。",
        "“宗门大比只是起点。”他轻声自语，收剑入鞘，转身踏着月色向山腰小院走去。明日清晨，整个青云宗都将记住这个名字。",
        "夜风掠过松林，远方主峰的钟声悠悠传开。属于太虚剑尊的传奇，才刚刚翻开第一页。",
      ];

  const comments = isJapanese
    ? [
        { user: "森の読者", text: "穏やかな空気感がとても好きです。星露草の展開が楽しみ！" },
        { user: "旅人A", text: "ガルドさんとの掛け合いが毎回ほっこりします。次回も待っています。" },
      ]
    : [
        { user: "青莲剑客", text: "这一段拔剑脱锈写得太有画面感了，期待外门大比打脸赵无极！" },
        { user: "夜雨听风", text: "节奏很稳，不拖泥带水，作者快点更新下一章啊！" },
      ];

  return `<!doctype html>
<html lang="${isJapanese ? "ja" : "zh-CN"}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: #f5f2eb;
      color: #1f2937;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Mincho ProN", serif;
      line-height: 1.85;
    }
    .nav {
      background: #ffffff;
      border-bottom: 1px solid #e5e7eb;
      padding: 12px 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 13px;
    }
    .nav a {
      color: #1d4ed8;
      text-decoration: none;
      font-weight: 500;
    }
    .reader {
      max-width: 780px;
      margin: 24px auto 48px;
      background: #fffdf9;
      border: 1px solid #e7e2d5;
      border-radius: 10px;
      padding: 32px 36px;
    }
    @media (max-width: 640px) {
      .reader { margin: 12px; padding: 20px 18px; }
    }
    .chapter-title {
      margin: 0 0 8px;
      font-size: 24px;
      line-height: 1.35;
      color: #111827;
    }
    .chapter-meta {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 12.5px;
      color: #6b7280;
      padding-bottom: 16px;
      margin-bottom: 22px;
      border-bottom: 1px solid #ede8dc;
      display: flex;
      gap: 14px;
      flex-wrap: wrap;
    }
    .content p {
      margin: 0 0 18px;
      font-size: 17px;
      text-indent: 1.5em;
    }
    .chapter-nav {
      margin-top: 28px;
      padding-top: 20px;
      border-top: 1px solid #ede8dc;
      display: flex;
      justify-content: space-between;
      gap: 12px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 13.5px;
    }
    .chapter-nav a {
      padding: 8px 16px;
      border-radius: 7px;
      border: 1px solid #d1d5db;
      background: #ffffff;
      color: #111827;
      text-decoration: none;
      font-weight: 600;
    }
    .chapter-nav a.primary {
      background: #1d4ed8;
      border-color: #1d4ed8;
      color: #ffffff;
    }
    .comments {
      margin-top: 28px;
      padding-top: 20px;
      border-top: 1px dashed #d6d1c4;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .comments h2 {
      margin: 0 0 12px;
      font-size: 15px;
      color: #374151;
    }
    .comment-item {
      background: #f9f7f2;
      border: 1px solid #ebe6da;
      border-radius: 8px;
      padding: 10px 14px;
      margin-bottom: 10px;
    }
    .comment-user {
      font-size: 12px;
      font-weight: 700;
      color: #1e3a8a;
      margin-bottom: 4px;
    }
    .comment-text {
      margin: 0;
      font-size: 13.5px;
      color: #374151;
      line-height: 1.5;
    }
  </style>
</head>
<body>
  <header class="nav">
    <a href="/api/web-sample/manga-list">← 返回作品目录</a>
    <span>书海漫阁 · 在线阅读模式</span>
    <a href="/api/web-sample/novel-chapter?book=${isJapanese ? "jian-lai" : "isekai-alchemist"}">
      ${isJapanese ? "切换到中文玄幻示例 →" : "切换到日本轻小说示例 →"}
    </a>
  </header>

  <article class="reader">
    <h1 class="chapter-title">${title}</h1>
    <div class="chapter-meta">
      <span>${isJapanese ? "作者：白川ハル" : "作者：青云客"}</span>
      <span>${isJapanese ? "分類：異世界ファンタジー" : "分类：东方玄幻"}</span>
      <span>${isJapanese ? "文字数：1,240字" : "字数：2,180字"}</span>
    </div>

    <div class="content">
      ${paragraphs.map((p) => `<p>${p}</p>`).join("\n")}
    </div>

    <div class="chapter-nav">
      <a href="/api/web-sample/manga-list">返回书架列表</a>
      <a class="primary" href="/api/web-sample/novel-chapter?book=${isJapanese ? "jian-lai" : "isekai-alchemist"}">
        ${isJapanese ? "次の示例作品を読む" : "阅读下一部示例作品"}
      </a>
    </div>

    <section class="comments">
      <h2>${isJapanese ? "読者の感想・コメント" : "本章书友热评"}</h2>
      ${comments
        .map(
          (c) => `
        <div class="comment-item">
          <div class="comment-user">${c.user}</div>
          <p class="comment-text">${c.text}</p>
        </div>`
        )
        .join("\n")}
    </section>
  </article>
</body>
</html>`;
}
