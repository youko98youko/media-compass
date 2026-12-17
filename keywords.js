// キーワードの検索ボリュームを取得する部分（外部APIは、後から設定する）
//
// 今は「未設定」が既定。APIを決めたら、次のどちらかで使えるようになる。
//  (1) 汎用の形式：KEYWORD_VOLUME_PROVIDER=http と KEYWORD_VOLUME_API_URL（必要なら KEYWORD_VOLUME_API_KEY）
//      送る内容   POST { "keywords": ["..."], "country": "JP", "language": "ja" }（キーは Authorization: Bearer）
//      受け取る形 { "results": [ { "keyword": "...", "volume": 1200 } ] }
//  (2) サービス専用の形式：下の PROVIDERS に、{ label, missing(), fetch(keywords) } を1つ追加する。
const PROVIDER = String(process.env.KEYWORD_VOLUME_PROVIDER || '').trim().toLowerCase();
const CACHE_MS = 24 * 60 * 60 * 1000; // 同じ語を何度も問い合わせない（API料金の節約）
const MAX_KEYWORDS = 50; // 1回の問い合わせの上限

const PROVIDERS = {
  http: {
    label: '汎用API',
    missing: () => (process.env.KEYWORD_VOLUME_API_URL ? [] : ['KEYWORD_VOLUME_API_URL']),
    async fetch(keywords) {
      const headers = { 'content-type': 'application/json' };
      if (process.env.KEYWORD_VOLUME_API_KEY) headers.authorization = `Bearer ${process.env.KEYWORD_VOLUME_API_KEY}`;
      const res = await fetch(process.env.KEYWORD_VOLUME_API_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({ keywords, country: 'JP', language: 'ja' }),
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error(`検索ボリュームAPI error ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data.results)) throw new Error('検索ボリュームAPIの応答の形式が違います（results がありません）');
      return data.results;
    },
  },
};

const cache = new Map(); // keyword -> { volume, at }

function status() {
  const p = PROVIDERS[PROVIDER];
  if (!p) return { configured: false, provider: PROVIDER || null, label: null, missing: ['KEYWORD_VOLUME_PROVIDER'] };
  const missing = p.missing();
  return { configured: !missing.length, provider: PROVIDER, label: p.label, missing };
}

// Map(keyword -> 月間検索ボリューム)。未設定なら空のMap。取得できなかった語は、入れない。
async function getVolumes(keywords) {
  const out = new Map();
  if (!status().configured) return out;
  const unique = [...new Set(keywords.map((k) => String(k || '').trim()).filter(Boolean))].slice(0, MAX_KEYWORDS);
  const need = [];
  for (const k of unique) {
    const c = cache.get(k);
    if (c && Date.now() - c.at < CACHE_MS) out.set(k, c.volume);
    else need.push(k);
  }
  if (need.length) {
    for (const r of await PROVIDERS[PROVIDER].fetch(need)) {
      const k = String(r?.keyword || '').trim();
      const v = Number(r?.volume);
      if (!need.includes(k) || r?.volume === null || !Number.isFinite(v) || v < 0) continue;
      cache.set(k, { volume: Math.round(v), at: Date.now() });
      out.set(k, Math.round(v));
    }
  }
  return out;
}

module.exports = { status, getVolumes };
