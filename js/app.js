// The Listening Lab: app logic (Supabase auth, lessons, progress, teacher tools)
(() => {
'use strict';

const CFG = window.LL_CONFIG || {};
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
const BUCKET = 'lesson-audio';
const siteUrl = () => CFG.siteUrl || (location.origin + location.pathname);
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)));
const fmtTime = s => isFinite(s) ? Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') : '–:––';
const fmtDate = d => d ? new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(d)) : '–';
const pct = (a, b) => b ? Math.round(a * 100 / b) : 0;

/* ---------- static widgets (drills, teacher guide) ---------- */
initStatic();

if (!window.supabase || !CFG.url || !CFG.key) {
  $('#bootMsg').textContent = 'The site could not connect. Check js/config.js and your internet connection.';
  return;
}
const sb = window.supabase.createClient(CFG.url, CFG.key);
const must = ({ data, error }) => { if (error) throw error; return data; };

const S = { session: null, profile: null, lessons: [], attempts: [], recovery: false, booted: false, level: 'all' };
const isT = () => S.profile?.role === 'teacher';
const CODES = CFG.classCodes === true;
if (!CODES) { $('#upCodeWrap').hidden = true; $('#codeOk').hidden = true; $('#gbClassWrap').hidden = true; }

/* ---------- toast & messages ---------- */
let toastTimer;
const toast = text => { const t = $('#toast'); t.textContent = text; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 5000); };
const msg = (el, text, kind = '') => { el.textContent = text || ''; el.className = 'msg ' + kind; el.hidden = !text; };
const friendly = e => {
  const m = (e && (e.message || e.error_description)) || String(e);
  if (/Invalid login credentials/i.test(m)) return 'That email and password don\'t match. Try again or reset your password.';
  if (/Email not confirmed/i.test(m)) return 'Confirm your email first: open the link we sent you, then sign in.';
  if (/Invalid class code/i.test(m) || (CODES && /Database error saving new user/i.test(m))) return 'That class code isn\'t valid. Check it with your teacher.';
  if (/Database error saving new user/i.test(m)) return 'The account could not be created. Try again in a minute.';
  if (/not authorized/i.test(m)) return 'The site can\'t send confirmation emails yet. The teacher needs to finish the email setup in Supabase.';
  if (/email rate limit/i.test(m)) return 'Too many sign-up emails were sent in the last hour. Try again later.';
  if (/already registered|already been registered/i.test(m)) return 'An account with this email already exists. Sign in instead.';
  if (/Password should be at least/i.test(m)) return 'Your password needs at least 8 characters.';
  if (/rate limit/i.test(m)) return 'Too many attempts. Wait a minute and try again.';
  if (/Failed to fetch|NetworkError/i.test(m)) return 'No connection to the server. Check your internet and try again.';
  return m;
};

/* ---------- views & navigation ---------- */
const NAV_OF = { lesson: () => isT() ? 't-lessons' : 'home', 't-edit': () => 't-lessons' };
function showView(name) {
  $$('main [data-view]').forEach(v => v.hidden = v.dataset.view !== name);
  const key = NAV_OF[name] ? NAV_OF[name]() : name;
  $$('#nav a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + key));
  window.scrollTo(0, 0);
}
function renderNav() {
  const p = S.profile;
  if (!p) { $('#nav').innerHTML = ''; $('#who').hidden = true; return; }
  const items = p.role === 'teacher'
    ? [['t-progress', 'Progress'], ['t-lessons', 'Lessons'], ...(CODES ? [['t-classes', 'Classes']] : []), ['t-guide', 'Teacher guide'], ['drills', 'Sound drills']]
    : [['home', 'My lessons'], ['drills', 'Sound drills']];
  $('#nav').innerHTML = items.map(([h, l]) => `<a href="#${h}">${l}</a>`).join('');
  $('#whoName').textContent = p.full_name || p.email || '';
  $('#who').hidden = false;
}

async function route() {
  if (!S.booted) return;
  stopAudio();
  if (S.recovery) return showView('recovery');
  if (!S.profile) return showView('auth');
  const h = decodeURIComponent(location.hash.slice(1));
  try {
    if (h.startsWith('lesson-')) return await openLesson(h.slice(7));
    if (h === 'drills') return showView('drills');
    if (isT()) {
      if (h === 't-lessons') return await showTLessons();
      if (h === 't-new') return await openEditor(null);
      if (h.startsWith('t-edit-')) return await openEditor(h.slice(7));
      if (h === 't-classes' && CODES) return await showClasses();
      if (h === 't-guide') return showView('t-guide');
      return await showProgress();
    }
    return await showHome();
  } catch (e) {
    console.error(e);
    toast(friendly(e));
  }
}
window.addEventListener('hashchange', route);

/* ---------- auth ---------- */
sb.auth.onAuthStateChange((event, session) => {
  if (event === 'PASSWORD_RECOVERY') S.recovery = true;
  setTimeout(() => onSession(session, event), 0);
});

async function onSession(session, event) {
  const uid = session?.user?.id || null;
  if (uid && S.booted && S.profile?.id === uid && event !== 'PASSWORD_RECOVERY') { S.session = session; return; }
  S.session = session;
  S.profile = null;
  if (uid) {
    try {
      const data = must(await sb.from('profiles').select('id,full_name,email,role,class_id,classes(name)').eq('id', uid).maybeSingle());
      if (data) S.profile = data;
      else {
        await sb.auth.signOut();
        msg($('#authMsg'), 'This account isn\'t registered for The Listening Lab. Create an account with your class code.', 'bad');
      }
    } catch (e) { toast(friendly(e)); }
  }
  S.booted = true;
  renderNav();
  route();
}

$('#signOut').addEventListener('click', async () => {
  await sb.auth.signOut();
  S.profile = null; S.lessons = []; S.attempts = [];
  history.replaceState(null, '', location.pathname);
  renderNav(); route();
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
  if (error) msg($('#authMsg'), friendly(error), 'bad');
  else msg($('#authMsg'), '');
});

let codeTimer, codeValid = false;
$('#upCode').addEventListener('input', e => {
  const v = e.target.value.trim();
  const out = $('#codeOk');
  codeValid = false; out.textContent = ''; out.className = 'codeok';
  clearTimeout(codeTimer);
  if (v.length < 4) return;
  codeTimer = setTimeout(async () => {
    const { data, error } = await sb.rpc('check_signup_code', { p_code: v });
    if (e.target.value.trim() !== v) return;
    if (error) { out.textContent = ''; return; }
    codeValid = !!data;
    out.textContent = data ? (data.kind === 'teacher' ? 'Teacher code accepted.' : 'You\'ll join ' + data.name + '.') : 'No class has this code.';
    out.className = 'codeok ' + (data ? 'ok' : 'no');
  }, 350);
});

authForms.up.addEventListener('submit', async e => {
  e.preventDefault();
  const full_name = $('#upName').value.trim(), email = $('#upEmail').value.trim(), password = $('#upPass').value, class_code = CODES ? $('#upCode').value.trim().toUpperCase() : '';
  if (!full_name || !email || (CODES && !class_code)) return msg($('#authMsg'), 'Fill in every field.', 'bad');
  if (password.length < 8) return msg($('#authMsg'), 'Your password needs at least 8 characters.', 'bad');
  busy(e.target, true);
  const { data, error } = await sb.auth.signUp({
    email, password,
    options: { data: CODES ? { app: 'listening-lab', full_name, class_code } : { app: 'listening-lab', full_name }, emailRedirectTo: siteUrl() }
  });
  busy(e.target, false);
  if (error) return msg($('#authMsg'), friendly(error), 'bad');
  if (!data.session) {
    authTab('in');
    $('#inEmail').value = email;
    msg($('#authMsg'), 'Account created. Check your inbox and open the confirmation link, then sign in here.', 'good');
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
  history.replaceState(null, '', location.pathname);
  toast('Password saved.');
  route();
});

/* ---------- data helpers ---------- */
const LESSON_COLS = 'id,title,description,level,audio_path,questions,pass_mark,published,created_at,updated_at';
async function loadLessons() {
  S.lessons = must(await sb.from('lessons').select(LESSON_COLS).order('created_at', { ascending: true })) || [];
}
async function loadMyAttempts() {
  S.attempts = must(await sb.from('attempts').select('id,lesson_id,score,total,passed,created_at').eq('user_id', S.profile.id).order('created_at', { ascending: false })) || [];
}
const better = (a, b) => !b || (a.passed && !b.passed) || (a.passed === b.passed && a.score / a.total > b.score / b.total);
function bestBy(attempts, keyFn) {
  const m = new Map();
  for (const a of attempts) { const k = keyFn(a); if (better(a, m.get(k))) m.set(k, a); }
  return m;
}

/* ---------- student home ---------- */
async function showHome() {
  showView('home');
  await Promise.all([loadLessons(), loadMyAttempts()]);
  const p = S.profile;
  const first = (p.full_name || '').split(' ')[0];
  $('#helloName').textContent = first ? `Hello, ${first}` : 'Hello';
  $('#helloClass').textContent = CODES && p.classes?.name ? `Class: ${p.classes.name}` : '';
  const lessons = S.lessons.filter(l => l.published);
  const best = bestBy(S.attempts, a => a.lesson_id);
  const passed = lessons.filter(l => best.get(l.id)?.passed).length;
  $('#progNum').textContent = `${passed} of ${lessons.length}`;
  $('#progBar').style.width = pct(passed, lessons.length) + '%';
  const tried = lessons.map(l => best.get(l.id)).filter(Boolean);
  $('#progAvg').textContent = tried.length ? Math.round(tried.reduce((s, a) => s + a.score / a.total, 0) * 100 / tried.length) + '%' : '–';
  $('#progTries').textContent = S.attempts.length;

  const levels = LEVELS.filter(lv => lessons.some(l => l.level === lv));
  if (S.level !== 'all' && !levels.includes(S.level)) S.level = 'all';
  $('#lvlChips').innerHTML = levels.length > 1 ? ['all', ...levels].map(lv => `<button class="chip" type="button" data-lv="${lv}" aria-pressed="${S.level === lv}">${lv === 'all' ? 'All levels' : lv}</button>`).join('') : '';
  renderLessonGrid(lessons, best);

  const byId = new Map(S.lessons.map(l => [l.id, l]));
  const recent = S.attempts.slice(0, 6);
  $('#recentBlock').hidden = !recent.length;
  $('#recent').innerHTML = recent.map(a => `<li><span>${esc(byId.get(a.lesson_id)?.title || 'Lesson')}</span><span class="pill ${a.passed ? 'pass' : 'try'}">${a.score} / ${a.total}</span><time>${esc(fmtDate(a.created_at))}</time></li>`).join('');
}
function renderLessonGrid(lessons, best) {
  const shown = lessons.filter(l => S.level === 'all' || l.level === S.level);
  $('#lessonGrid').innerHTML = shown.length ? shown.map(l => {
    const b = best.get(l.id);
    const st = b?.passed ? ['pass', 'Passed'] : b ? ['try', `Best ${b.score} / ${b.total}`] : ['', 'Not started'];
    return `<article class="lcard"><div class="top2"><span class="tag">${esc(l.level)}</span><span class="pill ${st[0]}">${esc(st[1])}</span></div>
      <h3>${esc(l.title)}</h3><p>${esc(l.description)}</p>
      <a class="btn ${b?.passed ? '' : 'solid'}" href="#lesson-${esc(l.id)}">${b?.passed ? 'Review' : b ? 'Try again' : 'Start'}</a></article>`;
  }).join('') : `<div class="empty">No lessons yet. Your teacher will add them soon.</div>`;
}
$('#lvlChips').addEventListener('click', e => {
  const b = e.target.closest('[data-lv]'); if (!b) return;
  S.level = b.dataset.lv;
  $$('#lvlChips .chip').forEach(c => c.setAttribute('aria-pressed', c === b));
  renderLessonGrid(S.lessons.filter(l => l.published), bestBy(S.attempts, a => a.lesson_id));
});

/* ---------- lesson player ---------- */
const L = { lesson: null, notes: [], unlocked: false, mode: 'mon', seed: 1 };
const au = $('#lsAudio'), lsPlay = $('#lsPlay'), lsSeek = $('#lsSeek'), lsSvg = $('#lsSvg');

async function openLesson(id) {
  showView('lesson');
  $('#lsBack').href = isT() ? '#t-lessons' : '#home';
  $('#lsBack').textContent = isT() ? '← Back to lessons' : '← All lessons';
  au.pause(); au.removeAttribute('src'); au.load();
  $('#lsTitle').textContent = 'Loading…'; $('#lsDesc').textContent = ''; $('#lsQuiz').innerHTML = '';
  $('#acard').hidden = true;
  const lesson = must(await sb.from('lessons').select(LESSON_COLS).eq('id', id).maybeSingle());
  if (!lesson) { $('#lsTitle').textContent = 'Lesson not found'; $('#lsDesc').textContent = 'It may have been removed or not published yet.'; return; }
  if (!isT()) await loadMyAttempts();
  L.lesson = lesson; L.notes = []; L.seed = [...lesson.id].reduce((s, c) => (s * 31 + c.charCodeAt(0)) % 2147483646, 7) + 1;
  $('#lsTitle').textContent = lesson.title;
  $('#lsDesc').textContent = lesson.description;
  $('#lsLevel').textContent = lesson.level;
  $('#lsDraft').hidden = lesson.published;
  renderQuiz(lesson.questions || []);
  $('#lsNoAudio').hidden = !!lesson.audio_path;
  lsPlay.disabled = !lesson.audio_path;
  if (lesson.audio_path) {
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(lesson.audio_path, 60 * 60 * 3);
    if (error || !data) { $('#lsNoAudio').hidden = false; $('#lsNoAudio').textContent = 'The audio could not be loaded. Refresh the page to try again.'; lsPlay.disabled = true; }
    else au.src = data.signedUrl;
  }
  const passedBefore = S.attempts.some(a => a.lesson_id === id && a.passed);
  await setUnlocked(isT() || passedBefore);
  setMode('mon');
  tick();
}

function renderQuiz(qs) {
  if (!qs.length) { $('#lsQuiz').innerHTML = '<p class="empty">This lesson has no questions yet.</p>'; return; }
  $('#lsQuiz').innerHTML = qs.map((q, i) => `<fieldset class="qz"><legend>${i + 1}. ${esc(q.q)}</legend>${(q.options || []).map((o, j) => `<label><input type="radio" name="q${i}" value="${j}"> ${esc(o)}</label>`).join('')}</fieldset>`).join('')
    + '<button class="btn solid" type="submit">Check answers</button><div class="fb" id="lsFb" aria-live="polite"></div>';
}

async function setUnlocked(v) {
  L.unlocked = v;
  $('#modeMic').disabled = !v;
  $('#lockLine').textContent = isT() ? 'Teacher view: both modes are open.' : v ? 'You passed this lesson. Switch modes freely.' : 'Microscope opens when you pass the questions.';
  if (v) await loadTranscript();
}
async function loadTranscript() {
  const tr = must(await sb.from('lesson_transcripts').select('transcript,notes').eq('lesson_id', L.lesson.id).maybeSingle());
  L.notes = Array.isArray(tr?.notes) ? tr.notes : [];
  renderTranscript(tr?.transcript || '', L.notes);
}
function renderTranscript(text, notes) {
  const box = $('#lsTranscript');
  box.textContent = '';
  if (!text.trim()) { box.textContent = 'No transcript has been added for this lesson.'; return; }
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
  const addText = s => s.split('\n').forEach((part, k) => { if (k) box.append(document.createElement('br')); if (part) box.append(document.createTextNode(part)); });
  let cur = 0;
  for (const m of marks) {
    addText(text.slice(cur, m.start));
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'hot'; b.dataset.n = m.i; b.textContent = text.slice(m.start, m.end);
    box.append(b);
    cur = m.end;
  }
  addText(text.slice(cur));
}
$('#lsTranscript').addEventListener('click', e => {
  const b = e.target.closest('.hot'); if (!b) return;
  const n = L.notes[+b.dataset.n]; if (!n) return;
  $$('#lsTranscript .hot').forEach(x => x.classList.toggle('sel', x === b));
  if (au.src) { try { au.currentTime = +n.t || 0; } catch (_) {} if (au.paused) play(); }
  $('#aTitle').textContent = n.title || b.textContent;
  $('#aDesc').textContent = n.desc || '';
  $('#acard').hidden = false;
});

function setMode(m) {
  if (m === 'mic' && !L.unlocked) return;
  L.mode = m;
  $('#modeMon').setAttribute('aria-pressed', m === 'mon');
  $('#modeMic').setAttribute('aria-pressed', m === 'mic');
  $('#trackA').hidden = m !== 'mon';
  $('#trackB').hidden = m !== 'mic';
  lsSeek.disabled = m !== 'mic';
  $('#lsStatus').textContent = m === 'mic' ? 'Seek bar active: select a highlighted phrase' : 'Seek bar locked: focus on meaning';
  $('#lsStatus').classList.toggle('on', m === 'mic');
  drawLesson();
}
$('#modeMon').addEventListener('click', () => setMode('mon'));
$('#modeMic').addEventListener('click', () => setMode('mic'));

const play = () => { const p = au.play(); if (p && p.catch) p.catch(() => { lsPlay.textContent = 'Play'; }); };
lsPlay.addEventListener('click', () => au.paused ? play() : au.pause());
au.addEventListener('play', () => lsPlay.textContent = 'Pause');
au.addEventListener('pause', () => lsPlay.textContent = 'Play');
au.addEventListener('ended', () => lsPlay.textContent = 'Play again');
const tick = () => {
  const d = au.duration;
  if (isFinite(d)) { lsSeek.max = d; $('#lsDur').textContent = fmtTime(d); } else $('#lsDur').textContent = '–:––';
  lsSeek.value = au.currentTime || 0;
  $('#lsCur').textContent = fmtTime(au.currentTime || 0);
  drawLesson();
};
['timeupdate', 'loadedmetadata', 'seeked', 'emptied'].forEach(ev => au.addEventListener(ev, tick));
lsSeek.addEventListener('input', () => { if (L.mode === 'mic') au.currentTime = +lsSeek.value; });

function drawLesson() {
  const W = lsSvg.clientWidth, H = lsSvg.clientHeight; if (!W || !H) return;
  const n = Math.max(30, Math.floor(W / 5)), bw = W / n, mid = H / 2 + 8, dur = au.duration;
  const p = isFinite(dur) && dur > 0 ? au.currentTime / dur : 0;
  let seed = L.seed; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  let g = '';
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

$('#lsQuiz').addEventListener('submit', async e => {
  e.preventDefault();
  const qs = L.lesson?.questions || []; if (!qs.length) return;
  const fb = $('#lsFb');
  const ans = qs.map((_, i) => { const c = $(`#lsQuiz input[name="q${i}"]:checked`); return c ? +c.value : null; });
  fb.className = 'fb';
  if (ans.some(a => a === null)) { fb.textContent = 'Answer all the questions first.'; return; }
  const btn = $('#lsQuiz button[type=submit]'); btn.disabled = true;
  const { data, error } = await sb.rpc('submit_attempt', { p_lesson: L.lesson.id, p_answers: ans });
  btn.disabled = false;
  if (error) { fb.classList.add('bad'); fb.textContent = friendly(error); return; }
  S.attempts.unshift({ lesson_id: L.lesson.id, score: data.score, total: data.total, passed: data.passed, created_at: new Date().toISOString() });
  if (data.passed) {
    fb.classList.add('good');
    fb.textContent = `${data.score} of ${data.total} correct. Comprehension verified: Microscope mode is open.`;
    await setUnlocked(true);
    setTimeout(() => setMode('mic'), 900);
  } else {
    fb.classList.add('bad');
    fb.textContent = `${data.score} of ${data.total} correct. You need ${L.lesson.pass_mark}% to pass. Listen again from the start and change your answers.`;
    if (au.src) { au.currentTime = 0; play(); }
  }
});

function stopAudio() {
  au.pause();
  const ed = $('#edAudio'); if (ed) ed.pause();
  const tape = $('#tape'); if (tape) tape.pause();
}

/* ---------- teacher: progress ---------- */
const G = { students: [], classes: [], lessons: [], attempts: [] };
async function showProgress() {
  showView('t-progress');
  const [students, classes, lessons, attempts] = (await Promise.all([
    sb.from('profiles').select('id,full_name,email,role,class_id,created_at').eq('role', 'student').order('full_name', { ascending: true }),
    sb.from('classes').select('id,name,code').order('name', { ascending: true }),
    sb.from('lessons').select('id,title,level,published,created_at').order('created_at', { ascending: true }),
    sb.from('attempts').select('user_id,lesson_id,score,total,passed,created_at').order('created_at', { ascending: false }).limit(10000)
  ])).map(must);
  Object.assign(G, { students: students || [], classes: classes || [], lessons: (lessons || []).filter(l => l.published), attempts: attempts || [] });
  const sel = $('#gbClass'), keep = sel.value;
  sel.innerHTML = '<option value="all">All classes</option>' + G.classes.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  sel.value = [...sel.options].some(o => o.value === keep) ? keep : 'all';
  renderGradebook();
}
function gradeData() {
  const cls = CODES ? $('#gbClass').value : 'all';
  const students = G.students.filter(s => cls === 'all' || s.class_id === cls);
  const ids = new Set(students.map(s => s.id));
  const atts = G.attempts.filter(a => ids.has(a.user_id));
  const best = bestBy(atts, a => a.user_id + '|' + a.lesson_id);
  const last = new Map(); atts.forEach(a => { if (!last.has(a.user_id)) last.set(a.user_id, a.created_at); });
  const count = new Map(); atts.forEach(a => count.set(a.user_id, (count.get(a.user_id) || 0) + 1));
  const className = new Map(G.classes.map(c => [c.id, c.name]));
  return { students, atts, best, last, count, className };
}
function renderGradebook() {
  const { students, atts, best, last, count, className } = gradeData();
  const L2 = G.lessons;
  const week = Date.now() - 7 * 864e5;
  const passes = students.reduce((s, st) => s + L2.filter(l => best.get(st.id + '|' + l.id)?.passed).length, 0);
  const kpis = [
    [students.length, 'students'],
    [L2.length, 'published lessons'],
    [atts.filter(a => new Date(a.created_at) >= week).length, 'attempts in the last 7 days'],
    [students.length && L2.length ? pct(passes, students.length * L2.length) + '%' : '–', 'of lessons passed']
  ];
  $('#kpis').innerHTML = kpis.map(([v, l]) => `<div class="kpi"><b>${esc(v)}</b><span>${l}</span></div>`).join('');
  if (!students.length) { $('#gbWrap').innerHTML = `<div class="empty">${CODES ? 'No students here yet. Share a class code from the Classes page.' : 'No students yet. Share the site address with your class: they create their own accounts.'}</div>`; return; }
  const head = `<tr><th>Student</th>${CODES ? '<th>Class</th>' : ''}${L2.map(l => `<th title="${esc(l.title)}">${esc(l.title)}<small>${esc(l.level)}</small></th>`).join('')}<th class="num">Passed</th><th class="num">Attempts</th><th>Last active</th></tr>`;
  const rows = students.map(s => {
    const cells = L2.map(l => { const b = best.get(s.id + '|' + l.id); return `<td class="gc ${b ? (b.passed ? 'pass' : 'try') : ''}">${b ? `${b.score}/${b.total}` : '–'}</td>`; }).join('');
    const p = L2.filter(l => best.get(s.id + '|' + l.id)?.passed).length;
    return `<tr><td><strong>${esc(s.full_name || '(no name)')}</strong><small>${esc(s.email)}</small></td>${CODES ? `<td>${esc(className.get(s.class_id) || '–')}</td>` : ''}${cells}<td class="num">${p} / ${L2.length}</td><td class="num">${count.get(s.id) || 0}</td><td style="white-space:nowrap">${esc(last.has(s.id) ? fmtDate(last.get(s.id)) : '–')}</td></tr>`;
  }).join('');
  $('#gbWrap').innerHTML = `<table class="gb"><thead>${head}</thead><tbody>${rows}</tbody></table>`;
}
$('#gbClass').addEventListener('change', renderGradebook);
$('#gbCsv').addEventListener('click', () => {
  const { students, best, last, count, className } = gradeData();
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Student', 'Email', ...(CODES ? ['Class'] : []), ...G.lessons.map(l => l.title), 'Lessons passed', 'Attempts', 'Last active'].map(q).join(',')];
  students.forEach(s => lines.push([s.full_name, s.email, ...(CODES ? [className.get(s.class_id) || ''] : []),
    ...G.lessons.map(l => { const b = best.get(s.id + '|' + l.id); return b ? `${b.score}/${b.total}${b.passed ? ' (passed)' : ''}` : ''; }),
    G.lessons.filter(l => best.get(s.id + '|' + l.id)?.passed).length, count.get(s.id) || 0, last.get(s.id) || ''].map(q).join(',')));
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `listening-lab-progress-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

/* ---------- teacher: lessons list ---------- */
async function showTLessons() {
  showView('t-lessons');
  await loadLessons();
  const atts = must(await sb.from('attempts').select('lesson_id,user_id,passed').limit(10000)) || [];
  const passers = new Map();
  atts.forEach(a => { if (a.passed) { if (!passers.has(a.lesson_id)) passers.set(a.lesson_id, new Set()); passers.get(a.lesson_id).add(a.user_id); } });
  if (!S.lessons.length) { $('#tlWrap').innerHTML = '<div class="empty">No lessons yet. Create your first one with "New lesson".</div>'; return; }
  $('#tlWrap').innerHTML = `<table class="tl"><thead><tr><th>Lesson</th><th>Level</th><th class="num">Questions</th><th>Audio</th><th>Status</th><th class="num">Students passed</th><th>Actions</th></tr></thead><tbody>${
    S.lessons.map(l => `<tr><td><strong>${esc(l.title)}</strong></td><td>${esc(l.level)}</td><td class="num">${(l.questions || []).length}</td><td>${l.audio_path ? 'Uploaded' : '<span class="pill try">Missing</span>'}</td>
      <td><span class="pill ${l.published ? 'pass' : 'draft'}">${l.published ? 'Published' : 'Draft'}</span></td><td class="num">${passers.get(l.id)?.size || 0}</td>
      <td><div class="acts"><a class="btn sm" href="#t-edit-${esc(l.id)}">Edit</a><a class="btn sm" href="#lesson-${esc(l.id)}">Preview</a><button class="btn sm" type="button" data-pub="${esc(l.id)}" data-to="${l.published ? '0' : '1'}">${l.published ? 'Unpublish' : 'Publish'}</button></div></td></tr>`).join('')
  }</tbody></table>`;
}
$('#tlWrap').addEventListener('click', async e => {
  const b = e.target.closest('[data-pub]'); if (!b) return;
  const to = b.dataset.to === '1';
  const l = S.lessons.find(x => x.id === b.dataset.pub);
  if (to && l && !l.audio_path && !confirmInline(b, 'No audio yet. Publish anyway?')) return;
  b.disabled = true;
  try { must(await sb.from('lessons').update({ published: to, updated_at: new Date().toISOString() }).eq('id', b.dataset.pub)); toast(to ? 'Lesson published.' : 'Lesson moved back to drafts.'); }
  catch (err) { toast(friendly(err)); }
  showTLessons();
});
// Two-step confirmation inside the button (dialogs are not used)
function confirmInline(btn, text) {
  if (btn.dataset.armed) { delete btn.dataset.armed; return true; }
  const orig = btn.textContent;
  btn.dataset.armed = '1'; btn.textContent = text; btn.classList.add('armed');
  setTimeout(() => { if (btn.dataset.armed) { delete btn.dataset.armed; btn.textContent = orig; btn.classList.remove('armed'); } }, 4000);
  return false;
}

/* ---------- teacher: lesson editor ---------- */
let E = null;
async function openEditor(id) {
  showView('t-edit');
  msg($('#edMsg'), '');
  let lesson = null, key = null, tr = null;
  if (id) {
    [lesson, key, tr] = (await Promise.all([
      sb.from('lessons').select(LESSON_COLS).eq('id', id).maybeSingle(),
      sb.from('lesson_keys').select('answers').eq('lesson_id', id).maybeSingle(),
      sb.from('lesson_transcripts').select('transcript,notes').eq('lesson_id', id).maybeSingle()
    ])).map(must);
    if (!lesson) { toast('Lesson not found.'); location.hash = 't-lessons'; return; }
  }
  E = {
    id: id || uuid(), isNew: !id, file: null, audioPath: lesson?.audio_path || null,
    questions: (lesson?.questions?.length ? lesson.questions : [{ q: '', options: ['', '', ''] }]).map((q, i) => ({ q: q.q || '', options: [...(q.options || ['', ''])], correct: key?.answers?.[i] ?? null })),
    notes: (Array.isArray(tr?.notes) ? tr.notes : []).map(n => ({ phrase: n.phrase || '', t: n.t ?? 0, title: n.title || '', desc: n.desc || '' }))
  };
  $('#edHeading').textContent = id ? 'Edit lesson' : 'New lesson';
  $('#edTitle').value = lesson?.title || '';
  $('#edDesc').value = lesson?.description || '';
  $('#edLevel').value = lesson?.level || 'B1';
  $('#edPass').value = String(lesson?.pass_mark ?? 100);
  if (!$('#edPass').value) $('#edPass').value = '100';
  $('#edPub').checked = !!lesson?.published;
  $('#edTranscript').value = tr?.transcript || '';
  $('#edFile').value = '';
  $('#edDelete').hidden = !id;
  $('#edPreview').hidden = !id;
  $('#edPreview').href = '#lesson-' + E.id;
  const ea = $('#edAudio');
  ea.removeAttribute('src'); ea.hidden = true;
  $('#edAudioName').textContent = 'No audio yet.';
  if (E.audioPath) {
    $('#edAudioName').textContent = 'Current file: ' + E.audioPath.split('/').pop().replace(/^\d+-/, '');
    const { data } = await sb.storage.from(BUCKET).createSignedUrl(E.audioPath, 60 * 60 * 3);
    if (data) { ea.src = data.signedUrl; ea.hidden = false; }
  }
  renderQs(); renderNotes();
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
  const b = e.target.closest('[data-act]'); if (!b) return;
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
  const b = e.target.closest('[data-act]'); if (!b) return;
  const i = +b.closest('[data-n]').dataset.n;
  if (b.dataset.act === 'deln') { E.notes.splice(i, 1); renderNotes(); }
  if (b.dataset.act === 'now') {
    const ea = $('#edAudio');
    if (ea.hidden) return toast('Upload or choose an audio file first.');
    const t = Math.round(ea.currentTime * 10) / 10;
    E.notes[i].t = t;
    $('input[data-f=t]', b.closest('[data-n]')).value = t;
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

$('#edForm').addEventListener('submit', async e => {
  e.preventDefault();
  const out = $('#edMsg');
  const title = $('#edTitle').value.trim();
  if (!title) return msg(out, 'Give the lesson a title.', 'bad');
  const qs = [], key = [];
  for (const [i, q] of E.questions.entries()) {
    const opts = []; let corr = null;
    q.options.forEach((o, j) => { const t = o.trim(); if (t) { if (q.correct === j) corr = opts.length; opts.push(t); } });
    if (!q.q.trim()) return msg(out, `Question ${i + 1} has no text.`, 'bad');
    if (opts.length < 2) return msg(out, `Question ${i + 1} needs at least two options.`, 'bad');
    if (corr === null) return msg(out, `Mark the correct answer for question ${i + 1}.`, 'bad');
    qs.push({ q: q.q.trim(), options: opts }); key.push(corr);
  }
  if (!qs.length) return msg(out, 'Add at least one question.', 'bad');
  const notes = E.notes.filter(n => n.phrase.trim()).map(n => ({ phrase: n.phrase.trim(), t: Math.max(0, Math.round((+n.t || 0) * 10) / 10), title: n.title.trim(), desc: n.desc.trim() }));
  const btn = $('#edSave'); btn.disabled = true;
  msg(out, E.file ? 'Uploading audio and saving…' : 'Saving…');
  try {
    let audioPath = E.audioPath;
    if (E.file) {
      const safe = E.file.name.toLowerCase().replace(/[^a-z0-9.]+/g, '-').slice(-60);
      const path = `${E.id}/${Date.now()}-${safe}`;
      must(await sb.storage.from(BUCKET).upload(path, E.file, { contentType: E.file.type || 'audio/mpeg', upsert: false }));
      if (E.audioPath) await sb.storage.from(BUCKET).remove([E.audioPath]);
      audioPath = path;
    }
    const row = { title, description: $('#edDesc').value.trim(), level: $('#edLevel').value, pass_mark: +$('#edPass').value, published: $('#edPub').checked, questions: qs, audio_path: audioPath, updated_at: new Date().toISOString() };
    if (E.isNew) must(await sb.from('lessons').insert({ id: E.id, ...row }));
    else must(await sb.from('lessons').update(row).eq('id', E.id));
    must(await sb.from('lesson_keys').upsert({ lesson_id: E.id, answers: key }));
    must(await sb.from('lesson_transcripts').upsert({ lesson_id: E.id, transcript: $('#edTranscript').value, notes }));
    const wasNew = E.isNew;
    E.isNew = false; E.file = null; E.audioPath = audioPath;
    $('#edFile').value = '';
    if (audioPath) $('#edAudioName').textContent = 'Current file: ' + audioPath.split('/').pop().replace(/^\d+-/, '');
    $('#edHeading').textContent = 'Edit lesson';
    $('#edDelete').hidden = false; $('#edPreview').hidden = false;
    if (wasNew) history.replaceState(null, '', '#t-edit-' + E.id);
    msg(out, row.published ? 'Saved. Students can see this lesson.' : 'Saved as a draft. Tick "Published" when it\'s ready.', 'good');
  } catch (err) {
    msg(out, friendly(err), 'bad');
  } finally { btn.disabled = false; }
});

$('#edDelete').addEventListener('click', async e => {
  const b = e.currentTarget;
  if (!confirmInline(b, 'Select again to delete for good')) return;
  b.disabled = true;
  try {
    if (E.audioPath) await sb.storage.from(BUCKET).remove([E.audioPath]);
    must(await sb.from('lessons').delete().eq('id', E.id));
    toast('Lesson deleted, with its scores.');
    location.hash = 't-lessons';
  } catch (err) { msg($('#edMsg'), friendly(err), 'bad'); }
  finally { b.disabled = false; b.textContent = 'Delete lesson'; b.classList.remove('armed'); }
});

/* ---------- teacher: classes ---------- */
async function showClasses() {
  showView('t-classes');
  const [classes, students] = (await Promise.all([
    sb.from('classes').select('id,name,code,created_at').order('name', { ascending: true }),
    sb.from('profiles').select('class_id').eq('role', 'student')
  ])).map(must);
  const counts = new Map(); (students || []).forEach(s => counts.set(s.class_id, (counts.get(s.class_id) || 0) + 1));
  $('#clWrap').innerHTML = (classes || []).length ? `<table><thead><tr><th>Class</th><th>Join code</th><th class="num">Students</th><th>Actions</th></tr></thead><tbody>${
    classes.map(c => `<tr><td><strong>${esc(c.name)}</strong></td><td class="code">${esc(c.code)}</td><td class="num">${counts.get(c.id) || 0}</td>
      <td><div class="acts" style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn sm" type="button" data-copy="${esc(c.code)}">Copy code</button><button class="btn sm" type="button" data-newcode="${esc(c.id)}">New code</button><button class="btn sm danger" type="button" data-delc="${esc(c.id)}">Delete</button></div></td></tr>`).join('')
  }</tbody></table><p class="small" style="margin-top:12px">A new code stops the old one from working for new sign-ups. Deleting a class keeps its students' accounts and scores.</p>` : '<div class="empty">No classes yet. Create one, then give its code to your students.</div>';
}
$('#clForm').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('#clName').value.trim(); if (!name) return;
  try { must(await sb.from('classes').insert({ name })); $('#clName').value = ''; toast('Class created.'); showClasses(); }
  catch (err) { toast(friendly(err)); }
});
$('#clWrap').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  try {
    if (b.dataset.copy) {
      try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; } catch (_) { b.textContent = 'Copy failed'; }
      setTimeout(() => b.textContent = 'Copy code', 1800);
    } else if (b.dataset.newcode) {
      if (!confirmInline(b, 'Select again to replace')) return;
      const code = must(await sb.rpc('gen_class_code'));
      must(await sb.from('classes').update({ code }).eq('id', b.dataset.newcode));
      toast('New code created.'); showClasses();
    } else if (b.dataset.delc) {
      if (!confirmInline(b, 'Select again to delete')) return;
      must(await sb.from('classes').delete().eq('id', b.dataset.delc));
      toast('Class deleted.'); showClasses();
    }
  } catch (err) { toast(friendly(err)); }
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
    $('#blurNone').addEventListener('click', () => { $$('.blur').forEach(b => b.classList.remove('open', 'sel')); note.textContent = 'Select a blurred word to see what happened to it.'; });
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
