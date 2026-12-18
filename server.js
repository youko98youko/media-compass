// メディアコンパス極 ― UX検証用プロトタイプ サーバー
// 本番仕様ではありません。仕様書「AIエージェント向けコーディング仕様書_v1」を根拠に、
// UXの流れ（テーマ提示→一次情報→AIヒアリング→記事生成→装飾→公開→監視）を
// 実際に操作できる形で検証するためのものです。
//
// 起動方法:
//   1) npm install
//   2) .env.example を .env にコピーし、必要なら OPENAI_API_KEY を設定
//   3) npm start
//   4) http://localhost:3000 を開く
//
// OPENAI_API_KEY が未設定でも「シミュレーションモード」で全ステップを最後まで
// 操作できます（AI呼び出しの代わりにテンプレート応答を返します。回答内容は反映されます）。

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const { crawlSite } = require('./crawler');
const gsc = require('./gsc');
const images = require('./images');
const wordpress = require('./wordpress');
const rewrite = require('./rewrite');
const primary = require('./primary');
const setupHearing = require('./setup-hearing');
const report = require('./report');
const crypto = require('crypto');

const app = express();
app.set('trust proxy', true); // Render等のプロキシ配下でも、https/ホスト名を正しく取得する（GSC連携のリダイレクトURI用）
app.use(express.json({ limit: '1mb' }));
const accounts = require('./accounts');
accounts.install(app); // アカウント（ログイン）と、施策のステータス管理（ローカル版のみ）
app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'media-compass-saas-prototype.html'));
});

const PORT = process.env.PORT || 3000;
const gemini = require('./gemini');
const keywords = require('./keywords');
// AIの分担：
//   ・最初の文章（ヒアリング・構成・記事本文・リライト）… OpenAI（ChatGPT）。キーがなければGemini
//   ・仕上げ（記事の校正）と、挿入画像の生成（Nano Banana）… Gemini。GEMINI_API_KEY があるとき
// 環境変数 AI_TEXT_PROVIDER=gemini で、最初の文章もGeminiにできる。AI_IMAGE_PROVIDER=openai で、画像をOpenAIにできる。
const HAS_OPENAI = !!process.env.OPENAI_API_KEY;
const HAS_GEMINI = !!process.env.GEMINI_API_KEY;
const AI_PROVIDER = (() => { // 最初の文章を作るAI
  const want = String(process.env.AI_TEXT_PROVIDER || '').toLowerCase();
  if (want === 'gemini' && HAS_GEMINI) return 'gemini';
  if (HAS_OPENAI) return 'openai';
  if (HAS_GEMINI) return 'gemini';
  return '';
})();
const IMAGE_PROVIDER = String(process.env.AI_IMAGE_PROVIDER || '').toLowerCase() === 'openai' && HAS_OPENAI ? 'openai' : (HAS_GEMINI ? 'gemini' : (HAS_OPENAI ? 'openai' : ''));
const PROOFREAD_ENABLED = HAS_GEMINI && gemini.PROOFREAD_ON;
const providerName = (p) => (p === 'gemini' ? 'Gemini' : p === 'openai' ? 'ChatGPT' : '');
const AI_LABEL = AI_PROVIDER === 'openai' && HAS_GEMINI ? 'ChatGPT＋Gemini' : providerName(AI_PROVIDER);
const AI_IMAGE_LABEL = providerName(IMAGE_PROVIDER);
const MODEL = AI_PROVIDER === 'gemini' ? gemini.TEXT_MODEL : (process.env.OPENAI_MODEL || 'gpt-4.1');
// 公開環境（Render）では、ログイン（PUBLIC_LOGIN=1）を設定するまで、AIは有効にしない。
// （誰でも使える状態で、APIキーの利用料が使われてしまうのを防ぐ）
const AI_KEY_SET = !!AI_PROVIDER;
const AI_ENABLED = AI_KEY_SET && (!process.env.RENDER || accounts.ENABLED);
if (AI_KEY_SET && !AI_ENABLED) console.warn('[AI] 公開環境では、ログインを設定（環境変数 PUBLIC_LOGIN=1 と ACCOUNT_USERS）するまで、AI連携は無効です。');

// AIの利用回数の、1日あたりの上限（公開環境の既定は、文章300回・画像30回。0なら無制限）。上限を超えたら、シミュレーションに切り替わる。
const AI_DAILY_LIMIT = Number(process.env.AI_DAILY_LIMIT ?? (process.env.RENDER ? 300 : 0));
const AI_IMAGE_DAILY_LIMIT = Number(process.env.AI_IMAGE_DAILY_LIMIT ?? (process.env.RENDER ? 30 : 0));
const aiUsage = { day: '', text: 0, image: 0 };
function spendAi(kind) {
  const today = new Date().toISOString().slice(0, 10);
  if (aiUsage.day !== today) { aiUsage.day = today; aiUsage.text = 0; aiUsage.image = 0; }
  const limit = kind === 'image' ? AI_IMAGE_DAILY_LIMIT : AI_DAILY_LIMIT;
  if (limit > 0 && aiUsage[kind] >= limit) return false;
  aiUsage[kind] += 1;
  return true;
}
const LEGACY_MODEL = /^gpt-[34]/.test(MODEL); // gpt-3.5／gpt-4／gpt-4.1／gpt-4o など

// ---------------------------------------------------------------
// デモ用の仮想企業ペルソナ・一次情報・テーマ候補（UX検証用の仮データ）
// ---------------------------------------------------------------
const PRIMARY_INFO_LIBRARY = {
  pi1: { id: 'pi1', label: '施工実績', text: '築20年の戸建て住宅の外壁塗装（2025年施工）で、耐用年数15年のフッ素塗料を採用。仕上がりと価格のバランスを重視するお客様から好評だった。' },
  pi2: { id: 'pi2', label: 'お客様の声', text: '「他社より対応が早く、追加費用もなく安心できた」というお客様の声を複数いただいている。' },
  pi3: { id: 'pi3', label: '対応実績', text: '関東一円で年間200件以上の外壁塗装を施工している。' },
};

const THEMES = [
  {
    id: 'theme1',
    title: '外壁塗装の色選びで失敗しないコツ',
    keyword: '外壁塗装 色 選び方',
    priority: '高',
    reasons: ['一定の検索需要がある', '自社サイトに該当記事が存在しない', '上位競合の多くが扱っている', '自社の施工実績・お客様の声が活用できる'],
    searchIntent: '色選びで失敗したくない／自宅に合う色を知りたい',
    competition: '上位10サイトのうち7サイトがこのテーマを扱っている',
    usablePrimaryInfoIds: ['pi1'],
    missingInfoHint: '実際の色選びの相談内容や失敗事例',
  },
  {
    id: 'theme2',
    title: '外壁塗装の費用相場と内訳',
    keyword: '外壁塗装 費用 相場',
    priority: '中',
    reasons: ['検索ボリュームが大きい', '既存記事はあるが情報が古い', '競合が価格訴求を強めている'],
    searchIntent: '適正価格を知りたい／見積もりの妥当性を判断したい',
    competition: '上位サイトの多くが料金表を掲載している',
    usablePrimaryInfoIds: ['pi3'],
    missingInfoHint: '実際の見積もり内訳や価格帯の事例',
  },
  {
    id: 'theme3',
    title: '外壁塗装は何年ごとに必要か',
    keyword: '外壁塗装 時期 目安',
    priority: '中',
    reasons: ['季節性のある検索需要がある', '自社サイトに関連記事が少ない'],
    searchIntent: '自宅の塗装時期を判断したい',
    competition: '一般的な内容の記事が多く、独自性で差別化しやすい',
    usablePrimaryInfoIds: ['pi2'],
    missingInfoHint: '実際に多い相談タイミングや劣化サインの実例',
  },
];

// 「今、直すべき記事」デモ用の既存記事（仕様書4.1の表示例と同じ数値を使用）
const SEED_FIX_ARTICLE = {
  id: 'existing-1',
  title: '外壁塗装の費用相場について',
  priority: '高',
  stats: { rankBefore: 4, rankNow: 9, ctrChangePct: -32, note: '上位競合3記事が更新されている／統計データが旧年度のまま' },
  sections: [
    { id: 'sec1', heading: 'H2：市場規模・相場感', issue: '掲載データが旧年度のまま。上位競合は最新データへ更新済み', recommendation: '最新の相場データへ更新し、価格変動の背景を解説する' },
    { id: 'sec2', heading: 'H2：料金の内訳', issue: '自社の実際の見積もり事例が反映されていない', recommendation: '自社の施工実績・見積もり事例を一次情報として追加する' },
  ],
};

// メディア理解・方向性設計のデモ用シード（既存メディア側の疑似分析結果）
// GSC連携・WordPress接続の有無で内容が変わる（仕様書12章：既存記事一覧の取得手段はGSC連携／簡易クロール／手動アップロード／
// CMS連携のいずれかが未定のため、本デモでは組み合わせを体験できるようにしている）
function buildExistingAnalysis(withGsc, withWordpress) {
  return {
    withGsc,
    withWordpress,
    articlesCount: 18,
    topQueries: withGsc ? ['外壁塗装 業者 比較', '外壁塗装 費用', '屋根塗装 時期'] : [],
    cannibalization: [
      { topic: '費用相場', articles: ['外壁塗装の費用相場について', '塗装費用はいくら？相場ガイド'] },
    ],
    coverageNote: withGsc
      ? '「基礎知識」「実績紹介」は手厚いが、「失敗事例」「アフター保証」は未着手のテーマが多い'
      : '「基礎知識」「実績紹介」は手厚いが、「失敗事例」「アフター保証」は未着手のテーマが多い（GSC未連携のため、記事タイトル・見出しの簡易クロールによる推定です）',
    headingSample: withWordpress ? [
      { title: '外壁塗装の費用相場について', headings: ['H2：外壁塗装の相場とは', 'H2：費用の内訳', 'H3：塗料別の価格差', 'H2：安く抑えるコツ'] },
      { title: '外壁塗装の色選びで失敗しないコツ', headings: ['H2：人気の色ランキング', 'H2：色選びで失敗する理由', 'H3：近隣とのバランス'] },
    ] : null,
  };
}

const DIRECTION_SIMULATION = {
  existing: [
    { name: '基礎知識', priority: '低', coverage: '十分', reason: '既に複数記事があり検索流入も安定している' },
    { name: '費用・料金', priority: '中', coverage: '一部', reason: '記事はあるが情報が古く、カニバリも発生している' },
    { name: '失敗事例', priority: '高', coverage: '未着手', reason: '検索需要があるが自社に該当記事がなく、競合の多くが扱っている' },
    { name: 'アフター保証', priority: '高', coverage: '未着手', reason: '差別化しやすいが未着手のテーマ' },
  ],
  new: [
    { name: '基礎知識', priority: '中', coverage: '未着手', reason: '新規メディアのため、まず信頼を得る入口記事が必要' },
    { name: '費用・料金', priority: '高', coverage: '未着手', reason: '検索需要が大きく、自社の価格帯情報を強みにできる' },
    { name: '選び方・比較', priority: '高', coverage: '未着手', reason: '競合が多く扱うテーマだが、自社の実績・強みで差別化できる' },
    { name: '施工事例', priority: '中', coverage: '未着手', reason: 'ヒアリングで得た実績を活かせるテーマ' },
  ],
};

const BUSINESS_HEARING_TEMPLATES = [
  () => '他社と比べた強みや、専門的に対応できる領域はありますか？',
  () => '代表的な実績・施工事例（件数や規模感）を教えてください。',
  () => '価格帯の目安や、対応エリアの詳細を教えてください。',
  () => '顧客からよく受ける質問や、相談内容の傾向はありますか？',
];

function priorityRank(p) {
  return { 高: 0, 中: 1, 低: 2 }[p] ?? 3;
}
function topClusterOf(clusters) {
  if (!clusters || !clusters.length) return null;
  return [...clusters].sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority))[0];
}

// ---------------------------------------------------------------
// インメモリ・ストア（プロトタイプ用の簡易割り切り。本番DBではありません）
// ---------------------------------------------------------------
const sessions = new Map();
const publishedArticles = new Map();
const mediaProfiles = new Map();

function newId(prefix) {
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
}

// ---------------------------------------------------------------
// AI 呼び出し（Gemini API または OpenAI Chat Completions API）。未設定時はシミュレーションへフォールバック。
// ---------------------------------------------------------------
async function callAI(systemPrompt, userPrompt) {
  if (AI_PROVIDER === 'gemini') {
    if (!spendAi('text')) throw new Error('AIの1日の利用上限に達しました（翌日に再開します）');
    return gemini.generateText(systemPrompt, userPrompt);
  }
  return callOpenAI(systemPrompt, userPrompt);
}

async function callOpenAI(systemPrompt, userPrompt) {
  if (!spendAi('text')) throw new Error('AIの1日の利用上限に達しました（翌日に再開します）');
  const res = await fetch(`${process.env.OPENAI_API_BASE || 'https://api.openai.com'}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model: MODEL,
      // 旧世代（gpt-3.5／4系）は max_tokens、新しいモデル（gpt-5／6系など）は max_completion_tokens を使う。
      // 新しいモデルは、考える工程（推論）の分も上限に数えるため、広めに取る。
      ...(LEGACY_MODEL ? { max_tokens: 6000 } : { max_completion_tokens: 16000 }),
      // 推論の深さ（none／low／medium／high／xhigh）。省略するとモデルの既定。浅くすると、速く・安くなる。
      ...(!LEGACY_MODEL && process.env.OPENAI_REASONING_EFFORT ? { reasoning_effort: process.env.OPENAI_REASONING_EFFORT } : {}),
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`OpenAI API error ${res.status}: ${t.slice(0, 300)}`);
  }
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '';
}

function extractJSON(text) {
  const start = text.search(/[[{]/);
  if (start === -1) throw new Error('no JSON found');
  const openChar = text[start];
  const closeChar = openChar === '{' ? '}' : ']';
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === openChar) depth++;
    else if (text[i] === closeChar) {
      depth--;
      if (depth === 0) return JSON.parse(text.slice(start, i + 1));
    }
  }
  throw new Error('unbalanced JSON');
}

// system, jsonInstruction 付きの userPrompt を渡し、実AI or シミュレーションでJSONを得る
async function getStructured({ system, user, simulate, label }) {
  if (AI_ENABLED) {
    try {
      const raw = await callAI(system, user);
      return { data: extractJSON(raw), mode: 'ai' };
    } catch (err) {
      console.warn(`[AI呼び出し失敗・シミュレーションにフォールバック: ${label}]`, err.message);
      return { data: simulate(), mode: 'simulated-fallback' };
    }
  }
  return { data: simulate(), mode: 'simulated' };
}

// ---------------------------------------------------------------
// ルート: 起点（メディア状態判定 → メディア理解 → 方向性設計）【新設・v2】
// ---------------------------------------------------------------
// ログインしているアカウントの、メディア（分析の作業単位）だけを返す。他のアカウントのものは、存在しないものとして扱う。
function ownedMedia(req, mediaId) {
  const m = mediaProfiles.get(mediaId);
  if (!m) return null;
  if (m.userId && m.userId !== req.user?.id) return null;
  return m;
}

function getMediaProfile(req, res) {
  const { mediaId } = req.body || {};
  const m = ownedMedia(req, mediaId);
  if (!m) {
    res.status(404).json({ error: 'media profile not found' });
    return null;
  }
  return m;
}

// STEP 0-1: メディア状態判定（3.1）
app.post('/api/media/state', (req, res) => {
  const { mediaState, registeredId } = req.body || {};
  if (!['existing', 'new'].includes(mediaState)) return res.status(400).json({ error: 'invalid mediaState' });

  // 登録済みのメディアを選んだ場合：そのメディアのサイトURLで分析を始める（他のアカウントのものは使えない）
  let reg = null;
  if (registeredId) {
    reg = req.user ? accounts.getRegisteredMedia(req.user.id, String(registeredId)) : null;
    if (!reg) return res.status(404).json({ error: '登録済みのメディアが見つかりません' });
    accounts.updateRegisteredMedia(req.user.id, reg.id, { lastUsedAt: new Date().toISOString() });
  }

  const mediaId = newId('media');
  mediaProfiles.set(mediaId, {
    id: mediaId,
    userId: req.user?.id || null, // アカウント機能が有効なときは、作成したアカウントのものになる
    regId: reg ? reg.id : null, // 登録済みメディアのID（WordPressの接続先・GSCのサイト選択を、メディアごとに覚えるため）
    mediaState,
    siteUrl: reg ? reg.siteUrl : null,
    businessInfo: null,
    wordpress: null,
    hearing: { history: [], lastQuestion: null, done: false, maxQuestions: 4 },
    // 登録済みメディアは、前回の分析結果と方向性を引き継ぐ（分析を途中でやめても、「未設計」にならないように）
    existingAnalysis: reg?.analysis || null,
    topicClusters: reg?.direction?.clusters || null,
    directionConfirmed: !!reg?.direction?.confirmed,
    intent: reg ? (reg.intent || null) : null, // 今後の方針（ユーザーが書いた意図と、追加質問への回答）。登録済みメディアなら、前回のものを引き継ぐ
  });
  res.json({ mediaId, registered: reg ? { id: reg.id, name: reg.name, siteUrl: reg.siteUrl } : null });
});

// 登録済みメディアには、既存メディアの分析結果と、設計した方向性を覚えておく（サーバーを再起動しても、画面を開き直しても、見られるように）。
function persistReg(req, m, patch) {
  if (req.user && m && m.regId) accounts.updateRegisteredMedia(req.user.id, m.regId, patch);
}

// 登録済みメディアの作業環境（WordPress・GSCの接続などを持つ）を、あれば再利用し、なければ作る。
// 記事一覧・リライト・効果測定の画面で使う（サーバーを再起動しても、画面から、そのまま開き直せる）。
app.post('/api/media/ensure', (req, res) => {
  const reg = req.user ? accounts.getRegisteredMedia(req.user.id, String(req.body?.registeredId || '')) : null;
  if (!reg) return res.status(404).json({ error: '登録済みのメディアが見つかりません' });
  let m = [...mediaProfiles.values()].reverse().find((x) => x.userId === req.user.id && x.regId === reg.id && x.mediaState === 'existing');
  if (!m) {
    const mediaId = newId('media');
    m = {
      id: mediaId, userId: req.user.id, regId: reg.id, mediaState: 'existing', siteUrl: reg.siteUrl, businessInfo: null, wordpress: null,
      hearing: { history: [], lastQuestion: null, done: false, maxQuestions: 4 },
      existingAnalysis: reg.analysis || null, topicClusters: reg.direction?.clusters || null, directionConfirmed: !!reg.direction?.confirmed, intent: reg.intent || null,
    };
    mediaProfiles.set(mediaId, m);
  }
  res.json({ mediaId: m.id, registered: { id: reg.id, name: reg.name, siteUrl: reg.siteUrl } });
});

// STEP 0-2a: 既存メディア理解（3.2）
// ---------------------------------------------------------------
// Google Search Console 連携（OAuth）。GOOGLE_CLIENT_ID/SECRET 未設定の間は無効で、画面は従来のデモ表示。
// ---------------------------------------------------------------
function getMediaByQuery(req, res) {
  const m = ownedMedia(req, req.query.mediaId);
  if (!m) { res.status(404).json({ error: 'media profile not found' }); return null; }
  return m;
}

// 連携画面に表示する情報：サーバー側に認証情報が設定済みか、Google Cloudに登録すべきリダイレクトURI
app.get('/api/gsc/info', (req, res) => {
  res.json({ serverConfigured: gsc.enabled(), redirectUri: gsc.redirectUriFor(req) });
});

// アカウントに保存されている「連携済みのGSC」を、このメディアで使えるようにする。
// （一度連携すれば、サーバーを再起動しても、新しい分析を始めても、同じアカウントで引き続き使える）
function loadGsc(req, m) {
  if (!m) return null;
  if (!m.gsc && req.user) {
    const saved = accounts.getIntegration(req.user.id, 'gsc');
    if (saved) {
      m.gsc = { cfg: saved.cfg, tokens: saved.tokens, email: saved.email, scope: saved.scope || '', siteUrl: saved.siteUrl || null, connectedAt: saved.connectedAt };
      m.gscCfg = saved.cfg;
    }
  }
  return m.gsc || null;
}

// 登録済みメディアでは、GSCで選んだサイトを、そのメディアごとに覚える（アカウントのGSC連携自体は共通）
function applyRegisteredSite(req, m) {
  if (m?.gsc && m.regId && req.user) {
    m.gsc.siteUrl = accounts.getRegisteredMedia(req.user.id, m.regId)?.gscSiteUrl || null;
  }
}

function saveGsc(req, m) {
  if (req.user && m.gsc) {
    accounts.setIntegration(req.user.id, 'gsc', { cfg: m.gsc.cfg, tokens: m.gsc.tokens, email: m.gsc.email, scope: m.gsc.scope || '', siteUrl: m.gsc.siteUrl, connectedAt: m.gsc.connectedAt });
  }
}

// 設定画面などで表示する、現在の実連携の状況（シークレットやトークンは返さない）
app.post('/api/gsc/status', (req, res) => {
  const m = ownedMedia(req, req.body?.mediaId);
  loadGsc(req, m);
  applyRegisteredSite(req, m);
  res.json(m?.gsc ? { connected: true, account: m.gsc.email, siteUrl: m.gsc.siteUrl, connectedAt: m.gsc.connectedAt } : { connected: false });
});

// 連携の開始：画面で入力された認証情報（またはサーバー設定）で、Googleの認証画面のURLを返す。
// 入力されたシークレットはこのメディアのメモリ上にのみ保持し、画面には返さない。
app.post('/api/gsc/start', (req, res) => {
  const m = getMediaProfile(req, res);
  if (!m) return;
  const { clientId, clientSecret } = req.body || {};
  try {
    const cfg = clientId || clientSecret ? gsc.configFromInput(req, clientId, clientSecret) : gsc.envConfig(req);
    if (!cfg) return res.status(400).json({ error: 'クライアントIDとクライアントシークレットを入力してください' });
    m.gscCfg = cfg;
    res.json({ url: gsc.buildAuthUrl(cfg, m.id) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Googleからのリダイレクト先。成功・失敗とも、画面（SPA）に戻して続きを表示する
app.get('/api/gsc/callback', async (req, res) => {
  const { code, state, error } = req.query;
  const mediaId = gsc.consumeState(String(state || ''));
  const m = mediaId ? mediaProfiles.get(mediaId) : null;
  if (!m) return res.redirect('/?gsc=error&reason=' + encodeURIComponent('認証の有効期限が切れました。もう一度お試しください'));
  if (error || !code) return res.redirect('/?gsc=error&reason=' + encodeURIComponent(error === 'access_denied' ? '連携がキャンセルされました' : '認証に失敗しました'));
  try {
    if (!m.gscCfg) throw new Error('認証情報が見つかりません。もう一度、連携をやり直してください');
    if (m.userId && m.userId !== req.user?.id) throw new Error('ログインしているアカウントが、連携を始めたアカウントと異なります。もう一度やり直してください');
    m.gsc = await gsc.exchangeCode(m.gscCfg, String(code));
    saveGsc(req, m); // アカウントに（暗号化して）保存する
    res.redirect('/?gsc=ok');
  } catch (e) {
    console.warn('[GSC連携失敗]', e.message);
    res.redirect('/?gsc=error&reason=' + encodeURIComponent(e.message));
  }
});

app.post('/api/gsc/sites', async (req, res) => {
  const m = getMediaProfile(req, res);
  if (!m) return;
  loadGsc(req, m);
  applyRegisteredSite(req, m);
  if (!m.gsc) return res.status(400).json({ error: 'GSC未連携です' });
  try {
    const sites = gsc.rankSites(await gsc.listSites(m.gsc), req.body.siteUrl || m.siteUrl || '');
    res.json({ account: m.gsc.email, selected: m.gsc.siteUrl, sites });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

app.post('/api/gsc/select-site', (req, res) => {
  const m = getMediaProfile(req, res);
  if (!m) return;
  loadGsc(req, m);
  if (!m.gsc) return res.status(400).json({ error: 'GSC未連携です' });
  m.gsc.siteUrl = String(req.body.siteUrl || '');
  if (m.regId && req.user) accounts.updateRegisteredMedia(req.user.id, m.regId, { gscSiteUrl: m.gsc.siteUrl });
  saveGsc(req, m);
  res.json({ ok: true });
});

app.post('/api/gsc/disconnect', async (req, res) => {
  const m = getMediaProfile(req, res);
  if (!m) return;
  loadGsc(req, m);
  if (m.gsc) await gsc.revoke(m.gsc);
  m.gsc = null;
  m.gscCfg = null;
  if (req.user) accounts.setIntegration(req.user.id, 'gsc', null);
  res.json({ ok: true });
});

// AI連携中は実際にサイトを簡易クロールしてAIで分析する。シミュレーションモード（公開デモ等）では固定のデモ結果を返す。
// ※GSCは実連携していないため、GSC連携ありの場合の「主な検索クエリ」はデモ値。
app.post('/api/media/understand-existing', async (req, res) => {
  const m = getMediaProfile(req, res);
  if (!m) return;
  const { siteUrl, withGsc, withWordpress, useDemo } = req.body || {};
  m.siteUrl = siteUrl || '(未入力)';
  m.crawl = null;

  if (!AI_ENABLED || useDemo) {
    const analysis = { ...buildExistingAnalysis(!!withGsc, !!withWordpress), real: false };
    m.existingAnalysis = analysis;
    persistReg(req, m, { analysis });
    return res.json({ analysis });
  }

  const crawl = await crawlSite(siteUrl);
  if (!crawl.ok) return res.json({ crawlError: crawl.error });
  m.crawl = crawl;

  // GSCを実連携済みなら、検索実績（過去28日）も取得して分析に加える。失敗してもクロールのみで続行する。
  let gscSummary = null;
  let gscError = null;
  loadGsc(req, m);
  applyRegisteredSite(req, m);
  if (withGsc && m.gsc?.siteUrl) {
    try { gscSummary = await gsc.fetchSummary(m.gsc); } catch (e) { gscError = e.message; console.warn('[GSCデータ取得失敗]', e.message); }
  }
  const gscText = gscSummary
    ? `\n\nGoogle Search Consoleの実績（${gscSummary.period}）:\n上位クエリ: ${gscSummary.topQueries.slice(0, 15).map((q) => `${q.query}(クリック${q.clicks}/表示${q.impressions}/順位${q.position})`).join(' ; ')}\nページ別: ${gscSummary.topPages.slice(0, 15).map((p) => `${p.page}(クリック${p.clicks}/順位${p.position})`).join(' ; ')}\n同じクエリで複数ページが表示されている候補: ${gscSummary.cannibalCandidates.map((c) => `「${c.query}」→${c.pages.map((p) => `${p.page}(順位${p.position})`).join(' と ')}`).join(' ; ') || 'なし'}`
    : '';

  const pagesText = crawl.pages.map((p, i) => `[${i + 1}] ${p.title}\n  見出し: ${p.h2.join(' / ') || '(取得できず)'}${p.description ? `\n  説明: ${p.description}` : ''}`).join('\n');
  const system = `あなたはSEO戦略コンサルタントです。既存メディアのサイトから取得した記事のタイトル・見出しをもとに、メディアの現状をJSONで分析してください。
フォーマット: {"siteSummary":"このメディアが何を扱い、誰向けかの要約（80字程度）","industry":"推定される業種・分野","topicsCovered":[{"name":"扱っているテーマ領域","articleCount":数値}],"cannibalization":[{"topic":"競合しているテーマ","articles":["記事タイトル","記事タイトル"]}],"coverageNote":"カバレッジの傾向（厚い領域／手薄・未着手の領域）を2〜3文で","gaps":["未着手と思われるテーマ"]}
注意: 取得できたのは記事の一部（サンプル）のみです。サンプルから分かる範囲で述べ、断定しすぎないでください。カニバリゼーションはタイトルや見出しが重複・近接する記事が実際にある場合のみ挙げ、無ければ空配列にしてください。Search Consoleの実績が与えられている場合は、検索クエリの傾向をカバレッジの判断に使い、「同じクエリで複数ページが表示されている候補」をカニバリゼーションの根拠として優先してください（topicには検索クエリ、articlesにはページURLを使ってよい）。`;
  const profile = primary.profileText(regOf(m));
  const user = `サイト: ${crawl.origin}\nサイト全体の推定記事数: ${crawl.articlesCount}本（うち${crawl.sampledCount}本を取得）\n${pagesText}${gscText}${profile ? `\n\n${profile}` : ''}`;

  const { data, mode } = await getStructured({
    system,
    user,
    label: 'understand-existing',
    simulate: () => ({ siteSummary: '', industry: '', topicsCovered: [], cannibalization: [], coverageNote: '（AIによる分析に失敗したため、取得結果のみ表示しています）', gaps: [] }),
  });

  const analysis = {
    real: true,
    mode,
    withGsc: !!withGsc,
    withWordpress: !!withWordpress,
    siteUrl: crawl.origin,
    articlesCount: crawl.articlesCount,
    sampledCount: crawl.sampledCount,
    discoveredBy: crawl.discoveredBy,
    fetchNotes: crawl.notes,
    siteSummary: data.siteSummary || '',
    industry: data.industry || '',
    topicsCovered: Array.isArray(data.topicsCovered) ? data.topicsCovered : [],
    cannibalization: Array.isArray(data.cannibalization) ? data.cannibalization : [],
    coverageNote: data.coverageNote || '',
    gaps: Array.isArray(data.gaps) ? data.gaps : [],
    // 実連携済みなら実データ。未設定のデモ連携の場合はデモ値であることを画面で明示する
    gsc: gscSummary,
    gscError,
    topQueries: gscSummary ? gscSummary.topQueries.slice(0, 5).map((q) => q.query) : withGsc ? buildExistingAnalysis(true, false).topQueries : [],
    headingSample: crawl.pages.slice(0, 3).map((p) => ({ title: p.title, headings: p.h2.slice(0, 6).map((h) => `H2：${h}`) })),
  };
  m.existingAnalysis = analysis;
  persistReg(req, m, { analysis });
  res.json({ analysis });
});

// WordPress接続（既存・新規どちらのメディア理解からも呼ばれる。将来の公開時CMS連携／3.17にもつながる想定）
app.post('/api/media/wordpress-connect', (req, res) => {
  const m = getMediaProfile(req, res);
  if (!m) return;
  const { siteUrl } = req.body || {};
  m.wordpress = { connected: true, siteUrl: siteUrl || '(未入力)' };
  res.json({ ok: true, siteUrl: m.wordpress.siteUrl });
});

// アカウントに保存されている「接続済みのWordPress」を、このメディアで使えるようにする（GSCと同じ仕組み）。
// WordPressの接続は、登録済みメディアごとに保存する（メディアごとに、投稿先のサイトが違うため）。
// 登録済みメディアを使わない場合は、アカウントに1つだけ保存する。
const wpKey = (m) => (m.regId ? `wordpress:${m.regId}` : 'wordpress');
const sameHost = (a, b) => { try { return new URL(a).hostname.replace(/^www\./, '') === new URL(b).hostname.replace(/^www\./, ''); } catch { return false; } };

function loadWp(req, m) {
  if (!m) return null;
  if (!m.wordpress?.real && req.user) {
    let saved = accounts.getIntegration(req.user.id, wpKey(m));
    if (!saved && m.regId && m.siteUrl) {
      // 以前、メディアを登録する前に接続していたWordPressが、このメディアのサイトと同じなら、引き継ぐ
      const legacy = accounts.getIntegration(req.user.id, 'wordpress');
      if (legacy && sameHost(legacy.siteUrl, m.siteUrl)) saved = legacy;
    }
    if (saved) m.wordpress = { connected: true, real: true, ...saved };
  }
  return m.wordpress || null;
}

function saveWp(req, m) {
  const w = m.wordpress;
  if (req.user && w?.real) {
    accounts.setIntegration(req.user.id, wpKey(m), { method: w.method, siteUrl: w.siteUrl, siteName: w.siteName, userName: w.userName, canUpload: w.canUpload, isAdmin: w.isAdmin, cfg: w.cfg });
  }
}

// WordPressの実接続（REST API＋アプリケーションパスワード）。投稿は常に「下書き」。
// 入力されたパスワードはこのメディアのメモリ上にのみ保持し、画面には返さない。
app.post('/api/wordpress/connect', async (req, res) => {
  const m = getMediaProfile(req, res);
  if (!m) return;
  const { siteUrl, username, appPassword, method } = req.body || {};
  try {
    // method: 'rest'（アプリケーションパスワード。WordPress 5.6以降）／'xmlrpc'（ログイン用パスワード。古いWordPress向け）
    const r = method === 'xmlrpc' ? await wordpress.connectXmlRpc(siteUrl, username, appPassword) : await wordpress.connect(siteUrl, username, appPassword);
    const kind = method === 'xmlrpc' ? 'xmlrpc' : 'rest';
    m.wordpress = { connected: true, real: true, method: kind, siteUrl: r.cfg.siteUrl, siteName: r.siteName, userName: r.userName, canUpload: r.canUpload, isAdmin: !!r.isAdmin, cfg: r.cfg };
    saveWp(req, m); // アカウントに（暗号化して）保存する
    res.json({ ok: true, method: kind, siteUrl: r.cfg.siteUrl, siteName: r.siteName, userName: r.userName, canUpload: r.canUpload, isAdmin: !!r.isAdmin });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/wordpress/status', (req, res) => {
  const w = loadWp(req, ownedMedia(req, req.body?.mediaId));
  res.json(w?.real ? { connected: true, method: w.method || 'rest', siteUrl: w.siteUrl, siteName: w.siteName, userName: w.userName, canUpload: w.canUpload, isAdmin: !!w.isAdmin } : { connected: false });
});

app.post('/api/wordpress/disconnect', (req, res) => {
  const m = getMediaProfile(req, res);
  if (!m) return;
  const legacy = req.user && m.regId && m.siteUrl ? accounts.getIntegration(req.user.id, 'wordpress') : null;
  m.wordpress = null;
  if (req.user) {
    accounts.setIntegration(req.user.id, wpKey(m), null);
    if (legacy && sameHost(legacy.siteUrl, m.siteUrl)) accounts.setIntegration(req.user.id, 'wordpress', null); // 引き継ぎ元も消す（消さないと、また復活する）
  }
  res.json({ ok: true });
});

// STEP 0-2b: 新規メディア理解（事業情報の登録＋事業理解ヒアリング／3.3）
app.post('/api/media/business-info', (req, res) => {
  const m = getMediaProfile(req, res);
  if (!m) return;
  const { industry, area } = req.body || {};
  m.businessInfo = { industry: industry || '外壁塗装業', area: area || '未入力' };
  res.json({ ok: true });
});

app.post('/api/media/hearing/next', async (req, res) => {
  const m = getMediaProfile(req, res);
  if (!m) return;
  const { answer } = req.body || {};

  if (answer && m.hearing.lastQuestion) {
    m.hearing.history.push({ question: m.hearing.lastQuestion, answer });
    m.hearing.lastQuestion = null;
  }

  if (m.hearing.history.length >= m.hearing.maxQuestions) {
    m.hearing.done = true;
    return res.json({ done: true, history: m.hearing.history });
  }

  const system = 'あなたは日本語のマーケターです。新しくメディアを立ち上げる企業から、事業内容・強み・実績を引き出すための、短く具体的な質問を1つだけJSONで返してください。フォーマット: {"question": "質問文"}';
  const user = `業種: ${m.businessInfo?.industry}\n商圏: ${m.businessInfo?.area}\nこれまでのヒアリング履歴: ${JSON.stringify(m.hearing.history)}\n\n上記を踏まえ、まだ聞いていない、事業の強み・独自性を引き出す質問を1つ生成してください。`;

  const { data, mode } = await getStructured({
    system,
    user,
    label: 'business-hearing',
    simulate: () => ({ question: BUSINESS_HEARING_TEMPLATES[m.hearing.history.length]() }),
  });

  m.hearing.lastQuestion = data.question;
  res.json({ done: false, question: data.question, questionNumber: m.hearing.history.length + 1, maxQuestions: m.hearing.maxQuestions, mode });
});

// STEP 0-3: メディアの方向性・テーマ領域設計（3.4）
// 実績（サイトの記事・Search Console）に加えて、ユーザーが書いた「今後の方針」も材料にする。
// 方針があるときは、実績より方針を優先し、現状のテーマを「継続／縮小」、方針から生まれる領域を「新規」として示す。
const INTENT_MODES = { extend: '今の延長で伸ばす', expand: '一部を新しい領域に広げる', pivot: '大きく方向転換する' };
const clip = (v, n) => String(v ?? '').trim().slice(0, n);

function cleanIntent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const mode = INTENT_MODES[raw.mode] ? raw.mode : 'extend';
  const text = clip(raw.text, 1000);
  const qa = (Array.isArray(raw.qa) ? raw.qa : []).slice(0, 5)
    .map((x) => ({ question: clip(x && x.question, 200), answer: clip(x && x.answer, 600) }))
    .filter((x) => x.question && x.answer);
  if (mode === 'extend' && !text && !qa.length) return null; // 方針の指定なし＝従来どおり、実績だけから設計する
  return { mode, text, qa, savedAt: new Date().toISOString() };
}

function intentText(intent) {
  if (!intent) return '';
  const lines = [`今後の方針（${INTENT_MODES[intent.mode]}）: ${intent.text || '（記述なし）'}`];
  for (const x of intent.qa || []) lines.push(`Q: ${x.question} / A: ${x.answer}`);
  return lines.join('\n');
}

const CLUSTER_ENUM = {
  priority: ['高', '中', '低'],
  coverage: ['未着手', '一部', '十分'],
  change: ['継続', '縮小', '新規'],
  basis: ['実績', '方針', '両方', '手動'],
};
function cleanClusters(arr) {
  const pick = (v, list, dflt) => (list.includes(v) ? v : dflt);
  return (Array.isArray(arr) ? arr : []).slice(0, 8).map((c) => ({
    name: clip(c && c.name, 60),
    priority: pick(c && c.priority, CLUSTER_ENUM.priority, '中'),
    coverage: pick(c && c.coverage, CLUSTER_ENUM.coverage, '一部'),
    reason: clip(c && c.reason, 400),
    change: pick(c && c.change, CLUSTER_ENUM.change, '継続'),
    basis: pick(c && c.basis, CLUSTER_ENUM.basis, '実績'),
    hypothesis: !!(c && c.hypothesis),
    existingAdvice: clip(c && c.existingAdvice, 300),
  })).filter((c) => c.name);
}

// 方針をより具体的にするための、AIからの追加質問（3つ）
const FALLBACK_QUESTIONS = [
  { question: 'この方針で、主に届けたい読者は誰ですか？', hint: '例：自社サイトを運営する中小企業の担当者' },
  { question: '記事を読んだ読者に、どんな行動や状態になってほしいですか？', hint: '例：自社サイトをAI検索に引用されるよう改善し、問い合わせにつなげる' },
  { question: '今のメディアの強みや、これまでの記事のうち、活かしたいもの・扱わないものはありますか？', hint: '例：SEOの実績は活かす。ツール紹介の記事は扱わない' },
];
// 回答の候補を作るための材料：このメディアの既存記事と、Search Consoleの検索語（実データだけ。デモ値は使わない）
async function contentMaterial(req, m) {
  const reg = regOf(m);
  const a = m.existingAnalysis?.real ? m.existingAnalysis : null;
  let titles = [...(reg?.articles || [])]
    .sort((x, y) => (y.cur?.impressions || 0) - (x.cur?.impressions || 0))
    .slice(0, 60)
    .map((x) => `${x.title}${x.cur ? `（表示${x.cur.impressions}・クリック${x.cur.clicks}）` : ''}`);
  if (!titles.length) titles = (m.crawl?.pages || []).slice(0, 40).map((p) => p.title);
  if (!titles.length) titles = (a?.headingSample || []).map((p) => p.title);

  let search = a?.gsc?.real ? a.gsc : null;
  if (!search) {
    loadGsc(req, m);
    applyRegisteredSite(req, m);
    if (m.gsc?.siteUrl) {
      try { search = await gsc.fetchSummary(m.gsc); } catch (e) { console.warn('[回答候補：GSCの取得失敗]', e.message); }
    }
  }
  const queries = (search?.topQueries || []).slice(0, 20).map((q) => `${q.query}（表示${q.impressions}・クリック${q.clicks}・順位${q.position}）`);

  const parts = [];
  if (a?.siteSummary) parts.push(`メディアの概要: ${a.siteSummary}（${a.industry || ''}）`);
  if (a?.topicsCovered?.length) parts.push(`扱っているテーマ: ${a.topicsCovered.map((t) => t.name).join('、')}`);
  if (titles.length) parts.push(`既存記事のタイトル:\n${titles.map((t) => `- ${t}`).join('\n')}`);
  if (queries.length) parts.push(`Search Consoleの主な検索語:\n${queries.map((t) => `- ${t}`).join('\n')}`);
  return { text: parts.join('\n'), basis: { articles: titles.length, queries: queries.length } };
}

app.post('/api/media/direction/questions', async (req, res) => {
  const m = getMediaProfile(req, res);
  if (!m) return;
  const mode = INTENT_MODES[req.body?.mode] ? req.body.mode : 'expand';
  const text = clip(req.body?.text, 1000);
  if (!text) return res.status(400).json({ error: '今後の方針を書いてください' });
  const material = await contentMaterial(req, m);
  const current = material.text ? `既存コンテンツの材料:\n${material.text}` : '既存コンテンツの材料: なし';
  const { data, mode: aiMode } = await getStructured({
    system: `あなたは、メディア戦略のヒアリング担当です。ユーザーが書いた「今後の方針」を、記事テーマの設計に使えるほど具体的にするために、追加で確認すべき質問を、ちょうど3つ作ってください。
観点は、対象読者／目指す成果（読者や事業がどうなればよいか）／扱う範囲（現在のテーマとの関係、活かしたい強み、扱わない領域）です。方針の文章で、すでに書かれている観点は避け、足りない点を優先してください。
質問は、1文で短く、専門用語を使いすぎないこと。hint には、回答の書き方の例を1つ書いてください。
ユーザーが迷わないように、各質問に、回答の候補 suggestions を2〜3個付けてください。候補は、ユーザーがそのまま自分の回答として使える、短い1文にします。
候補は「既存コンテンツの材料」（記事のタイトル、検索語）や登録情報から読み取れることだけを根拠にし、basis に、根拠にした記事や検索語を短く書いてください。
材料から言えないこと（実績の数字、事業の方針など）を作らないでください。材料がなければ、suggestions は空の配列にします。結果はJSONで返してください。
フォーマット: {"questions":[{"question":"","hint":"","suggestions":[{"text":"","basis":""}]}]}`,
    user: `方針の種類: ${INTENT_MODES[mode]}\n今後の方針: ${text}\n${current}${knownText(m) ? `\n\n次の情報は登録済みです。ここから分かることは、質問しないでください。\n${knownText(m)}` : ''}`,
    label: 'direction-questions',
    simulate: () => ({ questions: FALLBACK_QUESTIONS }),
  });
  let qs = (Array.isArray(data.questions) ? data.questions : []).slice(0, 3)
    .map((q) => ({
      question: clip(q && q.question, 200),
      hint: clip(q && q.hint, 200),
      suggestions: (Array.isArray(q && q.suggestions) ? q.suggestions : []).slice(0, 3)
        .map((x) => ({ text: clip(x && x.text, 200), basis: clip(x && x.basis, 120) })).filter((x) => x.text),
    })).filter((q) => q.question);
  for (const f of FALLBACK_QUESTIONS) if (qs.length < 3 && !qs.some((q) => q.question === f.question)) qs.push(f);
  res.json({ questions: qs, mode: aiMode, basis: material.basis });
});

app.post('/api/media/direction', async (req, res) => {
  const m = getMediaProfile(req, res);
  if (!m) return;

  // 方針は、この呼び出しで渡されたものを保存して使う（渡されなければ、前回の方針をそのまま使う）
  if (req.body && 'intent' in req.body) {
    m.intent = m.mediaState === 'existing' ? cleanIntent(req.body.intent) : null;
    persistReg(req, m, { intent: m.intent });
  }
  const intent = m.mediaState === 'existing' ? m.intent : null;

  const system = `あなたはSEO・コンテンツ戦略コンサルタントです。与えられた情報から、このメディアが扱うべきテーマ領域（TopicCluster）を3〜6個、優先度・カバレッジ状況とともにJSONで提案してください。
フォーマット: {"clusters":[{"name":"","priority":"高|中|低","coverage":"未着手|一部|十分","reason":"","change":"継続|縮小|新規","basis":"実績|方針|両方","hypothesis":true|false,"existingAdvice":""}]}
- 「今後の方針」が与えられていない場合：実績だけから設計し、change は「継続」、basis は「実績」、hypothesis は false にしてください。
- 「今後の方針」が与えられている場合：実績より方針を優先して設計してください。実績は「現状」として扱います。現状のテーマのうち、方針に合うものは change=「継続」、方針に合わないものや優先度を下げるものは「縮小」、方針から生まれる新しい領域は「新規」にします。方針の種類が「大きく方向転換する」のときは、現状の領域を大きく縮小・整理してかまいません。
- 実績のデータ（サイトの記事・検索実績）で裏付けられない新しい領域は hypothesis=true とし、reason に「方針のどの部分にもとづくか」と、仮説であることを書いてください。裏付けがある領域は false です。basis は、根拠が実績なら「実績」、方針なら「方針」、両方なら「両方」です。
- existingAdvice には、既存の記事を、その領域に向けてリライトで寄せる／そのまま残す／整理する、のどれが合うかを1文で書いてください（なければ空文字）。
- 方針に書かれていない事実（数値・制度など）を作らないでください。`;
  const user = m.mediaState === 'existing'
    ? `既存メディアの分析結果: ${JSON.stringify(m.existingAnalysis)}${existingTitlesText(m)}${intent ? `\n\n${intentText(intent)}` : ''}${knownText(m) ? `\n\n${knownText(m)}\n（上の会社情報・一次情報は、この会社が実際に書ける内容です。テーマ領域の選定と優先度に反映してください）` : ''}`
    : `業種: ${m.businessInfo?.industry}\n商圏: ${m.businessInfo?.area}\n事業理解ヒアリング: ${m.hearing.history.map((h) => `Q:${h.question} A:${h.answer}`).join(' / ')}`;

  const { data, mode } = await getStructured({
    system,
    user,
    label: 'direction',
    simulate: () => ({ clusters: DIRECTION_SIMULATION[m.mediaState] }),
  });

  const clusters = cleanClusters(data.clusters);
  if (!clusters.length) return res.status(502).json({ error: '方向性を作成できませんでした。もう一度お試しください' });
  m.topicClusters = clusters;
  m.directionConfirmed = false;
  persistReg(req, m, { direction: { clusters, confirmed: false, savedAt: new Date().toISOString() } });
  m.themes = null; // 方向性が変わったらテーマ候補は再生成する
  res.json({ clusters, topCluster: topClusterOf(clusters), mode, intent: intent ? { mode: intent.mode, text: intent.text } : null });
});

// 画面での手直し（追加・削除・名前や優先度の変更）を保存する
app.post('/api/media/direction/save', (req, res) => {
  const m = getMediaProfile(req, res);
  if (!m) return;
  const clusters = cleanClusters(req.body?.clusters); // 追加した領域は、画面側で basis=手動 を付けて送る
  if (!clusters.length) return res.status(400).json({ error: 'テーマ領域は、1つ以上必要です' });
  m.topicClusters = clusters;
  m.themes = null;
  persistReg(req, m, { direction: { clusters, confirmed: !!m.directionConfirmed, savedAt: new Date().toISOString() } });
  res.json({ clusters, topCluster: topClusterOf(clusters) });
});

app.post('/api/media/confirm-direction', (req, res) => {
  const m = getMediaProfile(req, res);
  if (!m) return;
  m.directionConfirmed = true;
  if (m.topicClusters) persistReg(req, m, { direction: { clusters: m.topicClusters, confirmed: true, savedAt: new Date().toISOString() } });
  res.json({ ok: true });
});

// 「メディアの方向性」画面用：このメディアの、設計済みの方向性（なければ、設計に必要な分析が済んでいるか）
app.get('/api/media/direction-state', (req, res) => {
  const m = getMediaByQuery(req, res);
  if (!m) return;
  res.json({
    clusters: m.topicClusters || null,
    topCluster: m.topicClusters ? topClusterOf(m.topicClusters) : null,
    confirmed: !!m.directionConfirmed,
    hasAnalysis: !!m.existingAnalysis,
    intent: m.intent || null,
  });
});

// ---------------------------------------------------------------
// ルート: テーマ一覧・セッション
// ---------------------------------------------------------------
// 事業ヒアリングの回答を「一次情報（事業の強み・実績）」として扱う（3.3 → 記事作成へ引き継ぐ）
function businessPrimaryInfo(m) {
  if (!m) return [];
  return m.hearing.history.map((h, i) => ({
    id: `bh${i + 1}`,
    label: '事業ヒアリングで得た情報',
    text: `${h.question} → ${h.answer}`,
  }));
}

// 登録済みメディア（会社情報・一次情報の保存先）
function regOf(m) {
  return m && m.userId && m.regId ? accounts.getRegisteredMedia(m.userId, m.regId) : null;
}

// このメディアで使える一次情報（登録・蓄積したもの＋事業ヒアリング）
function primaryInfoFor(m) {
  return [...primary.promptItems(regOf(m)), ...businessPrimaryInfo(m)];
}

// 登録されている会社情報と一次情報を、AIに渡す文章にする
function knownText(m) {
  const reg = regOf(m);
  const items = primary.promptItems(reg);
  return [primary.profileText(reg), items.length ? `登録されている一次情報:\n${items.map((p) => `- ${p.label}: ${p.text}`).join('\n')}` : ''].filter(Boolean).join('\n');
}

// 記事作成AIへ渡す「メディア全体の文脈」（事業情報・方向性・事業の強み）
function mediaContextText(m) {
  if (!m) return '';
  const parts = [];
  const profile = primary.profileText(regOf(m));
  if (profile) parts.push(profile);
  if (m.existingAnalysis?.real) parts.push(`既存メディア: ${m.existingAnalysis.siteUrl}（${m.existingAnalysis.industry}）${m.existingAnalysis.siteSummary}`);
  if (m.businessInfo) parts.push(`業種: ${m.businessInfo.industry} / 商圏: ${m.businessInfo.area}`);
  if (m.intent) parts.push(intentText(m.intent));
  if (m.topicClusters) parts.push(`メディアの方向性（テーマ領域）: ${m.topicClusters.map((c) => `${c.name}(優先度${c.priority}${c.change && c.change !== '継続' ? `・${c.change}` : ''})`).join('、')}`);
  if (m.hearing.history.length) parts.push(`事業の強み・実績（事業ヒアリング）: ${m.hearing.history.map((h) => h.answer).join(' / ')}`);
  return parts.join('\n');
}

// 実クロールした既存記事のタイトル一覧（テーマ・方向性で既存記事と重複しないために使う）
function existingTitlesText(m) {
  if (!m?.crawl?.pages?.length) return '';
  return `\n既存記事（取得できたサンプル）: ${m.crawl.pages.map((p) => p.title).join(' / ')}`;
}

function ctxLine(s) {
  return s.mediaContext ? `メディア全体の文脈:\n${s.mediaContext}\n` : '';
}

function fixedThemesFor() {
  return THEMES.map((t) => ({
    ...t,
    volumeEstimate: null,
    estimated: false,
    availablePrimaryInfo: t.usablePrimaryInfoIds.map((id) => PRIMARY_INFO_LIBRARY[id]),
  }));
}

// 「今、作るべき記事テーマ」をAIが方向性・事業情報・事業ヒアリングから生成する（3.5）。
// 検索ボリューム・競合は外部データ連携（チェックリストS11）が済むまでAIの推測値。
async function generateThemes(m) {
  const infos = primaryInfoFor(m);
  const system = `あなたはSEO戦略コンサルタントです。メディアの方向性（テーマ領域）と事業情報をもとに、「今、作るべき記事テーマ」を3個、優先度の高い順にJSONで提案してください。
最優先のテーマ領域から最低2個を選び、事業ヒアリングで得た強み・実績が活かせるテーマを優先してください。
フォーマット: {"themes":[{"title":"記事タイトル案","keyword":"想定キーワード","keywordCandidates":["keywordと同じ検索意図の別の候補"],"priority":"高|中|低","reasons":["作るべき理由"],"searchIntent":"想定検索ニーズ","competition":"競合状況の推測","volumeEstimate":"検索ボリュームの推測（大・中・小のいずれか＋一言）","usablePrimaryInfoIds":["使える一次情報のid"],"missingInfoHint":"記事をより独自にするために不足している情報"}]}
keywordCandidatesは、keyword以外に3〜4個（実際に検索されそうな短い語の組み合わせ）。reasonsは2〜4個。usablePrimaryInfoIdsは与えられた一次情報のidのみを使い、無ければ空配列。検索ボリュームと競合は実データがないため推測であることを前提にしてください。`;
  const user = `${mediaContextText(m)}\n既存メディアの分析結果: ${m.existingAnalysis ? JSON.stringify(m.existingAnalysis) : 'なし'}${existingTitlesText(m)}\n利用できる一次情報: ${JSON.stringify(infos)}`;

  const { data, mode } = await getStructured({
    system,
    user,
    label: 'themes',
    simulate: () => ({ themes: null }),
  });

  const raw = Array.isArray(data?.themes) ? data.themes.filter((t) => t && t.title && t.keyword) : [];
  if (!raw.length) return { themes: fixedThemesFor(), mode: mode === 'ai' ? 'simulated-fallback' : mode };

  const themes = raw.slice(0, 5).map((t, i) => {
    const ids = (Array.isArray(t.usablePrimaryInfoIds) ? t.usablePrimaryInfoIds : []).filter((id) => infos.some((p) => p.id === id));
    return {
      id: `ai_theme${i + 1}`,
      title: String(t.title),
      keyword: String(t.keyword),
      keywords: [...new Set([t.keyword, ...(Array.isArray(t.keywordCandidates) ? t.keywordCandidates : [])].map((k) => clip(k, 100)).filter(Boolean))]
        .slice(0, 5).map((k) => ({ keyword: k, volume: null })),
      searchVolume: null,
      priority: ['高', '中', '低'].includes(t.priority) ? t.priority : '中',
      reasons: Array.isArray(t.reasons) && t.reasons.length ? t.reasons.map(String) : ['AIが方向性から提案したテーマです'],
      searchIntent: String(t.searchIntent || ''),
      competition: String(t.competition || '（推測できませんでした）'),
      volumeEstimate: String(t.volumeEstimate || ''),
      estimated: true,
      usablePrimaryInfoIds: ids,
      availablePrimaryInfo: infos.filter((p) => ids.includes(p.id)),
      missingInfoHint: String(t.missingInfoHint || '実際の事例や具体的な数字'),
    };
  });
  const volumeError = await applyVolumes(themes);
  return { themes, mode, volumeError };
}

// 検索ボリュームのAPIが設定されていれば、候補の語を測り、いちばん多い語を対策キーワードにする。
// テーマの順番は、優先度（方向性）を先に見て、同じ優先度の中で、ボリュームの多い順にする。
async function applyVolumes(themes) {
  if (!keywords.status().configured) return null;
  let volumes;
  try {
    volumes = await keywords.getVolumes(themes.flatMap((t) => t.keywords.map((k) => k.keyword)));
  } catch (e) {
    console.warn('[検索ボリュームの取得失敗]', e.message);
    return e.message;
  }
  for (const t of themes) {
    t.keywords = t.keywords.map((k) => ({ keyword: k.keyword, volume: volumes.get(k.keyword) ?? null }))
      .sort((a, b) => (b.volume ?? -1) - (a.volume ?? -1));
    const best = t.keywords[0];
    if (best && best.volume !== null) { t.keyword = best.keyword; t.searchVolume = best.volume; }
  }
  const rank = { 高: 0, 中: 1, 低: 2 };
  themes.sort((a, b) => rank[a.priority] - rank[b.priority] || (b.searchVolume ?? -1) - (a.searchVolume ?? -1));
  return null;
}

app.get('/api/themes', async (req, res) => {
  // ログイン必須の環境で、ログインしていない人には、画面の準備に必要な情報（AI・GSCの有効/無効）だけを返す
  if (accounts.ENABLED && !req.user) return res.json({ themes: [], themesMode: 'fixed', aiEnabled: AI_ENABLED, aiLabel: AI_LABEL, aiImageLabel: AI_IMAGE_LABEL, gscEnabled: gsc.enabled(), direction: null });
  let themes = fixedThemesFor();
  let themesMode = 'fixed';
  let direction = null;
  const mediaId = req.query.mediaId;
  if (mediaId && ownedMedia(req, mediaId)) {
    const m = ownedMedia(req, mediaId);
    if (m.topicClusters) {
      direction = { mediaState: m.mediaState, clusters: m.topicClusters, topCluster: topClusterOf(m.topicClusters) };
      if (AI_ENABLED && (!m.themes || m.themesStale || req.query.refresh)) {
        m.themes = await generateThemes(m);
        m.themesStale = false;
      }
      if (m.themes) {
        themes = m.themes.themes;
        themesMode = m.themes.mode;
      }
    }
  }

  res.json({ keywordVolume: keywords.status(), volumeError: (mediaId && ownedMedia(req, mediaId)?.themes?.volumeError) || null, themes, themesMode, aiEnabled: AI_ENABLED, aiLabel: AI_LABEL, aiImageLabel: AI_IMAGE_LABEL, gscEnabled: gsc.enabled(), direction });
});

// 設定画面用：検索ボリュームのAPIが設定されているか（キーの値は返さない）
app.get('/api/keywords/status', (req, res) => res.json(keywords.status()));

app.post('/api/session', (req, res) => {
  const { themeId, mediaId, keyword } = req.body || {};
  const m = mediaId ? ownedMedia(req, mediaId) : null;
  let theme = (m?.themes?.themes || fixedThemesFor()).find((t) => t.id === themeId);
  if (!theme) return res.status(400).json({ error: 'invalid themeId' });
  // 利用者が、候補の中から対策キーワードを選んだ場合
  const chosen = (theme.keywords || []).find((k) => k.keyword === keyword);
  if (chosen) theme = { ...theme, keyword: chosen.keyword, searchVolume: chosen.volume };

  // このメディアに蓄積した一次情報を、この記事で使えるようにする。テーマに合うとAIが選んだものを先に並べる。
  // （登録済みメディアと、AIが提案したテーマでは、保存されている情報だけを使う。
  //   固定の見本テーマの「見本の施工実績」などは、実在の会社の記事に混ぜない。公開デモ版だけで使う）
  const infos = primaryInfoFor(m);
  const usable = theme.usablePrimaryInfoIds || [];
  const ordered = [...infos].sort((a, b) => Number(usable.includes(b.id)) - Number(usable.includes(a.id)));
  const availablePrimaryInfo = theme.estimated || m?.regId ? ordered : [
    ...theme.availablePrimaryInfo,
    ...ordered.filter((p) => !theme.availablePrimaryInfo.some((x) => x.id === p.id)),
  ];

  const sessionId = newId('sess');
  sessions.set(sessionId, {
    id: sessionId,
    userId: req.user?.id || null,
    mediaId: m ? m.id : null,
    regId: m ? m.regId || null : null, // ヒアリングの回答を、このメディアの一次情報として保存する
    theme,
    availablePrimaryInfo,
    mediaContext: mediaContextText(m),
    hearing: { history: [], lastQuestion: null, done: false, maxQuestions: 3, rejected: [], rerolls: 0 },
    outline: null,
    article: null,
    publishedArticleId: null,
  });
  res.json({ sessionId, theme, availablePrimaryInfo });
});

function getSession(req, res) {
  const { sessionId } = req.body || {};
  const s = sessions.get(sessionId);
  if (!s || (s.userId && s.userId !== req.user?.id)) {
    res.status(404).json({ error: 'session not found' });
    return null;
  }
  return s;
}

// ---------------------------------------------------------------
// AIヒアリング（3.8）: 最大3問。ユーザーの負担にならないよう上限を設ける。
// ---------------------------------------------------------------
const HEARING_TEMPLATES = [
  (theme) => `「${theme.title}」について、御社では実際にどのようなご相談を受けることが多いですか？`,
  (theme) => `${theme.title}に関連して、実際の事例や具体的な数字（件数・期間・金額など）はありますか？`,
  (theme) => `現場の実感として、一般的に言われていることと違うと感じるポイントはありますか？`,
];

// 「質問を変える」ときの、AIが使えない場合の予備の質問
const REROLL_TEMPLATES = [
  (theme) => `「${theme.title}」で、お客様が最初に不安に感じるのは、どんなことですか？`,
  (theme) => `${theme.title}について、初めての方に必ず伝えていることは何ですか？`,
  (theme) => `${theme.title}で、よくある失敗や勘違いがあれば教えてください。`,
];
const MAX_REROLLS = 10; // 1記事あたりの「質問を変える」の上限（費用の暴走防止）
const answered = (s) => s.hearing.history.filter((h) => !h.skipped); // スキップした質問は、記事の材料にしない

app.post('/api/hearing/next', async (req, res) => {
  const s = getSession(req, res);
  if (!s) return;
  const { answer, action } = req.body || {};
  const h = s.hearing;

  // 前の質問に戻る：直前の回答を取り消して、同じ質問をもう一度出す
  if (action === 'back') {
    const last = h.history.pop();
    if (!last) return res.status(400).json({ error: '戻れる質問がありません' });
    const unsaved = !!last.savedId && primary.removeItem(s.userId, s.regId, last.savedId);
    h.lastQuestion = last.question;
    h.done = false;
    return res.json({ done: false, question: last.question, previousAnswer: last.answer, questionNumber: h.history.length + 1, maxQuestions: h.maxQuestions, unsaved });
  }

  // 残りの質問をすべてスキップする
  if (action === 'skipAll') {
    h.lastQuestion = null;
    h.done = true;
    return res.json({ done: true, history: h.history });
  }

  let saved = false;
  let reroll = null;
  if (action === 'another' || action === 'easier') {
    if (!h.lastQuestion) return res.status(400).json({ error: '変更できる質問がありません' });
    if (h.rerolls >= MAX_REROLLS) return res.status(429).json({ error: `質問の変更は、1記事あたり${MAX_REROLLS}回までです。回答するか、スキップしてください` });
    h.rerolls += 1;
    h.rejected.push(h.lastQuestion);
    reroll = action;
  } else if (action === 'skip' && h.lastQuestion) {
    h.history.push({ question: h.lastQuestion, answer: '', skipped: true });
    h.lastQuestion = null;
  } else if (answer && h.lastQuestion) {
    const entry = { question: h.lastQuestion, answer };
    h.history.push(entry);
    // 回答は、このメディアの一次情報として残し、次の記事やリライトでも使う
    if (s.userId && s.regId && !primary.isEmptyAnswer(answer)) {
      const before = new Set((accounts.getRegisteredMedia(s.userId, s.regId)?.primaryInfo || []).map((x) => x.id));
      const item = primary.addItem(s.userId, s.regId, { category: '現場の知見・ノウハウ', text: answer, question: h.lastQuestion, themeTitle: s.theme.title, source: 'hearing' });
      saved = !!item;
      if (item && !before.has(item.id)) entry.savedId = item.id;
    }
    h.lastQuestion = null;
  }

  if (!reroll && h.history.length >= h.maxQuestions) {
    h.done = true;
    return res.json({ done: true, history: h.history, saved });
  }
  h.done = false;

  const system = 'あなたは日本語のSEO・コンテンツ編集者です。企業独自の一次情報（実績・事例・現場の声）を引き出すための、短く具体的な質問を1つだけJSONで返してください。フォーマット: {"question": "質問文"}';
  const user = `${ctxLine(s)}記事テーマ: ${s.theme.title}\n検索キーワード: ${s.theme.keyword}\n既に登録済みの一次情報: ${s.availablePrimaryInfo.map((p) => `${p.label}: ${p.text}`).join(' / ')}\n不足していると推測される情報: ${s.theme.missingInfoHint}\nこれまでのヒアリング履歴: ${JSON.stringify(answered(s).map((x) => ({ question: x.question, answer: x.answer })))}${[...h.rejected, ...h.history.filter((x) => x.skipped).map((x) => x.question)].length ? `\n答えにくいと言われた質問（同じ内容は聞かない）: ${[...h.rejected, ...h.history.filter((x) => x.skipped).map((x) => x.question)].join(' / ')}` : ''}\n\n上記を踏まえ、登録済みの一次情報や、これまでの回答で分かることは聞かず、まだ分かっていない、記事の独自性を高めるための質問を1つ生成してください。${reroll === 'easier' ? '\n今回は、特別な数字や事例がなくても、日々の経験から1〜2文で答えられる、やさしい質問にしてください。' : reroll === 'another' ? '\n直前の質問とは、別の切り口の質問にしてください。' : ''}`;

  const { data, mode } = await getStructured({
    system,
    user,
    label: 'hearing',
    simulate: () => ({ question: (reroll ? REROLL_TEMPLATES[(h.rerolls - 1) % REROLL_TEMPLATES.length] : HEARING_TEMPLATES[h.history.length % HEARING_TEMPLATES.length])(s.theme) }),
  });

  if (typeof data.question !== 'string' || !data.question.trim()) data.question = REROLL_TEMPLATES[h.rejected.length % REROLL_TEMPLATES.length](s.theme);
  s.hearing.lastQuestion = data.question;
  res.json({ done: false, question: data.question, questionNumber: s.hearing.history.length + 1, maxQuestions: s.hearing.maxQuestions, mode, saved });
});

// 構成・本文の共通の指示：事実を創作しない
const FACT_RULES = `重要な制約:
- 与えられた一次情報・ヒアリング回答にない、事例・お客様の声・実績・数値・固有名詞を、創作しないこと。
- 「当社では」「現場では」といった、この会社の経験として書くのは、与えられた情報にあることだけにすること。
- 制度・料金・統計など、確認が必要な事実は、断定せず、"【要確認】"で始まるcalloutで示すこと。
- 「書いてはいけないこと・注意」が与えられた場合は、必ず守ること。`;

// ---------------------------------------------------------------
// 記事構成生成（3.10）
// ---------------------------------------------------------------
app.post('/api/outline', async (req, res) => {
  const s = getSession(req, res);
  if (!s) return;

  const system = `あなたは日本語のSEO編集者です。与えられた情報から、検索ユーザーの疑問に答えつつ、企業独自の一次情報を活かした記事構成をJSONで返してください。フォーマット: {"title":"","intro":"導入文","sections":[{"h2":"","h3s":["",""],"summary":"このセクションで書く内容の要約"}]}。sectionsは3〜4個。
${FACT_RULES}`;
  const user = `${ctxLine(s)}記事テーマ: ${s.theme.title}\nキーワード: ${s.theme.keyword}\n検索意図: ${s.theme.searchIntent}\n一次情報: ${s.availablePrimaryInfo.map((p) => `${p.label}: ${p.text}`).join(' / ')}\nヒアリングで得た情報: ${answered(s).map((h) => `Q:${h.question} A:${h.answer}`).join(' / ') || 'なし'}`;

  const { data, mode } = await getStructured({
    system,
    user,
    label: 'outline',
    simulate: () => ({
      title: `${s.theme.title}｜プロが解説`,
      intro: `「${s.theme.title}」で悩んでいませんか？現場での実績をもとに、失敗しないポイントを解説します。`,
      sections: [
        { h2: `${s.theme.title}とは`, h3s: ['基本的な考え方'], summary: '検索ユーザーの前提知識を整理する' },
        { h2: '現場でよくあるご相談', h3s: answered(s).map((h) => h.answer.slice(0, 18)), summary: 'ヒアリングで得た自社ならではの情報を紹介する' },
        { h2: '選び方・進め方のポイント', h3s: ['チェックすべき点', '失敗しやすい点'], summary: '実務目線での注意点を解説する' },
        { h2: 'まとめ', h3s: [], summary: '要点を整理し、相談を促す' },
      ],
    }),
  });

  s.outline = data;
  res.json({ outline: data, mode });
});

// ---------------------------------------------------------------
// 記事本文生成（構造化ブロックとして生成し、画像・表・引用等の装飾も含める）
// ---------------------------------------------------------------
app.post('/api/article', async (req, res) => {
  const s = getSession(req, res);
  if (!s) return;
  if (!s.outline) return res.status(400).json({ error: 'outline not generated yet' });

  // 引用は、実際の情報があるときだけ入れる（ないのに入れさせると、実在しない「現場の声」が作られる）
  const answers = answered(s).filter((h) => !primary.isEmptyAnswer(h.answer));
  const hasFacts = s.availablePrimaryInfo.length > 0 || answers.length > 0;
  const system = `あなたは日本語のSEO編集者兼デザイナーです。以下のブロック形式のJSONで、独自性の高い記事本文を生成してください。
一般論だけで終わらせず、与えられた「一次情報」「ヒアリング回答」のうち、記事テーマに関係するものを、具体的に本文に反映してください。
${FACT_RULES}
フォーマット: {"title":"","blocks":[ブロックの配列]}
ブロックのtype一覧:
 - {"type":"image","role":"hero","alt":"アイキャッチ画像の説明"}
 - {"type":"paragraph","text":""}
 - {"type":"h2","text":""}
 - {"type":"h3","text":""}
 - {"type":"list","items":["",""]}
 - {"type":"quote","text":"現場の声や事例の引用","cite":"（社内実績より）"}
 - {"type":"table","caption":"","headers":["",""],"rows":[["",""]]}
 - {"type":"callout","text":"注意点や補足の強調表示"}
 - {"type":"image","role":"inline","alt":"補足図解の説明"}
 - {"type":"cta","text":"相談を促す一言","buttonLabel":"無料相談する"}
必ずhero画像を1つ、H2ごとに本文paragraphを1つ以上、listまたはtableを最低1つ、calloutを1つ、末尾にctaを1つ含めてください。
${hasFacts ? 'quoteは、一次情報かヒアリング回答の内容をそのまま活かせる場合にだけ入れてください（言い換えて、内容を足さないこと）。' : '一次情報がないため、quoteは入れないでください。'}`;
  const user = `${ctxLine(s)}記事構成: ${JSON.stringify(s.outline)}\n一次情報: ${s.availablePrimaryInfo.map((p) => `${p.label}: ${p.text}`).join(' / ')}\nヒアリング回答: ${answered(s).map((h) => `Q:${h.question} A:${h.answer}`).join(' / ') || 'なし'}`;

  const { data, mode } = await getStructured({
    system,
    user,
    label: 'article',
    simulate: () => simulateArticle(s),
  });

  // 仕上げ：最初の文章（OpenAI）を、Geminiに渡して、誤字・文法・不自然な表現だけを校正する（内容は変えない）。失敗しても、校正なしのまま進める。
  let proofread = null;
  if (mode === 'ai' && PROOFREAD_ENABLED && spendAi('text')) {
    try {
      proofread = await gemini.proofreadArticle(data);
    } catch (err) {
      console.warn('[校正失敗・校正なしのまま進めます]', err.message);
      proofread = { changed: 0, failed: true };
    }
  }

  s.article = data;
  res.json({ article: data, mode, proofread });
});

function simulateArticle(s) {
  const blocks = [];
  blocks.push({ type: 'image', role: 'hero', alt: `${s.theme.title}のイメージ` });
  blocks.push({ type: 'paragraph', text: s.outline?.intro || `「${s.theme.title}」について、現場の実績をもとに解説します。` });
  (s.outline?.sections || []).forEach((sec, i) => {
    blocks.push({ type: 'h2', text: sec.h2 });
    blocks.push({ type: 'paragraph', text: `${sec.h2}について、${sec.summary || '重要なポイント'}を押さえておくことが大切です。` });
    if (i === 1 && answered(s).length) {
      blocks.push({
        type: 'quote',
        text: answered(s)[0].answer,
        cite: '（お客様対応の実例より）',
      });
    }
    (sec.h3s || []).forEach((h3) => {
      if (!h3) return;
      blocks.push({ type: 'h3', text: h3 });
      blocks.push({ type: 'paragraph', text: `${h3}については、${s.availablePrimaryInfo[0]?.text || '自社の実績'}からもわかる通り、慎重に検討する必要があります。` });
    });
  });
  blocks.push({
    type: 'list',
    items: [
      '検索ユーザーが本当に知りたい情報を優先する',
      '自社にしか書けない実績・事例を盛り込む',
      '専門用語には補足を添える',
    ],
  });
  blocks.push({ type: 'callout', text: `※本記事の内容は${new Date().getFullYear()}年時点の情報です。最新の状況は改めてご確認ください。` });
  blocks.push({ type: 'image', role: 'inline', alt: `${s.theme.title}の比較イメージ` });
  blocks.push({ type: 'cta', text: 'もっと詳しく知りたい方へ', buttonLabel: '無料相談する' });
  return { title: s.outline?.title || s.theme.title, blocks };
}

// ---------------------------------------------------------------
// 記事編集（STEP8: 保存・単一ブロック再生成）
// ---------------------------------------------------------------
app.post('/api/article/save', (req, res) => {
  const s = getSession(req, res);
  if (!s) return;
  const { article } = req.body || {};
  if (!article) return res.status(400).json({ error: 'article required' });
  s.article = article;
  rewrite.onArticleSaved(s);
  res.json({ ok: true });
});

app.post('/api/article/regenerate-block', async (req, res) => {
  const s = getSession(req, res);
  if (!s) return;
  const { blockIndex } = req.body || {};
  const block = s.article?.blocks?.[blockIndex];
  if (!block) return res.status(400).json({ error: 'invalid blockIndex' });

  const system = '与えられた1つの記事ブロックを、同じtype・同じ意味内容のまま、少し違う表現で書き直してJSONで1ブロックだけ返してください。';
  const user = `記事テーマ: ${s.theme.title}\n書き直し対象ブロック: ${JSON.stringify(block)}`;

  const { data, mode } = await getStructured({
    system,
    user,
    label: 'regenerate-block',
    simulate: () => {
      if (block.type === 'paragraph') return { ...block, text: `【再生成】${block.text}` };
      if (block.type === 'list') return { ...block, items: block.items.map((i) => `${i}（見直し済み）`) };
      if (block.type === 'quote') return { ...block };
      return { ...block };
    },
  });

  s.article.blocks[blockIndex] = data;
  res.json({ block: data, mode });
});

// ---------------------------------------------------------------
// 公開（3.17を仮の1クリック公開として簡略化）
// ---------------------------------------------------------------
// 挿入画像の生成（Gemini の Nano Banana、または OpenAI Images API）。AI連携が有効なときだけ使える。
app.post('/api/image/generate', async (req, res) => {
  const s = getSession(req, res);
  if (!s) return;
  if (!AI_ENABLED) return res.status(400).json({ error: 'AI連携が無効のため、画像は生成できません' });
  const block = s.article?.blocks?.[req.body?.blockIndex];
  if (!block || block.type !== 'image') return res.status(400).json({ error: 'invalid blockIndex' });
  if ((s.imageCount || 0) >= images.MAX_PER_SESSION) {
    return res.status(429).json({ error: `1記事あたりの画像生成の上限（${images.MAX_PER_SESSION}回）に達しました` });
  }
  if (!spendAi('image')) return res.status(429).json({ error: '画像生成の1日の利用上限に達しました（翌日に再開します）' });
  s.imageCount = (s.imageCount || 0) + 1;
  try {
    const prompt = images.buildPrompt(s.theme.title, block);
    const { buffer, mime } = IMAGE_PROVIDER === 'gemini' ? await gemini.generateImage(prompt) : await images.generate(prompt);
    block.src = `/api/image/${images.put(buffer, mime)}`;
    res.json({ src: block.src });
  } catch (e) {
    s.imageCount -= 1; // 失敗した分は回数に数えない
    console.warn('[画像生成失敗]', e.message);
    res.status(502).json({ error: e.message });
  }
});

app.get('/api/image/:id', (req, res) => {
  const img = images.get(req.params.id);
  if (!img) return res.status(404).end();
  res.set('Content-Type', img.mime);
  res.set('Cache-Control', 'private, max-age=3600');
  res.send(img.buffer);
});

// WordPressに接続せず、記事を「WordPress用のHTML」として書き出す（本文HTML・タイトル・画像の一覧）。
// 画像は、WordPressの「メディアを追加」でアップロードして、HTML内の目印の位置に挿入する。
app.post('/api/article/export-html', (req, res) => {
  const s = getSession(req, res);
  if (!s) return;
  if (!s.article) return res.status(400).json({ error: 'article not generated yet' });
  const blocks = s.article.blocks || [];
  const imageList = [];
  blocks.forEach((b, i) => {
    if (b.type !== 'image') return;
    const img = images.getBySrc(b.src);
    const n = imageList.length + 1;
    imageList.push({
      index: i,
      role: b.role === 'hero' ? 'アイキャッチ画像' : '本文中の画像',
      alt: b.alt || '',
      src: img ? b.src : null, // 未生成の仮画像は、書き出さない
      filename: img ? `image-${n}-${b.role === 'hero' ? 'hero' : 'inline'}.${img.mime === 'image/png' ? 'png' : 'jpg'}` : null,
    });
  });
  report.recordExport(s); // 手で貼り付けて公開する記事も、レポートの一覧に残す（URLは、公開後に画面で登録する）
  res.json({ title: s.article.title, html: wordpress.blocksToHtml(blocks, {}, { placeholders: true }), images: imageList });
});

// 記事をWordPressへ「下書き」として投稿する（画像は先にメディアライブラリへアップロードする）
async function publishToWordPress(s, wp) {
  s.wpMedia = s.wpMedia || {}; // 画像URL -> アップロード済みのメディア（再投稿時に重複アップロードしない）
  const blocks = s.article.blocks;
  const imageUrls = {};
  let featured = null;
  let skipped = 0;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type !== 'image') continue;
    const img = images.getBySrc(b.src);
    if (!img) { skipped++; continue; } // 生成されていない仮画像は、WordPressには送らない
    if (!s.wpMedia[b.src]) {
      s.wpMedia[b.src] = await wordpress.uploadMedia(wp.cfg, {
        buffer: img.buffer,
        mime: img.mime,
        filename: `mediacompass-${s.id}-${i}.${img.mime === 'image/png' ? 'png' : 'jpg'}`,
        alt: b.alt,
      });
    }
    imageUrls[i] = s.wpMedia[b.src].url;
    if (b.role === 'hero' && !featured) featured = s.wpMedia[b.src].id;
  }
  const draft = await wordpress.saveDraft(wp.cfg, {
    title: `${s.titlePrefix || ''}${s.article.title}`, // リライト案は、「【リライト案】」を付けて、元の記事と区別する
    html: wordpress.blocksToHtml(blocks, imageUrls),
    featuredMedia: featured,
    existingId: s.wpDraftId,
  });
  s.wpDraftId = draft.id;
  return {
    mode: 'wordpress-draft',
    method: wp.method || 'rest',
    siteUrl: wp.siteUrl,
    siteName: wp.siteName,
    draftId: draft.id,
    editUrl: draft.editUrl,
    previewUrl: draft.previewUrl,
    imagesInDraft: Object.keys(imageUrls).length,
    skippedImages: skipped,
    hasFeatured: !!featured,
    savedAt: new Date().toISOString(),
    measureId: s.measureId || null,
    isRewrite: !!s.measureId,
  };
}

app.post('/api/publish', async (req, res) => {
  const s = getSession(req, res);
  if (!s) return;
  if (!s.article) return res.status(400).json({ error: 'article not generated yet' });

  // WordPressに実接続している場合は、公開ではなく「下書き投稿」を行う
  const wp = s.mediaId ? loadWp(req, mediaProfiles.get(s.mediaId)) : null;
  if (req.body?.expectWordpress && !wp?.real) return res.status(409).json({ error: 'wordpress_not_connected' });
  if (wp?.real) {
    try {
      const info = await publishToWordPress(s, wp);
      rewrite.onDraftSaved(s, info); // リライトの施策なら、「確認待ち」にして、下書きの情報を記録する
      report.recordDraft(s, info); // 新しく作った記事は、レポートで追えるように記録する
      return res.json(info);
    } catch (e) {
      console.warn('[WordPress投稿失敗]', e.message);
      return res.status(502).json({ error: e.message });
    }
  }

  const articleId = newId('art');
  const record = {
    id: articleId,
    title: s.article.title,
    blocks: s.article.blocks,
    theme: s.theme,
    publishedAt: new Date().toISOString(),
  };
  publishedArticles.set(articleId, record);
  s.publishedArticleId = articleId;
  res.json({ articleId, url: `/media/${articleId}`, publishedAt: record.publishedAt });
});

app.get('/api/media/:articleId', (req, res) => {
  const rec = publishedArticles.get(req.params.articleId);
  if (!rec) return res.status(404).json({ error: 'not found' });
  res.json(rec);
});

app.get('/api/monitoring', (req, res) => {
  const mine = Array.from(publishedArticles.values()).map((a) => ({
    id: a.id,
    title: a.title,
    publishedAt: a.publishedAt,
    status: '公開直後・監視中（順調）',
  }));
  res.json({ mine, fixCandidate: SEED_FIX_ARTICLE });
});

app.get('/api/fix-candidates/:id', (req, res) => {
  if (req.params.id !== SEED_FIX_ARTICLE.id) return res.status(404).json({ error: 'not found' });
  res.json(SEED_FIX_ARTICLE);
});

// ---------------------------------------------------------------
// リライト（3.14〜3.15の簡易版。新規記事フローを優先するため簡略化）
// ---------------------------------------------------------------
app.post('/api/rewrite', async (req, res) => {
  const { sectionId } = req.body || {};
  const section = SEED_FIX_ARTICLE.sections.find((sec) => sec.id === sectionId);
  if (!section) return res.status(400).json({ error: 'invalid sectionId' });

  const system = '記事の一部を修正するリライト担当者として、なぜ直すか・何を参照したか・修正後の文章案をJSONで返してください。フォーマット: {"reason":"","referencedInfo":"","rewriteText":""}';
  const user = `記事タイトル: ${SEED_FIX_ARTICLE.title}\n対象箇所: ${section.heading}\n問題点: ${section.issue}\n推奨対応: ${section.recommendation}`;

  const { data, mode } = await getStructured({
    system,
    user,
    label: 'rewrite',
    simulate: () => ({
      reason: `${section.issue}ため、情報の陳腐化・競合との差分の観点から更新が必要です。`,
      referencedInfo: '一次情報／最新の外部データ／競合との差分（3.15）',
      rewriteText: `【更新後案】${section.heading}については、最新の状況を踏まえて次のように見直します。${section.recommendation}。`,
    }),
  });

  res.json({ ...data, mode });
});

// 投稿済み記事のリライト支援（記事の取り込み・リライト候補・リライト案・効果測定）
rewrite.install(app, { ownedMedia, loadWp, loadGsc, applyRegisteredSite, getStructured, AI_ENABLED, sessions, newId, intentText });

// 会社情報・一次情報の登録と編集
primary.install(app, { onChange: refreshThemes });

// メディアを設定するときの、一次情報の聞き取り
setupHearing.install(app, { ownedMedia, getStructured, contentMaterial, loadGsc, applyRegisteredSite, onChange: refreshThemes });

// GA4とSearch Consoleのレポート（このシステムで作った記事の実績を含む）
report.install(app, { ownedMedia, loadGsc, applyRegisteredSite, loadWp });

// 会社情報や一次情報を手で変えたメディアは、記事テーマの提案を、次に開いたときに作り直す。
// （いま表示中のテーマは残す。消すと、画面のテーマを選べなくなるため。ヒアリングの回答では作り直さない）
function refreshThemes(userId, regId) {
  for (const m of mediaProfiles.values()) if (m.userId === userId && m.regId === regId) m.themesStale = true;
}

app.listen(PORT, () => {
  console.log(`メディアコンパス極プロトタイプ起動: http://localhost:${PORT}`);
  console.log(AI_ENABLED ? `AI連携: 有効 (最初の文章=${providerName(AI_PROVIDER)} model=${MODEL} / 校正=${PROOFREAD_ENABLED ? `Gemini ${gemini.PROOFREAD_MODEL}` : 'なし'} / 画像=${IMAGE_PROVIDER === 'gemini' ? `Gemini ${gemini.IMAGE_MODEL}` : providerName(IMAGE_PROVIDER)})` : 'AI連携: 未設定のためシミュレーションモードで動作します');
  if (AI_ENABLED && HAS_GEMINI) {
    // 使うGeminiのモデル名が実在するかを確認する（見つからなければ、環境変数のモデル名の見直しを案内）
    const used = [...(AI_PROVIDER === 'gemini' ? [gemini.TEXT_MODEL] : []), ...(PROOFREAD_ENABLED ? [gemini.PROOFREAD_MODEL] : []), ...(IMAGE_PROVIDER === 'gemini' ? [gemini.IMAGE_MODEL] : [])];
    gemini.checkModels(used).then((rs) => rs.forEach((r) => {
      if (r.ok) console.log(`[Gemini] モデル確認OK: ${r.model}`);
      else console.warn(`[Gemini] モデルを確認できません: ${r.model}（HTTP ${r.status}${r.error ? ' ' + r.error : ''}）。環境変数 GEMINI_MODEL／GEMINI_IMAGE_MODEL／GEMINI_PROOFREAD_MODEL のモデル名と、APIキーを確認してください。`);
    })).catch(() => {});
  }
});
