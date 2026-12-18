// レポート画面（GA4とSearch Console）と、設定画面のGA4の欄。
// 共通の関数（shell・mediaApi など）は app.js にある。ここでは関数の定義だけを行う。
let reportDays = 28;
let reportData = null;
let reportMediaList = [];

const num = (n) => (n == null ? '－' : Number(n).toLocaleString());
const tableStyle = 'width:100%;border-collapse:collapse;font-size:12px;';
const thStyle = 'padding:6px;text-align:right;white-space:nowrap;';
const tdStyle = 'padding:6px;text-align:right;white-space:nowrap;vertical-align:top;';

// 前の期間との差。lowerIsBetter は順位（数字が小さいほど良い）
function diffHtml(cur, prev, { lowerIsBetter = false, unit = '' } = {}) {
  if (cur == null || prev == null) return '';
  const d = Math.round((cur - prev) * 10) / 10;
  if (d === 0) return '<span style="color:var(--sub);">±0</span>';
  const good = lowerIsBetter ? d < 0 : d > 0;
  return `<span style="color:${good ? 'var(--ok)' : 'var(--danger)'};">${d > 0 ? '+' : ''}${d.toLocaleString()}${unit}</span>`;
}
const cell = (cur, prev, opts = {}) => `<td style="${tdStyle}">${num(cur)}${opts.suffix && cur != null ? opts.suffix : ''}<div style="font-size:11px;">${diffHtml(cur, prev, opts)}</div></td>`;
const tile = (label, cur, prev, opts = {}) => `
  <div style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;">
    <div style="font-size:11.5px;color:var(--sub);">${label}</div>
    <div style="font-size:22px;font-weight:700;">${num(cur)}${cur != null ? opts.unit || '' : ''}</div>
    <div style="font-size:12px;">前の期間より ${diffHtml(cur, prev, opts) || '－'}</div>
  </div>`;
const tiles = (html) => `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;">${html}</div>`;

// ---- 推移のグラフ（折れ線） ----
function sparkline(values, { lowerIsBetter = false, unit = '' } = {}) {
  const nums = values.filter((v) => v != null);
  if (!nums.length) return '<div style="font-size:12px;color:var(--sub);">この期間のデータはありません</div>';
  const w = 260;
  const h = 60;
  const pad = 5;
  const max = Math.max(...nums);
  const min = Math.min(...nums);
  const span = max - min || 1;
  const x = (i) => pad + (i * (w - 2 * pad)) / Math.max(1, values.length - 1);
  const y = (v) => (lowerIsBetter ? pad + ((v - min) / span) * (h - 2 * pad) : pad + (1 - (v - min) / span) * (h - 2 * pad)); // 順位は、上ほど良い（数字が小さい）
  let d = '';
  values.forEach((v, i) => { // 数字がない日は飛ばして、線をつなぐ
    if (v == null) return;
    d += `${d ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)} `;
  });
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" style="max-width:${w}px;display:block;" role="img" aria-label="推移のグラフ"><rect x="0" y="0" width="${w}" height="${h}" fill="#fff" stroke="#dde3ea"/><path d="${d}" fill="none" stroke="#1f3a5f" stroke-width="2" stroke-linejoin="round"/></svg>
    <div style="font-size:11px;color:var(--sub);">最小 ${num(Math.round(min * 10) / 10)}${unit}　最大 ${num(Math.round(max * 10) / 10)}${unit}</div>`;
}

function drawTrend(box, t) {
  const block = (title, body) => `<div style="min-width:200px;flex:1;"><div style="font-size:12px;font-weight:700;margin-bottom:3px;">${title}</div>${body}</div>`;
  const parts = [];
  if (t.gsc) {
    parts.push(block('検索クリック（1日）', sparkline(t.gsc.clicks)));
    parts.push(block('平均順位（表示があった日）', sparkline(t.gsc.position, { lowerIsBetter: true, unit: '位' })));
  }
  if (t.ga) parts.push(block('閲覧数（1日）', sparkline(t.ga.views)));
  const errs = Object.entries(t.errors || {}).map(([k, v]) => `${k === 'gsc' ? 'Search Console' : 'GA4'}：${esc(v)}`).join(' ／ ');
  box.innerHTML = `<div style="font-size:11.5px;color:var(--sub);margin-bottom:4px;">${esc(t.period.startDate)} 〜 ${esc(t.period.endDate)}</div>
    <div style="display:flex;gap:14px;flex-wrap:wrap;">${parts.join('') || '<div style="font-size:12px;color:var(--sub);">表示できる数字がありません</div>'}</div>
    ${errs ? `<div style="font-size:11.5px;color:var(--danger);margin-top:4px;">${errs}</div>` : ''}`;
}

// ---- 記事区分ごとの比較 ----
const pct = (c, p) => (p > 0 && c != null ? `${c >= p ? '+' : ''}${Math.round(((c - p) / p) * 100)}%` : '－');

function groupsCard(d) {
  const g = d.groups;
  const cols = [['AI新規生成記事', g.new], ['AI改善記事', g.improved], ['既存記事', g.existing]];
  const gaOk = d.ga4.ok;
  const gscOk = d.search.ok;
  const row = (label, fn) => `<tr style="border-top:1px solid var(--line);"><td style="padding:6px;text-align:left;color:var(--sub);">${label}</td>${cols.map(([, x]) => `<td style="${tdStyle}">${x ? fn(x) : '－'}</td>`).join('')}</tr>`;
  const per = (x) => (x.count && x.cur.organic != null ? num(Math.round((x.cur.organic / x.count) * 10) / 10) : '－');
  return `<div class="card">
    <h3 style="margin:0 0 4px;">記事の区分ごとの比較</h3>
    <p style="font-size:12px;color:var(--sub);margin:0 0 8px;">このシステムが、どれだけ成果に貢献したかを見るための表です。期間は、上と同じです。</p>
    <div style="overflow-x:auto;"><table style="${tableStyle}">
      <tr style="color:var(--sub);"><th style="padding:6px;text-align:left;"></th>${cols.map(([n]) => `<th style="${thStyle}">${n}</th>`).join('')}</tr>
      ${row('記事数', (x) => num(x.count))}
      ${row('公開・反映からの平均日数', (x) => (x.ageDays == null ? '－' : `${num(x.ageDays)}日`))}
      ${gaOk ? row('自然検索からの訪問（最初の訪問）', (x) => num(x.cur.organic)) : ''}
      ${gaOk ? row('1記事あたりの訪問', per) : ''}
      ${gaOk ? row('前の期間との増減', (x) => pct(x.cur.organic, x.prev.organic)) : ''}
      ${gaOk ? row('成果（キーイベント）', (x) => num(x.cur.keyEvents)) : ''}
      ${gscOk ? row('検索クリック', (x) => num(x.cur.clicks)) : ''}
      ${gscOk ? row('検索クリックの増減', (x) => pct(x.cur.clicks, x.prev.clicks)) : ''}
    </table></div>
    ${g.existing ? '' : '<div style="font-size:12px;color:var(--sub);margin-top:6px;">「既存記事」は、「施策管理」の記事一覧を取り込むと表示されます。</div>'}
    ${gaOk || gscOk ? '' : '<div style="font-size:12px;color:var(--sub);margin-top:6px;">Search ConsoleかGA4を連携すると、数字が出ます。</div>'}
    <div style="font-size:11px;color:var(--sub);margin-top:6px;">公開してからの日数が違う記事を比べているため、新しい記事ほど数字が小さくなりやすい点にご注意ください。リライトした記事の数字には、反映する前の分も含まれます。テーマ別の比較は、今後対応します。</div>
  </div>`;
}

// ---- 記事ごとの詳細（対策キーワード・施策の評価・推移） ----
function detailRow(a) {
  const id = esc(a.id);
  const evals = ['', '効果あり', '効果なし', '判定保留'];
  const list = (title, items) => (items && items.length ? `<div style="font-size:12px;margin-top:6px;"><b>${title}</b><ul style="margin:2px 0 0 18px;padding:0;">${items.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>` : '');
  return `<tr data-detail-for="${id}" class="no-print" hidden><td colspan="8" style="padding:8px 8px 12px;background:#f7f9fb;">
    <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;">
      <label style="font-size:12px;">対策キーワード<input data-meta-kw="${id}" type="text" maxlength="100" value="${esc(a.keyword || '')}" style="${fieldStyle}width:230px;"></label>
      <label style="font-size:12px;">施策の評価<select data-meta-eval="${id}" style="${fieldStyle}width:auto;">${evals.map((v) => `<option value="${v}" ${v === (a.evaluation || '') ? 'selected' : ''}>${v || '未評価'}</option>`).join('')}</select></label>
      <button class="btn outline small" data-meta-save="${id}">保存</button>
      <button class="btn ghost small" data-trend="${id}">推移を見る（直近90日）</button>
    </div>
    ${a.kind === 'rewrite' ? list('改善した理由', a.reasons) + list('改善した内容', a.changes) : ''}
    <div data-trend-box="${id}" style="margin-top:8px;"></div>
    <div style="font-size:11px;color:var(--sub);margin-top:6px;">AI検索での引用状況は、未計測です（今後対応）。施策の評価は、今は手で付けます（自動の効果測定は今後対応）。</div>
  </td></tr>`;
}

async function renderReport() {
  state.screen = 'report';
  shell('<div class="wrap"><div class="loading-box"><div class="spinner"></div>レポートを作っています…<br><span style="font-size:11.5px;color:var(--sub);">Search ConsoleとGA4から数字を集めます</span></div></div>', { active: false });
  try {
    ({ media: reportMediaList } = await mediaApi('GET', '/api/registered-media'));
    const cur = reportMediaList.find((x) => x.id === state.registeredMedia?.id) || reportMediaList[0];
    if (!cur) {
      shell('<div class="wrap"><div class="screen-head"><div class="eyebrow">レポート</div><h1>アクセス解析レポート</h1></div><div class="missing-box"><div class="h">登録済みのメディアがありません</div>「ホーム」から「既存メディアを分析する」を選んで、メディアを登録してください。</div></div>', { active: false });
      pushHistory();
      return;
    }
    await ensureWorkspace(cur);
    reportData = await mediaApi('POST', '/api/report', { mediaId: state.mediaId, days: reportDays });
  } catch (e) {
    if (!e.authExpired) showFatalError(e);
    return;
  }
  if (state.screen !== 'report') return; // 待っている間に、別の画面に移った
  drawReport();
  pushHistory();
}

const STATE_LABEL = {
  published: ['公開中', 'ok'], scheduled: ['公開予約', 'blue'], draft: ['下書き（未公開）', 'grey'], exported: ['書き出し済み（URL未登録）', 'grey'],
  deleted: ['削除されています', 'grey'], rewritten: ['リライト反映済み', 'ok'], rewrite_pending: ['リライト未反映', 'gold'],
};
const hasNumbers = (a) => a.gsc || a.ga;

function articleMainRow(a) {
  const [label, color] = STATE_LABEL[a.state] || ['－', 'grey'];
  const date = a.publishedAt ? `${a.kind === 'rewrite' ? '反映' : '公開'} ${fmtD(a.publishedAt)}` : `作成 ${fmtD(a.createdAt)}`;
  const links = [
    a.url ? `<a href="${esc(a.url)}" target="_blank" rel="noopener">記事を開く</a>` : '',
    a.editUrl ? `<a href="${esc(a.editUrl)}" target="_blank" rel="noopener">WordPressで開く</a>` : '',
    `<a href="#" class="no-print" data-report-detail="${esc(a.id)}">詳細・推移</a>`,
    a.kind === 'new' ? `<a href="#" class="no-print" data-report-remove="${esc(a.id)}">一覧から外す</a>` : '',
  ].filter(Boolean).join('　');
  const needsUrl = a.kind === 'new' && ['exported', 'draft'].includes(a.state);
  const head = `<td style="padding:6px;min-width:220px;vertical-align:top;">
      <div style="font-weight:700;">${esc(a.title)}</div>
      <div style="margin:3px 0;"><span class="pill ${color}">${label}</span> <span class="pill blue">${a.kind === 'rewrite' ? 'リライト' : a.manual ? '手で登録' : '新規作成'}</span> <span style="font-size:11px;color:var(--sub);">${date}</span></div>
      <div style="font-size:11.5px;">${links}</div>
      ${needsUrl ? `<div class="no-print" style="display:flex;gap:6px;margin-top:4px;"><input type="url" data-report-url="${esc(a.id)}" placeholder="公開したら、記事のURLを入力" style="${fieldStyle}font-size:11.5px;padding:4px 8px;"><button class="btn outline small" data-report-seturl="${esc(a.id)}">登録</button></div>` : ''}
    </td>`;
  if (!hasNumbers(a)) return `<tr style="border-top:1px solid var(--line);">${head}<td colspan="7" style="padding:6px;color:var(--sub);vertical-align:top;">${a.state === 'deleted' ? 'WordPressで削除されているため、数字は出ません' : a.url ? '数字を取得できていません' : '公開すると、ここに数字が出ます'}</td></tr>`;
  const s = a.gsc;
  const g = a.ga;
  return `<tr style="border-top:1px solid var(--line);">${head}
    ${cell(s?.cur.impressions, s?.prev.impressions)}
    ${cell(s?.cur.clicks, s?.prev.clicks)}
    ${cell(s?.cur.position, s?.prev.position || null, { lowerIsBetter: true, suffix: '位' })}
    ${cell(g?.cur.views, g?.prev.views)}
    ${cell(g?.cur.organicEntries, g?.prev.organicEntries)}
    ${cell(g?.cur.avgSeconds, g?.prev.avgSeconds, { suffix: '秒' })}
    ${cell(g?.cur.keyEvents, g?.prev.keyEvents)}
  </tr>`;
}

const articleRow = (a) => articleMainRow(a) + detailRow(a);

function drawReport() {
  const d = reportData;
  const s = d.search;
  const g = d.ga4;
  const notice = (title, text) => `<div class="missing-box" style="margin-bottom:10px;"><div class="h">${title}</div>${esc(text)}<div class="btn-row no-print"><button class="btn navy small" data-report-settings>設定の画面を開く →</button></div></div>`;
  const t = d.totals;
  const share = s.ok && t.published && s.site.cur.clicks ? Math.round((t.cur.clicks / s.site.cur.clicks) * 1000) / 10 : null;

  const summary = `
    ${s.ok ? `<h3 style="margin:0 0 6px;">検索（Search Console）</h3>${tiles(
      tile('検索で表示された回数', s.site.cur.impressions, s.site.prev.impressions)
      + tile('検索からのクリック', s.site.cur.clicks, s.site.prev.clicks)
      + tile('クリック率', s.site.cur.ctr, s.site.prev.ctr, { unit: '%' })
      + tile('平均の掲載順位', s.site.cur.position, s.site.prev.position, { lowerIsBetter: true, unit: '位' }))}` : ''}
    ${g.ok ? `<h3 style="margin:14px 0 6px;">アクセスと成果（GA4：${esc(g.property)}）</h3>${tiles(
      tile('訪問数（セッション）', g.site.cur.sessions, g.site.prev.sessions)
      + tile('うち、検索からの訪問', g.site.cur.organic, g.site.prev.organic)
      + tile('閲覧数（ページビュー）', g.site.cur.pageviews, g.site.prev.pageviews)
      + tile('成果（キーイベント）', g.site.cur.keyEvents, g.site.prev.keyEvents)
      + tile('エンゲージメント率', g.site.cur.engagementRate, g.site.prev.engagementRate, { unit: '%' }))}
      ${!g.site.cur.keyEvents && !g.site.prev.keyEvents ? '<div style="font-size:11.5px;color:var(--sub);margin-top:6px;">成果が0の場合は、GA4で「キーイベント」（問い合わせ完了など）が設定されているか確認してください。</div>' : ''}` : ''}`;

  const articleTiles = t.published ? tiles(
    (s.ok ? tile('クリック（合計）', t.cur.clicks, t.prev.clicks) + tile('表示回数（合計）', t.cur.impressions, t.prev.impressions) : '')
    + (g.ok ? tile('閲覧数（合計）', t.cur.views, t.prev.views) + tile('検索からの訪問（合計）', t.cur.organicEntries, t.prev.organicEntries) + tile('成果（合計）', t.cur.keyEvents, t.prev.keyEvents) : '')) : '';

  const th = (x) => `<th style="${thStyle}">${x}</th>`;
  const articles = d.articles.length ? `
    <div style="overflow-x:auto;margin-top:10px;"><table style="${tableStyle}">
      <tr style="color:var(--sub);"><th style="padding:6px;text-align:left;">記事</th>${th('検索で表示')}${th('クリック')}${th('順位')}${th('閲覧数')}${th('検索から<br>最初に来た訪問')}${th('平均の<br>滞在時間')}${th('成果')}</tr>
      ${d.articles.map(articleRow).join('')}
    </table></div>
    <div style="font-size:11px;color:var(--sub);margin-top:4px;">下の小さい数字は、前の期間との差です。「成果」は、その記事から訪問を始めた人が、同じ訪問の中で起こしたキーイベントの数です。順位は、マイナスが改善です。リライトした記事の数字は、期間内の合計のため、反映する前の分も含まれることがあります。</div>`
    : '<div style="font-size:13px;color:var(--sub);margin-top:8px;">まだ記録がありません。このシステムで記事を作って、WordPressに下書き保存すると、ここに出ます。以前に作った記事は、下の欄からURLを登録できます。</div>';

  const pages = d.topPages.length ? `
    <div class="card">
      <h3 style="margin:0 0 6px;">よく見られたページ（上位10件）</h3>
      <div style="overflow-x:auto;"><table style="${tableStyle}">
        <tr style="color:var(--sub);"><th style="padding:6px;text-align:left;">ページ</th>${g.ok ? th('閲覧数') + th('成果') : ''}${s.ok ? th('クリック') + th('順位') : ''}</tr>
        ${d.topPages.map((p) => `<tr style="border-top:1px solid var(--line);"><td style="padding:6px;word-break:break-all;">${p.system ? '<span class="pill gold">このシステム</span> ' : ''}${esc(p.path)}</td>
          ${g.ok ? `<td style="${tdStyle}">${num(p.ga.views)}</td><td style="${tdStyle}">${num(p.ga.keyEvents)}</td>` : ''}
          ${s.ok ? `<td style="${tdStyle}">${num(p.gsc.clicks)}</td><td style="${tdStyle}">${p.gsc.position == null ? '－' : `${p.gsc.position}位`}</td>` : ''}</tr>`).join('')}
      </table></div>
    </div>` : '';

  const queries = s.ok && s.queries.length ? `
    <div class="card">
      <h3 style="margin:0 0 6px;">検索されている言葉（クリックの多い順）</h3>
      <div style="overflow-x:auto;"><table style="${tableStyle}">
        <tr style="color:var(--sub);"><th style="padding:6px;text-align:left;">検索語</th>${th('クリック')}${th('表示')}${th('クリック率')}${th('順位')}</tr>
        ${s.queries.map((q) => `<tr style="border-top:1px solid var(--line);"><td style="padding:6px;">${esc(q.query)}</td><td style="${tdStyle}">${num(q.clicks)}</td><td style="${tdStyle}">${num(q.impressions)}</td><td style="${tdStyle}">${q.ctr}%</td><td style="${tdStyle}">${q.position}位</td></tr>`).join('')}
      </table></div>
    </div>` : '';

  const ai = g.ok ? `
    <div class="card">
      <h3 style="margin:0 0 4px;">AI検索からの訪問</h3>
      <p style="font-size:12px;color:var(--sub);margin:0 0 8px;">ChatGPT、Perplexity、Gemini、Copilot、Claudeの回答にあるリンクから来たと分かる訪問です。参照元が伝わらない訪問は、数えられません。</p>
      ${g.ai.length ? `<table style="${tableStyle}"><tr style="color:var(--sub);"><th style="padding:6px;text-align:left;">参照元</th>${th('訪問数')}${th('前の期間')}</tr>
        ${g.ai.map((x) => `<tr style="border-top:1px solid var(--line);"><td style="padding:6px;">${esc(x.source)}</td><td style="${tdStyle}">${num(x.sessions)}</td><td style="${tdStyle}">${num(x.prev)}</td></tr>`).join('')}</table>`
        : '<div style="font-size:13px;color:var(--sub);">この期間には、ありませんでした。</div>'}
    </div>` : '';

  shell(`
    <div class="wrap" style="max-width:1100px;">
      <div class="screen-head">
        <div class="eyebrow">レポート</div>
        <h1>アクセス解析レポート：${esc(d.media.name)}</h1>
        <p>期間：${esc(d.periods.cur.startDate)} 〜 ${esc(d.periods.cur.endDate)}（比較：${esc(d.periods.prev.startDate)} 〜 ${esc(d.periods.prev.endDate)}）。Search Consoleの数字は2〜3日遅れて出るため、GA4も同じく3日前までで集計しています。</p>
      </div>
      <div class="card no-print">
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
          <select id="report-media" aria-label="対象のメディア" style="${fieldStyle}width:auto;max-width:100%;">${reportMediaList.map((x) => `<option value="${esc(x.id)}" ${x.id === d.media.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
          <select id="report-days" aria-label="期間" style="${fieldStyle}width:auto;">${[7, 28, 90].map((n) => `<option value="${n}" ${n === d.days ? 'selected' : ''}>直近${n}日</option>`).join('')}</select>
          <button class="btn outline small" id="report-reload">最新の状態にする</button>
          <button class="btn outline small" id="report-csv">記事の一覧をCSVで保存</button>
          <button class="btn ghost small" id="report-print">印刷・PDF保存</button>
        </div>
      </div>
      ${s.ok ? '' : notice('検索の数字（Search Console）を出せません', s.error)}
      ${g.ok ? '' : notice('アクセスの数字（GA4）を出せません', g.error)}
      ${d.wpError ? `<div class="missing-box" style="margin-bottom:10px;"><div class="h">記事の公開状況を確認できません</div>${esc(d.wpError)}</div>` : ''}
      <div class="card" style="border-left:4px solid var(--navy);">
        <h3 style="margin:0 0 4px;">このシステムで作った記事</h3>
        <p style="font-size:12.5px;color:var(--sub);margin:0 0 10px;">記録している記事 ${t.count}件（うち公開中・反映済み ${t.published}件）${share != null ? `。サイト全体の検索クリックのうち、<b>${share}%</b>が、この記事への分です。` : '。'}</p>
        ${articleTiles}
        ${articles}
        <details class="no-print" style="margin-top:12px;">
          <summary style="cursor:pointer;font-size:12.5px;font-weight:700;color:var(--sub);">記事を手で追加する（WordPressを使わずに公開した記事、以前に作った記事）</summary>
          <div class="field-grid" style="margin-top:8px;">
            <div class="k">記事のタイトル</div><div class="v"><input id="report-add-title" type="text" maxlength="200" style="${fieldStyle}"></div>
            <div class="k">公開したURL</div><div class="v"><input id="report-add-url" type="url" placeholder="${esc(d.media.siteUrl)}…" style="${fieldStyle}"></div>
          </div>
          <div class="btn-row"><button class="btn navy small" id="report-add">追加する</button></div>
        </details>
      </div>
      ${groupsCard(d)}
      ${s.ok || g.ok ? `<div class="card">${summary}</div>` : ''}
      ${pages}
      ${queries}
      ${ai}
    </div>
  `, { active: false });
  bindReport();
}

function bindReport() {
  const call = async (fn, message) => {
    try { await fn(); toast(message); await renderReport(); } catch (e) { if (!e.authExpired) toast(e.message); }
  };
  document.getElementById('report-media').addEventListener('change', (e) => { state.registeredMedia = reportMediaList.find((x) => x.id === e.target.value); state.mediaId = null; renderReport(); });
  document.getElementById('report-days').addEventListener('change', (e) => { reportDays = Number(e.target.value); renderReport(); });
  document.getElementById('report-reload').addEventListener('click', renderReport);
  document.getElementById('report-print').addEventListener('click', () => window.print());
  document.getElementById('report-csv').addEventListener('click', downloadReportCsv);
  app.querySelectorAll('[data-report-settings]').forEach((b) => b.addEventListener('click', renderSettings));
  document.getElementById('report-add').addEventListener('click', () => call(
    () => mediaApi('POST', '/api/report/articles', { mediaId: state.mediaId, title: document.getElementById('report-add-title').value.trim(), url: document.getElementById('report-add-url').value.trim() }),
    '記事を追加しました',
  ));
  app.querySelectorAll('[data-report-seturl]').forEach((b) => b.addEventListener('click', () => call(
    () => mediaApi('POST', '/api/report/articles', { mediaId: state.mediaId, id: b.dataset.reportSeturl, url: app.querySelector(`[data-report-url="${b.dataset.reportSeturl}"]`).value.trim() }),
    'URLを登録しました',
  )));
  app.querySelectorAll('[data-report-detail]').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    const row = app.querySelector(`[data-detail-for="${a.dataset.reportDetail}"]`);
    if (row) row.hidden = !row.hidden;
  }));
  app.querySelectorAll('[data-meta-save]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.metaSave;
    const keyword = app.querySelector(`[data-meta-kw="${id}"]`).value.trim();
    const evaluation = app.querySelector(`[data-meta-eval="${id}"]`).value;
    b.disabled = true;
    try {
      await mediaApi('POST', '/api/report/article-meta', { mediaId: state.mediaId, id, keyword, evaluation });
      const item = reportData.articles.find((x) => x.id === id);
      if (item) { item.keyword = keyword; item.evaluation = evaluation; }
      toast('保存しました');
    } catch (e) { if (!e.authExpired) toast(e.message); } finally { b.disabled = false; }
  }));
  app.querySelectorAll('[data-trend]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.trend;
    const box = app.querySelector(`[data-trend-box="${id}"]`);
    box.textContent = '推移を取得しています…';
    b.disabled = true;
    try {
      drawTrend(box, await mediaApi('POST', '/api/report/article-trend', { mediaId: state.mediaId, id }));
    } catch (e) { box.textContent = ''; if (!e.authExpired) toast(e.message); } finally { b.disabled = false; }
  }));
  app.querySelectorAll('[data-report-remove]').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    // 1回目は確認の表示に変え、2回目で外す
    if (a.dataset.confirm !== '1') { a.dataset.confirm = '1'; a.textContent = 'もう一度押すと、レポートの一覧から外します（記事は消えません）'; return; }
    call(() => mediaApi('DELETE', `/api/report/articles/${a.dataset.reportRemove}?mediaId=${encodeURIComponent(state.mediaId)}`), '一覧から外しました');
  }));
}

function downloadReportCsv() {
  const d = reportData;
  const esc2 = (v) => {
    let t = v == null ? '' : String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(t)) t = `'${t}`; // 表計算ソフトで、数式として実行されないように
    return `"${t.replace(/"/g, '""')}"`;
  };
  const head = ['種類', '状態', 'タイトル', 'URL', '公開・反映日', '表示回数', 'クリック', '平均順位', '閲覧数', '検索から最初に来た訪問', '平均滞在時間(秒)', '成果', '前の期間の表示回数', '前の期間のクリック', '前の期間の平均順位', '前の期間の閲覧数', '前の期間の検索からの訪問', '前の期間の成果', '対策キーワード', '施策の評価'];
  const rows = d.articles.map((a) => [
    a.kind === 'rewrite' ? 'リライト' : '新規', (STATE_LABEL[a.state] || [''])[0], a.title, a.url || '', a.publishedAt ? fmtD(a.publishedAt) : '',
    a.gsc?.cur.impressions, a.gsc?.cur.clicks, a.gsc?.cur.position, a.ga?.cur.views, a.ga?.cur.organicEntries, a.ga?.cur.avgSeconds, a.ga?.cur.keyEvents,
    a.gsc?.prev.impressions, a.gsc?.prev.clicks, a.gsc?.prev.position, a.ga?.prev.views, a.ga?.prev.organicEntries, a.ga?.prev.keyEvents,
    a.keyword || '', a.evaluation || '',
  ]);
  const csv = '﻿' + [[`期間 ${d.periods.cur.startDate}〜${d.periods.cur.endDate}`], head, ...rows].map((r) => r.map(esc2).join(',')).join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  link.download = `report-${d.periods.cur.endDate}-${d.days}days.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// ---------------------------------------------------------------
// 設定画面の、GA4の欄
// ---------------------------------------------------------------
function ga4CardHtml() {
  if (!state.accountsEnabled || !state.user) return '';
  return `<div class="card">
    <h3 style="margin:0 0 4px;">Google Analytics 4（GA4）</h3>
    <p style="font-size:12.5px;color:var(--sub);margin:0 0 10px;">「レポート」で、訪問数や成果（問い合わせなど）を出すために使います（読み取り専用）。Search Consoleと同じGoogle連携を使います。</p>
    <div id="ga4-body" style="font-size:13px;">確認しています…</div>
  </div>`;
}

async function bindGa4Card() {
  const body = document.getElementById('ga4-body');
  if (!body) return;
  if (!state.mediaId) { body.innerHTML = '<div class="missing-box">先に、メディアを登録してください。</div>'; return; }
  const reconnect = () => { state.gscContext = 'settings'; state.gscReconnect = true; renderGscConnect(); };
  let st;
  try { st = await mediaApi('POST', '/api/ga4/status', { mediaId: state.mediaId }); } catch (e) { if (!e.authExpired) body.textContent = e.message; return; }
  if (!st.googleConnected) { body.innerHTML = '<div class="missing-box"><div class="h">未接続</div>先に、上の「Google Search Console」の連携をしてください。GA4も、同じ連携で読み取ります。</div>'; return; }
  body.innerHTML = `
    <div class="${st.property ? 'info-box' : 'missing-box'}"><div class="h">${st.property ? '設定済み' : 'プロパティが未選択です'}</div>${st.property ? `計測しているプロパティ：${esc(st.propertyName || st.property)}` : 'このメディアのアクセスを計測しているGA4プロパティを選んでください。'}</div>
    <div class="btn-row"><button class="btn navy small" id="ga4-pick">${st.property ? 'プロパティを選び直す' : 'プロパティを選ぶ'}</button></div>
    <div id="ga4-list"></div>`;
  document.getElementById('ga4-pick').addEventListener('click', async () => {
    const list = document.getElementById('ga4-list');
    list.innerHTML = '<div style="font-size:12.5px;color:var(--sub);">GA4のプロパティを探しています…</div>';
    let r;
    try {
      r = await mediaApi('POST', '/api/ga4/properties', { mediaId: state.mediaId });
    } catch (e) {
      if (e.authExpired) return;
      list.innerHTML = `<div class="missing-box">${esc(e.message)}${e.data?.code === 'scope' ? '<div class="btn-row"><button class="btn navy small" id="ga4-reconnect">Googleを連携し直す →</button></div>' : ''}</div>`;
      const b = document.getElementById('ga4-reconnect');
      if (b) b.addEventListener('click', reconnect);
      return;
    }
    if (!r.properties.length) { list.innerHTML = '<div class="missing-box">このGoogleアカウントで見られるGA4プロパティがありません。GA4の権限があるアカウントで、連携し直してください。</div>'; return; }
    const preset = r.selected || r.properties.find((p) => p.matched)?.property || '';
    list.innerHTML = `
      <select id="ga4-select" aria-label="GA4プロパティ" style="${fieldStyle}margin-top:8px;">
        <option value="">（使わない）</option>
        ${r.properties.map((p) => `<option value="${esc(p.property)}" ${p.property === preset ? 'selected' : ''}>${p.matched ? '★このサイト ' : ''}${esc(p.account)} ／ ${esc(p.name)}</option>`).join('')}
      </select>
      <div class="btn-row"><button class="btn gold small" id="ga4-save">このプロパティを使う</button></div>`;
    document.getElementById('ga4-save').addEventListener('click', async () => {
      const sel = document.getElementById('ga4-select');
      const picked = r.properties.find((p) => p.property === sel.value);
      try {
        await mediaApi('POST', '/api/ga4/select', { mediaId: state.mediaId, property: sel.value, name: picked ? picked.name : '' });
        toast('GA4の設定を保存しました');
        bindGa4Card();
      } catch (e) { if (!e.authExpired) toast(e.message); }
    });
  });
}
