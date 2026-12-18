// Google Analytics 4（GA4）の読み取り。認証は、Search Consoleと同じGoogle連携（gsc.js）を使う。
// 取得するのは読み取り専用の権限のみ（analytics.readonly）。
// Google Cloud側で「Google Analytics Data API」と「Google Analytics Admin API」を有効にする必要がある。
const gsc = require('./gsc');

const ADMIN_API = process.env.GA4_ADMIN_API_BASE || 'https://analyticsadmin.googleapis.com/v1beta';
const DATA_API = process.env.GA4_DATA_API_BASE || 'https://analyticsdata.googleapis.com/v1beta';

class Ga4Error extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// 連携した時に、GA4の読み取りが許可されたか（権限の記録がない古い接続は、呼び出してみて判定する）
const hasScope = (conn) => !conn?.scope || conn.scope.split(' ').includes(gsc.GA4_SCOPE);
const NEED_RECONNECT = 'GA4を読み取る許可がありません。「設定」の画面で、Googleを「連携し直す」してください（認証画面で、Google アナリティクスの項目にもチェックを入れます）';

async function call(conn, url, body) {
  if (!hasScope(conn)) throw new Ga4Error('scope', NEED_RECONNECT);
  const token = await gsc.getAccessToken(conn);
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = JSON.stringify(data.error || {});
    if (/SCOPE_INSUFFICIENT|insufficient authentication scopes/i.test(detail)) throw new Ga4Error('scope', NEED_RECONNECT);
    if (/SERVICE_DISABLED|has not been used|it is disabled/i.test(detail)) throw new Ga4Error('api_disabled', 'Google Cloudで「Google Analytics Data API」と「Google Analytics Admin API」が有効になっていません。有効にして、数分待ってから、もう一度お試しください');
    if (res.status === 403) throw new Ga4Error('forbidden', 'このGoogleアカウントには、このGA4プロパティを見る権限がありません');
    throw new Ga4Error('error', `GA4 APIエラー(${res.status}): ${data.error?.message || ''}`.trim());
  }
  return data;
}

// このアカウントで見られるGA4プロパティの一覧
async function listProperties(conn) {
  const out = [];
  let pageToken = '';
  for (let i = 0; i < 10; i += 1) {
    const data = await call(conn, `${ADMIN_API}/accountSummaries?pageSize=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`);
    for (const a of data.accountSummaries || []) {
      for (const p of a.propertySummaries || []) out.push({ property: p.property, name: p.displayName || p.property, account: a.displayName || '' });
    }
    pageToken = data.nextPageToken || '';
    if (!pageToken) break;
  }
  return out;
}

const hostOf = (u) => { try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };

// サイトURLと同じドメインを計測しているプロパティに、印を付けて先頭に並べる（先頭の40件まで調べる）
async function matchProperties(conn, properties, siteUrl) {
  const host = hostOf(siteUrl);
  const list = properties.map((p) => ({ ...p, matched: false }));
  const targets = list.slice(0, 40);
  for (let i = 0; i < targets.length; i += 5) {
    await Promise.all(targets.slice(i, i + 5).map(async (p) => {
      try {
        const data = await call(conn, `${ADMIN_API}/${p.property}/dataStreams`);
        p.matched = !!host && (data.dataStreams || []).some((s) => hostOf(s.webStreamData?.defaultUri || '') === host);
      } catch { /* 調べられないプロパティは、印なし */ }
    }));
  }
  return list.sort((a, b) => Number(b.matched) - Number(a.matched));
}

// 複数のレポートを、まとめて取得する（1回に5件まで）。戻り値：レポートごとの行の配列（項目名 → 値）
async function batchReports(conn, property, requests) {
  if (!/^properties\/\d+$/.test(property)) throw new Ga4Error('error', 'GA4プロパティが正しくありません');
  const data = await call(conn, `${DATA_API}/${property}:batchRunReports`, { requests });
  return requests.map((_, i) => {
    const r = data.reports?.[i] || {};
    const dims = (r.dimensionHeaders || []).map((h) => h.name);
    const mets = (r.metricHeaders || []).map((h) => h.name);
    return (r.rows || []).map((row) => {
      const o = {};
      dims.forEach((n, j) => { o[n] = row.dimensionValues[j]?.value ?? ''; });
      mets.forEach((n, j) => { o[n] = Number(row.metricValues[j]?.value || 0); });
      return o;
    });
  });
}

module.exports = { listProperties, matchProperties, batchReports, hostOf, Ga4Error };
