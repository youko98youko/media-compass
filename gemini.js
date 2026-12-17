// Google Gemini API（文章の生成・校正、Nano Banana による画像生成）
// SDKは使わず、REST（generateContent）を直接呼ぶ。APIキーは、環境変数 GEMINI_API_KEY（Google AI Studio で発行）。
// ※ Googleワークスペース（Geminiの画面）の契約とは別物。APIの利用は別課金（無料枠あり）。
const BASE = (process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');

const TEXT_MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const PROOFREAD_MODEL = process.env.GEMINI_PROOFREAD_MODEL || TEXT_MODEL;
const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-image'; // Nano Banana 2
const IMAGE_ASPECT = process.env.GEMINI_IMAGE_ASPECT || '3:2'; // 横長（OpenAI版の1536x1024と同じ比率）
const IMAGE_SIZE = process.env.GEMINI_IMAGE_SIZE || '1K'; // 1K / 2K / 4K（大きいほど高コスト）
const THINKING = process.env.GEMINI_THINKING_LEVEL || ''; // 空＝モデルの既定。MINIMAL / LOW / MEDIUM / HIGH（浅いほど速く・安い）
const PROOFREAD_ON = !/^(0|false|off|no)$/i.test(process.env.GEMINI_PROOFREAD || '1'); // 記事の自動校正（既定：オン）

function keyHeader() {
  return { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY };
}

async function post(model, body, timeoutMs) {
  const res = await fetch(`${BASE}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: keyHeader(),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error?.message || `HTTP ${res.status}`;
    let hint = '';
    if (res.status === 400 && /API key/i.test(msg)) hint = '（APIキーが正しくない可能性があります）';
    else if (res.status === 404) hint = `（モデル名 ${model} が見つかりません。環境変数でモデル名を確認してください）`;
    else if (res.status === 429) hint = '（利用上限に達しました。しばらく待つか、Google側の利用枠・課金設定を確認してください）';
    else if (res.status === 403) hint = '（このキーでは使えません。キーの権限・課金設定を確認してください）';
    throw new Error(`Gemini API error ${res.status}: ${String(msg).slice(0, 300)}${hint}`);
  }
  return data;
}

function partsOf(data) {
  const parts = data.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) {
    const why = data.promptFeedback?.blockReason || data.candidates?.[0]?.finishReason || '空の応答';
    throw new Error(`Gemini API: 結果が得られませんでした（${why}）`);
  }
  return parts.filter((p) => !p.thought); // 考えた過程の部分は除く
}

// 文章をJSONで得る（呼び出し側が extractJSON で読み取る）
async function generateText(systemPrompt, userPrompt, { model = TEXT_MODEL, maxOutputTokens = 16000 } = {}) {
  const generationConfig = { responseMimeType: 'application/json', maxOutputTokens };
  if (THINKING) generationConfig.thinkingConfig = { thinkingLevel: THINKING.toUpperCase() };
  const data = await post(model, {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    generationConfig,
  }, 180000);
  const text = partsOf(data).map((p) => p.text || '').join('');
  if (!text.trim()) throw new Error(`Gemini API: 文章が空でした（${data.candidates?.[0]?.finishReason || '理由不明'}）`);
  return text;
}

// 画像を1枚生成する。{ buffer, mime } を返す
async function generateImage(prompt) {
  const data = await post(IMAGE_MODEL, {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: { aspectRatio: IMAGE_ASPECT, imageSize: IMAGE_SIZE },
    },
  }, 120000);
  const img = partsOf(data).find((p) => (p.inlineData || p.inline_data)?.data);
  if (!img) {
    const note = partsOf(data).map((p) => p.text || '').join('').trim().slice(0, 120);
    throw new Error(`画像生成の結果が空でした${note ? `（${note}）` : ''}`);
  }
  const d = img.inlineData || img.inline_data;
  return { buffer: Buffer.from(d.data, 'base64'), mime: d.mimeType || d.mime_type || 'image/png' };
}

// ---------------------------------------------------------------
// 記事の校正（誤字・文法・不自然な表現だけを直す。内容・数字・固有名詞は変えない）
// ---------------------------------------------------------------
const SKIP_TYPES = new Set(['quote']); // お客様の声などの引用は、言い換えない

// 校正の対象になる文字列を、記事のブロックから、(ブロック番号, 書き換え用の関数, 元の文字列) の形で集める
function collectTexts(article) {
  const out = [];
  (article.blocks || []).forEach((b, bi) => {
    if (!b || SKIP_TYPES.has(b.type)) return;
    const add = (get, set) => { const v = get(); if (typeof v === 'string' && v.trim()) out.push({ bi, text: v, set }); };
    if (['paragraph', 'h2', 'h3', 'callout'].includes(b.type)) add(() => b.text, (v) => { b.text = v; });
    if (b.type === 'cta') add(() => b.text, (v) => { b.text = v; });
    if (b.type === 'list' && Array.isArray(b.items)) b.items.forEach((_, i) => add(() => b.items[i], (v) => { b.items[i] = v; }));
    if (b.type === 'table') {
      add(() => b.caption, (v) => { b.caption = v; });
      (b.rows || []).forEach((r, ri) => (r || []).forEach((_, ci) => add(() => b.rows[ri][ci], (v) => { b.rows[ri][ci] = v; })));
    }
  });
  return out;
}

// 校正した文章が、元の意味を変えていないかの、簡易チェック（数字と、長さの大きなずれ）
function looksSafe(before, after) {
  if (typeof after !== 'string' || !after.trim()) return false;
  if (after.length > before.length * 1.5 + 20 || after.length < before.length * 0.5 - 20) return false;
  const nums = (s) => (String(s).match(/\d+(?:[.,]\d+)?/g) || []).sort().join('|');
  return nums(before) === nums(after);
}

// 記事を校正して、直した箇所の数を返す。失敗したら例外（呼び出し側で、校正なしのまま進める）
async function proofreadArticle(article, callOptions) {
  if (!PROOFREAD_ON) return { changed: 0, skipped: true };
  const items = collectTexts(article);
  if (!items.length) return { changed: 0 };
  const system = `あなたは日本語の校正者です。渡された文字列の配列を、1つずつ校正し、同じ順序・同じ個数の配列で返してください。
直してよいのは、誤字・脱字、助詞や活用の誤り、文法の誤り、不自然な言い回し、表記ゆれ、読みにくい箇所だけです。
内容は絶対に変えないでください。事実、数字、固有名詞、金額、年数、書いてある主張を、足さない・削らない・変えない。直す必要がなければ、元の文字列をそのまま返す。
文体（です・ます調など）と、文字列の長さは、できるだけ保ってください。
出力は、JSONで {"texts":["...", "..."]} の形のみ。`;
  const user = JSON.stringify({ texts: items.map((it) => it.text) });
  const raw = await generateText(system, user, { model: PROOFREAD_MODEL, maxOutputTokens: 16000, ...callOptions });
  const start = raw.indexOf('{');
  const parsed = JSON.parse(raw.slice(start, raw.lastIndexOf('}') + 1));
  if (!Array.isArray(parsed.texts) || parsed.texts.length !== items.length) throw new Error('校正結果の個数が合いませんでした');
  let changed = 0;
  items.forEach((it, i) => {
    const next = parsed.texts[i];
    if (next !== it.text && looksSafe(it.text, next)) { it.set(next); changed += 1; }
  });
  return { changed };
}

// 起動時の確認：指定したモデル名が、実際に存在するか（キーを使い、本文は生成しない）
async function checkModels(models) {
  const names = [...new Set(models || [TEXT_MODEL, PROOFREAD_MODEL, IMAGE_MODEL])];
  const result = [];
  for (const m of names) {
    try {
      const res = await fetch(`${BASE}/v1beta/models/${encodeURIComponent(m)}`, { headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY }, signal: AbortSignal.timeout(15000) });
      result.push({ model: m, ok: res.ok, status: res.status });
    } catch (e) {
      result.push({ model: m, ok: false, status: 0, error: e.message });
    }
  }
  return result;
}

module.exports = { TEXT_MODEL, PROOFREAD_MODEL, IMAGE_MODEL, IMAGE_SIZE, PROOFREAD_ON, generateText, generateImage, proofreadArticle, checkModels };
