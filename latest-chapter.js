// Supabase Edge Function "latest-chapter".
// Finds the newest chapter number for a few titles on MangaUpdates.
// It is public because guests can use it, so it only accepts small, fixed lookups.

const API = 'https://api.mangaupdates.com/v1/series';
const USER_AGENT = 'ManhwaTracker/1.0 (+https://xenosof.github.io/Manhwa-Tracker/)';
const ORIGINS = ['https://xenosof.github.io', 'http://localhost:8123'];
const TYPES = { KR: ['Manhwa'], JP: ['Manga'], CN: ['Manhua'], TW: ['Manhua'] };
const KEEP_MS = 6 * 60 * 60 * 1000;

const cache = new Map();
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// Space out requests, as MangaUpdates asks.
let line = Promise.resolve();
function askMangaUpdates(path, search) {
  const job = line.then(async () => {
    const response = await fetch(API + path, {
      method: search ? 'POST' : 'GET',
      headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/json' },
      body: search ? JSON.stringify(search) : undefined,
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`MangaUpdates answered ${response.status}`);
    return response.json();
  });
  line = job.catch(() => {}).then(() => wait(600));
  return job;
}

// "Overgeared (Team Argo)" and "Overgeared" count as the same name.
const simple = (name) => (String(name).replace(/\([^)]*\)/g, ' ').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(' ');

async function findSeries({ titles, year, origin }) {
  const names = new Set(titles.map(simple).filter(Boolean));
  const types = TYPES[origin] || ['Manhwa', 'Manga', 'Manhua'];
  for (const title of titles.slice(0, 2)) {
    const { results = [] } = await askMangaUpdates('/search', { search: title, perpage: 10 });
    const matches = results
      .filter(({ record, hit_title }) => types.includes(record.type)
        && (names.has(simple(record.title)) || names.has(simple(hit_title))))
      .map(({ record }) => ({ id: record.series_id, gap: year && record.year ? Math.abs(parseInt(record.year, 10) - year) : 0 }))
      .filter((match) => match.gap <= 2)
      .sort((a, b) => a.gap - b.gap);
    if (matches.length) return matches[0].id;
  }
  return null;
}

// The status text says how many chapters exist, such as "342 Chapters (Ongoing)" or
// "S2: 55 Chapters (51-105)". The other number can lag behind it.
function countIn(status) {
  const text = String(status || '').replaceAll('\\', '').replaceAll('*', '');
  const total = text.split(/\bS\d/)[0].match(/(\d{1,4})\s+Chapters/i);
  const ends = [...text.matchAll(/\(\s*\d{1,4}\s*[-~–]\s*(\d{1,4})\s*\)/g)].map((m) => Number(m[1]));
  return Math.max(0, total ? Number(total[1]) : 0, ...ends);
}

async function lookUp(item) {
  const key = item.id ? String(item.id) : JSON.stringify([item.titles, item.year, item.origin]);
  const saved = cache.get(key);
  if (saved && Date.now() - saved.at < KEEP_MS) return saved.answer;
  try {
    const id = item.id || await findSeries(item);
    const series = id ? await askMangaUpdates(`/${id}`) : null;
    const newest = Math.max(Number(series?.latest_chapter) || 0, countIn(series?.status));
    const answer = { id, chapter: newest || null };
    if (cache.size > 2000) cache.clear();
    cache.set(key, { at: Date.now(), answer });
    return answer;
  } catch (error) {
    console.error(error.message);
    return { error: true };
  }
}

function clean(item) {
  const id = Number(item?.id);
  const year = Number(item?.year);
  const titles = (Array.isArray(item?.titles) ? item.titles : [])
    .filter((title) => typeof title === 'string' && title.trim()).slice(0, 8).map((title) => title.trim().slice(0, 200));
  return {
    id: Number.isSafeInteger(id) && id > 0 ? id : null,
    year: year > 1900 && year < 2200 ? year : null,
    origin: TYPES[item?.origin] ? item.origin : null,
    titles,
  };
}

Deno.serve(async (request) => {
  const origin = request.headers.get('Origin');
  const headers = {
    'Access-Control-Allow-Origin': ORIGINS.includes(origin) ? origin : ORIGINS[0],
    'Access-Control-Allow-Headers': 'content-type, apikey',
    'Access-Control-Allow-Methods': 'POST',
    'Content-Type': 'application/json',
    Vary: 'Origin',
  };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  const refuse = (status) => new Response('{"error":true}', { status, headers });
  if (request.method !== 'POST') return refuse(405);
  const text = await request.text();
  if (text.length > 20000) return refuse(413);
  let items;
  try { items = JSON.parse(text).items; } catch { return refuse(400); }
  if (!Array.isArray(items) || !items.length || items.length > 5) return refuse(400);
  const wanted = items.map(clean);
  if (wanted.some((item) => !item.id && !item.titles.length)) return refuse(400);
  const answers = [];
  for (const item of wanted) answers.push(await lookUp(item));
  return new Response(JSON.stringify({ answers }), { headers });
});
