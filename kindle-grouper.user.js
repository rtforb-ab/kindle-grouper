// ==UserScript==
// @name         Kindle セール一覧 タイトル別まとめ
// @namespace    kindle-sale-grouper
// @version      1.6.1
// @description  Amazon.co.jp のセール・検索一覧をタイトル別にまとめ、注文履歴は Kindle 以外を一覧表示し、Kindle の所蔵一覧を CSV で保存する(非公式)
// @match        https://www.amazon.co.jp/s*
// @match        https://www.amazon.co.jp/amz-books/*
// @match        https://www.amazon.co.jp/b?*
// @match        https://www.amazon.co.jp/b/*
// @match        https://www.amazon.co.jp/your-orders/orders*
// @match        https://www.amazon.co.jp/gp/css/order-history*
// @match        https://www.amazon.co.jp/gp/your-account/order-history*
// @match        https://www.amazon.co.jp/hz/mycd/*
// @match        https://read.amazon.co.jp/kindle-library*
// @updateURL    https://rtforb-ab.github.io/kindle-grouper/kindle-grouper.user.js
// @downloadURL  https://rtforb-ab.github.io/kindle-grouper/kindle-grouper.user.js
// @grant        none
// @run-at       document-idle
// ==/UserScript==
window.__KSG_BUTTON__ = true;
/*!
 * Kindle セール一覧 タイトル別まとめ
 * - セール・検索一覧: 全ページ読み込み、シリーズ(タイトル)単位にまとめて表示
 * - セール特集ページ(amz-books/book-deals など): 「すべての対象タイトルを見る」の一覧か、「もっと読み込む」で出した本をまとめる
 * - 注文履歴: Kindle 以外を一覧表示し、Kindle はタイトル別に折りたたんで表示
 * - 所蔵一覧(Kindle Cloud Reader / コンテンツと端末の管理): 持っている Kindle 本を全件読み込み、CSV で保存
 * Amazon 非公式のツールです。Amazon の仕様変更で動かなくなることがあります。
 */
(function () {
  'use strict';
  // 2回目以降のクリックは、すでに読み込んだ本体でまとめ画面を開き直すだけ
  if (window.__ksgOpen) { window.__ksgOpen(); return; }

  // ---- 版と配布元 ----
  const VERSION = '1.6.1';   // 更新したら version.js とユーザースクリプトの @version も合わせる
  const DEFAULT_SITE = 'https://rtforb-ab.github.io/kindle-grouper/';
  const SELF_SRC = document.currentScript && document.currentScript.src || '';
  // どの形で動いているか: ユーザースクリプト / ローダー型ブックマークレット(サイトから本体を読む) / 全部入りブックマークレット
  const KIND = window.__KSG_BUTTON__ ? 'userscript'
    : /\/kindle-grouper\.js(\?|$)/.test(SELF_SRC) ? 'loader'
    : 'full';
  const SITE = KIND === 'loader' ? new URL('./', SELF_SRC).href : DEFAULT_SITE;
  const LOADER_REV = window.__KSG_LOADER__ || 0;   // ローダー側のコードの版 (古いローダーは 0)

  // ローダー型は、ブラウザに残った古い本体が使われることがある(最大1時間)。
  // 先に最新版の番号を確かめ、古ければ版番号つきの URL で最新の本体を読み直す。
  if (KIND === 'loader' && !window.__ksgFresh) {
    window.__ksgFresh = true;
    let done = false;
    const run = latest => {
      if (done) return;
      done = true;
      const v = latest && latest.version && latest.version !== VERSION ? latest.version : null;
      const s = document.createElement('script');
      s.src = v ? SITE + 'kindle-grouper.js?ver=' + encodeURIComponent(v) : SELF_SRC;
      document.body.appendChild(s);
    };
    const vs = document.createElement('script');
    vs.src = SITE + 'version.js?v=' + Math.floor(Date.now() / 6e4);
    vs.referrerPolicy = 'no-referrer';
    vs.onload = () => { vs.remove(); run(window.__ksgLatest); };
    vs.onerror = () => { vs.remove(); run(null); };
    document.head.appendChild(vs);
    setTimeout(() => run(null), 3000);
    return;
  }

  // ---- 共通設定 ----
  const DELAY_MS = 500;          // ページ取得の間隔 (短くしすぎるとブロックされやすい)
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const yen = n => '￥' + n.toLocaleString('ja-JP');
  const norm = s => s.normalize('NFKC').toLowerCase();

  // ---- ページの種類を URL で判別 ----
  const onAmazon = /(^|\.)amazon\.co\.jp$/.test(location.hostname);
  // 表示言語つきの URL (/-/ja/… や /-/en/…) は言語部分を除いて判別する
  const path = location.pathname.replace(/^\/-\/[a-z]{2}(?:_[a-z]{2})?(?=\/)/i, '');
  // セール特集ページ(/amz-books/book-deals/?node=… や /b?node=…)の対象ノード
  function dealsNode() {
    const p = new URL(location.href).searchParams;
    const v = p.get('node') || p.get('navNode') || (location.href.match(/[?&](?:node|navNode)=(\d+)/) || [])[1];
    return v && /^\d+$/.test(v) ? v : null;
  }
  // URL で分からなくても、セール特集ページの本の部品(bds-unified-book-faceout)があればセール特集ページとして扱う
  const DEALS_NODE = onAmazon && (path.includes('/amz-books/') || ((path === '/b' || path.startsWith('/b/')) && dealsNode())
    || !!document.querySelector('bds-unified-book-faceout'));
  // 所蔵一覧: 「コンテンツと端末の管理」(www.amazon.co.jp/hz/mycd/…) か Kindle Cloud Reader のライブラリ(read.amazon.co.jp)
  const ON_READER = location.hostname === 'read.amazon.co.jp';
  const MODE = !onAmazon ? null
    : ON_READER ? 'library'
    : /^\/hz\/mycd(\/|$)/.test(path) ? 'library'
    : /^\/(your-orders\/orders|gp\/css\/order-history|gp\/your-account\/order-history)/.test(path) ? 'orders'
    : /^\/s(\/|$)/.test(path) ? 'search'
    : DEALS_NODE ? 'deals'
    : null;

  // ---- 共通: DOM と見た目 ----
  function el(tag, props, children) {
    const e = document.createElement(tag);
    if (props) Object.assign(e, props);
    (children || []).forEach(c => c != null && e.append(c));
    return e;
  }

  const css = `
  #ksg-btn{position:fixed;right:16px;bottom:16px;z-index:99998;padding:10px 16px;border:0;border-radius:22px;
    background:#232f3e;color:#fff;font-size:14px;font-weight:bold;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.35)}
  #ksg-btn:hover{background:#37475a}
  #ksg-ov{position:fixed;inset:0;z-index:99999;background:#f3f3f3;color:#111;overflow-y:auto;overflow-x:hidden;font-size:13px}
  #ksg-hd{position:sticky;top:0;background:#232f3e;color:#fff;padding:10px 16px;display:flex;flex-wrap:wrap;gap:10px;align-items:center;z-index:1}
  #ksg-hd b{font-size:15px}
  #ksg-hd input[type=text],#ksg-hd select{padding:5px 8px;border-radius:4px;border:0;font-size:13px}
  #ksg-hd button{padding:5px 12px;border-radius:4px;border:0;cursor:pointer;font-size:13px}
  #ksg-hd label{display:flex;align-items:center;gap:4px;cursor:pointer}
  #ksg-hd a{color:#fff!important;text-decoration:underline}
  #ksg-stat{margin-left:auto}
  #ksg-msg{padding:8px 16px;color:#b12704}
  #ksg-msg:empty{display:none}
  #ksg-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;padding:16px}
  .ksg-card{background:#fff;border-radius:6px;padding:8px;display:flex;flex-direction:column;gap:4px;
    text-decoration:none!important;color:#111!important;box-shadow:0 1px 2px rgba(0,0,0,.15)}
  .ksg-card:hover{box-shadow:0 2px 10px rgba(0,0,0,.3)}
  .ksg-card img{width:100%;height:200px;object-fit:contain;background:#fafafa}
  .ksg-name{font-weight:bold;line-height:1.35;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
  .ksg-cnt{color:#565959}
  .ksg-price{color:#b12704;font-weight:bold}
  .ksg-sum{color:#565959;font-size:12px}
  #ksg-body{padding:16px;max-width:1100px;margin:0 auto}
  .ksg-sec{background:#fff;border-radius:6px;box-shadow:0 1px 2px rgba(0,0,0,.15);margin-bottom:16px}
  .ksg-sec>summary,.ksg-sec>h3{margin:0;padding:12px 16px;font-size:15px;font-weight:bold;cursor:pointer}
  .ksg-sec>h3{cursor:default;border-bottom:1px solid #eee}
  .ksg-title{border-top:1px solid #eee}
  .ksg-title>summary{padding:8px 16px 8px 28px;cursor:pointer;display:flex;gap:12px;align-items:baseline}
  .ksg-title>summary .ksg-tname{font-weight:bold;flex:1}
  .ksg-meta{color:#565959;font-size:12px;white-space:nowrap}
  table.ksg-tbl{width:100%;border-collapse:collapse}
  .ksg-tbl td{padding:6px 10px;border-top:1px solid #eee;vertical-align:top;overflow-wrap:anywhere}
  .ksg-tbl td.d{white-space:nowrap;color:#565959;width:7.5em}
  .ksg-tbl td.p{white-space:nowrap;text-align:right;width:9em}
  .ksg-tbl td.o{white-space:nowrap;width:5em}
  .ksg-tbl td.i{width:48px}
  .ksg-tbl img{width:40px;height:40px;object-fit:contain}
  .ksg-tbl a{color:#007185!important}
  .ksg-vols td{padding-left:44px}
  .ksg-note{color:#565959;font-size:11px}
  .ksg-empty{padding:12px 16px;color:#565959}
  #ksg-upd{display:flex;flex-wrap:wrap;gap:12px;align-items:center;padding:8px 16px;background:#fff3cd;color:#111;border-bottom:1px solid #f0d58c}
  #ksg-upd a{color:#007185!important;font-weight:bold}
  #ksg-upd button{margin-left:auto;border:0;background:none;font-size:16px;cursor:pointer;color:#565959}`;

  function notice(text) {
    const n = el('div', { textContent: text });
    n.style.cssText = 'position:fixed;left:50%;top:20px;transform:translateX(-50%);z-index:100000;' +
      'background:#232f3e;color:#fff;padding:12px 18px;border-radius:8px;font-size:14px;box-shadow:0 2px 10px rgba(0,0,0,.4)';
    document.body.append(n);
    setTimeout(() => n.remove(), 5000);
  }

  // ---- 共通: タイトルの正規化 (シリーズ情報が無い商品用) ----
  function normalizeTitle(title) {
    let s = title.normalize('NFKC').replace(/【[^】]*】/g, ' ').trim();
    let m;
    while ((m = s.match(/^(.*\S)\s*\([^()]*\)\s*$/))) s = m[1];   // 末尾の (レーベル名) (1) を除去
    if ((m = s.match(/^(.{2,}?)\s+\d{1,3}\s+\D/))) s = m[1];      // 「幼女戦記 12 副題」→「幼女戦記」
    if ((m = s.match(/^(.{2,}?)\s*\(\d{1,3}\)\s*\S/))) s = m[1];   // 「作品名(5) ~副題~」→「作品名」
    for (let i = 0; i < 2; i++) {
      s = s.replace(/[\s:：\-―]*(?:第?\s*\d+(?:\.\d+)?\s*(?:巻|話|集)?|vol\.?\s*\d+|\s[上中下]巻?)\s*$/i, '').trim();
    }
    return s || title.trim();
  }
  function volumeOf(title) {
    const s = title.normalize('NFKC').replace(/【[^】]*】/g, ' ').replace(/\([^()\d]*\)\s*$/, '');
    const m = s.match(/(\d+)(?!.*\d)/);
    return m ? parseInt(m[1], 10) : null;
  }

  async function fetchDoc(url) {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    if (doc.querySelector('form[action*="validateCaptcha"]')) throw new Error('Amazon が確認画面(CAPTCHA)を返しました');
    if (doc.querySelector('#ap_email, #ap_password, form[name="signIn"]')) throw new Error('サインインが必要です');
    return doc;
  }

  function cacheGet(key) { try { return JSON.parse(sessionStorage.getItem(key)); } catch (e) { return null; } }
  function cacheSet(key, v) { try { sessionStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* 容量超過は無視 */ } }

  // =====================================================================
  //  セール・検索一覧モード (セール特集ページもここで扱う)
  // =====================================================================
  const Search = (() => {
    const SAFETY_MAX_PAGES = 60;   // 念のための上限 (Amazon 側は通常 20 ページで打ち切り)
    const ALL_SORTS = ['relevanceblender', 'exact-aware-popularity-rank', 'price-asc-rank',
      'price-desc-rank', 'review-rank', 'date-desc-rank'];
    const DROP_PARAMS = ['page', 'qid', 'ref', 'xpid', 'sprefix', 'crid'];

    // 読み込み元: 検索一覧ならそのページ、セール特集ページならそのノードの検索一覧
    // 読み込み元の検索一覧。セール特集ページでは「すべての対象タイトルを見る」のリンク先が見つかったときだけ設定する
    let SOURCE = MODE === 'deals' ? null : location.href;
    let fromPage = false;   // 検索一覧を使わず、表示中のページから読み取ったとき true

    function baseUrl() {
      const u = new URL(SOURCE);
      DROP_PARAMS.forEach(p => u.searchParams.delete(p));
      return u;
    }
    function pageUrl(page, sort) {
      const u = baseUrl();
      if (sort) u.searchParams.set('s', sort);
      u.searchParams.set('page', String(page));
      return u.toString();
    }
    // クリック先: 今のセール(絞り込み条件)を保ったままタイトルで検索
    function searchUrl(name) {
      if (fromPage) {
        const u = new URL('/s', location.origin);
        u.searchParams.set('k', name);
        u.searchParams.set('i', 'digital-text');
        return u.toString();
      }
      const u = baseUrl();
      u.searchParams.delete('s');
      u.searchParams.set('k', name);
      return u.toString();
    }

    function parseDoc(doc) {
      const out = [];
      doc.querySelectorAll('[data-component-type="s-search-result"]').forEach(node => {
        const asin = node.getAttribute('data-asin');
        const h2 = node.querySelector('h2');
        if (!asin || !h2) return;
        const title = h2.textContent.trim();
        const item = { asin, title, img: null, price: null, seriesAsin: null, seriesName: null, total: null, vol: null };
        const img = node.querySelector('img.s-image');
        if (img) item.img = img.getAttribute('src');
        const pr = node.querySelector('.a-price .a-offscreen');
        if (pr) {
          const n = parseInt(pr.textContent.replace(/[^\d]/g, ''), 10);
          if (!isNaN(n)) item.price = n;
        }
        for (const a of node.querySelectorAll('a')) {
          const m = a.textContent.trim().match(/^全(\d+)巻中第(\d+)巻[:：]\s*(.+)$/);
          if (!m) continue;
          item.total = parseInt(m[1], 10);
          item.vol = parseInt(m[2], 10);
          item.seriesName = m[3].trim();
          const am = (a.getAttribute('href') || '').match(/\/dp\/([A-Z0-9]{10})/);
          if (am) item.seriesAsin = am[1];
          break;
        }
        if (item.vol == null) item.vol = volumeOf(title);
        out.push(item);
      });
      return out;
    }

    // ---- セール特集ページ (amz-books/book-deals) 用 ----
    // 本は Web コンポーネント(bds-unified-book-faceout)の Shadow DOM の中にあるので、Shadow DOM の中まで探す
    function deepAll(root, sel, out) {
      out = out || [];
      root.querySelectorAll(sel).forEach(e => { if (!e.closest('#ksg-ov')) out.push(e); });
      root.querySelectorAll('*').forEach(e => { if (e.shadowRoot) deepAll(e.shadowRoot, sel, out); });
      return out;
    }
    const clean = s => (s || '').replace(/\s+/g, ' ').trim();
    const asinOf = href => ((href || '').match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/) || [])[1] || null;
    const newItem = asin => ({ asin, title: '', img: null, price: null, seriesAsin: null, seriesName: null, total: null, vol: null });
    // 「￥1,234」を拾う。定価と割引後の両方が出ていることがあるので安い方(=セール価格)を使う
    function minYen(text) {
      const ns = [...(text || '').matchAll(/[￥¥]\s?([\d,]+)/g)].map(m => parseInt(m[1].replace(/,/g, ''), 10)).filter(n => !isNaN(n) && n > 0);
      return ns.length ? Math.min(...ns) : null;
    }

    // 「すべての対象タイトルを見る」のリンク先(検索一覧)を探す
    function findAllTitlesUrl() {
      const a = deepAll(document, 'a[href]').find(x => /対象(タイトル|作品|商品)/.test(clean(x.textContent)) && /すべて|全て|一覧/.test(clean(x.textContent)));
      if (!a) return null;
      try {
        const u = new URL(a.getAttribute('href'), location.origin);
        return u.origin === location.origin && /^\/s(\/|$)/.test(u.pathname) ? u.toString() : null;
      } catch (e) { return null; }
    }

    // ページに埋め込まれた棚(カルーセル)のデータ: window に渡される payload の JSON を取り出す
    function grabObject(t, i) {
      let d = 0, s = -1, q = false, esc = false;
      for (let k = i; k < t.length; k++) {
        const c = t[k];
        if (q) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') q = false; continue; }
        if (c === '"') q = true;
        else if (c === '{') { if (d++ === 0) s = k; }
        else if (c === '}' && --d === 0) return t.slice(s, k + 1);
      }
      return null;
    }
    function readPayloads(byAsin) {
      document.querySelectorAll('script').forEach(sc => {
        const t = sc.textContent;
        const i = t.indexOf('payload:');
        if (i < 0 || !/cardsToRender/.test(t)) return;
        let p;
        try { p = JSON.parse(grabObject(t, i)); } catch (e) { return; }
        (p.entities || []).forEach(en => {
          const asin = en.asin || asinOf(en.detailPageURL);
          if (!asin) return;
          const it = byAsin.get(asin) || newItem(asin);
          if (en.primaryText && en.primaryText.length > it.title.length) it.title = clean(en.primaryText);
          if (!it.img && en.coverImageID) it.img = `https://m.media-amazon.com/images/I/${en.coverImageID}._SY300_.jpg`;
          if (it.price == null) {
            // 価格の項目名が分からないので、price を含む項目の文字列から拾う
            const txt = Object.keys(en).filter(k => /price/i.test(k)).map(k => JSON.stringify(en[k])).join(' ');
            it.price = minYen(txt);
          }
          byAsin.set(asin, it);
        });
      });
    }
    // 画面上の本(棚と「もっと読み込む」で増える一覧の両方)
    function readFaceouts(byAsin) {
      deepAll(document, 'bds-unified-book-faceout').forEach(fo => {
        const root = fo.shadowRoot || fo;
        const link = deepAll(root, 'a[href*="/dp/"]')[0];
        const asin = fo.getAttribute('data-csa-c-item-id') || (link && asinOf(link.getAttribute('href')));
        if (!asin) return;
        const it = byAsin.get(asin) || newItem(asin);
        const img = deepAll(root, 'img')[0];
        const cands = deepAll(root, '[class*="title"], [class*="Title"]').map(e => clean(e.textContent));
        if (img && img.alt) cands.push(clean(img.alt));
        if (link) cands.push(clean(link.getAttribute('aria-label') || link.title));
        cands.filter(c => c && !/^[\s￥¥\d,.%OFFポイント()]+$/i.test(c))
          .forEach(c => { if (c.length > it.title.length) it.title = c; });
        if (!it.img && img) it.img = img.currentSrc || img.getAttribute('src');
        if (it.price == null) {
          const text = deepAll(root, '*').map(e => (e.childElementCount ? '' : e.textContent)).join(' ');
          it.price = minYen(text);
        }
        byAsin.set(asin, it);
      });
    }
    // 一覧の続きを出すボタン(「その他」など)を探す。
    // 新しいページでは <bds-button>その他</bds-button> のように、文字は部品の外側にあり、
    // 中の本物のボタン(Shadow DOM 内)には slot で差し込まれるだけなので、文字のある要素から押す先をたどる。
    // ※ AI アシスタント(Rufus)の履歴の「もっと読み込む」ボタンは除外する。
    //   ただしセールの一覧(おすすめのモザイク表示)自体も Rufus の仕組みで描かれているので、Rufus 全体は除外しない
    const MORE_RE = /^(その他|もっと読み込む|さらに読み込む|さらに表示|もっと表示|結果をさらに表示)/;
    const EXCLUDE = '#rufus-load-more-history-button, #navbar, #navFooter, #nav-main';
    // 実ページで確認したボタン: <button aria-label="その他のおすすめを表示" data-testid="mosaic_card.bottomBtn">その他 …</button>
    const KNOWN_MORE = '[data-testid="mosaic_card.bottomBtn"], [data-testid$=".bottomBtn"]';
    const CLICKABLE = 'button, a, [role="button"], input[type="button"]';
    function labelOf(e) {
      let t = clean(e.textContent || e.value);
      if (!t && e.querySelectorAll) {
        t = clean([...e.querySelectorAll('slot')].map(s => s.assignedNodes({ flatten: true }).map(n => n.textContent).join('')).join(''));
      }
      return t;
    }
    function moreButtons(stats) {
      const targets = [];
      let texts = 0;
      deepAll(document, KNOWN_MORE).forEach(e => {
        if (!e.disabled && !e.closest(EXCLUDE)) targets.push({ el: e, label: labelOf(e) || e.getAttribute('aria-label') || 'その他', real: 2 });
      });
      deepAll(document, '*').forEach(e => {
        if (e.closest(EXCLUDE)) return;
        let t = labelOf(e);
        if (t && !MORE_RE.test(t) && e.matches(CLICKABLE)) t = clean(e.getAttribute('aria-label')) || t;
        if (!t || t.length > 20 || !MORE_RE.test(t)) return;
        texts++;
        // 押す先: 部品の中のボタン → 自分か祖先のボタン → 自分自身
        const inner = e.shadowRoot && deepAll(e.shadowRoot, CLICKABLE)[0];
        const target = inner || e.closest(CLICKABLE) || e;
        if (target.disabled || targets.some(x => x.el === target)) return;
        // ページを移動するふつうのリンク(カテゴリの「その他」など)は押さない
        if (target.tagName === 'A') {
          const href = target.getAttribute('href') || '';
          if (href && href !== '#' && !/^javascript:/i.test(href)) {
            try {
              const u = new URL(href, location.href);
              if (u.origin !== location.origin || u.pathname !== location.pathname) return;
            } catch (err) { return; }
          }
        }
        targets.push({ el: target, label: t, real: (target.matches(CLICKABLE) || !!e.shadowRoot) ? 1 : 0 });
      });
      if (stats) stats.texts = texts;
      // 本物のボタンを先に
      return targets.sort((a, b) => b.real - a.real).map(x => Object.assign(x.el, { __ksgLabel: x.label }));
    }
    // ページの本は、スクロールして画面に入るまで表示されない(遅延表示)ので、
    // 少しずつ下までスクロールしながら読み取り、一覧の続きを出すボタンも押していく。
    // 一度でも表示された本はすべて残す(タブ切り替えなどで入れ替わっても失わない)
    async function readDealsPage(onProgress, stats) {
      const byAsin = new Map();
      readPayloads(byAsin);
      stats.embedded = byAsin.size;
      const startY = window.scrollY;
      const pageHeight = () => document.documentElement.scrollHeight;
      const shownCount = () => deepAll(document, 'bds-unified-book-faceout').length;
      async function sweep(fromY) {
        const step = Math.max(300, Math.floor(window.innerHeight * 0.8));
        for (let y = Math.max(0, fromY), i = 0; i < 400; y += step, i++) {
          window.scrollTo(0, y);
          await sleep(350);
          readFaceouts(byAsin);
          onProgress(`ページをスクロールして本を読み込んでいます… (${byAsin.size} 冊)`);
          if (y + window.innerHeight >= pageHeight()) break;
        }
      }
      // リンク型のボタンでページを移動してしまわないよう、押したときの移動だけ止める
      function press(b) {
        const stop = e => e.preventDefault();
        if (b.tagName === 'A') window.addEventListener('click', stop, { once: true });
        b.click();
        setTimeout(() => window.removeEventListener('click', stop), 0);
      }
      async function waitLoaded(b, h0, c0) {
        for (let w = 0; w < 32; w++) {
          await sleep(250);
          if (pageHeight() !== h0 || shownCount() !== c0 || !b.isConnected || !b.getClientRects().length) break;
        }
        await sleep(500);
      }

      await sweep(0);
      const bad = new Set();   // 押しても本が増えなかったボタン
      stats.clicks = 0;
      for (let n = 0; n < 150; n++) {
        const btns = moreButtons(n === 0 ? stats : null).filter(x => !bad.has(x))
          .sort((x, y) => (y.__ksgLabel === stats.button) - (x.__ksgLabel === stats.button));
        if (n === 0) stats.found = btns.map(b => `${b.tagName.toLowerCase()}「${b.__ksgLabel}」`).slice(0, 5);
        let grew = false;
        for (const b of btns.slice(0, 4)) {
          const size = byAsin.size;
          b.scrollIntoView({ block: 'center' });
          await sleep(300);
          const y = window.scrollY;
          onProgress(`ページの「${b.__ksgLabel}」を押して本を読み込んでいます… (${size} 冊)`);
          const h0 = pageHeight(), c0 = shownCount();
          press(b);
          await waitLoaded(b, h0, c0);
          await sweep(y - window.innerHeight);
          if (byAsin.size > size) { grew = true; stats.clicks++; stats.button = b.__ksgLabel; break; }
          bad.add(b);
        }
        if (!grew) break;
      }
      window.scrollTo(0, startY);
      readFaceouts(byAsin);
      stats.shown = byAsin.size - stats.embedded;
      parseCurrentPage().forEach(it => { if (!byAsin.has(it.asin)) byAsin.set(it.asin, it); });
      return [...byAsin.values()].filter(it => it.title).map(it => {
        if (it.vol == null) it.vol = volumeOf(it.title);
        return it;
      });
    }

    // 予備: 表示中のページから、商品リンクを手がかりに読み取る
    function parseCurrentPage() {
      const byAsin = new Map();
      document.querySelectorAll('a[href*="/dp/"], a[href*="/gp/product/"]').forEach(a => {
        if (a.closest('#ksg-ov')) return;
        const m = (a.getAttribute('href') || '').match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/);
        if (!m) return;
        const asin = m[1];
        // 商品タイル: data-asin を持つ祖先か、画像を含む少し上の要素
        let box = a.closest('[data-asin="' + asin + '"]');
        if (!box) { box = a; for (let i = 0; i < 4 && box.parentElement && !box.querySelector('img'); i++) box = box.parentElement; }
        let it = byAsin.get(asin);
        if (!it) { it = { asin, title: '', img: null, price: null, seriesAsin: null, seriesName: null, total: null, vol: null }; byAsin.set(asin, it); }
        const img = box.querySelector('img');
        const text = (a.getAttribute('aria-label') || a.title || a.textContent || '').replace(/\s+/g, ' ').trim();
        const cand = [text, img && img.alt ? img.alt.trim() : ''].filter(t => t && !/^[\s￥¥\d,.%OFFポイント]+$/i.test(t));
        cand.forEach(t => { if (t.length > it.title.length) it.title = t; });
        if (!it.img && img) it.img = img.currentSrc || img.getAttribute('src');
        if (it.price == null) {
          const p = box.querySelector('.a-price .a-offscreen');
          const pt = p ? p.textContent : ((box.textContent || '').match(/[￥¥]\s?[\d,]+/) || [''])[0];
          const n = parseInt(pt.replace(/[^\d]/g, ''), 10);
          if (!isNaN(n)) it.price = n;
        }
      });
      return [...byAsin.values()].filter(it => it.title).map(it => {
        const s = it.title.match(/全(\d+)巻中第(\d+)巻[:：]\s*(.+)$/);
        if (s) { it.total = +s[1]; it.vol = +s[2]; }
        if (it.vol == null) it.vol = volumeOf(it.title);
        return it;
      });
    }

    async function collect(multiSort, onProgress) {
      const items = new Map();
      const current = new URL(SOURCE).searchParams.get('s');
      const sorts = multiSort ? [current, ...ALL_SORTS.filter(s => s !== current)] : [current];
      let error = null;
      outer:
      for (let si = 0; si < sorts.length; si++) {
        for (let p = 1; p <= SAFETY_MAX_PAGES; p++) {
          onProgress(`読み込み中… 並び順 ${si + 1}/${sorts.length}・${p} ページ目 (${items.size} 冊)`);
          let doc;
          try {
            doc = await fetchDoc(pageUrl(p, sorts[si]));
          } catch (e) {
            error = e.message;
            break outer;
          }
          const found = parseDoc(doc);
          found.forEach(it => { if (!items.has(it.asin)) items.set(it.asin, it); });
          if (!doc.querySelector('a.s-pagination-next') || found.length === 0) break;
          await sleep(DELAY_MS);
        }
      }
      return { items: [...items.values()], error };
    }

    function group(items) {
      const map = new Map();
      items.forEach((it, idx) => {
        const name = it.seriesName || normalizeTitle(it.title);
        const key = it.seriesAsin ? 'S:' + it.seriesAsin : 'T:' + name;
        let g = map.get(key);
        if (!g) {
          g = { key, name, seriesAsin: it.seriesAsin, total: it.total, items: [], order: idx };
          map.set(key, g);
        }
        if (it.total && (!g.total || it.total > g.total)) g.total = it.total;
        g.items.push(it);
      });
      const groups = [...map.values()];
      groups.forEach(g => {
        g.items.sort((a, b) => (a.vol ?? 1e9) - (b.vol ?? 1e9));
        const prices = g.items.map(i => i.price).filter(p => p != null);
        g.min = prices.length ? Math.min(...prices) : null;
        g.max = prices.length ? Math.max(...prices) : null;
        g.sum = prices.reduce((a, b) => a + b, 0);
        g.cover = (g.items.find(i => i.img) || {}).img || null;
      });
      return groups;
    }

    let state = { groups: [], items: [] };

    function render() {
      const grid = document.getElementById('ksg-grid');
      const q = norm(document.getElementById('ksg-q').value.trim());
      const sort = document.getElementById('ksg-sort').value;
      let gs = state.groups.filter(g => !q || norm(g.name).includes(q));
      const cmp = {
        order: (a, b) => a.order - b.order,
        count: (a, b) => b.items.length - a.items.length || a.order - b.order,
        price: (a, b) => (a.min ?? 1e9) - (b.min ?? 1e9) || a.order - b.order,
        sum: (a, b) => a.sum - b.sum || a.order - b.order,
        name: (a, b) => a.name.localeCompare(b.name, 'ja'),
      }[sort];
      gs = gs.slice().sort(cmp);
      grid.textContent = '';
      const frag = document.createDocumentFragment();
      gs.forEach(g => {
        const n = g.items.length;
        const cnt = g.total ? `セール対象 ${n}冊 / 全${g.total}巻` : `セール対象 ${n}冊`;
        const price = g.min == null ? '' : (g.min === g.max ? yen(g.min) : `${yen(g.min)}〜${yen(g.max)}`);
        frag.append(el('a', { className: 'ksg-card', href: searchUrl(g.name), target: '_blank', rel: 'noopener', title: g.name }, [
          el('img', { src: g.cover || '', loading: 'lazy', alt: '' }),
          el('div', { className: 'ksg-name', textContent: g.name }),
          el('div', { className: 'ksg-cnt', textContent: cnt }),
          el('div', { className: 'ksg-price', textContent: price }),
          el('div', { className: 'ksg-sum', textContent: n > 1 && g.sum ? `${n}冊合計 ${yen(g.sum)}` : '' }),
        ]));
      });
      grid.append(frag);
      document.getElementById('ksg-stat').textContent = `${gs.length} タイトル / ${state.items.length} 冊`;
    }

    async function load(force) {
      const multi = document.getElementById('ksg-multi').checked;
      const msg = document.getElementById('ksg-msg');
      const progress = t => { msg.textContent = t; };
      let data = null;
      let note = '';
      fromPage = false;
      document.getElementById('ksg-grid').textContent = '';
      if (MODE === 'deals' && !SOURCE) SOURCE = findAllTitlesUrl();
      if (SOURCE) {
        const cacheKey = 'ksg:' + (multi ? 'M:' : 'S:') + baseUrl().toString();
        data = force ? null : cacheGet(cacheKey);
        if (!data) {
          data = await collect(multi, progress);
          if (!data.error && data.items.length) cacheSet(cacheKey, data);
        }
      }
      const listLink = document.getElementById('ksg-aslist');
      if (listLink) {
        listLink.style.display = SOURCE ? '' : 'none';
        if (SOURCE) listLink.href = baseUrl().toString();
      }
      if (MODE === 'deals') {
        // セール特集ページ: 一覧(あれば)とページ上の本を合わせる。一覧の本はシリーズ情報があるので優先する
        const stats = {};
        const byAsin = new Map();
        const list = data && !data.error ? data.items : [];
        list.forEach(it => byAsin.set(it.asin, it));
        (await readDealsPage(progress, stats)).forEach(it => { if (!byAsin.has(it.asin)) byAsin.set(it.asin, it); });
        fromPage = list.length === 0;
        data = { items: [...byAsin.values()], error: data && data.error };
        note = `読み取り: ${SOURCE ? `対象タイトル一覧 ${list.length} 冊・` : ''}ページ埋め込み ${stats.embedded} 冊・画面上 ${stats.shown} 冊` +
          `(重複を除いて ${data.items.length} 冊)。「${stats.button || 'その他'}」を ${stats.clicks} 回押しました` +
          (stats.clicks === 0 ? `(見つかったボタン: ${(stats.found || []).join('、') || 'なし'}・文字の一致 ${stats.texts || 0} か所)` : '') +
          (fromPage ? '。シリーズ情報が無いため、タイトルの文字からまとめています。' : '');
      }
      state = { items: data.items, groups: group(data.items) };
      msg.textContent = (data.error ? `途中で停止しました (${data.error})。取得できた分だけ表示しています。` : '') + note;
      render();
    }

    function build() {
      const q = el('input', { id: 'ksg-q', type: 'text', placeholder: 'タイトルで絞り込み' });
      const sort = el('select', { id: 'ksg-sort' }, [
        el('option', { value: 'order', textContent: '元の並び順' }),
        el('option', { value: 'count', textContent: '対象冊数が多い順' }),
        el('option', { value: 'price', textContent: '1冊の最安値が安い順' }),
        el('option', { value: 'sum', textContent: '合計が安い順' }),
        el('option', { value: 'name', textContent: 'タイトル順' }),
      ]);
      const multi = el('input', { id: 'ksg-multi', type: 'checkbox' });
      const reload = el('button', { textContent: '再読み込み' });
      const close = el('button', { textContent: '閉じる' });
      // セール特集ページでは、フィルタで絞れる検索一覧へのリンクを出す
      // (検索一覧が見つかったときだけ表示。href は load で設定)
      const asList = MODE === 'deals'
        ? el('a', { id: 'ksg-aslist', href: '#', target: '_blank', rel: 'noopener', textContent: '検索一覧で開く',
          title: 'このセールを Amazon の検索一覧で開きます。左のフィルタで絞ってからまとめると全件を拾いやすくなります' })
        : null;
      if (asList) asList.style.display = 'none';
      const ov = el('div', { id: 'ksg-ov' }, [
        el('div', { id: 'ksg-hd' }, [
          el('b', { textContent: 'タイトル別まとめ' }), q, sort,
          el('label', { title: 'Amazon は1つの並び順につき20ページまでしか返さないため、並び順を変えて読み込み件数を増やします(時間がかかります)' },
            [multi, '全並び順で読み込む']),
          reload, asList, el('span', { id: 'ksg-stat' }), close,
        ]),
        el('div', { id: 'ksg-msg' }),
        el('div', { id: 'ksg-grid' }),
      ]);
      document.body.append(ov);
      q.addEventListener('input', render);
      sort.addEventListener('change', render);
      multi.addEventListener('change', () => load(false));
      reload.addEventListener('click', () => load(true));
      close.addEventListener('click', () => { ov.style.display = 'none'; });
      load(false);
    }

    return { build, buttonLabel: 'タイトル別にまとめる' };
  })();

  // =====================================================================
  //  注文履歴モード
  // =====================================================================
  const Orders = (() => {
    const MAX_PAGES_PER_PERIOD = 300;  // 念のための上限 (1ページ10件)

    function currentPeriod() {
      const u = new URL(location.href);
      const sel = document.querySelector('#time-filter');
      return u.searchParams.get('timeFilter') || u.searchParams.get('orderFilter') || (sel && sel.value) || 'months-3';
    }
    function periodOptions() {
      const sel = document.querySelector('#time-filter');
      const opts = sel ? [...sel.options].map(o => ({ value: o.value, label: o.textContent.trim() })) : [];
      if (!opts.some(o => o.value === currentPeriod())) opts.unshift({ value: currentPeriod(), label: currentPeriod() });
      const years = opts.filter(o => /^year-\d{4}$/.test(o.value));
      if (years.length > 1) opts.push({ value: 'all', label: `全期間 (${years.length}年分・時間がかかります)` });
      return opts;
    }
    function yearPeriods() {
      return periodOptions().filter(o => /^year-\d{4}$/.test(o.value)).map(o => o.value);
    }
    function pageUrl(period, page) {
      const u = new URL('/your-orders/orders', location.origin);
      u.searchParams.set('timeFilter', period);
      u.searchParams.set('page', String(page));
      // 注文内容が暗号化されずに返る、Amazon 自身の代替表示を使う
      u.searchParams.set('disableCsd', 'missing-library');
      return u.toString();
    }

    const txt = n => (n ? n.textContent.replace(/\s+/g, ' ').trim() : '');

    function parseDoc(doc) {
      const orders = [];
      let skipped = 0;
      const cards = [...doc.querySelectorAll('.order-card')];
      if (cards.some(c => /SiegeClientSideDecryption/.test(c.innerHTML) && !c.querySelector('.yohtmlc-product-title, .yo-enhanced-title'))) {
        throw new Error('注文内容が読み取れない形式で返されました(Amazon の仕様変更の可能性があります)');
      }
      cards.forEach(c => {
        const head = [...c.querySelectorAll('.order-header__header-list-item')].map(txt);
        // 「注文日」のほか「サブスクリプション課金日」などもあるので、最初に出てくる日付を使う
        const date = (head.join(' ').match(/\d{4}年\d{1,2}月\d{1,2}日/) || [''])[0];
        const totalText = (head.find(h => h.startsWith('合計')) || '').replace(/^合計\s*/, '');
        const total = parseInt(totalText.replace(/[^\d]/g, ''), 10);
        const orderId = ((head.find(h => h.startsWith('注文番号')) || '').match(/[A-Z0-9]{3}-\d{7}-\d{7}/) || [])[0] || '';
        const detail = [...c.querySelectorAll('a')].find(a => /注文内容/.test(a.textContent));
        const cardIsKindle = /Kindle版/.test(c.textContent);
        // 商品は通常の縦並び(.item-box)か、まとめ買い時の横並びカード(.yo-enhanced-item-carousel__card)
        const boxes = [...c.querySelectorAll('.item-box, .yo-enhanced-item-carousel__card')];
        const items = [];
        (boxes.length ? boxes : [c]).forEach(b => {
          const t = b.querySelector('.yohtmlc-product-title, .yo-enhanced-title');
          if (!t) return;
          const a = t.querySelector('a') || t.closest('a') || b.querySelector('a[href*="/dp/"]');
          const href = a ? a.getAttribute('href') : '';
          const img = b.querySelector('.product-image img, .yo-enhanced-card-image img, img');
          items.push({
            title: txt(t),
            asin: ((href || '').match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/) || [])[1] || '',
            img: img ? img.getAttribute('src') : null,
            kindle: /Kindle版/.test(b.textContent) || (cardIsKindle && (boxes.length <= 1)),
          });
        });
        if (!items.length) { skipped++; return; }
        orders.push({
          date, total: isNaN(total) ? null : total, orderId,
          detail: detail ? detail.getAttribute('href') : (orderId ? '/your-orders/order-details?orderID=' + orderId : ''),
          items,
        });
      });
      const last = doc.querySelector('.a-pagination li:last-child');
      const hasNext = !!(last && last.querySelector('a'));
      return { orders, hasNext, skipped, cardCount: cards.length };
    }

    async function collect(period, onProgress) {
      const periods = period === 'all' ? yearPeriods() : [period];
      const orders = [];
      const seen = new Set();
      let error = null, skipped = 0;
      outer:
      for (let pi = 0; pi < periods.length; pi++) {
        for (let p = 0; p < MAX_PAGES_PER_PERIOD; p++) {
          const label = periods.length > 1 ? `${periods[pi].replace('year-', '')}年・` : '';
          onProgress(`読み込み中… ${label}${p + 1} ページ目 (${orders.length} 件の注文)`);
          let r;
          try {
            r = parseDoc(await fetchDoc(pageUrl(periods[pi], p)));
          } catch (e) {
            error = e.message;
            break outer;
          }
          skipped += r.skipped;
          r.orders.forEach(o => {
            const key = o.orderId || (o.date + o.items.map(i => i.asin).join());
            if (seen.has(key)) return;
            seen.add(key);
            orders.push(o);
          });
          if (!r.hasNext || r.cardCount === 0) break;
          await sleep(DELAY_MS);
        }
      }
      return { orders, error, skipped };
    }

    // 行に展開: Kindle はタイトル別グループへ、それ以外は1商品1行
    function split(orders) {
      const others = [];
      const kindle = new Map();
      orders.forEach((o, oi) => {
        const n = o.items.length;
        o.items.forEach(it => {
          const row = {
            date: o.date, title: it.title, asin: it.asin, img: it.img, detail: o.detail,
            // 1商品だけの注文なら合計=その商品の価格。複数商品なら注文合計として表示
            price: n === 1 ? o.total : null, orderTotal: o.total, orderCount: n, order: oi,
          };
          if (!it.kindle) { others.push(row); return; }
          const name = normalizeTitle(it.title);
          let g = kindle.get(name);
          if (!g) { g = { name, rows: [], order: oi }; kindle.set(name, g); }
          row.vol = volumeOf(it.title);
          g.rows.push(row);
        });
      });
      const groups = [...kindle.values()];
      groups.forEach(g => {
        g.rows.sort((a, b) => (a.vol ?? 1e9) - (b.vol ?? 1e9) || a.order - b.order);
        // まとめ買いの巻は1冊ごとの金額が分からないので、全巻の金額が分かるときだけ合計を出す
        g.sum = g.rows.every(r => r.price != null) ? g.rows.reduce((s, r) => s + r.price, 0) : null;
        g.latest = g.rows.reduce((m, r) => (r.order < m.order ? r : m), g.rows[0]).date;
      });
      return { others, groups };
    }

    let state = { orders: [], others: [], groups: [] };
    const dp = asin => (asin ? '/dp/' + asin : null);

    function priceCell(r) {
      if (r.price != null) return el('td', { className: 'p', textContent: yen(r.price) });
      if (r.orderTotal == null) return el('td', { className: 'p' });
      return el('td', { className: 'p' }, [yen(r.orderTotal), el('div', { className: 'ksg-note', textContent: `注文合計・${r.orderCount}点` })]);
    }
    function linkOrText(text, href) {
      return href ? el('a', { href, target: '_blank', rel: 'noopener', textContent: text }) : document.createTextNode(text);
    }
    function detailCell(r) {
      return el('td', { className: 'o' }, [r.detail ? el('a', { href: r.detail, target: '_blank', rel: 'noopener', textContent: '注文詳細' }) : null]);
    }

    function render() {
      const body = document.getElementById('ksg-body');
      const q = norm(document.getElementById('ksg-q').value.trim());
      const hit = s => !q || norm(s).includes(q);
      body.textContent = '';

      // Kindle: 全体を1つに折りたたみ → タイトル別 → 巻
      const groups = state.groups
        .map(g => (hit(g.name) ? g : { ...g, rows: g.rows.filter(r => hit(r.title)) }))
        .filter(g => g.rows.length)
        .sort((a, b) => a.order - b.order);
      const kCount = groups.reduce((s, g) => s + g.rows.length, 0);
      const kSec = el('details', { className: 'ksg-sec', open: !!q && kCount > 0 }, [
        el('summary', { textContent: `Kindle (${groups.length} タイトル / ${kCount} 冊) — 押すと開きます` }),
      ]);
      groups.forEach(g => {
        const t = el('details', { className: 'ksg-title' }, [
          el('summary', {}, [
            el('span', { className: 'ksg-tname', textContent: g.name }),
            el('span', { className: 'ksg-meta', textContent: `${g.rows.length}冊` + (g.sum ? `・${yen(g.sum)}` : '') + `・最終 ${g.latest}` }),
          ]),
        ]);
        t.addEventListener('toggle', () => {
          if (!t.open || t.querySelector('table')) return;
          const tbl = el('table', { className: 'ksg-tbl ksg-vols' });
          g.rows.forEach(r => tbl.append(el('tr', {}, [
            el('td', { className: 'd', textContent: r.date }),
            el('td', {}, [linkOrText(r.title, dp(r.asin))]),
            priceCell(r), detailCell(r),
          ])));
          t.append(tbl);
        });
        kSec.append(t);
      });
      if (!groups.length) kSec.append(el('div', { className: 'ksg-empty', textContent: '該当なし' }));
      body.append(kSec);

      // Kindle 以外: 1商品1行
      const rows = state.others.filter(r => hit(r.title));
      const oSec = el('div', { className: 'ksg-sec' }, [el('h3', { textContent: `Kindle 以外 (${rows.length} 点)` })]);
      if (rows.length) {
        const tbl = el('table', { className: 'ksg-tbl' });
        rows.forEach(r => tbl.append(el('tr', {}, [
          el('td', { className: 'd', textContent: r.date }),
          el('td', { className: 'i' }, [r.img ? el('img', { src: r.img, loading: 'lazy', alt: '' }) : null]),
          el('td', {}, [linkOrText(r.title, dp(r.asin))]),
          priceCell(r), detailCell(r),
        ])));
        oSec.append(tbl);
      } else {
        oSec.append(el('div', { className: 'ksg-empty', textContent: '該当なし' }));
      }
      body.append(oSec);

      document.getElementById('ksg-stat').textContent =
        `注文 ${state.orders.length} 件 (Kindle ${kCount} 冊 / それ以外 ${rows.length} 点)`;
    }

    async function load(force) {
      const period = document.getElementById('ksg-period').value;
      const msg = document.getElementById('ksg-msg');
      const cacheKey = 'ksg:orders:' + period;
      let data = force ? null : cacheGet(cacheKey);
      if (!data) {
        document.getElementById('ksg-body').textContent = '';
        document.getElementById('ksg-stat').textContent = '';
        data = await collect(period, t => { msg.textContent = t; });
        if (!data.error) cacheSet(cacheKey, data);
      }
      state = { orders: data.orders, ...split(data.orders) };
      msg.textContent = data.error ? `途中で停止しました (${data.error})。取得できた分だけ表示しています。`
        : data.skipped ? `${data.skipped} 件の注文は商品名を読み取れなかったため表示していません。` : '';
      render();
    }

    function build() {
      const period = el('select', { id: 'ksg-period' },
        periodOptions().map(o => el('option', { value: o.value, textContent: o.label })));
      period.value = currentPeriod();
      const q = el('input', { id: 'ksg-q', type: 'text', placeholder: '商品名で絞り込み' });
      const reload = el('button', { textContent: '再読み込み' });
      const close = el('button', { textContent: '閉じる' });
      const ov = el('div', { id: 'ksg-ov' }, [
        el('div', { id: 'ksg-hd' }, [
          el('b', { textContent: '注文履歴まとめ' }), period, q, reload,
          el('span', { id: 'ksg-stat' }), close,
        ]),
        el('div', { id: 'ksg-msg' }),
        el('div', { id: 'ksg-body' }),
      ]);
      document.body.append(ov);
      period.addEventListener('change', () => load(false));
      q.addEventListener('input', render);
      reload.addEventListener('click', () => load(true));
      close.addEventListener('click', () => { ov.style.display = 'none'; });
      load(false);
    }

    return { build, buttonLabel: '注文履歴をまとめる' };
  })();

  // =====================================================================
  //  所蔵一覧モード (Kindle Cloud Reader のライブラリ / コンテンツと端末の管理)
  //  持っている Kindle 本を全件読み込み、作品ごとにまとめて表示し、CSV で保存する
  // =====================================================================
  const Library = (() => {
    const READER_PAGE = 'https://read.amazon.co.jp/kindle-library';
    const MAX_PAGES = 400;   // 念のための上限
    // 読み放題・貸出・サンプルなど、持っていない本の種類
    const NOT_OWNED = /unlimited|prime|koll|lending|rental|loan|sample|trial|reading/i;
    const pick = (o, keys) => { for (const k of keys) if (o && o[k] != null && o[k] !== '') return o[k]; return null; };
    const csrf = () => {
      if (window.csrfToken) return window.csrfToken;
      for (const sc of document.querySelectorAll('script')) {
        const m = sc.textContent.match(/csrfToken["']?\s*[:=]\s*["']([^"']+)["']/);
        if (m) return m[1];
      }
      const inp = document.querySelector('input[name="csrfToken"], meta[name="csrf-token"]');
      return inp ? (inp.value || inp.content) : null;
    };
    function dateOf(v) {
      if (v == null || v === '') return '';
      if (typeof v === 'number' || /^\d{10,13}$/.test(v)) {
        const n = Number(v);
        const d = new Date(n < 1e12 ? n * 1000 : n);
        return isNaN(d) ? '' : d.toLocaleDateString('sv-SE');   // YYYY-MM-DD
      }
      const s = String(v).normalize('NFKC');
      const m = s.match(/(\d{4})[年\/\-.](\d{1,2})[月\/\-.](\d{1,2})/);
      if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
      const d = new Date(s);
      return isNaN(d) ? s : d.toLocaleDateString('sv-SE');
    }
    function authorsOf(a) {
      const list = Array.isArray(a) ? a : (a ? String(a).split(/\s*[,、]\s*/) : []);
      return list.map(x => String(typeof x === 'object' ? (x.name || x.authorName || '') : x).replace(/[:：]\s*$/, '').trim())
        .filter(Boolean).join(' / ');
    }
    function toBook(it) {
      const title = String(pick(it, ['title', 'productTitle', 'name']) || '').replace(/\s*\(Japanese Edition\)\s*$/i, '').trim();
      let rawDate = pick(it, ['acquiredDate', 'acquiredTime', 'acquisitionDate', 'purchaseDate', 'orderDate']);
      if (rawDate == null) {
        // 項目名が分からないので、日付らしい値を持つ date/time/acquired を含む項目を使う
        const k = Object.keys(it || {}).find(k => /acqui|purchas|order|date|time/i.test(k) && !/release|publi|last|access|expir|modif/i.test(k)
          && dateOf(it[k]) && /^\d{4}-\d{2}-\d{2}$/.test(dateOf(it[k])));
        if (k) rawDate = it[k];
      }
      return {
        asin: pick(it, ['asin', 'ASIN']) || '',
        title,
        authors: authorsOf(pick(it, ['authors', 'author', 'authorNames'])),
        date: dateOf(rawDate),
        origin: String(pick(it, ['originType', 'origin', 'ownershipType']) || ''),
        read: pick(it, ['percentageRead', 'readingProgress']),
        img: pick(it, ['productUrl', 'productImage', 'imageUrl', 'coverUrl']),
        comic: !!pick(it, ['mangaOrComicAsin', 'isComic']),
      };
    }

    // 1) Kindle Cloud Reader: /kindle-library/search を 50 冊ずつ
    async function fromReader(onProgress) {
      const books = [];
      let token = null, error = null;
      for (let p = 0; p < MAX_PAGES; p++) {
        onProgress(`読み込み中… ${p + 1} ページ目 (${books.length} 冊)`);
        const u = new URL('/kindle-library/search', location.origin);
        u.searchParams.set('query', '');
        u.searchParams.set('libraryType', 'BOOKS');
        u.searchParams.set('sortType', 'acquisition_desc');
        u.searchParams.set('querySize', '50');
        if (token) u.searchParams.set('paginationToken', token);
        let j;
        try {
          const res = await fetch(u, { credentials: 'include' });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          j = await res.json();
        } catch (e) { error = e.message; break; }
        const list = j.itemsList || j.items || [];
        list.forEach(it => books.push(toBook(it)));
        token = j.paginationToken;
        if (!token || !list.length) break;
        await sleep(DELAY_MS);
      }
      return { books, error };
    }

    // 2) コンテンツと端末の管理: 新旧2通りの API を順に試す
    async function postForm(url, params) {
      const res = await fetch(url, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const t = await res.text();
      try { return JSON.parse(t); } catch (e) { throw new Error('JSON ではない応答: ' + t.slice(0, 80)); }
    }
    function pageNew(token, start, size) {
      return postForm('/hz/mycd/digital-console/ajax', {
        activity: 'GetContentOwnershipData',
        activityInput: JSON.stringify({
          contentType: 'Ebook', contentCategoryReference: 'booksAll', itemStatusList: ['Active'],
          showSharedContent: true, fetchCriteria: { sortOrder: 'DESCENDING', sortIndex: 'DATE', startIndex: start, batchSize: size, totalContentCount: -1 },
          surfaceType: 'LargeDesktop',
        }),
        clientId: 'MYCD_WebService', csrfToken: token,
      }).then(j => j.GetContentOwnershipData || j);
    }
    function pageOld(token, start, size) {
      return postForm('/hz/mycd/ajax', {
        data: JSON.stringify({ param: { OwnershipData: {
          sortOrder: 'DESCENDING', sortIndex: 'DATE', startIndex: start, batchSize: size,
          contentType: 'Ebook', itemStatus: ['Active'], originType: ['Purchase', 'Pottermore', 'ComicsUnlimited', 'KindleUnlimited', 'Prime', 'PublicLibraryLending', 'PersonalLending', 'Rental', 'Sample', 'Free'],
        } } }),
        csrfToken: token,
      }).then(j => j.OwnershipData || j);
    }
    async function fromConsole(onProgress) {
      const token = csrf();
      if (!token) return { books: [], error: 'ページから必要な情報(csrfToken)が見つかりませんでした' };
      const size = 200;
      let fetchPage = null, lastErr = '';
      for (const f of [pageNew, pageOld]) {
        try {
          const r = await f(token, 0, size);
          if (r && (r.items || r.success)) { fetchPage = f; break; }
          lastErr = '想定外の応答';
        } catch (e) { lastErr = e.message; }
      }
      if (!fetchPage) return { books: [], error: lastErr };
      const books = [];
      let error = null;
      for (let p = 0; p < MAX_PAGES; p++) {
        onProgress(`読み込み中… ${p + 1} ページ目 (${books.length} 冊)`);
        let r;
        try { r = await fetchPage(token, p * size, size); } catch (e) { error = e.message; break; }
        const list = r.items || [];
        list.forEach(it => books.push(toBook(it)));
        if (!list.length || r.hasMoreItems === false || (r.numberOfItems && books.length >= r.numberOfItems)) break;
        await sleep(DELAY_MS);
      }
      return { books, error };
    }

    // ---- 書名からシリーズ名と巻を取り出す (所蔵一覧用) ----
    const LABEL_RE = /(コミックス|コミック|文庫|COMICS|comics|ノベルス|BOOKS|Books|新書|シリーズ|Kindle版|DIGITAL|Digital|ブックス|ノベル)/;
    const tidy = s => s.trim().replace(/[\s:：\-―~〜,、]+$/, '').trim();
    function cleanTitle(t) {
      let s = String(t || '').normalize('NFKC').trim().replace(/\s*\(Japanese Edition\)\s*$/i, '');
      s = s.replace(/^【([^】]*)】/, '$1')                  // 先頭の【推しの子】は書名の一部
        .replace(/【[^】]*】|\[雑誌\]|\[[^\]]*版\]/g, ' ');
      s = s.replace(/\s*[(（][^()（）]*[)）]/g, m => (LABEL_RE.test(m) ? ' ' : m));   // (○○コミックス) を除く
      return s.replace(/\s+/g, ' ').trim();
    }
    function seriesVol(title) {
      const s = cleanTitle(title);
      let m;
      if ((m = s.match(/^(.*?)\s*\d{4}年.*?号/)) && m[1]) return [tidy(m[1]), null];                        // 雑誌 2019年28号
      if ((m = s.match(/^第\s*(\d{1,3})\s*巻\s+(.+)$/))) return [tidy(m[2]), +m[1]];                       // 第1巻 兵器少女
      if ((m = s.match(/^(.*?)\s*「[^」]*?(\d{1,3})\s*」.*$/)) && m[1].length >= 2) return [tidy(m[1]), +m[2]];  // 第三部「…!7」
      if ((m = s.match(/^(.{2,}?)\s*第?\s*(\d{1,3})\s*(?:巻|話|集)(?:\S*版|\(完\))?(?:[\s:：].*)?$/))) return [tidy(m[1]), +m[2]];  // 4巻: レーベル
      if ((m = s.match(/^(.{2,}?)\s*[(（]\s*(\d{1,3})\s*[)）](?:\s*\S.*)?$/))) return [tidy(m[1]), +m[2]];     // 名前(5) 副題
      if ((m = s.match(/^(.{2,}?\D)\s*(\d{1,3})\s*[:：~〜\-―‐「(（\[].*$/)) && !/\d$/.test(m[1])) return [tidy(m[1]), +m[2]];  // 殺戮の王4: 副題
      if ((m = s.match(/^(.{2,}?)\s+(?:vol\.?\s*)?(\d{1,3})(?:\s+\S.*)?$/i))) return [tidy(m[1]), +m[2]];  // 名前 12
      if ((m = s.match(/^(.{2,}?)\s+([上中下])巻?$/))) return [tidy(m[1]), { 上: 1, 中: 2, 下: 3 }[m[2]]];
      return [tidy(s), null];
    }
    // 「SUGAR(シュガー)4」のように数字がくっついた書名は、同じ名前で番号違いが2冊以上あるときだけまとめる
    function mergeGlued(pairs) {
      const GLUED = /^(.*\D)(\d{1,3})(?:\s.*)?$/;
      const nums = new Map();
      pairs.forEach(([s, v]) => {
        const m = v == null && s.match(GLUED);
        if (m) { const b = tidy(m[1]); if (!nums.has(b)) nums.set(b, new Set()); nums.get(b).add(+m[2]); }
      });
      const known = new Set(pairs.filter(([s]) => !GLUED.test(s)).map(([s]) => s));
      return pairs.map(([s, v]) => {
        const m = v == null && s.match(GLUED);
        if (m) { const b = tidy(m[1]); if (b.length >= 2 && (nums.get(b).size >= 2 || known.has(b))) return [b, +m[2]]; }
        return [s, v];
      });
    }

    function group(books) {
      const map = new Map();
      const pairs = mergeGlued(books.map(b => seriesVol(b.title)));
      books.forEach((b, i) => {
        [b.series, b.vol] = pairs[i];
        let g = map.get(b.series);
        if (!g) { g = { name: b.series, rows: [], order: i, latest: '' }; map.set(b.series, g); }
        g.rows.push(b);
        if (b.date > g.latest) g.latest = b.date;
      });
      const gs = [...map.values()];
      gs.forEach(g => g.rows.sort((a, b) => (a.vol ?? 1e9) - (b.vol ?? 1e9)));
      return gs;
    }

    let state = { all: [], books: [], groups: [], error: null };

    function visible() {
      const owned = document.getElementById('ksg-owned').checked;
      return state.all.filter(b => !owned || !NOT_OWNED.test(b.origin));
    }

    function render() {
      const body = document.getElementById('ksg-body');
      const q = norm(document.getElementById('ksg-q').value.trim());
      state.books = visible();
      state.groups = group(state.books);
      const gs = state.groups
        .map(g => (!q || norm(g.name).includes(q) ? g : { ...g, rows: g.rows.filter(r => norm(r.title).includes(q) || norm(r.authors).includes(q)) }))
        .filter(g => g.rows.length)
        .sort((a, b) => a.name.localeCompare(b.name, 'ja'));
      body.textContent = '';
      const sec = el('div', { className: 'ksg-sec' }, [el('h3', { textContent: `所蔵 ${gs.length} タイトル / ${gs.reduce((s, g) => s + g.rows.length, 0)} 冊` })]);
      gs.forEach(g => {
        const t = el('details', { className: 'ksg-title' }, [
          el('summary', {}, [
            el('span', { className: 'ksg-tname', textContent: g.name }),
            el('span', { className: 'ksg-meta', textContent: `${g.rows.length}冊・最終 ${g.latest || '-'}` }),
          ]),
        ]);
        t.addEventListener('toggle', () => {
          if (!t.open || t.querySelector('table')) return;
          const tbl = el('table', { className: 'ksg-tbl ksg-vols' });
          g.rows.forEach(r => tbl.append(el('tr', {}, [
            el('td', { className: 'd', textContent: r.date }),
            el('td', {}, [r.asin ? el('a', { href: 'https://www.amazon.co.jp/dp/' + r.asin, target: '_blank', rel: 'noopener', textContent: r.title }) : r.title]),
            el('td', { textContent: r.authors }),
          ])));
          t.append(tbl);
        });
        sec.append(t);
      });
      if (!gs.length) sec.append(el('div', { className: 'ksg-empty', textContent: '該当なし' }));
      body.append(sec);
      document.getElementById('ksg-stat').textContent = `${state.groups.length} タイトル / ${state.books.length} 冊`;
    }

    // CSV: Excel で文字化けしないよう BOM つき UTF-8
    function saveCsv() {
      const q = v => { v = v == null ? '' : String(v); return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
      const head = ['タイトル', '著者', '購入日', 'ASIN', 'シリーズ(推測)', '巻(推測)', '入手方法', '既読率'];
      const lines = [head.join(',')].concat(state.books.map(b =>
        [b.title, b.authors, b.date, b.asin, b.series, b.vol, b.origin, b.read].map(q).join(',')));
      const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' });
      const a = el('a', { href: URL.createObjectURL(blob), download: 'kindle_所蔵.csv' });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }

    async function load(force) {
      const msg = document.getElementById('ksg-msg');
      const cacheKey = 'ksg:library:' + location.hostname;
      let data = force ? null : cacheGet(cacheKey);
      if (!data) {
        document.getElementById('ksg-body').textContent = '';
        data = await (ON_READER ? fromReader : fromConsole)(t => { msg.textContent = t; });
        if (!data.error && data.books.length) cacheSet(cacheKey, data);
      }
      state.all = data.books;
      state.error = data.error;
      msg.textContent = '';
      if (data.error) {
        msg.append(`途中で停止しました (${data.error})。` + (data.books.length ? '取得できた分だけ表示しています。' : ''));
        if (!ON_READER) {
          msg.append(' うまくいかないときは ');
          msg.append(el('a', { href: READER_PAGE, target: '_blank', rel: 'noopener', textContent: 'Kindle Cloud Reader のライブラリ' }));
          msg.append(' で押してみてください。');
        }
      }
      document.getElementById('ksg-csv').disabled = !state.all.length;
      render();
    }

    function build() {
      const q = el('input', { id: 'ksg-q', type: 'text', placeholder: 'タイトル・著者で絞り込み' });
      const owned = el('input', { id: 'ksg-owned', type: 'checkbox', checked: true });
      const csv = el('button', { id: 'ksg-csv', textContent: 'CSVで保存', disabled: true });
      const reload = el('button', { textContent: '再読み込み' });
      const close = el('button', { textContent: '閉じる' });
      const ov = el('div', { id: 'ksg-ov' }, [
        el('div', { id: 'ksg-hd' }, [
          el('b', { textContent: 'Kindle 所蔵一覧' }), q,
          el('label', { title: 'Kindle Unlimited・Prime Reading・貸出・サンプルを除きます' }, [owned, '持っている本だけ']),
          csv, reload, el('span', { id: 'ksg-stat' }), close,
        ]),
        el('div', { id: 'ksg-msg' }),
        el('div', { id: 'ksg-body' }),
      ]);
      document.body.append(ov);
      q.addEventListener('input', render);
      owned.addEventListener('change', render);
      csv.addEventListener('click', saveCsv);
      reload.addEventListener('click', () => load(true));
      close.addEventListener('click', () => { ov.style.display = 'none'; });
      load(false);
    }

    return { build, buttonLabel: '所蔵一覧・CSV保存' };
  })();

  // =====================================================================
  //  更新の確認
  //  配布サイトの version.js(window.__ksgLatest を設定するだけのファイル)を読み、
  //  新しい版があればまとめ画面の上に案内を出す。送る情報はなく、失敗しても何もしない。
  // =====================================================================
  function isNewer(a, b) {
    const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) {
      if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    }
    return false;
  }
  function showUpdate(latest) {
    if (!latest || !latest.version) return;
    let text, href, label;
    if (KIND === 'loader') {
      // 本体は毎回サイトから最新を読むので、ローダー部分が古すぎるときだけ案内する
      if (!(LOADER_REV < (latest.minLoader || 0))) return;
      text = 'ブックマークレットの登録内容が古くなっています。紹介ページで登録し直してください。';
      href = SITE; label = '紹介ページを開く';
    } else {
      if (!isNewer(latest.version, VERSION)) return;
      text = `新しい版 ${latest.version} があります(使用中: ${VERSION})` + (latest.notes ? ` — ${latest.notes}` : '');
      if (KIND === 'userscript') { href = SITE + 'kindle-grouper.user.js'; label = '更新する'; }
      else { href = SITE + '#full'; label = '紹介ページで登録し直す'; }
    }
    const ov = document.getElementById('ksg-ov');
    if (!ov || document.getElementById('ksg-upd')) return;
    const x = el('button', { textContent: '×', title: '閉じる' });
    const bar = el('div', { id: 'ksg-upd' }, [
      el('span', { textContent: text }),
      el('a', { href, target: '_blank', rel: 'noopener', textContent: label }),
      x,
    ]);
    x.addEventListener('click', () => bar.remove());
    ov.querySelector('#ksg-hd').after(bar);
  }
  function checkUpdate() {
    if (window.__ksgLatest) { showUpdate(window.__ksgLatest); return; }
    const s = el('script', { src: SITE + 'version.js?v=' + Math.floor(Date.now() / 6e4) });
    s.referrerPolicy = 'no-referrer';   // 見ていた Amazon のページの URL を送らない
    s.onload = () => { s.remove(); showUpdate(window.__ksgLatest); };
    s.onerror = () => s.remove();
    document.head.append(s);
  }

  // =====================================================================
  //  起動
  // =====================================================================
  if (!MODE) {
    notice(`Amazon.co.jp のセール一覧・検索一覧ページ、注文履歴ページ、Kindle Cloud Reader のライブラリで押してください (ver ${VERSION} / ${location.hostname}${location.pathname.slice(0, 60)})`);
    return;
  }
  const impl = MODE === 'orders' ? Orders : MODE === 'library' ? Library : Search;
  function openOverlay() {
    const ov = document.getElementById('ksg-ov');
    if (ov) { ov.style.display = ''; return; }
    impl.build();
    checkUpdate();
  }
  document.head.append(el('style', { textContent: css }));
  window.__ksgOpen = openOverlay;
  if (window.__KSG_BUTTON__) {
    // ユーザースクリプト版: 右下にボタンを出す
    const btn = el('button', { id: 'ksg-btn', textContent: impl.buttonLabel });
    btn.addEventListener('click', openOverlay);
    document.body.append(btn);
  } else {
    // ブックマークレット版: すぐ開く
    openOverlay();
  }
})();
