// メディアを設定するときの、一次情報の聞き取り。
// 既存の記事と、Search Consoleの検索語をもとに、「競合に勝つには、こういう情報が必要」を質問にする。
// 答えは任意（一つも答えなくても先に進める）。答えた分は一次情報として保存され、方向性・記事テーマ・記事作成で使われる。
const crypto = require('crypto');
const accounts = require('./accounts');
const primary = require('./primary');
const gsc = require('./gsc');

const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const MAX_QUESTIONS = 8;

// 質問を作り直すときの、利用者の要望の種類
const FEEDBACK_KINDS = {
  offtarget: '質問が的外れ',
  newdirection: '方向性をがらっと変えたい',
  easier: 'もっと答えやすい質問にしてほしい',
  deeper: 'もっと深く（専門的に）聞いてほしい',
};
function cleanFeedback(input) {
  if (!input || !FEEDBACK_KINDS[input.kind]) return null;
  return { kind: input.kind, text: clip(input.text, 500), at: new Date().toISOString() };
}

const PROFILE_SYSTEM = `あなたは編集者です。与えられたサイトの内容（概要・記事のタイトル・検索語）から、読み取れる範囲で、このメディアの基本情報の下書きをJSONで作ってください。
- 読み取れない項目は、空文字にする。推測で、実績・数字・社名・地名を作らない。
- company: 会社名・屋号（サイトから明確に分かる場合のみ）
- business: 事業内容 / services: 商品・サービス / customers: 想定される読者・お客様
- area: 対象エリア（全国か、特定の地域か。分かる場合のみ）
- goal: メディアの目的（集客・問い合わせ・売上・認知拡大など。内容から読み取れる場合のみ）
- focus: 特に集客を強化したいと思われるサービス（記事の傾向から読み取れる場合のみ）
各項目は、短く（100文字以内）。フォーマット: {"company":"","business":"","services":"","customers":"","area":"","goal":"","focus":""}`;

// 質問に回答したら、その途中保存は消す
function clearDraft(reg, question) {
  const q = reg.setupQuestions;
  if (q?.drafts?.[question]) delete q.drafts[question];
}

const SYSTEM = `あなたは、SEOとコンテンツ戦略の担当者です。このメディアが検索で競合に勝つために、運営者から聞き出す必要がある「一次情報（その会社にしかない事実・経験・データ）」を洗い出し、質問にしてください。
考え方: 材料（記事のタイトル、テーマ、検索語と順位）から、(1)表示されているのに順位が伸びていない検索語、(2)どのサイトでも書けそうな一般論になりやすいテーマ、(3)まだ扱っていないテーマ、を見つけ、そこで差をつけるのに必要な情報を選びます。
- 質問は5〜8個。重要な順に並べる。
- 1問につき1つのことだけを聞く。専門用語を使いすぎず、運営者が自分の経験から答えられる聞き方にする。
- why には、その情報があると、競合の記事とどう差がつくかを1文で書く。
- basis には、根拠にした記事や検索語を短く書く。材料に根拠がなければ、空文字にする。
- example には、答え方の例を書く。実在しない数字や事例を、事実のように書かない（数字は「◯件」のように伏せる）。
- category は「実績・事例」「お客様の声・相談」「現場の知見・ノウハウ」「数値・データ」「商品・サービス」「その他」のどれか。
- 登録済みの情報で分かることは、聞かない。
- 競合サイトの中身は与えられていないので、競合の記事内容を断定しない。
- 「利用者の要望」が与えられた場合は、それを最優先にする。「的外れ」なら、前回の質問と違う切り口にする。「方向性を変えたい」なら、記事や検索語の傾向よりも、利用者が示した新しい方向を優先し、その方向で競合に勝つために必要な情報を聞く。「答えやすく」なら、短く答えられる聞き方にする。「深く」なら、専門家としての判断や根拠を引き出す聞き方にする。
結果はJSONで返してください。フォーマット: {"questions":[{"question":"","why":"","basis":"","example":"","category":""}]}`;

// AIが使えないときの、定型の質問
const FALLBACK = [
  { question: 'お客様から、よく相談されることは何ですか？', why: '実際の相談内容は、他のサイトには書けない情報です。', example: '例：「〇〇をしたのに効果が出ない」という相談が多い', category: 'お客様の声・相談' },
  { question: '印象に残っている支援や施工の事例を、1つ教えてください。', why: '具体的な事例があると、一般論の記事と差がつきます。', example: '例：◯◯で困っていたお客様に、◯◯を行い、◯◯になった', category: '実績・事例' },
  { question: '現場で「これは知っておいたほうがよい」と感じる注意点は何ですか？', why: '経験者の注意点は、読者の信頼につながります。', example: '例：見積もりの前に、◯◯を確認しないと後で困る', category: '現場の知見・ノウハウ' },
  { question: '実績として出せる数字はありますか（件数・年数・期間など）。', why: '数字は、記事の根拠になります。', example: '例：創業◯年、対応件数は年間◯件', category: '数値・データ' },
  { question: '他社と比べて、自社の商品やサービスが違う点は何ですか？', why: '違いが分かると、問い合わせにつながる記事になります。', example: '例：担当者が最後まで同じ、◯◯まで無料で対応する', category: '商品・サービス' },
];

function cleanQuestions(list) {
  return (Array.isArray(list) ? list : []).slice(0, MAX_QUESTIONS).map((q) => ({
    id: `sq_${crypto.randomBytes(4).toString('hex')}`,
    question: clip(q?.question, 200),
    why: clip(q?.why, 200),
    basis: clip(q?.basis, 150),
    example: clip(q?.example, 200),
    category: primary.CATEGORIES.includes(q?.category) ? q.category : 'その他',
  })).filter((q) => q.question);
}

function install(app, { ownedMedia, getStructured, contentMaterial, loadGsc, applyRegisteredSite, onChange }) {
  const guard = (req, res) => {
    if (!accounts.ENABLED) { res.status(404).json({ error: 'accounts_disabled' }); return null; }
    if (!req.user) { res.status(401).json({ error: 'login_required' }); return null; }
    const m = ownedMedia(req, req.body?.mediaId);
    if (!m) { res.status(404).json({ error: 'media profile not found' }); return null; }
    const reg = m.regId ? accounts.getRegisteredMedia(req.user.id, m.regId) : null;
    if (!reg) { res.status(400).json({ error: '登録済みのメディアを選んでください' }); return null; }
    return { m, reg };
  };

  // 質問と、すでに答えたかどうか
  const view = (reg) => {
    const saved = reg.setupQuestions;
    const answers = new Map((reg.primaryInfo || []).filter((x) => x.question).map((x) => [x.question, x.text]));
    const drafts = saved.drafts || {};
    return {
      questions: saved.items.map((q) => ({ ...q, answer: answers.get(q.question) || '', draft: drafts[q.question] || '' })),
      mode: saved.mode,
      basis: saved.basis,
      generatedAt: saved.generatedAt,
      feedback: saved.feedback || null,
    };
  };

  async function generate(req, m, reg, feedback) {
    const material = await contentMaterial(req, m);
    const a = m.existingAnalysis?.real ? m.existingAnalysis : null;
    const parts = [material.text || '既存コンテンツの材料: なし'];
    if (a?.gaps?.length) parts.push(`未着手と思われるテーマ: ${a.gaps.join('、')}`);
    if (a?.coverageNote) parts.push(`カバレッジの傾向: ${a.coverageNote}`);
    loadGsc(req, m);
    applyRegisteredSite(req, m);
    let opportunities = 0;
    if (m.gsc?.siteUrl) {
      try {
        const list = await gsc.fetchOpportunityQueries(m.gsc);
        opportunities = list.length;
        if (list.length) parts.push(`表示されているのに、順位が伸びきっていない検索語:\n${list.map((q) => `- ${q.query}（表示${q.impressions}・クリック${q.clicks}・順位${q.position}）`).join('\n')}`);
      } catch (e) { console.warn('[最初の質問：GSCの取得失敗]', e.message); }
    }
    const profile = primary.profileText(reg);
    const known = primary.promptItems(reg);
    if (profile || known.length) parts.push(`次の情報は登録済みです。ここから分かることは、質問しないでください。\n${profile}\n${known.map((p) => `- ${p.label}: ${p.text}`).join('\n')}`);

    if (feedback) {
      const before = (reg.setupQuestions?.items || []).map((q) => `- ${q.question}`);
      parts.push(`【利用者の要望（最優先）】\n種類: ${FEEDBACK_KINDS[feedback.kind]}\n内容: ${feedback.text || '（記入なし）'}`);
      if (before.length) parts.push(`前回の質問（同じ聞き方は避ける）:\n${before.join('\n')}`);
    }
    const { data, mode } = await getStructured({ system: SYSTEM, user: parts.join('\n'), label: 'setup-questions', simulate: () => ({ questions: FALLBACK }) });
    let items = cleanQuestions(data.questions);
    let usedMode = mode;
    if (!items.length) { items = cleanQuestions(FALLBACK); usedMode = 'simulated-fallback'; }
    // 途中保存した回答は、質問を作り直しても（同じ質問が残れば）消さない
    return { items, mode: usedMode, basis: { ...material.basis, opportunities }, generatedAt: new Date().toISOString(), drafts: reg.setupQuestions?.drafts || {}, feedback: feedback || null };
  }

  app.post('/api/media/setup-questions', async (req, res) => {
    const ctx = guard(req, res);
    if (!ctx) return;
    const { m, reg } = ctx;
    try {
      // 一度作った質問は保存して使い回す（開くたびにAIを呼ばない）。定型の質問だった場合は、作り直す。
      if (!reg.setupQuestions || req.body?.regenerate || reg.setupQuestions.mode !== 'ai') {
        const feedback = req.body?.regenerate ? cleanFeedback(req.body.feedback) : null;
        if (feedback?.kind === 'newdirection' && !feedback.text) return res.status(400).json({ error: 'どんな方向に変えたいかを、書いてください' });
        const setupQuestions = await generate(req, m, reg, feedback);
        // 要望を反映できなかったとき（AIが使えないなど）は、今の質問を残す
        if (feedback && setupQuestions.mode !== 'ai') return res.status(502).json({ error: 'AIが使えず、ご要望を反映した質問を作れませんでした。今の質問は、そのまま残しています' });
        accounts.updateRegisteredMedia(req.user.id, reg.id, { setupQuestions });
      }
      res.json(view(accounts.getRegisteredMedia(req.user.id, reg.id)));
    } catch (e) {
      console.warn('[最初の質問の作成失敗]', e.message);
      res.status(502).json({ error: '質問を作成できませんでした。スキップして、先に進めます' });
    }
  });

  // 回答の途中保存（空欄の分は、保存済みの下書きを消す）。一次情報にはしない
  app.post('/api/media/setup-draft', (req, res) => {
    const ctx = guard(req, res);
    if (!ctx) return;
    const q = ctx.reg.setupQuestions;
    if (!q) return res.json({ saved: 0 });
    const drafts = { ...(q.drafts || {}) };
    let saved = 0;
    for (const x of Array.isArray(req.body?.answers) ? req.body.answers.slice(0, MAX_QUESTIONS) : []) {
      const item = q.items.find((i) => i.id === x?.id);
      if (!item) continue;
      const text = clip(x?.text, 1500);
      if (text) { drafts[item.question] = text; saved += 1; } else delete drafts[item.question];
    }
    accounts.updateRegisteredMedia(req.user.id, ctx.reg.id, { setupQuestions: { ...q, drafts } });
    res.json({ saved });
  });

  // サイトの内容から、会社・メディアの基本情報の下書きをAIが作る（空欄の項目だけ。読み取れないものは空のまま）
  app.post('/api/media/profile-suggest', async (req, res) => {
    const ctx = guard(req, res);
    if (!ctx) return;
    const { m, reg } = ctx;
    if (!m.existingAnalysis?.real) return res.status(400).json({ error: '先に、既存メディアの分析を行ってください（サイトの内容から下書きを作ります）' });
    const empty = ['company', 'business', 'services', 'customers', 'area', 'goal', 'focus'].filter((k) => !(reg.profile || {})[k]);
    if (!empty.length) return res.json({ suggestions: {}, mode: 'ai' });
    try {
      const material = await contentMaterial(req, m);
      const { data, mode } = await getStructured({
        system: PROFILE_SYSTEM,
        user: material.text || '材料なし',
        label: 'profile-suggest',
        simulate: () => ({}),
      });
      const suggestions = {};
      for (const k of empty) { const v = clip(data?.[k], 300); if (v) suggestions[k] = v; }
      res.json({ suggestions, mode });
    } catch (e) {
      console.warn('[基本情報の下書き失敗]', e.message);
      res.status(502).json({ error: '下書きを作成できませんでした' });
    }
  });

  app.post('/api/media/setup-answers', (req, res) => {
    const ctx = guard(req, res);
    if (!ctx) return;
    const { reg } = ctx;
    const items = reg.setupQuestions?.items || [];
    let saved = 0;
    for (const x of Array.isArray(req.body?.answers) ? req.body.answers.slice(0, MAX_QUESTIONS) : []) {
      const q = items.find((i) => i.id === x?.id);
      const text = clip(x?.text, 1500);
      if (!q || !text || primary.isEmptyAnswer(text)) continue;
      // 同じ質問にすでに答えていれば、その内容を置き換える
      const list = accounts.getRegisteredMedia(req.user.id, reg.id).primaryInfo || [];
      const prev = list.find((p) => p.question === q.question);
      clearDraft(reg, q.question);
      if (prev) {
        if (prev.text === text) continue;
        prev.text = text;
        prev.updatedAt = new Date().toISOString();
        accounts.updateRegisteredMedia(req.user.id, reg.id, { primaryInfo: list });
        saved += 1;
      } else if (primary.addItem(req.user.id, reg.id, { category: q.category, text, question: q.question, source: 'setup' })) {
        saved += 1;
      }
    }
    if (saved) onChange(req.user.id, reg.id);
    res.json({ saved });
  });
}

module.exports = { install };
