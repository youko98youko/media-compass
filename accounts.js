// アカウント（ログイン）と、アカウントごとの「施策ステータス管理」。ローカル版用。
// データは data/accounts.json に保存する（サーバーを再起動しても残る。.gitignoreで除外済み）。
// 公開環境（Render）では、初期設定では無効。環境変数 PUBLIC_LOGIN=1 を設定したときだけ有効にする（ログイン必須の公開版）。
// 公開版では、誰でも登録はできない。環境変数 ACCOUNT_USERS（ユーザー名:パスワード を、カンマ区切りで並べる）で、アカウントを発行する。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const FILE = path.join(DATA_DIR, 'accounts.json');
const PUBLIC_LOGIN = process.env.PUBLIC_LOGIN === '1';
const ENABLED = (!process.env.RENDER || PUBLIC_LOGIN) && process.env.ACCOUNTS_ENABLED !== '0';
const REGISTRATION_OPEN = !PUBLIC_LOGIN; // 公開版では、アカウントの自己登録は閉じる（管理者が発行する）

const STATUSES = ['未着手', '対応中', '確認待ち', '完了'];
const SESSION_DAYS = 7;
const COOKIE = 'mc_session';

// ---- 保存（JSONファイル。書き込み途中で壊れないよう、一時ファイルに書いてから置き換える） ----
let db = { users: [], measures: [] };

function load() {
  try {
    db = JSON.parse(fs.readFileSync(FILE, 'utf-8'));
    db.users = db.users || [];
    db.measures = db.measures || [];
  } catch (e) {
    if (e.code !== 'ENOENT') {
      // 壊れたファイルは退避して、空の状態から始める（元のデータは消さない）
      try { fs.renameSync(FILE, `${FILE}.broken-${Date.now()}`); } catch { /* 退避できなくても続行 */ }
      console.warn('[アカウント] データファイルを読めなかったため退避しました:', e.message);
    }
    db = { users: [], measures: [] };
  }
}

function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf-8');
  fs.renameSync(tmp, FILE);
}

// ---- 連携情報（Google等のトークン）の暗号化保存 ----
// AES-256-GCMで暗号化して、アカウントのデータに入れる。鍵は、環境変数 DATA_ENCRYPTION_KEY（64桁の16進数）か、
// なければ data/secret.key（初回に自動生成。.gitignoreで除外済み）を使う。
// ※鍵ファイルが同じパソコン内にあるため、「ファイルを見られても、そのままでは読めない」程度の保護。パソコン自体の管理は別途必要。
function encryptionKey() {
  if (/^[0-9a-fA-F]{64}$/.test(process.env.DATA_ENCRYPTION_KEY || '')) return Buffer.from(process.env.DATA_ENCRYPTION_KEY, 'hex');
  const keyFile = path.join(DATA_DIR, 'secret.key');
  try {
    return Buffer.from(fs.readFileSync(keyFile, 'utf-8').trim(), 'hex');
  } catch {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const key = crypto.randomBytes(32);
    fs.writeFileSync(keyFile, key.toString('hex'), { encoding: 'utf-8', mode: 0o600 });
    return key;
  }
}

function encryptJson(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf-8'), c.final()]);
  return `v1:${iv.toString('hex')}:${c.getAuthTag().toString('hex')}:${data.toString('hex')}`;
}

function decryptJson(text) {
  const [v, iv, tag, data] = String(text).split(':');
  if (v !== 'v1') throw new Error('unknown format');
  const d = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'hex'));
  d.setAuthTag(Buffer.from(tag, 'hex'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(data, 'hex')), d.final()]).toString('utf-8'));
}

// アカウントごとの連携情報（name: 'gsc' など）。obj に null を渡すと削除する。
function setIntegration(userId, name, obj) {
  if (!ENABLED) return;
  const user = db.users.find((u) => u.id === userId);
  if (!user) return;
  user.integrations = user.integrations || {};
  if (obj) user.integrations[name] = encryptJson(obj);
  else delete user.integrations[name];
  save();
}

function getIntegration(userId, name) {
  if (!ENABLED) return null;
  const user = db.users.find((u) => u.id === userId);
  const enc = user?.integrations?.[name];
  if (!enc) return null;
  try { return decryptJson(enc); } catch (e) { console.warn('[アカウント] 連携情報を復号できませんでした:', name); return null; }
}

// ---- パスワード（scrypt。平文は保存しない） ----
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}

function verifyPassword(password, stored) {
  const [saltHex, hashHex] = String(stored).split(':');
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

// ---- ログイン状態（data/accounts.json に保存。サーバーを再起動しても、ログインしたままになる） ----
// Cookieに入れる値（トークン）そのものは保存せず、そのハッシュだけを保存する。
const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');
function sessionTable() {
  db.sessions = db.sessions || {};
  return db.sessions;
}
const failures = new Map(); // ユーザー名 -> { count, until }（総当たり対策）
const ipFailures = new Map(); // 接続元IP -> { count, until }

// 環境変数 ACCOUNT_USERS（「ユーザー名:パスワード」をカンマ区切り）で指定したアカウントを、起動のたびに用意する。
// すでにあるアカウントは、パスワードが違っていれば、環境変数の内容に合わせる。（公開環境は、保存した内容が、再起動で消えることがあるため）
function seedUsers() {
  const raw = String(process.env.ACCOUNT_USERS || '').trim();
  if (!raw) return;
  let changed = false;
  for (const entry of raw.split(/[,\n;]+/).map((x) => x.trim()).filter(Boolean)) {
    const i = entry.indexOf(':');
    const username = i > 0 ? entry.slice(0, i).trim() : '';
    const password = i > 0 ? entry.slice(i + 1) : '';
    if (!USERNAME_RE.test(username) || password.length < 8) { console.warn(`[アカウント] ACCOUNT_USERS の設定を読み飛ばしました（ユーザー名は半角英数字3〜50文字、パスワードは8文字以上）: ${username || '(空)'}`); continue; }
    const user = db.users.find((u) => u.username.toLowerCase() === username.toLowerCase());
    if (!user) {
      db.users.push({ id: crypto.randomBytes(8).toString('hex'), username, passwordHash: hashPassword(password), createdAt: new Date().toISOString() });
      changed = true;
    } else if (!verifyPassword(password, user.passwordHash)) {
      user.passwordHash = hashPassword(password);
      changed = true;
    }
  }
  if (changed) save();
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function currentUser(req) {
  const token = parseCookies(req)[COOKIE];
  const key = token ? hashToken(token) : null;
  const s = key ? sessionTable()[key] : null;
  if (!s || s.exp < Date.now()) {
    if (s) { delete sessionTable()[key]; save(); }
    return null;
  }
  return db.users.find((u) => u.id === s.userId) || null;
}

const cookieFlags = (req) => `HttpOnly; SameSite=Lax; Path=/${req && req.secure ? '; Secure' : ''}`;

function startSession(req, res, user) {
  const token = crypto.randomBytes(32).toString('hex');
  const table = sessionTable();
  for (const [k, v] of Object.entries(table)) if (v.exp < Date.now()) delete table[k]; // 期限切れを片付ける
  table[hashToken(token)] = { userId: user.id, exp: Date.now() + SESSION_DAYS * 86400000 };
  save();
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; ${cookieFlags(req)}; Max-Age=${SESSION_DAYS * 86400}`);
}

const publicUser = (u) => ({ id: u.id, username: u.username });

// ---- 登録済みメディア（分析対象のWebサイト）：アカウントごとに保存する ----
const MAX_MEDIA = 50;

function normalizeMediaUrl(input) {
  let t = String(input || '').trim();
  if (!t) throw new Error('サイトURLを入力してください');
  if (!/^https?:\/\//i.test(t)) t = `https://${t}`;
  let u;
  try { u = new URL(t); } catch { throw new Error('サイトURLの形式が正しくありません'); }
  if (!/\./.test(u.hostname)) throw new Error('サイトURLの形式が正しくありません');
  u.hash = '';
  u.search = '';
  u.pathname = u.pathname.replace(/\/+$/, '') || '/'; // 末尾の「/」の有無で、別のURLにならないよう、そろえる（トップページ以外）
  return u.toString();
}

function cleanMediaInput(body, { partial }) {
  const out = {};
  if (!partial || body.name !== undefined) {
    const name = String(body.name ?? '').trim();
    if (!name) throw new Error('メディア名を入力してください');
    if (name.length > 60) throw new Error('メディア名は60文字以内で入力してください');
    out.name = name;
  }
  if (!partial || body.siteUrl !== undefined) out.siteUrl = normalizeMediaUrl(body.siteUrl);
  return out;
}

// 記事のボタン（無料相談など）のリンク先として、メディアごとに登録しておくURL
const MAX_LINKS = 30;

function cleanLinkInput(body) {
  const label = String(body?.label ?? '').trim();
  if (!label) throw new Error('リンクの名前を入力してください（例：無料相談ページ）');
  if (label.length > 40) throw new Error('リンクの名前は40文字以内で入力してください');
  let u;
  try { u = new URL(String(body?.url ?? '').trim()); } catch { throw new Error('URLの形式が正しくありません（https://… の形で入力してください）'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('URLは、http:// または https:// で始まるものにしてください');
  return { label, url: u.toString() };
}

const mediaList = (user) => (user.media = user.media || []);
const mediaView = (m) => ({ id: m.id, name: m.name, siteUrl: m.siteUrl, createdAt: m.createdAt, lastUsedAt: m.lastUsedAt || null });

function getRegisteredMedia(userId, id) {
  const user = db.users.find((u) => u.id === userId);
  return user ? mediaList(user).find((m) => m.id === id) || null : null;
}

function updateRegisteredMedia(userId, id, patch) {
  const m = getRegisteredMedia(userId, id);
  if (!m) return null;
  Object.assign(m, patch);
  save();
  return m;
}

// ---- 入力の検証 ----
const USERNAME_RE = /^[A-Za-z0-9_.@+-]{3,50}$/;

function cleanMeasureInput(body, { partial }) {
  const out = {};
  if (!partial || body.title !== undefined) {
    const title = String(body.title ?? '').trim();
    if (!title) throw new Error('施策名を入力してください');
    if (title.length > 100) throw new Error('施策名は100文字以内で入力してください');
    out.title = title;
  }
  if (body.memo !== undefined) {
    const memo = String(body.memo).trim();
    if (memo.length > 2000) throw new Error('メモは2000文字以内で入力してください');
    out.memo = memo;
  }
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) throw new Error('ステータスが正しくありません');
    out.status = body.status;
  }
  return out;
}

function install(app) {
  if (ENABLED) { load(); seedUsers(); }

  const requireEnabled = (req, res, next) => (ENABLED ? next() : res.status(404).json({ error: 'accounts_disabled' }));
  const requireLogin = (req, res, next) => {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: 'login_required' });
    req.user = user;
    next();
  };

  app.get('/api/auth/me', (req, res) => {
    const user = ENABLED ? currentUser(req) : null;
    res.json({ enabled: ENABLED, registration: REGISTRATION_OPEN, user: user ? publicUser(user) : null, statuses: STATUSES });
  });

  app.post('/api/auth/register', requireEnabled, (req, res) => {
    if (!REGISTRATION_OPEN) return res.status(403).json({ error: 'この環境では、アカウントは管理者が発行します。管理者にお問い合わせください' });
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    if (!USERNAME_RE.test(username)) return res.status(400).json({ error: 'ユーザー名は、半角の英数字と _ . @ + - で、3〜50文字にしてください' });
    if (password.length < 8 || password.length > 200) return res.status(400).json({ error: 'パスワードは8文字以上にしてください' });
    if (db.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) return res.status(409).json({ error: 'このユーザー名はすでに使われています' });
    const user = { id: crypto.randomBytes(8).toString('hex'), username, passwordHash: hashPassword(password), createdAt: new Date().toISOString() };
    db.users.push(user);
    save();
    startSession(req, res, user);
    res.json({ user: publicUser(user) });
  });

  app.post('/api/auth/login', requireEnabled, (req, res) => {
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    const key = username.toLowerCase();
    const f = failures.get(key);
    const fi = ipFailures.get(req.ip);
    if ((f && f.until > Date.now()) || (fi && fi.until > Date.now())) return res.status(429).json({ error: 'ログインに続けて失敗したため、しばらく時間をおいてからお試しください' });
    const user = db.users.find((u) => u.username.toLowerCase() === key);
    // ユーザーがいない場合も、同じだけ時間をかけて、存在の有無を推測されにくくする
    const ok = user ? verifyPassword(password, user.passwordHash) : (verifyPassword(password, `${'0'.repeat(32)}:${'0'.repeat(128)}`), false);
    if (!ok) {
      const count = (f?.count || 0) + 1;
      failures.set(key, { count, until: count >= 5 ? Date.now() + 60000 : 0 });
      const ci = (fi?.count || 0) + 1; // 同じ接続元からの失敗も数える（ユーザー名を変えながらの総当たり対策）
      ipFailures.set(req.ip, { count: ci, until: ci >= 20 ? Date.now() + 10 * 60000 : 0 });
      return res.status(401).json({ error: 'ユーザー名またはパスワードが正しくありません' });
    }
    failures.delete(key);
    ipFailures.delete(req.ip);
    startSession(req, res, user);
    res.json({ user: publicUser(user) });
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = parseCookies(req)[COOKIE];
    if (token && sessionTable()[hashToken(token)]) { delete sessionTable()[hashToken(token)]; save(); }
    res.setHeader('Set-Cookie', `${COOKIE}=; ${cookieFlags(req)}; Max-Age=0`);
    res.json({ ok: true });
  });

  // ---- ログイン必須：ログイン・アカウント作成・起動時の設定確認・Googleからの戻り先以外のAPIは、ログインしていないと使えない ----
  // （この下で定義される、メディア分析・記事作成・設定などのAPIすべてが対象）
  app.use('/api', (req, res, next) => {
    if (!ENABLED) return next();
    const user = currentUser(req);
    req.user = user;
    const open = req.path.startsWith('/auth/') || req.path === '/gsc/callback' || (req.path === '/themes' && !req.query.mediaId);
    if (open || user) return next();
    res.status(401).json({ error: 'login_required' });
  });

  // ---- 登録済みメディア（ログイン中のアカウント自身のものだけを扱う） ----
  app.get('/api/registered-media', requireEnabled, requireLogin, (req, res) => {
    const list = [...mediaList(req.user)].sort((a, b) => (b.lastUsedAt || b.createdAt).localeCompare(a.lastUsedAt || a.createdAt));
    res.json({ media: list.map(mediaView) });
  });

  app.post('/api/registered-media', requireEnabled, requireLogin, (req, res) => {
    try {
      const input = cleanMediaInput(req.body || {}, { partial: false });
      const list = mediaList(req.user);
      if (list.length >= MAX_MEDIA) return res.status(400).json({ error: `登録できるメディアは、${MAX_MEDIA}件までです` });
      const dup = list.find((m) => m.siteUrl.toLowerCase() === input.siteUrl.toLowerCase());
      if (dup) return res.status(409).json({ error: `このサイトURLは、すでに登録されています（メディア名：${dup.name}）`, existing: mediaView(dup) });
      const m = { id: crypto.randomBytes(6).toString('hex'), name: input.name, siteUrl: input.siteUrl, createdAt: new Date().toISOString(), lastUsedAt: null, gscSiteUrl: null };
      list.push(m);
      save();
      res.status(201).json({ media: mediaView(m) });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.put('/api/registered-media/:id', requireEnabled, requireLogin, (req, res) => {
    const m = getRegisteredMedia(req.user.id, req.params.id);
    if (!m) return res.status(404).json({ error: 'メディアが見つかりません' });
    try {
      const input = cleanMediaInput(req.body || {}, { partial: true });
      if (input.siteUrl && mediaList(req.user).some((x) => x !== m && x.siteUrl.toLowerCase() === input.siteUrl.toLowerCase())) {
        return res.status(409).json({ error: 'このサイトURLは、すでに別のメディアとして登録されています' });
      }
      if (input.siteUrl && input.siteUrl !== m.siteUrl) {
        // サイトが変わったら、GSCのサイトとGA4のプロパティの選択はやり直す。前のサイト向けの質問も作り直す
        m.gscSiteUrl = null;
        m.ga4PropertyId = null;
        m.ga4PropertyName = null;
        delete m.setupQuestions;
      }
      Object.assign(m, input);
      save();
      res.json({ media: mediaView(m) });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.delete('/api/registered-media/:id', requireEnabled, requireLogin, (req, res) => {
    const list = mediaList(req.user);
    const m = list.find((x) => x.id === req.params.id);
    if (!m) return res.status(404).json({ error: 'メディアが見つかりません' });
    req.user.media = list.filter((x) => x !== m);
    if (req.user.integrations) delete req.user.integrations[`wordpress:${m.id}`]; // そのメディアのWordPress接続も消す
    save();
    res.json({ ok: true });
  });

  // ---- 登録済みメディアのリンク（記事のボタンのリンク先）。ログイン中のアカウントのメディアだけを扱う ----
  const withMedia = (req, res, next) => {
    const m = getRegisteredMedia(req.user.id, req.params.id);
    if (!m) return res.status(404).json({ error: 'メディアが見つかりません' });
    m.links = m.links || [];
    req.regMedia = m;
    next();
  };

  app.get('/api/registered-media/:id/links', requireEnabled, requireLogin, withMedia, (req, res) => {
    res.json({ links: req.regMedia.links, defaultLinkId: req.regMedia.defaultLinkId || null });
  });

  app.post('/api/registered-media/:id/links', requireEnabled, requireLogin, withMedia, (req, res) => {
    try {
      const input = cleanLinkInput(req.body);
      const m = req.regMedia;
      if (m.links.length >= MAX_LINKS) return res.status(400).json({ error: `登録できるリンクは、${MAX_LINKS}件までです` });
      const dup = m.links.find((l) => l.url.toLowerCase() === input.url.toLowerCase());
      if (dup) return res.status(409).json({ error: `このURLは、すでに登録されています（名前：${dup.label}）`, existing: dup });
      const link = { id: crypto.randomBytes(5).toString('hex'), label: input.label, url: input.url };
      m.links.push(link);
      m.defaultLinkId = link.id; // 登録したリンクを、次回の初期値にする
      save();
      res.status(201).json({ link, defaultLinkId: m.defaultLinkId });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // 選んだリンクを、次回の初期値にする
  app.post('/api/registered-media/:id/links/:linkId/use', requireEnabled, requireLogin, withMedia, (req, res) => {
    const link = req.regMedia.links.find((l) => l.id === req.params.linkId);
    if (!link) return res.status(404).json({ error: 'リンクが見つかりません' });
    req.regMedia.defaultLinkId = link.id;
    save();
    res.json({ ok: true });
  });

  app.delete('/api/registered-media/:id/links/:linkId', requireEnabled, requireLogin, withMedia, (req, res) => {
    const m = req.regMedia;
    const link = m.links.find((l) => l.id === req.params.linkId);
    if (!link) return res.status(404).json({ error: 'リンクが見つかりません' });
    m.links = m.links.filter((l) => l !== link);
    if (m.defaultLinkId === link.id) m.defaultLinkId = null;
    save();
    res.json({ ok: true, defaultLinkId: m.defaultLinkId });
  });

  // ---- 施策のステータス管理（ログイン中のアカウント自身のデータだけを扱う） ----
  const mine = (user) => db.measures.filter((m) => m.userId === user.id);
  // 一覧に出す形：ユーザーIDと、容量の大きい「リライト後の記事本文」は除く（本文は、開くときに別に取得する）
  const view = ({ userId, rewrite, ...m }) => ({ ...m, hasRewrite: !!rewrite });

  app.get('/api/measures', requireEnabled, requireLogin, (req, res) => {
    const list = mine(req.user).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const counts = Object.fromEntries(STATUSES.map((s) => [s, list.filter((m) => m.status === s).length]));
    res.json({ measures: list.map(view), counts, total: list.length, statuses: STATUSES });
  });

  app.post('/api/measures', requireEnabled, requireLogin, (req, res) => {
    try {
      const input = cleanMeasureInput(req.body || {}, { partial: false });
      const now = new Date().toISOString();
      const m = { id: crypto.randomBytes(6).toString('hex'), userId: req.user.id, title: input.title, memo: input.memo || '', status: input.status || STATUSES[0], createdAt: now, updatedAt: now };
      db.measures.push(m);
      save();
      res.status(201).json({ measure: view(m) });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.put('/api/measures/:id', requireEnabled, requireLogin, (req, res) => {
    const m = mine(req.user).find((x) => x.id === req.params.id); // 他のアカウントの施策は、存在しないものとして扱う
    if (!m) return res.status(404).json({ error: '施策が見つかりません' });
    try {
      const input = cleanMeasureInput(req.body || {}, { partial: true });
      const now = new Date().toISOString();
      // リライトの施策を「完了」にした日を、リライト（公開）した日として記録する（効果測定の基準日）
      if (input.status === '完了' && m.status !== '完了' && m.kind === 'rewrite' && !m.rewrittenAt) m.rewrittenAt = now;
      Object.assign(m, input, { updatedAt: now });
      save();
      res.json({ measure: view(m) });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.delete('/api/measures/:id', requireEnabled, requireLogin, (req, res) => {
    const m = mine(req.user).find((x) => x.id === req.params.id);
    if (!m) return res.status(404).json({ error: '施策が見つかりません' });
    db.measures = db.measures.filter((x) => x !== m);
    save();
    res.json({ ok: true });
  });
}

// 施策の作成・取得・更新（リライト機能など、他のモジュールから使う）
function createMeasure(userId, fields) {
  const now = new Date().toISOString();
  const m = { id: crypto.randomBytes(6).toString('hex'), userId, title: '', memo: '', status: STATUSES[0], createdAt: now, updatedAt: now, ...fields };
  db.measures.push(m);
  save();
  return m;
}
const findMeasure = (userId, id) => db.measures.find((m) => m.userId === userId && m.id === id) || null;
function updateMeasure(userId, id, patch) {
  const m = findMeasure(userId, id);
  if (!m) return null;
  Object.assign(m, patch, { updatedAt: new Date().toISOString() });
  save();
  return m;
}
const listMeasures = (userId) => db.measures.filter((m) => m.userId === userId);

module.exports = { install, PUBLIC_LOGIN, createMeasure, findMeasure, updateMeasure, listMeasures, STATUSES, ENABLED, setIntegration, getIntegration, getRegisteredMedia, updateRegisteredMedia };
