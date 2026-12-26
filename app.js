'use strict';

const STATUSES = {
  reading: 'Reading',
  completed: 'Completed',
  plan: 'Plan to Read',
  hold: 'On Hold',
  dropped: 'Dropped',
};
const RELEASE = {
  RELEASING: 'Ongoing',
  FINISHED: 'Finished',
  HIATUS: 'On hiatus',
  CANCELLED: 'Cancelled',
  NOT_YET_RELEASED: 'Not out yet',
};
const ORIGIN = { KR: 'Manhwa', JP: 'Manga', CN: 'Manhua', TW: 'Manhua' };
const VIEWS = { library: 'Library', discover: 'Discover', stats: 'Stats' };
const TABLE = 'manhwa_entries';
const CHARTS = { TRENDING_DESC: 'Trending', POPULARITY_DESC: 'Most popular', SCORE_DESC: 'Highest rated' };
const GENRES = ['Action', 'Adventure', 'Comedy', 'Drama', 'Fantasy', 'Horror', 'Mystery', 'Psychological',
  'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller'];
// AniList's name for each category, then ours.
const THEMES = {
  'Martial Arts': 'Martial arts', Wuxia: 'Murim / wuxia', Cultivation: 'Cultivation', Dungeon: 'Dungeons',
  Reincarnation: 'Reincarnation', 'Time Manipulation': 'Time travel', Isekai: 'Isekai', Magic: 'Magic',
  Swordplay: 'Swords', 'Super Power': 'Super powers', Necromancy: 'Necromancy', Assassins: 'Assassins',
  Demons: 'Demons', Gods: 'Gods', Revenge: 'Revenge', Survival: 'Survival', 'Post-Apocalyptic': 'Apocalypse',
  'Video Games': 'Video games', 'Virtual World': 'Virtual world', Villainess: 'Villainess', School: 'School', Office: 'Office',
};

const app = document.getElementById('app');
const editor = document.getElementById('editor');
const toastBox = document.getElementById('toast');

const state = {
  user: null,
  ready: false, // true once we know whether someone is signed in
  pending: null, // title a guest picked before signing up
  authMode: 'signin', // signin | signup | forgot | recovery
  entries: [],
  loading: false,
  loadError: '',
  view: 'discover',
  filter: 'all',
  sort: 'recent',
  find: '',
  query: '',
  chart: 'TRENDING_DESC',
  genre: '',
  theme: '',
  release: '',
  results: [],
  page: 1,
  hasMore: false,
  moreState: 'idle', // idle | loading | error
  discoverState: 'idle', // idle | loading | ready | error
  discoverError: '',
  draft: null,
  recs: [], // { media, reason }
  exportNote: '',
  recsState: 'idle', // idle | loading | ready | error
};

/* ---------- helpers ---------- */

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const num = (value) => (value === null || value === undefined || value === '' ? null : Number(value));

function safeUrl(value, secureOnly = false) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || (!secureOnly && url.protocol === 'http:')) return url.href;
  } catch { /* not a URL */ }
  return '';
}

function plainText(html) {
  const doc = new DOMParser().parseFromString(String(html || '').replace(/<br\s*\/?>/gi, '\n'), 'text/html');
  return doc.body.textContent.replace(/\n{3,}/g, '\n\n').trim();
}

// The newest chapter we know about. A number typed in by hand always wins.
function latestOf(entry) {
  if (num(entry.latest_chapter) > 0) return num(entry.latest_chapter);
  const auto = num(entry.auto_chapter) || 0;
  const total = num(entry.total_chapters) || 0;
  // A finished series has a reliable total. A small difference is only prologues and
  // author's notes, but a big one means the story carried on.
  if (entry.release_status === 'FINISHED' && total) return auto > total + 3 ? auto : total;
  const known = [auto, total].filter((n) => n > 0);
  return known.length ? Math.max(...known) : null;
}

const unread = (entry) => Math.max(0, Math.round(((latestOf(entry) ?? 0) - entry.current_chapter) * 10) / 10);
const isBehind = (entry) => ['reading', 'hold'].includes(entry.status) && unread(entry) > 0;

let toastTimer;
function toast(message, actionLabel, action) {
  clearTimeout(toastTimer);
  toastBox.replaceChildren(Object.assign(document.createElement('span'), { textContent: message }));
  if (action) {
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: actionLabel });
    button.onclick = () => { toastBox.classList.remove('show'); action(); };
    toastBox.append(button);
  }
  toastBox.classList.add('show');
  toastTimer = setTimeout(() => toastBox.classList.remove('show'), action ? 6000 : 3500);
}

function coverHtml(url, title) {
  const src = safeUrl(url, true);
  return src
    ? `<img src="${esc(src)}" alt="" loading="lazy">`
    : `<span class="no-cover">${esc(title)}</span>`;
}

function friendlyDbError(error) {
  if (error.code === 'PGRST205' || error.code === '42P01') return "The database isn't set up yet. Run schema.sql in the Supabase SQL Editor, then reload.";
  if (error.code === '23505') return 'That one is already in your list.';
  return "Couldn't reach your list. Check your connection and try again.";
}

/* ---------- AniList ---------- */

const MEDIA_FIELDS = `id title { english romaji } synonyms countryOfOrigin status chapters
  startDate { year } description(asHtml: false) genres bannerImage coverImage { extraLarge }`;

async function anilist(query, variables) {
  let response;
  try {
    response = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
  } catch {
    throw new Error("Couldn't reach AniList. Check your connection and try again.");
  }
  if (response.status === 429) throw new Error('Too many searches in a row. Wait a minute and try again.');
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.data) throw new Error("AniList isn't responding right now. Try again soon.");
  return body.data;
}

// AniList may list a title under another name. Keep the name that was searched for.
function titleFor(media, query = '') {
  const main = media.title.english || media.title.romaji;
  const q = query.trim().toLowerCase();
  if (q.length < 3) return main;
  const names = [media.title.english, media.title.romaji].filter(Boolean);
  if (names.some((name) => name.toLowerCase().includes(q))) return main;
  return (media.synonyms || []).find((name) => name.toLowerCase().includes(q)) || main;
}

/* ---------- Kitsu (fills AniList's gaps) ---------- */

const KITSU_STATUS = { current: 'RELEASING', finished: 'FINISHED', tba: 'NOT_YET_RELEASED', unreleased: 'NOT_YET_RELEASED', upcoming: 'NOT_YET_RELEASED' };
const KITSU_ORIGIN = { manhwa: 'KR', manga: 'JP', manhua: 'CN' };

async function kitsu(params) {
  const response = await fetch(`https://kitsu.app/api/edge/manga?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error("Kitsu isn't responding right now.");
  return response.json();
}

const words = (text) => String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

// Kitsu search is loose, so keep only titles that contain most of the words typed.
function matchesQuery(media, query) {
  const wanted = words(query);
  const found = new Set([media.title.english, media.title.romaji, ...media.synonyms].flatMap(words));
  const hits = wanted.filter((w) => [...found].some((f) => f.startsWith(w))).length;
  return wanted.length > 0 && hits / wanted.length >= 0.6;
}

async function searchKitsu(query) {
  const body = await kitsu({ 'filter[text]': query, 'page[limit]': 12, include: 'mappings,categories' });
  const extra = new Map((body.included || []).map((item) => [`${item.type}:${item.id}`, item.attributes]));
  const linked = (item, name) => (item.relationships?.[name]?.data || [])
    .map((ref) => extra.get(`${ref.type}:${ref.id}`)).filter(Boolean);
  return body.data
    .filter(({ attributes: a }) => a.ageRating !== 'R18' && !['novel', 'doujin'].includes(a.subtype))
    .map((item) => {
      const a = item.attributes;
      const anilistId = linked(item, 'mappings').find((m) => m.externalSite === 'anilist/manga')?.externalId;
      return {
        id: Number(anilistId) || null,
        kitsu_id: Number(item.id),
        title: { english: a.titles?.en || a.titles?.en_us || null, romaji: a.canonicalTitle },
        synonyms: [...Object.values(a.titles || {}), ...(a.abbreviatedTitles || [])].filter(Boolean),
        countryOfOrigin: KITSU_ORIGIN[a.subtype],
        status: KITSU_STATUS[a.status] || null,
        chapters: a.chapterCount || null,
        startDate: { year: parseInt(a.startDate, 10) || null },
        description: a.synopsis,
        genres: linked(item, 'categories').map((c) => c.title).slice(0, 6),
        coverImage: { extraLarge: a.posterImage?.large || a.posterImage?.original },
      };
    })
    .filter((media) => matchesQuery(media, query));
}

// One page of manhwa from AniList. Filters left empty are ignored.
async function anilistPage(page) {
  const search = state.query.trim() || undefined;
  const data = await anilist(
    `query ($page: Int, $search: String, $sort: [MediaSort], $country: CountryCode, $genre: String, $tag: String, $status: MediaStatus) {
      Page(page: $page, perPage: 36) {
        pageInfo { hasNextPage }
        media(search: $search, sort: $sort, countryOfOrigin: $country, genre: $genre, tag: $tag, status: $status,
          type: MANGA, format_not: NOVEL, isAdult: false) { ${MEDIA_FIELDS} }
      }
    }`,
    {
      page,
      search,
      sort: search ? undefined : [state.chart],
      country: search ? undefined : 'KR',
      genre: state.genre || undefined,
      tag: state.theme || undefined,
      status: state.release || undefined,
    });
  return { media: data.Page.media, hasMore: data.Page.pageInfo.hasNextPage };
}

// Search both places. One being down doesn't stop the other.
async function searchAll(query) {
  const [main, more] = await Promise.allSettled([
    anilistPage(1),
    searchKitsu(query),
  ]);
  if (main.status === 'rejected' && more.status === 'rejected') throw main.reason;
  const results = main.status === 'fulfilled' ? main.value.media : [];
  const extras = more.status === 'fulfilled' ? more.value : [];
  // Skip anything AniList already showed, by its ID, its main titles or the name on screen.
  const namesOf = (media) => [media.title.english, media.title.romaji, titleFor(media, query)]
    .filter(Boolean).map((name) => words(name).join(' '));
  const ids = new Set(results.map((media) => media.id));
  const names = new Set(results.flatMap(namesOf));
  const isNew = (media) => !(media.id && ids.has(media.id)) && !namesOf(media).some((name) => names.has(name));
  return { media: [...results, ...extras.filter(isNew)], hasMore: main.status === 'fulfilled' && main.value.hasMore };
}

const mediaKey = (media) => (media.kitsu_id ? `k${media.kitsu_id}` : `a${media.id}`);

function findOwned(anilistId, kitsuId) {
  return state.entries.find((e) =>
    (anilistId && e.anilist_id === anilistId) || (kitsuId && e.kitsu_id === kitsuId));
}

// What the newest-chapter lookup needs to know about a title.
const hints = new WeakMap();
const hintFor = (media) => ({
  titles: [...new Set([media.title.english, media.title.romaji, ...(media.synonyms || [])].filter(Boolean))].slice(0, 7),
  year: media.startDate?.year || null,
  origin: media.countryOfOrigin || null,
});

function mediaToEntry(media, query) {
  const entry = {
    anilist_id: media.id,
    kitsu_id: media.kitsu_id || null,
    title: titleFor(media, query),
    cover_url: safeUrl(media.coverImage?.extraLarge, true) || null,
    description: plainText(media.description) || null,
    genres: media.genres || [],
    release_status: media.status,
    total_chapters: media.chapters,
    latest_chapter: null,
    current_chapter: 0,
    status: 'plan',
    rating: null,
    notes: null,
    reading_url: null,
  };
  hints.set(entry, hintFor(media));
  return entry;
}

let discoverRun = 0;
// Manhwa first, otherwise keep the order they came in.
const koreanFirst = (media) => [...media.filter((m) => m.countryOfOrigin === 'KR'), ...media.filter((m) => m.countryOfOrigin !== 'KR')];

async function loadDiscover() {
  const run = ++discoverRun;
  const query = state.query.trim();
  const filtered = state.genre || state.theme || state.release;
  state.discoverState = 'loading';
  state.moreState = 'idle';
  renderResults();
  try {
    // Kitsu can't use these filters, so filtered searches are AniList only.
    const { media, hasMore } = query && !filtered ? await searchAll(query) : await anilistPage(1);
    if (run !== discoverRun) return;
    state.results = koreanFirst(media);
    state.page = 1;
    state.hasMore = hasMore;
    state.discoverState = 'ready';
  } catch (error) {
    if (run !== discoverRun) return;
    state.discoverState = 'error';
    state.discoverError = error.message;
  }
  renderResults();
}

async function loadMore() {
  if (state.discoverState !== 'ready' || !state.hasMore || state.moreState === 'loading') return;
  const run = discoverRun;
  state.moreState = 'loading';
  renderMore();
  try {
    const { media, hasMore } = await anilistPage(state.page + 1);
    if (run !== discoverRun) return;
    // Lists can shift between pages, so skip anything already shown.
    const shown = new Set(state.results.flatMap((m) => [m.id, mediaKey(m)]).filter(Boolean));
    const fresh = koreanFirst(media.filter((m) => !shown.has(m.id)));
    state.results.push(...fresh);
    state.page += 1;
    state.hasMore = hasMore;
    state.moreState = 'idle';
    document.querySelector('#results .grid')?.insertAdjacentHTML('beforeend', fresh.map((m) => resultHtml(m)).join(''));
  } catch (error) {
    if (run !== discoverRun) return;
    state.moreState = 'error';
    state.discoverError = error.message;
  }
  renderMore();
}

/* ---------- newest chapters ---------- */

const RECHECK_MS = 12 * 60 * 60 * 1000;
const chapterCache = new Map();

async function askChapters(items) {
  const response = await fetch(`${config.supabaseUrl}/functions/v1/latest-chapter`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: config.supabaseKey },
    body: JSON.stringify({ items }),
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw new Error('Chapter lookup failed');
  return (await response.json()).answers;
}

function lookupItem(entry) {
  if (entry.mu_id) return { id: entry.mu_id };
  const hint = hints.get(entry) || { titles: [] };
  return { ...hint, titles: [...new Set([...hint.titles, entry.title])] };
}

// One title, for the window that's open. Asking twice reuses the first answer.
function lookUpChapter(entry) {
  const item = lookupItem(entry);
  const key = JSON.stringify(item);
  if (!chapterCache.has(key)) {
    chapterCache.set(key, askChapters([item]).then(([answer]) => {
      if (answer.error) throw new Error('Chapter lookup failed');
      return answer;
    }));
    chapterCache.get(key).catch(() => chapterCache.delete(key));
  }
  return chapterCache.get(key);
}

const seriesLink = (id) => `https://www.mangaupdates.com/series/${Number(id).toString(36)}`;

// Remembers when each title was last checked, so visits don't repeat the work.
function checkedTimes() {
  try { return JSON.parse(localStorage.getItem('chapters-checked-2')) || {}; } catch { return {}; }
}
function markChecked(ids) {
  const times = checkedTimes();
  const now = Date.now();
  for (const id of Object.keys(times)) if (now - times[id] > RECHECK_MS) delete times[id];
  for (const id of ids) times[id] = now;
  try { localStorage.setItem('chapters-checked-2', JSON.stringify(times)); } catch { /* storage is off */ }
}

async function refreshChapters(entries) {
  const userId = state.user?.id;
  const times = checkedTimes();
  const due = entries.filter((e) => ['reading', 'hold', 'plan'].includes(e.status)
    && !(Date.now() - times[e.id] < RECHECK_MS));
  for (let i = 0; i < due.length; i += 5) {
    const batch = due.slice(i, i + 5);
    const answers = await askChapters(batch.map(lookupItem));
    if (state.user?.id !== userId) return;
    await Promise.all(batch.map((entry, n) => (answers[n].error ? null : applyChapter(entry, answers[n]))));
    markChecked(batch.filter((_, n) => !answers[n].error).map((e) => e.id));
    refreshView();
  }
}

async function applyChapter(entry, answer) {
  const chapter = answer.chapter ?? entry.auto_chapter ?? null;
  const id = answer.id ?? entry.mu_id ?? null;
  if ((entry.auto_chapter ?? null) === chapter && (entry.mu_id ?? null) === id) return;
  await quietSave(entry, { auto_chapter: chapter, mu_id: id });
}

// Background updates. A failed one is simply tried again on a later visit.
async function quietSave(entry, changes) {
  Object.assign(entry, changes);
  if (entry.id) await db.from(TABLE).update(changes).eq('id', entry.id).select('id');
}

// Pick up new chapter totals and finished series.
async function refreshReleases() {
  const tracked = state.entries.filter((e) => e.anilist_id);
  const userId = state.user?.id;
  try {
    for (let i = 0; i < tracked.length; i += 50) {
      const batch = tracked.slice(i, i + 50);
      const data = await anilist(
        'query ($ids: [Int]) { Page(perPage: 50) { media(id_in: $ids, type: MANGA) { id status chapters title { english romaji } synonyms countryOfOrigin startDate { year } } } }',
        { ids: batch.map((e) => e.anilist_id) });
      if (state.user?.id !== userId) return;
      for (const media of data.Page.media) {
        const entry = state.entries.find((e) => e.anilist_id === media.id);
        if (!entry) continue;
        hints.set(entry, hintFor(media));
        const total = media.chapters ?? entry.total_chapters;
        if (entry.release_status === media.status && entry.total_chapters === total) continue;
        await quietSave(entry, { release_status: media.status, total_chapters: total });
      }
    }
    // Titles that only Kitsu knows.
    const others = state.entries.filter((e) => e.kitsu_id && !e.anilist_id);
    for (let i = 0; i < others.length; i += 20) {
      const body = await kitsu({ 'filter[id]': others.slice(i, i + 20).map((e) => e.kitsu_id).join(','), 'page[limit]': 20 });
      if (state.user?.id !== userId) return;
      for (const item of body.data) {
        const entry = findOwned(null, Number(item.id));
        if (!entry) continue;
        const total = item.attributes.chapterCount || entry.total_chapters;
        const status = KITSU_STATUS[item.attributes.status] || entry.release_status;
        if (entry.release_status === status && entry.total_chapters === total) continue;
        await quietSave(entry, { release_status: status, total_chapters: total });
      }
    }
  } catch { /* Not essential. It runs again on the next visit. */ }
  if (state.user?.id !== userId) return;
  refreshView();
  refreshChapters(state.entries).catch(() => {});
}

/* ---------- database ---------- */

const config = window.TRACKER_CONFIG;
const db = window.supabase?.createClient(config.supabaseUrl, config.supabaseKey);

async function loadEntries() {
  const userId = state.user.id;
  state.loading = true;
  state.loadError = '';
  render();
  const { data, error } = await db.from(TABLE).select('*').order('last_read_at', { ascending: false });
  if (state.user?.id !== userId) return;
  state.loading = false;
  if (error) state.loadError = friendlyDbError(error);
  else state.entries = data;
  render();
  if (error) return;
  if (state.pending) {
    const picked = state.pending;
    state.pending = null;
    openEditor(findOwned(picked.anilist_id, picked.kitsu_id) || picked);
  }
  refreshReleases();
}

// Show the change straight away, then save. Saves for one title run in order.
const saveQueue = new Map();
function saveEntry(entry, changes) {
  Object.assign(entry, changes);
  if ('current_chapter' in changes) entry.last_read_at = new Date().toISOString();
  refreshView();
  const job = (saveQueue.get(entry.id) || Promise.resolve()).then(async () => {
    const { data, error } = await db.from(TABLE).update(changes).eq('id', entry.id).select('id');
    if (error || !data.length) {
      toast(error ? friendlyDbError(error) : 'That title is no longer in your list.');
      if (state.user) loadEntries();
      return false;
    }
    return true;
  });
  saveQueue.set(entry.id, job);
  return job;
}

async function insertEntries(rows) {
  const { data, error } = await db.from(TABLE).insert(rows).select();
  if (error) {
    toast(friendlyDbError(error));
    return false;
  }
  data.forEach((row) => {
    const source = rows.find((r) => r.title === row.title);
    if (hints.has(source)) hints.set(row, hints.get(source));
  });
  state.entries.unshift(...data);
  refreshChapters(data.filter((row) => !row.auto_chapter)).catch(() => {});
  return true;
}

function setChapter(entry, chapter) {
  const latest = latestOf(entry);
  const finished = entry.release_status === 'FINISHED' && entry.status !== 'completed';
  const complete = () => saveEntry(entry, { status: 'completed' });
  if (latest && chapter > latest && chapter > entry.current_chapter) {
    toast(`Chapter ${latest} is the newest one out.`, finished ? 'Mark completed' : 'Change',
      finished ? complete : () => openEditor(entry, 'latest_chapter'));
    return;
  }
  const before = { current_chapter: entry.current_chapter, status: entry.status };
  const changes = { current_chapter: chapter };
  if (entry.status === 'plan' || entry.status === 'hold') changes.status = 'reading';
  saveEntry(entry, changes);
  if (finished && latest && chapter >= latest) {
    toast(`You reached the last chapter of ${entry.title}.`, 'Mark completed', complete);
  } else {
    toast(`${entry.title}: chapter ${chapter}`, 'Undo', () => saveEntry(entry, before));
  }
}

async function addExamples(button) {
  button.disabled = true;
  try {
    const data = await anilist(
      `query { Page(perPage: 2) { media(id_in: [105398, 151512], type: MANGA) { ${MEDIA_FIELDS} } } }`);
    const rows = data.Page.media.map((media) => Object.assign(mediaToEntry(media), {
      status: 'reading',
      ...(media.id === 151512 ? { title: 'Damn Reincarnation' } : {}),
    }));
    if (await insertEntries(rows)) render();
  } catch (error) {
    toast(error.message);
  }
  button.disabled = false;
}

/* ---------- sign-in screens ---------- */

const AUTH_TEXT = {
  signin: { title: 'Welcome back', button: 'Sign in' },
  signup: { title: 'Create your account', button: 'Create account' },
  forgot: { title: 'Reset your password', button: 'Send reset email' },
  recovery: { title: 'Choose a new password', button: 'Save password' },
};

function renderAuth(message = '') {
  const mode = state.authMode;
  const text = AUTH_TEXT[mode];
  const isNew = mode === 'signup' || mode === 'recovery';
  app.innerHTML = `
    <main class="auth">
      <div class="auth-card">
        <p class="wordmark">Manhwa<b>Tracker</b></p>
        <h1>${text.title}</h1>
        ${state.pending && mode !== 'recovery' ? `<p class="sub picked">Then you can save ${esc(state.pending.title)} to your library.</p>` : ''}
        <form data-form="auth">
          ${mode === 'recovery' ? '' : `
            <label>Email
              <input name="email" type="email" autocomplete="email" required>
            </label>`}
          ${mode === 'forgot' ? '' : `
            <label>Password
              <input name="password" type="password" required ${isNew ? 'minlength="8" autocomplete="new-password"' : 'autocomplete="current-password"'}>
              ${isNew ? '<small>At least 8 characters.</small>' : ''}
            </label>`}
          <p class="form-message" role="alert">${esc(message)}</p>
          <button class="primary" type="submit">${text.button}</button>
        </form>
        <div class="auth-links">
          ${mode === 'signin' ? `
            <button type="button" data-act="auth-mode" data-mode="signup">Create an account</button>
            <button type="button" data-act="auth-mode" data-mode="forgot">Forgot password?</button>` : ''}
          ${mode === 'signup' || mode === 'forgot' ? '<button type="button" data-act="auth-mode" data-mode="signin">Back to sign in</button>' : ''}
        </div>
        ${mode === 'recovery' ? '' : '<a class="quiet browse" href="#discover">Keep browsing without an account</a>'}
      </div>
    </main>`;
}

function friendlyAuthError(error) {
  const known = {
    invalid_credentials: "That email and password don't match an account.",
    email_not_confirmed: 'Confirm your email first, using the link we sent you.',
    user_already_exists: 'That email already has an account. Sign in instead.',
    weak_password: 'Pick a stronger password.',
    same_password: 'Pick a password you have not used here before.',
    signup_disabled: 'New accounts are turned off right now.',
    over_email_send_rate_limit: 'Too many emails were sent. Wait an hour and try again.',
    over_request_rate_limit: 'Too many tries. Wait a few minutes and try again.',
    email_address_not_authorized: "This site can't send email to that address yet. Ask the owner for help.",
  };
  return known[error.code] || error.message || 'Something went wrong. Try again.';
}

async function submitAuth(form) {
  const button = form.querySelector('button[type=submit]');
  const message = form.querySelector('.form-message');
  const { email, password } = Object.fromEntries(new FormData(form));
  const here = location.origin + location.pathname;
  const mode = state.authMode;
  button.disabled = true;
  message.textContent = '';
  let result;
  if (mode === 'signin') result = await db.auth.signInWithPassword({ email, password });
  if (mode === 'signup') result = await db.auth.signUp({ email, password, options: { emailRedirectTo: here } });
  if (mode === 'forgot') result = await db.auth.resetPasswordForEmail(email, { redirectTo: here });
  if (mode === 'recovery') result = await db.auth.updateUser({ password });
  button.disabled = false;
  if (result.error) {
    message.textContent = friendlyAuthError(result.error);
  } else if (mode === 'signup' && !result.data.session) {
    message.textContent = 'Check your email for a link to confirm your account.';
  } else if (mode === 'forgot') {
    message.textContent = 'If that email has an account, a reset link is on its way.';
  } else if (mode === 'recovery') {
    state.authMode = 'signin';
    readRoute();
    toast('Password saved.');
    loadEntries();
  }
}

/* ---------- main screens ---------- */

function render() {
  if (!state.ready) return;
  if (state.view === 'signin' || state.authMode === 'recovery') return renderAuth();
  const links = Object.entries(VIEWS).map(([key, label]) =>
    `<a href="#${key}" ${state.view === key ? 'aria-current="page"' : ''}>${label}</a>`).join('');
  app.innerHTML = `
    <header class="top">
      <a class="wordmark" href="#${state.user ? 'library' : 'discover'}" aria-label="Manhwa Tracker, home">Manhwa<b>Tracker</b></a>
      <nav aria-label="Main">${links}</nav>
      ${state.user
        ? `<button type="button" class="quiet sign-out" data-act="sign-out" title="${esc(state.user.email)}">Sign out</button>`
        : '<button type="button" class="secondary sign-out" data-act="auth" data-mode="signin">Sign in</button>'}
    </header>
    <main id="view"></main>`;
  renderView();
}

function renderView() {
  const view = document.getElementById('view');
  if (!view) return;
  if (!state.user && state.view !== 'discover') {
    view.innerHTML = `
      <div class="empty">
        <h1>${state.view === 'stats' ? 'See your reading stats' : 'Make your own library'}</h1>
        <p>Create an account to save manhwa, keep track of your chapters and get the same list on every device. Browsing doesn't need one.</p>
        <div class="actions">
          <button type="button" class="primary" data-act="auth" data-mode="signup">Create an account</button>
          <button type="button" class="secondary" data-act="auth" data-mode="signin">Sign in</button>
        </div>
      </div>`;
  } else if (state.loading && !state.entries.length) {
    view.innerHTML = '<p class="boot">Loading your list…</p>';
  } else if (state.loadError) {
    view.innerHTML = `<div class="empty"><h1>Your list didn't load</h1><p>${esc(state.loadError)}</p>
      <button type="button" class="primary" data-act="reload">Try again</button></div>`;
  } else if (state.view === 'discover') renderDiscover(view);
  else if (state.view === 'stats') renderStats(view);
  else renderLibrary(view);
}

// Redraw after data changes without wiping what someone is typing.
function refreshView() {
  if (state.view === 'signin' || state.authMode === 'recovery') return;
  if (state.view === 'library' && document.getElementById('grid')) renderLibraryParts();
  else if (state.view === 'discover' && document.getElementById('results')) renderResults();
  else renderView();
}

function progressHtml(entry) {
  const latest = latestOf(entry);
  return latest
    ? `<progress max="${latest}" value="${Math.min(entry.current_chapter, latest)}" aria-label="Chapters read"></progress>`
    : '';
}

function heroHtml() {
  const entry = state.entries
    .filter((e) => e.status === 'reading')
    .sort((a, b) => b.last_read_at.localeCompare(a.last_read_at))[0];
  if (!entry) return '';
  const latest = latestOf(entry);
  const link = safeUrl(entry.reading_url);
  const cover = safeUrl(entry.cover_url, true);
  return `
    <section class="hero" aria-label="Continue reading">
      ${cover ? `<img class="hero-back" src="${esc(cover)}" alt="">` : ''}
      <button type="button" class="hero-cover" data-act="edit" data-id="${entry.id}" aria-label="Edit ${esc(entry.title)}">${coverHtml(entry.cover_url, entry.title)}</button>
      <div class="hero-info">
        <h1>${esc(entry.title)}</h1>
        <p class="hero-chapter">Chapter <b>${entry.current_chapter}</b>${latest ? ` of ${latest}` : ''}</p>
        ${progressHtml(entry)}
        <div class="actions">
          ${link
            ? `<a class="primary" href="${esc(link)}" target="_blank" rel="noopener noreferrer">Continue reading</a>`
            : `<button type="button" class="primary" data-act="edit" data-focus="reading_url" data-id="${entry.id}">Add reading link</button>`}
          <button type="button" class="secondary" data-act="plus" data-id="${entry.id}">+1 chapter</button>
        </div>
      </div>
    </section>`;
}

function visibleEntries() {
  const find = state.find.trim().toLowerCase();
  const sorters = {
    recent: (a, b) => b.last_read_at.localeCompare(a.last_read_at),
    title: (a, b) => a.title.localeCompare(b.title),
    rating: (a, b) => (b.rating || 0) - (a.rating || 0),
    unread: (a, b) => unread(b) - unread(a),
  };
  return state.entries
    .filter((e) => state.filter === 'all' || (state.filter === 'behind' ? isBehind(e) : e.status === state.filter))
    .filter((e) => !find || e.title.toLowerCase().includes(find))
    .sort(sorters[state.sort]);
}

function cardHtml(entry) {
  const latest = latestOf(entry);
  const left = unread(entry);
  const badge = isBehind(entry)
    ? `<span class="badge ${entry.release_status === 'FINISHED' ? 'soft' : ''}">${left} ${entry.release_status === 'FINISHED' ? 'left' : 'new'}</span>`
    : '';
  const link = safeUrl(entry.reading_url);
  return `
    <article class="card">
      <button type="button" class="cover" data-act="edit" data-id="${entry.id}" aria-label="Edit ${esc(entry.title)}">
        ${coverHtml(entry.cover_url, entry.title)}${badge}
      </button>
      <h3 title="${esc(entry.title)}">${esc(entry.title)}</h3>
      <div class="card-row">
        <p>Ch. <b>${entry.current_chapter}</b>${latest ? ` / ${latest}` : ''}${entry.rating ? `<span class="score">★ ${entry.rating}</span>` : ''}</p>
        ${link ? `<a class="mini" href="${esc(link)}" target="_blank" rel="noopener noreferrer" aria-label="Continue reading ${esc(entry.title)}">Read</a>` : ''}
        <button type="button" class="mini plus" data-act="plus" data-id="${entry.id}" aria-label="Add one chapter to ${esc(entry.title)}">+1</button>
      </div>
      ${progressHtml(entry)}
    </article>`;
}

function renderLibrary(view) {
  if (!state.entries.length) {
    view.innerHTML = `
      <div class="empty">
        <h1>Your shelf is empty</h1>
        <p>Search for something you're reading, or start with Solo Leveling and Damn Reincarnation as examples.</p>
        <div class="actions">
          <a class="primary" href="#discover">Find manhwa</a>
          <button type="button" class="secondary" data-act="examples">Add the examples</button>
        </div>
      </div>`;
    return;
  }
  view.innerHTML = `
    <div id="hero"></div>
    <div id="tabs" class="tabs" role="group" aria-label="Filter by status"></div>
    <div class="tools">
      <input type="search" id="find" placeholder="Find in your list" aria-label="Find in your list" value="${esc(state.find)}">
      <select id="sort" aria-label="Sort by">
        ${Object.entries({ recent: 'Recently read', title: 'Title', rating: 'Your rating', unread: 'Most unread' })
          .map(([key, label]) => `<option value="${key}" ${state.sort === key ? 'selected' : ''}>${label}</option>`).join('')}
      </select>
    </div>
    <div id="grid" class="grid"></div>`;
  renderLibraryParts();
}

function renderLibraryParts() {
  if (!state.entries.length) return renderView();
  // Redrawing replaces the pressed button, so put keyboard focus back on its twin.
  const active = document.activeElement?.closest?.('#view [data-act]');
  const key = active && { region: active.closest('#hero, #tabs, #grid')?.id, ...active.dataset };

  const count = (test) => state.entries.filter(test).length;
  const tabs = [
    ['all', 'All', state.entries.length],
    ['behind', 'Unread chapters', count(isBehind)],
    ...Object.entries(STATUSES).map(([id, label]) => [id, label, count((e) => e.status === id)]),
  ];
  document.getElementById('hero').innerHTML = heroHtml();
  document.getElementById('tabs').innerHTML = tabs.map(([id, label, total]) =>
    `<button type="button" data-act="filter" data-filter="${id}" aria-pressed="${state.filter === id}">${label} <span>${total}</span></button>`).join('');
  const shown = visibleEntries();
  document.getElementById('grid').innerHTML = shown.map(cardHtml).join('')
    || '<p class="nothing">Nothing here yet.</p>';

  if (key?.region) {
    const twin = [...document.querySelectorAll(`#${key.region} [data-act="${key.act}"]`)]
      .find((el) => el.dataset.id === key.id && el.dataset.filter === key.filter);
    twin?.focus({ preventScroll: true });
  }
}

function renderDiscover(view) {
  view.innerHTML = `
    <div class="discover-head">
      <h1>Find something to read</h1>
      <input type="search" id="query" placeholder="Search by title" aria-label="Search by title" value="${esc(state.query)}" autocomplete="off">
      ${state.user ? '<button type="button" class="quiet" data-act="manual">Can\'t find it? Add it by hand</button>' : ''}
    </div>
    <div id="spotlight"></div>
    <div class="browse-bar">
    <div id="charts" class="tabs" role="group" aria-label="Browse manhwa"></div>
    <div class="tools filters">
      <select id="theme" aria-label="Category">
        <option value="">All categories</option>
        ${Object.entries(THEMES).map(([id, label]) => `<option value="${id}" ${state.theme === id ? 'selected' : ''}>${label}</option>`).join('')}
      </select>
      <select id="release" aria-label="Release status">
        ${Object.entries({ '': 'Any status', RELEASING: 'Ongoing', FINISHED: 'Finished' })
          .map(([id, label]) => `<option value="${id}" ${state.release === id ? 'selected' : ''}>${label}</option>`).join('')}
      </select>
    </div>
    </div>
    <div id="genres" class="tabs chips" role="group" aria-label="Genre"></div>
    <div id="results"></div>
    <div id="more" aria-live="polite"></div>`;
  // Load the next page shortly before the bottom comes into view.
  scrollWatcher.disconnect();
  scrollWatcher.observe(document.getElementById('more'));
  if (state.discoverState === 'idle') loadDiscover();
  else renderResults();
}

const scrollWatcher = new IntersectionObserver((seen) => {
  if (seen.some((s) => s.isIntersecting) && state.moreState === 'idle') loadMore();
}, { rootMargin: '900px' });

function renderMore() {
  const box = document.getElementById('more');
  if (!box) return;
  const showing = state.discoverState === 'ready' && state.results.length;
  if (!showing) box.innerHTML = '';
  else if (state.moreState === 'error') box.innerHTML = `<p class="nothing">${esc(state.discoverError)}</p><button type="button" class="secondary" data-act="more">Load more</button>`;
  else if (state.hasMore) box.innerHTML = '<p class="nothing">Loading more…</p>';
  else box.innerHTML = '<p class="nothing">That\'s everything.</p>';
  // Watch again, in case the end of the list is still on screen.
  if (showing && state.hasMore && state.moreState === 'idle') {
    scrollWatcher.unobserve(box);
    scrollWatcher.observe(box);
  }
}

// "reason" replaces the small line under a recommended title.
function resultHtml(media, reason) {
  const title = titleFor(media, reason ? '' : state.query);
  const owned = findOwned(media.id, media.kitsu_id);
  return `
    <article class="card">
      <button type="button" class="cover" data-act="pick" data-media="${mediaKey(media)}" aria-label="${!state.user ? 'About' : owned ? 'Edit' : 'Add'} ${esc(title)}">
        ${coverHtml(media.coverImage?.extraLarge, title)}
        ${owned ? `<span class="badge soft">${STATUSES[owned.status]}</span>` : ''}
      </button>
      <h3 title="${esc(title)}">${esc(title)}</h3>
      <p class="sub">${reason ? esc(reason) : [ORIGIN[media.countryOfOrigin], RELEASE[media.status]].filter(Boolean).join(' · ')}</p>
    </article>`;
}

/* The revolving wheel of trending covers. */

const wheel = { items: [], at: 0, paused: matchMedia('(prefers-reduced-motion: reduce)').matches, timer: 0 };

function renderWheel() {
  const box = document.getElementById('spotlight');
  const browsing = !state.query.trim() && !state.genre && !state.theme && !state.release && state.chart === 'TRENDING_DESC';
  if (state.discoverState === 'loading') {
    // Hold its place, so the page doesn't jump when the covers arrive.
    if (!browsing) box.innerHTML = '';
    else if (!box.firstElementChild) box.innerHTML = '<div class="spotlight"></div>';
    return;
  }
  const items = browsing ? state.results.filter((m) => safeUrl(m.coverImage?.extraLarge, true)).slice(0, 10) : [];
  if (items.length < 5) {
    wheel.items = [];
    box.innerHTML = '';
    return;
  }
  // Keep turning from the same spot when the page redraws with the same titles.
  if (items.map(mediaKey).join() !== wheel.items.map(mediaKey).join()) wheel.at = 0;
  wheel.items = items;
  box.innerHTML = `
    <section class="spotlight" aria-roledescription="carousel" aria-label="Trending now">
      <div class="wheel-back" aria-hidden="true">${items.map(() => '<img alt="">').join('')}</div>
      <div class="wheel-text"></div>
      <div class="wheel-side">
        <div class="wheel">${items.map((media, n) => `
          <button type="button" class="wheel-cover" data-act="wheel-cover" data-n="${n}"><img src="${esc(safeUrl(media.coverImage.extraLarge, true))}" alt="" draggable="false"></button>`).join('')}
        </div>
        <div class="wheel-controls">
          <button type="button" data-act="wheel-step" data-by="-1" aria-label="Previous title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
          <button type="button" data-act="wheel-pause"></button>
          <button type="button" data-act="wheel-step" data-by="1" aria-label="Next title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>
        </div>
      </div>
    </section>`;
  turnWheel(0);
  showWheelPause();
}

function turnWheel(by) {
  const box = document.querySelector('.spotlight');
  const count = wheel.items.length;
  if (!count || !box?.querySelector('.wheel')) return;
  wheel.at = (wheel.at + by + count) % count;
  const media = wheel.items[wheel.at];
  box.querySelectorAll('.wheel-cover').forEach((cover, n) => {
    // Distance from the front, going whichever way round is shorter.
    let away = (n - wheel.at + count) % count;
    if (away > count / 2) away -= count;
    const hidden = Math.abs(away) > 2;
    cover.dataset.away = hidden ? (away > 0 ? 'right' : 'left') : away;
    cover.tabIndex = hidden ? -1 : 0;
    cover.setAttribute('aria-hidden', hidden);
    cover.setAttribute('aria-label', `${away ? 'Show' : 'Open'} ${titleFor(wheel.items[n])}`);
  });
  box.querySelectorAll('.wheel-back img').forEach((img, n) => {
    if (n === wheel.at && !img.src) img.src = safeUrl(media.bannerImage, true) || safeUrl(media.coverImage.extraLarge, true);
    img.classList.toggle('on', n === wheel.at);
  });
  box.querySelector('.wheel-text').innerHTML = `
    <p class="tags">#${wheel.at + 1} trending${media.genres.length ? ` · ${esc(media.genres.slice(0, 3).join(', '))}` : ''}</p>
    <h2>${esc(titleFor(media))}</h2>
    <p class="about">${esc(plainText(media.description))}</p>
    <button type="button" class="primary" data-act="pick" data-media="${mediaKey(media)}">${findOwned(media.id) ? 'Open' : 'Take a look'}</button>`;
  startWheel();
}

// Each turn waits its full time again. It holds still while someone is using it.
function startWheel() {
  clearTimeout(wheel.timer);
  if (wheel.paused) return;
  wheel.timer = setTimeout(() => {
    const box = document.querySelector('.spotlight');
    if (!box?.querySelector('.wheel')) return;
    const busy = box.matches(':hover') || box.querySelector(':focus-visible') || editor.open || document.hidden
      || box.getBoundingClientRect().bottom < 0;
    if (busy) startWheel();
    else turnWheel(1);
  }, 4500);
}

function showWheelPause() {
  const button = document.querySelector('[data-act=wheel-pause]');
  if (!button) return;
  button.setAttribute('aria-label', wheel.paused ? 'Start turning' : 'Stop turning');
  button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${wheel.paused ? 'M8 5l11 7-11 7z' : 'M9 5v14M15 5v14'}"/></svg>`;
}

// Swiping. A swipe must not also count as a tap on the cover under the finger.
let swipeFrom = null;
let swiped = false;
document.addEventListener('pointerdown', (event) => {
  swiped = false;
  swipeFrom = event.target.closest('.wheel') ? event.clientX : null;
});
document.addEventListener('pointerup', (event) => {
  if (swipeFrom === null) return;
  const moved = event.clientX - swipeFrom;
  swipeFrom = null;
  if (Math.abs(moved) < 35) return;
  swiped = true;
  turnWheel(moved < 0 ? 1 : -1);
});
document.addEventListener('pointercancel', () => { swipeFrom = null; });

function renderResults() {
  const box = document.getElementById('results');
  if (!box) return;
  renderWheel();
  document.getElementById('charts').innerHTML = state.query.trim() ? '' : Object.entries(CHARTS).map(([id, label]) =>
    `<button type="button" data-act="chart" data-chart="${id}" aria-pressed="${state.chart === id}">${label}</button>`).join('');
  document.getElementById('genres').innerHTML = ['', ...GENRES].map((genre) =>
    `<button type="button" data-act="genre" data-genre="${genre}" aria-pressed="${state.genre === genre}">${genre || 'All genres'}</button>`).join('');
  if (state.discoverState === 'loading') {
    box.innerHTML = `<div class="grid" role="status" aria-label="Loading">${'<div class="blank"></div>'.repeat(12)}</div>`;
  } else if (state.discoverState === 'error') {
    box.innerHTML = `<p class="nothing">${esc(state.discoverError)}</p><button type="button" class="secondary" data-act="retry">Try again</button>`;
  } else if (!state.results.length) {
    box.innerHTML = state.genre || state.theme || state.release
      ? '<p class="nothing">Nothing matches those filters.</p><button type="button" class="secondary" data-act="clear-filters">Clear filters</button>'
      : `<p class="nothing">No matches. Try another spelling${state.user ? ', or add it by hand' : ''}.</p>`;
  } else {
    box.innerHTML = `<div class="grid">${state.results.map((m) => resultHtml(m)).join('')}</div>`;
  }
  renderMore();
}

/* ---------- taste and recommendations ---------- */

// How much one title says about what you like. Below zero means you didn't.
function likeScore(entry) {
  if (entry.rating) return entry.rating - 5.5;
  if (entry.status === 'dropped') return -2.5;
  if (entry.status === 'plan' || !Number(entry.current_chapter)) return 0;
  return { completed: 2.5, reading: 2, hold: 0.5 }[entry.status];
}

function genreTaste() {
  const taste = {};
  for (const entry of state.entries) {
    const score = likeScore(entry);
    for (const genre of entry.genres) if (score) taste[genre] = (taste[genre] || 0) + score;
  }
  return Object.entries(taste).filter(([, score]) => score > 0).sort((a, b) => b[1] - a[1]);
}

let recsFor = '';
async function loadRecs(again) {
  const liked = state.entries.filter((e) => likeScore(e) > 0).sort((a, b) => likeScore(b) - likeScore(a));
  const basis = JSON.stringify(liked.map((e) => [e.anilist_id, e.title, likeScore(e)]));
  if (!again && basis === recsFor) return;
  recsFor = basis;
  if (!liked.length) { state.recs = []; state.recsState = 'ready'; return; }
  state.recsState = 'loading';
  const taste = genreTaste();
  const strongest = taste[0]?.[1] || 1;
  const fit = (media) => (media.genres || []).reduce((sum, g) => sum + (taste.find(([name]) => name === g)?.[1] || 0) / strongest, 0);
  const usable = (media) => media && media.countryOfOrigin === 'KR' && media.format !== 'NOVEL' && !media.isAdult && media.type === 'MANGA';
  const found = new Map();
  try {
    // What other readers suggest for the titles you liked most.
    const seeds = liked.filter((e) => e.anilist_id).slice(0, 8);
    if (seeds.length) {
      const data = await anilist(
        `query ($ids: [Int]) { Page(perPage: 8) { media(id_in: $ids, type: MANGA) { id recommendations(sort: RATING_DESC, perPage: 10) {
          nodes { rating mediaRecommendation { type format isAdult ${MEDIA_FIELDS} } } } } } }`,
        { ids: seeds.map((e) => e.anilist_id) });
      for (const source of data.Page.media) {
        const seed = seeds.find((e) => e.anilist_id === source.id);
        for (const { rating, mediaRecommendation: media } of source.recommendations.nodes) {
          if (!usable(media) || rating <= 0) continue;
          const points = likeScore(seed) * Math.log2(1 + rating);
          const old = found.get(media.id) || { media, score: fit(media) * 4, best: 0 };
          old.score += points;
          if (points > old.best) Object.assign(old, { best: points, reason: `Because you read ${seed.title}` });
          found.set(media.id, old);
        }
      }
    }
    // Top up with well-rated titles in your favourite genres.
    const genres = taste.map(([name]) => name).filter((name) => GENRES.includes(name)).slice(0, 2);
    if (genres.length && found.size < 24) {
      const data = await anilist(
        `query ($genres: [String]) { Page(perPage: 40) { media(genre_in: $genres, sort: SCORE_DESC, popularity_greater: 5000, type: MANGA,
          format_not: NOVEL, countryOfOrigin: KR, isAdult: false) { ${MEDIA_FIELDS} } } }`,
        { genres });
      for (const media of data.Page.media) {
        if (found.has(media.id)) continue;
        const genre = genres.find((name) => media.genres.includes(name));
        found.set(media.id, { media, score: fit(media), reason: `Because you like ${genre}` });
      }
    }
    if (basis !== recsFor) return;
    state.recs = [...found.values()].sort((a, b) => b.score - a.score);
    state.recsState = 'ready';
  } catch {
    if (basis !== recsFor) return;
    state.recsState = 'error';
  }
  if (state.view === 'stats') refreshView();
}

function tasteHtml() {
  const [favourite, second] = genreTaste().map(([name]) => name);
  if (!favourite) return '<p class="sub">Read or rate a few titles and your favourite genre shows up here.</p>';
  const mine = state.entries.filter((e) => e.status !== 'plan' && e.genres.includes(favourite));
  const chapters = Math.floor(mine.reduce((sum, e) => sum + Number(e.current_chapter), 0));
  const rated = mine.filter((e) => e.rating);
  const average = rated.length ? ` You rate them ${(rated.reduce((sum, e) => sum + e.rating, 0) / rated.length).toFixed(1)} on average.` : '';
  return `<p class="taste">Your favourite genre is <b>${esc(favourite)}</b>${second ? `, then ${esc(second)}` : ''}.</p>
    <p class="sub">${chapters.toLocaleString()} chapters across ${mine.length} ${esc(favourite)} ${mine.length === 1 ? 'title' : 'titles'}.${average}</p>`;
}

function recsHtml() {
  if (state.recsState === 'error') return '<p class="nothing">Recommendations didn\'t load.</p><button type="button" class="secondary" data-act="retry-recs">Try again</button>';
  if (state.recsState !== 'ready') return `<div class="grid" role="status" aria-label="Loading">${'<div class="blank"></div>'.repeat(6)}</div>`;
  const fresh = state.recs.filter(({ media }) => !findOwned(media.id)).slice(0, 12);
  return fresh.length
    ? `<div class="grid">${fresh.map(({ media, reason }) => resultHtml(media, reason)).join('')}</div>`
    : '<p class="nothing">Read or rate a few titles to get recommendations.</p>';
}

/* ---------- taking your list elsewhere ---------- */

function download(name, type, text) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

// Kept in state, because the page can redraw while the file is being made.
function setExportNote(text) {
  state.exportNote = text;
  const note = document.getElementById('export-note');
  if (note) note.textContent = text;
}

const today = () => new Date().toLocaleDateString('en-CA');

async function malIds() {
  const ids = new Map();
  const known = state.entries.filter((e) => e.anilist_id);
  for (let i = 0; i < known.length; i += 50) {
    const data = await anilist('query ($ids: [Int]) { Page(perPage: 50) { media(id_in: $ids, type: MANGA) { id idMal } } }',
      { ids: known.slice(i, i + 50).map((e) => e.anilist_id) });
    for (const media of data.Page.media) if (media.idMal) ids.set(findOwned(media.id)?.id, media.idMal);
  }
  const others = state.entries.filter((e) => e.kitsu_id && !e.anilist_id);
  for (let i = 0; i < others.length; i += 20) {
    const body = await kitsu({ 'filter[id]': others.slice(i, i + 20).map((e) => e.kitsu_id).join(','), 'page[limit]': 20, include: 'mappings' });
    const maps = new Map((body.included || []).map((m) => [m.id, m.attributes]));
    for (const item of body.data) {
      const mal = (item.relationships?.mappings?.data || []).map((ref) => maps.get(ref.id)).find((m) => m?.externalSite === 'myanimelist/manga');
      if (mal) ids.set(findOwned(null, Number(item.id))?.id, Number(mal.externalId));
    }
  }
  return ids;
}

// MyAnimeList's own list format. AniList can read it too. Notes are left out because
// both sites may show them publicly.
function malXml(rows) {
  const names = { reading: 'Reading', completed: 'Completed', plan: 'Plan to Read', hold: 'On-Hold', dropped: 'Dropped' };
  const text = (value) => `<![CDATA[${String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replaceAll(']]>', ']]]]><![CDATA[>')}]]>`;
  return `<?xml version="1.0" encoding="UTF-8" ?>
<myanimelist>
  <myinfo>
    <user_export_type>2</user_export_type>
    <user_total_manga>${rows.length}</user_total_manga>
  </myinfo>
${rows.map(({ entry, mal }) => `  <manga>
    <manga_mangadb_id>${mal}</manga_mangadb_id>
    <manga_title>${text(entry.title)}</manga_title>
    <manga_volumes>0</manga_volumes>
    <manga_chapters>${entry.total_chapters || 0}</manga_chapters>
    <my_id>0</my_id>
    <my_read_volumes>0</my_read_volumes>
    <my_read_chapters>${Math.floor(entry.current_chapter)}</my_read_chapters>
    <my_start_date>0000-00-00</my_start_date>
    <my_finish_date>0000-00-00</my_finish_date>
    <my_score>${entry.rating || 0}</my_score>
    <my_status>${names[entry.status]}</my_status>
    <my_times_read>0</my_times_read>
    <my_tags></my_tags>
    <update_on_import>1</update_on_import>
  </manga>`).join('\n')}
</myanimelist>
`;
}

async function exportMal(button) {
  button.disabled = true;
  setExportNote('Making your file…');
  try {
    const ids = await malIds();
    const rows = state.entries.filter((e) => ids.has(e.id)).map((entry) => ({ entry, mal: ids.get(entry.id) }));
    const missing = state.entries.filter((e) => !ids.has(e.id)).map((e) => e.title);
    if (rows.length) download(`manhwa-list-${today()}.xml`, 'application/xml', malXml(rows));
    setExportNote(`${rows.length ? `Downloaded ${rows.length} of ${state.entries.length} titles.` : 'None of your titles are on MyAnimeList.'}${
      missing.length && rows.length ? ` Not on MyAnimeList, so left out: ${missing.join(', ')}.` : ''}`);
  } catch {
    setExportNote("Couldn't make the file. Check your connection and try again.");
  }
  button.disabled = false;
}

function exportCsv() {
  // A leading apostrophe stops spreadsheets from running text as a formula.
  const cell = (value) => {
    const text = String(value ?? '');
    return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
  };
  const rows = [['Title', 'Status', 'Chapter', 'Newest chapter', 'Rating', 'Genres', 'Reading link', 'Notes', 'Last read'],
    ...[...state.entries].sort((a, b) => a.title.localeCompare(b.title)).map((e) => [
      e.title, STATUSES[e.status], e.current_chapter, latestOf(e), e.rating, e.genres.join(', '), e.reading_url, e.notes, e.last_read_at.slice(0, 10)])];
  download(`manhwa-list-${today()}.csv`, 'text/csv', `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`);
  setExportNote(`Downloaded ${state.entries.length} titles.`);
}

function renderStats(view) {
  const list = state.entries;
  if (!list.length) {
    view.innerHTML = `<div class="empty"><h1>No stats yet</h1><p>Add a few titles and your reading stats show up here.</p>
      <a class="primary" href="#discover">Find manhwa</a></div>`;
    return;
  }
  loadRecs();
  const chapters = list.reduce((sum, e) => sum + Number(e.current_chapter), 0);
  const rated = list.filter((e) => e.rating);
  const average = rated.length ? (rated.reduce((sum, e) => sum + e.rating, 0) / rated.length).toFixed(1) : '–';
  const genres = {};
  // Titles you only plan to read don't count towards your taste yet.
  list.filter((e) => e.status !== 'plan').forEach((e) => e.genres.forEach((g) => { genres[g] = (genres[g] || 0) + 1; }));
  const topGenres = Object.entries(genres).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const bars = (rows) => {
    const max = Math.max(1, ...rows.map((r) => r[1]));
    return `<ul class="bars">${rows.map(([label, value]) =>
      `<li><span>${esc(label)}</span><progress max="${max}" value="${value}" aria-hidden="true"></progress><b>${value}</b></li>`).join('')}</ul>`;
  };
  const best = [...rated].sort((a, b) => b.rating - a.rating).slice(0, 5);
  view.innerHTML = `
    <section class="total">
      <h1><b>${Math.floor(chapters).toLocaleString()}</b> chapters read</h1>
      <p>${list.length} ${list.length === 1 ? 'title' : 'titles'}, ${list.filter((e) => e.status === 'completed').length} completed, average rating ${average}</p>
    </section>
    <div class="stat-columns">
      <section><h2>By status</h2>${bars(Object.entries(STATUSES).map(([id, label]) => [label, list.filter((e) => e.status === id).length]))}</section>
      <section><h2>Top genres</h2>${topGenres.length ? bars(topGenres) : '<p class="sub">Start reading something to see your genres.</p>'}</section>
      <section><h2>Your favourites</h2>${best.length
        ? `<ol class="best">${best.map((e) => `<li><button type="button" data-act="edit" data-id="${e.id}"><span>${esc(e.title)}</span><b>★ ${e.rating}</b></button></li>`).join('')}</ol>`
        : '<p class="sub">Rate a title to see it here.</p>'}</section>
    </div>
    <section class="for-you">
      <h2>Picked for you</h2>
      ${tasteHtml()}
      ${recsHtml()}
    </section>
    <section class="export">
      <h2>Take your list with you</h2>
      <p class="sub">For another site, download the list file, then upload it on
        <a href="https://myanimelist.net/import.php" target="_blank" rel="noopener noreferrer">MyAnimeList's import page</a> (choose "MyAnimeList Import") or
        <a href="https://anilist.co/settings/import" target="_blank" rel="noopener noreferrer">AniList's import page</a>. It updates titles already on your list there.
        The spreadsheet is a copy to keep.</p>
      <div class="actions">
        <button type="button" class="primary" data-act="export-mal">Download list file</button>
        <button type="button" class="secondary" data-act="export-csv">Download spreadsheet</button>
      </div>
      <p class="hint" id="export-note" role="status">${esc(state.exportNote)}</p>
    </section>`;
}

/* ---------- add and edit window ---------- */

// The line about the newest chapter in the open window.
function showChapterNote(entry, phase) {
  const note = document.getElementById('chapter-note');
  if (!note || state.draft !== entry) return;
  const newest = latestOf({ ...entry, latest_chapter: null });
  if (newest && entry.release_status === 'FINISHED' && newest === num(entry.total_chapters)) {
    note.innerHTML = `Finished, with <b>${newest}</b> chapters.`;
  } else if (newest && entry.mu_id) {
    note.innerHTML = `Newest chapter: <b>${newest}</b>, from <a href="${seriesLink(entry.mu_id)}" target="_blank" rel="noopener noreferrer">MangaUpdates</a>.${state.user ? ' Only type a number if this one is wrong.' : ''}`;
  } else if (phase === 'looking') {
    note.textContent = 'Finding the newest chapter…';
  } else {
    note.textContent = `The newest chapter isn't listed anywhere we check.${state.user ? ' You can leave it blank.' : ''}`;
  }
  const field = editor.querySelector('[name=latest_chapter]');
  if (field) field.placeholder = latestOf({ ...entry, latest_chapter: null }) ?? 'Automatic';
}

async function fillChapter(entry) {
  if (!entry.title) return;
  showChapterNote(entry, 'looking');
  try {
    const answer = await lookUpChapter(entry);
    await applyChapter(entry, answer);
    if (entry.id) refreshView();
  } catch { /* The note below covers it. */ }
  showChapterNote(entry, 'done');
}

function openEditor(entry, focus) {
  state.draft = entry;
  const isNew = !entry.id;
  const manual = !entry.anilist_id && !entry.kitsu_id;
  const options = (items, selected) => items.map(([value, label]) =>
    `<option value="${value}" ${String(selected ?? '') === String(value) ? 'selected' : ''}>${label}</option>`).join('');
  const head = `
      <div class="editor-head">
        <div class="editor-cover">${coverHtml(entry.cover_url, entry.title || 'No cover')}</div>
        <div>
          <h2 id="editor-title">${esc(entry.title || 'Add by hand')}</h2>
          <p class="sub">${esc([RELEASE[entry.release_status], entry.total_chapters ? `${entry.total_chapters} chapters` : '', ...entry.genres.slice(0, 4)].filter(Boolean).join(' · '))}</p>
          ${entry.description ? `<p class="description" tabindex="0">${esc(entry.description)}</p>` : ''}
        </div>
        <button type="button" class="close" data-act="close" aria-label="Close">×</button>
      </div>`;
  if (!state.user) {
    // Guests can read about a title. Saving it needs an account.
    editor.innerHTML = `
      <div class="preview">${head}
        <p class="hint chapter-note" id="chapter-note" role="status"></p>
        <div class="actions">
          <button type="button" class="primary" data-act="save-pick" data-mode="signup">Sign up to save this</button>
          <button type="button" class="secondary" data-act="save-pick" data-mode="signin">I have an account</button>
        </div>
      </div>`;
    if (!editor.open) editor.showModal();
    editor.scrollTop = 0;
    fillChapter(entry);
    return;
  }
  editor.innerHTML = `
    <form data-form="entry">${head}
      <div class="fields">
        <label class="wide">Title<input name="title" required maxlength="300" value="${esc(entry.title)}"></label>
        <label>Status<select name="status">${options(Object.entries(STATUSES), entry.status)}</select></label>
        <label>Your rating<select name="rating">${options([['', 'Not rated'], ...Array.from({ length: 10 }, (_, i) => [10 - i, `${10 - i} / 10`])], entry.rating)}</select></label>
        <label>Chapter you're on<input name="current_chapter" type="number" inputmode="decimal" min="0" max="99999" step="0.1" value="${esc(entry.current_chapter)}"></label>
        <label>Newest chapter out<input name="latest_chapter" type="number" inputmode="decimal" min="0" max="99999" step="0.1" value="${esc(entry.latest_chapter)}" placeholder="${esc(latestOf({ ...entry, latest_chapter: null }) ?? 'Automatic')}"></label>
        <p class="hint wide" id="chapter-note" role="status"></p>
        <label class="wide">Reading link<input name="reading_url" type="url" placeholder="https://" value="${esc(entry.reading_url)}"></label>
        ${manual ? `
          <label class="wide">Cover image link<input name="cover_url" type="url" placeholder="https://" value="${esc(entry.cover_url)}"></label>
          <label class="wide">Genres<input name="genres" placeholder="Action, Fantasy" value="${esc(entry.genres.join(', '))}"></label>` : ''}
        <label class="wide">Notes<textarea name="notes" rows="3" maxlength="5000">${esc(entry.notes)}</textarea></label>
      </div>
      <p class="form-message" role="alert"></p>
      <div class="editor-foot">
        ${isNew ? '' : '<button type="button" class="danger" data-act="remove">Remove</button>'}
        <button type="submit" class="primary">${isNew ? 'Add to list' : 'Save'}</button>
      </div>
    </form>`;
  if (!editor.open) editor.showModal();
  editor.scrollTop = 0;
  const field = focus || (entry.title ? 'status' : 'title');
  editor.querySelector(`[name="${field}"]`)?.focus();
  fillChapter(entry);
}

async function submitEntry(form) {
  const entry = state.draft;
  const values = Object.fromEntries(new FormData(form));
  const message = form.querySelector('.form-message');
  const changes = {
    title: values.title.trim(),
    status: values.status,
    rating: num(values.rating),
    current_chapter: num(values.current_chapter) ?? 0,
    latest_chapter: num(values.latest_chapter),
    reading_url: safeUrl(values.reading_url) || null,
    notes: values.notes.trim() || null,
  };
  if (!changes.title) return void (message.textContent = 'Add a title.');
  if (values.reading_url && !changes.reading_url) return void (message.textContent = 'The reading link must start with http:// or https://');
  if ('cover_url' in values) {
    changes.cover_url = safeUrl(values.cover_url, true) || null;
    if (values.cover_url && !changes.cover_url) return void (message.textContent = 'The cover link must start with https://');
    changes.genres = values.genres.split(',').map((g) => g.trim()).filter(Boolean);
  }
  const button = form.querySelector('button[type=submit]');
  const known = () => latestOf({ ...entry, latest_chapter: changes.latest_chapter });
  if (!known() && changes.current_chapter > 0) {
    // Give the chapter lookup a moment, so the check below has a number to use.
    button.disabled = true;
    await Promise.race([
      lookUpChapter({ ...entry, title: changes.title }).then((answer) => applyChapter(entry, answer)).catch(() => {}),
      new Promise((done) => setTimeout(done, 5000)),
    ]);
    button.disabled = false;
    if (state.draft !== entry || !editor.open) return;
  }
  const newest = known();
  const moved = changes.current_chapter !== Number(entry.current_chapter) || changes.latest_chapter !== num(entry.latest_chapter);
  if (newest && changes.current_chapter > newest && (moved || !entry.id)) {
    message.textContent = `Chapter ${newest} is the newest one out, so you can't be on ${changes.current_chapter}. If more are out, put the right number in "Newest chapter out".`;
    return;
  }
  // Marking a finished series completed fills in the last chapter.
  if (changes.status === 'completed' && entry.status !== 'completed' && entry.release_status === 'FINISHED' && newest
      && changes.current_chapter === Number(entry.current_chapter)) {
    changes.current_chapter = newest;
  }
  if (entry.id) {
    if (changes.current_chapter === Number(entry.current_chapter)) delete changes.current_chapter;
    editor.close();
    saveEntry(entry, changes);
    return;
  }
  button.disabled = true;
  const row = { ...entry, ...changes };
  if (hints.has(entry)) hints.set(row, hints.get(entry));
  if (await insertEntries([row])) {
    editor.close();
    toast(`${changes.title} added.`);
    refreshView();
  }
  button.disabled = false;
}

async function removeEntry(button) {
  if (!button.dataset.sure) {
    button.dataset.sure = '1';
    button.textContent = 'Remove for good?';
    return;
  }
  const entry = state.draft;
  button.disabled = true;
  const { error } = await db.from(TABLE).delete().eq('id', entry.id);
  button.disabled = false;
  if (error) return toast(friendlyDbError(error));
  state.entries = state.entries.filter((e) => e.id !== entry.id);
  editor.close();
  toast(`${entry.title} removed.`);
  refreshView();
}

/* ---------- events ---------- */

function openAuth(mode) {
  state.authMode = mode;
  location.hash = 'signin';
}

const actions = {
  auth: (el) => { state.pending = null; openAuth(el.dataset.mode); },
  'save-pick': (el) => { state.pending = state.draft; editor.close(); openAuth(el.dataset.mode); },
  'auth-mode': (el) => { state.authMode = el.dataset.mode; renderAuth(); },
  'sign-out': async () => {
    const { error } = await db.auth.signOut({ scope: 'local' });
    if (error) toast("Couldn't sign out. Try again.");
  },
  reload: () => loadEntries(),
  examples: (el) => addExamples(el),
  filter: (el) => { state.filter = el.dataset.filter; renderLibraryParts(); },
  plus: (el) => {
    const entry = state.entries.find((e) => e.id === el.dataset.id);
    if (entry) setChapter(entry, Math.floor(Number(entry.current_chapter)) + 1);
  },
  edit: (el) => {
    const entry = state.entries.find((e) => e.id === el.dataset.id);
    if (entry) openEditor(entry, el.dataset.focus);
  },
  chart: (el) => { state.chart = el.dataset.chart; loadDiscover(); },
  retry: () => loadDiscover(),
  'wheel-step': (el) => turnWheel(Number(el.dataset.by)),
  'wheel-pause': () => { wheel.paused = !wheel.paused; showWheelPause(); startWheel(); },
  'wheel-cover': (el) => {
    if (swiped) return;
    const media = wheel.items[el.dataset.n];
    if (Number(el.dataset.n) !== wheel.at) turnWheel(Number(el.dataset.away));
    else openEditor(findOwned(media.id, media.kitsu_id) || mediaToEntry(media, ''));
  },
  'retry-recs': () => { loadRecs(true); renderView(); },
  'export-mal': (el) => exportMal(el),
  'export-csv': () => exportCsv(),
  more: () => { state.moreState = 'idle'; loadMore(); },
  genre: (el) => {
    state.genre = state.genre === el.dataset.genre ? '' : el.dataset.genre;
    loadDiscover();
    document.querySelector(`#genres [data-genre="${state.genre}"]`)?.focus({ preventScroll: true });
  },
  'clear-filters': () => {
    Object.assign(state, { genre: '', theme: '', release: '' });
    renderView();
    loadDiscover();
  },
  manual: () => openEditor({
    title: '', cover_url: null, genres: [], current_chapter: 0, status: 'reading',
    latest_chapter: null, rating: null, notes: null, reading_url: null,
  }),
  pick: (el) => {
    const fromStats = state.view === 'stats';
    const media = (fromStats ? state.recs.map((r) => r.media) : state.results).find((m) => mediaKey(m) === el.dataset.media);
    if (media) openEditor(findOwned(media.id, media.kitsu_id) || mediaToEntry(media, fromStats ? '' : state.query));
  },
  close: () => editor.close(),
  remove: (el) => removeEntry(el),
};

document.addEventListener('click', (event) => {
  if (event.target === editor) return editor.close();
  const el = event.target.closest('[data-act]');
  if (el) actions[el.dataset.act]?.(el);
});

document.addEventListener('submit', (event) => {
  event.preventDefault();
  if (event.target.dataset.form === 'auth') submitAuth(event.target);
  if (event.target.dataset.form === 'entry') submitEntry(event.target);
});

let searchTimer;
document.addEventListener('input', (event) => {
  if (event.target.id === 'find') { state.find = event.target.value; renderLibraryParts(); }
  if (event.target.id === 'query') {
    state.query = event.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadDiscover, 450);
  }
});

document.addEventListener('change', (event) => {
  if (event.target.id === 'sort') { state.sort = event.target.value; renderLibraryParts(); }
  if (event.target.id === 'theme' || event.target.id === 'release') { state[event.target.id] = event.target.value; loadDiscover(); }
});

function readRoute() {
  const name = location.hash.slice(1);
  if (VIEWS[name]) state.view = name;
  else if (name === 'signin' && !state.user) state.view = 'signin';
  else state.view = state.user ? 'library' : 'discover';
}

window.addEventListener('hashchange', () => {
  readRoute();
  if (editor.open) editor.close();
  if (state.view !== 'signin') state.pending = null;
  render();
  window.scrollTo(0, 0);
});

/* ---------- start ---------- */

if (!db) {
  app.innerHTML = '<p class="boot">Part of the site was blocked from loading. Check your connection or ad blocker, then reload.</p>';
} else {
  const linkError = new URLSearchParams(location.hash.slice(1)).get('error_description');
  db.auth.onAuthStateChange((event, session) => {
    // Supabase must finish this callback before it can be called again.
    setTimeout(() => {
      if (event === 'PASSWORD_RECOVERY') state.authMode = 'recovery';
      const user = session?.user || null;
      const changed = user?.id !== state.user?.id;
      state.user = user;
      state.ready = true;
      if (!user) {
        if (state.authMode === 'recovery') state.authMode = 'signin';
        state.entries = [];
        state.recs = [];
        state.exportNote = '';
        state.recsState = 'idle';
        recsFor = '';
        state.find = '';
        state.filter = 'all';
        saveQueue.clear();
        if (editor.open) editor.close();
        if (event === 'INITIAL_SESSION') {
          readRoute();
          if (linkError) { state.view = 'signin'; renderAuth(linkError); } else render();
        } else if (changed) {
          history.replaceState(null, '', '#discover');
          readRoute();
          render();
        }
      } else if (state.authMode === 'recovery') {
        renderAuth();
      } else if (changed) {
        state.authMode = 'signin';
        if (location.hash === '#signin') history.replaceState(null, '', '#library');
        readRoute();
        loadEntries();
      }
    }, 0);
  });
}
