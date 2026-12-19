// Meditations web app prototype: list, save for offline, play.
const AUDIO_CACHE = 'audio-v1';
const PLAY_SVG = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>';
const PAUSE_SVG = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/></svg>';

const $ = (id) => document.getElementById(id);
const audio = $('audio');
let tracks = [];
const saved = new Set();
const busy = new Set();
let current = null;      // track id loaded in the player
let currentUrl = null;   // object URL of a saved track, to free later

const fmt = (s) => {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
};
const absUrl = (src) => new URL(src, location.href).href;

// ---------- startup ----------
init();

async function init() {
  if ('serviceWorker' in navigator) {
    try { await navigator.serviceWorker.register('sw.js'); } catch (e) { console.warn('SW', e); }
  }
  try {
    tracks = await (await fetch('tracks.json')).json();
  } catch (e) {
    $('list').innerHTML = '<li class="card">לא הצלחנו לטעון את רשימת המדיטציות.</li>';
    return;
  }
  if ('caches' in window) {
    const cache = await caches.open(AUDIO_CACHE);
    for (const t of tracks) if (await cache.match(absUrl(t.src))) saved.add(t.id);
  }
  render();
  updateStatus();
  updateStorage();
  setupInstall();
  setupPlayer();
  window.addEventListener('online', () => { updateStatus(); render(); });
  window.addEventListener('offline', () => { updateStatus(); render(); });
}

// ---------- list ----------
function render() {
  const online = navigator.onLine;
  $('list').innerHTML = '';
  for (const t of tracks) {
    const isSaved = saved.has(t.id);
    const canPlay = isSaved || online;
    const playingThis = current === t.id && !audio.paused;
    const li = document.createElement('li');
    li.className = 'card' + (current === t.id ? ' playing' : '') + (canPlay ? '' : ' unavailable');
    li.innerHTML = `
      <button class="card-play" aria-label="${playingThis ? 'השהיה' : 'הפעלה'}: ${t.title}" ${canPlay ? '' : 'disabled'}>${playingThis ? PAUSE_SVG : PLAY_SVG}</button>
      <h2>${t.title}</h2>
      <p class="sub">${t.subtitle}</p>
      <div class="card-actions">
        <span class="meta">${fmt(t.duration)} דק׳${canPlay ? '' : ' · זמין רק עם חיבור'}</span>
        ${actionHtml(t, isSaved, online)}
      </div>`;
    li.querySelector('.card-play').addEventListener('click', () => togglePlay(t));
    const save = li.querySelector('[data-act="save"]');
    if (save) save.addEventListener('click', () => saveTrack(t, li));
    const del = li.querySelector('[data-act="delete"]');
    if (del) del.addEventListener('click', () => deleteTrack(t));
    $('list').appendChild(li);
  }
}

function actionHtml(t, isSaved, online) {
  if (busy.has(t.id)) return '<div class="progress" aria-label="שומר"><span></span></div>';
  if (isSaved) return '<span class="saved">✓ שמורה בטלפון</span><button class="btn btn-quiet" data-act="delete">הסרה</button>';
  return `<button class="btn" data-act="save" ${online ? '' : 'disabled'}>שמירה להאזנה בלי חיבור</button>`;
}

// ---------- save / delete ----------
async function saveTrack(t, li) {
  if (!('caches' in window)) { alert('הדפדפן הזה לא תומך בשמירה בלי חיבור.'); return; }
  busy.add(t.id);
  render();
  try {
    const res = await fetch(t.src, { cache: 'no-store' });
    if (!res.ok) throw new Error(res.status);
    const total = Number(res.headers.get('content-length')) || 0;
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      const bar = document.querySelectorAll('.card')[tracks.indexOf(t)]?.querySelector('.progress > span');
      if (bar && total) bar.style.width = `${Math.round((got / total) * 100)}%`;
    }
    // Some servers label .m4a files oddly (e.g. audio/mp4a-latm); store a type every browser knows.
    const served = res.headers.get('content-type') || '';
    const type = /\.m4a$/i.test(t.src) || !served.startsWith('audio/') ? 'audio/mp4' : served;
    const blob = new Blob(chunks, { type });
    const cache = await caches.open(AUDIO_CACHE);
    await cache.put(absUrl(t.src), new Response(blob, { headers: { 'Content-Type': type, 'Content-Length': String(blob.size) } }));
    saved.add(t.id);
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch (e) {
    alert('השמירה לא הצליחה. כדאי לבדוק את החיבור ולנסות שוב.');
  } finally {
    busy.delete(t.id);
    render();
    updateStorage();
  }
}

async function deleteTrack(t) {
  const cache = await caches.open(AUDIO_CACHE);
  await cache.delete(absUrl(t.src));
  saved.delete(t.id);
  if (current === t.id && !navigator.onLine) stop();
  render();
  updateStorage();
}

// ---------- playback ----------
async function togglePlay(t) {
  if (current === t.id) {
    audio.paused ? audio.play() : audio.pause();
    return;
  }
  await load(t);
  audio.play().catch(() => {});
}

async function load(t) {
  if (currentUrl) { URL.revokeObjectURL(currentUrl); currentUrl = null; }
  current = t.id;
  let src = t.src;
  let source = 'מהאינטרנט';
  if (saved.has(t.id)) {
    // Play straight from the phone's storage: works with no connection at all.
    const cached = await (await caches.open(AUDIO_CACHE)).match(absUrl(t.src));
    if (cached) {
      currentUrl = URL.createObjectURL(await cached.blob());
      src = currentUrl;
      source = 'מהטלפון, בלי חיבור';
    }
  }
  audio.src = src;
  $('nowTitle').textContent = t.title;
  $('nowSource').textContent = source;
  $('player').hidden = false;
  $('dur').textContent = fmt(t.duration);
  setMediaSession(t);
  render();
}

function stop() {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  current = null;
  $('player').hidden = true;
}

function setupPlayer() {
  $('play').addEventListener('click', () => (audio.paused ? audio.play() : audio.pause()));
  $('back').addEventListener('click', () => { audio.currentTime = Math.max(0, audio.currentTime - 15); });
  $('fwd').addEventListener('click', () => { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 15); });
  $('seek').addEventListener('input', (e) => {
    if (audio.duration) audio.currentTime = (Number(e.target.value) / 100) * audio.duration;
  });
  audio.addEventListener('timeupdate', () => {
    $('cur').textContent = fmt(audio.currentTime);
    if (audio.duration) $('seek').value = (audio.currentTime / audio.duration) * 100;
  });
  audio.addEventListener('loadedmetadata', () => { $('dur').textContent = fmt(audio.duration); });
  const sync = () => {
    // SVG elements have no .hidden property, so toggle the attribute itself.
    $('icPlay').toggleAttribute('hidden', !audio.paused);
    $('icPause').toggleAttribute('hidden', audio.paused);
    $('play').setAttribute('aria-label', audio.paused ? 'הפעלה' : 'השהיה');
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
    render();
  };
  audio.addEventListener('play', sync);
  audio.addEventListener('pause', sync);
  audio.addEventListener('ended', sync);
}

function setMediaSession(t) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: t.title,
    artist: 'ד״ר חן רפסון הראל',
    album: 'מדיטציות',
    artwork: [
      { src: absUrl('icons/icon-192.png'), sizes: '192x192', type: 'image/png' },
      { src: absUrl('icons/icon-512.png'), sizes: '512x512', type: 'image/png' },
    ],
  });
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', () => audio.play());
  ms.setActionHandler('pause', () => audio.pause());
  ms.setActionHandler('seekbackward', () => { audio.currentTime = Math.max(0, audio.currentTime - 15); });
  ms.setActionHandler('seekforward', () => { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 15); });
}

// ---------- status, storage, install ----------
function updateStatus() {
  const el = $('status');
  if (navigator.onLine) {
    el.textContent = '';
    el.classList.remove('offline');
  } else {
    el.textContent = 'אין חיבור לאינטרנט. המדיטציות ששמרת זמינות להאזנה.';
    el.classList.add('offline');
  }
}

async function updateStorage() {
  if (!navigator.storage || !navigator.storage.estimate) return;
  const { usage } = await navigator.storage.estimate();
  const mb = (usage || 0) / (1024 * 1024);
  $('storage').textContent = saved.size
    ? `שמורות בטלפון: ${saved.size} מדיטציות (${mb < 1 ? 'פחות מ־1' : mb.toFixed(1)} מ״ב).`
    : '';
}

function setupInstall() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (standalone) return;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios) {
    $('installText').textContent = 'כדי שזה יעבוד כמו אפליקציה: ב־Safari לוחצים על כפתור השיתוף ובוחרים "הוספה למסך הבית".';
    $('install').hidden = false;
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    $('installText').textContent = 'אפשר להתקין את המדיטציות במסך הבית ולפתוח אותן כמו אפליקציה.';
    $('installBtn').hidden = false;
    $('install').hidden = false;
    $('installBtn').onclick = async () => {
      e.prompt();
      await e.userChoice;
      $('install').hidden = true;
    };
  });
}
