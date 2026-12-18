// メディアコンパス極 ― プロトタイプ フロントエンド
// 本番のUI仕様ではなく、UX検証用の実装です（仕様書「画面一覧・画面遷移」は未定のため仮の画面構成）。

const app = document.getElementById('app');

const state = {
  aiEnabled: false,
  aiLabel: 'AI',
  aiImageLabel: 'AI',
  themes: [],
  sessionId: null,
  theme: null,
  availablePrimaryInfo: [],
  missingInfoHint: '',
  hearing: { history: [], question: null, questionNumber: 0, maxQuestions: 3, done: false, loading: false },
  outline: null,
  article: null,
  lastMode: null,
  publishInfo: null,
  screen: 'mediaState',
  fixArticle: null,
  monitoring: null,
  // ここから：起点（メディア状態判定〜方向性設計）用の状態【新設・v2】
  mediaId: null,
  mediaState: null,
  siteUrlInput: '',
  businessInfo: null,
  existingAnalysis: null,
  newHearing: { history: [], question: null, questionNumber: 0, maxQuestions: 4, done: false, loading: false },
  direction: null,
  dirIntent: { mode: 'extend', text: '', stage: 'input', questions: [], answers: [] }, // 方向性の設計に渡す「今後の方針」
  lastIntent: null, // 直近の設計に使った方針（確認画面に表示する）
  gscConnected: false,
  gscDemo: false, // デモ連携を選んだか（実際のGoogle連携とは別）
  gscReconnect: false, // 連携済みでも、別のアカウントで連携し直すか
  gscContext: 'analyze', // GSC連携の起点：'analyze'（分析の流れ）| 'settings'（設定画面）
  wordpressConnected: false,
  wordpressReal: false, // 実際のWordPressに接続しているか（デモ接続とは別）
  wordpressSiteUrl: '',
  wpConnectContext: null, // 'publish' | 'settings'
  accountsEnabled: false, // アカウント機能（ローカル版のみ）が使えるか
  user: null, // ログイン中のアカウント { id, username }
  authMode: 'login', // 'login' | 'register'
  registrationOpen: true, // アカウントを自分で作れるか（公開版は、管理者が発行する）
  measuresFilter: 'all',
  registeredMedia: null, // 選んだ（登録した）メディア { id, name, siteUrl }
  mediaLinks: [], // 登録済みのリンク（記事のボタンのリンク先） { id, label, url }
  mediaDefaultLinkId: null,
  rewriteMeasureId: null, // リライト案の編集中の施策ID
  rewriteArticle: null, // 元の記事 { wpId, title, url }
};

// 公開サイトで、秘密の情報（クライアントシークレット・パスワード）を入力する画面の注意書き。
// ログイン必須の公開版では、「ログインした人だけが使える」ことを伝え、パソコン内（localhost）では何も出さない。
const isLocalHost = () => ['localhost', '127.0.0.1'].includes(location.hostname);
const loggedInPublic = () => !isLocalHost() && state.accountsEnabled && !!state.user;
function secretNoticeHtml(what, verb) {
  if (isLocalHost()) return '';
  if (loggedInPublic()) {
    return `<div class="missing-box" style="margin:8px 0;"><div class="h">この公開サイトは、ログインした人だけが使えます</div>入力した${what}は、暗号化して、あなたのアカウントにだけ保存します（他のアカウントからは見えません）。ただし、無料プランのサーバーでは、保存内容が再起動で消えることがあります。大切なサイトの${verb}は、ご自身のパソコンで動かすプロトタイプ（localhost:3000）で行うことをおすすめします。</div>`;
  }
  return `<div class="missing-box" style="margin:8px 0;"><div class="h">このサイトは誰でもアクセスできる公開環境です</div>${what}は秘密の情報です。公開環境での入力はおすすめしません。実際の${verb}は、ご自身のパソコンで動かすプロトタイプ（localhost:3000）で行ってください。</div>`;
}
const secretStoreNote = () => (loggedInPublic() || (isLocalHost() && state.accountsEnabled && state.user)
  ? '暗号化して、あなたのアカウントにだけ保存します（ブラウザには保存しません）'
  : 'サーバーのメモリ上にだけ保持します（ブラウザには保存せず、サーバーを再起動すると消えます）');

const STEPS = ['テーマ選定', '一次情報', 'AIヒアリング', '記事構成・生成', '装飾・確認', '公開'];
function stepIndexFor(screen) {
  return { dashboard: -1, themeDetail: 0, primaryInfo: 1, hearing: 2, outline: 3, generating: 3, articleEdit: 4, published: 5 }[screen] ?? -1;
}

// ログインの有効期限切れ（未ログイン）を、どの画面の通信でも、共通で扱う：
// サーバーが 401 を返したら、ログイン画面へ戻して案内を出す（各画面で、メッセージが生のまま出ないようにする）。
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const res = await nativeFetch(input, init);
  const url = typeof input === 'string' ? input : (input && input.url) || '';
  if (res.status === 401 && url.startsWith('/api/') && !url.startsWith('/api/auth/')) {
    state.user = null;
    renderAuth('ログインの有効期限が切れました。もう一度ログインしてください');
    const e = new Error('ログインが必要です');
    e.authExpired = true;
    e.handled = true;
    throw e;
  }
  if (res.status === 404 && url.startsWith('/api/')) {
    // サーバーが再起動されると、作業中の内容（メディアの分析・記事作成）は消える。画面に残っていても、案内して最初に戻す
    const data = await res.clone().json().catch(() => ({}));
    if (data.error === 'media profile not found' || data.error === 'session not found') {
      renderWorkLost();
      const e = new Error('作業内容が見つかりません');
      e.authExpired = true; // 画面は切り替え済み。呼び出し元では、追加のエラー表示をしない
      e.handled = true;
      throw e;
    }
  }
  return res;
};

function renderWorkLost() {
  state.screen = 'workLost';
  shell(`
    <div class="wrap" style="max-width:640px;">
      <div class="screen-head">
        <div class="eyebrow">お知らせ</div>
        <h1>作業内容が見つかりませんでした</h1>
      </div>
      <div class="card">
        <div class="missing-box"><div class="h">サーバーが再起動されたため、作業中の内容が消えました</div>メディアの分析や、作成中の記事は、サーバーの再起動で消えます（ログインは、そのままです）。お手数ですが、最初の画面からやり直してください。<br>GSCやWordPressの連携は、保存されているので、もう一度、入力する必要はありません。</div>
        <div class="btn-row"><button class="btn navy" id="work-lost-restart">最初の画面に戻る</button></div>
      </div>
    </div>
  `, { active: false, nav: false });
  document.getElementById('work-lost-restart').addEventListener('click', () => location.reload());
}

async function api(path, opts) {
  let res;
  try {
    res = await fetch(path, {
      method: opts && opts.body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json' },
      body: opts && opts.body ? JSON.stringify(opts.body) : undefined,
    });
  } catch (networkErr) {
    if (networkErr && networkErr.authExpired) throw networkErr; // ログイン切れ・作業内容の消失は、共通処理で画面を切り替え済み
    throw new Error('NO_SERVER');
  }
  if (res.status === 401) {
    // ログインしていない、または有効期限切れ（サーバー再起動など）。ログイン画面へ戻す
    state.user = null;
    renderAuth('ログインが必要です。ログインしてください');
    const e = new Error('login_required');
    e.authExpired = true;
    throw e;
  }
  if (!res.ok) throw new Error(`API error ${res.status} on ${path}`);
  return res.json();
}

function showFatalError(err) {
  if (err && err.authExpired) return; // ログイン画面に切り替え済み
  const isNoServer = err && err.message === 'NO_SERVER';
  app.innerHTML = `
    <div class="wrap" style="max-width:640px; padding-top:60px;">
      <div class="card" style="border-left:4px solid var(--danger);">
        <h3 style="color:var(--danger);">${isNoServer ? 'サーバーに接続できません' : 'エラーが発生しました'}</h3>
        ${isNoServer ? `
          <p style="font-size:13px; color:var(--sub);">
            このプロトタイプは、HTMLファイルを直接ブラウザで開くだけでは動きません。<br>
            付属のサーバーを起動してから、<b>http://localhost:3000</b> を開いてください。
          </p>
          <div style="background:#f5f7fa; border-radius:8px; padding:12px 14px; font-size:12.5px; font-family:monospace; margin-top:10px; white-space:pre;">cd media-compass-saas-prototype
npm install
npm start</div>
          <p style="font-size:12px; color:var(--sub); margin-top:10px;">起動後、ターミナルに表示される案内の通り <b>http://localhost:3000</b> をブラウザのアドレス欄に入力して開いてください（file:// のままでは動作しません）。</p>
        ` : `<p style="font-size:13px; color:var(--sub);">${esc(err.message || String(err))}</p>`}
        <div class="btn-row"><button class="btn navy" onclick="location.reload()">再読み込み</button></div>
      </div>
    </div>
  `;
}

function toast(msg) {
  let t = document.querySelector('.toast');
  if (!t) {
    t = document.createElement('div');
    t.className = 'toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 2600);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------------------------------------------------------------
// ブラウザの戻る/進むボタン対応【新設】
// 画面が切り替わるたびに、その時点のstateごと履歴に積む。
// popstateで戻ってきたら、そのstateを復元して同じ画面を再描画する（サーバーへの再取得は行わない）。
// ---------------------------------------------------------------
let isRestoringHistory = false;
let replaceNextHistory = false; // ページの更新で画面を復元したとき、最初の1回は、履歴を増やさず上書きする

function pushHistory() {
  if (isRestoringHistory) return;
  const snapshot = JSON.parse(JSON.stringify(state));
  if (replaceNextHistory) {
    replaceNextHistory = false;
    history.replaceState({ screen: state.screen, snapshot }, '', location.href);
    return;
  }
  history.pushState({ screen: state.screen, snapshot }, '', location.href);
}

// ---------------------------------------------------------------
// 画像プレースホルダー生成（画像生成APIの代わりの仮実装。UX検証用）
// ---------------------------------------------------------------
const PALETTES = [
  ['#1f3a5f', '#3a6ea5'], ['#b9711f', '#e0a458'], ['#2f6a43', '#5ea87d'],
  ['#5b3a8f', '#8a6bc4'], ['#8f3a4a', '#c46b7b'],
];
function hashStr(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }
function pickEmoji(alt) {
  const map = [
    [/色|カラー/, '🎨'], [/費用|価格|相場|料金/, '💰'], [/期間|時期|年/, '📅'],
    [/事例|実績|お客様/, '🏠'], [/比較/, '📊'], [/注意|失敗/, '⚠️'],
  ];
  for (const [re, emo] of map) if (re.test(alt)) return emo;
  return '🖼️';
}
function placeholderImageDataUri(alt, w, h) {
  const [c1, c2] = PALETTES[hashStr(alt) % PALETTES.length];
  const emoji = pickEmoji(alt);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/>
    </linearGradient></defs>
    <rect width="${w}" height="${h}" rx="14" fill="url(#g)"/>
    <text x="50%" y="46%" font-size="${Math.min(w, h) * 0.32}" text-anchor="middle" dominant-baseline="middle">${emoji}</text>
    <text x="50%" y="82%" font-size="14" fill="rgba(255,255,255,0.85)" text-anchor="middle" font-family="sans-serif">${esc(alt).slice(0, 28)}</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

// ---------------------------------------------------------------
// 共通シェル
// ---------------------------------------------------------------
function shell(innerHtml, { active = true } = {}) {
  const idx = stepIndexFor(state.screen);
  const stepperHtml = active
    ? `<div class="stepper">${STEPS.map((s, i) => `<span class="st ${i < idx ? 'done' : ''} ${i === idx ? 'active' : ''}"><span class="n">${i < idx ? '✓' : i + 1}</span>${s}</span>${i < STEPS.length - 1 ? '<span class="arrow">→</span>' : ''}`).join('')}</div>`
    : '';
  // 上部メニューは、どの画面でも同じ並びで出す（ステータスによって、メニューが変わらないようにする）
  const navHtml = `
      <div class="nav">
        <span class="${['mediaState', 'mediaChoice'].includes(state.screen) ? 'on' : ''}" data-nav="dashboard">ホーム</span>
        <span class="${state.screen === 'direction' ? 'on' : ''}" data-nav="direction">メディアの方向性</span>
        ${state.accountsEnabled ? `<span class="${state.screen === 'infoLibrary' ? 'on' : ''}" data-nav="library">一次情報</span>` : ''}
        ${state.accountsEnabled
          ? `<span class="${['measures', 'auth', 'articles', 'articlesPick', 'rewriteResult'].includes(state.screen) ? 'on' : ''}" data-nav="measures">施策管理</span>`
          : `<span class="${state.screen === 'monitoring' ? 'on' : ''}" data-nav="monitoring">記事一覧・監視</span>`}
        ${state.accountsEnabled ? `<span class="${state.screen === 'report' ? 'on' : ''}" data-nav="report">レポート</span>` : ''}
        <span class="${state.screen === 'settings' ? 'on' : ''}" data-nav="settings">設定</span>
      </div>`;
  app.innerHTML = `
    <div class="appbar">
      <span class="brand">メディアコンパス極<span class="ver">v1.08</span></span>
      ${navHtml}
      ${state.user ? `<span class="acct">👤 ${esc(state.user.username)} <a href="#" data-logout>ログアウト</a></span>` : ''}
      <span class="mode-badge ${state.aiEnabled ? 'ai' : 'sim'}"><span class="dot"></span>${state.aiEnabled ? `AI連携中（${esc(state.aiLabel)}）` : 'シミュレーションモード'}</span>
    </div>
    ${stepperHtml}
    ${innerHtml}
  `;
  app.querySelectorAll('[data-logout]').forEach((a) => a.addEventListener('click', async (e) => {
    e.preventDefault();
    await fetch('/api/auth/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    location.reload();
  }));
  app.querySelectorAll('[data-nav]').forEach((elm) => {
    elm.addEventListener('click', () => {
      if (elm.dataset.nav === 'dashboard') renderMediaState(); // ホーム＝最初の画面（メディア状態の選択）
      if (elm.dataset.nav === 'monitoring') renderMonitoring(); // 公開デモ版のみ（ローカル版は、施策管理の中の「記事一覧」に統合）
      if (elm.dataset.nav === 'direction') renderDirectionSummary();
      if (elm.dataset.nav === 'settings') renderSettings();
      if (elm.dataset.nav === 'measures') (state.user ? renderMeasures() : renderAuth());
      if (elm.dataset.nav === 'library') (state.user ? renderInfoLibrary() : renderAuth());
      if (elm.dataset.nav === 'report') (state.user ? renderReport() : renderAuth());
    });
  });
}

// ---------------------------------------------------------------
// STEP 0-1: メディア状態判定【新設・v2】
// ---------------------------------------------------------------
function renderMediaState() {
  state.screen = 'mediaState';
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 0-1 ・ メディア状態判定</div>
        <h1>まず、状況を教えてください</h1>
        <p>既存メディアを分析するか、新しくメディアを構築するかによって、この後の進め方が変わります（3.1）。</p>
      </div>
      <div class="card clickable" id="pick-existing">
        <h3>既存メディアを分析する</h3>
        <div style="font-size:12.5px;color:var(--sub);">サイトURL・Google Search Consoleのデータから、現状を分析します。</div>
      </div>
      <div class="card" id="pick-new" style="opacity:.6;cursor:not-allowed;">
        <h3>新しくメディアを構築する <span class="pill grey">準備中</span></h3>
        <div style="font-size:12.5px;color:var(--sub);">事業内容についてAIがヒアリングし、ゼロから方向性を設計します。（既存メディアの構築が終わってから、設計に着手します）</div>
      </div>
      <div style="font-size:11px;color:var(--sub);margin-top:6px;">※新規／既存の判定はユーザーが手動で選択します（自動判定はしません）。</div>
    </div>
  `, { active: false, nav: false });
  document.getElementById('pick-existing').addEventListener('click', () => pickMediaState('existing'));
  document.getElementById('pick-new').addEventListener('click', () => toast('新しくメディアを構築する機能は、準備中です'));
  pushHistory();
}

// ---------------------------------------------------------------
// 既存メディアを分析する：「新たにメディアを登録」／「登録済みのメディア」の2択
// 登録したメディア（名前とサイトURL）は、ログインしているアカウントごとに保存される。
// ---------------------------------------------------------------
let registeredMediaCache = [];
let mediaEditingId = null;
let mediaDeletingId = null;

async function mediaApi(method, path, body) {
  const res = await fetch(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error || '処理に失敗しました');
    e.data = data;
    throw e;
  }
  return data;
}

const fieldStyle = 'width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font-size:13px;font-family:inherit;box-sizing:border-box;';

// 2択の画面
async function renderMediaChoice() {
  state.screen = 'mediaChoice';
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>読み込み中…</div></div>`, { active: false, nav: false });
  try {
    ({ media: registeredMediaCache } = await mediaApi('GET', '/api/registered-media'));
  } catch (e) {
    if (!e.authExpired) showFatalError(e);
    return;
  }
  const n = registeredMediaCache.length;
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 0-1 ・ 既存メディアの分析</div>
        <h1>どのメディアを分析しますか？</h1>
        <p>分析するメディア（Webサイト）を、新しく登録するか、登録済みのものから選びます。登録したメディアは、あなたのアカウントに保存されます。</p>
      </div>
      <div class="card clickable" id="choice-new">
        <h3>新たにメディアを登録</h3>
        <div style="font-size:12.5px;color:var(--sub);">メディア名とサイトURLを登録して、分析を始めます。</div>
      </div>
      <div class="card ${n ? 'clickable' : ''}" id="choice-registered" ${n ? '' : 'style="opacity:.6;cursor:not-allowed;"'}>
        <h3>登録済みのメディア <span class="pill ${n ? 'ok' : 'grey'}">${n}件</span></h3>
        <div style="font-size:12.5px;color:var(--sub);">${n ? '登録済みのメディアから選んで、分析を始めます。' : 'まだ登録されたメディアがありません。先に、「新たにメディアを登録」から登録してください。'}</div>
      </div>
      <div class="btn-row"><button class="btn ghost" id="choice-back">← 戻る</button></div>
    </div>
  `, { active: false });
  document.getElementById('choice-new').addEventListener('click', renderMediaRegister);
  document.getElementById('choice-registered').addEventListener('click', () => { if (n) renderMediaList(); else toast('登録済みのメディアはありません'); });
  document.getElementById('choice-back').addEventListener('click', renderMediaState);
  pushHistory();
}

// 新たにメディアを登録する画面
function renderMediaRegister() {
  state.screen = 'mediaRegister';
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 0-1 ・ 既存メディアの分析</div>
        <h1>新たにメディアを登録</h1>
        <p>分析するメディアの名前と、サイトのURLを登録します。登録後、そのまま分析に進めます。</p>
      </div>
      <div class="card">
        <div class="field-grid">
          <div class="k">メディア名</div><div class="v"><input id="reg-name" type="text" maxlength="60" placeholder="例：DCCがお届けする最新SEOデイリーニュース" style="${fieldStyle}"></div>
          <div class="k">サイトURL</div><div class="v"><input id="reg-url" type="text" placeholder="https://example.co.jp/" style="${fieldStyle}"></div>
        </div>
        <div style="font-size:11px;color:var(--sub);margin:6px 0 4px;">サイトのトップページのURLを入れます。サブディレクトリで運用しているメディアは、そのディレクトリのURL（例：https://example.co.jp/media/）を入れてください。</div>
        <div id="reg-error" style="color:var(--danger);font-size:12.5px;margin:6px 0;"></div>
        <div class="btn-row">
          <button class="btn navy" id="reg-submit">登録して分析へ進む →</button>
          <button class="btn ghost" id="reg-back">← 戻る</button>
        </div>
      </div>
    </div>
  `, { active: false });
  document.getElementById('reg-submit').addEventListener('click', async () => {
    const errEl = document.getElementById('reg-error');
    const btn = document.getElementById('reg-submit');
    errEl.textContent = '';
    btn.disabled = true;
    try {
      const { media } = await mediaApi('POST', '/api/registered-media', { name: document.getElementById('reg-name').value, siteUrl: document.getElementById('reg-url').value });
      await startWithRegistered(media);
    } catch (e) {
      if (e.authExpired) return;
      errEl.textContent = e.message;
      // すでに登録済みのURLなら、そのメディアで分析を始められるようにする
      if (e.data && e.data.existing) {
        errEl.innerHTML = `${esc(e.message)}　<a href="#" id="reg-use-existing">登録済みのこのメディアで分析する</a>`;
        document.getElementById('reg-use-existing').addEventListener('click', (ev) => { ev.preventDefault(); startWithRegistered(e.data.existing); });
      }
    } finally {
      btn.disabled = false;
    }
  });
  document.getElementById('reg-back').addEventListener('click', renderMediaChoice);
  pushHistory();
}

// 登録済みのメディアの一覧（選ぶ・編集・削除）
async function renderMediaList() {
  state.screen = 'mediaList';
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>読み込み中…</div></div>`, { active: false });
  try {
    ({ media: registeredMediaCache } = await mediaApi('GET', '/api/registered-media'));
  } catch (e) {
    if (!e.authExpired) showFatalError(e);
    return;
  }
  mediaEditingId = null;
  mediaDeletingId = null;
  drawMediaList();
  pushHistory();
}

function drawMediaList() {
  const fmt = (iso) => (iso ? new Date(iso).toLocaleDateString('ja-JP') : '未使用');
  const items = registeredMediaCache.map((m) => {
    if (m.id === mediaEditingId) {
      return `<div class="card" data-id="${m.id}">
        <div class="field-grid">
          <div class="k">メディア名</div><div class="v"><input class="m-edit-name" type="text" maxlength="60" value="${esc(m.name)}" style="${fieldStyle}"></div>
          <div class="k">サイトURL</div><div class="v"><input class="m-edit-url" type="text" value="${esc(m.siteUrl)}" style="${fieldStyle}"></div>
        </div>
        <div class="m-edit-error" style="color:var(--danger);font-size:12.5px;margin:6px 0;"></div>
        <div class="btn-row"><button class="btn navy small" data-act="save">保存</button><button class="btn ghost small" data-act="cancel">キャンセル</button></div>
      </div>`;
    }
    return `<div class="card" data-id="${m.id}">
      <h3>${esc(m.name)}</h3>
      <div style="font-size:12.5px;color:var(--sub);word-break:break-all;">${esc(m.siteUrl)}</div>
      <div style="font-size:11px;color:var(--sub);margin-top:2px;">登録：${esc(fmt(m.createdAt))} ／ 最後に使った日：${esc(fmt(m.lastUsedAt))}</div>
      <div class="btn-row">
        <button class="btn navy small" data-act="use">このメディアを分析する →</button>
        ${m.id === mediaDeletingId
          ? '<span style="font-size:12.5px;color:var(--danger);align-self:center;">このメディアの登録を削除します（WordPressの接続情報と、一次情報も消えます）。</span><button class="btn danger-outline small" data-act="delete-yes">削除する</button><button class="btn ghost small" data-act="delete-no">やめる</button>'
          : '<button class="btn ghost small" data-act="edit">編集</button><button class="btn ghost small" data-act="delete">削除</button>'}
      </div>
    </div>`;
  }).join('');
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 0-1 ・ 既存メディアの分析</div>
        <h1>登録済みのメディア</h1>
        <p>分析するメディアを選んでください（${registeredMediaCache.length}件）。最後に使ったものが、上に並びます。</p>
      </div>
      ${items || '<div class="card" style="color:var(--sub);font-size:13px;">登録されたメディアがありません。</div>'}
      <div class="btn-row">
        <button class="btn outline" id="list-new">新たにメディアを登録</button>
        <button class="btn ghost" id="list-back">← 戻る</button>
      </div>
    </div>
  `, { active: false });
  document.getElementById('list-new').addEventListener('click', renderMediaRegister);
  document.getElementById('list-back').addEventListener('click', renderMediaChoice);
  app.querySelectorAll('[data-id]').forEach((card) => {
    const id = card.dataset.id;
    const item = registeredMediaCache.find((m) => m.id === id);
    card.querySelectorAll('[data-act]').forEach((el) => el.addEventListener('click', async () => {
      const act = el.dataset.act;
      if (act === 'use') startWithRegistered(item);
      else if (act === 'edit') { mediaEditingId = id; drawMediaList(); }
      else if (act === 'cancel') { mediaEditingId = null; drawMediaList(); }
      else if (act === 'delete') { mediaDeletingId = id; drawMediaList(); }
      else if (act === 'delete-no') { mediaDeletingId = null; drawMediaList(); }
      else if (act === 'delete-yes') {
        try {
          await mediaApi('DELETE', `/api/registered-media/${id}`);
          registeredMediaCache = registeredMediaCache.filter((m) => m.id !== id);
          mediaDeletingId = null;
          toast('メディアの登録を削除しました');
          if (!registeredMediaCache.length) renderMediaChoice();
          else drawMediaList();
        } catch (e) { if (!e.authExpired) toast(e.message); }
      } else if (act === 'save') {
        try {
          const { media } = await mediaApi('PUT', `/api/registered-media/${id}`, { name: card.querySelector('.m-edit-name').value, siteUrl: card.querySelector('.m-edit-url').value });
          registeredMediaCache = registeredMediaCache.map((m) => (m.id === id ? media : m));
          mediaEditingId = null;
          drawMediaList();
          toast('変更を保存しました');
        } catch (e) { if (!e.authExpired) card.querySelector('.m-edit-error').textContent = e.message; }
      }
    }));
  });
}

// 登録済みのメディアで、分析を始める
async function startWithRegistered(media) {
  let data;
  try {
    data = await api('/api/media/state', { body: { mediaState: 'existing', registeredId: media.id } });
  } catch (e) {
    if (!e.authExpired) showFatalError(e);
    return;
  }
  state.mediaId = data.mediaId;
  state.mediaState = 'existing';
  state.registeredMedia = { id: media.id, name: media.name, siteUrl: media.siteUrl };
  state.siteUrlInput = media.siteUrl;
  state.gscConnected = false;
  state.gscDemo = false;
  renderExistingUnderstand();
}

async function pickMediaState(mediaState) {
  // アカウント機能が有効なときは、既存メディアの分析は、「新たにメディアを登録」「登録済みのメディア」の2択から始める
  if (mediaState === 'existing' && state.accountsEnabled && state.user) {
    state.registeredMedia = null;
    renderMediaChoice();
    return;
  }
  let mediaId;
  try {
    ({ mediaId } = await api('/api/media/state', { body: { mediaState } }));
  } catch (err) {
    showFatalError(err);
    return;
  }
  state.mediaId = mediaId;
  state.mediaState = mediaState;
  state.siteUrlInput = '';
  state.registeredMedia = null;
  state.gscConnected = false;
  if (mediaState === 'existing') renderExistingUnderstand();
  else renderNewBusinessForm();
}

// ---------------------------------------------------------------
// 一次情報：会社・サービスの情報と、蓄積した実績・事例・知見（登録済みメディアごと）
// ---------------------------------------------------------------
const PROFILE_FORM = [
  ['company', '会社名・屋号', '例：株式会社◯◯', 1],
  ['business', '事業内容', '例：中小企業向けのSEO支援とメディア運営', 2],
  ['services', '商品・サービス', '例：SEOツール、記事制作の代行、コンサルティング', 2],
  ['customers', '主なお客様（想定する読者・顧客）', '例：自社サイトを運営する中小企業の担当者', 2],
  ['goal', 'メディアの目的', '例：問い合わせを増やす（集客・売上・認知拡大など）', 2],
  ['focus', '特に集客を強化したいサービス', '例：SEOコンサルティング', 2],
  ['area', '対象エリア', '例：全国／東京都内', 1],
  ['competitors', '競合サイト', '例：https://競合A.example.com、競合B社（分かる範囲で）', 2],
  ['strengths', '強み・実績', '例：支援実績◯社。順位低下の原因調査が得意', 3],
  ['operation', '運用方針（公開頻度・予算・承認方法など）', '例：週2本公開。月の予算は◯円。公開前に必ず確認する（今は記録のみで、自動運用の設定は今後対応）', 2],
  ['avoid', '書いてはいけないこと・注意（扱わないテーマ、使ってはいけない表現など）', '例：お客様の社名は出さない。料金は書かない', 2],
];

// 一次情報の管理項目（情報源・有効期限・記事に使ってよいか）
function metaFieldsHtml(prefix, x) {
  const v = x || {};
  return `<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px;font-size:12px;color:var(--sub);">
    <label style="flex:1;min-width:180px;">情報源（任意）<input class="${prefix}-note" type="text" maxlength="200" value="${esc(v.sourceNote || '')}" placeholder="例：社内の施工記録、社長へのヒアリング" style="${fieldStyle}"></label>
    <label>有効期限（任意）<input class="${prefix}-exp" type="date" value="${esc(v.expiresAt || '')}" style="${fieldStyle}"></label>
    <label style="align-self:flex-end;padding-bottom:8px;"><input class="${prefix}-ok" type="checkbox" ${v.publicOk === false ? '' : 'checked'}> 記事に使ってよい</label>
  </div>`;
}
function readMetaFields(scope, prefix) {
  return {
    sourceNote: scope.querySelector(`.${prefix}-note`).value.trim(),
    expiresAt: scope.querySelector(`.${prefix}-exp`).value,
    publicOk: scope.querySelector(`.${prefix}-ok`).checked,
  };
}
const areaStyle = 'width:100%;font-family:inherit;font-size:13px;padding:7px 10px;border:1px solid var(--line);border-radius:8px;box-sizing:border-box;';

function profileFieldsHtml(profile) {
  return PROFILE_FORM.map(([key, label, ph, rows]) => `
    <label style="display:block;font-size:12.5px;font-weight:700;color:var(--sub);margin:8px 0 3px;">${label}</label>
    <textarea data-profile="${key}" rows="${rows}" maxlength="1000" placeholder="${ph}" style="${areaStyle}">${esc(profile[key] || '')}</textarea>`).join('');
}
function readProfileForm() {
  const out = {};
  app.querySelectorAll('[data-profile]').forEach((el) => { out[el.dataset.profile] = el.value.trim(); });
  return out;
}
async function saveProfile(regId, profile) {
  await mediaApi('PUT', `/api/registered-media/${regId}/profile`, { profile });
}

let libraryCtx = { regList: [], data: null };
let libraryEditing = null;
let libraryDeleting = null;

async function renderInfoLibrary() {
  state.screen = 'infoLibrary';
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>一次情報を読み込んでいます…</div></div>`, { active: false });
  libraryEditing = null;
  libraryDeleting = null;
  libraryCtx = { regList: [], data: null };
  try {
    ({ media: libraryCtx.regList } = await mediaApi('GET', '/api/registered-media'));
    const cur = libraryCtx.regList.find((x) => x.id === (state.registeredMedia && state.registeredMedia.id)) || libraryCtx.regList[0];
    if (cur) {
      if (!state.registeredMedia || state.registeredMedia.id !== cur.id) await ensureWorkspace(cur);
      libraryCtx.data = await mediaApi('GET', `/api/registered-media/${cur.id}/primary`);
    }
  } catch (e) { if (!e.authExpired) showFatalError(e); return; }
  drawInfoLibrary();
  pushHistory();
}

function drawInfoLibrary() {
  const { regList, data } = libraryCtx;
  const reg = state.registeredMedia;
  if (!data || !reg) {
    shell(`<div class="wrap"><div class="screen-head"><div class="eyebrow">一次情報</div><h1>会社の情報と一次情報</h1></div>
      <div class="missing-box"><div class="h">登録済みのメディアがありません</div>「ホーム」から「既存メディアを分析する」を選んで、メディアを登録してください。</div></div>`, { active: false });
    return;
  }
  const options = (cur) => data.categories.map((c) => `<option value="${c}" ${c === cur ? 'selected' : ''}>${c}</option>`).join('');
  const selStyle = 'font-family:inherit;font-size:13px;padding:6px 8px;border:1px solid var(--line);border-radius:8px;';
  const items = data.items.map((x) => {
    if (x.id === libraryEditing) {
      return `<div class="card" data-item="${x.id}">
        <select class="pi-edit-cat" style="${selStyle}">${options(x.category)}</select>
        <textarea class="pi-edit-text" rows="3" maxlength="1500" style="${areaStyle}margin-top:6px;">${esc(x.text)}</textarea>
        ${metaFieldsHtml('pi-edit', x)}
        <div class="btn-row"><button class="btn navy small" data-act="save">保存</button><button class="btn ghost small" data-act="cancel">キャンセル</button></div>
      </div>`;
    }
    return `<div class="card" data-item="${x.id}">
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <span class="pill blue">${esc(x.category)}</span>
        <span class="pill ${x.source === 'manual' ? 'grey' : 'ok'}">${x.source === 'hearing' ? 'ヒアリングで回答' : x.source === 'setup' ? '最初の質問で回答' : '手で登録'}</span>
        <span style="font-size:11px;color:var(--sub);">取得 ${new Date(x.createdAt).toLocaleDateString('ja-JP')}</span>
        ${x.publicOk === false ? '<span class="pill grey">記事には使わない</span>' : ''}
        ${x.expired ? '<span class="pill danger">期限切れ（AIに渡していません）</span>' : x.expiresAt ? `<span style="font-size:11px;color:var(--sub);">有効期限 ${esc(x.expiresAt)}</span>` : ''}
      </div>
      ${x.sourceNote ? `<div style="font-size:11.5px;color:var(--sub);margin-top:4px;">情報源：${esc(x.sourceNote)}</div>` : ''}
      ${x.question ? `<div style="font-size:12px;color:var(--sub);margin-top:6px;">Q：${esc(x.question)}${x.themeTitle ? `（記事「${esc(x.themeTitle)}」で回答）` : ''}</div>` : ''}
      <div style="font-size:13.5px;margin-top:4px;white-space:pre-wrap;">${esc(x.text)}</div>
      <div class="btn-row">${x.id === libraryDeleting
        ? '<span style="font-size:12.5px;color:var(--danger);align-self:center;">この情報を削除します。</span><button class="btn danger-outline small" data-act="delete-yes">削除する</button><button class="btn ghost small" data-act="delete-no">やめる</button>'
        : '<button class="btn ghost small" data-act="edit">編集</button><button class="btn ghost small" data-act="delete">削除</button>'}</div>
    </div>`;
  }).join('');
  const filled = PROFILE_FORM.filter(([k]) => data.profile[k]).length;

  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">一次情報</div>
        <h1>会社の情報と一次情報</h1>
        <p>ここに保存した内容は、方向性の設計、記事テーマの提案、記事の作成、リライトで、AIに渡して使います。記事に載せてはいけない情報は、登録しないでください。</p>
      </div>
      <div class="card">
        <label for="pi-media" style="display:block;font-size:12.5px;font-weight:700;color:var(--sub);margin-bottom:4px;">対象のメディア</label>
        <select id="pi-media" style="${selStyle}max-width:100%;">${regList.map((m) => `<option value="${esc(m.id)}" ${m.id === reg.id ? 'selected' : ''}>${esc(m.name)}（${esc(m.siteUrl)}）</option>`).join('')}</select>
      </div>
      <div class="card">
        <h3 style="margin:0 0 4px;">会社・サービスの情報 <span class="pill ${filled ? 'ok' : 'grey'}">${filled}／${PROFILE_FORM.length}項目</span></h3>
        ${profileFieldsHtml(data.profile)}
        <div id="pi-suggest-note" style="font-size:12px;color:var(--sub);margin-top:6px;"></div>
        <div class="btn-row"><button class="btn navy small" id="pi-save-profile">会社の情報を保存</button><button class="btn outline small" id="pi-suggest">サイトの内容から、空欄の下書きをAIに作ってもらう</button></div>
      </div>
      <div class="card">
        <h3 style="margin:0 0 4px;">AIの質問に答える</h3>
        <p style="font-size:12px;color:var(--sub);margin:0 0 8px;">記事とSearch Consoleの内容から、競合に勝つために必要な情報を、AIが質問にします。答えられるものだけで大丈夫です。</p>
        <div class="btn-row"><button class="btn outline small" id="pi-setup">質問を見る →</button></div>
      </div>
      <div class="card">
        <h3 style="margin:0 0 6px;">一次情報を追加する</h3>
        <p style="font-size:12px;color:var(--sub);margin:0 0 8px;">実績、事例、お客様からの相談、現場で分かったことなど。1件に1つの内容を書くと、AIが使いやすくなります。</p>
        <select id="pi-new-cat" style="${selStyle}">${options(data.categories[0])}</select>
        <textarea id="pi-new-text" rows="3" maxlength="1500" placeholder="例：順位低下の相談では、原因が検索意図のずれであることが多い" style="${areaStyle}margin-top:6px;"></textarea>
        <div id="pi-new-meta">${metaFieldsHtml('pi-new')}</div>
        <div id="pi-error" style="color:var(--danger);font-size:12.5px;margin-top:4px;"></div>
        <div class="btn-row"><button class="btn navy small" id="pi-add">追加する</button></div>
      </div>
      <h3 style="margin:18px 0 8px;">蓄積した一次情報（${data.items.length}件）</h3>
      ${items || '<div class="card" style="color:var(--sub);font-size:13px;">まだありません。上で追加するか、記事を作るときのAIの質問に答えると、ここに残ります。</div>'}
    </div>
  `, { active: false });

  const reload = async (message) => {
    libraryCtx.data = await mediaApi('GET', `/api/registered-media/${reg.id}/primary`);
    drawInfoLibrary();
    if (message) toast(message);
  };
  const run = async (fn) => { try { await fn(); } catch (e) { if (!e.authExpired) toast(e.message); } };
  // 入力途中の会社情報は、一次情報の追加・編集で画面を描き直しても、消えないようにする
  const keepProfile = () => { libraryCtx.data.profile = readProfileForm(); };

  document.getElementById('pi-media').addEventListener('change', (e) => {
    state.registeredMedia = regList.find((m) => m.id === e.target.value) || reg;
    state.mediaId = null;
    ensureWorkspace(state.registeredMedia).then(renderInfoLibrary).catch((err) => { if (!err.authExpired) showFatalError(err); });
  });
  document.getElementById('pi-setup').addEventListener('click', () => run(async () => {
    await ensureWorkspace(reg);
    state.setupFrom = 'library';
    renderSetupHearing();
  }));
  document.getElementById('pi-save-profile').addEventListener('click', () => run(async () => {
    await saveProfile(reg.id, readProfileForm());
    await reload('会社の情報を保存しました');
  }));
  document.getElementById('pi-suggest').addEventListener('click', (e) => run(async () => {
    e.target.disabled = true;
    const note = document.getElementById('pi-suggest-note');
    note.textContent = 'サイトの内容から、下書きを作っています…';
    try {
      await saveProfile(reg.id, readProfileForm()); // 入力済みの内容は先に保存して、空欄だけを埋める
      await ensureWorkspace(reg);
      const r = await mediaApi('POST', '/api/media/profile-suggest', { mediaId: state.mediaId });
      const keys = Object.keys(r.suggestions);
      keys.forEach((k) => { const el = app.querySelector(`[data-profile="${k}"]`); if (el && !el.value.trim()) el.value = r.suggestions[k]; });
      note.textContent = keys.length ? `${keys.length}項目を、AIの下書きで入れました。AIの推定なので、内容を確認して、直してから「会社の情報を保存」を押してください。` : (r.mode === 'ai' ? '読み取れる内容がなく、下書きは作れませんでした。' : 'AIが使えないため、下書きは作れませんでした。');
    } catch (err) {
      note.textContent = '';
      throw err;
    } finally { e.target.disabled = false; }
  }));
  document.getElementById('pi-add').addEventListener('click', () => run(async () => {
    const text = document.getElementById('pi-new-text').value.trim();
    if (!text) { document.getElementById('pi-error').textContent = '内容を入力してください'; return; }
    await saveProfile(reg.id, readProfileForm());
    await mediaApi('POST', `/api/registered-media/${reg.id}/primary`, { category: document.getElementById('pi-new-cat').value, text, ...readMetaFields(document.getElementById('pi-new-meta'), 'pi-new') });
    await reload('一次情報を追加しました');
  }));
  app.querySelectorAll('[data-item]').forEach((card) => {
    const id = card.dataset.item;
    card.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => run(async () => {
      const act = b.dataset.act;
      keepProfile();
      if (act === 'edit') { libraryEditing = id; libraryDeleting = null; drawInfoLibrary(); }
      else if (act === 'delete') { libraryDeleting = id; libraryEditing = null; drawInfoLibrary(); }
      else if (act === 'cancel' || act === 'delete-no') { libraryEditing = null; libraryDeleting = null; drawInfoLibrary(); }
      else if (act === 'save') {
        await mediaApi('PUT', `/api/registered-media/${reg.id}/primary/${id}`, { category: card.querySelector('.pi-edit-cat').value, text: card.querySelector('.pi-edit-text').value, ...readMetaFields(card, 'pi-edit') });
        const profile = libraryCtx.data.profile;
        libraryEditing = null;
        libraryCtx.data = await mediaApi('GET', `/api/registered-media/${reg.id}/primary`);
        libraryCtx.data.profile = profile;
        drawInfoLibrary();
        toast('保存しました');
      } else if (act === 'delete-yes') {
        await mediaApi('DELETE', `/api/registered-media/${reg.id}/primary/${id}`);
        const profile = libraryCtx.data.profile;
        libraryDeleting = null;
        libraryCtx.data = await mediaApi('GET', `/api/registered-media/${reg.id}/primary`);
        libraryCtx.data.profile = profile;
        drawInfoLibrary();
        toast('削除しました');
      }
    })));
  });
}

// ---------------------------------------------------------------
// STEP 0-2a: メディア理解（既存メディアの場合）【新設・v2】
// ---------------------------------------------------------------
function renderExistingUnderstand() {
  state.screen = 'understandExistingForm';
  const reg = state.registeredMedia;
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 0-2 ・ メディア理解（既存）</div>
        <h1>既存メディアを分析する</h1>
        <p>${reg ? `対象メディア：<b>${esc(reg.name)}</b>。` : ''}サイトURLをもとに、現状の記事・検索順位・カバレッジ状況を分析します（3.2）。</p>
      </div>
      <div class="card">
        <div class="field-grid">
          <div class="k">サイトURL</div><div class="v"><input id="site-url" type="text" ${reg ? `value="${esc(reg.siteUrl)}" readonly` : ''} placeholder="https://example.co.jp" style="width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font-size:13px;font-family:inherit;"></div>
        </div>
        <div style="font-size:11px;color:var(--sub);margin:6px 0 12px;">未定：既存記事一覧の取得手段（GSC連携／簡易クロール／手動アップロード／CMS連携のいずれを主手段とするか）</div>
        ${reg ? '<div style="font-size:11.5px;margin:0 0 8px;"><a href="#" id="reselect-media">メディアを選び直す／登録内容を変える</a></div>' : ''}
        ${reg ? '<div id="profile-slot"></div>' : ''}
        <div class="btn-row">
          <button class="btn navy" id="go-analyze-gsc">GSCと連携して分析する →</button>
          <button class="btn outline" id="go-analyze-nogsc">GSCと連携しないで分析する →</button>
          <button class="btn ghost" id="understand-back">← 戻る</button>
        </div>
      </div>
    </div>
  `, { active: false, nav: false });
  document.getElementById('understand-back').addEventListener('click', () => (reg ? renderMediaChoice() : renderMediaState()));
  const reselect = document.getElementById('reselect-media');
  if (reselect) reselect.addEventListener('click', (e) => { e.preventDefault(); renderMediaChoice(); });

  // 会社・サービスの情報（任意）。分析を始めるときに保存する
  let loadedProfile = null;
  const slot = document.getElementById('profile-slot');
  if (slot && reg) {
    mediaApi('GET', `/api/registered-media/${reg.id}/primary`).then((d) => {
      if (!slot.isConnected) return;
      loadedProfile = JSON.stringify(d.profile);
      const has = Object.values(d.profile).some(Boolean);
      slot.innerHTML = `<details ${has ? '' : 'open'} style="margin:4px 0 12px;border:1px solid var(--line);border-radius:10px;padding:10px 12px;">
        <summary style="cursor:pointer;font-weight:700;font-size:13px;">会社・サービスの情報（任意）${has ? ' <span class="pill ok">入力済み</span>' : ''}</summary>
        <div style="font-size:11.5px;color:var(--sub);margin-top:6px;">入力すると、分析・提案・記事が、御社の内容に近づきます。あとから「一次情報」メニューでも変えられます。</div>
        ${profileFieldsHtml(d.profile)}
      </details>`;
    }).catch(() => { /* 読み込めなくても、分析は始められる */ });
  }
  const keepProfileInput = async () => {
    if (!reg || loadedProfile === null) return;
    const profile = readProfileForm();
    if (!Object.values(profile).some(Boolean) && loadedProfile === '{}') return;
    try { await saveProfile(reg.id, profile); } catch (e) { if (!e.authExpired) toast('会社の情報を保存できませんでした'); }
  };
  document.getElementById('go-analyze-gsc').addEventListener('click', async () => {
    await keepProfileInput();
    state.siteUrlInput = (document.getElementById('site-url').value || '').trim() || 'https://example.co.jp';
    state.gscContext = 'analyze';
    state.gscReconnect = false;
    renderGscConnect(); // 連携済みのアカウントがあれば、「連携済みアカウント」の画面になる
  });
  document.getElementById('go-analyze-nogsc').addEventListener('click', async () => {
    await keepProfileInput();
    state.siteUrlInput = (document.getElementById('site-url').value || '').trim() || 'https://example.co.jp';
    state.gscConnected = false;
    state.gscDemo = false;
    analyzeExisting();
  });
  pushHistory();
}

// すでにGSCと連携済みのアカウントがある場合の、連携画面。
// 連携済みアカウントを表示し、「そのアカウントで進める」ことを前提にする（別のアカウントへの切り替え・解除もできる）。
function renderGscConnected(st) {
  state.screen = 'gscConnect';
  const when = st.connectedAt ? new Date(st.connectedAt).toLocaleDateString('ja-JP') : '';
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 0-2 ・ メディア理解（既存）</div>
        <h1>Google Search Console は連携済みです</h1>
        <p>連携済みのアカウントで、そのまま進めます。別のアカウントを使いたい場合は、連携し直してください。</p>
      </div>
      <div class="card">
        <div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;margin-bottom:14px;">
          <span style="font-size:22px;">🔎</span>
          <div>
            <div style="font-weight:700;font-size:13.5px;">Google Search Console</div>
            <div style="font-size:11.5px;color:var(--sub);">分析するサイト：${esc(state.siteUrlInput || '')}</div>
          </div>
        </div>
        <div class="info-box" style="margin:10px 0;">
          <div class="h">連携済みアカウント <span class="pill ok">連携済み</span></div>
          ${esc(st.account || '（アカウント名を取得できていません）')}<br>
          ${st.siteUrl ? `前回選んだサイト：${esc(st.siteUrl)}<br>` : ''}
          ${when ? `<span style="font-size:11.5px;color:var(--sub);">連携した日：${esc(when)}</span>` : ''}
        </div>
        <div style="font-size:10.5px;color:var(--sub);margin-bottom:10px;">※読み取り専用の連携です。次の画面で、このアカウントが権限を持つサイトから、分析するサイトを選びます。連携から時間がたつと、Google側の都合で、連携し直しが必要になることがあります。</div>
        <div class="btn-row">
          <button class="btn navy" id="gsc-use-account">このアカウントで進める →</button>
          <button class="btn outline" id="gsc-change-account">別のアカウントで連携し直す</button>
          <button class="btn ghost" id="gsc-unlink">連携を解除する</button>
          <button class="btn ghost" id="gsc-cancel2">← キャンセル</button>
        </div>
      </div>
    </div>
  `, { active: false, nav: false });
  document.getElementById('gsc-use-account').addEventListener('click', () => renderGscSites());
  document.getElementById('gsc-change-account').addEventListener('click', () => { state.gscReconnect = true; renderGscConnect(); });
  document.getElementById('gsc-unlink').addEventListener('click', async () => {
    await api('/api/gsc/disconnect', { body: { mediaId: state.mediaId } });
    state.gscConnected = false;
    state.gscReconnect = false;
    toast('連携を解除しました');
    renderGscConnect();
  });
  document.getElementById('gsc-cancel2').addEventListener('click', () => history.back());
  pushHistory();
}

// GSC連携画面。実際にGoogle Search Consoleと連携する。
// 連携にはGoogle Cloudで発行したOAuthクライアント（クライアントID・シークレット）が必要なため、
// サーバーに設定されていなければ、この画面で入力してもらう。入力しなくても「デモで続ける」で体験できる。
async function renderGscConnect() {
  state.screen = 'gscConnect';
  // すでに連携済みのアカウントがあれば、そのアカウントで進める画面にする（「別のアカウントで連携し直す」を選んだときは、連携のフォーム）
  if (!state.gscReconnect && state.mediaId) {
    try {
      const st = await api('/api/gsc/status', { body: { mediaId: state.mediaId } });
      if (st.connected) { renderGscConnected(st); return; }
    } catch (e) { if (e.authExpired) return; /* 状況が取れなければ、通常の連携画面へ */ }
  }
  let info;
  try {
    info = await api('/api/gsc/info');
  } catch (e) {
    info = { serverConfigured: false, redirectUri: `${location.origin}/api/gsc/callback` };
  }
  const input = 'width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font-size:13px;font-family:inherit;box-sizing:border-box;';

  const setup = info.serverConfigured ? `
        <div class="info-box" style="margin:10px 0;">
          <div class="h">連携の流れ</div>「Googleで連携する」を押すとGoogleの認証画面に移動します。Search Consoleの所有者（または権限のあるユーザー）のアカウントでログインし、読み取り専用のアクセスを許可してください。許可後、この画面に戻り、分析するサイトを選びます。
        </div>
        <div style="font-size:10.5px;color:var(--sub);margin-bottom:10px;">※読み取り専用です。サイトの設定やデータを変更することはありません。</div>` : `
        <div class="info-box" style="margin:10px 0;">
          <div class="h">連携に必要な情報</div>Google Cloudで発行する「OAuthクライアント」の、クライアントIDとクライアントシークレットが必要です。まだ発行していない場合は、下の手順で発行してください。
        </div>
        <details style="margin:10px 0;">
          <summary style="cursor:pointer;font-size:12.5px;font-weight:700;color:var(--sub);">発行の手順（約10分）</summary>
          <ol style="font-size:12.5px;line-height:1.8;margin:8px 0 0 18px;padding:0;">
            <li><a href="https://console.cloud.google.com/" target="_blank" rel="noopener">Google Cloud Console</a>でプロジェクトを作成し、「Google Search Console API」「Google Analytics Data API」「Google Analytics Admin API」を有効にする。</li>
            <li>「APIとサービス」→「OAuth同意画面」を設定する（ユーザーの種類は「外部」。スコープは webmasters.readonly・analytics.readonly・openid・email。「テストユーザー」に、連携に使うGoogleアカウントを登録）。</li>
            <li>「認証情報」→「認証情報を作成」→「OAuthクライアントID」を選ぶ。種類は「ウェブアプリケーション」。</li>
            <li>「承認済みのリダイレクトURI」に、下の「登録するリダイレクトURI」を<b>そのまま</b>登録する。</li>
            <li>作成後に表示される「クライアントID」と「クライアントシークレット」を、下の欄に入力する。</li>
          </ol>
        </details>
        <div class="k" style="font-size:12.5px;font-weight:700;color:var(--sub);margin:12px 0 4px;">登録するリダイレクトURI（Google Cloudに登録する値）</div>
        <div style="display:flex;gap:8px;align-items:center;margin-bottom:12px;">
          <code id="gsc-redirect" style="flex:1;padding:8px 10px;background:#f5f7fa;border-radius:8px;font-size:12.5px;word-break:break-all;user-select:all;">${esc(info.redirectUri)}</code>
          <button class="btn outline small" id="gsc-copy" type="button">コピー</button>
        </div>
        <div class="field-grid">
          <div class="k">クライアントID</div><div class="v"><input id="gsc-client-id" type="text" autocomplete="off" placeholder="1234567890-xxxx.apps.googleusercontent.com" style="${input}"></div>
          <div class="k">クライアントシークレット</div><div class="v"><input id="gsc-client-secret" type="password" autocomplete="off" placeholder="GOCSPX-xxxx" style="${input}"></div>
        </div>
        <div style="font-size:10.5px;color:var(--sub);margin:8px 0 4px;">※入力した情報は、この連携のために${secretStoreNote()}。権限は読み取り専用で、サイトの設定やデータは変更しません。</div>
        ${secretNoticeHtml('クライアントシークレット', '連携')}`;

  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 0-2 ・ メディア理解（既存）</div>
        <h1>Google Search Console と連携します</h1>
        <p>連携すると、検索クエリ・掲載順位・ページ別の実績などのデータを取得できます。</p>
        <p style="font-size:12.5px;">レポート機能のため、Google アナリティクス（GA4）の読み取りも、一緒に許可を求めます。認証画面で、<b>Search ConsoleとGoogle アナリティクスの両方にチェック</b>を入れてください。</p>
      </div>
      <div class="card">
        <div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;margin-bottom:14px;">
          <span style="font-size:22px;">🔎</span>
          <div>
            <div style="font-weight:700;font-size:13.5px;">Google Search Console</div>
            <div style="font-size:11.5px;color:var(--sub);">対象サイト：${esc(state.siteUrlInput || 'https://example.co.jp')}</div>
          </div>
        </div>
        <div class="k" style="font-size:12.5px;font-weight:700;color:var(--sub);margin-bottom:6px;">連携すると取得できるデータ</div>
        <ul class="reason-list">
          <li>検索クエリ・クリック数・表示回数・掲載順位（過去28日）</li>
          <li>ページ別の実績、同じクエリで複数ページが表示されている候補（カニバリゼーションの兆候）</li>
        </ul>
        ${setup}
        <div id="gsc-error" style="color:var(--danger);font-size:12.5px;margin:6px 0;"></div>
        <div class="btn-row">
          <button class="btn navy" id="gsc-authorize">Googleで連携する →</button>
          ${info.serverConfigured ? '' : '<button class="btn outline" id="gsc-demo">デモで続ける（実際には連携しない）</button>'}
          <button class="btn ghost" id="gsc-cancel">← キャンセル</button>
        </div>
      </div>
    </div>
  `, { active: false, nav: false });

  const copyBtn = document.getElementById('gsc-copy');
  if (copyBtn) copyBtn.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(info.redirectUri); copyBtn.textContent = 'コピーしました'; } catch (e) { copyBtn.textContent = '選択してコピーしてください'; }
  });
  const demoBtn = document.getElementById('gsc-demo');
  if (demoBtn) demoBtn.addEventListener('click', () => {
    state.gscConnected = true;
    state.gscDemo = true;
    if (state.gscContext === 'settings') renderSettings();
    else analyzeExisting();
  });
  document.getElementById('gsc-authorize').addEventListener('click', async () => {
    const errEl = document.getElementById('gsc-error');
    errEl.textContent = '';
    const clientIdEl = document.getElementById('gsc-client-id');
    const body = { mediaId: state.mediaId };
    if (clientIdEl) {
      body.clientId = clientIdEl.value;
      body.clientSecret = document.getElementById('gsc-client-secret').value;
    }
    // Googleの認証画面へ移動する（戻ってきたとき続きから再開できるよう、必要な状態を保存しておく。シークレットは保存しない）
    try {
      const res = await fetch('/api/gsc/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { errEl.textContent = data.error || '連携を開始できませんでした'; return; }
      sessionStorage.setItem('mcGscReturn', JSON.stringify({ mediaId: state.mediaId, mediaState: state.mediaState, siteUrlInput: state.siteUrlInput, gscContext: state.gscContext, registeredMedia: state.registeredMedia }));
      location.href = data.url;
    } catch (err) {
      errEl.textContent = 'サーバーに接続できませんでした';
    }
  });
  document.getElementById('gsc-cancel').addEventListener('click', () => history.back());
  pushHistory();
}

// GSC連携後：分析対象のGSCプロパティ（サイト）を選ぶ
async function renderGscSites() {
  state.screen = 'gscSites';
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>Search Consoleのサイト一覧を取得しています…</div></div>`, { active: false, nav: false });
  let result;
  try {
    result = await api('/api/gsc/sites', { body: { mediaId: state.mediaId, siteUrl: state.siteUrlInput } });
  } catch (err) {
    renderGscError('サイト一覧を取得できませんでした。もう一度連携してください');
    return;
  }
  const { account, sites, selected } = result;
  const preselect = selected || (sites.find((x) => x.matched) || {}).siteUrl || '';
  const hasMatch = sites.some((x) => x.matched);
  const fromSettings = state.gscContext === 'settings';
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">${fromSettings ? '設定' : 'STEP 0-2 ・ メディア理解（既存）'}</div>
        <h1>分析するサイトを選んでください</h1>
        <p>連携したアカウント${account ? `（${esc(account)}）` : ''}が権限を持つSearch Consoleのサイトです。</p>
      </div>
      <div class="card">
        ${sites.length ? '' : '<div class="missing-box"><div class="h">このアカウントにはSearch Consoleのサイトがありません</div>別のアカウントで連携し直してください。</div>'}
        ${sites.length && !hasMatch ? `<div class="missing-box"><div class="h">入力したサイト（${esc(state.siteUrlInput || '')}）と一致するサイトが見つかりませんでした</div>分析したいサイトを下から選んでください。</div>` : ''}
        ${sites.map((x) => `
          <label style="display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;margin-bottom:8px;cursor:pointer;">
            <input type="radio" name="gsc-site" value="${esc(x.siteUrl)}" ${x.siteUrl === preselect ? 'checked' : ''}>
            <div><div style="font-weight:700;font-size:13px;">${esc(x.siteUrl)} ${x.matched ? '<span class="pill ok">入力サイトと一致</span>' : ''}</div>
            <div style="font-size:11px;color:var(--sub);">権限：${esc(x.permissionLevel)}</div></div>
          </label>`).join('')}
        <div class="btn-row">
          ${sites.length ? `<button class="btn navy" id="gsc-site-go">${fromSettings ? 'このサイトに決定する' : 'このサイトで分析する →'}</button>` : ''}
          <button class="btn ghost" id="gsc-disconnect">連携を解除する</button>
          ${fromSettings ? '<button class="btn ghost" id="gsc-back-settings">← 設定に戻る</button>' : ''}
        </div>
      </div>
    </div>
  `, fromSettings ? { active: false } : { active: false, nav: false });
  const go = document.getElementById('gsc-site-go');
  if (go) go.addEventListener('click', async () => {
    const picked = app.querySelector('input[name="gsc-site"]:checked');
    if (!picked) return;
    await api('/api/gsc/select-site', { body: { mediaId: state.mediaId, siteUrl: picked.value } });
    state.gscConnected = true;
    state.gscDemo = false;
    if (fromSettings) renderSettings();
    else analyzeExisting();
  });
  document.getElementById('gsc-disconnect').addEventListener('click', async () => {
    await api('/api/gsc/disconnect', { body: { mediaId: state.mediaId } });
    state.gscConnected = false;
    if (fromSettings) renderSettings();
    else renderExistingUnderstand();
  });
  const backBtn = document.getElementById('gsc-back-settings');
  if (backBtn) backBtn.addEventListener('click', renderSettings);
  pushHistory();
}

function renderGscError(message) {
  state.screen = 'gscError';
  state.gscErrorMessage = message;
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 0-2 ・ メディア理解（既存）</div>
        <h1>GSCと連携できませんでした</h1>
      </div>
      <div class="card">
        <div class="missing-box"><div class="h">${esc(message)}</div></div>
        <div class="btn-row">
          <button class="btn navy" id="gsc-retry">もう一度連携する</button>
          <button class="btn outline" id="gsc-skip">${state.gscContext === 'settings' ? '← 設定に戻る' : 'GSCなしで分析する →'}</button>
        </div>
      </div>
    </div>
  `, { active: false, nav: false });
  document.getElementById('gsc-retry').addEventListener('click', () => { state.gscReconnect = true; renderGscConnect(); });
  document.getElementById('gsc-skip').addEventListener('click', () => {
    state.gscConnected = false;
    if (state.gscContext === 'settings') renderSettings();
    else analyzeExisting();
  });
  pushHistory();
}

// Googleの認証画面から戻ってきたとき（?gsc=ok / ?gsc=error）、保存しておいた状態を復元して続きを表示する
function handleGscReturn() {
  const params = new URLSearchParams(location.search);
  const result = params.get('gsc');
  if (!result) return false;
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem('mcGscReturn') || 'null'); } catch (e) { /* 保存なし */ }
  history.replaceState(null, '', location.pathname);
  if (!saved || !saved.mediaId) return false;
  try { sessionStorage.removeItem('mcGscReturn'); } catch (e) { /* 無視 */ }
  Object.assign(state, saved);
  if (result === 'ok') renderGscSites();
  else renderGscError(params.get('reason') || '連携に失敗しました');
  return true;
}

// WordPress接続画面。実際のWordPressサイトにREST API＋アプリケーションパスワードで接続する（投稿は常に「下書き」）。
// 「設定」画面、または記事の公開時（未接続の場合）から呼ばれる（state.wpConnectContextで分岐：'publish' | 'settings'）
function renderWordpressConnect() {
  state.screen = 'wordpressConnect';
  const isPublish = state.wpConnectContext === 'publish';
  const input = 'width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font-size:13px;font-family:inherit;box-sizing:border-box;';
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">${isPublish ? '下書きの投稿に必要な設定' : '設定'}</div>
        <h1>WordPress と接続します</h1>
        <p>${isPublish
          ? '記事をWordPressに下書きとして投稿するには、WordPressサイトとの接続が必要です。'
          : '接続すると、生成した記事を、WordPressに「下書き」として投稿できるようになります（3.17）。'}</p>
      </div>
      <div class="card">
        <div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;margin-bottom:14px;">
          <span style="font-size:22px;">📝</span>
          <div>
            <div style="font-weight:700;font-size:13.5px;">WordPress</div>
            <div style="font-size:11.5px;color:var(--sub);">サイトのURLと、投稿に使うユーザーの情報を入力してください</div>
          </div>
        </div>
        <div class="info-box" style="margin:10px 0;">
          <div class="h">安全のため、投稿は「下書き」までです</div>このアプリから記事を公開することはありません。投稿された下書きを、WordPressの管理画面で確認して、公開してください。
        </div>
        <div class="field-grid" style="margin-bottom:6px;">
          <div class="k">接続方式</div>
          <div class="v" style="font-size:12.5px;line-height:1.7;">
            <label><input type="radio" name="wp-method" value="rest" checked> アプリケーションパスワード（WordPress 5.6以降。おすすめ）</label><br>
            <label><input type="radio" name="wp-method" value="xmlrpc"> ログイン用パスワード（XML-RPC。WordPress 5.6より前の古いサイト向け）</label>
          </div>
        </div>
        <div class="missing-box" id="wp-xmlrpc-note" style="margin:8px 0;" hidden>
          <div class="h">XML-RPC方式を使うときの注意</div>
          このサイトのログイン用パスワードを使います。<b>管理者のアカウントは使わず、このアプリ専用に、権限グループが「投稿者」のユーザーを新しく作って</b>、そのユーザーの情報を入力してください（「寄稿者」では、画像をアップロードできません）。パスワードは、この接続のためにサーバーのメモリ上にだけ保持し、ブラウザには保存しません。
        </div>
        <details style="margin:10px 0;" id="wp-rest-guide">
          <summary style="cursor:pointer;font-size:12.5px;font-weight:700;color:var(--sub);">アプリケーションパスワードの発行手順</summary>
          <ol style="font-size:12.5px;line-height:1.8;margin:8px 0 0 18px;padding:0;">
            <li>WordPressの管理画面に、投稿に使うユーザーでログインする。</li>
            <li>左メニューの「ユーザー」→「プロフィール」を開く。</li>
            <li>下の方の「アプリケーションパスワード」に、名前（例：メディアコンパス極）を入れて「新しいアプリケーションパスワードを追加」を押す。</li>
            <li>表示されたパスワードをコピーして、下の欄に貼り付ける（<b>この画面を閉じると二度と表示されません</b>）。</li>
          </ol>
          <div style="font-size:11.5px;color:var(--sub);margin-top:6px;">※ログイン用のパスワードではなく、ここで発行したアプリケーションパスワードを使います。サイトがHTTPSであること、投稿者以上の権限があることが必要です。見つからない場合は、セキュリティ系のプラグインでREST APIが制限されていないか、確認してください。</div>
        </details>
        <div class="field-grid">
          <div class="k">サイトURL</div><div class="v"><input id="wp-site-url" type="text" value="${esc(state.wordpressSiteUrl || '')}" placeholder="https://example.co.jp" style="${input}"></div>
          <div class="k">ユーザー名</div><div class="v"><input id="wp-username" type="text" autocomplete="off" placeholder="WordPressのユーザー名" style="${input}"></div>
 <div class="k" id="wp-pw-label">アプリケーションパスワード</div><div class="v"><input id="wp-app-password" type="password" autocomplete="off" placeholder="xxxx xxxx xxxx xxxx xxxx xxxx" style="${input}"></div>
        </div>
        <div style="font-size:10.5px;color:var(--sub);margin:8px 0 4px;">※入力した情報は、この接続のために${secretStoreNote()}。一度接続すると、次回からはこの画面は表示されません。</div>
        ${secretNoticeHtml('パスワード', '接続')}
        <div id="wp-error" style="color:var(--danger);font-size:12.5px;margin:6px 0;"></div>
        <div class="btn-row">
          <button class="btn navy" id="wp-authorize">接続して続ける →</button>
          <button class="btn outline" id="wp-demo">デモで続ける（実際には接続しない）</button>
          <button class="btn ghost" id="wp-cancel">← キャンセル</button>
        </div>
      </div>
    </div>
  `, { active: false, nav: false });

  const methodOf = () => (app.querySelector('input[name="wp-method"]:checked') || {}).value || 'rest';
  const applyMethod = () => {
    const x = methodOf() === 'xmlrpc';
    document.getElementById('wp-xmlrpc-note').hidden = !x;
    document.getElementById('wp-rest-guide').hidden = x;
    document.getElementById('wp-pw-label').textContent = x ? 'パスワード（ログイン用）' : 'アプリケーションパスワード';
    document.getElementById('wp-app-password').placeholder = x ? '投稿専用ユーザーのログイン用パスワード' : 'xxxx xxxx xxxx xxxx xxxx xxxx';
  };
  app.querySelectorAll('input[name="wp-method"]').forEach((r) => r.addEventListener('change', applyMethod));

  const afterConnect = () => {
    if (state.wpConnectContext === 'articles') renderArticles();
    else if (isPublish) doPublish();
    else renderSettings();
  };
  document.getElementById('wp-authorize').addEventListener('click', async () => {
    const errEl = document.getElementById('wp-error');
    const btn = document.getElementById('wp-authorize');
    errEl.textContent = '';
    const siteUrl = document.getElementById('wp-site-url').value;
    btn.disabled = true;
    btn.textContent = '接続を確認しています…';
    try {
      const res = await fetch('/api/wordpress/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mediaId: state.mediaId,
          siteUrl,
          method: methodOf(),
          username: document.getElementById('wp-username').value,
          appPassword: document.getElementById('wp-app-password').value,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        errEl.textContent = data.error || '接続できませんでした';
        // サイトがアプリケーションパスワードに対応していない場合は、XML-RPC方式を案内する
        if (methodOf() === 'rest' && /アプリケーションパスワードに対応していない/.test(errEl.textContent)) {
          errEl.textContent += ' → 古いWordPressでも使える「ログイン用パスワード（XML-RPC）」方式を、選び直しました。投稿専用のユーザーを作って、もう一度お試しください。';
          app.querySelector('input[name="wp-method"][value="xmlrpc"]').checked = true;
          applyMethod();
        }
        return;
      }
      state.wordpressSiteUrl = data.siteUrl;
      state.wordpressMethod = data.method;
      state.wordpressConnected = true;
      state.wordpressReal = true;
      afterConnect();
    } catch (err) {
      errEl.textContent = 'サーバーに接続できませんでした';
    } finally {
      btn.disabled = false;
      btn.textContent = '接続して続ける →';
    }
  });
  document.getElementById('wp-demo').addEventListener('click', async () => {
    const url = (document.getElementById('wp-site-url').value || '').trim() || state.wordpressSiteUrl || 'https://example.co.jp';
    state.wordpressSiteUrl = url;
    try {
      await api('/api/media/wordpress-connect', { body: { mediaId: state.mediaId, siteUrl: url } });
    } catch (e) { /* デモでは失敗しても先に進める */ }
    state.wordpressConnected = true;
    state.wordpressReal = false;
    afterConnect();
  });
  document.getElementById('wp-cancel').addEventListener('click', () => history.back());
  pushHistory();
}

async function analyzeExisting(useDemo = false) {
  const siteUrl = state.siteUrlInput || 'https://example.co.jp';
  const withGsc = !!state.gscConnected;
  const withWordpress = !!state.wordpressConnected;
  const loadingMsgs = [];
  if (withGsc) loadingMsgs.push('検索順位・GSCデータ');
  if (withWordpress) loadingMsgs.push('WordPressの記事・見出し構成');
  loadingMsgs.push('サイト構成');
  const crawlNote = state.aiEnabled && !useDemo ? '<br><span style="font-size:11.5px;color:var(--sub);">実際にサイトを巡回して記事を読み取るため、30秒〜1分ほどかかります</span>' : '';
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>${loadingMsgs.join('・')}を分析しています…${crawlNote}</div></div>`, { active: false, nav: false });
  let analysis, crawlError;
  try {
    ({ analysis, crawlError } = await api('/api/media/understand-existing', { body: { mediaId: state.mediaId, siteUrl, withGsc, withWordpress, useDemo } }));
  } catch (err) {
    showFatalError(err);
    return;
  }
  if (crawlError) {
    renderCrawlError(crawlError);
    return;
  }
  state.existingAnalysis = analysis;
  renderExistingAnalysisResult();
}

function renderCrawlError(message) {
  state.screen = 'crawlError';
  state.crawlErrorMessage = message;
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 0-2 ・ メディア理解（既存）</div>
        <h1>サイトを分析できませんでした</h1>
      </div>
      <div class="card">
        <div class="missing-box"><div class="h">${esc(message)}</div>URLをご確認のうえ、もう一度お試しください。</div>
        <div class="btn-row">
          <button class="btn navy" id="crawl-retry">← URLを入力し直す</button>
          <button class="btn outline" id="crawl-demo">デモ用の分析結果で続ける →</button>
        </div>
      </div>
    </div>
  `, { active: false, nav: false });
  document.getElementById('crawl-retry').addEventListener('click', renderExistingUnderstand);
  document.getElementById('crawl-demo').addEventListener('click', () => analyzeExisting(true));
  pushHistory();
}

function renderExistingAnalysisResult() {
  state.screen = 'understandExistingResult';
  const analysis = state.existingAnalysis;
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 0-2 ・ メディア理解（既存）</div>
        <h1>分析結果</h1>
        <p>
          ${analysis.real ? `実際にサイト（${esc(analysis.siteUrl)}）を巡回し、AI（${esc(state.aiLabel)}）が分析した結果です。` : 'デモ用の固定データによる分析結果です（シミュレーションモード）。'}
          ${analysis.gsc && analysis.gsc.real ? 'Google Search Consoleの実データも使っています。' : analysis.withGsc ? 'GSC連携の検索クエリはデモ値です。' : 'GSCとは連携していないため、サイトの記事内容のみで分析しています。'}
          ${analysis.withWordpress ? 'WordPressとも接続し、記事の見出し構成まで取得しています。' : ''}
        </p>
      </div>
      <div class="card">
        <div class="field-grid">
          ${analysis.siteSummary ? `<div class="k">メディアの概要</div><div class="v">${esc(analysis.siteSummary)}</div>` : ''}
          ${analysis.industry ? `<div class="k">推定される分野</div><div class="v">${esc(analysis.industry)}</div>` : ''}
          <div class="k">既存記事数</div><div class="v">${analysis.articlesCount}本${analysis.real ? `（サイトの公開情報から推定。うち${analysis.sampledCount}本の内容を分析）` : ''}</div>
          <div class="k">主な検索クエリ</div><div class="v">${analysis.topQueries.length ? analysis.topQueries.map(esc).join(' / ') + (analysis.gsc && analysis.gsc.real ? '' : ' <span class="pill grey">デモ値</span>') : 'GSC未連携のため取得できません'}</div>
        </div>
        ${analysis.gscError ? `<div class="missing-box" style="margin-top:10px;"><div class="h">GSCのデータを取得できませんでした</div>${esc(analysis.gscError)}（GSCなしの分析結果を表示しています）</div>` : ''}
        ${analysis.gsc && analysis.gsc.real ? `
        <div class="k" style="font-size:12.5px;font-weight:700;color:var(--sub);margin:14px 0 6px;">Search Consoleの実績（${esc(analysis.gsc.period)}／${esc(analysis.gsc.siteUrl)}）</div>
        <div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:12px;">
          <tr style="text-align:left;color:var(--sub);"><th style="padding:4px 6px;">検索クエリ</th><th>クリック</th><th>表示回数</th><th>CTR</th><th>平均順位</th></tr>
          ${analysis.gsc.topQueries.slice(0, 10).map((q) => `<tr style="border-top:1px solid var(--line);"><td style="padding:4px 6px;">${esc(q.query)}</td><td>${q.clicks}</td><td>${q.impressions}</td><td>${q.ctr}%</td><td>${q.position}</td></tr>`).join('')}
        </table></div>` : ''}
        ${analysis.topicsCovered && analysis.topicsCovered.length ? `<div class="info-box" style="margin-top:10px;"><div class="h">扱っているテーマ領域</div>${analysis.topicsCovered.map((t) => `${esc(t.name)}${t.articleCount ? `（${esc(t.articleCount)}本）` : ''}`).join(' / ')}</div>` : ''}
        <div class="missing-box" style="margin-top:10px;">
          <div class="h">カニバリゼーションの兆候</div>
          ${analysis.cannibalization.length ? analysis.cannibalization.map((c) => `「${esc(c.topic)}」で複数記事が競合：${c.articles.map(esc).join(' と ')}`).join('<br>') : '明確な兆候は見つかりませんでした'}
        </div>
        <div class="info-box" style="margin-top:10px;">
          <div class="h">カバレッジの傾向</div>${esc(analysis.coverageNote)}
          ${analysis.gaps && analysis.gaps.length ? `<div style="margin-top:6px;"><b>未着手と思われるテーマ：</b>${analysis.gaps.map(esc).join(' / ')}</div>` : ''}
        </div>
        ${analysis.fetchNotes && analysis.fetchNotes.length ? `<div style="font-size:11px;color:var(--sub);margin-top:8px;">※${analysis.fetchNotes.map(esc).join('<br>※')}</div>` : ''}
        ${analysis.headingSample ? `
        <div class="k" style="font-size:12.5px;font-weight:700;color:var(--sub);margin:14px 0 6px;">${analysis.real ? 'サイトから取得した見出し構成（サンプル）' : 'WordPressから取得した見出し構成（サンプル）'}</div>
        ${analysis.headingSample.map((a) => `
          <div class="outline-item">
            <div class="h2">${esc(a.title)}</div>
            ${a.headings.map((h) => `<div class="h3">${esc(h)}</div>`).join('')}
          </div>
        `).join('')}
        ` : ''}
        <div class="btn-row"><button class="btn navy" id="go-direction">${state.accountsEnabled && state.registeredMedia ? '次へ：一次情報を教える（スキップできます） →' : 'メディアの方向性を見る →'}</button><button class="btn ghost" id="analysis-back">← 分析をやり直す</button></div>
      </div>
    </div>
  `, { active: false, nav: false });
  document.getElementById('go-direction').addEventListener('click', () => {
    if (state.accountsEnabled && state.registeredMedia) { state.setupFrom = 'analysis'; renderSetupHearing(); }
    else startDirectionIntent();
  });
  document.getElementById('analysis-back').addEventListener('click', renderExistingUnderstand);
  pushHistory();
}

// ---------------------------------------------------------------
// STEP 0-2b: メディア理解（新規メディアの場合／事業理解ヒアリング）【新設・v2】
// ---------------------------------------------------------------
function renderNewBusinessForm() {
  state.screen = 'understandNewForm';
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 0-2 ・ メディア理解（新規）</div>
        <h1>事業内容を教えてください</h1>
        <p>業種・商圏をもとに、AIが事業理解のヒアリングを行います（3.3）。</p>
      </div>
      <div class="card">
        <div class="field-grid">
          <div class="k">業種</div><div class="v"><input id="biz-industry" type="text" value="外壁塗装業" style="width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font-size:13px;font-family:inherit;"></div>
          <div class="k">商圏</div><div class="v"><input id="biz-area" type="text" value="関東一円" style="width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font-size:13px;font-family:inherit;"></div>
        </div>
        <div class="btn-row"><button class="btn navy" id="go-hearing-new">AIヒアリングを始める →</button></div>
      </div>
    </div>
  `, { active: false, nav: false });
  document.getElementById('go-hearing-new').addEventListener('click', submitBusinessInfo);
  pushHistory();
}

async function submitBusinessInfo() {
  const industry = (document.getElementById('biz-industry').value || '').trim() || '外壁塗装業';
  const area = (document.getElementById('biz-area').value || '').trim() || '未入力';
  try {
    await api('/api/media/business-info', { body: { mediaId: state.mediaId, industry, area } });
  } catch (err) {
    showFatalError(err);
    return;
  }
  state.businessInfo = { industry, area };
  state.newHearing = { history: [], question: null, questionNumber: 0, maxQuestions: 4, done: false, loading: false };
  renderNewHearing();
  askNextBusinessQuestion();
}

function renderNewHearing() {
  state.screen = 'understandNewHearing';
  const h = state.newHearing;
  const log = h.history.flatMap((x) => [
    `<div class="bub ai"><div class="who">AI</div>${esc(x.question)}</div>`,
    `<div class="bub user">${esc(x.answer)}</div>`,
  ]).join('');
  const currentQ = h.question ? `<div class="bub ai"><div class="who">AI</div>${esc(h.question)}</div>` : '';
  const thinking = h.loading ? `<div class="bub thinking">AIが質問を考えています…</div>` : '';

  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 0-2 ・ 事業理解ヒアリング</div>
        <h1>AIが事業内容についてお聞きします</h1>
        <p>記事ごとのAIヒアリング（3.8）とは別の文脈です。仕様書上の暫定上限は8問ですが、本デモでは体験時間短縮のため${h.maxQuestions}問に設定しています。</p>
      </div>
      <div class="chat-panel">
        <div class="qcounter">${h.done ? 'ヒアリング完了' : `質問 ${h.questionNumber} / ${h.maxQuestions}`}</div>
        <div class="chat-log" id="chat-log">${log}${currentQ}${thinking}</div>
        ${h.done ? `
          <div class="btn-row"><button class="btn navy" id="go-direction2">メディアの方向性を見る →</button></div>
        ` : `
          <div class="chat-input-row">
            <textarea id="biz-answer-input" placeholder="回答を入力してください…" ${h.loading ? 'disabled' : ''}></textarea>
            <button class="btn navy" id="send-biz-answer" ${h.loading ? 'disabled' : ''}>送信</button>
          </div>
        `}
      </div>
    </div>
  `, { active: false, nav: false });
  const logEl = document.getElementById('chat-log');
  if (logEl) logEl.scrollTop = logEl.scrollHeight;

  const sendBtn = document.getElementById('send-biz-answer');
  if (sendBtn) sendBtn.addEventListener('click', submitBusinessAnswer);
  const goDir = document.getElementById('go-direction2');
  if (goDir) goDir.addEventListener('click', renderDirectionGenerating);
  if (!h.loading && (h.question || h.done || h.history.length)) pushHistory();
}

async function askNextBusinessQuestion() {
  const h = state.newHearing;
  h.loading = true;
  renderNewHearing();
  try {
    const r = await api('/api/media/hearing/next', { body: { mediaId: state.mediaId } });
    h.loading = false;
    if (r.done) {
      h.done = true;
    } else {
      h.question = r.question;
      h.questionNumber = r.questionNumber;
    }
  } catch (e) {
    h.loading = false;
    toast('AI呼び出しに失敗しました。シミュレーションで続行してください。');
  }
  renderNewHearing();
}

async function submitBusinessAnswer() {
  const ta = document.getElementById('biz-answer-input');
  const answer = (ta.value || '').trim();
  if (!answer) { toast('回答を入力してください'); return; }
  const h = state.newHearing;
  h.history.push({ question: h.question, answer });
  h.question = null;
  h.loading = true;
  renderNewHearing();
  try {
    const r = await api('/api/media/hearing/next', { body: { mediaId: state.mediaId, answer } });
    h.loading = false;
    if (r.done) {
      h.done = true;
    } else {
      h.question = r.question;
      h.questionNumber = r.questionNumber;
    }
  } catch (e) {
    h.loading = false;
    h.done = true;
    toast('AI呼び出しに失敗したため、ここでヒアリングを終了します');
  }
  renderNewHearing();
}

// ---------------------------------------------------------------
// STEP 0-3: メディアの方向性・テーマ領域設計【新設・v2】
// ---------------------------------------------------------------
// 方針を渡さずに設計する（新規メディアの流れ用。従来どおり）
function renderDirectionGenerating() { return designDirection(undefined); }

// intent が undefined のときは、前回の方針をそのまま使う（サーバー側）。null のときは、方針なし（実績だけ）で設計する。
async function designDirection(intent) {
  state.screen = 'directionGenerating';
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>AIがテーマ領域を設計しています…${intent && intent.text ? '<br><span style="font-size:11.5px;color:var(--sub);">実績と、今後の方針をふまえて設計します（20〜40秒ほどかかります）</span>' : ''}</div></div>`, { active: false });
  let clusters = [], topCluster = null, mode;
  try {
    ({ clusters, topCluster, mode } = await api('/api/media/direction', { body: intent === undefined ? { mediaId: state.mediaId } : { mediaId: state.mediaId, intent } }));
  } catch (e) {
    if (e.authExpired) return;
    toast(e.message && e.message !== 'NO_SERVER' ? e.message : '方向性の生成に失敗しました');
    if (intent !== undefined) { renderDirectionIntent(); return; }
  }
  state.direction = { clusters, topCluster };
  state.lastMode = mode;
  state.lastIntent = intent && (intent.text || (intent.qa && intent.qa.length)) ? { mode: intent.mode, text: intent.text } : null;
  dirEdit = { idx: null, draft: null, del: null };
  renderDirectionConfirm();
}

// ---------------------------------------------------------------
// 方針の入力：実績だけでなく、ユーザーの「今後の方針」も材料にする（AIが、追加の質問で具体化を手伝う）
// ---------------------------------------------------------------
const INTENT_LABELS = {
  extend: ['今の延長で伸ばす', '実績をもとに、今のテーマを伸ばします（方針の記述は任意）'],
  expand: ['一部を新しい領域に広げる', '今のテーマは続けながら、新しい領域を加えます'],
  pivot: ['大きく方向転換する', '今のテーマを縮小・整理して、新しい領域に移ります'],
};

// 前回の方針（あれば）を読み込んでから、方針の入力を始める
async function startDirectionIntent() {
  let saved = null;
  try {
    const r = await api(`/api/media/direction-state?mediaId=${encodeURIComponent(state.mediaId)}`);
    saved = r.intent;
  } catch (e) { if (e.authExpired) return; }
  if (saved) {
    const qa = saved.qa || [];
    state.dirIntent = { mode: saved.mode, text: saved.text || '', stage: qa.length ? 'questions' : 'input', questions: qa.map((x) => ({ question: x.question, hint: '' })), answers: qa.map((x) => x.answer) };
  } else {
    state.dirIntent = { mode: 'extend', text: '', stage: 'input', questions: [], answers: [] };
  }
  renderDirectionIntent();
}

// 今後の方針をもとに、AIの追加質問と回答の候補を作る
async function askDirectionQuestions() {
  const it = state.dirIntent;
  const text = (it.text || '').trim();
  if (!text) return;
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>AIが、追加の質問と回答の候補を考えています…</div></div>`, { active: false });
  try {
    const r = await api('/api/media/direction/questions', { body: { mediaId: state.mediaId, mode: it.mode, text } });
    it.questions = r.questions;
    it.answers = r.questions.map(() => '');
    it.basis = r.basis || null;
    it.stage = 'questions';
    renderDirectionIntent();
  } catch (e) {
    if (e.authExpired) return;
    it.stage = 'input';
    renderDirectionIntent();
    const el = document.getElementById('di-error');
    if (el) el.textContent = '質問を作成できませんでした。「質問なしで設計する」を選ぶか、もう一度お試しください';
  }
}

function currentIntent(withQa) {
  const it = state.dirIntent;
  const qa = withQa ? it.questions.map((q, i) => ({ question: q.question, answer: (it.answers[i] || '').trim() })).filter((x) => x.answer) : [];
  return { mode: it.mode, text: (it.text || '').trim(), qa };
}

function renderDirectionIntent() {
  state.screen = 'directionIntent';
  const it = state.dirIntent;

  if (it.stage === 'questions') {
    const basis = it.basis || { articles: 0, queries: 0 };
    const hasSuggestions = it.questions.some((q) => (q.suggestions || []).length);
    const basisText = [basis.articles ? `既存記事${basis.articles}件` : '', basis.queries ? `Search Consoleの検索語${basis.queries}件` : ''].filter(Boolean).join('と、');
    const basisNote = hasSuggestions
      ? `回答の候補は、${basisText || '登録されている情報'}をもとに、AIが作りました。合うものを押すと回答欄に入ります（もう一度押すと外れます）。内容は、自由に書き直せます。`
      : '回答の候補は、まだありません。記事の取り込みやSearch Consoleの連携をすると、候補を作れるようになります。下の「質問と候補を作り直す」も使えます。';
    const picks = (q, i) => (q.suggestions || []).map((x, j) => {
      const on = (it.answers[i] || '').includes(x.text);
      return `<button type="button" class="btn small ${on ? 'navy' : 'outline'}" data-sug="${i}:${j}" style="display:block;width:100%;text-align:left;white-space:normal;margin-top:6px;">${on ? '✓ ' : '＋ '}${esc(x.text)}${x.basis ? `<span style="display:block;font-size:11px;font-weight:400;opacity:.75;">根拠：${esc(x.basis)}</span>` : ''}</button>`;
    }).join('');
    const qs = it.questions.map((q, i) => `
      <div class="card">
        <label for="dq-${i}" style="display:block;font-weight:700;font-size:14px;margin-bottom:6px;">Q${i + 1}. ${esc(q.question)}</label>
        <textarea id="dq-${i}" data-q="${i}" rows="2" maxlength="600" placeholder="${esc(q.hint ? `例：${q.hint.replace(/^例[：:]\s*/, '')}` : '')}" style="width:100%;font-family:inherit;font-size:13.5px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;box-sizing:border-box;">${esc(it.answers[i] || '')}</textarea>
        <div data-sug-list="${i}">${picks(q, i)}</div>
      </div>`).join('');
    shell(`
      <div class="wrap">
        <div class="screen-head">
          <div class="eyebrow">STEP 0-3 ・ メディアの方向性</div>
          <h1>もう少し、具体的に教えてください</h1>
          <p>書いていただいた方針をもとに、AIが質問を作りました。答えられる範囲で、答えてください（空欄でもかまいません）。具体的に答えるほど、方向性の案が、方針に近づきます。</p>
        </div>
        <div class="card">
          <div style="font-size:11.5px;color:var(--sub);margin-bottom:4px;">今後の方針（${esc(INTENT_LABELS[it.mode][0])}）</div>
          <div style="font-size:14px;line-height:1.7;">${esc(it.text)}</div>
          <div class="btn-row"><button class="btn ghost small" id="di-back">← 方針を書き直す</button><button class="btn ghost small" id="di-again">質問と候補を作り直す</button></div>
        </div>
        <div style="font-size:12px;color:var(--sub);margin:0 0 8px;">${basisNote}</div>
        ${qs}
        <div class="btn-row">
          <button class="btn gold" id="di-design">この内容で、方向性を設計する →</button>
          <button class="btn ghost" id="di-skip">質問に答えずに設計する</button>
        </div>
      </div>
    `, { active: false });
    app.querySelectorAll('[data-q]').forEach((ta) => ta.addEventListener('input', () => { it.answers[Number(ta.dataset.q)] = ta.value; }));
    app.querySelectorAll('[data-sug]').forEach((btn) => btn.addEventListener('click', () => {
      const [i, j] = btn.dataset.sug.split(':').map(Number);
      const text = it.questions[i].suggestions[j].text;
      const cur = it.answers[i] || '';
      const next = cur.includes(text) ? cur.replace(text, '').replace(/\n{2,}/g, '\n').trim() : [cur.trim(), text].filter(Boolean).join('\n');
      if (next.length > 600) { toast('回答欄の文字数の上限（600字）を超えるため、追加できません'); return; }
      it.answers[i] = next;
      const y = window.scrollY;
      replaceNextHistory = true; // 候補を選ぶたびに、「戻る」の履歴を増やさない
      renderDirectionIntent();
      replaceNextHistory = false;
      window.scrollTo(0, y);
    }));
    document.getElementById('di-again').addEventListener('click', () => askDirectionQuestions());
    document.getElementById('di-back').addEventListener('click', () => { it.stage = 'input'; renderDirectionIntent(); });
    document.getElementById('di-design').addEventListener('click', () => designDirection(currentIntent(true)));
    document.getElementById('di-skip').addEventListener('click', () => designDirection(currentIntent(false)));
    pushHistory();
    return;
  }

  const opts = Object.entries(INTENT_LABELS).map(([k, [name, desc]]) => `
    <label style="display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border:1px solid var(--line);border-radius:10px;margin-bottom:8px;cursor:pointer;">
      <input type="radio" name="di-mode" value="${k}" ${it.mode === k ? 'checked' : ''} style="margin-top:3px;">
      <span><b style="font-size:14px;">${esc(name)}</b><br><span style="font-size:12.5px;color:var(--sub);">${esc(desc)}</span></span>
    </label>`).join('');
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 0-3 ・ メディアの方向性</div>
        <h1>このメディアを、これからどうしていきたいですか？</h1>
        <p>これまでの実績（サイトの記事・Search Console）に加えて、今後の方針もふまえて、方向性を設計します。方針を書いた場合は、<b>実績より方針を優先</b>します。</p>
      </div>
      <div class="card">${opts}</div>
      <div class="card">
        <label for="di-text" style="display:block;font-size:12.5px;font-weight:700;color:var(--sub);margin-bottom:4px;">今後の方針（自由に書いてください）</label>
        <textarea id="di-text" rows="4" maxlength="1000" placeholder="例：今後は、AI検索に引用され、おすすめされるサイトにするためのテーマに移したい。" style="width:100%;font-family:inherit;font-size:14px;padding:9px 11px;border:1px solid var(--line);border-radius:8px;box-sizing:border-box;">${esc(it.text)}</textarea>
        <div style="font-size:11.5px;color:var(--sub);margin-top:6px;">短くてかまいません。書いたあとに、AIが、足りない点を、3つほど質問します。新しい領域（実績がまだない領域）は、方針にもとづく「仮説」として、案に出ます。</div>
      </div>
      ${state.aiEnabled ? '' : '<div class="missing-box"><div class="h">シミュレーションモードです</div>AIにつながっていないため、質問は定型の3問になり、書いた方針は、設計結果には反映されません（AIに接続した環境で反映されます）。</div>'}
      <div class="btn-row">
        <button class="btn gold" id="di-ask">AIに追加質問してもらう →</button>
        <button class="btn ghost" id="di-go"></button>
        <button class="btn ghost" id="di-prev">← 戻る</button>
      </div>
      <div id="di-error" style="color:var(--danger);font-size:12.5px;margin-top:8px;"></div>
    </div>
  `, { active: false });
  const ta = document.getElementById('di-text');
  const ask = document.getElementById('di-ask');
  const go = document.getElementById('di-go');
  const refresh = () => {
    const hasText = !!(it.text || '').trim();
    const plain = it.mode === 'extend' && !hasText; // 方針なし＝実績だけで設計（従来どおり）
    ask.style.display = plain ? 'none' : '';
    ask.disabled = !hasText;
    go.textContent = plain ? '実績だけで、方向性を設計する →' : '質問なしで設計する';
    go.disabled = !plain && !hasText;
  };
  ta.addEventListener('input', () => { it.text = ta.value; refresh(); });
  app.querySelectorAll('input[name="di-mode"]').forEach((r) => r.addEventListener('change', () => { it.mode = r.value; refresh(); }));
  refresh();
  go.addEventListener('click', () => designDirection(currentIntent(false)));
  ask.addEventListener('click', () => askDirectionQuestions());
  document.getElementById('di-prev').addEventListener('click', () => (state.existingAnalysis ? renderExistingAnalysisResult() : renderDirectionSummary()));
  pushHistory();
}

// ---------------------------------------------------------------
// テーマ領域の表示と、手直し（追加・削除・名前や優先度の変更）
// ---------------------------------------------------------------
let dirEdit = { idx: null, draft: null, del: null }; // idx: 編集中の番号 | 'new' | null

function clusterCardHtml(c, i, { editable = false } = {}) {
  if (editable && dirEdit.idx === i) return clusterFormHtml(dirEdit.draft);
  const chgCls = c.change === '新規' ? 'blue' : c.change === '縮小' ? 'grey' : 'ok';
  const basisText = { '実績': '実績にもとづく', '方針': '方針にもとづく', '両方': '実績＋方針', '手動': '手動で追加・変更' }[c.basis] || '';
  return `
    <div class="card">
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <span class="pill ${c.priority === '高' ? 'danger' : c.priority === '中' ? 'gold' : 'grey'}">優先度：${esc(c.priority)}</span>
        <span class="pill ${c.coverage === '十分' ? 'ok' : c.coverage === '一部' ? 'gold' : 'grey'}">カバレッジ：${esc(c.coverage)}</span>
        ${c.change ? `<span class="pill ${chgCls}">${esc(c.change)}</span>` : ''}
        ${c.hypothesis ? '<span class="pill gold">実績なし（方針にもとづく仮説）</span>' : ''}
        ${basisText ? `<span style="font-size:11px;color:var(--sub);">${esc(basisText)}</span>` : ''}
      </div>
      <h3>${esc(c.name)}</h3>
      <div style="font-size:12.5px;color:var(--sub);">${esc(c.reason)}</div>
      ${c.existingAdvice ? `<div style="font-size:12.5px;margin-top:6px;"><b>既存記事について：</b>${esc(c.existingAdvice)}</div>` : ''}
      ${editable ? (dirEdit.del === i
        ? '<div class="btn-row"><span style="font-size:12.5px;color:var(--danger);align-self:center;">このテーマ領域を削除します。</span><button class="btn danger-outline small" data-cl-delyes="' + i + '">削除する</button><button class="btn ghost small" data-cl-delno="1">やめる</button></div>'
        : `<div class="btn-row"><button class="btn ghost small" data-cl-edit="${i}">編集</button><button class="btn ghost small" data-cl-del="${i}">削除</button></div>`) : ''}
    </div>`;
}

function clusterFormHtml(d) {
  const sel = (id, list, cur) => `<select id="${id}" style="font-family:inherit;font-size:13.5px;padding:6px 8px;border:1px solid var(--line);border-radius:8px;">${list.map((v) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${v}</option>`).join('')}</select>`;
  return `
    <div class="card" style="border-color:var(--navy);">
      <div style="font-size:12px;font-weight:700;color:var(--sub);margin-bottom:6px;">${dirEdit.idx === 'new' ? 'テーマ領域を追加' : 'テーマ領域を編集'}</div>
      <input id="cl-name" type="text" maxlength="60" placeholder="テーマ領域の名前（例：AI検索に引用されるための基礎）" value="${esc(d.name)}" style="width:100%;font-family:inherit;font-size:14px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;box-sizing:border-box;margin-bottom:8px;">
      <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:8px;font-size:12.5px;color:var(--sub);">
        <label>優先度 ${sel('cl-priority', ['高', '中', '低'], d.priority)}</label>
        <label>カバレッジ ${sel('cl-coverage', ['未着手', '一部', '十分'], d.coverage)}</label>
        <label>区分 ${sel('cl-change', ['継続', '縮小', '新規'], d.change || '継続')}</label>
      </div>
      <textarea id="cl-reason" rows="2" maxlength="400" placeholder="理由・メモ（任意）" style="width:100%;font-family:inherit;font-size:13px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;box-sizing:border-box;">${esc(d.reason)}</textarea>
      <div id="cl-error" style="color:var(--danger);font-size:12.5px;margin-top:4px;"></div>
      <div class="btn-row"><button class="btn navy small" id="cl-save">保存</button><button class="btn ghost small" id="cl-cancel">キャンセル</button></div>
    </div>`;
}

async function persistClusters(clusters) {
  const r = await api('/api/media/direction/save', { body: { mediaId: state.mediaId, clusters } });
  state.direction = { clusters: r.clusters, topCluster: r.topCluster };
}

// 手直しのボタンを動かす。redraw は、その画面を描き直す関数（履歴は増やさず、上書きする）
function bindClusterEditing(redraw) {
  const go = () => { replaceNextHistory = true; redraw(); };
  const list = () => (state.direction && state.direction.clusters ? [...state.direction.clusters] : []);
  app.querySelectorAll('[data-cl-edit]').forEach((b) => b.addEventListener('click', () => {
    const i = Number(b.dataset.clEdit);
    dirEdit = { idx: i, draft: { ...list()[i] }, del: null };
    go();
  }));
  app.querySelectorAll('[data-cl-del]').forEach((b) => b.addEventListener('click', () => { dirEdit = { idx: null, draft: null, del: Number(b.dataset.clDel) }; go(); }));
  app.querySelectorAll('[data-cl-delno]').forEach((b) => b.addEventListener('click', () => { dirEdit = { idx: null, draft: null, del: null }; go(); }));
  app.querySelectorAll('[data-cl-delyes]').forEach((b) => b.addEventListener('click', async () => {
    const next = list().filter((_, i) => i !== Number(b.dataset.clDelyes));
    if (!next.length) { toast('テーマ領域は、1つ以上必要です'); return; }
    try { await persistClusters(next); } catch (e) { if (!e.authExpired) toast(e.message); return; }
    dirEdit = { idx: null, draft: null, del: null };
    go();
    toast('テーマ領域を削除しました');
  }));
  const add = document.getElementById('cl-add');
  if (add) add.addEventListener('click', () => {
    dirEdit = { idx: 'new', draft: { name: '', priority: '中', coverage: '未着手', change: '新規', basis: '手動', hypothesis: true, reason: '', existingAdvice: '' }, del: null };
    go();
  });
  const cancel = document.getElementById('cl-cancel');
  if (cancel) cancel.addEventListener('click', () => { dirEdit = { idx: null, draft: null, del: null }; go(); });
  const saveBtn = document.getElementById('cl-save');
  if (saveBtn) saveBtn.addEventListener('click', async () => {
    const name = document.getElementById('cl-name').value.trim();
    if (!name) { document.getElementById('cl-error').textContent = 'テーマ領域の名前を入力してください'; return; }
    const d = {
      ...dirEdit.draft, name,
      priority: document.getElementById('cl-priority').value,
      coverage: document.getElementById('cl-coverage').value,
      change: document.getElementById('cl-change').value,
      reason: document.getElementById('cl-reason').value.trim(),
    };
    if (dirEdit.idx !== 'new' && dirEdit.draft.basis && dirEdit.draft.basis !== '手動') d.basis = '両方'; // 手を加えた領域は、AIの案＋手直し
    const next = list();
    if (dirEdit.idx === 'new') next.push(d); else next[dirEdit.idx] = d;
    try { await persistClusters(next); } catch (e) { if (!e.authExpired) document.getElementById('cl-error').textContent = e.message; return; }
    dirEdit = { idx: null, draft: null, del: null };
    go();
    toast('保存しました');
  });
}

function renderDirectionConfirm() {
  state.screen = 'directionConfirm';
  const clusters = state.direction?.clusters || [];
  const rows = clusters.map((c, i) => clusterCardHtml(c, i, { editable: true })).join('');
  const li = state.lastIntent;

  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 0-3 ・ メディアの方向性</div>
        <h1>メディアの方向性・テーマ領域を確認する</h1>
        <p>扱うべきテーマ領域とその優先度です。内容を確認し、必要なら、編集・削除・追加で調整したうえで進めてください（3.4）。</p>
      </div>
      ${li && li.text ? `<div class="card" style="background:var(--ext-bg);"><div style="font-size:11.5px;color:var(--sub);margin-bottom:3px;">今回の設計に使った、今後の方針（${esc(INTENT_LABELS[li.mode][0])}）</div><div style="font-size:13.5px;line-height:1.7;">${esc(li.text)}</div></div>` : ''}
      ${rows}
      ${dirEdit.idx === 'new' ? clusterFormHtml(dirEdit.draft) : '<div class="btn-row"><button class="btn outline small" id="cl-add">＋ テーマ領域を追加</button></div>'}
      <div style="font-size:11px;color:var(--sub);margin:10px 0;">未定：業種別テーマ体系をゼロ生成するか雛形を用意するか</div>
      <div class="btn-row"><button class="btn gold" id="confirm-direction">この方向性で進める →</button>${state.mediaState === 'existing' ? '<button class="btn ghost" id="redo-intent">← 方針を入力し直す</button>' : ''}</div>
    </div>
  `, { active: false });
  document.getElementById('confirm-direction').addEventListener('click', confirmDirection);
  const redo = document.getElementById('redo-intent');
  if (redo) redo.addEventListener('click', startDirectionIntent);
  bindClusterEditing(renderDirectionConfirm);
  pushHistory();
}

async function confirmDirection() {
  try {
    await api('/api/media/confirm-direction', { body: { mediaId: state.mediaId } });
  } catch (e) { /* デモでは失敗しても先に進める */ }
  renderDashboard();
}

let dirCtx = { regList: null, dirState: null };

async function renderDirectionSummary({ reload = true } = {}) {
  state.screen = 'direction';
  // ローカル版：方向性は、登録済みメディアごとにサーバーに保存されている。対象のメディアを決めて、取得する。
  if (reload) {
    dirEdit = { idx: null, draft: null, del: null };
    dirCtx = { regList: null, dirState: null };
    if (state.accountsEnabled && state.user) {
      shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>メディアの方向性を読み込んでいます…</div></div>`, { active: false });
      try {
        const { media } = await api('/api/registered-media');
        dirCtx.regList = media;
        const cur = media.find((x) => x.id === (state.registeredMedia && state.registeredMedia.id)) || media[0];
        if (cur) {
          await ensureWorkspace(cur);
          dirCtx.dirState = await api(`/api/media/direction-state?mediaId=${encodeURIComponent(state.mediaId)}`);
          state.direction = dirCtx.dirState.clusters ? { clusters: dirCtx.dirState.clusters, topCluster: dirCtx.dirState.topCluster } : null;
        }
      } catch (e) { if (e.authExpired) return; dirCtx.regList = dirCtx.regList || []; }
    }
  }
  const { regList, dirState } = dirCtx;
  const clusters = state.direction?.clusters || [];
  const canEdit = !!state.mediaId && clusters.length > 0;
  const mediaPickHtml = regList && regList.length ? `
      <div class="card">
        <label for="dir-media" style="display:block;font-size:12.5px;font-weight:700;color:var(--sub);margin-bottom:4px;">対象のメディア</label>
        <select id="dir-media" style="font-family:inherit;font-size:14px;padding:7px 10px;border:1px solid var(--line);border-radius:8px;max-width:100%;">
          ${regList.map((x) => `<option value="${esc(x.id)}" ${state.registeredMedia && x.id === state.registeredMedia.id ? 'selected' : ''}>${esc(x.name)}（${esc(x.siteUrl)}）</option>`).join('')}
        </select>
      </div>` : '';
  const emptyHtml = `
      <div class="card">
        <h3 style="margin:0 0 6px;">まだメディアの方向性が設計されていません</h3>
        <p style="font-size:13px;color:var(--sub);margin:0 0 10px;">方向性は、既存メディアの分析結果と、あなたの今後の方針をもとに、AIが設計します。次の順で進めてください。</p>
        <ol style="font-size:13px;line-height:1.9;margin:0 0 12px;padding-left:20px;">
          <li>上のメニューの「ホーム」から、「既存メディアを分析する」を選ぶ</li>
          <li>登録済みのメディアを選び、サイトの分析を実行する（GSCは、つないでおくと分析に使われます）</li>
          <li>分析結果の画面で、「メディアの方向性を見る」を押す</li>
          <li>今後の方針（これからどうしたいか）を書き、AIの追加質問に答える</li>
          <li>設計された案を確認して、「この方向性で進める」を押す</li>
        </ol>
        <div class="btn-row">
          ${dirState && dirState.hasAnalysis ? '<button class="btn gold" id="dir-design">分析結果をもとに、方向性を設計する →</button>' : ''}
          <button class="btn ${dirState && dirState.hasAnalysis ? 'outline' : 'navy'}" id="dir-go-home">ホーム（既存メディアを分析する）へ →</button>
        </div>
      </div>`;
  const it = dirState && dirState.intent;
  const intentHtml = clusters.length && it && (it.text || (it.qa || []).length) ? `
      <div class="card" style="background:var(--ext-bg);">
        <div style="font-size:11.5px;color:var(--sub);margin-bottom:3px;">今後の方針（${esc(INTENT_LABELS[it.mode] ? INTENT_LABELS[it.mode][0] : '')}）</div>
        <div style="font-size:13.5px;line-height:1.7;">${esc(it.text || '')}</div>
        ${(it.qa || []).map((x) => `<div style="font-size:12px;color:var(--sub);margin-top:6px;">Q：${esc(x.question)}<br><span style="color:var(--fg,#222);">A：${esc(x.answer)}</span></div>`).join('')}
      </div>` : '';
  const rows = clusters.length ? clusters.map((c, i) => clusterCardHtml(c, i, { editable: canEdit })).join('') : emptyHtml;

  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">メディアの方向性</div>
        <h1>テーマ領域と優先度</h1>
        <p>「今、作るべき記事テーマ」は、このテーマ領域の設計結果を踏まえて提示されます（3.4）。</p>
      </div>
      ${mediaPickHtml}
      ${intentHtml}
      ${rows}
      ${canEdit && dirEdit.idx === 'new' ? clusterFormHtml(dirEdit.draft) : ''}
      ${canEdit && dirEdit.idx !== 'new' ? `<div class="btn-row"><button class="btn outline small" id="cl-add">＋ テーマ領域を追加</button>${dirState && dirState.hasAnalysis ? '<button class="btn gold small" id="dir-design">方針を変えて、設計し直す →</button>' : ''}</div>` : ''}
    </div>
  `, { active: false });
  const sel = document.getElementById('dir-media');
  if (sel) sel.addEventListener('change', () => {
    state.registeredMedia = regList.find((x) => x.id === sel.value) || state.registeredMedia;
    renderDirectionSummary();
  });
  const design = document.getElementById('dir-design');
  if (design) design.addEventListener('click', () => startDirectionIntent());
  const goHome = document.getElementById('dir-go-home');
  if (goHome) goHome.addEventListener('click', renderMediaState);
  bindClusterEditing(() => renderDirectionSummary({ reload: false }));
  pushHistory();
}

// ---------------------------------------------------------------
// 設定画面【新設】：Google Search Console と WordPress の連携状況の確認・変更をここで一元管理する
// ---------------------------------------------------------------
async function renderSettings() {
  state.screen = 'settings';
  const connected = !!state.wordpressConnected;

  // ローカル版：GSCのサイトとWordPressの接続は、登録済みメディアごとに保存されている。
  // 対象のメディアを決めてから接続状況を取得する（決めないと、接続済みでも「未接続」と表示されてしまう）。
  let regList = null;
  if (state.accountsEnabled && state.user) {
    shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>連携の状況を確認しています…</div></div>`, { active: false });
    try {
      ({ media: regList } = await api('/api/registered-media'));
      const cur = regList.find((x) => x.id === (state.registeredMedia && state.registeredMedia.id)) || regList[0];
      if (cur) await ensureWorkspace(cur);
    } catch (e) { if (e.authExpired) return; regList = regList || []; }
  }
  const hasMedia = !!state.mediaId && !(regList && !regList.length);
  const mediaPickHtml = regList ? (regList.length ? `
      <div class="card">
        <label for="set-media" style="display:block;font-size:12.5px;font-weight:700;color:var(--sub);margin-bottom:4px;">対象のメディア</label>
        <select id="set-media" style="font-family:inherit;font-size:14px;padding:7px 10px;border:1px solid var(--line);border-radius:8px;max-width:100%;">
          ${regList.map((x) => `<option value="${esc(x.id)}" ${state.registeredMedia && x.id === state.registeredMedia.id ? 'selected' : ''}>${esc(x.name)}（${esc(x.siteUrl)}）</option>`).join('')}
        </select>
        <div style="font-size:11.5px;color:var(--sub);margin-top:6px;">Google Search Consoleのアカウント連携は、アカウント全体で共通です。分析するサイトの選択と、WordPressの接続は、メディアごとに保存されます。</div>
      </div>` : `
      <div class="missing-box">
        <div class="h">登録済みのメディアがありません</div>「ホーム」から「既存メディアを分析する」を選んで、メディアを登録すると、ここで接続状況を確認できます。
      </div>`) : '';

  // Google Search Console の現在の連携状況（実連携はサーバーに保持されているので、その都度取得する）
  let gscStatus = { connected: false };
  if (hasMedia) {
    try { gscStatus = await api('/api/gsc/status', { body: { mediaId: state.mediaId } }); } catch (e) { /* 取得できなければ未接続として表示 */ }
  }
  const gscDemo = !gscStatus.connected && !!state.gscDemo;

  // WordPressの現在の接続状況（実接続はサーバーに保持されているので、その都度取得する）
  let wpStatus = { connected: false };
  if (hasMedia) {
    try { wpStatus = await api('/api/wordpress/status', { body: { mediaId: state.mediaId } }); } catch (e) { /* 取得できなければ未接続として表示 */ }
  }
  const wpDemo = !wpStatus.connected && connected && !state.wordpressReal;

  let kw = { configured: false };
  try { kw = await api('/api/keywords/status'); } catch (e) { if (e.authExpired) return; }

  const gscBody = gscStatus.connected ? `
        <div class="info-box">
          <div class="h">接続中（実際のGoogleと連携）</div>
          アカウント：${esc(gscStatus.account || '不明')}<br>
          分析対象のサイト：${gscStatus.siteUrl ? esc(gscStatus.siteUrl) : '未選択（「サイトを切り替える」から選んでください）'}
        </div>
        <div class="btn-row">
          <button class="btn navy" id="gsc-change-site">サイトを切り替える</button>
          <button class="btn outline" id="gsc-real-connect">連携し直す</button>
          <button class="btn ghost" id="gsc-settings-disconnect">連携を解除する</button>
        </div>` : gscDemo ? `
        <div class="info-box">
          <div class="h">デモ連携（実際のGoogleには接続していません）</div>
          分析結果に出るGSCの検索クエリは、デモ用の固定値です。
        </div>
        <div class="btn-row">
          <button class="btn navy" id="gsc-real-connect">実際のGSCと連携する →</button>
          <button class="btn ghost" id="gsc-demo-off">デモ連携を解除する</button>
        </div>` : hasMedia ? `
        <div class="missing-box">
          <div class="h">未接続</div>まだGoogle Search Consoleと連携していません。連携すると、検索クエリ・掲載順位などの実績を分析に使えます。
        </div>
        <div class="btn-row"><button class="btn navy" id="gsc-real-connect">GSCと連携する →</button></div>` : `
        <div class="missing-box">
          <div class="h">未接続</div>GSCとの連携は、「既存メディアを分析する」の流れから始められます。
        </div>`;

  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">設定</div>
        <h1>連携の設定</h1>
        <p>Google Search Console と WordPress の接続状況を確認し、変更できます。</p>
      </div>
      ${mediaPickHtml}
      <div class="card">
        <h3 style="margin:0 0 4px;">Google Search Console</h3>
        <p style="font-size:12.5px;color:var(--sub);margin:0 0 10px;">既存メディアの分析で、検索クエリ・掲載順位・ページ別の実績を取得するために使います（読み取り専用）。</p>
        ${gscBody}
      </div>
      ${ga4CardHtml()}
      <div class="card">
        <h3 style="margin:0 0 4px;">WordPress</h3>
        <p style="font-size:12.5px;color:var(--sub);margin:0 0 10px;">接続すると、生成した記事を、WordPressに「下書き」として投稿できるようになります（3.17）。公開はWordPress側で行います。</p>
        ${wpStatus.connected ? `
          <div class="info-box">
            <div class="h">接続中（実際のWordPressと連携）</div>
            サイト：${esc(wpStatus.siteName || '')} ${esc(wpStatus.siteUrl)}<br>
            ユーザー：${esc(wpStatus.userName || '')}<br>
            接続方式：${wpStatus.method === 'xmlrpc' ? 'ログイン用パスワード（XML-RPC）' : 'アプリケーションパスワード'}<br>
            投稿の種類：下書きのみ${wpStatus.canUpload ? '（画像のアップロード可）' : '（このユーザーは画像をアップロードできません）'}
          </div>
          ${wpStatus.isAdmin ? '<div class="missing-box" style="margin-top:8px;"><div class="h">管理者権限のユーザーで接続しています</div>安全のため、このアプリ専用の、権限が「投稿者」のユーザーでの接続をおすすめします。</div>' : ''}
          <div class="btn-row">
            <button class="btn outline" id="wp-connect-settings">接続し直す</button>
            <button class="btn ghost" id="wp-disconnect">接続を解除する</button>
          </div>
        ` : wpDemo ? `
          <div class="info-box">
            <div class="h">デモ接続（実際のWordPressには接続していません）</div>${esc(state.wordpressSiteUrl || '')}<br>記事の公開は、アプリ内の疑似ページになります。
          </div>
          <div class="btn-row">
            <button class="btn navy" id="wp-connect-settings">実際のWordPressと接続する →</button>
            <button class="btn ghost" id="wp-disconnect">デモ接続を解除する</button>
          </div>
        ` : hasMedia ? `
          <div class="missing-box">
            <div class="h">未接続</div>まだWordPressと接続していません。記事を投稿する際に接続を求められますが、ここから先に接続しておくこともできます。
          </div>
          <div class="btn-row"><button class="btn navy" id="wp-connect-settings">WordPressと接続する →</button></div>
        ` : `
          <div class="missing-box">
            <div class="h">未接続</div>WordPressとの接続は、「既存メディアを分析する」または「新しくメディアを構築する」の流れの中から始められます。
          </div>
        `}
      </div>
      <div class="card">
        <h3 style="margin:0 0 4px;">検索ボリュームの取得</h3>
        <p style="font-size:12.5px;color:var(--sub);margin:0 0 10px;">記事テーマの対策キーワードを選ぶときに、月間の検索ボリュームを測り、多い語を優先します。</p>
        ${kw.configured
          ? `<div class="info-box"><div class="h">設定済み（${esc(kw.label)}）</div>テーマの提案と一緒に、検索ボリュームを取得します。</div>`
          : '<div class="missing-box"><div class="h">未設定</div>検索ボリュームを取得するAPIが、まだ設定されていません。それまでは、AIの推測値を表示し、キーワードは候補から手で選べます。APIを決めたら、サーバーの設定（環境変数）で有効にします。</div>'}
      </div>
    </div>
  `, { active: false });

  bindGa4Card();
  const mediaSel = document.getElementById('set-media');
  if (mediaSel) mediaSel.addEventListener('change', () => {
    state.registeredMedia = regList.find((x) => x.id === mediaSel.value) || state.registeredMedia;
    renderSettings();
  });
  const gscConnectBtn = document.getElementById('gsc-real-connect');
  if (gscConnectBtn) gscConnectBtn.addEventListener('click', () => { state.gscContext = 'settings'; state.gscReconnect = !!gscStatus.connected; renderGscConnect(); });
  const gscChange = document.getElementById('gsc-change-site');
  if (gscChange) gscChange.addEventListener('click', () => { state.gscContext = 'settings'; renderGscSites(); });
  const gscOff = document.getElementById('gsc-settings-disconnect');
  if (gscOff) gscOff.addEventListener('click', async () => {
    await api('/api/gsc/disconnect', { body: { mediaId: state.mediaId } });
    state.gscConnected = false;
    state.gscDemo = false;
    renderSettings();
  });
  const gscDemoOff = document.getElementById('gsc-demo-off');
  if (gscDemoOff) gscDemoOff.addEventListener('click', () => { state.gscConnected = false; state.gscDemo = false; renderSettings(); });

  const connectBtn = document.getElementById('wp-connect-settings');
  if (connectBtn) connectBtn.addEventListener('click', () => { state.wpConnectContext = 'settings'; renderWordpressConnect(); });
  const disconnectBtn = document.getElementById('wp-disconnect');
  if (disconnectBtn) disconnectBtn.addEventListener('click', async () => {
    if (wpStatus.connected) await api('/api/wordpress/disconnect', { body: { mediaId: state.mediaId } });
    state.wordpressConnected = false;
    state.wordpressReal = false;
    renderSettings();
  });
  pushHistory();
}

// ---------------------------------------------------------------
// STEP 1: ダッシュボード
// ---------------------------------------------------------------
async function renderDashboard() {
  state.screen = 'dashboard';
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>${state.mediaId && state.aiEnabled ? 'AIが、方向性と事業情報から「今、作るべき記事テーマ」を考えています…（10〜20秒ほどかかります）' : '読み込み中…'}</div></div>`, { active: false });
  let themes, aiEnabled, aiLabel, aiImageLabel, direction, themesMode, keywordVolume, volumeError;
  try {
    const q = state.mediaId ? `?mediaId=${encodeURIComponent(state.mediaId)}` : '';
    ({ themes, aiEnabled, aiLabel, aiImageLabel, direction, themesMode, keywordVolume, volumeError } = await api(`/api/themes${q}`));
  } catch (err) {
    showFatalError(err);
    return;
  }
  state.themes = themes;
  state.themesMode = themesMode;
  state.keywordVolume = keywordVolume || null;
  state.aiEnabled = aiEnabled;
  if (aiLabel) state.aiLabel = aiLabel;
  if (aiImageLabel) state.aiImageLabel = aiImageLabel;
  if (direction) state.direction = direction;

  const directionBanner = state.direction && state.direction.topCluster ? `
    <div class="direction-box">
      <div class="h">メディアの方向性を踏まえた提案（3.4）</div>
      最優先テーマ領域「${esc(state.direction.topCluster.name)}」（優先度：${esc(state.direction.topCluster.priority)}／カバレッジ：${esc(state.direction.topCluster.coverage)}）を中心に、次の記事テーマを提示しています。
      <a href="#" id="view-direction">方向性の一覧を見る →</a>
    </div>` : '';

  const cards = themes.map((t, i) => `
    <div class="card ${i === 0 ? 'primary' : ''} clickable" data-theme="${t.id}">
      <span class="pill ${t.priority === '高' ? 'gold' : 'grey'}">優先度：${esc(t.priority)}</span>
      ${i === 0 ? '<span class="pill ok" style="margin-left:6px;">主役</span>' : ''}
      <h3>${esc(t.title)}</h3>
      <div class="field-grid">
        <div class="k">想定キーワード</div><div class="v">${esc(t.keyword)}</div>
        ${volumeRowHtml(t)}
      </div>
      <ul class="reason-list">${t.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
      <div class="btn-row"><button class="btn gold small" data-theme-go="${t.id}">このテーマを見る →</button></div>
    </div>`).join('');

  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 1 ・ ダッシュボード</div>
        <h1>今、作るべき記事テーマ</h1>
        <p>検索需要・競合状況・自社の一次情報をもとに、次に作るべき記事テーマを優先順位付きで提示します。</p>
      </div>
      ${directionBanner}
      ${state.themes.some((t) => t.estimated) ? `<div class="info-box"><div class="h">この提案について</div>テーマはAI（${esc(state.aiLabel)}）が、方向性・事業情報・事業ヒアリングの回答から生成しました。${state.keywordVolume && state.keywordVolume.configured ? '検索ボリュームは、連携した外部データの値です。競合状況はAIの推測です。' : '検索ボリューム・競合状況はAIの推測値です（検索ボリュームのAPIは未設定です。「設定」画面で状況を確認できます）。'}</div>` : ''}
      ${volumeError ? `<div class="missing-box"><div class="h">検索ボリュームを取得できませんでした</div>${esc(volumeError)}（AIの推測値を表示しています）</div>` : ''}
      ${cards}
      ${state.direction ? '<div class="btn-row"><button class="btn ghost" id="dash-back">← 方向性を見直す</button></div>' : ''}
    </div>
  `, { active: false });

  const dashBack = document.getElementById('dash-back');
  if (dashBack) dashBack.addEventListener('click', () => renderDirectionSummary());
  const viewDir = document.getElementById('view-direction');
  if (viewDir) viewDir.addEventListener('click', (e) => { e.preventDefault(); renderDirectionSummary(); });

  app.querySelectorAll('[data-theme-go]').forEach((btn) => {
    btn.addEventListener('click', () => selectTheme(btn.dataset.themeGo));
  });
  app.querySelectorAll('[data-theme]').forEach((c) => {
    c.addEventListener('click', (e) => { if (!e.target.closest('button')) selectTheme(c.dataset.theme); });
  });
  pushHistory();
}

// 検索ボリュームの表示：APIの値があればそれを、なければAIの推測を出す
function volumeRowHtml(t) {
  if (typeof t.searchVolume === 'number') return `<div class="k">検索ボリューム</div><div class="v">月間 ${t.searchVolume.toLocaleString('ja-JP')} <span class="pill ok">実データ</span></div>`;
  return t.volumeEstimate ? `<div class="k">検索ボリューム</div><div class="v">${esc(t.volumeEstimate)} <span class="pill grey">AI推測</span></div>` : '';
}

// 対策キーワードの候補（テーマ詳細で選ぶ）
function keywordPickHtml(t) {
  const list = t.keywords || [];
  if (list.length < 2) return '';
  const rows = list.map((k, i) => `
    <label style="display:flex;gap:8px;align-items:center;padding:6px 0;border-top:1px solid var(--line);font-size:13px;cursor:pointer;">
      <input type="radio" name="kw" value="${i}" ${k.keyword === t.keyword ? 'checked' : ''}>
      <span style="flex:1;min-width:0;">${esc(k.keyword)}</span>
      <span style="font-size:12px;color:var(--sub);">${typeof k.volume === 'number' ? `月間 ${k.volume.toLocaleString('ja-JP')}` : 'ボリューム未測定'}</span>
    </label>`).join('');
  return `<div style="font-size:12.5px;font-weight:700;color:var(--sub);margin:12px 0 4px;">対策するキーワードを選ぶ</div>${rows}`;
}

async function selectTheme(themeId) {
  let sessionId, theme, availablePrimaryInfo;
  try {
    ({ sessionId, theme, availablePrimaryInfo } = await api('/api/session', { body: { themeId, mediaId: state.mediaId } }));
  } catch (err) {
    showFatalError(err);
    return;
  }
  state.sessionId = sessionId;
  state.rewriteMeasureId = null; // 新しい記事の作成（リライト案の編集ではない）
  state.rewriteArticle = null;
  state.theme = theme;
  state.availablePrimaryInfo = availablePrimaryInfo;
  state.themeId = themeId;
  state.hearing = { history: [], question: null, questionNumber: 0, maxQuestions: 3, done: false, loading: false };
  state.outline = null;
  state.article = null;
  renderThemeDetail();
}

// ---------------------------------------------------------------
// STEP 2: 記事テーマの詳細
// ---------------------------------------------------------------
function renderThemeDetail() {
  state.screen = 'themeDetail';
  const t = state.theme;
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 2 ・ テーマ詳細</div>
        <h1>${esc(t.title)}</h1>
        <p>なぜ今このテーマを作るべきかを確認できます。</p>
      </div>
      <div class="card">
        <div class="field-grid">
          <div class="k">推奨優先度</div><div class="v">${esc(t.priority)}</div>
          <div class="k">想定キーワード</div><div class="v">${esc(t.keyword)}</div>
          <div class="k">想定検索ニーズ</div><div class="v">${esc(t.searchIntent)}</div>
          <div class="k">競合状況</div><div class="v">${esc(t.competition)}${t.estimated ? ' <span class="pill grey">AI推測</span>' : ''}</div>
          ${volumeRowHtml(t)}
        </div>
        ${keywordPickHtml(t)}
        <div class="k" style="font-size:12.5px;font-weight:700;color:var(--sub);margin-top:10px;">作るべき理由</div>
        <ul class="reason-list">${t.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
        <div class="btn-row">
          <button class="btn navy" id="go-primary">記事を作成する →</button>
          <button class="btn ghost" id="back-dash">← ダッシュボードに戻る</button>
        </div>
      </div>
    </div>
  `);
  document.getElementById('go-primary').addEventListener('click', renderPrimaryInfo);
  app.querySelectorAll('input[name="kw"]').forEach((r) => r.addEventListener('change', async () => {
    // まだ何も進めていないので、選んだキーワードで、記事の作業を作り直す
    const keyword = t.keywords[Number(r.value)].keyword;
    try {
      const d = await api('/api/session', { body: { themeId: state.themeId, mediaId: state.mediaId, keyword } });
      state.sessionId = d.sessionId;
      state.theme = d.theme;
      state.availablePrimaryInfo = d.availablePrimaryInfo;
      state.hearing = { history: [], question: null, questionNumber: 0, maxQuestions: 3, done: false, loading: false };
      state.outline = null;
      state.article = null;
      renderThemeDetail();
    } catch (e) { if (!e.authExpired) toast('キーワードを変更できませんでした。ダッシュボードから選び直してください'); }
  }));
  document.getElementById('back-dash').addEventListener('click', renderDashboard);
  pushHistory();
}

// ---------------------------------------------------------------
// STEP 3: 一次情報確認
// ---------------------------------------------------------------
function renderPrimaryInfo() {
  state.screen = 'primaryInfo';
  const shown = state.availablePrimaryInfo.slice(0, 8);
  const rest = state.availablePrimaryInfo.length - shown.length;
  const infoHtml = (shown.map((p) => `
    <div class="info-box"><div class="h">${esc(p.label)}</div>${esc(p.text)}</div>
  `).join('') || '<div class="info-box">登録済みの一次情報はまだありません。次のAIの質問に答えると、ここに蓄積されます。</div>')
    + (rest > 0 ? `<div style="font-size:12px;color:var(--sub);">ほか${rest}件も、この記事の作成に使います。</div>` : '')
    + (state.accountsEnabled ? '<div style="font-size:11.5px;color:var(--sub);margin-top:8px;">追加・修正は、上のメニューの「一次情報」で行えます（変更は、次に作る記事から反映します）。</div>' : '');

  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 3 ・ 一次情報の確認</div>
        <h1>この記事に使える一次情報</h1>
        <p>自社独自の実績・お客様の声など、記事の独自性のもとになる情報です。</p>
      </div>
      <div class="card">
        <div class="k" style="font-size:12.5px;font-weight:700;color:var(--sub);margin-bottom:8px;">この記事に利用できる情報</div>
        ${infoHtml}
        <div class="missing-box" style="margin-top:14px;">
          <div class="h">この記事をより独自性のある内容にするため、以下の情報が不足しています</div>
          ${esc(state.theme.missingInfoHint)}
        </div>
        <div class="btn-row">
          <button class="btn navy" id="go-hearing">${state.hearing.question || state.hearing.history.length || state.hearing.done ? 'AIヒアリングに戻る →' : 'AIに質問してもらう →'}</button>
          <button class="btn outline" id="skip-all-primary">質問をスキップして、記事構成へ →</button>
          <button class="btn ghost" id="back-theme">← テーマ詳細に戻る</button>
        </div>
      </div>
    </div>
  `);
  document.getElementById('go-hearing').addEventListener('click', () => {
    renderHearing();
    if (!state.hearing.question && !state.hearing.done) askNextQuestion();
  });
  document.getElementById('skip-all-primary').addEventListener('click', skipAllQuestions);
  document.getElementById('back-theme').addEventListener('click', renderThemeDetail);
  pushHistory();
}

// ---------------------------------------------------------------
// STEP 4: AIヒアリング
// ---------------------------------------------------------------
function renderHearing() {
  state.screen = 'hearing';
  const log = state.hearing.history.flatMap((h) => [
    `<div class="bub ai"><div class="who">AI</div>${esc(h.question)}</div>`,
    `<div class="bub user">${h.skipped ? '（スキップ）' : esc(h.answer)}</div>`,
  ]).join('');
  const h = state.hearing;
  const answeredCount = h.history.filter((x) => !x.skipped).length;
  const currentQ = state.hearing.question
    ? `<div class="bub ai"><div class="who">AI</div>${esc(state.hearing.question)}</div>`
    : '';
  const thinking = state.hearing.loading ? `<div class="bub thinking">AIが質問を考えています…</div>` : '';

  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 4 ・ AIヒアリング</div>
        <h1>AIが不足している情報を質問します</h1>
        <p>現場目線での見解や実例を教えてください。最大${state.hearing.maxQuestions}問で終了します。${state.accountsEnabled && state.registeredMedia ? '回答は、このメディアの一次情報として保存し、次の記事でも使います。記事に載せてはいけないことは、書かないでください。' : ''}</p>
      </div>
      <div class="chat-panel">
        <div class="qcounter">${state.hearing.done ? 'ヒアリング完了' : `質問 ${state.hearing.questionNumber} / ${state.hearing.maxQuestions}`}</div>
        <div class="chat-log" id="chat-log">${log}${currentQ}${thinking}</div>
        ${state.hearing.savedCount ? `<div style="font-size:11.5px;color:var(--ok);margin:4px 0 8px;">✓ 回答${state.hearing.savedCount}件を「一次情報」に保存しました</div>` : ''}
        ${state.hearing.done ? `
          <div class="btn-row">
            <button class="btn navy" id="go-outline">${state.outline ? '作成済みの記事構成へ →' : '記事構成を生成する →'}</button>
            ${h.history.length ? '<button class="btn ghost" id="hearing-undo">← 前の質問に戻る</button>' : ''}
            ${h.history.length < h.maxQuestions ? '<button class="btn ghost" id="hearing-resume">質問に答える</button>' : ''}
          </div>
        ` : `
          <div class="chat-input-row">
            <textarea id="answer-input" placeholder="回答を入力してください…" ${state.hearing.loading ? 'disabled' : ''}>${esc(h.draft || '')}</textarea>
            <button class="btn navy" id="send-answer" ${state.hearing.loading ? 'disabled' : ''}>送信</button>
          </div>
          <div class="btn-row">
            <button class="btn outline small" id="q-another" ${h.loading || !h.question ? 'disabled' : ''}>別の質問に変える</button>
            <button class="btn outline small" id="q-easier" ${h.loading || !h.question ? 'disabled' : ''}>もっと答えやすい質問にする</button>
            <button class="btn ghost small" id="q-skip" ${h.loading || !h.question ? 'disabled' : ''}>この質問をスキップ</button>
            <button class="btn ghost small" id="q-skip-all" ${h.loading ? 'disabled' : ''}>残りをスキップして構成へ</button>
          </div>
          ${answeredCount === 0 ? '<div style="font-size:11.5px;color:var(--sub);">答えなくても記事は作れます。ただし、答えるほど、他社にはない内容になります。</div>' : ''}
        `}
        <div class="btn-row">
          ${!h.done && h.history.length ? `<button class="btn ghost small" id="hearing-undo" ${h.loading ? 'disabled' : ''}>← 前の質問に戻る</button>` : ''}
          <button class="btn ghost small" id="hearing-back-info" ${h.loading ? 'disabled' : ''}>← 一次情報の確認に戻る</button>
        </div>
      </div>
    </div>
  `);
  const logEl = document.getElementById('chat-log');
  if (logEl) logEl.scrollTop = logEl.scrollHeight;

  const sendBtn = document.getElementById('send-answer');
  if (sendBtn) sendBtn.addEventListener('click', submitAnswer);
  const goOutline = document.getElementById('go-outline');
  if (goOutline) goOutline.addEventListener('click', () => (state.outline ? renderOutline() : renderOutlineGenerating()));
  const on = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener('click', fn); };
  on('q-another', () => hearingAction('another'));
  on('q-easier', () => hearingAction('easier'));
  on('q-skip', () => hearingAction('skip'));
  on('q-skip-all', skipAllQuestions);
  on('hearing-undo', undoAnswer);
  on('hearing-resume', () => { state.hearing.done = false; askNextQuestion(); });
  on('hearing-back-info', renderPrimaryInfo);
  const input = document.getElementById('answer-input');
  if (input) input.addEventListener('input', () => { state.hearing.draft = input.value; });
  if (!state.hearing.loading && (state.hearing.question || state.hearing.done || state.hearing.history.length)) pushHistory();
}

async function askNextQuestion() {
  state.hearing.loading = true;
  renderHearing();
  try {
    const r = await api('/api/hearing/next', { body: { sessionId: state.sessionId } });
    state.hearing.loading = false;
    if (r.done) {
      state.hearing.done = true;
    } else {
      state.hearing.question = r.question;
      state.hearing.questionNumber = r.questionNumber;
      state.lastMode = r.mode;
    }
  } catch (e) {
    state.hearing.loading = false;
    toast('AI呼び出しに失敗しました。シミュレーションで続行してください。');
  }
  renderHearing();
}

async function submitAnswer() {
  const ta = document.getElementById('answer-input');
  const answer = (ta.value || '').trim();
  if (!answer) { toast('回答を入力してください'); return; }
  state.hearing.history.push({ question: state.hearing.question, answer });
  state.hearing.question = null;
  state.hearing.draft = '';
  state.outline = null; // 回答が変わったので、記事構成は作り直す
  state.hearing.loading = true;
  renderHearing();
  try {
    const r = await api('/api/hearing/next', { body: { sessionId: state.sessionId, answer } });
    if (r.saved) state.hearing.savedCount = (state.hearing.savedCount || 0) + 1;
    state.hearing.loading = false;
    if (r.done) {
      state.hearing.done = true;
    } else {
      state.hearing.question = r.question;
      state.hearing.questionNumber = r.questionNumber;
    }
  } catch (e) {
    state.hearing.loading = false;
    state.hearing.done = true;
    toast('AI呼び出しに失敗したため、ここでヒアリングを終了します');
  }
  renderHearing();
}

// 質問を変える（another / easier）・この質問をスキップする（skip）
async function hearingAction(action) {
  const h = state.hearing;
  const previous = h.question;
  if (!previous || h.loading) return;
  if (action === 'skip') {
    h.history.push({ question: previous, answer: '', skipped: true });
    state.outline = null;
  }
  h.question = null;
  h.draft = '';
  h.loading = true;
  renderHearing();
  try {
    const r = await api('/api/hearing/next', { body: { sessionId: state.sessionId, action } });
    h.loading = false;
    if (r.done) h.done = true;
    else { h.question = r.question; h.questionNumber = r.questionNumber; }
  } catch (e) {
    h.loading = false;
    if (e.authExpired) return;
    if (action === 'skip') h.done = true;
    else h.question = previous;
    toast(e.message && e.message !== 'NO_SERVER' ? e.message : '質問を変更できませんでした');
  }
  renderHearing();
}

// 前の質問に戻る（直前の回答を取り消して、書き直せるようにする）
async function undoAnswer() {
  const h = state.hearing;
  if (h.loading) return;
  try {
    const r = await api('/api/hearing/next', { body: { sessionId: state.sessionId, action: 'back' } });
    h.history.pop();
    h.done = false;
    h.question = r.question;
    h.questionNumber = r.questionNumber;
    h.draft = r.previousAnswer || '';
    if (r.unsaved) h.savedCount = Math.max(0, (h.savedCount || 0) - 1);
    state.outline = null;
  } catch (e) {
    if (e.authExpired) return;
    toast('前の質問に戻れませんでした');
  }
  renderHearing();
}

// 残りの質問をすべてスキップして、記事構成へ進む
async function skipAllQuestions() {
  try {
    await api('/api/hearing/next', { body: { sessionId: state.sessionId, action: 'skipAll' } });
  } catch (e) {
    if (!e.authExpired) toast('スキップできませんでした。もう一度お試しください');
    return;
  }
  if (!state.hearing.done) state.outline = null;
  state.hearing.question = null;
  state.hearing.draft = '';
  state.hearing.done = true;
  if (state.outline) renderOutline();
  else renderOutlineGenerating();
}

// ---------------------------------------------------------------
// STEP 5: 記事構成生成
// ---------------------------------------------------------------
async function renderOutlineGenerating() {
  state.screen = 'outline';
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>AIが記事構成を考えています…</div></div>`);
  try {
    const { outline, mode } = await api('/api/outline', { body: { sessionId: state.sessionId } });
    state.outline = outline;
    state.lastMode = mode;
    state.article = null; // 構成を作り直したので、記事も作り直す
  } catch (e) {
    toast('記事構成の生成に失敗しました');
  }
  if (!state.outline) { renderHearing(); return; }
  renderOutline();
}

function renderOutline() {
  state.screen = 'outline';
  if (!state.outline) { renderHearing(); return; }
  const o = state.outline;
  const sections = (o.sections || []).map((s) => `
    <div class="outline-item">
      <div class="h2">H2：${esc(s.h2)}</div>
      ${(s.h3s || []).filter(Boolean).map((h3) => `<div class="h3">H3：${esc(h3)}</div>`).join('')}
      <div class="sum">${esc(s.summary || '')}</div>
    </div>
  `).join('');

  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 5 ・ 記事構成</div>
        <h1>${esc(o.title)}</h1>
        <p>${esc(o.intro || '')}</p>
      </div>
      <div class="card">
        ${sections}
        <div class="btn-row">
          ${state.article
            ? '<button class="btn navy" id="go-article">作成済みの記事へ →</button><button class="btn outline" id="go-generate">記事を作り直す（編集内容と画像は消えます）</button>'
            : '<button class="btn navy" id="go-generate">この構成で記事を生成する →</button>'}
          <button class="btn ghost" id="redo-outline">構成を作り直す</button>
          <button class="btn ghost" id="back-hearing">← ヒアリングに戻る</button>
        </div>
      </div>
    </div>
  `);
  document.getElementById('go-generate').addEventListener('click', renderArticleGenerating);
  const goArticle = document.getElementById('go-article');
  if (goArticle) goArticle.addEventListener('click', renderArticleEdit);
  document.getElementById('redo-outline').addEventListener('click', renderOutlineGenerating);
  document.getElementById('back-hearing').addEventListener('click', renderHearing);
  pushHistory();
}

// ---------------------------------------------------------------
// STEP 6-7: 記事本文生成（+装飾）
// ---------------------------------------------------------------
async function renderArticleGenerating() {
  state.screen = 'generating';
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>AIが本文・図解・装飾を生成しています…（一次情報とヒアリング回答を反映中）</div></div>`);
  try {
    const { article, mode, proofread } = await api('/api/article', { body: { sessionId: state.sessionId } });
    state.article = article;
    state.lastMode = mode;
    state.lastProofread = proofread || null;
    state.autoImagesFor = null; // 新しい本文なので、画像も自動で作り直す
    imageBusy.clear();
    await loadMediaLinks(); // 登録済みのリンクを読み込む
    applyDefaultCtaLink(); // 前回使ったリンクを、ボタンの初期値にする
  } catch (e) {
    toast('記事生成に失敗しました');
  }
  if (!state.article) { renderOutline(); return; }
  state.screen = 'articleEdit';
  renderArticleEdit();
}

// ---------------------------------------------------------------
// 挿入画像の自動生成（AI連携時）。生成中のブロック番号は、画面の再描画をまたいで覚えておく
// ---------------------------------------------------------------
const imageBusy = new Set();

function imageSrc(block, isHero) {
  return block.src || placeholderImageDataUri(block.alt || '', isHero ? 900 : 420, isHero ? 320 : 240);
}

function imageTag(block, i) {
  if (imageBusy.has(i)) return '<span class="proto-tag">画像を生成しています…</span>';
  if (block.src) return '<span class="proto-tag">AI生成画像</span>';
  return state.aiEnabled ? '<span class="proto-tag">仮画像（未生成）</span>' : '<span class="proto-tag">仮画像（AI連携時に自動生成）</span>';
}

function imageButtonLabel(block, i) {
  if (!state.aiEnabled) return '🖼 画像変更';
  if (imageBusy.has(i)) return '⏳ 生成中…';
  return block.src ? '🖼 再生成' : '🖼 画像を生成';
}

// 1枚を生成して、そのブロックだけ表示を差し替える（他の編集中の内容は触らない）
async function generateImage(i) {
  if (imageBusy.has(i)) return true;
  imageBusy.add(i);
  refreshImageBlock(i);
  let ok = true;
  const article = state.article;
  try {
    const res = await fetch('/api/image/generate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: state.sessionId, blockIndex: i }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '画像を生成できませんでした');
    if (state.article !== article) return false; // 記事を作り直した後に届いた画像は、使わない
    state.article.blocks[i].src = data.src;
  } catch (e) {
    ok = false;
    toast(e.message || '画像を生成できませんでした');
  }
  imageBusy.delete(i);
  refreshImageBlock(i);
  return ok;
}

function refreshImageBlock(i) {
  const wrap = app.querySelector(`[data-block="${i}"]`);
  if (!wrap || !state.article) return;
  wrap.outerHTML = blockToEditableHtml(state.article.blocks[i], i);
  bindImageButton(i);
}

function bindImageButton(i) {
  const btn = app.querySelector(`[data-block="${i}"] [data-reimg]`);
  if (!btn) return;
  btn.addEventListener('click', () => {
    if (state.aiEnabled) {
      generateImage(i);
    } else {
      toast('画像を再生成しました（仮画像を差し替え）');
      state.article.blocks[i].alt = state.article.blocks[i].alt + '·';
      renderArticleEdit();
    }
  });
}

// 未生成の画像を、上から順に生成する（失敗したら止める）
async function generateAllImages() {
  const todo = state.article.blocks.map((b, i) => (b.type === 'image' && !b.src ? i : -1)).filter((i) => i >= 0);
  for (const i of todo) {
    if (state.screen !== 'articleEdit') return;
    if (!(await generateImage(i))) return;
  }
  if (todo.length && state.screen === 'articleEdit') toast('画像の生成が完了しました');
}

// ---------------------------------------------------------------
// 記事のボタン（無料相談など）のリンク先URL：入力して、次回から選べるように登録できる。
// 登録したリンクは、登録済みのメディアごとに保存される（メディアを登録していない場合は、入力のみ）。
// ---------------------------------------------------------------
function safeUrl(u) {
  try {
    const x = new URL(String(u || '').trim());
    return ['http:', 'https:'].includes(x.protocol) ? x.toString() : '';
  } catch (e) { return ''; }
}

let ctaDeletingLink = null; // 削除の確認待ちのリンクID

// 登録済みのリンクを読み込み、リンク未設定のボタンには、前回使ったリンクを、初期値として入れる（画面上で変更できる）
async function loadMediaLinks() {
  state.mediaLinks = [];
  state.mediaDefaultLinkId = null;
  if (!state.registeredMedia) return;
  try {
    const data = await api(`/api/registered-media/${state.registeredMedia.id}/links`);
    state.mediaLinks = data.links || [];
    state.mediaDefaultLinkId = data.defaultLinkId || null;
  } catch (e) { /* 取得できなくても、URLの入力はできる */ }
}

function applyDefaultCtaLink() {
  const def = (state.mediaLinks || []).find((l) => l.id === state.mediaDefaultLinkId);
  if (!def || !state.article) return;
  state.article.blocks.forEach((b) => {
    if (b.type === 'cta' && !b.url && !b.linkInit) { b.url = def.url; }
    if (b.type === 'cta') b.linkInit = true;
  });
}

function ctaLinkControlsHtml(block, i) {
  const links = state.mediaLinks || [];
  const known = links.find((l) => l.url === block.url);
  const options = [`<option value="" ${block.url ? '' : 'selected'}>リンクなし</option>`]
    .concat(links.map((l) => `<option value="id:${esc(l.id)}" ${known && known.id === l.id ? 'selected' : ''}>${esc(l.label)}（${esc(l.url)}）</option>`))
    .concat(block.url && !known ? [`<option value="custom" selected>入力したURL：${esc(block.url)}</option>`] : [])
    .concat(['<option value="new">URLを入力する…</option>']);
  const small = 'font-size:12px;color:var(--sub);';
  const field = 'padding:6px 8px;border:1px solid var(--line);border-radius:6px;font-size:12.5px;font-family:inherit;box-sizing:border-box;';
  return `<div class="cta-link" data-cta="${i}" style="border:1px dashed var(--line);border-radius:10px;padding:10px 12px;margin:-8px 0 14px;background:#fafbfd;">
    <div style="${small}font-weight:700;margin-bottom:6px;">ボタンの設定</div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px;">
      <label style="${small}">ボタンの文字</label>
      <input class="cta-label" type="text" maxlength="30" value="${esc(block.buttonLabel || '')}" style="${field}width:180px;">
    </div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
      <label style="${small}">リンク先</label>
      <select class="cta-sel" style="${field}max-width:100%;">${options}</select>
      ${known && state.registeredMedia ? (ctaDeletingLink === known.id
        ? `<span style="font-size:12px;color:var(--danger);">登録を削除します。</span><button class="btn danger-outline small cta-del-yes" type="button" data-link="${esc(known.id)}">削除する</button><button class="btn ghost small cta-del-no" type="button">やめる</button>`
        : `<button class="btn ghost small cta-del" type="button" data-link="${esc(known.id)}">この登録を削除</button>`) : ''}
    </div>
    <div class="cta-new" hidden style="margin-top:8px;display:none;gap:6px;flex-wrap:wrap;align-items:center;">
      <input class="cta-url" type="text" placeholder="https://example.co.jp/contact" style="${field}width:min(420px,100%);">
      <button class="btn navy small cta-url-ok" type="button">このURLを使う</button>
    </div>
    <div class="cta-reg" hidden style="margin-top:8px;display:none;gap:6px;flex-wrap:wrap;align-items:center;">
      <span style="${small}">このURLを、次回から選べるように<b>登録しますか？</b></span>
      <input class="cta-reg-name" type="text" maxlength="40" placeholder="名前（例：無料相談ページ）" style="${field}width:200px;">
      <button class="btn navy small cta-reg-yes" type="button">登録する</button>
      <button class="btn ghost small cta-reg-no" type="button">登録しない</button>
    </div>
    ${state.registeredMedia ? '' : `<div style="${small}margin-top:6px;">※メディアを登録して分析すると、入力したURLを保存して、次回から選べるようになります。</div>`}
  </div>`;
}

function showFlex(el, on) {
  el.hidden = !on;
  el.style.display = on ? 'flex' : 'none';
}

// 1つのボタン（相談ボックス）の、リンク設定の操作を結びつける
function bindCtaControls(i) {
  const box = app.querySelector(`.cta-link[data-cta="${i}"]`);
  if (!box) return;
  const block = state.article.blocks[i];
  const refresh = () => refreshCtaBlock(i);

  box.querySelector('.cta-label').addEventListener('input', (e) => {
    block.buttonLabel = e.target.value;
    const preview = app.querySelector(`[data-block="${i}"] .cta-preview`);
    if (preview) preview.textContent = block.buttonLabel || '相談する';
  });

  box.querySelector('.cta-sel').addEventListener('change', async (e) => {
    const v = e.target.value;
    showFlex(box.querySelector('.cta-new'), v === 'new');
    showFlex(box.querySelector('.cta-reg'), false);
    if (v === 'new') { box.querySelector('.cta-url').focus(); return; }
    if (v === '') { block.url = ''; refresh(); return; }
    if (v.startsWith('id:')) {
      const link = state.mediaLinks.find((l) => l.id === v.slice(3));
      if (link) {
        block.url = link.url;
        state.mediaDefaultLinkId = link.id;
        if (state.registeredMedia) fetch(`/api/registered-media/${state.registeredMedia.id}/links/${link.id}/use`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {});
      }
      refresh();
    }
  });

  box.querySelector('.cta-url-ok').addEventListener('click', () => {
    const url = safeUrl(box.querySelector('.cta-url').value);
    if (!url) { toast('URLの形式が正しくありません（https://… の形で入力してください）'); return; }
    block.url = url;
    const already = (state.mediaLinks || []).find((l) => l.url.toLowerCase() === url.toLowerCase());
    if (state.registeredMedia && !already) {
      // 登録するかどうかを聞く
      showFlex(box.querySelector('.cta-new'), false);
      const nameInput = box.querySelector('.cta-reg-name');
      showFlex(box.querySelector('.cta-reg'), true);
      nameInput.value = box.querySelector('.cta-label').value || '';
      nameInput.focus();
    } else {
      refresh();
    }
  });

  box.querySelector('.cta-reg-no').addEventListener('click', refresh);
  box.querySelector('.cta-reg-yes').addEventListener('click', async () => {
    const label = box.querySelector('.cta-reg-name').value.trim();
    if (!label) { toast('名前を入力してください（例：無料相談ページ）'); return; }
    try {
      const res = await fetch(`/api/registered-media/${state.registeredMedia.id}/links`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label, url: block.url }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok && !(res.status === 409 && data.existing)) { toast(data.error || '登録できませんでした'); return; }
      const link = res.ok ? data.link : data.existing;
      if (res.ok) state.mediaLinks.push(link);
      state.mediaDefaultLinkId = link.id;
      toast(res.ok ? 'リンクを登録しました。次回から、選べます' : 'すでに登録されているリンクです');
      refresh();
    } catch (e) { if (!e.authExpired) toast('登録できませんでした'); }
  });

  const del = box.querySelector('.cta-del');
  if (del) del.addEventListener('click', () => { ctaDeletingLink = del.dataset.link; refresh(); });
  const delNo = box.querySelector('.cta-del-no');
  if (delNo) delNo.addEventListener('click', () => { ctaDeletingLink = null; refresh(); });
  const delYes = box.querySelector('.cta-del-yes');
  if (delYes) delYes.addEventListener('click', async () => {
    const id = delYes.dataset.link;
    try {
      const res = await fetch(`/api/registered-media/${state.registeredMedia.id}/links/${id}`, { method: 'DELETE' });
      if (!res.ok) { toast('削除できませんでした'); return; }
      state.mediaLinks = state.mediaLinks.filter((l) => l.id !== id);
      if (state.mediaDefaultLinkId === id) state.mediaDefaultLinkId = null;
      ctaDeletingLink = null;
      toast('登録を削除しました（記事に入っているURLは、そのまま残ります）');
      state.article.blocks.forEach((b, idx) => { if (b.type === 'cta') refreshCtaBlock(idx); });
    } catch (e) { if (!e.authExpired) toast('削除できませんでした'); }
  });
}

// 相談ボックスを、その場で描き直す（他のブロックの編集内容は、そのまま）
function refreshCtaBlock(i) {
  const wrap = app.querySelector(`[data-block="${i}"]`);
  if (!wrap) return;
  wrap.outerHTML = blockToEditableHtml(state.article.blocks[i], i);
  const fresh = app.querySelector(`[data-block="${i}"]`);
  bindEditables(fresh);
  bindCtaControls(i);
}

function bindEditables(root) {
  root.querySelectorAll('.editable').forEach((elm) => {
    elm.addEventListener('blur', () => {
      const idx = Number(elm.closest('[data-block]').dataset.block);
      const field = elm.dataset.field;
      if (field) state.article.blocks[idx][field] = elm.textContent;
    });
  });
}

function blockToEditableHtml(block, i) {
  const tools = `<div class="block-toolbar">
      ${['paragraph', 'list', 'quote'].includes(block.type) ? `<button data-regen="${i}">↻ 再生成</button>` : ''}
      ${block.type === 'image' ? `<button data-reimg="${i}" ${imageBusy.has(i) ? 'disabled' : ''}>${imageButtonLabel(block, i)}</button>` : ''}
    </div>`;
  let inner = '';
  switch (block.type) {
    case 'image': {
      const isHero = block.role === 'hero';
      inner = `<img class="art-img ${isHero ? '' : 'inline'}" src="${esc(imageSrc(block, isHero))}" alt="${esc(block.alt)}" ${imageBusy.has(i) ? 'style="opacity:.45"' : ''}>
        <div class="img-cap">${esc(block.alt)}${block.caption ? ' - ' + esc(block.caption) : ''}${imageTag(block, i)}</div>`;
      break;
    }
    case 'h2': inner = `<h2 class="art-h2 editable" contenteditable="true" data-field="text">${esc(block.text)}</h2>`; break;
    case 'h3': inner = `<h3 class="art-h3 editable" contenteditable="true" data-field="text">${esc(block.text)}</h3>`; break;
    case 'paragraph': inner = `<p class="art-p editable" contenteditable="true" data-field="text">${esc(block.text)}</p>`; break;
    case 'list': inner = `<ul class="art-list">${(block.items || []).map((it) => `<li class="editable" contenteditable="true">${esc(it)}</li>`).join('')}</ul>`; break;
    case 'quote': inner = `<div class="art-quote"><span class="editable" contenteditable="true" data-field="text">${esc(block.text)}</span><cite>${esc(block.cite || '')}</cite></div>`; break;
    case 'callout': inner = `<div class="art-callout editable" contenteditable="true" data-field="text">💡 ${esc(block.text)}</div>`; break;
    case 'table': inner = `<table class="art-table">${block.caption ? `<caption>${esc(block.caption)}</caption>` : ''}
        <thead><tr>${(block.headers || []).map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
        <tbody>${(block.rows || []).map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      break;
    case 'cta': inner = `<div class="art-cta"><div class="t editable" contenteditable="true" data-field="text">${esc(block.text)}</div><button type="button" class="cta-preview">${esc(block.buttonLabel || '相談する')}</button>${safeUrl(block.url) ? `<div style="font-size:11px;opacity:.85;margin-top:6px;word-break:break-all;">リンク先：${esc(block.url)}</div>` : ''}</div>${ctaLinkControlsHtml(block, i)}`; break;
    default: inner = `<div>${esc(JSON.stringify(block))}</div>`;
  }
  return `<div class="block-wrap" data-block="${i}">${tools}${inner}</div>`;
}

function renderArticleEdit() {
  state.screen = 'articleEdit';
  const a = state.article;
  const blocksHtml = a.blocks.map((b, i) => blockToEditableHtml(b, i)).join('');

  const rw = state.rewriteMeasureId ? state.rewriteArticle : null; // リライト案の編集中は、元の記事の情報が入る
  shell(`
    <div class="wrap wide">
      <div class="screen-head">
        <div class="eyebrow">${rw ? 'リライト案の編集' : 'STEP 6-8 ・ 記事生成・装飾・確認'}</div>
        <h1>${esc(a.title)}</h1>
        <p>本文・画像・装飾を確認し、必要に応じて編集してください（見出し・本文はクリックして直接編集できます）。</p>
      </div>
      <div class="card">
        ${rw ? `<div class="info-box" style="margin-bottom:12px;"><div class="h">リライト案です（元の記事：<a href="${esc(rw.url)}" target="_blank" rel="noopener">${esc(rw.title)}</a>）</div>「WordPressに新しい下書きとして保存」を押すと、「【リライト案】」を付けた<b>新しい下書き</b>を作ります。公開中の元の記事には、手を加えません。「【要確認】」の箇所は、人が確認してから、使ってください。</div>` : ''}
        <div style="font-size:11.5px;color:var(--sub);margin-bottom:10px;">使用した一次情報・ヒアリング回答は本文中に反映されています。<span class="proto-tag">生成モード: ${state.lastMode || (state.aiEnabled ? 'ai' : 'simulated')}</span>${state.lastProofread ? (state.lastProofread.failed ? ' <span class="proto-tag">校正：失敗（校正なし）</span>' : ` <span class="proto-tag">校正済み（${state.lastProofread.changed}か所を修正）</span>`) : ''}</div>
        ${state.aiEnabled ? `<div class="info-box" style="margin-bottom:12px;">
          <div class="h">挿入画像は、AI（${esc(state.aiImageLabel)}）が自動で生成します</div>
          記事を開くと、画像が上から順に生成されます（1枚につき数十秒）。気に入らない画像は、各画像の「再生成」で作り直せます。画像を1枚生成するごとに、AIの利用料がかかります（費用が膨らまないよう、1記事あたりの生成回数には上限があります）。
          <div style="margin-top:6px;"><button class="btn outline small" id="gen-all-images" type="button">未生成の画像をまとめて生成</button></div>
        </div>` : ''}
        ${blocksHtml}
        <div class="btn-row">
          ${!rw && state.outline ? '<button class="btn ghost" id="back-outline">← 記事構成に戻る</button>' : ''}
          <button class="btn ghost" id="save-draft">編集内容を保存</button>
          <button class="btn outline" id="go-export">WordPress用のHTMLを書き出す</button>
          <button class="btn gold" id="go-publish">${state.wordpressConnected && state.wordpressReal ? (rw ? 'WordPressに新しい下書きとして保存 →' : 'WordPressに下書き保存 →') : '公開する →'}</button>
        </div>
      </div>
    </div>
  `, rw ? { active: false } : undefined);

  bindEditables(app);
  state.article.blocks.forEach((b, i) => { if (b.type === 'cta') bindCtaControls(i); });
  app.querySelectorAll('[data-regen]').forEach((btn) => btn.addEventListener('click', () => regenerateBlock(Number(btn.dataset.regen))));
  state.article.blocks.forEach((b, i) => { if (b.type === 'image') bindImageButton(i); });
  const genAll = document.getElementById('gen-all-images');
  if (genAll) genAll.addEventListener('click', generateAllImages);
  document.getElementById('go-export').addEventListener('click', renderExport);
  const backOutline = document.getElementById('back-outline');
  if (backOutline) backOutline.addEventListener('click', async () => {
    try { await api('/api/article/save', { body: { sessionId: state.sessionId, article: state.article } }); } catch (e) { if (e.authExpired) return; }
    renderOutline();
  });
  document.getElementById('save-draft').addEventListener('click', async () => {
    await api('/api/article/save', { body: { sessionId: state.sessionId, article: state.article } });
    toast('編集内容を保存しました');
  });
  document.getElementById('go-publish').addEventListener('click', async () => {
    // アカウントに保存済みの接続があれば、接続画面を飛ばして、そのまま下書きを保存する（一度接続すれば、次回から省略）
    if (!state.wordpressConnected) {
      try {
        const st = await api('/api/wordpress/status', { body: { mediaId: state.mediaId } });
        if (st.connected) {
          state.wordpressConnected = true;
          state.wordpressReal = true;
          state.wordpressSiteUrl = st.siteUrl;
          state.wordpressMethod = st.method;
        }
      } catch (e) { if (e.authExpired) return; }
    }
    if (state.wordpressConnected) {
      doPublish();
    } else {
      state.wpConnectContext = 'publish';
      renderWordpressConnect();
    }
  });
  pushHistory();

  // AI連携中は、画像の自動生成を、記事ごとに1回だけ始める（戻る・進むで再描画しても、やり直さない）
  if (state.aiEnabled && state.autoImagesFor !== state.sessionId && state.article.blocks.some((b) => b.type === 'image' && !b.src)) {
    state.autoImagesFor = state.sessionId;
    generateAllImages();
  }
}

// ---------------------------------------------------------------
// WordPress用HTMLの書き出し：WordPressに接続できない（または接続したくない）場合に、
// 記事を、コピー＆貼り付けで WordPress に入れられる形で出力する。
// ---------------------------------------------------------------
async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    toast('コピーしました');
  } catch (e) {
    toast('コピーできませんでした。枠内の文字を選択して、コピーしてください');
  }
}

async function renderExport() {
  state.screen = 'export';
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>書き出しの準備をしています…</div></div>`);
  let data;
  try {
    await api('/api/article/save', { body: { sessionId: state.sessionId, article: state.article } });
    data = await api('/api/article/export-html', { body: { sessionId: state.sessionId } });
  } catch (e) {
    showFatalError(e);
    return;
  }
  const box = 'width:100%;box-sizing:border-box;font-family:monospace;font-size:12px;padding:10px;border:1px solid var(--line);border-radius:8px;background:#f8fafc;';
  const imgRows = data.images.map((im) => `
    <div style="display:flex;gap:12px;align-items:center;padding:8px 0;border-top:1px solid var(--line);flex-wrap:wrap;">
      ${im.src ? `<img src="${esc(im.src)}" alt="" style="width:120px;border-radius:6px;">` : '<div style="width:120px;height:72px;border-radius:6px;background:#eceff3;color:#8890a0;font-size:11px;display:flex;align-items:center;justify-content:center;">未生成</div>'}
      <div style="flex:1;min-width:200px;">
        <div style="font-weight:700;font-size:12.5px;">${esc(im.role)}</div>
        <div style="font-size:12px;color:var(--sub);">代替テキスト：${esc(im.alt)}</div>
      </div>
      ${im.src ? `<a class="btn outline small" href="${esc(im.src)}" download="${esc(im.filename)}">画像を保存（${esc(im.filename)}）</a>` : '<span style="font-size:11.5px;color:var(--sub);">編集画面で、画像を生成してください</span>'}
    </div>`).join('');

  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 9 ・ WordPress用に書き出す</div>
        <h1>WordPressに貼り付けるための内容</h1>
        <p>WordPressに接続しなくても、次の手順で、記事を WordPress に入れられます。</p>
      </div>
      <div class="card">
        <div class="info-box"><div class="h">貼り付けの手順</div>
          <ol style="margin:4px 0 0 18px;padding:0;line-height:1.8;">
            <li>WordPressの管理画面で「投稿」→「新規追加」を開く。</li>
            <li>下の「タイトル」を、タイトル欄に貼り付ける。</li>
            <li>本文の編集を「テキスト」（HTML）モードにして、下の「本文のHTML」を貼り付ける（クラシックエディターの場合は、右上の「テキスト」タブ）。</li>
            <li>「画像を保存」で保存した画像を、「メディアを追加」からアップロードし、本文の【ここに画像を挿入】の位置に入れる。</li>
            <li>アイキャッチ画像を、右側の「アイキャッチ画像を設定」から設定する。</li>
            <li>内容を確認して、「下書きとして保存」または「公開」を押す（このアプリは公開しません）。</li>
          </ol>
        </div>
        <h3 style="margin:14px 0 6px;">タイトル</h3>
        <input id="exp-title" type="text" readonly value="${esc(data.title)}" style="${box}font-family:inherit;font-size:13.5px;">
        <div class="btn-row" style="margin-top:6px;"><button class="btn navy small" id="copy-title">タイトルをコピー</button></div>
        <h3 style="margin:14px 0 6px;">本文のHTML</h3>
        <textarea id="exp-html" readonly rows="14" style="${box}">${esc(data.html)}</textarea>
        <div class="btn-row" style="margin-top:6px;"><button class="btn navy small" id="copy-html">本文のHTMLをコピー</button></div>
        <h3 style="margin:14px 0 4px;">画像</h3>
        ${imgRows || '<div style="font-size:12.5px;color:var(--sub);">この記事に、画像はありません。</div>'}
        <div class="btn-row"><button class="btn ghost" id="exp-back">← 編集画面に戻る</button></div>
      </div>
    </div>
  `);
  document.getElementById('copy-title').addEventListener('click', () => copyText(data.title));
  document.getElementById('copy-html').addEventListener('click', () => copyText(data.html));
  document.getElementById('exp-html').addEventListener('focus', (e) => e.target.select());
  document.getElementById('exp-back').addEventListener('click', renderArticleEdit);
  pushHistory();
}

async function regenerateBlock(idx) {
  toast('再生成しています…');
  try {
    const { block } = await api('/api/article/regenerate-block', { body: { sessionId: state.sessionId, blockIndex: idx } });
    state.article.blocks[idx] = block;
    renderArticleEdit();
  } catch (e) {
    toast('再生成に失敗しました');
  }
}

// ---------------------------------------------------------------
// STEP 9: 公開 → 実際のメディア記事ページ
// ---------------------------------------------------------------
async function doPublish() {
  const real = !!(state.wordpressConnected && state.wordpressReal);
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>${real ? 'WordPressに下書きを保存しています…（画像のアップロードを含むため、少しかかります）' : '公開しています…'}</div></div>`);
  let res;
  let data;
  try {
    await api('/api/article/save', { body: { sessionId: state.sessionId, article: state.article } });
    res = await fetch('/api/publish', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: state.sessionId, expectWordpress: real }) });
    data = await res.json().catch(() => ({}));
  } catch (err) {
    showFatalError(err);
    return;
  }
  if (res.status === 409) {
    // サーバーを再起動した等で、WordPressの接続情報が失われている
    state.wordpressConnected = false;
    state.wordpressReal = false;
    state.wpConnectContext = 'publish';
    renderWordpressConnect();
    toast('WordPressの接続が切れていました。もう一度接続してください');
    return;
  }
  if (!res.ok) {
    renderPublishError(data.error || '投稿できませんでした');
    return;
  }
  state.publishInfo = data;
  state.screen = 'published';
  renderPublishedStatus();
}

function renderPublishError(message) {
  state.screen = 'publishError';
  state.publishErrorMessage = message;
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 9 ・ WordPressへの投稿</div>
        <h1>WordPressに投稿できませんでした</h1>
      </div>
      <div class="card">
        <div class="missing-box"><div class="h">${esc(message)}</div>記事の内容は失われていません。原因を確認して、もう一度お試しください。</div>
        <div class="btn-row">
          <button class="btn navy" id="pub-retry">もう一度投稿する</button>
          <button class="btn outline" id="pub-reconnect">WordPressの接続を見直す</button>
          <button class="btn ghost" id="pub-back">← 編集画面に戻る</button>
        </div>
      </div>
    </div>
  `);
  document.getElementById('pub-retry').addEventListener('click', doPublish);
  document.getElementById('pub-reconnect').addEventListener('click', () => { state.wpConnectContext = 'publish'; renderWordpressConnect(); });
  document.getElementById('pub-back').addEventListener('click', renderArticleEdit);
  pushHistory();
}

function renderPublishedStatus() {
  const info = state.publishInfo;
  if (info && info.mode === 'wordpress-draft') {
    shell(`
      <div class="wrap">
        <div class="screen-head">
          <div class="eyebrow">STEP 10 ・ WordPressへの下書き投稿</div>
          <h1>${info.isRewrite ? 'リライト案を、WordPressに新しい下書きとして保存しました' : 'WordPressに下書きとして保存しました'}</h1>
          <p>${info.isRewrite ? '元の記事は、そのままです。下書きの内容を確認してください。' : 'この記事はまだ公開されていません。WordPressの管理画面で内容を確認し、問題がなければ公開してください。'}</p>
        </div>
        <div class="card">
          <div class="field-grid">
            <div class="k">投稿先</div><div class="v">${esc(info.siteName || '')} ${esc(info.siteUrl)}</div>
            <div class="k">状態</div><div class="v">下書き（非公開）</div>
            <div class="k">画像</div><div class="v">${info.imagesInDraft}枚をアップロード${info.hasFeatured ? '（アイキャッチ画像を設定済み）' : ''}${info.skippedImages ? `／未生成の仮画像${info.skippedImages}枚は、含めていません` : ''}</div>
            <div class="k">保存日時</div><div class="v">${new Date(info.savedAt).toLocaleString('ja-JP')}</div>
          </div>
          <div class="btn-row">
            <a class="btn navy" href="${esc(info.editUrl)}" target="_blank" rel="noopener">WordPressで下書きを開く →</a>
            <a class="btn outline" href="${esc(info.previewUrl)}" target="_blank" rel="noopener">プレビューを見る</a>
            ${info.isRewrite ? '<button class="btn navy" id="go-measures2">施策管理で確認する</button><button class="btn ghost" id="back-articles2">記事一覧へ</button>' : '<button class="btn ghost" id="back-dash2">ダッシュボードに戻る</button>'}
          </div>
          ${info.isRewrite ? '<div class="info-box" style="margin-top:12px;"><div class="h">元の記事と差し替えるときは</div>記事のURLを変えないために、<b>下書きの内容を、元の記事の編集画面にコピーして、更新する</b>方法がおすすめです（URLが変わると、検索順位が引き継がれないことがあります）。コピー用の内容は、編集画面の「WordPress用のHTMLを書き出す」から取れます。差し替えて公開したら、施策管理で、ステータスを「完了」にしてください（効果測定の基準日になります）。</div>' : ''}
          <div style="font-size:11px;color:var(--sub);margin-top:8px;">※このアプリからは、記事を公開しません。編集後にもう一度「WordPressに下書き保存」を押すと、同じ下書きを更新します（WordPress側ですでに公開した場合は、公開済みの記事には手を加えず、別の下書きとして保存します）。</div>
        </div>
      </div>
    `);
    const bd = document.getElementById('back-dash2');
    if (bd) bd.addEventListener('click', renderDashboard);
    const gm = document.getElementById('go-measures2');
    if (gm) gm.addEventListener('click', renderMeasures);
    const ba = document.getElementById('back-articles2');
    if (ba) ba.addEventListener('click', renderArticles);
    pushHistory();
    return;
  }
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">STEP 10 ・ 公開完了</div>
        <h1>この記事は公開されました</h1>
      </div>
      <div class="card">
        <div class="field-grid">
          <div class="k">記事URL</div><div class="v"><a href="#" id="open-media">${state.publishInfo.url}</a></div>
          <div class="k">公開日時</div><div class="v">${new Date(state.publishInfo.publishedAt).toLocaleString('ja-JP')}</div>
          <div class="k">監視状況</div><div class="v">検索順位・流入の監視対象になりました（3.11）</div>
        </div>
        <div class="btn-row">
          <button class="btn navy" id="open-media-btn">公開された記事を見る →</button>
          <button class="btn ghost" id="back-dash2">ダッシュボードに戻る</button>
        </div>
      </div>
    </div>
  `);
  document.getElementById('open-media-btn').addEventListener('click', () => renderMediaPage(state.publishInfo.articleId));
  document.getElementById('open-media').addEventListener('click', (e) => { e.preventDefault(); renderMediaPage(state.publishInfo.articleId); });
  document.getElementById('back-dash2').addEventListener('click', renderDashboard);
  pushHistory();
}

function blockToReaderHtml(block) {
  switch (block.type) {
    case 'image': {
      const isHero = block.role === 'hero';
      return `<img class="art-img ${isHero ? '' : 'inline'}" src="${esc(block.src || placeholderImageDataUri(block.alt || '', isHero ? 900 : 420, isHero ? 340 : 240))}" alt="${esc(block.alt)}"><div class="img-cap">${esc(block.caption || '')}</div>`;
    }
    case 'h2': return `<h2 class="art-h2">${esc(block.text)}</h2>`;
    case 'h3': return `<h3 class="art-h3">${esc(block.text)}</h3>`;
    case 'paragraph': return `<p class="art-p">${esc(block.text)}</p>`;
    case 'list': return `<ul class="art-list">${(block.items || []).map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`;
    case 'quote': return `<div class="art-quote">${esc(block.text)}<cite>${esc(block.cite || '')}</cite></div>`;
    case 'callout': return `<div class="art-callout">💡 ${esc(block.text)}</div>`;
    case 'table': return `<table class="art-table">${block.caption ? `<caption>${esc(block.caption)}</caption>` : ''}<thead><tr>${(block.headers || []).map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${(block.rows || []).map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    case 'cta': {
      const url = safeUrl(block.url);
      const label = esc(block.buttonLabel || '相談する');
      return `<div class="art-cta"><div class="t">${esc(block.text)}</div>${url ? `<a class="cta-btn" href="${esc(url)}" target="_blank" rel="noopener">${label}</a>` : `<button type="button">${label}</button>`}</div>`;
    }
    default: return '';
  }
}

async function renderMediaPage(articleId) {
  state.screen = 'mediaPage';
  app.innerHTML = `<div class="loading-box"><div class="spinner"></div>読み込み中…</div>`;
  let rec;
  try {
    rec = await api(`/api/media/${articleId}`);
  } catch (err) {
    showFatalError(err);
    return;
  }
  const body = rec.blocks.map(blockToReaderHtml).join('');
  app.innerHTML = `
    <div class="media-shell">
      <div class="dev-banner">🧪 これはプロトタイプの疑似メディアページです（実際の一般公開サイトではありません）</div>
      <div class="media-header">
        <span class="logo">${esc(rec.theme?.industry || '')} メディア（デモ）</span>
        <div class="menu"><span>コラム一覧</span><span>会社情報</span><span>お問い合わせ</span></div>
      </div>
      <div class="media-crumbs">ホーム ＞ コラム ＞ ${esc(rec.title)}</div>
      <div class="media-article">
        <div class="cat">外壁塗装コラム</div>
        <h1>${esc(rec.title)}</h1>
        <div class="media-meta"><span>公開日：${new Date(rec.publishedAt).toLocaleDateString('ja-JP')}</span><span>執筆：編集部</span></div>
        ${body}
      </div>
      <div class="media-related">
        <h4>関連記事</h4>
        <div class="items">
          <div class="item">外壁塗装の費用相場について</div>
          <div class="item">外壁塗装は何年ごとに必要か</div>
        </div>
      </div>
      <div class="media-footer">© デモ企業（メディアコンパス極プロトタイプ）</div>
    </div>
    <button class="btn navy" style="position:fixed;bottom:20px;right:20px;z-index:30;" id="back-to-app">← プロトタイプに戻る</button>
  `;
  document.getElementById('back-to-app').addEventListener('click', renderPublishedStatus);
  pushHistory();
}

// ---------------------------------------------------------------
// 記事一覧・監視（公開後）＋「今、直すべき記事」
// ---------------------------------------------------------------
async function renderMonitoring() {
  state.screen = 'monitoring';
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>読み込み中…</div></div>`, { active: false });
  let mine, fixCandidate;
  try {
    ({ mine, fixCandidate } = await api('/api/monitoring'));
  } catch (err) {
    showFatalError(err);
    return;
  }

  const mineHtml = mine.length
    ? mine.map((a) => `<div class="card"><span class="pill ok">監視中</span><h3>${esc(a.title)}</h3><div class="field-grid"><div class="k">公開日時</div><div class="v">${new Date(a.publishedAt).toLocaleString('ja-JP')}</div><div class="k">状態</div><div class="v">${esc(a.status)}</div></div></div>`).join('')
    : '<div class="card">まだ公開した記事がありません。ダッシュボードから記事を作成してみてください。</div>';

  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">記事一覧・監視</div>
        <h1>公開した記事の状態</h1>
        <p>検索順位・流入等を継続的に監視します（3.11）。</p>
      </div>
      ${mineHtml}
      <div class="screen-head" style="margin-top:26px;">
        <div class="eyebrow">今、直すべき記事（デモ用の既存記事）</div>
      </div>
      <div class="card danger-edge clickable" id="fix-card">
        <span class="pill danger">優先度：${esc(fixCandidate.priority)}</span>
        <h3>${esc(fixCandidate.title)}</h3>
        <div class="status-row">
          <span>順位　<b>${fixCandidate.stats.rankBefore}位 → ${fixCandidate.stats.rankNow}位</b></span>
          <span>クリック数　<b>前期間比 ${fixCandidate.stats.ctrChangePct}%</b></span>
        </div>
        <div class="field-grid"><div class="k">判定方針</div><div class="v">順位変動・表示回数など複数指標の変化度合いから「今、直す価値が高い記事」を判定（単純な順位しきい値ではない）</div></div>
        <div class="btn-row"><button class="btn outline small">修正箇所を見る →</button></div>
      </div>
    </div>
  `, { active: false });
  state.fixArticle = fixCandidate;
  document.getElementById('fix-card').addEventListener('click', renderFixDetail);
  pushHistory();
}

async function renderFixDetail() {
  state.screen = 'fixDetail';
  let rec;
  try {
    rec = await api(`/api/fix-candidates/${state.fixArticle.id}`);
  } catch (err) {
    showFatalError(err);
    return;
  }
  state.fixArticle = rec;
  const sectionsHtml = rec.sections.map((s) => `
    <div class="card">
      <h3>${esc(s.heading)}</h3>
      <div class="field-grid">
        <div class="k">なぜ修正か</div><div class="v">${esc(s.issue)}</div>
        <div class="k">推奨対応</div><div class="v">${esc(s.recommendation)}</div>
      </div>
      <div class="btn-row"><button class="btn navy small" data-rewrite="${s.id}">AIでリライトする →</button></div>
      <div id="rewrite-result-${s.id}"></div>
    </div>
  `).join('');

  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">修正箇所</div>
        <h1>${esc(rec.title)}</h1>
        <p>順位低下・情報の陳腐化など複数シグナルから検知した、修正が必要な箇所です。</p>
      </div>
      ${sectionsHtml}
      <div class="btn-row"><button class="btn ghost" id="back-mon">← 一覧に戻る</button></div>
    </div>
  `, { active: false });

  document.getElementById('back-mon').addEventListener('click', renderMonitoring);
  app.querySelectorAll('[data-rewrite]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true; btn.textContent = 'AIが検討中…';
      try {
        const r = await api('/api/rewrite', { body: { sectionId: btn.dataset.rewrite } });
        document.getElementById(`rewrite-result-${btn.dataset.rewrite}`).innerHTML = `
          <div class="missing-box" style="margin-top:10px;">
            <div class="h">修正理由</div>${esc(r.reason)}
            <div class="h" style="margin-top:8px;">参照した情報</div>${esc(r.referencedInfo)}
            <div class="h" style="margin-top:8px;">リライト案</div>${esc(r.rewriteText)}
          </div>`;
        btn.textContent = '再度リライトする';
        btn.disabled = false;
      } catch (e) {
        toast('リライト生成に失敗しました');
        btn.disabled = false;
      }
    });
  });
  pushHistory();
}

// ---------------------------------------------------------------
// ブラウザの戻る/進むボタン対応【新設】：画面名 → 再描画関数のマッピング
// ---------------------------------------------------------------
// ---------------------------------------------------------------
// アカウント・施策のステータス管理（ローカル版）
// ログインしたアカウントごとに、施策（やること）と、その進み具合（ステータス）を管理する。
// ---------------------------------------------------------------
const STATUS_LIST = ['未着手', '対応中', '確認待ち', '完了'];
const STATUS_PILL = { 未着手: 'grey', 対応中: 'gold', 確認待ち: 'blue', 完了: 'ok' };

let measureCache = []; // 取得済みの施策（画面の描画用。保存の正はサーバー側）
let editingId = null; // 編集中の施策
let deletingId = null; // 削除の確認待ちの施策
let measureDraft = { title: '', memo: '', status: '未着手' }; // 登録フォームの入力途中の内容

// ---------------------------------------------------------------
// 記事一覧・リライト（ローカル版）
// 登録済みメディアのWordPressから、投稿済み記事を取り込み、GSCの実績と合わせて「リライト候補」を出す。
// 候補から「リライト施策」を作り、AIがリライト案を作る。保存先は、WordPressの「新しい下書き」。
// ---------------------------------------------------------------
let articlesData = null; // GET /api/articles の結果
let articlesFilter = 'candidates'; // 'candidates' | 'all'
let articlesPage = 1;
const ARTICLES_PER_PAGE = 30;

async function postJson(path, body) {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

const fmtD = (iso) => (iso ? new Date(iso).toLocaleDateString('ja-JP') : '-');
const PRIORITY_PILL = { 高: 'danger', 中: 'gold', 低: 'grey' };

// 現在の登録済みメディアの、作業環境（WordPress・GSCの接続を持つ）を確保して、画面の状態に反映する
async function ensureWorkspace(reg) {
  const e = await api('/api/media/ensure', { body: { registeredId: reg.id } });
  state.mediaId = e.mediaId;
  state.mediaState = 'existing';
  state.registeredMedia = e.registered;
  return e;
}

// 施策管理の中の切り替え：施策一覧 ／ 記事一覧・リライト
function mgmtTabsHtml(active) {
  return `<div class="mtabs">
    <button class="mtab ${active === 'measures' ? 'on' : ''}" data-mtab="measures">施策一覧</button>
    <button class="mtab ${active === 'articles' ? 'on' : ''}" data-mtab="articles">記事一覧・リライト</button>
  </div>`;
}
function bindMgmtTabs() {
  app.querySelectorAll('[data-mtab]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.mtab === 'measures') renderMeasures(); else renderArticles();
  }));
}

// メディアを選ぶ（記事一覧に入るとき、メディアが決まっていない場合）
async function renderArticlesPickMedia() {
  state.screen = 'articlesPick';
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>読み込み中…</div></div>`, { active: false });
  let media;
  try {
    ({ media } = await api('/api/registered-media'));
  } catch (e) { if (!e.authExpired) showFatalError(e); return; }
  const items = media.map((m) => `
    <div class="card clickable" data-reg="${esc(m.id)}">
      <h3>${esc(m.name)}</h3>
      <div style="font-size:12.5px;color:var(--sub);word-break:break-all;">${esc(m.siteUrl)}</div>
    </div>`).join('');
  shell(`
    <div class="wrap">
      ${mgmtTabsHtml('articles')}
      <div class="screen-head">
        <div class="eyebrow">施策管理 ・ 記事一覧・リライト</div>
        <h1>どのメディアの記事を見ますか？</h1>
        <p>登録済みのメディアから選んでください。</p>
      </div>
      ${items || '<div class="card" style="color:var(--sub);font-size:13px;">登録済みのメディアがありません。「既存メディアを分析する」から、メディアを登録してください。</div>'}
    </div>
  `, { active: false });
  bindMgmtTabs();
  app.querySelectorAll('[data-reg]').forEach((c) => c.addEventListener('click', async () => {
    const reg = media.find((m) => m.id === c.dataset.reg);
    state.registeredMedia = reg;
    renderArticles();
  }));
  pushHistory();
}

async function renderArticles() {
  state.screen = 'articles';
  if (!state.registeredMedia) { renderArticlesPickMedia(); return; }
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>記事一覧を読み込んでいます…</div></div>`, { active: false });
  try {
    await ensureWorkspace(state.registeredMedia);
    articlesData = await api(`/api/articles?mediaId=${encodeURIComponent(state.mediaId)}`);
  } catch (e) {
    if (e.authExpired) return;
    state.registeredMedia = null; // 登録が削除された等
    renderArticlesPickMedia();
    return;
  }
  articlesPage = 1;
  drawArticles();
  pushHistory();
}

function metricLine(cur, prev) {
  if (!cur) return '<span style="color:var(--sub);">検索実績：なし（直近28日）</span>';
  const diff = (a, b, goodWhenUp = true, unit = '') => {
    if (!prev || prev[b] == null || cur[a] == null) return '';
    const d = Math.round((cur[a] - prev[b]) * 10) / 10;
    if (d === 0) return '';
    const good = goodWhenUp ? d > 0 : d < 0;
    return ` <span style="color:${good ? 'var(--ok)' : 'var(--danger)'};">(${d > 0 ? '+' : ''}${d}${unit})</span>`;
  };
  return `表示 ${cur.impressions.toLocaleString()}回${diff('impressions', 'impressions')}　クリック ${cur.clicks.toLocaleString()}回${diff('clicks', 'clicks')}　クリック率 ${cur.ctr}%${diff('ctr', 'ctr', true, '%')}　平均順位 ${cur.position}位${diff('position', 'position', false)}`;
}

function drawArticles() {
  const d = articlesData;
  const all = d.articles;
  const cands = all.filter((a) => a.candidate && a.candidate.priority);
  const list = articlesFilter === 'candidates' ? cands : all;
  const pages = Math.max(1, Math.ceil(list.length / ARTICLES_PER_PAGE));
  if (articlesPage > pages) articlesPage = pages;
  const slice = list.slice((articlesPage - 1) * ARTICLES_PER_PAGE, articlesPage * ARTICLES_PER_PAGE);
  const per = d.periods ? `${d.periods.cur.startDate}〜${d.periods.cur.endDate}（比較：その前の28日）` : null;

  const rows = slice.map((a) => {
    const rw = d.rewrites[a.id];
    const c = a.candidate || {};
    return `<div class="card" data-article="${a.id}">
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        ${c.priority ? `<span class="pill ${PRIORITY_PILL[c.priority]}">リライト候補：${esc(c.priority)}</span>` : '<span class="pill grey">候補なし</span>'}
        ${rw ? `<span class="pill ${rw.status === '完了' ? 'ok' : 'blue'}">リライト施策：${esc(rw.status)}</span>` : ''}
        <span style="font-size:11px;color:var(--sub);">公開 ${esc(fmtD(a.date))}／更新 ${esc(fmtD(a.modified))}</span>
      </div>
      <h3 style="margin:6px 0;"><a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.title)}</a></h3>
      <div style="font-size:12.5px;color:var(--sub);">${d.periods ? metricLine(a.cur, a.prev) : '検索実績：未取得'}</div>
      ${c.reasons && c.reasons.length ? `<ul class="reason-list" style="margin-top:6px;">${c.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}
      <div class="btn-row">
        ${rw ? '<button class="btn outline small" data-act="view">施策を見る</button>' : ''}
        <button class="btn navy small" data-act="rewrite">${rw ? 'もう一度リライト案を作る' : 'この記事をリライトする →'}</button>
      </div>
    </div>`;
  }).join('');

  shell(`
    <div class="wrap">
      ${mgmtTabsHtml('articles')}
      <div class="screen-head">
        <div class="eyebrow">施策管理 ・ 記事一覧・リライト</div>
        <h1>${esc(d.media.name)} の記事</h1>
        <p>投稿済みの記事を、検索実績と照らし合わせて、リライトの候補を出します。</p>
      </div>
      <div class="card">
        <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;">
          <button class="btn navy small" id="art-sync">${d.syncedAt ? '最新の状態に更新する' : '記事を取り込む（WordPress＋GSC）'}</button>
          <button class="btn ghost small" id="art-switch">メディアを切り替える</button>
          <span style="font-size:11.5px;color:var(--sub);">${d.syncedAt ? `最終取り込み：${esc(new Date(d.syncedAt).toLocaleString('ja-JP'))}　${all.length}本` : 'まだ記事を取り込んでいません。'}${per ? `<br>検索実績の期間：${esc(per)}` : ''}</span>
        </div>
        ${d.note ? `<div class="missing-box" style="margin-top:10px;">${esc(d.note)}</div>` : ''}
        <div id="art-error" style="color:var(--danger);font-size:12.5px;margin-top:8px;"></div>
      </div>
      ${all.length ? `
      <div class="chips">
        <button class="chip ${articlesFilter === 'candidates' ? 'on' : ''}" data-filter="candidates">リライト候補（${cands.length}）</button>
        <button class="chip ${articlesFilter === 'all' ? 'on' : ''}" data-filter="all">すべての記事（${all.length}）</button>
      </div>
      ${rows || '<div class="card" style="color:var(--sub);font-size:13px;">この条件に当てはまる記事はありません。</div>'}
      ${pages > 1 ? `<div class="btn-row"><button class="btn ghost small" id="art-prev" ${articlesPage <= 1 ? 'disabled' : ''}>← 前へ</button><span style="align-self:center;font-size:12px;color:var(--sub);">${articlesPage} / ${pages}ページ</span><button class="btn ghost small" id="art-next" ${articlesPage >= pages ? 'disabled' : ''}>次へ →</button></div>` : ''}` : ''}
    </div>
  `, { active: false });

  document.getElementById('art-sync').addEventListener('click', syncArticles);
  document.getElementById('art-switch').addEventListener('click', () => { state.registeredMedia = null; renderArticlesPickMedia(); });
  bindMgmtTabs();
  app.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => { articlesFilter = b.dataset.filter; articlesPage = 1; drawArticles(); }));
  const prev = document.getElementById('art-prev');
  const next = document.getElementById('art-next');
  if (prev) prev.addEventListener('click', () => { articlesPage -= 1; drawArticles(); window.scrollTo(0, 0); });
  if (next) next.addEventListener('click', () => { articlesPage += 1; drawArticles(); window.scrollTo(0, 0); });
  app.querySelectorAll('[data-article]').forEach((card) => {
    const id = Number(card.dataset.article);
    const art = all.find((a) => a.id === id);
    card.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.act === 'rewrite') startRewrite(art, { force: !!d.rewrites[id] && d.rewrites[id].status !== '完了' });
      else if (b.dataset.act === 'view') showMeasureById(d.rewrites[id].measureId);
    }));
  });
}

async function syncArticles() {
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>WordPressから記事を取り込み、GSCの実績と照らし合わせています…<br><span style="font-size:11.5px;color:var(--sub);">記事の数によって、数十秒かかることがあります</span></div></div>`, { active: false });
  let r;
  try { r = await postJson('/api/articles/sync', { mediaId: state.mediaId }); } catch (e) { if (!e.authExpired) showFatalError(e); return; }
  if (!r.ok) {
    await renderArticles();
    const errEl = document.getElementById('art-error');
    if (r.data.error === 'wordpress_not_connected') {
      errEl.innerHTML = 'このメディアは、まだWordPressに接続されていません。記事を取り込むには、接続が必要です。 <a href="#" id="art-connect-wp">WordPressと接続する →</a>';
      document.getElementById('art-connect-wp').addEventListener('click', (e) => { e.preventDefault(); state.wpConnectContext = 'articles'; renderWordpressConnect(); });
    } else {
      errEl.textContent = r.data.error || '取り込めませんでした';
    }
    return;
  }
  await renderArticles();
  toast(`${r.data.count}本の記事を取り込みました（リライト候補：${r.data.candidates}本）`);
}

// ---- リライト案の作成 ----
async function startRewrite(article, { force = false } = {}) {
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>AIが、リライト案を作成しています…<br><span style="font-size:11.5px;color:var(--sub);">記事の内容と検索実績を読み取って、全文をリライトします（30秒〜1分ほどかかります）</span></div></div>`, { active: false });
  let r;
  try { r = await postJson('/api/rewrite/start', { mediaId: state.mediaId, articleId: article.id, force }); } catch (e) { if (!e.authExpired) showFatalError(e); return; }
  if (!r.ok) {
    await renderArticles();
    const errEl = document.getElementById('art-error');
    if (errEl) errEl.textContent = r.data.error === 'wordpress_not_connected' ? 'WordPressに接続されていません' : (r.data.error || 'リライト案を作成できませんでした');
    return;
  }
  renderRewriteResult(r.data.measure);
}

async function showMeasureById(measureId) {
  let measures;
  try { ({ measures } = await api('/api/measures')); } catch (e) { if (!e.authExpired) showFatalError(e); return; }
  const m = measures.find((x) => x.id === measureId);
  if (m) renderRewriteResult(m);
}

function renderRewriteResult(m) {
  state.screen = 'rewriteResult';
  state.rewriteMeasureId = m.id;
  const p = m.proposal;
  if (!p) { renderMeasures(); return; }
  const changes = (p.changes || []).map((c) => `
    <div class="info-box"><div class="h">${esc(c.area || '修正ポイント')}</div>
      <div><b>問題：</b>${esc(c.issue)}</div><div><b>対応：</b>${esc(c.action)}</div></div>`).join('');
  const queries = (p.queries || []).map((q) => `<tr style="border-top:1px solid var(--line);"><td style="padding:4px 6px;">${esc(q.query)}</td><td>${q.impressions}</td><td>${q.clicks}</td><td>${q.position}</td></tr>`).join('');
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">リライト施策</div>
        <h1>リライト案ができました</h1>
        <p>対象の記事：<a href="${esc(m.article.url)}" target="_blank" rel="noopener">${esc(m.article.title)}</a>　<span class="pill ${m.status === '完了' ? 'ok' : 'blue'}">施策のステータス：${esc(m.status)}</span></p>
      </div>
      <div class="card">
        <h3 style="margin:0 0 6px;">リライトが必要と判断した理由</h3>
        <ul class="reason-list">${(m.reasons || []).map((r) => `<li>${esc(r)}</li>`).join('') || '<li>定期的な見直し</li>'}</ul>
        <h3 style="margin:14px 0 6px;">AIの診断</h3>
        <div class="info-box">${esc(p.diagnosis)}</div>
        <h3 style="margin:14px 0 6px;">方向性・方針・一次情報の反映</h3>
        ${p.used ? `<div class="info-box"><div class="h">AIに渡した材料</div>方向性のテーマ領域 ${p.used.areas}件 ／ 今後の方針 ${p.used.intent ? 'あり' : 'なし'} ／ 会社の情報 ${p.used.profile ? 'あり' : 'なし'} ／ 一次情報 ${p.used.primary}件${p.alignment ? `<div style="margin-top:6px;">${esc(p.alignment)}</div>` : ''}</div>`
          : '<div style="font-size:12.5px;color:var(--sub);">このリライト案は、方向性や一次情報を渡す前の仕組みで作ったものです。「リライト案を作り直す」を押すと、反映した案になります。</div>'}
        <h3 style="margin:14px 0 6px;">直すポイント</h3>
        ${changes || '<div style="font-size:12.5px;color:var(--sub);">（なし）</div>'}
        <h3 style="margin:14px 0 6px;">タイトル案・説明文案</h3>
        <div class="field-grid">
          <div class="k">タイトル案</div><div class="v">${esc(p.titleSuggestion)} <button class="btn ghost small" id="rw-copy-title" type="button">コピー</button></div>
          <div class="k">説明文案</div><div class="v">${esc(p.metaDescription)} <button class="btn ghost small" id="rw-copy-meta" type="button">コピー</button></div>
        </div>
        ${queries ? `<h3 style="margin:14px 0 6px;">この記事に流入している検索クエリ（直近28日）</h3><div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:12px;"><tr style="text-align:left;color:var(--sub);"><th style="padding:4px 6px;">クエリ</th><th>表示</th><th>クリック</th><th>順位</th></tr>${queries}</table></div>` : ''}
        <div style="font-size:11.5px;color:var(--sub);margin-top:10px;">※リライト案の全文は、次の画面で、確認・編集できます。数値・制度・日付などは、AIが断定せず、「【要確認】」として示しています。必ず、人が確認してください。</div>
        <div class="btn-row">
          <button class="btn gold" id="rw-open">リライト案を編集して、WordPressに下書き保存 →</button>
          <button class="btn outline" id="rw-redo">リライト案を作り直す</button>
          <button class="btn ghost" id="rw-measures">施策管理へ</button>
          <button class="btn ghost" id="rw-back">← 記事一覧へ</button>
        </div>
      </div>
    </div>
  `, { active: false });
  document.getElementById('rw-copy-title').addEventListener('click', () => copyText(p.titleSuggestion));
  document.getElementById('rw-copy-meta').addEventListener('click', () => copyText(p.metaDescription));
  document.getElementById('rw-open').addEventListener('click', () => openRewriteEditor(m));
  document.getElementById('rw-redo').addEventListener('click', () => startRewrite({ id: m.article.wpId }, { force: true }));
  document.getElementById('rw-measures').addEventListener('click', renderMeasures);
  document.getElementById('rw-back').addEventListener('click', renderArticles);
  pushHistory();
}

// リライト案を、記事の編集画面（画像の自動生成・ボタンのリンク設定・WordPress下書き保存）で開く
async function openRewriteEditor(m) {
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>編集画面を開いています…</div></div>`, { active: false });
  try {
    if (!state.registeredMedia || state.registeredMedia.id !== m.regId) await ensureWorkspace({ id: m.regId });
  } catch (e) { if (!e.authExpired) showFatalError(e); return; }
  let r;
  try { r = await postJson('/api/rewrite/session', { mediaId: state.mediaId, measureId: m.id }); } catch (e) { if (!e.authExpired) showFatalError(e); return; }
  if (!r.ok) { toast(r.data.error || '開けませんでした'); renderMeasures(); return; }
  state.sessionId = r.data.sessionId;
  state.theme = r.data.theme;
  state.article = r.data.article;
  state.rewriteMeasureId = m.id;
  state.rewriteArticle = r.data.measure.article;
  state.wordpressConnected = true; // リライトは、WordPressに接続したメディアで行う（接続が切れていれば、保存時に、接続画面が出る）
  state.wordpressReal = true;
  state.publishInfo = null;
  state.autoImagesFor = null; // 画像が未生成なら、自動生成を始める
  await loadMediaLinks();
  applyDefaultCtaLink();
  state.screen = 'articleEdit';
  renderArticleEdit();
}

// ---------------------------------------------------------------
// 施策管理（リライト施策の表示・操作・効果測定）
// ---------------------------------------------------------------
function effectHtml(m) {
  const b = m.baseline;
  const last = (m.effects || [])[m.effects.length - 1];
  const num = (x, unit = '') => (x == null ? '-' : `${x.toLocaleString ? x.toLocaleString() : x}${unit}`);
  const sign = (d, goodWhenUp, unit = '') => {
    if (d == null) return '-';
    if (d === 0) return '±0';
    const good = goodWhenUp ? d > 0 : d < 0;
    return `<span style="color:${good ? 'var(--ok)' : 'var(--danger)'};font-weight:700;">${d > 0 ? '+' : ''}${d}${unit}</span>`;
  };
  let html = '';
  if (b) html += `<div style="font-size:11.5px;color:var(--sub);margin-top:6px;">リライト前の実績（施策を作った時点・直近28日${b.period ? `：${esc(b.period.startDate)}〜${esc(b.period.endDate)}` : ''}）：表示 ${num(b.impressions)}回／クリック ${num(b.clicks)}回／クリック率 ${num(b.ctr, '%')}／平均順位 ${num(b.position, '位')}</div>`;
  if (last) {
    const a = last.after;
    const d = last.delta || {};
    html += `<div style="overflow-x:auto;margin-top:8px;"><table style="width:100%;border-collapse:collapse;font-size:12px;">
      <tr style="text-align:left;color:var(--sub);"><th style="padding:4px 6px;">効果測定（${esc(fmtD(last.measuredAt))}）</th><th>リライト前</th><th>直近28日</th><th>変化</th></tr>
      <tr style="border-top:1px solid var(--line);"><td style="padding:4px 6px;">表示回数</td><td>${num(b && b.impressions)}</td><td>${num(a.impressions)}</td><td>${sign(d.impressions, true)}</td></tr>
      <tr style="border-top:1px solid var(--line);"><td style="padding:4px 6px;">クリック数</td><td>${num(b && b.clicks)}</td><td>${num(a.clicks)}</td><td>${sign(d.clicks, true)}</td></tr>
      <tr style="border-top:1px solid var(--line);"><td style="padding:4px 6px;">クリック率</td><td>${num(b && b.ctr, '%')}</td><td>${num(a.ctr, '%')}</td><td>${sign(d.ctr, true, '%')}</td></tr>
      <tr style="border-top:1px solid var(--line);"><td style="padding:4px 6px;">平均順位</td><td>${num(b && b.position, '位')}</td><td>${num(a.position, '位')}</td><td>${sign(d.position, false)}（マイナスが改善）</td></tr>
    </table></div>
    <div style="font-size:11px;color:var(--sub);margin-top:4px;">${last.daysSinceRewrite == null ? '※「完了」にした日が記録されていないため、リライトからの日数は不明です。' : last.daysSinceRewrite < 14 ? `※リライト（完了）から${last.daysSinceRewrite}日です。検索順位の変化には時間がかかるため、参考値です。` : `リライト（完了）から${last.daysSinceRewrite}日たっています。`}</div>`;
  }
  return html;
}

function rewriteExtrasHtml(m) {
  const a = m.article || {};
  return `<div class="rw-box" style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:#fafbfd;">
    <div style="font-size:12.5px;"><span class="pill blue">リライト</span> 対象の記事：<a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.title)}</a>${m.mediaName ? `（${esc(m.mediaName)}）` : ''}</div>
    ${(m.reasons || []).length ? `<ul class="reason-list" style="margin-top:4px;">${m.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}
    ${m.draft ? `<div style="font-size:12px;margin-top:4px;">WordPressの下書き：<a href="${esc(m.draft.editUrl)}" target="_blank" rel="noopener">管理画面で開く</a>（保存：${esc(fmtD(m.draft.savedAt))}）</div>` : ''}
    ${m.rewrittenAt ? `<div style="font-size:12px;margin-top:2px;">リライト（完了）した日：${esc(fmtD(m.rewrittenAt))}</div>` : ''}
    ${effectHtml(m)}
    <div class="btn-row" style="margin-top:8px;">
      ${m.hasRewrite ? '<button class="btn outline small" data-rw="view">リライト案を見る</button><button class="btn navy small" data-rw="edit">編集して下書き保存</button>' : '<button class="btn navy small" data-rw="create">リライト案を作る</button>'}
      <button class="btn ghost small" data-rw="effect">効果を測定する</button>
    </div>
    ${m.status !== '完了' ? '<div style="font-size:11px;color:var(--sub);margin-top:4px;">リライトを公開したら、ステータスを「完了」にしてください（効果測定の基準日になります）。</div>' : ''}
  </div>`;
}

function bindRewriteActions(card, id) {
  const m = measureCache.find((x) => x.id === id);
  if (!m || m.kind !== 'rewrite') return;
  card.querySelectorAll('[data-rw]').forEach((b) => b.addEventListener('click', async () => {
    const act = b.dataset.rw;
    try {
      if (!state.registeredMedia || state.registeredMedia.id !== m.regId) await ensureWorkspace({ id: m.regId });
    } catch (e) { if (!e.authExpired) toast('このメディアの登録が見つかりません（削除された可能性があります）'); return; }
    if (act === 'view') renderRewriteResult(m);
    else if (act === 'edit') openRewriteEditor(m);
    else if (act === 'create') startRewrite({ id: m.article.wpId });
    else if (act === 'effect') {
      b.disabled = true;
      b.textContent = '測定しています…';
      try {
        const r = await postJson(`/api/measures/${m.id}/effect`, { mediaId: state.mediaId });
        if (!r.ok) { toast(r.data.error || '測定できませんでした'); b.disabled = false; b.textContent = '効果を測定する'; return; }
        measureCache = measureCache.map((x) => (x.id === m.id ? { ...x, ...r.data.measure } : x));
        drawMeasures();
        toast('効果を測定しました');
      } catch (e) { if (!e.authExpired) toast('測定できませんでした'); }
    }
  }));
}

async function measureApi(method, path, body) {
  const res = await fetch(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    // ログインの有効期限切れ（サーバー再起動など）
    state.user = null;
    renderAuth('ログインの有効期限が切れました。もう一度ログインしてください');
    const e = new Error('login_required');
    e.handled = true;
    throw e;
  }
  if (!res.ok) throw new Error(data.error || '処理に失敗しました');
  return data;
}

function renderAuth(message) {
  state.screen = 'auth';
  const isReg = state.authMode === 'register';
  shell(`
    <div class="wrap" style="max-width:520px;">
      <div class="screen-head">
        <div class="eyebrow">アカウント</div>
        <h1>${isReg ? 'アカウントを作成' : 'ログイン'}</h1>
        <p>ご利用にはアカウントが必要です。ログインすると、アカウントごとに、メディアの分析や施策のステータスを管理できます。</p>
      </div>
      <div class="card">
        <form class="auth-form" id="auth-form" autocomplete="on">
          <label style="display:block;font-size:12.5px;font-weight:700;color:var(--sub);margin-bottom:4px;">ユーザー名</label>
          <input id="auth-username" type="text" autocomplete="username" placeholder="半角の英数字（3〜50文字）" style="margin-bottom:12px;">
          <label style="display:block;font-size:12.5px;font-weight:700;color:var(--sub);margin-bottom:4px;">パスワード</label>
          <input id="auth-password" type="password" autocomplete="${isReg ? 'new-password' : 'current-password'}" placeholder="${isReg ? '8文字以上' : ''}">
          <div id="auth-error" style="color:var(--danger);font-size:12.5px;margin:10px 0 0;">${esc(message || '')}</div>
          <div class="btn-row">
            <button class="btn navy" type="submit" id="auth-submit">${isReg ? 'アカウントを作成する' : 'ログイン'}</button>
            ${state.registrationOpen ? `<button class="btn ghost" type="button" id="auth-toggle">${isReg ? 'ログインへ' : '新しくアカウントを作る'}</button>` : ''}
          </div>
        </form>
        <div style="font-size:11px;color:var(--sub);margin-top:12px;">${state.registrationOpen ? '※このパソコンの中（data フォルダ）にだけ保存されます。パスワードは、読み取れない形（ハッシュ）にして保存します。' : '※アカウントは、管理者が発行します。お持ちでない場合は、管理者にお問い合わせください。パスワードは、読み取れない形（ハッシュ）にして保存します。'}</div>
      </div>
    </div>
  `, { active: false });
  const authToggle = document.getElementById('auth-toggle');
  if (authToggle) authToggle.addEventListener('click', () => { state.authMode = isReg ? 'login' : 'register'; renderAuth(); });
  document.getElementById('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('auth-error');
    const btn = document.getElementById('auth-submit');
    errEl.textContent = '';
    btn.disabled = true;
    try {
      const res = await fetch(isReg ? '/api/auth/register' : '/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: document.getElementById('auth-username').value, password: document.getElementById('auth-password').value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { errEl.textContent = data.error || 'ログインできませんでした'; return; }
      location.reload(); // 前のアカウントの作業内容が残らないよう、画面の状態を作り直して「メディアを選ぶ」画面へ
    } catch (err) {
      errEl.textContent = 'サーバーに接続できませんでした';
    } finally {
      btn.disabled = false;
    }
  });
  pushHistory();
}

async function renderMeasures() {
  state.screen = 'measures';
  if (!state.user) { renderAuth(); return; }
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>読み込み中…</div></div>`, { active: false });
  try {
    ({ measures: measureCache } = await measureApi('GET', '/api/measures'));
  } catch (e) {
    if (!e.handled) showFatalError(e);
    return;
  }
  editingId = null;
  deletingId = null;
  drawMeasures();
  pushHistory();
}

// 描画前に、登録フォームの入力途中の内容を覚えておく（一覧の操作で再描画しても、消えないように）
function captureMeasureDraft() {
  const t = document.getElementById('m-title');
  if (t) measureDraft = { title: t.value, memo: document.getElementById('m-memo').value, status: '未着手' };
}

function drawMeasures({ keepDraft = true } = {}) {
  if (keepDraft) captureMeasureDraft(); // 登録直後は、入力欄を空に戻したいので、画面上の内容を取り込まない
  const filter = state.measuresFilter || 'all';
  const counts = Object.fromEntries(STATUS_LIST.map((s) => [s, measureCache.filter((m) => m.status === s).length]));
  const list = measureCache.filter((m) => filter === 'all' || m.status === filter);
  const fmt = (iso) => new Date(iso).toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const options = (cur) => STATUS_LIST.map((s) => `<option value="${s}" ${s === cur ? 'selected' : ''}>${s}</option>`).join('');

  const items = list.map((m) => {
    if (m.id === editingId) {
      return `<div class="card measure" data-id="${m.id}">
        <input class="m-edit-title" type="text" maxlength="100" value="${esc(m.title)}" style="width:100%;font-family:inherit;font-size:14px;padding:7px 10px;border:1px solid var(--line);border-radius:8px;box-sizing:border-box;">
        <textarea class="m-edit-memo" rows="3" maxlength="2000" style="width:100%;font-family:inherit;font-size:13px;padding:7px 10px;border:1px solid var(--line);border-radius:8px;box-sizing:border-box;">${esc(m.memo)}</textarea>
        <div class="btn-row" style="margin-top:4px;"><button class="btn navy small" data-act="save">保存</button><button class="btn ghost small" data-act="cancel">キャンセル</button></div>
      </div>`;
    }
    return `<div class="card measure" data-id="${m.id}">
      <div class="top">
        <div class="title">${esc(m.title)}</div>
        <span class="pill ${STATUS_PILL[m.status]}">${esc(m.status)}</span>
        <select data-act="status" aria-label="ステータスを変更">${options(m.status)}</select>
      </div>
      ${m.kind === 'rewrite' ? rewriteExtrasHtml(m) : (m.memo ? `<div class="memo">${esc(m.memo)}</div>` : '')}
      <div class="meta">登録：${fmt(m.createdAt)} ／ 更新：${fmt(m.updatedAt)}</div>
      <div class="btn-row" style="margin-top:2px;">
        ${m.id === deletingId
          ? '<span style="font-size:12.5px;color:var(--danger);align-self:center;">この施策を削除します。元に戻せません。</span><button class="btn danger-outline small" data-act="delete-yes">削除する</button><button class="btn ghost small" data-act="delete-no">やめる</button>'
          : '<button class="btn ghost small" data-act="edit">編集</button><button class="btn ghost small" data-act="delete">削除</button>'}
      </div>
    </div>`;
  }).join('');

  shell(`
    <div class="wrap">
      ${mgmtTabsHtml('measures')}
      <div class="screen-head">
        <div class="eyebrow">施策管理</div>
        <h1>施策のステータス管理</h1>
        <p>ログイン中のアカウント（<b>${esc(state.user.username)}</b>）の施策だけが表示されます。 <a href="#" id="m-logout">ログアウト</a></p>
      </div>
      <div class="card m-form">
        <h3 style="margin:0 0 8px;">施策を登録する</h3>
        <div class="row"><input id="m-title" type="text" maxlength="100" placeholder="施策名（例：費用相場の記事をリライトする）" value="${esc(measureDraft.title)}"></div>
        <div class="row"><textarea id="m-memo" rows="2" maxlength="2000" placeholder="メモ（任意）">${esc(measureDraft.memo)}</textarea></div>
        <div class="row" style="align-items:center;">
          <button class="btn navy small" id="m-add">登録する</button>
          <span style="font-size:11.5px;color:var(--sub);">登録した施策は「未着手」から始まります。ステータスは、一覧の各施策で変更できます。</span>
        </div>
      </div>
      <div class="chips">
        <button class="chip ${filter === 'all' ? 'on' : ''}" data-filter="all">すべて（${measureCache.length}）</button>
        ${STATUS_LIST.map((s) => `<button class="chip ${filter === s ? 'on' : ''}" data-filter="${s}">${s}（${counts[s]}）</button>`).join('')}
      </div>
      ${items || `<div class="card" style="color:var(--sub);font-size:13px;">${measureCache.length ? 'この条件に当てはまる施策はありません。' : 'まだ施策が登録されていません。上のフォームから登録してください。'}</div>`}
    </div>
  `, { active: false });
  bindMgmtTabs();

  document.getElementById('m-logout').addEventListener('click', async (e) => {
    e.preventDefault();
    await fetch('/api/auth/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    location.reload(); // ログイン画面に戻る（作業内容も消す）
  });
  document.getElementById('m-add').addEventListener('click', addMeasure);
  document.getElementById('m-title').addEventListener('keydown', (e) => { if (e.key === 'Enter') addMeasure(); });
  app.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => { state.measuresFilter = b.dataset.filter; drawMeasures(); }));
  app.querySelectorAll('.measure').forEach((card) => {
    const id = card.dataset.id;
    bindRewriteActions(card, id);
    card.querySelectorAll('[data-act]').forEach((el) => {
      const act = el.dataset.act;
      if (act === 'status') el.addEventListener('change', () => updateMeasure(id, { status: el.value }, `ステータスを「${el.value}」に変更しました`));
      else el.addEventListener('click', () => {
        if (act === 'edit') { editingId = id; drawMeasures(); }
        else if (act === 'cancel') { editingId = null; drawMeasures(); }
        else if (act === 'save') updateMeasure(id, { title: card.querySelector('.m-edit-title').value, memo: card.querySelector('.m-edit-memo').value }, '変更を保存しました', true);
        else if (act === 'delete') { deletingId = id; drawMeasures(); }
        else if (act === 'delete-no') { deletingId = null; drawMeasures(); }
        else if (act === 'delete-yes') deleteMeasure(id);
      });
    });
  });
}

async function addMeasure() {
  captureMeasureDraft();
  if (!measureDraft.title.trim()) { toast('施策名を入力してください'); return; }
  try {
    const { measure } = await measureApi('POST', '/api/measures', measureDraft);
    measureCache.unshift(measure);
    measureDraft = { title: '', memo: '', status: '未着手' };
    drawMeasures({ keepDraft: false });
    toast('施策を登録しました');
  } catch (e) {
    if (!e.handled) toast(e.message);
  }
}

async function updateMeasure(id, patch, message, leaveEdit) {
  try {
    const { measure } = await measureApi('PUT', `/api/measures/${id}`, patch);
    measureCache = measureCache.map((m) => (m.id === id ? measure : m)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (leaveEdit) editingId = null;
    drawMeasures();
    toast(message);
  } catch (e) {
    if (!e.handled) { toast(e.message); drawMeasures(); }
  }
}

async function deleteMeasure(id) {
  try {
    await measureApi('DELETE', `/api/measures/${id}`);
    measureCache = measureCache.filter((m) => m.id !== id);
    deletingId = null;
    drawMeasures();
    toast('施策を削除しました');
  } catch (e) {
    if (!e.handled) toast(e.message);
  }
}

const SCREEN_RENDERERS = {
  mediaState: renderMediaState,
  understandExistingForm: renderExistingUnderstand,
  gscConnect: renderGscConnect,
  gscSites: renderGscSites,
  gscError: () => renderGscError(state.gscErrorMessage || ''),
  wordpressConnect: renderWordpressConnect,
  understandExistingResult: renderExistingAnalysisResult,
  crawlError: () => renderCrawlError(state.crawlErrorMessage || ''),
  understandNewForm: renderNewBusinessForm,
  understandNewHearing: renderNewHearing,
  directionConfirm: renderDirectionConfirm,
  infoLibrary: renderInfoLibrary,
  directionIntent: renderDirectionIntent,
  direction: renderDirectionSummary,
  dashboard: renderDashboard,
  themeDetail: renderThemeDetail,
  primaryInfo: renderPrimaryInfo,
  hearing: renderHearing,
  outline: renderOutline,
  articleEdit: renderArticleEdit,
  published: renderPublishedStatus,
  publishError: () => renderPublishError(state.publishErrorMessage || ''),
  export: renderExport,
  articles: renderArticles,
  articlesPick: renderArticlesPickMedia,
  rewriteResult: () => { if (state.rewriteMeasureId) showMeasureById(state.rewriteMeasureId); else renderArticles(); },
  mediaChoice: renderMediaChoice,
  mediaRegister: renderMediaRegister,
  mediaList: renderMediaList,
  workLost: renderWorkLost,
  mediaPage: () => renderMediaPage(state.publishInfo && state.publishInfo.articleId),
  monitoring: renderMonitoring,
  fixDetail: renderFixDetail,
  settings: renderSettings,
  report: renderReport,
  setupHearing: () => renderSetupHearing(),
  measures: renderMeasures,
  auth: () => renderAuth(),
};

window.addEventListener('popstate', (e) => {
  if (!e.state) return;
  isRestoringHistory = true;
  Object.assign(state, e.state.snapshot);
  const renderFn = SCREEN_RENDERERS[e.state.screen];
  if (renderFn) renderFn();
  isRestoringHistory = false;
});

// 起動時にAI連携の有効/無効を取得してから最初の画面を描画する（バッジの表示を正しくするため）
(async () => {
  try {
    const { aiEnabled, aiLabel, aiImageLabel, gscEnabled } = await api('/api/themes');
    state.aiEnabled = !!aiEnabled;
    if (aiLabel) state.aiLabel = aiLabel;
    if (aiImageLabel) state.aiImageLabel = aiImageLabel;
    state.gscEnabled = !!gscEnabled;
    const me = await api('/api/auth/me');
    state.accountsEnabled = !!me.enabled;
    state.registrationOpen = me.registration !== false; // 公開版は、自己登録が閉じている（管理者が発行する）
    if (!state.registrationOpen) state.authMode = 'login';
    state.user = me.user;
  } catch (e) { /* サーバー未接続でも最初の画面は表示する */ }
  if (state.accountsEnabled && !state.user) renderAuth(); // アカウント機能が有効なときは、ログイン（アカウント作成）が必須
  else if (!handleGscReturn() && !restoreAfterReload()) renderMediaState();
})();

// ページを更新（再読み込み）したときは、最初の画面に戻さず、今の画面のまま、最新の状態を表示する。
// 履歴に残っている画面と入力内容を戻し、一覧や設定などは、画面を描き直す際にサーバーから最新を取得し直す。
function restoreAfterReload() {
  const h = history.state;
  const renderFn = h && h.snapshot && SCREEN_RENDERERS[h.screen];
  if (!renderFn || h.screen === 'auth') return false;
  const snap = h.snapshot;
  // ログインし直して別のアカウントになっていたら、前の人の画面は出さない
  if ((snap.user && snap.user.id) !== (state.user && state.user.id)) return false;
  const fresh = { aiEnabled: state.aiEnabled, aiLabel: state.aiLabel, aiImageLabel: state.aiImageLabel, gscEnabled: state.gscEnabled, accountsEnabled: state.accountsEnabled, user: state.user };
  Object.assign(state, snap, fresh);
  replaceNextHistory = true;
  setTimeout(() => { replaceNextHistory = false; }, 20000);
  isRestoringHistory = false;
  renderFn();
  return true;
}
