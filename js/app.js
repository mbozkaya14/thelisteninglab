// The Listening Lab: app logic
// Students use the site without an account (progress stays in their browser).
// Teachers sign in to add lessons; everyone can view all lessons, authors edit only their own.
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
const fmtDay = d => d ? new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(d)) : '–';
const pct = (a, b) => b ? Math.round(a * 100 / b) : 0;

initStatic();

if (!window.supabase || !CFG.url || !CFG.key) {
  $('#bootMsg').textContent = 'The site could not connect. Check js/config.js and your internet connection.';
  return;
}
const sb = window.supabase.createClient(CFG.url, CFG.key);
const must = ({ data, error }) => { if (error) throw error; return data; };

const S = { session: null, profile: null, lessons: [], recovery: false, booted: false, level: 'all', author: 'all', scope: 'mine' };
const isT = () => S.profile?.role === 'teacher';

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
const toast = text => { const t = $('#toast'); t.textContent = text; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 5000); };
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
  if (/row-level security|violates row-level/i.test(m)) return 'You can only change your own lessons.';
  if (/rate limit/i.test(m)) return 'Too many attempts. Wait a minute and try again.';
  if (/Failed to fetch|NetworkError/i.test(m)) return 'No connection to the server. Check your internet and try again.';
  return m;
};

/* ---------- views & navigation ---------- */
const NAV_OF = { lesson: () => 'home', 't-edit': () => 't-lessons', auth: () => 'teachers' };
function showView(name) {
  $$('main [data-view]').forEach(v => v.hidden = v.dataset.view !== name);
  const key = NAV_OF[name] ? NAV_OF[name]() : name;
  $$('#nav a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + key));
  window.scrollTo(0, 0);
}
function renderNav() {
  const p = S.profile;
  const items = p
    ? [['t-lessons', 'Teacher library'], ['home', 'Student view'], ['drills', 'Sound drills'], ['t-guide', 'Teacher guide']]
    : [['home', 'Lessons'], ['drills', 'Sound drills']];
  $('#nav').innerHTML = items.map(([h, l]) => `<a href="#${h}">${l}</a>`).join('');
  $('#who').hidden = !p;
  $('#teacherLink').hidden = !!p;
  if (p) $('#whoName').textContent = p.full_name || p.email || '';
}

async function route() {
  if (!S.booted) return;
  stopAudio();
  if (S.recovery) return showView('recovery');
  const h = decodeURIComponent(location.hash.slice(1));
  try {
    if (h === 'teachers') { if (isT()) { location.hash = 't-lessons'; return; } return showView('auth'); }
    if (h.startsWith('lesson-')) return await openLesson(h.slice(7));
    if (h === 'drills') return showView('drills');
    if (isT()) {
      if (h === 'home') return await showHome();
      if (h === 't-new') return await openEditor(null);
      if (h.startsWith('t-edit-')) return await openEditor(h.slice(7));
      if (h === 't-guide') return showView('t-guide');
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

/* ---------- teacher accounts ---------- */
sb.auth.onAuthStateChange((event, session) => {
  if (event === 'PASSWORD_RECOVERY') S.recovery = true;
  setTimeout(() => onSession(session, event), 0);
});

async function onSession(session, event) {
  const uid = session?.user?.id || null;
  if (uid && S.booted && S.profile?.id === uid && event !== 'PASSWORD_RECOVERY') { S.session = session; return; }
  const wasTeacher = isT();
  S.session = session;
  S.profile = null;
  if (uid) {
    try {
      const data = must(await sb.from('profiles').select('id,full_name,email,role').eq('id', uid).maybeSingle());
      if (data && data.role === 'teacher') S.profile = data;
      else {
        await sb.auth.signOut();
        msg($('#authMsg'), 'This account isn\'t registered for The Listening Lab. Create a teacher account instead.', 'bad');
      }
    } catch (e) { toast(friendly(e)); }
  }
  const firstBoot = !S.booted;
  S.booted = true;
  renderNav();
  if (!firstBoot && !wasTeacher && isT() && (location.hash === '#teachers' || !location.hash)) { location.hash = 't-lessons'; return; }
  route();
}

$('#signOut').addEventListener('click', async () => {
  await sb.auth.signOut();
  S.profile = null;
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
  toast('Password saved.');
  location.hash = 't-lessons';
  route();
});

/* ---------- data ---------- */
const LESSON_COLS = 'id,title,description,level,audio_path,questions,pass_mark,published,created_by,author_name,created_at,updated_at';
async function loadLessons() {
  S.lessons = must(await sb.from('lessons').select(LESSON_COLS).order('created_at', { ascending: false })) || [];
}

/* ---------- student home (public) ---------- */
async function showHome() {
  showView('home');
  await loadLessons();
  const lessons = S.lessons.filter(l => l.published);
  const prog = loadProg();
  const passed = lessons.filter(l => prog[l.id]?.passed).length;
  $('#progNum').textContent = `${passed} of ${lessons.length}`;
  $('#progBar').style.width = pct(passed, lessons.length) + '%';
  const tried = lessons.map(l => prog[l.id]).filter(p => p && p.total);
  $('#progAvg').textContent = tried.length ? Math.round(tried.reduce((s, p) => s + p.score / p.total, 0) * 100 / tried.length) + '%' : '–';
  $('#progTries').textContent = lessons.reduce((s, l) => s + (prog[l.id]?.tries || 0), 0);

  const authors = [...new Set(lessons.map(l => l.author_name).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (S.author !== 'all' && !authors.includes(S.author)) S.author = 'all';
  $('#authorWrap').hidden = authors.length < 2;
  $('#authorSel').innerHTML = '<option value="all">All teachers</option>' + authors.map(a => `<option value="${esc(a)}">${esc(a)}</option>`).join('');
  $('#authorSel').value = S.author;
  const levels = LEVELS.filter(lv => lessons.some(l => l.level === lv));
  if (S.level !== 'all' && !levels.includes(S.level)) S.level = 'all';
  $('#lvlChips').innerHTML = levels.length > 1 ? ['all', ...levels].map(lv => `<button class="chip" type="button" data-lv="${lv}" aria-pressed="${S.level === lv}">${lv === 'all' ? 'All levels' : lv}</button>`).join('') : '';
  renderLessonGrid();
}
function renderLessonGrid() {
  const prog = loadProg();
  const shown = S.lessons.filter(l => l.published && (S.level === 'all' || l.level === S.level) && (S.author === 'all' || l.author_name === S.author));
  $('#lessonGrid').innerHTML = shown.length ? shown.map(l => {
    const p = prog[l.id];
    const st = p?.passed ? ['pass', 'Passed'] : p?.total ? ['try', `Best ${p.score} / ${p.total}`] : ['', 'Not started'];
    return `<article class="lcard"><div class="top2"><span class="tag">${esc(l.level)}</span><span class="pill ${st[0]}">${esc(st[1])}</span></div>
      <h3>${esc(l.title)}</h3><p>${esc(l.description)}</p>
      ${l.author_name ? `<span class="small">by ${esc(l.author_name)}</span>` : ''}
      <a class="btn ${p?.passed ? '' : 'solid'}" href="#lesson-${esc(l.id)}">${p?.passed ? 'Review' : p?.total ? 'Try again' : 'Start'}</a></article>`;
  }).join('') : `<div class="empty">${S.lessons.some(l => l.published) ? 'No lessons match these filters.' : 'No lessons yet. Check back soon.'}</div>`;
}
$('#lvlChips').addEventListener('click', e => {
  const b = e.target.closest('[data-lv]'); if (!b) return;
  S.level = b.dataset.lv;
  $$('#lvlChips .chip').forEach(c => c.setAttribute('aria-pressed', c === b));
  renderLessonGrid();
});
$('#authorSel').addEventListener('change', e => { S.author = e.target.value; renderLessonGrid(); });
$('#resetProg').addEventListener('click', e => {
  const b = e.currentTarget;
  if (!confirmInline(b, 'Select again to erase your progress')) return;
  try { localStorage.removeItem(PKEY); } catch (_) {}
  b.textContent = 'Reset my progress'; b.classList.remove('armed');
  showHome();
});

/* ---------- lesson player ---------- */
const L = { lesson: null, notes: [], unlocked: false, mode: 'mon', seed: 1 };
const au = $('#lsAudio'), lsPlay = $('#lsPlay'), lsSeek = $('#lsSeek'), lsSvg = $('#lsSvg');

async function openLesson(id) {
  showView('lesson');
  const back = isT() && S.lessons.find(l => l.id === id && !l.published) ? '#t-lessons' : '#home';
  $('#lsBack').href = back;
  $('#lsBack').textContent = back === '#home' ? '← All lessons' : '← Teacher library';
  au.pause(); au.removeAttribute('src'); au.load();
  $('#lsTitle').textContent = 'Loading…'; $('#lsDesc').textContent = ''; $('#lsQuiz').innerHTML = '';
  $('#acard').hidden = true; $('#lsTranscript').textContent = '';
  L.lesson = null; L.notes = [];
  setUnlocked(false); setMode('mon');
  const lesson = must(await sb.from('lessons').select(LESSON_COLS).eq('id', id).maybeSingle());
  if (!lesson) { $('#lsTitle').textContent = 'Lesson not found'; $('#lsDesc').textContent = 'It may have been removed or not published yet.'; return; }
  L.lesson = lesson;
  L.seed = [...lesson.id].reduce((s, c) => (s * 31 + c.charCodeAt(0)) % 2147483646, 7) + 1;
  $('#lsTitle').textContent = lesson.title;
  $('#lsDesc').textContent = lesson.description + (lesson.author_name ? ` Lesson by ${lesson.author_name}.` : '');
  $('#lsLevel').textContent = lesson.level;
  $('#lsDraft').hidden = lesson.published;
  renderQuiz(lesson.questions || []);
  $('#lsNoAudio').hidden = !!lesson.audio_path;
  $('#lsNoAudio').textContent = 'The audio for this lesson hasn\'t been uploaded yet.';
  lsPlay.disabled = !lesson.audio_path;
  if (lesson.audio_path) {
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(lesson.audio_path, 60 * 60 * 3);
    if (error || !data) { $('#lsNoAudio').hidden = false; $('#lsNoAudio').textContent = 'The audio could not be loaded. Refresh the page to try again.'; lsPlay.disabled = true; }
    else au.src = data.signedUrl;
  }
  if (isT()) {
    const tr = must(await sb.from('lesson_transcripts').select('transcript,notes').eq('lesson_id', id).maybeSingle());
    showTranscript(tr?.transcript || '', tr?.notes || []);
  } else {
    const saved = loadProg()[id];
    if (saved?.passed && Array.isArray(saved.answers)) {
      // Passed before on this device: fetch the transcript again without counting a new attempt
      const { data } = await sb.rpc('grade_lesson', { p_lesson: id, p_answers: saved.answers, p_record: false });
      if (data?.passed) showTranscript(data.transcript, data.notes);
    }
  }
  tick();
}

function showTranscript(text, notes) {
  L.notes = Array.isArray(notes) ? notes : [];
  renderTranscript(text || '', L.notes);
  setUnlocked(true);
}

function renderQuiz(qs) {
  if (!qs.length) { $('#lsQuiz').innerHTML = '<p class="empty">This lesson has no questions yet.</p>'; return; }
  $('#lsQuiz').innerHTML = qs.map((q, i) => `<fieldset class="qz"><legend>${i + 1}. ${esc(q.q)}</legend>${(q.options || []).map((o, j) => `<label><input type="radio" name="q${i}" value="${j}"> ${esc(o)}</label>`).join('')}</fieldset>`).join('')
    + '<button class="btn solid" type="submit">Check answers</button><div class="fb" id="lsFb" aria-live="polite"></div>';
}

function setUnlocked(v) {
  L.unlocked = v;
  $('#modeMic').disabled = !v;
  $('#lockLine').textContent = isT() ? 'Teacher view: both modes are open.' : v ? 'You passed this lesson. Switch modes freely.' : 'Microscope opens when you pass the questions.';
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
  const { data, error } = await sb.rpc('grade_lesson', { p_lesson: L.lesson.id, p_answers: ans });
  btn.disabled = false;
  if (error) { fb.classList.add('bad'); fb.textContent = friendly(error); return; }
  if (!isT()) recordLocal(L.lesson.id, data, ans);
  if (data.passed) {
    fb.classList.add('good');
    fb.textContent = `${data.score} of ${data.total} correct. Comprehension verified: Microscope mode is open.`;
    showTranscript(data.transcript, data.notes);
    setTimeout(() => setMode('mic'), 900);
  } else {
    fb.classList.add('bad');
    fb.textContent = `${data.score} of ${data.total} correct. You need ${L.lesson.pass_mark}% to pass. Listen again from the start and change your answers.`;
    if (au.src) { au.currentTime = 0; play(); }
  }
});

function stopAudio() {
  au.pause();
  $('#edAudio')?.pause();
  $('#tape')?.pause();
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
  const stats = new Map();
  (atts || []).forEach(a => { const s = stats.get(a.lesson_id) || { n: 0, p: 0, week: 0 }; s.n++; if (a.passed) s.p++; if (new Date(a.created_at) >= Date.now() - 7 * 864e5) s.week++; stats.set(a.lesson_id, s); });
  S.stats = stats;
  const mine = S.lessons.filter(l => l.created_by === S.profile.id);
  const sum = k => mine.reduce((s, l) => s + (stats.get(l.id)?.[k] || 0), 0);
  const kpis = [
    [mine.length, 'my lessons'],
    [mine.filter(l => l.published).length, 'published'],
    [sum('week'), 'attempts on my lessons this week'],
    [sum('n') ? pct(sum('p'), sum('n')) + '%' : '–', 'of attempts on my lessons pass']
  ];
  $('#kpis').innerHTML = kpis.map(([v, l]) => `<div class="kpi"><b>${esc(v)}</b><span>${l}</span></div>`).join('');
  renderLibrary();
}
function renderLibrary() {
  $('#showMine').setAttribute('aria-pressed', S.scope === 'mine');
  $('#showAll').setAttribute('aria-pressed', S.scope === 'all');
  const me = S.profile.id;
  const rows = S.lessons.filter(l => S.scope === 'all' || l.created_by === me);
  if (!rows.length) {
    $('#tlWrap').innerHTML = `<div class="empty">${S.scope === 'mine' ? 'You haven\'t made any lessons yet. Start with "New lesson".' : 'No lessons yet.'}</div>`;
    return;
  }
  $('#tlWrap').innerHTML = `<table class="tl"><thead><tr><th>Lesson</th><th>Teacher</th><th>Level</th><th>Status</th><th class="num">Attempts</th><th class="num">Pass rate</th><th>Actions</th></tr></thead><tbody>${
    rows.map(l => {
      const own = l.created_by === me, st = S.stats.get(l.id) || { n: 0, p: 0 };
      return `<tr><td><strong>${esc(l.title)}</strong><small style="display:block;color:var(--mute)">Updated ${esc(fmtDay(l.updated_at))}${l.audio_path ? '' : ' · no audio yet'}</small></td>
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
// Two-step confirmation inside the button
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
  const own = !lesson || lesson.created_by === S.profile.id;
  E = {
    id: id || uuid(), isNew: !id, file: null, audioPath: lesson?.audio_path || null,
    questions: (lesson?.questions?.length ? lesson.questions : [{ q: '', options: ['', '', ''] }]).map((q, i) => ({ q: q.q || '', options: [...(q.options || ['', ''])], correct: key?.answers?.[i] ?? null })),
    notes: (Array.isArray(tr?.notes) ? tr.notes : []).map(n => ({ phrase: n.phrase || '', t: n.t ?? 0, title: n.title || '', desc: n.desc || '' }))
  };
  $('#edHeading').textContent = !id ? 'New lesson' : own ? 'Edit lesson' : 'View lesson';
  $('#edTitle').value = lesson?.title || '';
  $('#edDesc').value = lesson?.description || '';
  $('#edLevel').value = lesson?.level || 'B1';
  $('#edPass').value = String(lesson?.pass_mark ?? 100);
  if (!$('#edPass').value) $('#edPass').value = '100';
  $('#edPub').checked = !!lesson?.published;
  $('#edTranscript').value = tr?.transcript || '';
  $('#edFile').value = '';
  $('#edDelete').hidden = !id || !own;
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
  setReadOnly(!own, lesson);
}

// Other teachers' lessons open read-only: everything visible, nothing editable
function setReadOnly(ro, lesson) {
  E.readOnly = ro;
  $$('#edForm input, #edForm textarea, #edForm select, #edForm button').forEach(el => el.disabled = ro);
  ['#edAddQ', '#edAddN', '.savebar'].forEach(sel => $(sel).hidden = ro);
  $('#edFile').closest('label').hidden = ro;
  $$('#edForm [data-act="delq"], #edForm [data-act="addopt"], #edForm [data-act="delopt"], #edForm [data-act="deln"], #edForm [data-act="now"]').forEach(el => el.hidden = ro);
  msg($('#edOwner'), ro ? `This lesson is by ${lesson?.author_name || 'another teacher'}. You can view everything, including the answer key, but only its author can change it.` : '');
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
  if (E.readOnly) return;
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
    const row = { title, description: $('#edDesc').value.trim(), level: $('#edLevel').value, pass_mark: +$('#edPass').value, published: $('#edPub').checked, questions: qs, audio_path: audioPath };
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
    if (E.audioPath) await sb.storage.from(BUCKET).remove([E.audioPath]);
    must(await sb.from('lessons').delete().eq('id', E.id));
    toast('Lesson deleted.');
    location.hash = 't-lessons';
  } catch (err) { msg($('#edMsg'), friendly(err), 'bad'); }
  finally { b.disabled = false; b.textContent = 'Delete lesson'; b.classList.remove('armed'); }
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
