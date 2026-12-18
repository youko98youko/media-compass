// メディアを設定するときの、一次情報の聞き取り画面。
// 共通の関数（shell・mediaApi など）は app.js にある。ここでは関数の定義だけを行う。
let setupDraft = {}; // 質問文 -> 入力途中の回答（画面を行き来しても消えないように）
let setupDraftReg = null;
// 質問を変えるときの、ご要望の種類（名前、入力欄の例）
const SETUP_KINDS = {
  offtarget: ['質問が的外れ', '例：うちは◯◯が中心なので、◯◯に関する質問にしてほしい（空欄でも大丈夫です）'],
  newdirection: ['方向性をがらっと変えたい', '例：これからは、法人向けの◯◯に力を入れたい。個人向けの話は減らしたい（必ず書いてください）'],
  easier: ['もっと答えやすい質問にしてほしい', '例：数字や事例ではなく、日々の気づきを聞いてほしい（空欄でも大丈夫です）'],
  deeper: ['もっと深く（専門的に）聞いてほしい', '例：判断の基準や、失敗した経験を聞いてほしい（空欄でも大丈夫です）'],
};
let setupRequest = 0; // 読み込みを待たずに先へ進んだとき、あとから届いた結果で画面を書き換えないための番号

function setupNext() {
  if (draftTimer) saveSetupDraft(false);
  setupRequest += 1;
  if (state.setupFrom === 'library') renderInfoLibrary();
  else startDirectionIntent();
}
function setupBack() {
  if (draftTimer) saveSetupDraft(false);
  setupRequest += 1;
  if (state.setupFrom === 'library') renderInfoLibrary();
  else renderExistingAnalysisResult();
}
const setupBackLabel = () => (state.setupFrom === 'library' ? '← 一次情報に戻る' : '← 分析結果に戻る');
const setupNextLabel = () => (state.setupFrom === 'library' ? '一次情報に戻る →' : '次へ（方向性の設計）→');

async function renderSetupHearing({ regenerate = false, feedback = null } = {}) {
  state.screen = 'setupHearing';
  if (!state.registeredMedia) { setupNext(); return; }
  if (setupDraftReg !== state.registeredMedia.id) { setupDraft = {}; setupDraftReg = state.registeredMedia.id; }
  const mine = ++setupRequest;
  shell(`<div class="wrap"><div class="loading-box"><div class="spinner"></div>このメディアが競合に勝つために、どんな情報が必要かを考えています…<br><span style="font-size:11.5px;color:var(--sub);">記事とSearch Consoleの内容を読み取ります（30秒ほどかかることがあります）</span></div>
    <div class="btn-row" style="justify-content:center;"><button class="btn ghost" id="setup-skip-wait">待たずにスキップする →</button></div></div>`, { active: false });
  document.getElementById('setup-skip-wait').addEventListener('click', setupNext);
  let data;
  try {
    if (!state.mediaId) await ensureWorkspace(state.registeredMedia);
    data = await mediaApi('POST', '/api/media/setup-questions', { mediaId: state.mediaId, regenerate, feedback });
  } catch (e) {
    if (e.authExpired || mine !== setupRequest) return;
    shell(`<div class="wrap"><div class="missing-box"><div class="h">質問を作成できませんでした</div>${esc(e.message)}</div>
      <div class="btn-row"><button class="btn navy" id="setup-next">${setupNextLabel()}</button><button class="btn outline" id="setup-retry">もう一度試す</button><button class="btn ghost" id="setup-back">${setupBackLabel()}</button></div></div>`, { active: false });
    document.getElementById('setup-next').addEventListener('click', setupNext);
    document.getElementById('setup-retry').addEventListener('click', () => renderSetupHearing({ regenerate, feedback }));
    document.getElementById('setup-back').addEventListener('click', setupBack);
    return;
  }
  if (mine !== setupRequest) return;
  drawSetupHearing(data);
  pushHistory();
}

// 回答の途中保存（入力が止まって1.5秒後に、自動で保存する。保存しても、一次情報にはならない）
let draftTimer = null;
function scheduleDraftSave() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => saveSetupDraft(false), 1500);
}
async function saveSetupDraft(manual) {
  clearTimeout(draftTimer);
  draftTimer = null;
  const els = [...app.querySelectorAll('[data-setup]')];
  if (!els.length) return;
  const note = document.getElementById('setup-draft-note');
  try {
    await mediaApi('POST', '/api/media/setup-draft', { mediaId: state.mediaId, answers: els.map((el) => ({ id: el.dataset.setup, text: el.value.trim() })) });
    if (note) note.textContent = manual ? '途中保存しました。あとで続きから答えられます。' : '自動で途中保存しました。';
  } catch (err) {
    if (!err.authExpired && manual) toast(err.message);
  }
}

function drawSetupHearing(data) {
  const b = data.basis || {};
  const answered = data.questions.filter((q) => q.answer).length;
  const cards = data.questions.map((q, i) => `
    <div class="card">
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <span class="pill blue">${esc(q.category)}</span>
        ${q.answer ? '<span class="pill ok">回答済み</span>' : ''}
      </div>
      <h3 style="margin:8px 0 4px;">Q${i + 1}. ${esc(q.question)}</h3>
      ${q.why ? `<div style="font-size:12.5px;">なぜ必要か：${esc(q.why)}</div>` : ''}
      ${q.basis ? `<div style="font-size:11.5px;color:var(--sub);">根拠：${esc(q.basis)}</div>` : ''}
      <textarea data-setup="${q.id}" rows="3" maxlength="1500" placeholder="${esc(q.example || '分かる範囲で、ひとことでも大丈夫です')}" style="${areaStyle}margin-top:8px;">${esc(setupDraft[q.question] ?? (q.draft || q.answer))}</textarea>
    </div>`).join('');
  shell(`
    <div class="wrap">
      <div class="screen-head">
        <div class="eyebrow">メディアの設定 ・ 一次情報</div>
        <h1>競合に勝つために、教えてください</h1>
        <p>あなたの会社にしか書けない情報があると、他の記事と差がつきます。<b>全部に答えなくても、一つも答えなくても、先に進めます。</b>分からない欄は、空のままにしてください。あとから「一次情報」の画面で答えることもできます。</p>
      </div>
      ${data.mode === 'ai'
        ? `<div class="info-box"><div class="h">質問の作り方</div>記事のタイトル${b.articles || 0}件と、Search Consoleの検索語${b.queries || 0}件をもとに、AIが作りました。競合サイトそのものは調べていないため、「競合との差」はAIの推定です。</div>`
        : '<div class="missing-box"><div class="h">定型の質問を表示しています</div>AIで質問を作れなかったため、どのメディアにも使える質問を出しています。</div>'}
      ${data.feedback ? `<div style="font-size:12px;color:var(--sub);margin-bottom:6px;">前回のご要望（${esc(SETUP_KINDS[data.feedback.kind] ? SETUP_KINDS[data.feedback.kind][0] : '')}）：${esc(data.feedback.text || '記入なし')}</div>` : ''}
      <div class="card" id="setup-change" hidden>
        <h3 style="margin:0 0 4px;">どう変えますか？</h3>
        <p style="font-size:12px;color:var(--sub);margin:0 0 8px;">ご要望をもとに、AIが質問を作り直します。回答済みの内容は、一次情報に残ります。</p>
        ${Object.entries(SETUP_KINDS).map(([k, [label]], i) => `<label style="display:block;font-size:13px;margin:4px 0;"><input type="radio" name="setup-kind" value="${k}" ${i === 0 ? 'checked' : ''}> ${label}</label>`).join('')}
        <textarea id="setup-change-text" rows="3" maxlength="500" style="${areaStyle}margin-top:8px;"></textarea>
        <div id="setup-change-err" style="color:var(--danger);font-size:12.5px;margin-top:4px;"></div>
        <div class="btn-row"><button class="btn gold" id="setup-change-go">この内容で、質問を作り直す</button><button class="btn ghost" id="setup-change-cancel">やめる</button></div>
      </div>
      <div class="btn-row"><button class="btn ghost" data-setup-skip>すべてスキップして${setupNextLabel()}</button><span id="setup-draft-note" style="font-size:12px;color:var(--sub);align-self:center;">入力すると、自動で途中保存されます。閉じても、あとで続きから答えられます。</span></div>
      ${cards}
      <div class="btn-row">
        <button class="btn gold" id="setup-save">回答を保存して${setupNextLabel()}</button>
        <button class="btn outline" id="setup-draft">途中で保存する</button>
        <button class="btn ghost" data-setup-skip>すべてスキップする</button>
        <button class="btn ghost" id="setup-regen">質問を変える（的外れ・方向性を変えたい）</button>
        <button class="btn ghost" id="setup-back">${setupBackLabel()}</button>
      </div>
      ${answered ? `<div style="font-size:11.5px;color:var(--sub);">回答済みの内容は、書き直して保存すると更新されます。削除は「一次情報」の画面でできます。</div>` : ''}
    </div>
  `, { active: false });

  app.querySelectorAll('[data-setup]').forEach((el) => {
    const q = data.questions.find((x) => x.id === el.dataset.setup);
    el.addEventListener('input', () => { setupDraft[q.question] = el.value; scheduleDraftSave(); });
  });
  document.getElementById('setup-draft').addEventListener('click', () => saveSetupDraft(true));
  app.querySelectorAll('[data-setup-skip]').forEach((el) => el.addEventListener('click', setupNext));
  document.getElementById('setup-back').addEventListener('click', setupBack);
  const panel = document.getElementById('setup-change');
  const kindEl = () => app.querySelector('input[name="setup-kind"]:checked').value;
  const syncPlaceholder = () => { document.getElementById('setup-change-text').placeholder = SETUP_KINDS[kindEl()][1]; };
  app.querySelectorAll('input[name="setup-kind"]').forEach((r) => r.addEventListener('change', syncPlaceholder));
  syncPlaceholder();
  document.getElementById('setup-regen').addEventListener('click', () => { panel.hidden = !panel.hidden; if (!panel.hidden) panel.scrollIntoView({ block: 'center' }); });
  document.getElementById('setup-change-cancel').addEventListener('click', () => { panel.hidden = true; });
  document.getElementById('setup-change-go').addEventListener('click', async () => {
    const kind = kindEl();
    const text = document.getElementById('setup-change-text').value.trim();
    if (kind === 'newdirection' && !text) { document.getElementById('setup-change-err').textContent = 'どんな方向に変えたいかを、書いてください'; return; }
    await saveSetupDraft(false); // 入力途中の回答は、先に保存する
    renderSetupHearing({ regenerate: true, feedback: { kind, text } });
  });
  document.getElementById('setup-save').addEventListener('click', async (e) => {
    const answers = [...app.querySelectorAll('[data-setup]')].map((el) => ({ id: el.dataset.setup, text: el.value.trim() })).filter((x) => x.text);
    e.target.disabled = true;
    try {
      if (answers.length) {
        const r = await mediaApi('POST', '/api/media/setup-answers', { mediaId: state.mediaId, answers });
        if (r.saved) toast(`${r.saved}件の回答を、一次情報に保存しました`);
      }
      setupDraft = {};
      clearTimeout(draftTimer); // 保存した回答を、下書きとして残さない
      draftTimer = null;
      setupNext();
    } catch (err) {
      if (!err.authExpired) { toast(err.message); e.target.disabled = false; }
    }
  });
}
