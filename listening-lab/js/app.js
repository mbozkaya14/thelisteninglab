// The Listening Lab: app logic
// Students use the site without an account (progress stays in their browser).
// Teachers sign up, wait for the admin's approval, then add lessons under their own name.
// Every approved teacher can view and copy any lesson; only the author can edit it.
(() => {
'use strict';

const CFG = window.LL_CONFIG || {};
const I = window.LL_I18N;
const t = (k, v) => I.t(k, v);
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
const REASONS = ['speed', 'vocabulary', 'accent', 'focus', 'connected', 'none'];
const REASON_EN = { speed: 'It was too fast', vocabulary: 'A word they didn\'t know', accent: 'The accent', focus: 'Lost focus', connected: 'Words ran together', none: 'Followed everything' };
const BUCKET = 'lesson-audio';
const siteUrl = () => CFG.siteUrl || (location.origin + location.pathname);
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)));
const fmtTime = s => isFinite(s) ? Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') : '–:––';
const fmtDay = d => d ? new Intl.DateTimeFormat(I.lang === 'tr' ? 'tr-TR' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(d)) : '–';
const pct = (a, b) => b ? Math.round(a * 100 / b) : 0;
const safeName = n => n.toLowerCase().replace(/[^a-z0-9.]+/g, '-').slice(-60);
const addText = (box, s) => s.split('\n').forEach((part, k) => { if (k) box.append(document.createElement('br')); if (part) box.append(document.createTextNode(part)); });

I.apply();
initStatic();

if (!window.supabase || !CFG.url || !CFG.key) {
  $('#bootMsg').textContent = 'The site could not connect. Check js/config.js and your internet connection.';
  return;
}
const sb = window.supabase.createClient(CFG.url, CFG.key);
const must = ({ data, error }) => { if (error) throw error; return data; };

const S = { session: null, profile: null, lessons: [], units: [], recovery: false, booted: false, level: 'all', author: 'all', unit: 'all', scope: 'mine', view: 'boot', pending: 0 };
const isT = () => S.profile?.role === 'teacher' && S.profile?.status === 'approved';
const isAdmin = () => isT() && !!S.profile?.is_admin;

/* ---------- local progress (students, no account) ---------- */
const PKEY = 'listening-lab-progress';
const loadProg = () => { try { return JSON.parse(localStorage.getItem(PKEY)) || {}; } catch (_) { return {}; } };
const saveProg = p => { try { localStorage.setItem(PKEY, JSON.stringify(p)); } catch (_) {} };
function recordLocal(id, res, answers) {
  const p = loadProg(), cur = p[id] || { tries: 0 };
  cur.tries = (cur.tries || 0) + 1;
  const better = !cur.total || (res.passed && !cur.passed) || (res.passed === !!cur.passed && res.score / res.total > cur.score / cur.total);
  if (better) Object.assign(cur, { score: res.score, total: res.total, passed: res.passed });
  if (res.passed) cur.answers = answers;
  cur.at = new Date().toISOString();
  p[id] = cur; saveProg(p);
}

/* ---------- toast & messages ---------- */
let toastTimer;
const toast = text => { const el = $('#toast'); el.textContent = text; el.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => el.hidden = true, 5000); };
const msg = (el, text, kind = '') => { el.textContent = text || ''; el.className = 'msg ' + kind; el.hidden = !text; };
const friendly = e => {
  const m = (e && (e.message || e.error_description)) || String(e);
  if (/Invalid login credentials/i.test(m)) return 'That email and password don\'t match. Try again or reset your password.';
  if (/Email not confirmed/i.test(m)) return 'Confirm your email first: open the link we sent you, then sign in.';
  if (/Database error saving new user/i.test(m)) return 'The account could not be created. Try again in a minute.';
  if (/not authorized/i.test(m)) return 'The site can\'t send confirmation emails yet. The email setup in Supabase needs finishing.';
  if (/email rate limit/i.test(m)) return 'Too many sign-up emails were sent in the last hour. Try again later.';
  if (/already registered|already been registered/i.test(m)) return 'An account with this email already exists. Sign in instead.';
  if (/Password should be at least/i.test(m)) return 'Your password needs at least 8 characters.';
  if (/row-level security|violates row-level/i.test(m)) return 'You can only change your own lessons and collections.';
  if (/rate limit/i.test(m)) return 'Too many attempts. Wait a minute and try again.';
  if (/Failed to fetch|NetworkError/i.test(m)) return t('err.network');
  return m;
};
// Two-step confirmation inside a button (the site uses no pop-up dialogs)
function confirmInline(btn, text) {
  if (btn.dataset.armed) { delete btn.dataset.armed; btn.classList.remove('armed'); return true; }
  const orig = btn.textContent;
  btn.dataset.armed = '1'; btn.textContent = text; btn.classList.add('armed');
  setTimeout(() => { if (btn.dataset.armed) { delete btn.dataset.armed; btn.textContent = orig; btn.classList.remove('armed'); } }, 4000);
  return false;
}

/* ---------- language ---------- */
function setLangButton() { $('#langBtn').textContent = t('lang.other'); $('#langBtn').lang = I.lang === 'tr' ? 'en' : 'tr'; }
setLangButton();
$('#langBtn').addEventListener('click', () => {
  I.set(I.lang === 'tr' ? 'en' : 'tr');
  setLangButton(); renderNav();
  if (S.view === 'home') renderHome();
  if (S.view === 'lesson') relabelLesson();
});

/* ---------- views & navigation ---------- */
const NAV_OF = { lesson: () => (isT() && L.lesson && !L.lesson.published ? 't-lessons' : 'home'), 't-edit': () => 't-lessons', auth: () => 'teachers' };
function showView(name) {
  S.view = name;
  $$('main [data-view]').forEach(v => v.hidden = v.dataset.view !== name);
  const key = NAV_OF[name] ? NAV_OF[name]() : name;
  $$('#nav a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + key));
  window.scrollTo(0, 0);
}
function renderNav() {
  const p = S.profile;
  const items = isT()
    ? [['t-lessons', 'Teacher library'], ['t-collections', 'Collections'], ...(isAdmin() ? [['t-teachers', 'Teachers']] : []), ['home', 'Student view'], ['drills', 'Sound drills'], ['t-guide', 'Teacher guide']]
    : [['home', t('nav.lessons')], ['drills', t('nav.drills')]];
  $('#nav').innerHTML = items.map(([h, l]) => `<a href="#${h}">${esc(l)}${h === 't-teachers' && S.pending ? `<span class="navcount" aria-label="${S.pending} waiting">${S.pending}</span>` : ''}</a>`).join('');
  $('#who').hidden = !p;
  $('#teacherLink').hidden = !!p;
  $('#langBtn').hidden = isT();
  if (p) $('#whoName').textContent = p.full_name || p.email || '';
  const key = NAV_OF[S.view] ? NAV_OF[S.view]() : S.view;
  $$('#nav a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + key));
}

async function route() {
  if (!S.booted) return;
  stopAudio();
  if (S.recovery) return showView('recovery');
  const h = decodeURIComponent(location.hash.slice(1));
  try {
    if (h === 'teachers') { if (S.profile) { location.hash = isT() ? 't-lessons' : 't-pending'; return; } return showView('auth'); }
    if (h.startsWith('lesson-')) return await openLesson(h.slice(7));
    if (h === 'drills') return showView('drills');
    if (S.profile && !isT()) return h.startsWith('t-') ? showPending() : await showHome();
    if (isT()) {
      if (h === 'home') return await showHome();
      if (h === 't-new') return await openEditor(null);
      if (h.startsWith('t-edit-')) return await openEditor(h.slice(7));
      if (h === 't-guide') return showView('t-guide');
      if (h === 't-collections') return await showCollections();
      if (h === 't-teachers' && isAdmin()) return await showTeachers();
      return await showLibrary();
    }
    if (h.startsWith('t-')) return showView('auth');
    return await showHome();
  } catch (e) {
    console.error(e);
    toast(friendly(e));
  }
}
window.addEventListener('hashchange', route);

function showPending() {
  const suspended = S.profile?.status === 'suspended';
  $('#pendTitle').textContent = suspended ? 'Your teacher account is suspended' : 'Your account is waiting for approval';
  $('#pendText').textContent = suspended
    ? 'The site\'s admin has suspended this account, so you can\'t add or edit lessons. Contact them if you think this is a mistake. You can still use the site as students do.'
    : 'The site\'s admin checks every new teacher account. Once yours is approved, sign in again to add lessons. In the meantime you can use the site as students do.';
  showView('t-pending');
}

/* ---------- teacher accounts ---------- */
sb.auth.onAuthStateChange((event, session) => {
  if (event === 'PASSWORD_RECOVERY') S.recovery = true;
  setTimeout(() => onSession(session, event), 0);
});

async function onSession(session, event) {
  const uid = session?.user?.id || null;
  if (uid && S.booted && S.profile?.id === uid && event !== 'PASSWORD_RECOVERY') { S.session = session; return; }
  const hadProfile = !!S.profile;
  S.session = session;
  S.profile = null;
  if (uid) {
    try {
      const data = must(await sb.from('profiles').select('id,full_name,email,role,status,is_admin').eq('id', uid).maybeSingle());
      if (data && data.role === 'teacher') S.profile = data;
      else {
        await sb.auth.signOut();
        msg($('#authMsg'), 'This account isn\'t registered for The Listening Lab. Create a teacher account instead.', 'bad');
      }
    } catch (e) { toast(friendly(e)); }
  }
  if (isAdmin()) await countPending();
  const firstBoot = !S.booted;
  S.booted = true;
  renderNav();
  if (!firstBoot && !hadProfile && S.profile && (location.hash === '#teachers' || !location.hash)) {
    location.hash = isT() ? 't-lessons' : 't-pending'; return;
  }
  route();
}
async function countPending() {
  try { const rows = must(await sb.from('profiles').select('id,status')) || []; S.pending = rows.filter(r => r.status === 'pending').length; } catch (_) { S.pending = 0; }
}

$('#signOut').addEventListener('click', async () => {
  await sb.auth.signOut();
  S.profile = null; S.pending = 0;
  renderNav();
  if (location.hash === '#home') route(); else location.hash = 'home';
});

const authForms = { in: $('#fIn'), up: $('#fUp'), forgot: $('#fForgot') };
function authTab(which) {
  Object.entries(authForms).forEach(([k, f]) => f.hidden = k !== which);
  $('#tabIn').setAttribute('aria-pressed', which === 'in');
  $('#tabUp').setAttribute('aria-pressed', which === 'up');
  msg($('#authMsg'), '');
}
$('#tabIn').addEventListener('click', () => authTab('in'));
$('#tabUp').addEventListener('click', () => authTab('up'));
$('#toForgot').addEventListener('click', () => { authTab('forgot'); $('#fgEmail').value = $('#inEmail').value; });
$('#backIn').addEventListener('click', () => authTab('in'));
const busy = (form, on) => $$('button[type=submit]', form).forEach(b => b.disabled = on);

authForms.in.addEventListener('submit', async e => {
  e.preventDefault();
  const email = $('#inEmail').value.trim(), password = $('#inPass').value;
  if (!email || !password) return msg($('#authMsg'), 'Enter your email and password.', 'bad');
  busy(e.target, true);
  const { error } = await sb.auth.signInWithPassword({ email, password });
  busy(e.target, false);
  if (error) msg($('#authMsg'), friendly(error), 'bad'); else msg($('#authMsg'), '');
});
authForms.up.addEventListener('submit', async e => {
  e.preventDefault();
  const full_name = $('#upName').value.trim(), email = $('#upEmail').value.trim(), password = $('#upPass').value;
  if (!full_name || !email) return msg($('#authMsg'), 'Fill in every field.', 'bad');
  if (password.length < 8) return msg($('#authMsg'), 'Your password needs at least 8 characters.', 'bad');
  busy(e.target, true);
  const { data, error } = await sb.auth.signUp({ email, password, options: { data: { app: 'listening-lab', full_name }, emailRedirectTo: siteUrl() } });
  busy(e.target, false);
  if (error) return msg($('#authMsg'), friendly(error), 'bad');
  if (!data.session) {
    authTab('in');
    $('#inEmail').value = email;
    msg($('#authMsg'), 'Account created. Check your inbox and open the confirmation link, then sign in here. The admin will then approve your account.', 'good');
  }
});
authForms.forgot.addEventListener('submit', async e => {
  e.preventDefault();
  const email = $('#fgEmail').value.trim();
  if (!email) return msg($('#authMsg'), 'Enter your email.', 'bad');
  busy(e.target, true);
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: siteUrl() });
  busy(e.target, false);
  msg($('#authMsg'), error ? friendly(error) : 'If an account uses that email, a reset link is on its way.', error ? 'bad' : 'good');
});
$('#fNewPass').addEventListener('submit', async e => {
  e.preventDefault();
  const password = $('#npPass').value;
  if (password.length < 8) return msg($('#npMsg'), 'Use at least 8 characters.', 'bad');
  busy(e.target, true);
  const { error } = await sb.auth.updateUser({ password });
  busy(e.target, false);
  if (error) return msg($('#npMsg'), friendly(error), 'bad');
  S.recovery = false;
  toast('Password saved.');
  location.hash = 't-lessons';
  route();
});

/* ---------- data ---------- */
const LESSON_COLS = 'id,title,description,level,audio_path,questions,pass_mark,published,created_by,author_name,copied_from,pre_text,pre_image_path,created_at,updated_at';
async function loadLessons() {
  S.lessons = must(await sb.from('lessons').select(LESSON_COLS).order('created_at', { ascending: false })) || [];
}
const signed = async path => { if (!path) return null; const { data } = await sb.storage.from(BUCKET).createSignedUrl(path, 60 * 60 * 3); return data?.signedUrl || null; };

/* ---------- student home (public) ---------- */
async function showHome() {
  showView('home');
  const [lessons, cols, items] = (await Promise.all([
    sb.from('lessons').select(LESSON_COLS).order('created_at', { ascending: false }),
    sb.from('collections').select('id,title,description,author_name,published,created_at').order('created_at', { ascending: true }),
    sb.from('collection_items').select('collection_id,lesson_id,position').order('position', { ascending: true })
  ])).map(must);
  S.lessons = lessons || [];
  const pub = new Set(S.lessons.filter(l => l.published).map(l => l.id));
  S.units = (cols || []).filter(c => c.published).map(c => ({ ...c, lessons: (items || []).filter(i => i.collection_id === c.id && pub.has(i.lesson_id)).map(i => i.lesson_id) })).filter(c => c.lessons.length);
  if (S.unit !== 'all' && !S.units.some(u => u.id === S.unit)) S.unit = 'all';
  renderHome();
}
function renderHome() {
  const lessons = S.lessons.filter(l => l.published);
  const prog = loadProg();
  const passed = lessons.filter(l => prog[l.id]?.passed).length;
  $('#progNum').textContent = t('home.ofN', { a: passed, b: lessons.length });
  $('#progBar').style.width = pct(passed, lessons.length) + '%';
  const tried = lessons.map(l => prog[l.id]).filter(p => p && p.total);
  $('#progAvg').textContent = tried.length ? Math.round(tried.reduce((s, p) => s + p.score / p.total, 0) * 100 / tried.length) + '%' : '–';
  $('#progTries').textContent = lessons.reduce((s, l) => s + (prog[l.id]?.tries || 0), 0);

  $('#unitsWrap').hidden = !S.units.length;
  $('#unitChips').innerHTML = [['all', t('home.allLessons')], ...S.units.map(u => [u.id, u.title])].map(([id, label]) => `<button class="chip" type="button" data-unit="${esc(id)}" aria-pressed="${S.unit === id}">${esc(label)}</button>`).join('');
  const unit = S.units.find(u => u.id === S.unit);
  $('#unitDesc').hidden = !unit;
  if (unit) $('#unitDesc').textContent = [unit.description, unit.author_name ? t('home.unitBy', { name: unit.author_name }) : ''].filter(Boolean).join(' ');
  $('#gridTitle').textContent = unit ? unit.title : t('home.lessons');

  const authors = [...new Set(lessons.map(l => l.author_name).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (S.author !== 'all' && !authors.includes(S.author)) S.author = 'all';
  $('#authorWrap').hidden = authors.length < 2;
  $('#authorSel').innerHTML = `<option value="all">${esc(t('home.allTeachers'))}</option>` + authors.map(a => `<option value="${esc(a)}">${esc(a)}</option>`).join('');
  $('#authorSel').value = S.author;
  const levels = LEVELS.filter(lv => lessons.some(l => l.level === lv));
  if (S.level !== 'all' && !levels.includes(S.level)) S.level = 'all';
  $('#lvlChips').innerHTML = levels.length > 1 ? ['all', ...levels].map(lv => `<button class="chip" type="button" data-lv="${lv}" aria-pressed="${S.level === lv}">${lv === 'all' ? esc(t('home.allLevels')) : lv}</button>`).join('') : '';
  renderLessonGrid();
}
function renderLessonGrid() {
  const prog = loadProg();
  const unit = S.units.find(u => u.id === S.unit);
  let list = S.lessons.filter(l => l.published);
  if (unit) list = unit.lessons.map(id => list.find(l => l.id === id)).filter(Boolean);
  const shown = list.filter(l => (S.level === 'all' || l.level === S.level) && (S.author === 'all' || l.author_name === S.author));
  $('#lessonGrid').innerHTML = shown.length ? shown.map(l => {
    const p = prog[l.id];
    const st = p?.passed ? ['pass', t('card.passed')] : p?.total ? ['try', t('card.best', { s: p.score, t: p.total })] : ['', t('card.notStarted')];
    const by = l.author_name ? (l.copied_from ? t('card.adapted', { name: l.author_name, orig: l.copied_from }) : t('card.by', { name: l.author_name })) : '';
    return `<article class="lcard"><div class="top2"><span class="tag">${esc(l.level)}</span><span class="pill ${st[0]}">${esc(st[1])}</span></div>
      <h3>${esc(l.title)}</h3><p>${esc(l.description)}</p>
      ${by ? `<span class="small">${esc(by)}</span>` : ''}
      <a class="btn ${p?.passed ? '' : 'solid'}" href="#lesson-${esc(l.id)}">${esc(p?.passed ? t('card.review') : p?.total ? t('card.again') : t('card.start'))}</a></article>`;
  }).join('') : `<div class="empty">${esc(S.lessons.some(l => l.published) ? t('home.noMatch') : t('home.none'))}</div>`;
}
$('#unitChips').addEventListener('click', e => { const b = e.target.closest('[data-unit]'); if (!b) return; S.unit = b.dataset.unit; renderHome(); });
$('#lvlChips').addEventListener('click', e => {
  const b = e.target.closest('[data-lv]'); if (!b) return;
  S.level = b.dataset.lv;
  $$('#lvlChips .chip').forEach(c => c.setAttribute('aria-pressed', c === b));
  renderLessonGrid();
});
$('#authorSel').addEventListener('change', e => { S.author = e.target.value; renderLessonGrid(); });
$('#resetProg').addEventListener('click', e => {
  const b = e.currentTarget;
  if (!confirmInline(b, t('home.resetConfirm'))) return;
  try { localStorage.removeItem(PKEY); } catch (_) {}
  b.textContent = t('home.reset');
  renderHome();
});

/* ---------- lesson player ---------- */
const L = { lesson: null, notes: [], transcript: '', unlocked: false, mode: 'mon', seed: 1, loop: null, stopAt: null, curNote: null, preds: [], gap: null };
const au = $('#lsAudio'), lsPlay = $('#lsPlay'), lsSeek = $('#lsSeek'), lsSvg = $('#lsSvg');

async function openLesson(id) {
  showView('lesson');
  au.pause(); au.removeAttribute('src'); au.load(); au.playbackRate = 1;
  Object.assign(L, { lesson: null, notes: [], transcript: '', loop: null, stopAt: null, curNote: null, preds: [], gap: null, quizRes: null });
  $('#lsTitle').textContent = t('loading'); $('#lsDesc').textContent = ''; $('#lsQuiz').innerHTML = '';
  $('#acard').hidden = true; $('#lsTranscript').textContent = ''; $('#predResult').hidden = true;
  $('#refl').hidden = true; $('#pre').hidden = true; $('#gapText').textContent = ''; msg($('#gapScore'), '');
  ['pred1', 'pred2', 'pred3'].forEach(i => $('#' + i).value = '');
  $('#lsSpeed').value = '1'; setLoop(false);
  setUnlocked(false); setMode('mon');
  const lesson = must(await sb.from('lessons').select(LESSON_COLS).eq('id', id).maybeSingle());
  $('#lsBack').href = isT() && lesson && !lesson.published ? '#t-lessons' : '#home';
  if (!lesson) { $('#lsTitle').textContent = t('lesson.notFound'); $('#lsDesc').textContent = t('lesson.notFoundDesc'); return; }
  L.lesson = lesson;
  L.seed = [...lesson.id].reduce((s, c) => (s * 31 + c.charCodeAt(0)) % 2147483646, 7) + 1;
  $('#lsTitle').textContent = lesson.title;
  $('#lsLevel').textContent = lesson.level;
  $('#lsDraft').hidden = lesson.published;
  renderQuiz(lesson.questions || []);
  relabelLesson();
  // Before listening
  $('#pre').hidden = false;
  $('#preText').hidden = !lesson.pre_text; $('#preText').textContent = lesson.pre_text || '';
  $('#preImg').hidden = true;
  if (lesson.pre_image_path) { const u = await signed(lesson.pre_image_path); if (u) { $('#preImg').src = u; $('#preImg').hidden = false; } }
  // Audio
  lsPlay.disabled = !lesson.audio_path;
  $('#lsNoAudio').hidden = !!lesson.audio_path; $('#lsNoAudio').textContent = t('noAudio');
  if (lesson.audio_path) {
    const u = await signed(lesson.audio_path);
    if (!u) { $('#lsNoAudio').hidden = false; $('#lsNoAudio').textContent = t('audioFail'); lsPlay.disabled = true; }
    else au.src = u;
  }
  // Already open?
  if (isT()) {
    const tr = must(await sb.from('lesson_transcripts').select('transcript,notes').eq('lesson_id', id).maybeSingle());
    unlockWith(tr?.transcript || '', tr?.notes || []);
  } else {
    const saved = loadProg()[id];
    if (saved?.passed && Array.isArray(saved.answers)) {
      const { data } = await sb.rpc('grade_lesson', { p_lesson: id, p_answers: saved.answers, p_record: false });
      if (data?.passed) unlockWith(data.transcript, data.notes);
    }
  }
  tick();
}

function relabelLesson() {
  const l = L.lesson; if (!l) return;
  $('#lsDesc').textContent = [l.description, l.author_name ? t('lesson.by', { name: l.author_name }) : ''].filter(Boolean).join(' ');
  setUnlocked(L.unlocked, true);
  setMode(L.mode);
  lsPlay.textContent = au.paused ? (au.ended ? t('playAgain') : t('play')) : t('pause');
  const qb = $('#lsQuiz button[type=submit]'); if (qb) qb.textContent = t('quiz.check');
  if (!$('#lsNoAudio').hidden) $('#lsNoAudio').textContent = au.src ? t('audioFail') : t('noAudio');
  if (L.quizRes) showQuizFeedback(L.quizRes);
  renderReflChips();
  showPredResult();
  if (L.gapScore) msg($('#gapScore'), t('gap.score', L.gapScore), L.gapScore.s === L.gapScore.t ? 'good' : '');
  $('#lsLoop').textContent = L.loop ? t('loopOn') : t('loop');
  $$('#gapText .gapin').forEach((inp, i) => inp.setAttribute('aria-label', t('gap.blank', { n: i + 1 })));
}

function renderQuiz(qs) {
  if (!qs.length) { $('#lsQuiz').innerHTML = `<p class="empty">${esc(t('quiz.none'))}</p>`; return; }
  $('#lsQuiz').innerHTML = qs.map((q, i) => `<fieldset class="qz"><legend>${i + 1}. ${esc(q.q)}</legend>${(q.options || []).map((o, j) => `<label><input type="radio" name="q${i}" value="${j}"> ${esc(o)}</label>`).join('')}</fieldset>`).join('')
    + `<button class="btn solid" type="submit">${esc(t('quiz.check'))}</button><div class="fb" id="lsFb" aria-live="polite"></div>`;
}
function showQuizFeedback(r) {
  const fb = $('#lsFb'); if (!fb) return;
  fb.className = 'fb ' + (r.passed ? 'good' : 'bad');
  fb.textContent = r.passed ? t('quiz.pass', { s: r.score, t: r.total }) : t('quiz.fail', { s: r.score, t: r.total, p: L.lesson.pass_mark });
}

function setUnlocked(v, labelOnly) {
  L.unlocked = v;
  $('#modeMic').disabled = !v; $('#modeGap').disabled = !v;
  $('#lockLine').textContent = isT() ? t('lock.teacher') : v ? t('lock.open') : t('lock.locked');
}
function unlockWith(text, notes) {
  L.transcript = text || '';
  L.notes = Array.isArray(notes) ? notes : [];
  renderTranscript(L.transcript, L.notes);
  buildGap(L.transcript);
  setUnlocked(true);
  showPredResult();
}

$('#lsQuiz').addEventListener('submit', async e => {
  e.preventDefault();
  const qs = L.lesson?.questions || []; if (!qs.length) return;
  const fb = $('#lsFb');
  const ans = qs.map((_, i) => { const c = $(`#lsQuiz input[name="q${i}"]:checked`); return c ? +c.value : null; });
  fb.className = 'fb';
  if (ans.some(a => a === null)) { fb.textContent = t('quiz.answerAll'); return; }
  const btn = $('#lsQuiz button[type=submit]'); btn.disabled = true;
  const { data, error } = await sb.rpc('grade_lesson', { p_lesson: L.lesson.id, p_answers: ans });
  btn.disabled = false;
  if (error) { fb.classList.add('bad'); fb.textContent = friendly(error); return; }
  L.quizRes = data;
  showQuizFeedback(data);
  if (!isT()) recordLocal(L.lesson.id, data, ans);
  if (data.passed) {
    L.preds = ['pred1', 'pred2', 'pred3'].map(i => $('#' + i).value.trim()).filter(Boolean);
    unlockWith(data.transcript, data.notes);
    if (isT()) setTimeout(() => setMode('mic'), 900);
    else { renderReflChips(); $('#refl').hidden = false; $('#refl').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
  } else if (au.src) { au.currentTime = 0; play(); }
});

/* Listening log (anonymous) */
const reflSel = new Set();
function renderReflChips() {
  $('#reflChips').innerHTML = REASONS.map(r => `<button class="chip" type="button" data-r="${r}" aria-pressed="${reflSel.has(r)}">${esc(t('refl.' + r))}</button>`).join('');
}
$('#reflChips').addEventListener('click', e => {
  const b = e.target.closest('[data-r]'); if (!b) return;
  const r = b.dataset.r;
  if (reflSel.has(r)) reflSel.delete(r);
  else { if (r === 'none') reflSel.clear(); else reflSel.delete('none'); reflSel.add(r); }
  renderReflChips();
});
$('#refl').addEventListener('submit', async e => {
  e.preventDefault();
  const note = $('#reflNote').value.trim();
  if (reflSel.size || note) {
    const { error } = await sb.rpc('submit_reflection', { p_lesson: L.lesson.id, p_reasons: [...reflSel], p_note: note });
    if (!error) toast(t('refl.thanks')); else toast(friendly(error));
  }
  finishRefl();
});
$('#reflSkip').addEventListener('click', finishRefl);
function finishRefl() { reflSel.clear(); $('#reflNote').value = ''; $('#refl').hidden = true; setMode('mic'); }

/* Predictions */
function showPredResult() {
  const box = $('#predResult');
  if (!L.preds.length || !L.transcript) { box.hidden = true; return; }
  const text = L.transcript.toLowerCase();
  const hit = L.preds.filter(w => new RegExp('(^|[^\\p{L}])' + w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^\\p{L}]|$)', 'u').test(text));
  msg(box, hit.length ? t('pre.result', { n: hit.length, m: L.preds.length, words: hit.join(', ') }) : t('pre.resultNone'), hit.length ? 'good' : '');
}

/* Transcript and language notes */
function renderTranscript(text, notes) {
  const box = $('#lsTranscript');
  box.textContent = '';
  if (!text.trim()) { box.textContent = t('noTranscript'); return; }
  const marks = [];
  notes.forEach((n, i) => {
    if (!n?.phrase) return;
    let from = 0, pos;
    while ((pos = text.indexOf(n.phrase, from)) !== -1) {
      const end = pos + n.phrase.length;
      if (!marks.some(m => pos < m.end && end > m.start)) { marks.push({ start: pos, end, i }); break; }
      from = pos + 1;
    }
  });
  marks.sort((a, b) => a.start - b.start);
  let cur = 0;
  for (const m of marks) {
    addText(box, text.slice(cur, m.start));
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'hot'; b.dataset.n = m.i; b.textContent = text.slice(m.start, m.end);
    box.append(b);
    cur = m.end;
  }
  addText(box, text.slice(cur));
}
$('#lsTranscript').addEventListener('click', e => {
  const b = e.target.closest('.hot'); if (!b) return;
  const n = L.notes[+b.dataset.n]; if (!n) return;
  L.curNote = n;
  $$('#lsTranscript .hot').forEach(x => x.classList.toggle('sel', x === b));
  playPhrase();
  $('#aTitle').textContent = n.title || b.textContent;
  $('#aDesc').textContent = n.desc || '';
  $('#acard').hidden = false;
});

/* Shadowing: play the phrase, record yourself, compare (recording never leaves the device) */
function playPhrase() {
  const n = L.curNote; if (!n || !au.src) return;
  const start = +n.t || 0;
  const next = L.notes.map(x => +x.t || 0).filter(x => x > start).sort((a, b) => a - b)[0];
  const dur = next ? Math.min(6, Math.max(2, next - start)) : 4;
  setLoop(false);
  try { au.currentTime = start; } catch (_) {}
  L.stopAt = start + dur;
  play();
}
$('#shPhrase').addEventListener('click', playPhrase);
let rec = null, recUrl = null, recTimer = null;
$('#shRec').addEventListener('click', async () => {
  const btn = $('#shRec'), st = $('#shStatus');
  if (rec && rec.state === 'recording') { rec.stop(); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (_) { st.textContent = t('sh.noMic'); return; }
  const chunks = [];
  rec = new MediaRecorder(stream);
  rec.ondataavailable = ev => { if (ev.data.size) chunks.push(ev.data); };
  rec.onstop = () => {
    clearTimeout(recTimer);
    stream.getTracks().forEach(tr => tr.stop());
    if (recUrl) URL.revokeObjectURL(recUrl);
    recUrl = URL.createObjectURL(new Blob(chunks, { type: rec.mimeType || 'audio/webm' }));
    $('#shAudio').src = recUrl;
    $('#shMine').disabled = false;
    btn.textContent = t('sh.record'); btn.setAttribute('aria-pressed', 'false');
    st.textContent = t('sh.done');
  };
  au.pause();
  rec.start();
  btn.textContent = t('sh.stop'); btn.setAttribute('aria-pressed', 'true');
  st.textContent = t('sh.recording');
  recTimer = setTimeout(() => { if (rec?.state === 'recording') rec.stop(); }, 15000);
});
$('#shMine').addEventListener('click', () => { au.pause(); const a = $('#shAudio'); a.currentTime = 0; a.play().catch(() => {}); });

/* Gap fill, made automatically from the transcript's small function words */
const FUNC = new Set('a an the to of and or but for at in on from with can could would should will have has had was were is are am be been do does did that than them him her his your you we our some as just there'.split(' '));
function buildGap(text) {
  const box = $('#gapText');
  box.textContent = ''; msg($('#gapScore'), ''); L.gapScore = null;
  const parts = text.split(/(\s+)/);
  const re = /^([^A-Za-z']*)([A-Za-z]+)([^A-Za-z']*)$/;
  let cands = [], words = 0, last = -10;
  parts.forEach((p, i) => {
    if (!p || /^\s+$/.test(p)) return;
    words++;
    const m = p.match(re);
    if (m && FUNC.has(m[2].toLowerCase()) && words - last >= 3) { cands.push(i); last = words; }
  });
  if (cands.length > 15) { const step = cands.length / 15; cands = Array.from({ length: 15 }, (_, k) => cands[Math.floor(k * step)]); }
  const pick = new Set(cands);
  const enough = cands.length >= 3;
  ['#gapCheck', '#gapReveal', '#gapReset'].forEach(s => $(s).hidden = !enough);
  if (!enough) { box.textContent = t('gap.none'); return; }
  let n = 0;
  parts.forEach((p, i) => {
    if (!pick.has(i)) { addText(box, p); return; }
    const m = p.match(re);
    if (m[1]) box.append(m[1]);
    const inp = document.createElement('input');
    inp.className = 'gapin'; inp.dataset.a = m[2];
    inp.size = Math.max(3, m[2].length + 1);
    inp.autocomplete = 'off'; inp.spellcheck = false;
    inp.setAttribute('autocapitalize', 'off');
    inp.setAttribute('aria-label', t('gap.blank', { n: ++n }));
    box.append(inp);
    if (m[3]) box.append(m[3]);
  });
}
$('#gapCheck').addEventListener('click', () => {
  const ins = $$('#gapText .gapin'); let s = 0;
  ins.forEach(inp => { if (inp.classList.contains('shown')) return; const ok = inp.value.trim().toLowerCase() === inp.dataset.a.toLowerCase(); inp.classList.toggle('ok', ok); inp.classList.toggle('bad', !ok); if (ok) s++; });
  L.gapScore = { s, t: ins.length };
  msg($('#gapScore'), t('gap.score', L.gapScore), s === ins.length ? 'good' : '');
});
$('#gapReveal').addEventListener('click', () => $$('#gapText .gapin').forEach(inp => { if (!inp.classList.contains('ok')) { inp.value = inp.dataset.a; inp.classList.remove('bad'); inp.classList.add('shown'); inp.readOnly = true; } }));
$('#gapReset').addEventListener('click', () => buildGap(L.transcript));

/* Modes and practice tools */
function setMode(m) {
  if (m !== 'mon' && !L.unlocked) m = 'mon';
  L.mode = m;
  $('#modeMon').setAttribute('aria-pressed', m === 'mon');
  $('#modeMic').setAttribute('aria-pressed', m === 'mic');
  $('#modeGap').setAttribute('aria-pressed', m === 'gap');
  $('#trackA').hidden = m !== 'mon';
  $('#trackB').hidden = m !== 'mic';
  $('#trackC').hidden = m !== 'gap';
  lsSeek.disabled = m === 'mon';
  $('#ptools').hidden = m === 'mon';
  if (m === 'mon') { au.playbackRate = 1; $('#lsSpeed').value = '1'; setLoop(false); }
  $('#lsStatus').textContent = t(m === 'mon' ? 'status.locked' : m === 'mic' ? 'status.mic' : 'status.gap');
  $('#lsStatus').classList.toggle('on', m !== 'mon');
  drawLesson();
}
$('#modeMon').addEventListener('click', () => setMode('mon'));
$('#modeMic').addEventListener('click', () => setMode('mic'));
$('#modeGap').addEventListener('click', () => setMode('gap'));
$('#lsSpeed').addEventListener('change', e => { au.playbackRate = +e.target.value || 1; });
$('#lsBack5').addEventListener('click', () => { L.stopAt = null; au.currentTime = Math.max(0, (au.currentTime || 0) - 5); if (au.paused) play(); });
function setLoop(on) {
  L.loop = on ? { start: Math.max(0, (au.currentTime || 0) - 5), end: Math.max(au.currentTime || 0, 1) } : null;
  $('#lsLoop').setAttribute('aria-pressed', !!on);
  $('#lsLoop').textContent = on ? t('loopOn') : t('loop');
}
$('#lsLoop').addEventListener('click', () => { setLoop(!L.loop); if (L.loop) { L.stopAt = null; au.currentTime = L.loop.start; play(); } });

const play = () => { if (!au.src) return; const p = au.play(); if (p && p.catch) p.catch(() => { lsPlay.textContent = t('play'); }); };
lsPlay.addEventListener('click', () => { if (au.paused) { L.stopAt = null; play(); } else au.pause(); });
au.addEventListener('play', () => lsPlay.textContent = t('pause'));
au.addEventListener('pause', () => lsPlay.textContent = t('play'));
au.addEventListener('ended', () => lsPlay.textContent = t('playAgain'));
const tick = () => {
  if (L.stopAt && au.currentTime >= L.stopAt) { L.stopAt = null; au.pause(); }
  if (L.loop && au.currentTime >= L.loop.end) au.currentTime = L.loop.start;
  const d = au.duration;
  if (isFinite(d)) { lsSeek.max = d; $('#lsDur').textContent = fmtTime(d); } else $('#lsDur').textContent = '–:––';
  lsSeek.value = au.currentTime || 0;
  $('#lsCur').textContent = fmtTime(au.currentTime || 0);
  drawLesson();
};
['timeupdate', 'loadedmetadata', 'seeked', 'emptied'].forEach(ev => au.addEventListener(ev, tick));
lsSeek.addEventListener('input', () => { if (L.mode !== 'mon') { L.stopAt = null; au.currentTime = +lsSeek.value; } });

function drawLesson() {
  const W = lsSvg.clientWidth, H = lsSvg.clientHeight; if (!W || !H) return;
  const n = Math.max(30, Math.floor(W / 5)), bw = W / n, mid = H / 2 + 8, dur = au.duration;
  const p = isFinite(dur) && dur > 0 ? au.currentTime / dur : 0;
  let seed = L.seed; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  let g = '';
  if (L.loop && isFinite(dur) && dur > 0) g += `<rect x="${(L.loop.start / dur * W).toFixed(1)}" y="0" width="${Math.max(2, (L.loop.end - L.loop.start) / dur * W).toFixed(1)}" height="${H}" fill="var(--hl)" opacity=".35"/>`;
  for (let i = 0; i < n; i++) {
    const env = .45 + .55 * Math.abs(Math.sin(i / n * Math.PI * 9 + 1.3)) * Math.sin(i / n * Math.PI * .98 + .02);
    const h = Math.max(2, env * (H / 2 - 16) * (.5 + .5 * rnd()));
    const done = i / n < p;
    g += `<rect x="${(i * bw + bw * .2).toFixed(1)}" y="${(mid - h).toFixed(1)}" width="${(bw * .6).toFixed(1)}" height="${(2 * h).toFixed(1)}" rx="1" fill="${done ? 'var(--coral)' : 'var(--blue-ink)'}" opacity="${done ? 1 : .55}"/>`;
  }
  if (L.mode === 'mic' && isFinite(dur) && dur > 0) L.notes.forEach((a, k) => {
    const x = Math.min(W - 8, Math.max(8, (+a.t || 0) / dur * W));
    g += `<line x1="${x}" x2="${x}" y1="18" y2="${H}" stroke="var(--ink)" stroke-dasharray="3 3"/><text x="${x}" y="13" text-anchor="middle">${k + 1}</text>`;
  });
  lsSvg.innerHTML = g;
}
const lsRO = new ResizeObserver(drawLesson); lsRO.observe(lsSvg);

function stopAudio() {
  au.pause(); L.stopAt = null;
  $('#edAudio')?.pause();
  $('#tape')?.pause();
  $('#shAudio')?.pause();
  if (rec?.state === 'recording') rec.stop();
}

/* ---------- teacher library ---------- */
async function showLibrary() {
  showView('t-lessons');
  $('#myName').value = S.profile.full_name || '';
  const [lessons, atts] = (await Promise.all([
    sb.from('lessons').select(LESSON_COLS).order('created_at', { ascending: false }),
    sb.from('attempts').select('lesson_id,passed,created_at').limit(20000)
  ])).map(must);
  S.lessons = lessons || [];
  const stats = new Map(), week = Date.now() - 7 * 864e5;
  (atts || []).forEach(a => { const s = stats.get(a.lesson_id) || { n: 0, p: 0, week: 0 }; s.n++; if (a.passed) s.p++; if (new Date(a.created_at) >= week) s.week++; stats.set(a.lesson_id, s); });
  S.stats = stats;
  const mine = S.lessons.filter(l => l.created_by === S.profile.id);
  const sum = k => mine.reduce((s, l) => s + (stats.get(l.id)?.[k] || 0), 0);
  $('#kpis').innerHTML = [
    [mine.length, 'my lessons'], [mine.filter(l => l.published).length, 'published'],
    [sum('week'), 'attempts on my lessons this week'], [sum('n') ? pct(sum('p'), sum('n')) + '%' : '–', 'of attempts on my lessons pass']
  ].map(([v, l]) => `<div class="kpi"><b>${esc(v)}</b><span>${l}</span></div>`).join('');
  renderLibrary();
}
function renderLibrary() {
  $('#showMine').setAttribute('aria-pressed', S.scope === 'mine');
  $('#showAll').setAttribute('aria-pressed', S.scope === 'all');
  const me = S.profile.id;
  const rows = S.lessons.filter(l => S.scope === 'all' || l.created_by === me);
  if (!rows.length) { $('#tlWrap').innerHTML = `<div class="empty">${S.scope === 'mine' ? 'You haven\'t made any lessons yet. Start with "New lesson", or copy one from "All teachers".' : 'No lessons yet.'}</div>`; return; }
  $('#tlWrap').innerHTML = `<table class="tl"><thead><tr><th>Lesson</th><th>Teacher</th><th>Level</th><th>Status</th><th class="num">Attempts</th><th class="num">Pass rate</th><th>Actions</th></tr></thead><tbody>${
    rows.map(l => {
      const own = l.created_by === me, st = S.stats.get(l.id) || { n: 0, p: 0 };
      const sub = [`Updated ${fmtDay(l.updated_at)}`, l.audio_path ? '' : 'no audio yet', l.copied_from ? `adapted from ${l.copied_from}` : ''].filter(Boolean).join(' · ');
      return `<tr><td><strong>${esc(l.title)}</strong><small style="display:block;color:var(--mute)">${esc(sub)}</small></td>
        <td>${own ? 'You' : esc(l.author_name || '–')}</td><td>${esc(l.level)}</td>
        <td><span class="pill ${l.published ? 'pass' : 'draft'}">${l.published ? 'Published' : 'Draft'}</span></td>
        <td class="num">${st.n}</td><td class="num">${st.n ? pct(st.p, st.n) + '%' : '–'}</td>
        <td><div class="acts">${own
          ? `<a class="btn sm" href="#t-edit-${esc(l.id)}">Edit</a><a class="btn sm" href="#lesson-${esc(l.id)}">Preview</a><button class="btn sm" type="button" data-pub="${esc(l.id)}" data-to="${l.published ? '0' : '1'}">${l.published ? 'Unpublish' : 'Publish'}</button>`
          : `<a class="btn sm" href="#t-edit-${esc(l.id)}">View</a><a class="btn sm" href="#lesson-${esc(l.id)}">Preview</a>`}</div></td></tr>`;
    }).join('')
  }</tbody></table>`;
}
$('#showMine').addEventListener('click', () => { S.scope = 'mine'; renderLibrary(); });
$('#showAll').addEventListener('click', () => { S.scope = 'all'; renderLibrary(); });
$('#tlWrap').addEventListener('click', async e => {
  const b = e.target.closest('[data-pub]'); if (!b) return;
  const to = b.dataset.to === '1';
  const l = S.lessons.find(x => x.id === b.dataset.pub);
  if (to && l && !l.audio_path && !confirmInline(b, 'No audio yet. Publish anyway?')) return;
  b.disabled = true;
  try { must(await sb.from('lessons').update({ published: to }).eq('id', b.dataset.pub)); toast(to ? 'Lesson published: students can see it now.' : 'Lesson moved back to drafts.'); }
  catch (err) { toast(friendly(err)); }
  showLibrary();
});
$('#nameForm').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('#myName').value.trim();
  if (!name) return toast('Enter the name students should see.');
  try {
    must(await sb.from('profiles').update({ full_name: name }).eq('id', S.profile.id));
    S.profile.full_name = name; renderNav();
    toast('Saved. Your lessons now show "by ' + name + '".');
    showLibrary();
  } catch (err) { toast(friendly(err)); }
});

/* ---------- teacher: lesson editor ---------- */
let E = null;
async function openEditor(id) {
  showView('t-edit');
  msg($('#edMsg'), ''); msg($('#edOwner'), '');
  $('#edResults').hidden = true;
  let lesson = null, key = null, tr = null;
  if (id) {
    [lesson, key, tr] = (await Promise.all([
      sb.from('lessons').select(LESSON_COLS).eq('id', id).maybeSingle(),
      sb.from('lesson_keys').select('answers').eq('lesson_id', id).maybeSingle(),
      sb.from('lesson_transcripts').select('transcript,notes').eq('lesson_id', id).maybeSingle()
    ])).map(must);
    if (!lesson) { toast('Lesson not found.'); location.hash = 't-lessons'; return; }
  }
  const own = !lesson || lesson.created_by === S.profile.id;
  E = {
    id: id || uuid(), isNew: !id, lesson, key: key?.answers || [], file: null, audioPath: lesson?.audio_path || null,
    imgFile: null, imgPath: lesson?.pre_image_path || null, imgRemove: false,
    questions: (lesson?.questions?.length ? lesson.questions : [{ q: '', options: ['', '', ''] }]).map((q, i) => ({ q: q.q || '', options: [...(q.options || ['', ''])], correct: key?.answers?.[i] ?? null })),
    notes: (Array.isArray(tr?.notes) ? tr.notes : []).map(n => ({ phrase: n.phrase || '', t: n.t ?? 0, title: n.title || '', desc: n.desc || '' }))
  };
  $('#edHeading').textContent = !id ? 'New lesson' : own ? 'Edit lesson' : 'View lesson';
  $('#edCredit').hidden = !lesson?.copied_from;
  $('#edCredit').textContent = lesson?.copied_from ? `Adapted from a lesson by ${lesson.copied_from}.` : '';
  $('#edTitle').value = lesson?.title || '';
  $('#edDesc').value = lesson?.description || '';
  $('#edLevel').value = lesson?.level || 'B1';
  $('#edPass').value = String(lesson?.pass_mark ?? 100);
  if (!$('#edPass').value) $('#edPass').value = '100';
  $('#edPub').checked = !!lesson?.published;
  $('#edTranscript').value = tr?.transcript || '';
  $('#edPre').value = lesson?.pre_text || '';
  $('#edFile').value = ''; $('#edImg').value = '';
  $('#edDelete').hidden = !id || !own;
  $('#edPreview').hidden = !id; $('#edPreview').href = '#lesson-' + E.id;
  $('#edCopy').hidden = !id;
  const ea = $('#edAudio');
  ea.removeAttribute('src'); ea.hidden = true;
  $('#edAudioName').textContent = 'No audio yet.';
  if (E.audioPath) {
    $('#edAudioName').textContent = 'Current file: ' + E.audioPath.split('/').pop().replace(/^\d+-/, '');
    const u = await signed(E.audioPath); if (u) { ea.src = u; ea.hidden = false; }
  }
  $('#edImgPrev').hidden = true; $('#edImgDel').hidden = true;
  if (E.imgPath) { const u = await signed(E.imgPath); if (u) { $('#edImgPrev').src = u; $('#edImgPrev').hidden = false; $('#edImgDel').hidden = false; } }
  renderQs(); renderNotes();
  setReadOnly(!own, lesson);
  if (id) loadResults(lesson, E.key).catch(err => console.error(err));
}

// Other teachers' lessons open read-only: everything visible, nothing editable
function setReadOnly(ro, lesson) {
  E.readOnly = ro;
  $$('#edForm input, #edForm textarea, #edForm select, #edForm button').forEach(el => el.disabled = ro);
  ['#edAddQ', '#edAddN', '#edForm .savebar'].forEach(sel => $(sel).hidden = ro);
  $('#edFile').closest('label').hidden = ro;
  $('#edImg').closest('label').hidden = ro;
  if (ro) $('#edImgDel').hidden = true;
  $$('#edForm [data-act]').forEach(el => el.hidden = ro);
  msg($('#edOwner'), ro ? `This lesson is by ${lesson?.author_name || 'another teacher'}. You can view everything, including the answer key, but only its author can change it. "Make a copy" puts an editable copy in your own lessons.` : '');
}

/* Results: per-question answers and listening logs */
async function loadResults(lesson, key) {
  const [atts, refl] = (await Promise.all([
    sb.from('attempts').select('answers,passed,created_at').eq('lesson_id', lesson.id).limit(10000),
    sb.from('reflections').select('reasons,note,created_at').eq('lesson_id', lesson.id).order('created_at', { ascending: false }).limit(2000)
  ])).map(must);
  if (!E || E.id !== lesson.id) return;
  const A = atts || [], R = refl || [];
  const week = Date.now() - 7 * 864e5;
  $('#rsKpis').innerHTML = [
    [A.length, 'attempts'], [A.length ? pct(A.filter(a => a.passed).length, A.length) + '%' : '–', 'pass rate'],
    [A.filter(a => new Date(a.created_at) >= week).length, 'attempts this week'], [R.length, 'listening logs']
  ].map(([v, l]) => `<div class="kpi"><b>${esc(v)}</b><span>${l}</span></div>`).join('');
  const qs = lesson.questions || [];
  const usable = A.filter(a => Array.isArray(a.answers) && a.answers.length === qs.length);
  $('#rsQs').innerHTML = !usable.length ? '<p class="empty">No answers yet. Results appear here once students take the quiz.</p>'
    : qs.map((q, i) => {
      const counts = (q.options || []).map((_, j) => usable.filter(a => a.answers[i] === j).length);
      const right = pct(counts[key[i]] || 0, usable.length);
      return `<div class="rq"><h5>${i + 1}. ${esc(q.q)} <span class="small">· ${right}% correct</span></h5>${
        (q.options || []).map((o, j) => { const p = pct(counts[j], usable.length); return `<div class="rrow ${j === key[i] ? 'right' : ''}"><div class="track"><i style="width:${p}%"></i><span>${esc(o)}${j === key[i] ? ' (correct)' : ''}</span></div><b>${p}%</b></div>`; }).join('')
      }</div>`;
    }).join('') + (usable.length < A.length ? `<p class="small">${A.length - usable.length} older attempt(s) aren't counted here: they were saved before answers were recorded, or before the questions changed.</p>` : '');
  const rc = REASONS.map(r => [r, R.filter(x => (x.reasons || []).includes(r)).length]).sort((a, b) => b[1] - a[1]);
  const notes = R.filter(x => x.note).slice(0, 15);
  $('#rsRefl').innerHTML = !R.length ? '<p class="empty">No listening logs yet. Students are asked after they pass.</p>'
    : rc.map(([r, n]) => `<div class="rrow"><div class="track"><i style="width:${pct(n, R.length)}%"></i><span>${esc(REASON_EN[r])}</span></div><b>${n}</b></div>`).join('')
      + (notes.length ? `<h5 style="margin:14px 0 0">Latest comments</h5><ul class="notes-list">${notes.map(x => `<li>${esc(x.note)}<time>${esc(fmtDay(x.created_at))}</time></li>`).join('')}</ul>` : '');
  $('#edResults').hidden = false;
}

function renderQs() {
  $('#edQs').innerHTML = E.questions.map((q, i) => `
    <div class="qblock" data-q="${i}">
      <div class="qhead"><strong>Question ${i + 1}</strong>${E.questions.length > 1 ? '<button type="button" class="link danger" data-act="delq">Remove</button>' : ''}</div>
      <input class="in" data-f="q" value="${esc(q.q)}" placeholder="Type the question" aria-label="Question ${i + 1}" style="margin-top:6px">
      ${q.options.map((o, j) => `<div class="optrow">
        <input type="radio" name="corr-${i}" value="${j}" data-f="corr" ${q.correct === j ? 'checked' : ''} aria-label="Option ${j + 1} is correct">
        <input class="in" data-f="opt" data-o="${j}" value="${esc(o)}" placeholder="Option ${j + 1}" aria-label="Question ${i + 1}, option ${j + 1}">
        <button type="button" class="x" data-act="delopt" data-o="${j}" aria-label="Remove option ${j + 1}" ${q.options.length <= 2 ? 'disabled' : ''}>&times;</button>
      </div>`).join('')}
      ${q.options.length < 6 ? '<button type="button" class="link" data-act="addopt">Add option</button>' : ''}
    </div>`).join('');
}
$('#edQs').addEventListener('input', e => {
  const blk = e.target.closest('[data-q]'); if (!blk) return;
  const q = E.questions[+blk.dataset.q];
  if (e.target.dataset.f === 'q') q.q = e.target.value;
  if (e.target.dataset.f === 'opt') q.options[+e.target.dataset.o] = e.target.value;
});
$('#edQs').addEventListener('change', e => {
  const blk = e.target.closest('[data-q]'); if (!blk) return;
  if (e.target.dataset.f === 'corr') E.questions[+blk.dataset.q].correct = +e.target.value;
});
$('#edQs').addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b || E.readOnly) return;
  const i = +b.closest('[data-q]').dataset.q, q = E.questions[i];
  if (b.dataset.act === 'delq') E.questions.splice(i, 1);
  if (b.dataset.act === 'addopt' && q.options.length < 6) q.options.push('');
  if (b.dataset.act === 'delopt' && q.options.length > 2) {
    const o = +b.dataset.o; q.options.splice(o, 1);
    if (q.correct === o) q.correct = null; else if (q.correct > o) q.correct--;
  }
  renderQs();
});
$('#edAddQ').addEventListener('click', () => { E.questions.push({ q: '', options: ['', '', ''], correct: null }); renderQs(); $(`#edQs [data-q="${E.questions.length - 1}"] input[data-f=q]`).focus(); });

function renderNotes() {
  $('#edNotes').innerHTML = E.notes.length ? E.notes.map((n, i) => `
    <div class="noterow" data-n="${i}">
      <div class="row2">
        <label class="fld">Phrase in transcript<input class="in" data-f="phrase" value="${esc(n.phrase)}"></label>
        <label class="fld">Time in seconds<span class="timebox"><input class="in" type="number" min="0" step="0.1" data-f="t" value="${esc(n.t)}"><button type="button" class="btn sm" data-act="now">Use current time</button></span></label>
      </div>
      <label class="fld">Note title<input class="in" data-f="title" value="${esc(n.title)}" placeholder="e.g. Grammar: second conditional"></label>
      <label class="fld">Explanation<textarea class="in" rows="2" data-f="desc">${esc(n.desc)}</textarea></label>
      <p class="warn" data-warn hidden>This phrase doesn't appear in the transcript, so it won't be highlighted.</p>
      <button type="button" class="link danger" data-act="deln">Remove note</button>
    </div>`).join('') : '<p class="small">No notes yet.</p>';
  checkPhrases();
}
function checkPhrases() {
  const text = $('#edTranscript').value;
  $$('#edNotes [data-n]').forEach(row => {
    const n = E.notes[+row.dataset.n];
    $('[data-warn]', row).hidden = !n.phrase.trim() || text.includes(n.phrase.trim());
  });
}
$('#edTranscript').addEventListener('input', checkPhrases);
$('#edNotes').addEventListener('input', e => {
  const row = e.target.closest('[data-n]'); if (!row) return;
  const f = e.target.dataset.f; if (!f) return;
  E.notes[+row.dataset.n][f] = e.target.value;
  if (f === 'phrase') checkPhrases();
});
$('#edNotes').addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b || E.readOnly) return;
  const i = +b.closest('[data-n]').dataset.n;
  if (b.dataset.act === 'deln') { E.notes.splice(i, 1); renderNotes(); }
  if (b.dataset.act === 'now') {
    const ea = $('#edAudio');
    if (ea.hidden) return toast('Upload or choose an audio file first.');
    const tm = Math.round(ea.currentTime * 10) / 10;
    E.notes[i].t = tm;
    $('input[data-f=t]', b.closest('[data-n]')).value = tm;
  }
});
$('#edAddN').addEventListener('click', () => { E.notes.push({ phrase: '', t: 0, title: '', desc: '' }); renderNotes(); $(`#edNotes [data-n="${E.notes.length - 1}"] input`).focus(); });

$('#edFile').addEventListener('change', e => {
  const f = e.target.files[0]; if (!f) return;
  if (f.size > 50 * 1024 * 1024) { e.target.value = ''; return toast('That file is over 50 MB. Compress it or trim it first.'); }
  E.file = f;
  const ea = $('#edAudio'); ea.src = URL.createObjectURL(f); ea.hidden = false;
  $('#edAudioName').textContent = 'New file: ' + f.name + ' (uploads when you save)';
});
$('#edImg').addEventListener('change', e => {
  const f = e.target.files[0]; if (!f) return;
  if (!/^image\//.test(f.type)) { e.target.value = ''; return toast('Choose a JPG or PNG picture.'); }
  if (f.size > 5 * 1024 * 1024) { e.target.value = ''; return toast('That picture is over 5 MB. Choose a smaller one.'); }
  E.imgFile = f; E.imgRemove = false;
  $('#edImgPrev').src = URL.createObjectURL(f); $('#edImgPrev').hidden = false; $('#edImgDel').hidden = false;
});
$('#edImgDel').addEventListener('click', () => { E.imgFile = null; E.imgRemove = true; $('#edImg').value = ''; $('#edImgPrev').hidden = true; $('#edImgDel').hidden = true; });

$('#edForm').addEventListener('submit', async e => {
  e.preventDefault();
  if (E.readOnly) return;
  const out = $('#edMsg');
  const title = $('#edTitle').value.trim();
  if (!title) return msg(out, 'Give the lesson a title.', 'bad');
  const qs = [], key = [];
  for (const [i, q] of E.questions.entries()) {
    const opts = []; let corr = null;
    q.options.forEach((o, j) => { const s = o.trim(); if (s) { if (q.correct === j) corr = opts.length; opts.push(s); } });
    if (!q.q.trim()) return msg(out, `Question ${i + 1} has no text.`, 'bad');
    if (opts.length < 2) return msg(out, `Question ${i + 1} needs at least two options.`, 'bad');
    if (corr === null) return msg(out, `Mark the correct answer for question ${i + 1}.`, 'bad');
    qs.push({ q: q.q.trim(), options: opts }); key.push(corr);
  }
  if (!qs.length) return msg(out, 'Add at least one question.', 'bad');
  const notes = E.notes.filter(n => n.phrase.trim()).map(n => ({ phrase: n.phrase.trim(), t: Math.max(0, Math.round((+n.t || 0) * 10) / 10), title: n.title.trim(), desc: n.desc.trim() }));
  const btn = $('#edSave'); btn.disabled = true;
  msg(out, E.file || E.imgFile ? 'Uploading files and saving…' : 'Saving…');
  try {
    let audioPath = E.audioPath, imgPath = E.imgPath;
    if (E.file) {
      const path = `${E.id}/${Date.now()}-${safeName(E.file.name)}`;
      must(await sb.storage.from(BUCKET).upload(path, E.file, { contentType: E.file.type || 'audio/mpeg', upsert: false }));
      if (E.audioPath) await sb.storage.from(BUCKET).remove([E.audioPath]);
      audioPath = path;
    }
    if (E.imgFile) {
      const path = `${E.id}/img-${Date.now()}-${safeName(E.imgFile.name)}`;
      must(await sb.storage.from(BUCKET).upload(path, E.imgFile, { contentType: E.imgFile.type, upsert: false }));
      if (E.imgPath) await sb.storage.from(BUCKET).remove([E.imgPath]);
      imgPath = path;
    } else if (E.imgRemove && E.imgPath) {
      await sb.storage.from(BUCKET).remove([E.imgPath]);
      imgPath = null;
    }
    const row = { title, description: $('#edDesc').value.trim(), level: $('#edLevel').value, pass_mark: +$('#edPass').value, published: $('#edPub').checked, questions: qs, audio_path: audioPath, pre_text: $('#edPre').value.trim(), pre_image_path: imgPath };
    if (E.isNew) must(await sb.from('lessons').insert({ id: E.id, ...row }));
    else must(await sb.from('lessons').update(row).eq('id', E.id));
    must(await sb.from('lesson_keys').upsert({ lesson_id: E.id, answers: key }));
    must(await sb.from('lesson_transcripts').upsert({ lesson_id: E.id, transcript: $('#edTranscript').value, notes }));
    const wasNew = E.isNew;
    Object.assign(E, { isNew: false, file: null, imgFile: null, imgRemove: false, audioPath, imgPath, key });
    $('#edFile').value = ''; $('#edImg').value = '';
    if (audioPath) $('#edAudioName').textContent = 'Current file: ' + audioPath.split('/').pop().replace(/^\d+-/, '');
    $('#edHeading').textContent = 'Edit lesson';
    $('#edDelete').hidden = false; $('#edPreview').hidden = false; $('#edCopy').hidden = false;
    if (wasNew) history.replaceState(null, '', '#t-edit-' + E.id);
    msg(out, row.published ? 'Saved and published: students can see this lesson.' : 'Saved as a draft. Tick "Published" when it\'s ready.', 'good');
  } catch (err) {
    msg(out, friendly(err), 'bad');
  } finally { btn.disabled = false; }
});

$('#edDelete').addEventListener('click', async e => {
  const b = e.currentTarget;
  if (!confirmInline(b, 'Select again to delete for good')) return;
  b.disabled = true;
  try {
    const files = [E.audioPath, E.imgPath].filter(Boolean);
    if (files.length) await sb.storage.from(BUCKET).remove(files);
    must(await sb.from('lessons').delete().eq('id', E.id));
    toast('Lesson deleted.');
    location.hash = 't-lessons';
  } catch (err) { msg($('#edMsg'), friendly(err), 'bad'); }
  finally { b.disabled = false; b.textContent = 'Delete lesson'; }
});

// Make a copy: the database copies the lesson, questions, answer key and transcript; the browser copies the files
$('#edCopy').addEventListener('click', async e => {
  const b = e.currentTarget; b.disabled = true;
  try {
    const src = E.lesson || {};
    const newId = must(await sb.rpc('copy_lesson', { p_lesson: E.id }));
    const upd = {};
    for (const [col, path] of [['audio_path', E.audioPath], ['pre_image_path', E.imgPath]]) {
      if (!path) continue;
      const dest = `${newId}/${path.split('/').pop()}`;
      const { error } = await sb.storage.from(BUCKET).copy(path, dest);
      if (!error) upd[col] = dest;
    }
    if (Object.keys(upd).length) must(await sb.from('lessons').update(upd).eq('id', newId));
    const missing = (E.audioPath && !upd.audio_path) || (E.imgPath && !upd.pre_image_path);
    toast(missing ? 'Copy made, but a file couldn\'t be copied. Upload it again in your copy.' : `Copied "${src.title || 'lesson'}" into your drafts.`);
    location.hash = 't-edit-' + newId;
  } catch (err) { toast(friendly(err)); }
  finally { b.disabled = false; }
});

/* ---------- teacher: collections ---------- */
const C = { cols: [], items: [], sel: null, list: [] };
async function showCollections() {
  showView('t-collections');
  const [cols, items, lessons] = (await Promise.all([
    sb.from('collections').select('id,title,description,published,created_by,author_name,created_at').order('created_at', { ascending: true }),
    sb.from('collection_items').select('collection_id,lesson_id,position').order('position', { ascending: true }),
    sb.from('lessons').select(LESSON_COLS).order('created_at', { ascending: false })
  ])).map(must);
  Object.assign(C, { cols: cols || [], items: items || [] });
  S.lessons = lessons || [];
  renderColLists();
  if (C.sel && C.cols.some(c => c.id === C.sel && c.created_by === S.profile.id)) openCol(C.sel); else closeCol();
}
function renderColLists() {
  const me = S.profile.id, count = id => C.items.filter(i => i.collection_id === id).length;
  const mine = C.cols.filter(c => c.created_by === me), others = C.cols.filter(c => c.created_by !== me);
  $('#colMine').innerHTML = mine.length ? mine.map(c => `<div class="colcard ${C.sel === c.id ? 'on' : ''}"><div><strong>${esc(c.title)}</strong><small>${count(c.id)} lesson(s) · ${c.published ? 'Published' : 'Draft'}</small></div><button class="btn sm" type="button" data-col="${esc(c.id)}">Edit</button></div>`).join('') : '<p class="small">You have no collections yet.</p>';
  $('#colOthers').innerHTML = others.length ? others.map(c => `<div class="colcard"><div><strong>${esc(c.title)}</strong><small>by ${esc(c.author_name || '–')} · ${count(c.id)} lesson(s) · ${c.published ? 'Published' : 'Draft'}</small></div></div>`).join('') : '<p class="small">None yet.</p>';
}
function closeCol() { C.sel = null; $('#colEd').hidden = true; $('#colEmpty').hidden = false; }
function openCol(id) {
  const c = C.cols.find(x => x.id === id); if (!c) return closeCol();
  C.sel = id;
  C.list = C.items.filter(i => i.collection_id === id).sort((a, b) => a.position - b.position).map(i => i.lesson_id).filter(lid => S.lessons.some(l => l.id === lid));
  $('#colTitle').value = c.title; $('#colDesc').value = c.description; $('#colPub').checked = c.published;
  $('#colEdHead').textContent = 'Edit "' + c.title + '"';
  msg($('#colMsg'), '');
  $('#colEd').hidden = false; $('#colEmpty').hidden = true;
  renderColItems(); renderColLists();
}
function renderColItems() {
  const byId = new Map(S.lessons.map(l => [l.id, l]));
  $('#colItems').innerHTML = C.list.length ? C.list.map((id, i) => {
    const l = byId.get(id);
    return `<li><div class="row"><span>${esc(l.title)} <small>· ${esc(l.level)} · ${esc(l.author_name || '')}${l.published ? '' : ' · draft, hidden from students'}</small></span><div>
      <button class="btn sm" type="button" data-mv="-1" data-i="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move up">↑</button>
      <button class="btn sm" type="button" data-mv="1" data-i="${i}" ${i === C.list.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>
      <button class="btn sm danger" type="button" data-rm="${i}" aria-label="Remove">&times;</button></div></div></li>`;
  }).join('') : '<li class="small" style="list-style:none;margin-left:-22px">No lessons yet. Add some below.</li>';
  const avail = S.lessons.filter(l => !C.list.includes(l.id) && (l.published || l.created_by === S.profile.id));
  $('#colAdd').innerHTML = avail.length ? avail.map(l => `<option value="${esc(l.id)}">${esc(l.title)} · ${esc(l.level)} · ${esc(l.created_by === S.profile.id ? 'you' : l.author_name)}${l.published ? '' : ' (draft)'}</option>`).join('') : '<option value="">No more lessons to add</option>';
  $('#colAddBtn').disabled = !avail.length;
}
$('#colMine').addEventListener('click', e => { const b = e.target.closest('[data-col]'); if (b) openCol(b.dataset.col); });
$('#colItems').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.mv) { const i = +b.dataset.i, j = i + +b.dataset.mv; [C.list[i], C.list[j]] = [C.list[j], C.list[i]]; }
  if (b.dataset.rm) C.list.splice(+b.dataset.rm, 1);
  renderColItems();
});
$('#colAddBtn').addEventListener('click', () => { const v = $('#colAdd').value; if (v && !C.list.includes(v)) { C.list.push(v); renderColItems(); } });
$('#colNew').addEventListener('submit', async e => {
  e.preventDefault();
  const title = $('#colNewTitle').value.trim(); if (!title) return;
  const id = uuid();
  try { must(await sb.from('collections').insert({ id, title })); $('#colNewTitle').value = ''; C.sel = id; toast('Collection created. Add lessons, then publish it.'); showCollections(); }
  catch (err) { toast(friendly(err)); }
});
$('#colSave').addEventListener('click', async () => {
  const out = $('#colMsg'), title = $('#colTitle').value.trim();
  if (!title) return msg(out, 'Give the collection a title.', 'bad');
  try {
    must(await sb.from('collections').update({ title, description: $('#colDesc').value.trim(), published: $('#colPub').checked }).eq('id', C.sel));
    must(await sb.from('collection_items').delete().eq('collection_id', C.sel));
    if (C.list.length) must(await sb.from('collection_items').insert(C.list.map((lesson_id, position) => ({ collection_id: C.sel, lesson_id, position }))));
    toast($('#colPub').checked ? 'Saved. Students see this unit.' : 'Saved as a draft.');
    showCollections();
  } catch (err) { msg(out, friendly(err), 'bad'); }
});
$('#colDelete').addEventListener('click', async e => {
  const b = e.currentTarget;
  if (!confirmInline(b, 'Select again to delete')) return;
  try { must(await sb.from('collections').delete().eq('id', C.sel)); toast('Collection deleted. Its lessons are not affected.'); C.sel = null; showCollections(); }
  catch (err) { toast(friendly(err)); }
  finally { b.textContent = 'Delete collection'; }
});

/* ---------- admin: teachers ---------- */
async function showTeachers() {
  showView('t-teachers');
  const [profiles, lessons] = (await Promise.all([
    sb.from('profiles').select('id,full_name,email,role,status,is_admin,created_at').order('created_at', { ascending: false }),
    sb.from('lessons').select('id,created_by,published')
  ])).map(must);
  const rows = (profiles || []).filter(p => p.role === 'teacher');
  S.pending = rows.filter(p => p.status === 'pending').length; renderNav();
  const n = id => (lessons || []).filter(l => l.created_by === id).length;
  const order = { pending: 0, approved: 1, suspended: 2 };
  rows.sort((a, b) => order[a.status] - order[b.status]);
  $('#ttWrap').innerHTML = `<table class="tl"><thead><tr><th>Teacher</th><th>Joined</th><th class="num">Lessons</th><th>Status</th><th>Actions</th></tr></thead><tbody>${rows.map(p => {
    const me = p.id === S.profile.id;
    const pill = p.status === 'approved' ? 'pass' : p.status === 'pending' ? 'try' : 'draft';
    const acts = me ? '<span class="small">You (admin)</span>'
      : p.status === 'approved' ? `<button class="btn sm danger" type="button" data-st="suspended" data-id="${esc(p.id)}">Suspend</button>`
      : `<button class="btn sm solid" type="button" data-st="approved" data-id="${esc(p.id)}">Approve</button>${p.status === 'pending' ? `<button class="btn sm danger" type="button" data-st="suspended" data-id="${esc(p.id)}">Decline</button>` : ''}`;
    return `<tr><td><strong>${esc(p.full_name || '(no name)')}</strong><small style="display:block;color:var(--mute)">${esc(p.email)}</small></td><td style="white-space:nowrap">${esc(fmtDay(p.created_at))}</td><td class="num">${n(p.id)}</td><td><span class="pill ${pill}">${esc(p.status[0].toUpperCase() + p.status.slice(1))}</span></td><td><div class="acts">${acts}</div></td></tr>`;
  }).join('')}</tbody></table>`;
}
$('#ttWrap').addEventListener('click', async e => {
  const b = e.target.closest('[data-st]'); if (!b) return;
  if (b.dataset.st === 'suspended' && !confirmInline(b, 'Select again to confirm')) return;
  b.disabled = true;
  try { must(await sb.rpc('set_teacher_status', { p_id: b.dataset.id, p_status: b.dataset.st })); toast(b.dataset.st === 'approved' ? 'Teacher approved. They can add lessons after signing in again.' : 'Teacher suspended. Their lessons are hidden from students.'); }
  catch (err) { toast(friendly(err)); }
  showTeachers();
});

/* ---------- static widgets ---------- */
function initStatic() {
  // Hero waveform on the sign-in page
  const ws = $('#waveSvg');
  if (ws) {
    const drawWave = () => {
      const W = ws.clientWidth, H = ws.clientHeight; if (!W || !H) return;
      const n = Math.max(40, Math.floor(W / 6)), bw = W / n, mid = H / 2;
      const syl = [[0, .95], [1, .55], [2, .6], [3, 1], [4, .5], [5, .9]];
      let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
      let out = '';
      for (let i = 0; i < n; i++) {
        const x = i / n * 6; let a = 0;
        for (const [k, amp] of syl) { const d = (x - (k + .5)) / .42; a = Math.max(a, amp * Math.exp(-(d * d))); }
        const gap = [3, 5].some(g => Math.abs(x - g) < .12); if (gap) a *= .08;
        const h = Math.max(2, a * (H / 2 - 6) * (.55 + .45 * rnd()));
        out += `<rect x="${(i * bw + bw * .18).toFixed(1)}" y="${(mid - h).toFixed(1)}" width="${(bw * .64).toFixed(1)}" height="${(2 * h).toFixed(1)}" rx="${Math.min(2, bw * .3).toFixed(1)}" fill="var(--blue-ink)" opacity="${gap ? .35 : .9}"/>`;
      }
      ws.innerHTML = out + `<line x1="0" x2="${W}" y1="${mid}" y2="${mid}" stroke="var(--line)"/>`;
    };
    const waveRO = new ResizeObserver(drawWave); waveRO.observe(ws);
  }

  // Anxiety chart (teacher guide)
  const perf = [95, 94, 92, 88, 82, 72, 58, 42, 28, 18, 12];
  const at = v => { const i = Math.min(9, Math.floor(v / 10)), t = (v - i * 10) / 10; return perf[i] + (perf[i + 1] - perf[i]) * t; };
  const as = $('#anxSvg'), ar = $('#anxiety');
  if (as && ar) {
    const drawAnx = () => {
      const W = as.clientWidth, H = as.clientHeight; if (!W || !H) return;
      const m = { l: 44, r: 16, t: 14, b: 40 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
      const X = v => m.l + v / 100 * iw, Y = p => m.t + (1 - p / 100) * ih;
      let g = '';
      for (const p of [0, 25, 50, 75, 100]) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(p)}" y2="${Y(p)}" stroke="var(--line)"/><text x="${m.l - 8}" y="${Y(p) + 5}" text-anchor="end">${p}</text>`;
      for (const v of (W < 520 ? [0, 50, 100] : [0, 20, 40, 60, 80, 100])) g += `<text x="${X(v)}" y="${H - m.b + 22}" text-anchor="middle">${v}</text>`;
      g += `<text x="${m.l + iw / 2}" y="${H - 4}" text-anchor="middle">Anxiety (%)</text>`;
      let d = ''; for (let v = 0; v <= 100; v += 2) d += (v ? 'L' : 'M') + X(v).toFixed(1) + ',' + Y(at(v)).toFixed(1);
      g += `<path d="${d}L${X(100)},${Y(0)}L${X(0)},${Y(0)}Z" fill="var(--blue-ink)" opacity=".12"/><path d="${d}" fill="none" stroke="var(--blue-ink)" stroke-width="3"/>`;
      const v = +ar.value, p = at(v);
      g += `<line x1="${X(v)}" x2="${X(v)}" y1="${Y(p)}" y2="${Y(0)}" stroke="var(--coral)" stroke-dasharray="4 4"/><circle cx="${X(v)}" cy="${Y(p)}" r="8" fill="var(--coral)" stroke="var(--bg)" stroke-width="3"/>`;
      g += `<text x="${m.l + 6}" y="${m.t + 4}" dominant-baseline="hanging">Performance (%)</text>`;
      as.innerHTML = g;
    };
    const anxRO = new ResizeObserver(drawAnx); anxRO.observe(as);
    const updAnx = () => { const v = +ar.value, lvl = v > 66 ? 'High' : v > 33 ? 'Medium' : 'Low'; $('#anxLabel').textContent = `${lvl} anxiety (${v}%)`; $('#anxPerf').textContent = Math.round(at(v)) + '%'; drawAnx(); };
    ar.addEventListener('input', updAnx); updAnx();
  }

  // Ear Witness drill
  const tape = $('#tape');
  if (tape) {
    const box = $('#tapeFallback'), showFb = () => box.classList.add('on');
    tape.querySelector('source')?.addEventListener('error', showFb);
    tape.addEventListener('error', showFb);
    $('#tapeFile').addEventListener('change', e => { const f = e.target.files[0]; if (!f) return; tape.src = URL.createObjectURL(f); tape.load(); });
    const hidden = 'Hidden word, select to reveal';
    $$('.red').forEach(b => { b.setAttribute('aria-label', hidden); b.addEventListener('click', () => { const o = b.classList.toggle('open'); b.setAttribute('aria-label', o ? b.textContent : hidden); }); });
    $('#redAll').addEventListener('click', () => $$('.red').forEach(b => { b.classList.add('open'); b.setAttribute('aria-label', b.textContent); }));
    $('#redNone').addEventListener('click', () => $$('.red').forEach(b => { b.classList.remove('open'); b.setAttribute('aria-label', hidden); }));
  }

  // Decoder drill
  const note = $('#decNote');
  if (note) {
    const showTip = b => { const [kind, rest] = b.dataset.tip.split(/:(.*)/s); note.innerHTML = ''; const s = document.createElement('b'); s.textContent = b.textContent + '. '; note.append(s, document.createTextNode(kind + ':' + rest)); };
    $$('.blur').forEach(b => {
      b.addEventListener('click', () => { $$('.blur').forEach(x => x.classList.remove('sel')); b.classList.add('open', 'sel'); showTip(b); });
      b.addEventListener('mouseenter', () => showTip(b));
    });
    $('#blurAll').addEventListener('click', () => $$('.blur').forEach(b => b.classList.add('open')));
    $('#blurNone').addEventListener('click', () => { $$('.blur').forEach(b => b.classList.remove('open', 'sel')); note.textContent = window.LL_I18N.t('drills.decNote'); });
  }

  // Material finder (teacher guide)
  const P = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'], F = ['Gist', 'Main ideas', 'Details', 'Decoding'], M = ['Scripted', 'Semi-scripted', 'Natural', 'Authentic'];
  const recFor = (p, f, m) => {
    if (p <= 1) return m <= 1 ? 'Graded readers with audio, children\'s stories, or learner podcasts such as English Learning for Curious Minds or VOA Learning English.' : 'Slow-paced authentic content with visual support: animated films with subtitles, cooking shows, or travel vlogs with clear narration.';
    if (p <= 3) {
      if (f <= 1) return m <= 1 ? 'Graded podcasts with clear delivery and controlled vocabulary, such as ESL Pod or BBC 6 Minute English.' : 'TED-Ed videos, news summaries such as BBC News Review, or documentary excerpts of moderate difficulty.';
      return m >= 2 ? 'Interview segments from news programmes, podcast episodes on familiar topics such as This American Life, or educational YouTube channels.' : 'Dictation with graded materials, focusing on picking out function words in simplified dialogues.';
    }
    if (m >= 2) return f >= 2 ? 'Academic lectures (MIT OpenCourseWare, Stanford), full-length TED Talks, BBC World Service debates, or recorded business meetings and conference talks.' : 'BBC news clips, The Guardian\'s Audio Long Reads, NPR\'s Up First, or The Economist\'s podcasts.';
    return 'Transcribed authentic materials with phonetic annotation, focusing on prosody and discourse markers in semi-scripted professional talk.';
  };
  const pr = $('#prof'), fo = $('#focus'), ma = $('#mat'), rec = $('#rec');
  if (pr && fo && ma && rec) {
    const updRec = () => {
      const p = +pr.value, f = +fo.value, m = +ma.value;
      $('#profOut').textContent = P[p]; $('#focusOut').textContent = F[f]; $('#matOut').textContent = M[m];
      $('#recKey').textContent = `Recommended for ${P[p]}, ${F[f].toLowerCase()}, ${M[m].toLowerCase()}`;
      const t = recFor(p, f, m); if (t === rec.textContent) return;
      rec.style.opacity = 0; setTimeout(() => { rec.textContent = t; rec.style.opacity = 1; }, 200);
    };
    [pr, fo, ma].forEach(el => el.addEventListener('input', updRec)); updRec();
  }

  // Archive filter + article dialogs
  $$('.chip[data-f]').forEach(c => c.addEventListener('click', () => {
    $$('.chip[data-f]').forEach(x => x.setAttribute('aria-pressed', x === c));
    $$('.art').forEach(a => a.hidden = !(c.dataset.f === 'all' || a.dataset.cat === c.dataset.f));
  }));
  $$('[data-open]').forEach(b => b.addEventListener('click', () => { const d = document.getElementById(b.dataset.open); if (d?.showModal) d.showModal(); else d?.setAttribute('open', ''); }));
  $$('dialog').forEach(d => {
    d.querySelector('.x')?.addEventListener('click', () => d.close());
    d.addEventListener('click', e => { if (e.target === d) d.close(); });
  });

  // Guide sub-navigation
  $$('#guideNav [data-go]').forEach(b => b.addEventListener('click', () => document.getElementById('g-' + b.dataset.go)?.scrollIntoView({ behavior: 'smooth', block: 'start' })));

  // References
  const REFS = [
    'Brown, G., & Yule, G. (1983). Teaching the spoken language. Cambridge University Press.',
    'Cauldwell, R. (2013). Phonology for listening: Teaching the stream of speech. Speech in Action.',
    'Field, J. (2004). Psycholinguistics: The key concepts. Routledge.',
    'Gilmore, A. (2007). Authentic materials and authenticity in foreign language learning. Language Teaching, 40(2), 97–118.',
    'Goh, C. C. M. (2008). Metacognitive instruction for second language listening development: Theory, practice and research implications. RELC Journal, 39(2), 188–213.',
    'Krashen, S. D. (1982). Principles and practice in second language acquisition. Pergamon Press.',
    'MacIntyre, P. D., & Gardner, R. C. (1994). The subtle effects of language anxiety on cognitive processing in the second language. Language Learning, 44(2), 283–305.',
    'Nunan, D. (1989). Designing tasks for the communicative classroom. Cambridge University Press.',
    'Nunan, D. (2002). Listening in language learning. In J. C. Richards & W. A. Renandya (Eds.), Methodology in language teaching: An anthology of current practice (pp. 238–241). Cambridge University Press.',
    'Nunan, D. (2004). Task-based language teaching. Cambridge University Press.',
    'Richards, J. C. (2008). Teaching listening and speaking: From theory to practice. Cambridge University Press.',
    'Rost, M. (2011). Teaching and researching listening (2nd ed.). Pearson Education.',
    'Vandergrift, L. (2007). Recent developments in second and foreign language listening comprehension research. Language Teaching, 40(3), 191–210.',
    'Vandergrift, L., Goh, C. C. M., Mareschal, C. J., & Tafaghodtari, M. H. (2006). The Metacognitive Awareness Listening Questionnaire: Development and validation. Language Learning, 56(3), 431–462.',
    'Willis, J. (1996). A framework for task-based learning. Longman.'
  ];
  const copy = (text, btn, label) => {
    const done = ok => { btn.textContent = ok ? 'Copied' : 'Copy failed'; btn.classList.toggle('ok', ok); setTimeout(() => { btn.textContent = label; btn.classList.remove('ok'); }, 1800); };
    try { navigator.clipboard.writeText(text).then(() => done(true), () => done(false)); } catch (_) { done(false); }
  };
  const list = $('#refs');
  if (list) {
    REFS.forEach(r => { const li = document.createElement('li'); const s = document.createElement('span'); s.textContent = r; const b = document.createElement('button'); b.className = 'copy'; b.type = 'button'; b.textContent = 'Copy'; b.addEventListener('click', () => copy(r, b, 'Copy')); li.append(s, b); list.append(li); });
    $('#copyAll')?.addEventListener('click', e => copy(REFS.join('\n'), e.currentTarget, 'Copy all references'));
  }
}
})();
