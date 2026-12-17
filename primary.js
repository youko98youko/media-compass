// 一次情報（会社・サービスの情報と、実績・事例・現場の知見）を、登録済みメディアごとに保存して、AIに渡す。
// 手で登録したものに加えて、記事作成のヒアリングで答えた内容も自動で蓄積し、次の記事やリライトで再利用する（仕様3.7・3.8）。
// 保存先は、アカウントのデータ（data/accounts.json）の、登録済みメディアの中。メディアを削除すると、一緒に消える。
const crypto = require('crypto');
const accounts = require('./accounts');

const PROFILE_FIELDS = [
  { key: 'company', label: '会社名・屋号' },
  { key: 'business', label: '事業内容' },
  { key: 'services', label: '商品・サービス' },
  { key: 'customers', label: '主なお客様' },
  { key: 'strengths', label: '強み・実績' },
  { key: 'avoid', label: '書いてはいけないこと・注意' },
];
const CATEGORIES = ['実績・事例', 'お客様の声・相談', '現場の知見・ノウハウ', '数値・データ', '商品・サービス', 'その他'];
const MAX_ITEMS = 300; // 1メディアに保存できる件数
const MAX_TEXT = 1500;
const MAX_FIELD = 1000;
const MAX_PROMPT_ITEMS = 30; // AIに1回で渡す件数と文字数の上限（新しいものから）
const MAX_PROMPT_CHARS = 8000;

const clip = (v, n) => String(v ?? '').trim().slice(0, n);

// 「特にありません」のような回答は、一次情報として残さない
function isEmptyAnswer(answer) {
  const t = String(answer ?? '').replace(/[\s。、．.！!？?]/g, '');
  return t.length < 2 || /^(特に)?(ない|なし|無し|ありません|ございません|わからない|分からない|わかりません|分かりません|不明|スキップ)(です)?$/.test(t);
}

function profileText(reg) {
  const p = reg?.profile || {};
  const lines = PROFILE_FIELDS.filter((f) => f.key !== 'avoid' && p[f.key]).map((f) => `${f.label}: ${p[f.key]}`);
  const out = [];
  if (lines.length) out.push(`会社・サービスの情報（利用者が登録）:\n${lines.join('\n')}`);
  if (p.avoid) out.push(`書いてはいけないこと・注意（必ず守る）: ${p.avoid}`);
  return out.join('\n');
}

// AIに渡す一次情報（{ id, label, text }）。新しいものから、上限まで。
function promptItems(reg) {
  const list = [...(reg?.primaryInfo || [])].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const out = [];
  let chars = 0;
  for (const x of list) {
    const text = x.question ? `${x.question} → ${x.text}` : x.text;
    if (out.length >= MAX_PROMPT_ITEMS || chars + text.length > MAX_PROMPT_CHARS) break;
    chars += text.length;
    out.push({ id: x.id, label: x.category, text });
  }
  return out;
}

// 一次情報を1件追加する。同じ内容がすでにあれば、追加しない。戻り値：追加（または既存）の項目。保存できなければ null
function addItem(userId, regId, { category, text, question, themeTitle, source }) {
  const reg = accounts.getRegisteredMedia(userId, regId);
  const body = clip(text, MAX_TEXT);
  if (!reg || !body) return null;
  const list = reg.primaryInfo || [];
  const q = clip(question, 300);
  const same = list.find((x) => x.text === body && (x.question || '') === q);
  if (same) return same;
  if (list.length >= MAX_ITEMS) return null;
  const now = new Date().toISOString();
  const item = {
    id: `pi_${crypto.randomBytes(5).toString('hex')}`,
    category: CATEGORIES.includes(category) ? category : 'その他',
    text: body,
    question: q || null,
    themeTitle: clip(themeTitle, 200) || null,
    source: source === 'hearing' ? 'hearing' : 'manual',
    createdAt: now,
    updatedAt: now,
  };
  accounts.updateRegisteredMedia(userId, regId, { primaryInfo: [...list, item] });
  return item;
}

// ヒアリングで前の質問に戻ったとき、その回答で追加した項目だけを取り消す
function removeItem(userId, regId, itemId) {
  const reg = accounts.getRegisteredMedia(userId, regId);
  const list = reg?.primaryInfo || [];
  if (!list.some((x) => x.id === itemId)) return false;
  accounts.updateRegisteredMedia(userId, regId, { primaryInfo: list.filter((x) => x.id !== itemId) });
  return true;
}

function install(app, { onChange }) {
  const withMedia = (req, res, next) => {
    if (!accounts.ENABLED) return res.status(404).json({ error: 'accounts_disabled' });
    if (!req.user) return res.status(401).json({ error: 'login_required' });
    const reg = accounts.getRegisteredMedia(req.user.id, req.params.id);
    if (!reg) return res.status(404).json({ error: 'メディアが見つかりません' });
    req.reg = reg;
    next();
  };
  const view = (reg) => ({
    profile: reg.profile || {},
    items: [...(reg.primaryInfo || [])].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
    categories: CATEGORIES,
    fields: PROFILE_FIELDS,
  });
  const changed = (req) => onChange(req.user.id, req.reg.id); // 情報が変わったら、記事テーマの提案を作り直す

  app.get('/api/registered-media/:id/primary', withMedia, (req, res) => res.json(view(req.reg)));

  app.put('/api/registered-media/:id/profile', withMedia, (req, res) => {
    const input = req.body?.profile || {};
    const profile = {};
    for (const f of PROFILE_FIELDS) profile[f.key] = clip(input[f.key], MAX_FIELD);
    accounts.updateRegisteredMedia(req.user.id, req.reg.id, { profile });
    changed(req);
    res.json({ profile });
  });

  app.post('/api/registered-media/:id/primary', withMedia, (req, res) => {
    if (!clip(req.body?.text, MAX_TEXT)) return res.status(400).json({ error: '内容を入力してください' });
    const item = addItem(req.user.id, req.reg.id, { category: req.body.category, text: req.body.text, source: 'manual' });
    if (!item) return res.status(400).json({ error: `登録できる一次情報は、${MAX_ITEMS}件までです` });
    changed(req);
    res.status(201).json({ item });
  });

  app.put('/api/registered-media/:id/primary/:itemId', withMedia, (req, res) => {
    const list = req.reg.primaryInfo || [];
    const item = list.find((x) => x.id === req.params.itemId);
    if (!item) return res.status(404).json({ error: '一次情報が見つかりません' });
    const text = clip(req.body?.text, MAX_TEXT);
    if (!text) return res.status(400).json({ error: '内容を入力してください' });
    item.text = text;
    if (CATEGORIES.includes(req.body?.category)) item.category = req.body.category;
    item.updatedAt = new Date().toISOString();
    accounts.updateRegisteredMedia(req.user.id, req.reg.id, { primaryInfo: list });
    changed(req);
    res.json({ item });
  });

  app.delete('/api/registered-media/:id/primary/:itemId', withMedia, (req, res) => {
    const list = req.reg.primaryInfo || [];
    if (!list.some((x) => x.id === req.params.itemId)) return res.status(404).json({ error: '一次情報が見つかりません' });
    accounts.updateRegisteredMedia(req.user.id, req.reg.id, { primaryInfo: list.filter((x) => x.id !== req.params.itemId) });
    changed(req);
    res.json({ ok: true });
  });
}

module.exports = { install, addItem, removeItem, isEmptyAnswer, profileText, promptItems, PROFILE_FIELDS, CATEGORIES };
