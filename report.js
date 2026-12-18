// GA4とSearch Consoleのレポート。
// このシステムで作った記事（新規・リライト）を記録しておき、記事ごとの検索実績とアクセスを出す。
// 記録は、アカウントのデータ（data/accounts.json）の、登録済みメディアの中（generatedArticles）。
const crypto = require('crypto');
const accounts = require('./accounts');
const gsc = require('./gsc');
const ga4 = require('./ga4');
const wordpress = require('./wordpress');

const MAX_RECORDS = 500;
const PERIOD_DAYS = [7, 28, 90];
// AI検索（回答の中のリンク）から来たと分かる参照元
const AI_SOURCES = 'chatgpt\\.com|chat\\.openai\\.com|perplexity|gemini\\.google\\.com|copilot\\.microsoft\\.com|claude\\.ai';

const clip = (v, n) => String(v ?? '').trim().slice(0, n);

// ---------------------------------------------------------------
// このシステムで作った記事の記録
// ---------------------------------------------------------------
function records(userId, regId) {
  return accounts.getRegisteredMedia(userId, regId)?.generatedArticles || [];
}
const saveRecords = (userId, regId, list) => accounts.updateRegisteredMedia(userId, regId, { generatedArticles: list.slice(-MAX_RECORDS) });

// 記事作成の画面（セッション）から、記録を作る・更新する。リライトは施策の記録を使うので、ここでは扱わない。
function upsertFromSession(session, patch) {
  const { userId, regId } = session || {};
  if (!accounts.ENABLED || !userId || !regId || session.measureId || !session.article) return;
  if (!accounts.getRegisteredMedia(userId, regId)) return;
  const list = records(userId, regId);
  const now = new Date().toISOString();
  const found = list.find((x) => x.sessionId === session.id || (patch.wpId && x.wpId === patch.wpId));
  const base = { title: session.article.title, keyword: session.theme?.keyword || '', sessionId: session.id, updatedAt: now };
  if (found?.keywordEdited) delete base.keyword; // 利用者が直した対策キーワードは、上書きしない
  if (found) Object.assign(found, base, patch);
  else list.push({ id: `ga_${crypto.randomBytes(5).toString('hex')}`, wpId: null, url: null, state: 'exported', createdAt: now, ...base, ...patch });
  saveRecords(userId, regId, list);
}

// WordPressに下書き保存した記事
function recordDraft(session, info) {
  upsertFromSession(session, { wpId: info.draftId, editUrl: info.editUrl, state: 'draft' });
}

// HTMLを書き出した記事（すでに下書き保存の記録があれば、状態は変えない）
function recordExport(session) {
  upsertFromSession(session, {});
}

// WordPressの現在の状態と公開URLを反映する
async function refreshFromWordpress(cfg, list) {
  const targets = list.filter((x) => x.wpId).slice(-100);
  let error = '';
  for (let i = 0; i < targets.length; i += 5) {
    await Promise.all(targets.slice(i, i + 5).map(async (x) => {
      try {
        const p = await wordpress.getPostStatus(cfg, x.wpId);
        if (p.status === 'publish') Object.assign(x, { state: 'published', url: p.url, publishedAt: p.publishedAt, title: p.title || x.title });
        else if (p.status === 'future') Object.assign(x, { state: 'scheduled', publishedAt: p.publishedAt });
        else if (p.status === 'deleted' || p.status === 'trash') x.state = 'deleted';
        else x.state = 'draft';
      } catch (e) { error = e.message; }
    }));
  }
  return error;
}

// ---------------------------------------------------------------
// URLの突き合わせ
// ---------------------------------------------------------------
// GSCのURL・GA4のページパス・WordPressの公開URLを、同じ形にそろえる。
// パスは文字の表記（%E3…と日本語）をそろえ、末尾の「/」を除く。クエリは、WordPressの「?p=番号」だけ残す。
function keyOf(urlOrPath) {
  try {
    const u = new URL(String(urlOrPath), 'https://x.invalid');
    let path = u.pathname;
    try { path = decodeURIComponent(path); } catch { /* 変換できない文字はそのまま */ }
    path = path.replace(/\/+$/, '') || '/';
    const id = u.searchParams.get('p') || u.searchParams.get('page_id');
    return id ? `${path}?p=${id}` : path;
  } catch { return String(urlOrPath || ''); }
}

// ---------------------------------------------------------------
// Search Console側
// ---------------------------------------------------------------
function mergePages(map) {
  const out = new Map();
  for (const v of map.values()) {
    const k = keyOf(v.page);
    const a = out.get(k);
    if (!a) { out.set(k, { ...v }); continue; }
    const imp = a.impressions + v.impressions;
    a.position = imp ? Math.round(((a.position * a.impressions + v.position * v.impressions) / imp) * 10) / 10 : a.position;
    a.clicks += v.clicks;
    a.impressions = imp;
    a.ctr = imp ? Math.round((a.clicks / imp) * 1000) / 10 : 0;
  }
  return out;
}

async function loadSearch(conn, periods) {
  const [site, prevSite, pages, prevPages, queries] = await Promise.all([
    gsc.fetchTotals(conn, periods.cur), gsc.fetchTotals(conn, periods.prev),
    gsc.fetchPages(conn, periods.cur), gsc.fetchPages(conn, periods.prev),
    gsc.fetchQueries(conn, periods.cur, 15),
  ]);
  return { site: { cur: site, prev: prevSite }, pages: { cur: mergePages(pages), prev: mergePages(prevPages) }, queries };
}

// ---------------------------------------------------------------
// GA4側
// ---------------------------------------------------------------
const metric = (names) => names.map((name) => ({ name }));
const dim = metric;

function gaRequests(period, hosts) {
  const hostFilter = { filter: { fieldName: 'hostName', inListFilter: { values: hosts } } };
  const base = { dateRanges: [period], dimensionFilter: hostFilter };
  return [
    { ...base, metrics: metric(['sessions', 'activeUsers', 'screenPageViews', 'engagementRate', 'keyEvents']) },
    { ...base, dimensions: dim(['sessionDefaultChannelGroup']), metrics: metric(['sessions']) },
    { ...base, dimensions: dim(['pagePathPlusQueryString']), metrics: metric(['screenPageViews', 'activeUsers', 'userEngagementDuration']), limit: 50000 },
    { ...base, dimensions: dim(['landingPagePlusQueryString', 'sessionDefaultChannelGroup']), metrics: metric(['sessions', 'keyEvents']), limit: 50000 },
    {
      dateRanges: [period],
      dimensions: dim(['sessionSource']),
      metrics: metric(['sessions']),
      dimensionFilter: { andGroup: { expressions: [hostFilter, { filter: { fieldName: 'sessionSource', stringFilter: { matchType: 'PARTIAL_REGEXP', value: AI_SOURCES } } }] } },
    },
  ];
}

function summarizeGa([totals, channels, pages, landing, ai]) {
  const t = totals[0] || {};
  const site = {
    sessions: t.sessions || 0,
    organic: channels.filter((r) => r.sessionDefaultChannelGroup === 'Organic Search').reduce((n, r) => n + r.sessions, 0),
    users: t.activeUsers || 0,
    pageviews: t.screenPageViews || 0,
    engagementRate: Math.round((t.engagementRate || 0) * 1000) / 10,
    keyEvents: t.keyEvents || 0,
  };
  const byPage = new Map();
  const get = (k) => {
    if (!byPage.has(k)) byPage.set(k, { views: 0, users: 0, engaged: 0, entries: 0, organicEntries: 0, keyEvents: 0 });
    return byPage.get(k);
  };
  for (const r of pages) {
    const p = get(keyOf(r.pagePathPlusQueryString));
    p.views += r.screenPageViews;
    p.users += r.activeUsers;
    p.engaged += r.userEngagementDuration;
  }
  for (const r of landing) {
    if (!r.landingPagePlusQueryString || r.landingPagePlusQueryString === '(not set)') continue;
    const p = get(keyOf(r.landingPagePlusQueryString));
    p.entries += r.sessions;
    p.keyEvents += r.keyEvents;
    if (r.sessionDefaultChannelGroup === 'Organic Search') p.organicEntries += r.sessions;
  }
  for (const p of byPage.values()) {
    p.avgSeconds = p.users ? Math.round(p.engaged / p.users) : 0;
    delete p.engaged;
  }
  return { site, pages: byPage, ai };
}

async function loadGa(conn, property, periods, siteUrl) {
  const host = ga4.hostOf(siteUrl);
  const hosts = [host, `www.${host}`];
  const [cur, prev] = await Promise.all([periods.cur, periods.prev].map((p) => ga4.batchReports(conn, property, gaRequests(p, hosts))));
  const c = summarizeGa(cur);
  const p = summarizeGa(prev);
  const sources = new Map();
  for (const r of c.ai) sources.set(r.sessionSource, { source: r.sessionSource, sessions: r.sessions, prev: 0 });
  for (const r of p.ai) {
    if (!sources.has(r.sessionSource)) sources.set(r.sessionSource, { source: r.sessionSource, sessions: 0, prev: 0 });
    sources.get(r.sessionSource).prev = r.sessions;
  }
  return { site: { cur: c.site, prev: p.site }, pages: { cur: c.pages, prev: p.pages }, ai: [...sources.values()].sort((a, b) => b.sessions - a.sessions) };
}

// ---------------------------------------------------------------
// 画面向けの組み立て
// ---------------------------------------------------------------
const emptySearch = { clicks: 0, impressions: 0, ctr: 0, position: null };
const emptyGa = { views: 0, users: 0, entries: 0, organicEntries: 0, keyEvents: 0, avgSeconds: 0 };
const LIVE = ['published', 'rewritten'];

function buildArticles(list, search, ga) {
  return list.map((x) => {
    const k = LIVE.includes(x.state) || x.state === 'rewrite_pending' ? (x.url ? keyOf(x.url) : null) : null;
    return {
      ...x,
      gsc: k && search ? { cur: search.pages.cur.get(k) || emptySearch, prev: search.pages.prev.get(k) || emptySearch } : null,
      ga: k && ga ? { cur: ga.pages.cur.get(k) || emptyGa, prev: ga.pages.prev.get(k) || emptyGa } : null,
      key: k,
    };
  });
}

function totalsOf(articles) {
  const live = articles.filter((a) => LIVE.includes(a.state) && a.key);
  const seen = new Set(); // 同じURLを2回数えない
  const uniq = live.filter((a) => !seen.has(a.key) && seen.add(a.key));
  const sum = (side, group, field) => uniq.reduce((n, a) => n + (a[group]?.[side]?.[field] || 0), 0);
  const part = (side) => ({
    clicks: sum(side, 'gsc', 'clicks'), impressions: sum(side, 'gsc', 'impressions'),
    views: sum(side, 'ga', 'views'), organicEntries: sum(side, 'ga', 'organicEntries'), entries: sum(side, 'ga', 'entries'), keyEvents: sum(side, 'ga', 'keyEvents'),
  });
  return { count: articles.filter((a) => a.state !== 'deleted').length, published: uniq.length, cur: part('cur'), prev: part('prev') };
}

function topPages(search, ga, systemKeys) {
  const keys = ga ? [...ga.pages.cur.entries()].sort((a, b) => b[1].views - a[1].views) : search ? [...search.pages.cur.entries()].sort((a, b) => b[1].clicks - a[1].clicks || b[1].impressions - a[1].impressions) : [];
  return keys.slice(0, 10).map(([k]) => ({
    path: k,
    system: systemKeys.has(k),
    gsc: search ? search.pages.cur.get(k) || emptySearch : null,
    ga: ga ? ga.pages.cur.get(k) || emptyGa : null,
  }));
}

// ---------------------------------------------------------------
// 記事区分ごとの比較（AI新規生成記事／AI改善記事／既存記事）
// ---------------------------------------------------------------
function ageDays(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.max(0, Math.round((Date.now() - t) / 86400000)) : null;
}

function buildGroups(reg, articles, search, ga) {
  const seen = new Set(); // 同じURLを2回数えない
  const live = articles.filter((a) => LIVE.includes(a.state) && a.key && !seen.has(a.key) && seen.add(a.key));
  const sums = (items, side) => ({
    organic: ga ? items.reduce((n, x) => n + (ga.pages[side].get(x.key)?.organicEntries || 0), 0) : null,
    keyEvents: ga ? items.reduce((n, x) => n + (ga.pages[side].get(x.key)?.keyEvents || 0), 0) : null,
    clicks: search ? items.reduce((n, x) => n + (search.pages[side].get(x.key)?.clicks || 0), 0) : null,
  });
  const make = (items) => {
    const ages = items.map((x) => ageDays(x.date)).filter((v) => v != null);
    return { count: items.length, ageDays: ages.length ? Math.round(ages.reduce((a, b) => a + b, 0) / ages.length) : null, cur: sums(items, 'cur'), prev: sums(items, 'prev') };
  };
  const pick = (kind) => live.filter((a) => a.kind === kind).map((a) => ({ key: a.key, date: a.publishedAt || a.createdAt }));
  // 既存記事：記事一覧（施策管理で取り込んだ公開記事）のうち、このシステムで作っていないもの
  let existing = null;
  if (Array.isArray(reg.articles) && reg.articles.length) {
    const keys = new Set();
    const items = [];
    for (const x of reg.articles) {
      if (!x.url) continue;
      const k = keyOf(x.url);
      if (seen.has(k) || keys.has(k)) continue;
      keys.add(k);
      items.push({ key: k, date: x.date });
    }
    existing = make(items);
  }
  return { new: make(pick('new')), improved: make(pick('rewrite')), existing };
}

// ---------------------------------------------------------------
// 記事ごとの推移（直近90日）
// ---------------------------------------------------------------
// GA4のページパスは、日本語が%表記のものと、そのままのものがある。末尾の「/」の有無も合わせて、すべて候補にする
function pathVariants(url) {
  const u = new URL(url);
  const enc = u.pathname + u.search;
  let dec = enc;
  try { dec = decodeURI(enc); } catch { /* 変換できなければ、そのまま */ }
  const out = new Set();
  for (const v of [enc, dec]) {
    out.add(v);
    out.add(v.endsWith('/') ? (v.replace(/\/+$/, '') || '/') : `${v}/`);
  }
  return [...out];
}

async function loadTrend(m, reg, url) {
  const period = gsc.reportPeriods(90).cur;
  const days = [];
  for (let t = Date.parse(period.startDate); t <= Date.parse(period.endDate); t += 86400000) days.push(new Date(t).toISOString().slice(0, 10));
  const out = { period, days, gsc: null, ga: null, errors: {} };
  if (m.gsc?.siteUrl) {
    try {
      const by = new Map((await gsc.fetchDaily(m.gsc, url, period)).map((r) => [r.date, r]));
      out.gsc = { clicks: days.map((d) => by.get(d)?.clicks ?? 0), impressions: days.map((d) => by.get(d)?.impressions ?? 0), position: days.map((d) => by.get(d)?.position ?? null) };
    } catch (e) { out.errors.gsc = e.message; }
  }
  if (m.gsc && reg.ga4PropertyId) {
    try {
      const host = ga4.hostOf(reg.siteUrl);
      const [rows] = await ga4.batchReports(m.gsc, reg.ga4PropertyId, [{
        dateRanges: [period],
        dimensions: [{ name: 'date' }],
        metrics: [{ name: 'screenPageViews' }],
        limit: 1000,
        dimensionFilter: { andGroup: { expressions: [
          { filter: { fieldName: 'hostName', inListFilter: { values: [host, `www.${host}`] } } },
          { filter: { fieldName: 'pagePathPlusQueryString', inListFilter: { values: pathVariants(url) } } },
        ] } },
      }]);
      const by = new Map();
      for (const r of rows) { const d = `${r.date.slice(0, 4)}-${r.date.slice(4, 6)}-${r.date.slice(6, 8)}`; by.set(d, (by.get(d) || 0) + r.screenPageViews); }
      out.ga = { views: days.map((d) => by.get(d) || 0) };
    } catch (e) { out.errors.ga = e.message; }
  }
  return out;
}

const EVALUATIONS = ['', '効果あり', '効果なし', '判定保留'];

function install(app, { ownedMedia, loadGsc, applyRegisteredSite, loadWp }) {
  const guard = (req, res) => {
    if (!accounts.ENABLED) { res.status(404).json({ error: 'accounts_disabled' }); return null; }
    if (!req.user) { res.status(401).json({ error: 'login_required' }); return null; }
    const m = ownedMedia(req, req.body?.mediaId ?? req.query?.mediaId);
    if (!m) { res.status(404).json({ error: 'media profile not found' }); return null; }
    const reg = m.regId ? accounts.getRegisteredMedia(req.user.id, m.regId) : null;
    if (!reg) { res.status(400).json({ error: '登録済みのメディアを選んでください' }); return null; }
    loadGsc(req, m);
    applyRegisteredSite(req, m);
    return { m, reg };
  };

  // ---- GA4のプロパティ（メディアごとに選んで保存する） ----
  app.post('/api/ga4/status', (req, res) => {
    const ctx = guard(req, res);
    if (!ctx) return;
    res.json({ googleConnected: !!ctx.m.gsc, account: ctx.m.gsc?.email || null, property: ctx.reg.ga4PropertyId || null, propertyName: ctx.reg.ga4PropertyName || null });
  });

  app.post('/api/ga4/properties', async (req, res) => {
    const ctx = guard(req, res);
    if (!ctx) return;
    if (!ctx.m.gsc) return res.status(400).json({ error: '先に、Google（Search Console）と連携してください' });
    try {
      const properties = await ga4.matchProperties(ctx.m.gsc, await ga4.listProperties(ctx.m.gsc), ctx.reg.siteUrl);
      res.json({ properties, selected: ctx.reg.ga4PropertyId || null });
    } catch (e) {
      console.warn('[GA4プロパティの取得失敗]', e.message);
      res.status(502).json({ error: e.message, code: e.code || 'error' });
    }
  });

  app.post('/api/ga4/select', (req, res) => {
    const ctx = guard(req, res);
    if (!ctx) return;
    const property = String(req.body?.property || '');
    if (property && !/^properties\/\d+$/.test(property)) return res.status(400).json({ error: 'GA4プロパティが正しくありません' });
    accounts.updateRegisteredMedia(req.user.id, ctx.reg.id, { ga4PropertyId: property || null, ga4PropertyName: property ? clip(req.body?.name, 100) : null });
    res.json({ ok: true });
  });

  // ---- レポート ----
  app.post('/api/report', async (req, res) => {
    const ctx = guard(req, res);
    if (!ctx) return;
    const { m, reg } = ctx;
    const days = PERIOD_DAYS.includes(Number(req.body?.days)) ? Number(req.body.days) : 28;
    const periods = gsc.reportPeriods(days);
    try {
      // 1) このシステムで作った記事の一覧（新規作成分の記録＋リライトの施策）
      const list = records(req.user.id, reg.id).map((x) => ({ ...x, kind: 'new' }));
      let wpError = '';
      const wp = loadWp(req, m);
      if (wp?.real && list.some((x) => x.wpId)) {
        wpError = await refreshFromWordpress(wp.cfg, list);
        // 確認している間に、記事の保存や削除があっても消さないように、最新の記録に反映する
        const checked = new Map(list.map(({ kind, ...x }) => [x.id, x]));
        saveRecords(req.user.id, reg.id, records(req.user.id, reg.id).map((x) => {
          const c = checked.get(x.id);
          return c && c.updatedAt === x.updatedAt ? c : x;
        }));
      } else if (list.some((x) => x.wpId)) {
        wpError = 'WordPressに接続していないため、下書き保存した記事が公開されたかを確認できません。';
      }
      // 同じ記事のリライトが複数あるときは、1件にまとめる（反映済み＝「完了」のものを優先）
      const rewrites = new Map();
      for (const x of accounts.listMeasures(req.user.id)) {
        if (x.kind !== 'rewrite' || x.regId !== reg.id || !x.article?.url || !x.proposal) continue;
        const cur = rewrites.get(x.article.url);
        if (!cur || (cur.status !== '完了' && x.status === '完了')) rewrites.set(x.article.url, x);
      }
      for (const x of rewrites.values()) {
        list.push({ id: x.id, kind: 'rewrite', title: x.article.title, url: x.article.url, state: x.status === '完了' ? 'rewritten' : 'rewrite_pending', createdAt: x.createdAt, publishedAt: x.rewrittenAt || null, editUrl: x.draft?.editUrl || null, keyword: x.keyword || '', evaluation: x.evaluation || '', reasons: (x.reasons || []).slice(0, 5), changes: (x.proposal?.changes || []).slice(0, 10).map((c) => `${c.area || ''}：${c.action || ''}`) });
      }

      // 2) Search Console と GA4（片方が使えなくても、使える方だけで出す）
      let search = null;
      let searchError = null;
      if (!m.gsc) searchError = 'Google（Search Console）と連携していません';
      else if (!m.gsc.siteUrl) searchError = 'Search Consoleのサイトが選択されていません';
      else { try { search = await loadSearch(m.gsc, periods); } catch (e) { searchError = e.message; console.warn('[レポート：GSC]', e.message); } }

      let ga = null;
      let gaError = null;
      if (!m.gsc) gaError = 'Googleと連携していません';
      else if (!reg.ga4PropertyId) gaError = 'GA4のプロパティが選ばれていません';
      else { try { ga = await loadGa(m.gsc, reg.ga4PropertyId, periods, reg.siteUrl); } catch (e) { gaError = e.message; console.warn('[レポート：GA4]', e.message); } }

      const articles = buildArticles(list, search, ga).sort((a, b) => (b.gsc?.cur.clicks || 0) - (a.gsc?.cur.clicks || 0) || (b.ga?.cur.views || 0) - (a.ga?.cur.views || 0) || String(b.createdAt).localeCompare(String(a.createdAt)));
      const totals = totalsOf(articles);
      const systemKeys = new Set(articles.filter((a) => LIVE.includes(a.state) && a.key).map((a) => a.key));
      res.json({
        media: { id: reg.id, name: reg.name, siteUrl: reg.siteUrl },
        days,
        periods,
        wpError,
        search: search ? { ok: true, site: search.site, queries: search.queries } : { ok: false, error: searchError },
        ga4: ga ? { ok: true, property: reg.ga4PropertyName || reg.ga4PropertyId, site: ga.site, ai: ga.ai } : { ok: false, error: gaError },
        articles: articles.map(({ key, sessionId, ...a }) => a),
        totals,
        groups: buildGroups(reg, articles, search, ga),
        topPages: topPages(search, ga, systemKeys),
      });
    } catch (e) {
      console.warn('[レポート作成失敗]', e.message);
      res.status(502).json({ error: e.message });
    }
  });

  // 記事のURLと、記録の持ち主を調べる（新規作成の記録、またはリライトの施策）
  const findArticle = (req, reg, id) => {
    const rec = records(req.user.id, reg.id).find((x) => x.id === id);
    if (rec) return { type: 'record', rec, url: rec.url };
    const measure = accounts.findMeasure(req.user.id, id);
    if (measure && measure.kind === 'rewrite' && measure.regId === reg.id) return { type: 'measure', measure, url: measure.article?.url };
    return null;
  };

  // ---- 記事ごとの管理項目：対策キーワードと、施策の評価（効果あり・効果なし・判定保留） ----
  app.post('/api/report/article-meta', (req, res) => {
    const ctx = guard(req, res);
    if (!ctx) return;
    const { reg } = ctx;
    const found = findArticle(req, reg, String(req.body?.id || ''));
    if (!found) return res.status(404).json({ error: '記事が見つかりません' });
    const patch = {};
    if ('keyword' in req.body) { patch.keyword = clip(req.body.keyword, 100); patch.keywordEdited = true; }
    if ('evaluation' in req.body) {
      if (!EVALUATIONS.includes(req.body.evaluation)) return res.status(400).json({ error: '評価が正しくありません' });
      patch.evaluation = req.body.evaluation;
    }
    if (found.type === 'record') {
      const list = records(req.user.id, reg.id);
      Object.assign(list.find((x) => x.id === found.rec.id), patch, { updatedAt: new Date().toISOString() });
      saveRecords(req.user.id, reg.id, list);
    } else {
      accounts.updateMeasure(req.user.id, found.measure.id, patch);
    }
    res.json({ ok: true });
  });

  // ---- 記事ごとの推移（直近90日の、クリック・順位・閲覧数） ----
  app.post('/api/report/article-trend', async (req, res) => {
    const ctx = guard(req, res);
    if (!ctx) return;
    const found = findArticle(req, ctx.reg, String(req.body?.id || ''));
    if (!found) return res.status(404).json({ error: '記事が見つかりません' });
    if (!found.url) return res.status(400).json({ error: '公開URLが分かるようになると、推移を見られます' });
    try {
      res.json(await loadTrend(ctx.m, ctx.reg, found.url));
    } catch (e) {
      console.warn('[記事の推移の取得失敗]', e.message);
      res.status(502).json({ error: e.message });
    }
  });

  // ---- 記事のURLを、手で登録・修正する（WordPressを使わずに公開した記事など） ----
  app.post('/api/report/articles', (req, res) => {
    const ctx = guard(req, res);
    if (!ctx) return;
    const { reg } = ctx;
    let url;
    try { url = new URL(clip(req.body?.url, 500)); } catch { return res.status(400).json({ error: '公開した記事のURLを、https://… の形で入力してください' }); }
    if (!['http:', 'https:'].includes(url.protocol) || ga4.hostOf(url.href) !== ga4.hostOf(reg.siteUrl)) return res.status(400).json({ error: `このメディア（${reg.siteUrl}）の記事のURLを入力してください` });
    const list = records(req.user.id, reg.id);
    const id = String(req.body?.id || '');
    const now = new Date().toISOString();
    if (list.some((x) => x.id !== id && x.url && keyOf(x.url) === keyOf(url.href))) return res.status(409).json({ error: 'このURLの記事は、すでに登録されています' });
    if (id) {
      const item = list.find((x) => x.id === id);
      if (!item) return res.status(404).json({ error: '記事が見つかりません' });
      Object.assign(item, { url: url.href, state: 'published', wpId: null, updatedAt: now });
    } else {
      const title = clip(req.body?.title, 200);
      if (!title) return res.status(400).json({ error: '記事のタイトルを入力してください' });
      list.push({ id: `ga_${crypto.randomBytes(5).toString('hex')}`, wpId: null, title, keyword: '', url: url.href, state: 'published', manual: true, createdAt: now, updatedAt: now });
    }
    saveRecords(req.user.id, reg.id, list);
    res.json({ ok: true });
  });

  app.delete('/api/report/articles/:id', (req, res) => {
    const ctx = guard(req, res);
    if (!ctx) return;
    const list = records(req.user.id, ctx.reg.id);
    if (!list.some((x) => x.id === req.params.id)) return res.status(404).json({ error: '記事が見つかりません' });
    saveRecords(req.user.id, ctx.reg.id, list.filter((x) => x.id !== req.params.id));
    res.json({ ok: true });
  });
}

module.exports = { install, recordDraft, recordExport, keyOf };
