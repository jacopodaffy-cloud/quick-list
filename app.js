'use strict';

/* ============================================================
   QuickList — lists, by color
   Vanilla, local-first, zero dependencies, installable PWA.

   Architecture (each section maps to a "component"):
     1. Utils
     2. Color system          → <ColorPicker>, hue identity
     3. Store                 → state + CRUD, persistence
     4. Router / Views        → <Home>, <ListDetail>
     5. Components (markup)    → <ListCard>, <ItemRow>, <EmptyState>
     6. Interactions          → <Find/Sort/Filter>, <DragReorder>,
                                <SwipeDelete>, <SmartAdd/Paste>, <Quantity>,
                                <AutoTidy>, <Voice>, <Share>, <Copy>,
                                <Sheet>, <Toast>
     7. Init
   ============================================================ */

/* ====================== 0. Version & Force Update ====================== */
// Keep in lockstep with versionCode in .github/workflows/android.yml — bump BOTH
// every release (see PRD "Bump every release"), or installed apps stop noticing
// new versions.
const APP_VERSION_CODE = 71;

// The public home of the web app — used for the update wall and for share links
// (inside the APK location.origin is https://localhost, never usable in a link).
const APP_URL = 'https://jacopodaffy-cloud.github.io/quick-list/';
const PLAY_URL = 'https://play.google.com/store/apps/details?id=app.quicklist.twa';

// Running inside the Capacitor APK rather than a browser tab.
const IS_NATIVE = !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function'
  && window.Capacitor.isNativePlatform());

// Inside the APK a relative fetch would read the version.json BUNDLED at build
// time (frozen forever) — the check must always ask the live site. On the web
// the relative URL is the live site already.
const VERSION_URL = IS_NATIVE ? APP_URL + 'version.json' : 'version.json';

async function checkForceUpdate() {
  try {
    const res = await fetch(VERSION_URL + '?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    // version.json comes from the network: trust nothing. Only a real
    // play.google.com URL may replace the built-in one (it ends up in an href),
    // and version codes must be actual numbers.
    const url = (typeof data.playStoreUrl === 'string' && /^https:\/\/play\.google\.com\//.test(data.playStoreUrl)) ? data.playStoreUrl : PLAY_URL;
    const minCode = Number.isInteger(data.minVersionCode) ? data.minVersionCode : 0;
    // Below the supported floor: block until updated (old versions have broken
    // login/sync and must not keep running).
    if (minCode && APP_VERSION_CODE < minCode) { showUpdateWall(url); return; }
    // Still supported but a newer build exists on the Play Store: show the
    // Play-style "update available" prompt. Strictly gated — it can only ever
    // appear when latestVersionCode really is ahead of this build.
    const latest = Number.isInteger(data.latestVersionCode) ? data.latestVersionCode : 0;
    if (latest && APP_VERSION_CODE < latest) maybeUpdateNudge(url, latest);
  } catch (e) { /* offline — don't block the user */ }
}

/* Soft update prompt (native app only — in the browser the service worker
   refreshes the app by itself, and "update on Play Store" would be nonsense).
   Re-shown at most once a day per pending version so it informs, not nags.
   Note: version.json is bumped when the release is uploaded, so right after a
   release the Play listing can lag a little behind the prompt. */
const UPDATE_SEEN_KEY = 'quicklist.updSeen';
function maybeUpdateNudge(url, latest) {
  const native = window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform();
  if (!native) return;
  let seen = null; try { seen = JSON.parse(localStorage.getItem(UPDATE_SEEN_KEY)); } catch (e) { }
  if (seen && seen.code === latest && Date.now() - seen.t < 20 * 3600 * 1000) return;
  try { localStorage.setItem(UPDATE_SEEN_KEY, JSON.stringify({ code: latest, t: Date.now() })); } catch (e) { }
  openUpdateSheet(url);
}
function openUpdateSheet(url) {
  openSheet(`
    <div class="upd-hero">🚀</div>
    <h2 class="sheet-title" style="text-align:center">Update available</h2>
    <p class="sheet-sub" style="text-align:center">A new version of QuickList is on the Play Store — update to get the latest features and fixes.</p>
    <a class="btn btn-c btn-block" id="upd-link" target="_blank" rel="noopener" style="--c:#21A971;--on:#fff">Update on Play Store</a>
    <button class="btn btn-ghost btn-block" style="margin-top:8px" data-auth="close">Later</button>
  `);
  // The (already validated) URL goes through setAttribute — never interpolated.
  const a = document.getElementById('upd-link'); if (a) a.setAttribute('href', url);
}

function showUpdateWall(url) {
  const wall = document.createElement('div');
  wall.id = 'update-wall';
  // Static markup only; the (already validated) URL goes through setAttribute
  // so no remote string is ever interpolated into HTML.
  wall.innerHTML = `
    <div class="update-box">
      <div class="update-logo">Quick<span>list</span></div>
      <div class="update-icon">🚀</div>
      <h2 class="update-title">Update required</h2>
      <p class="update-msg">This version of QuickList is no longer supported. Update to keep your lists in sync.</p>
      <a class="btn update-btn" target="_blank" rel="noopener">Update on Play Store</a>
    </div>
  `;
  wall.querySelector('.update-btn').setAttribute('href', url);
  document.body.appendChild(wall);
}

/* ====================== 1. Utils ====================== */
const $ = s => document.querySelector(s);
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const buzz = (p = 8) => { try { if (settings && settings.haptics === false) return; navigator.vibrate && navigator.vibrate(p); } catch (e) { } };
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const norm = s => String(s).trim().toLowerCase();
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* ---- input sanitisation: trim, strip control chars, cap length ---- */
const MAX = { title: 80, item: 200, items: 500, lists: 500, user: 40, email: 120, pw: 200, img: 900000, members: 50 };
// Firebase auth uids: opaque, alphanumeric-ish, 128 chars max. Validated on the
// way in because members[] arrives from OTHER people's clients.
const cleanUid = u => (typeof u === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(u)) ? u : null;
// Anchored to the full string: the base64 charset can't contain "<>'& so a
// crafted value from a shared-list peer can't break out of the src attribute.
const isImgData = s => typeof s === 'string' && /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(s) && s.length <= MAX.img;
const cleanText = (s, max) => String(s == null ? '' : s).replace(new RegExp('[\\u0000-\\u001F\\u007F]','g'), '').replace(/\s+/g, ' ').trim().slice(0, max || 200);

function showFatal(err) {
  if (showFatal._done) return; showFatal._done = true;
  const msg = (err && (err.message || String(err))) || 'Unknown error';
  document.body.innerHTML =
    `<div style="max-width:520px;margin:0 auto;padding:60px 24px;font-family:system-ui,sans-serif;color:#14161B">
      <div style="background:#fff;border-radius:22px;padding:24px;box-shadow:0 8px 24px rgba(0,0,0,.08)">
        <div style="font-size:34px">⚡</div>
        <h2 style="margin:8px 0;font-size:20px">Something went wrong</h2>
        <p style="font-size:13px;color:#5A6072;word-break:break-word">${esc(msg)}</p>
        <div style="margin-top:16px;display:flex;gap:8px">
          <button id="fatal-reload" style="background:#14161B;color:#fff;border:0;border-radius:999px;padding:12px 20px;font-weight:700;cursor:pointer">Reload</button>
          <button id="fatal-reset" style="background:#EEF0F4;border:0;border-radius:999px;padding:12px 20px;font-weight:700;cursor:pointer">Reset data</button>
        </div>
      </div>
    </div>`;
  const r = document.getElementById('fatal-reload'), x = document.getElementById('fatal-reset');
  if (r) r.addEventListener('click', () => location.reload());
  if (x) x.addEventListener('click', () => { try { localStorage.removeItem('quicklist.v1'); } catch (e) { } location.reload(); });
}
window.addEventListener('error', e => showFatal(e.error || e.message));

/* icons */
const ic = p => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const I = {
  plus: ic('<path d="M12 5v14M5 12h14"/>'),
  back: ic('<path d="m15 19-7-7 7-7"/>'),
  chev: ic('<path d="m9 18 6-6-6-6"/>'),
  tag: ic('<path d="M20.6 13.4 12 22l-9-9V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z"/><circle cx="7.5" cy="7.5" r="1.4" fill="currentColor" stroke="none"/>'),
  dots: ic('<circle cx="5" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.7" fill="currentColor" stroke="none"/>'),
  grip: ic('<circle cx="9" cy="6" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.4" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.4" fill="currentColor" stroke="none"/>'),
  tick: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="tk" d="m5 12.5 5 5L19 6"/></svg>',
  mic: ic('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/>'),
  send: ic('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  search: ic('<circle cx="11" cy="11" r="7"/><path d="m21 21-4-4"/>'),
  x: ic('<path d="M18 6 6 18M6 6l12 12"/>'),
  sliders: ic('<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2.4" fill="var(--surface)"/><circle cx="15" cy="12" r="2.4" fill="var(--surface)"/><circle cx="8" cy="18" r="2.4" fill="var(--surface)"/>'),
  pin: ic('<path d="M12 17v5"/><path d="M9 3h6l1 7 2.5 2.5H5.5L8 10z"/>'),
  unpin: ic('<path d="M12 17v5"/><path d="M9 3h6l1 7 2.5 2.5H5.5L8 10z"/><path d="m3 3 18 18"/>'),
  copy: ic('<rect x="9" y="9" width="12" height="12" rx="3"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
  whatsapp: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.5 14.4c-.3-.15-1.77-.87-2.04-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.51l-.57-.01c-.2 0-.52.07-.8.37-.27.3-1.04 1.02-1.04 2.48 0 1.46 1.07 2.88 1.22 3.08.15.2 2.1 3.2 5.08 4.49.71.3 1.26.49 1.69.63.71.22 1.36.19 1.87.12.57-.09 1.77-.72 2.02-1.42.25-.7.25-1.3.17-1.42-.07-.13-.27-.2-.57-.35zM12 2a10 10 0 0 0-8.6 15.07L2 22l5.05-1.32A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.18-1.14l-.3-.18-3 .78.8-2.92-.2-.3A8.2 8.2 0 1 1 12 20.2z"/></svg>',
  trash: ic('<path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M10 11v6M14 11v6"/>'),
  duplicate: ic('<rect x="8" y="8" width="13" height="13" rx="3"/><path d="M4 16a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2"/>'),
  palette: ic('<path d="M12 22a10 10 0 1 1 0-20 8.5 8.5 0 0 1 0 17h-1.5a1.5 1.5 0 0 0-1 2.6A1.9 1.9 0 0 1 12 22Z"/><circle cx="7.5" cy="10.5" r="1" fill="currentColor"/><circle cx="12" cy="7.5" r="1" fill="currentColor"/><circle cx="16.5" cy="10.5" r="1" fill="currentColor"/>'),
  broom: ic('<path d="M19.4 4.6 14 10M9 21l-5-5 5.5-5.5a2 2 0 0 1 2.8 0l2.2 2.2a2 2 0 0 1 0 2.8L9 21ZM4 16l-2 5 5-2"/>'),
  sink: ic('<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>'),
  spark: ic('<path d="M12 2l1.6 5L19 8.5l-4.4 3.2L16 17l-4-3-4 3 1.4-5.3L5 8.5 10.4 7Z"/>'),
  person: ic('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'),
  cloudOn: ic('<path d="M7 18a4 4 0 0 1 0-8 5 5 0 0 1 9.6-1.4A3.5 3.5 0 0 1 18 18H7z"/><path d="m9.5 13.5 1.8 1.8 3.5-3.5"/>'),
  device: ic('<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/>'),
  refresh: ic('<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v5h-5"/>'),
  signout: ic('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>'),
  shield: ic('<path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6l-7-3Z"/><path d="m9 12 2 2 4-4"/>'),
  /* Settings — a clean filled cog ("rotella") with a punched-out centre hole
     (fill-rule evenodd), so the circle is unmistakably part of the gear. Solid
     fill reads crisply at any size/density and in light & dark. */
  gear: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="M19.43 12.98c.04-.32.07-.64.07-.98s-.03-.66-.07-.98l2.11-1.65c.19-.15.24-.42.12-.64l-2-3.46a.5.5 0 0 0-.61-.22l-2.49 1c-.52-.4-1.08-.73-1.69-.98l-.38-2.65A.488.488 0 0 0 14 2h-4c-.25 0-.46.18-.49.42l-.38 2.65c-.61.25-1.17.59-1.69.98l-2.49-1a.5.5 0 0 0-.61.22l-2 3.46c-.13.22-.07.49.12.64l2.11 1.65c-.04.32-.07.65-.07.98s.03.66.07.98l-2.11 1.65c-.19.15-.24.42-.12.64l2 3.46c.12.22.39.3.61.22l2.49-1c.52.4 1.08.73 1.69.98l.38 2.65c.03.24.24.42.49.42h4c.25 0 .46-.18.49-.42l.38-2.65c.61-.25 1.17-.59 1.69-.98l2.49 1c.23.09.49 0 .61-.22l2-3.46c.12-.22.07-.49-.12-.64l-2.11-1.65ZM12 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Z"/></svg>',
  trophy: ic('<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0Z"/><path d="M7 5H4v2a3 3 0 0 0 3 3M17 5h3v2a3 3 0 0 1-3 3"/>'),
  medal: ic('<circle cx="12" cy="15" r="6"/><path d="m9 9-3-6M15 9l3-6M9.5 3h5"/><path d="m12 12 .9 1.9 2.1.3-1.5 1.5.4 2.1-1.9-1-1.9 1 .4-2.1L9 14.2l2.1-.3Z" fill="currentColor" stroke="none"/>'),
  award: ic('<circle cx="12" cy="9" r="6"/><path d="m8.5 14-1.5 7 5-3 5 3-1.5-7"/>'),
  sun: ic('<circle cx="12" cy="12" r="4.5"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5"/>'),
  moon: ic('<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z"/>'),
  monitor: ic('<rect x="3" y="4" width="18" height="13" rx="2.5"/><path d="M8 21h8M12 17v4"/>'),
  check: ic('<path d="m20 6-11 11-5-5"/>'),
  users: ic('<circle cx="9" cy="8" r="3.2"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 5.2a3.2 3.2 0 0 1 0 6.1"/><path d="M21.5 20a6.5 6.5 0 0 0-4.5-6.2"/>'),
  link: ic('<path d="M9 15l6-6"/><path d="M11 6.5l1.2-1.2a3.5 3.5 0 0 1 5 5L16 11.5"/><path d="M13 17.5l-1.2 1.2a3.5 3.5 0 0 1-5-5L8 12.5"/>'),
  camera: ic('<path d="M3 8.5A2 2 0 0 1 5 6.5h1.5l1-1.8a1.5 1.5 0 0 1 1.3-.7h4.4a1.5 1.5 0 0 1 1.3.7l1 1.8H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><circle cx="12" cy="13" r="3.3"/>'),
  image: ic('<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m4 18 5-5 4 4 3-3 4 4"/>'),
  // Priority — a swallowtail pennant on a full-height staff. Centred on the 24
  // grid and drawn open (the staff IS the banner's left edge), like `pin`.
  flag: ic('<path d="M6 21V4"/><path d="M6 4h11l-2.6 4.35L17 12.7H6"/>'),
  // Due date — rounded card, header rule, two posts clear of the corner radius,
  // plus a marked day. The filled dot uses the same currentColor/no-stroke
  // treatment as `dots` and `grip`, and reads as "a date" not "a calendar".
  cal: ic('<rect x="3" y="5" width="18" height="16" rx="4"/><path d="M3 10h18"/><path d="M8 3v4M16 3v4"/><circle cx="8.5" cy="14.6" r="1.15" fill="currentColor" stroke="none"/>'),
  bell: ic('<path d="M6 9a6 6 0 1 1 12 0c0 5 2 6 2 6H4s2-1 2-6"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/>'),
  box: ic('<path d="M3 8l2-4h14l2 4"/><rect x="3" y="8" width="18" height="12" rx="2"/><path d="M10 12h4"/>'),
  restore: ic('<path d="M3 12a9 9 0 1 0 2.64-6.36"/><path d="M3 3v5h5"/><path d="M12 8v4l3 2"/>'),
  eye: ic('<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>'),
  eyeOff: ic('<path d="M10.6 6.1A9.9 9.9 0 0 1 12 6c6.4 0 10 6 10 6a18 18 0 0 1-3.1 3.8M6.6 6.7A18 18 0 0 0 2 12s3.6 6 10 6a9.7 9.7 0 0 0 4.2-.9"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="m3 3 18 18"/>'),
  // Reset-link confirmation — an envelope with the flap drawn as a chevron so it
  // reads as "sent" at 40px, matching the outline weight of the rest of the set.
  mailSent: ic('<rect x="2.5" y="5" width="19" height="14" rx="3"/><path d="m3.5 7.5 7.3 5.2a2 2 0 0 0 2.4 0l7.3-5.2"/>'),
  warn: ic('<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5"/><circle cx="12" cy="16.3" r="1.05" fill="currentColor" stroke="none"/>'),
};
const GOOGLE_G = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#4285F4" d="M22.5 12.2c0-.68-.06-1.36-.18-2.02H12v3.83h5.9a5.05 5.05 0 0 1-2.19 3.31v2.74h3.54c2.07-1.91 3.25-4.72 3.25-7.86z"/><path fill="#34A853" d="M12 23c2.94 0 5.42-.97 7.23-2.64l-3.54-2.74c-.98.66-2.24 1.05-3.69 1.05-2.84 0-5.25-1.92-6.11-4.5H2.23v2.83A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.89 14.17a6.6 6.6 0 0 1 0-4.34V7H2.23a11 11 0 0 0 0 9.99l3.66-2.82z"/><path fill="#EA4335" d="M12 4.75c1.6 0 3.04.55 4.18 1.62l3.13-3.13C17.42 1.46 14.94.5 12 .5A11 11 0 0 0 2.23 7l3.66 2.83C6.75 6.67 9.16 4.75 12 4.75z"/></svg>';

/* ====================== Settings & theme ======================
   Settings are device-level (not per-account): theme, haptics, and
   whether you appear on the global ranking. Theme is also bootstrapped
   in theme.js before first paint so there's no flash. */
const SETTINGS_KEY = 'quicklist.settings';
const DEFAULT_SETTINGS = { theme: 'system', haptics: true, leaderboard: true, lang: '', seenTour: false };
let settings = loadSettings();
function loadSettings() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch (e) { s = {}; }
  const out = { ...DEFAULT_SETTINGS, ...(s && typeof s === 'object' ? s : {}) };
  if (!['system', 'light', 'dark'].includes(out.theme)) out.theme = 'system';
  out.haptics = out.haptics !== false;
  out.leaderboard = out.leaderboard !== false;
  // `lang` is owned by i18n.js but must live on this object too: saveSettings()
  // rewrites the whole record, so omitting it here would wipe the user's
  // language every time any other setting changed.
  out.lang = typeof out.lang === 'string' ? out.lang : '';
  out.seenTour = !!out.seenTour;
  return out;
}
function saveSettings() { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) { } }
const prefersDark = () => !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
const effectiveDark = () => settings.theme === 'dark' || (settings.theme === 'system' && prefersDark());
function applyTheme() {
  const root = document.documentElement;
  if (settings.theme === 'light' || settings.theme === 'dark') root.setAttribute('data-theme', settings.theme);
  else root.removeAttribute('data-theme');
  const dark = effectiveDark();
  const tc = document.getElementById('tc');
  if (tc) tc.setAttribute('content', dark ? '#0D0E12' : '#F5F6F8');
  // The meta tag above only styles the BROWSER's UI. In the installed app the
  // native status bar must be driven directly, or it sits on top of the app as
  // a grey slab (Capacitor's default). Colours mirror the meta; style LIGHT =
  // dark icons on a light bar, DARK = light icons on a dark bar.
  try {
    const SB = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.StatusBar;
    if (SB) {
      SB.setOverlaysWebView({ overlay: false }).catch(() => { });
      SB.setBackgroundColor({ color: dark ? '#0D0E12' : '#F5F6F8' }).catch(() => { });
      SB.setStyle({ style: dark ? 'DARK' : 'LIGHT' }).catch(() => { });
    }
  } catch (e) { /* web, or plugin missing from an old build */ }
}
function setTheme(t) { if (['system', 'light', 'dark'].includes(t)) { settings.theme = t; saveSettings(); applyTheme(); } }

/* ====================== 2. Color system ====================== */
const PALETTE = [
  { id: 'coral', hex: '#F2555A' }, { id: 'tangerine', hex: '#F2883E' }, { id: 'amber', hex: '#E8A917' },
  { id: 'lime', hex: '#86B93A' }, { id: 'emerald', hex: '#21A971' }, { id: 'teal', hex: '#15A8A0' },
  { id: 'sky', hex: '#2E97E8' }, { id: 'indigo', hex: '#5A63E0' }, { id: 'violet', hex: '#9457D6' }, { id: 'pink', hex: '#E25CA6' },
];
function hexRgb(h) { const n = parseInt(h.slice(1), 16); return { r: n >> 16 & 255, g: n >> 8 & 255, b: n & 255 }; }
function luminance(h) {
  const { r, g, b } = hexRgb(h);
  const f = c => { c /= 255; return c <= .03928 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4); };
  return .2126 * f(r) + .7152 * f(g) + .0722 * f(b);
}
const onColor = h => luminance(h) > .42 ? '#171717' : '#FFFFFF';
function applyHue(el, hex) { el.style.setProperty('--c', hex); el.style.setProperty('--on', onColor(hex)); }
const colorIndex = hex => { const i = PALETTE.findIndex(p => p.hex === hex); return i < 0 ? 99 : i; };

/* ====================== 3. Store ====================== */
const KEY = 'quicklist.v1';              // guest (no account) data
const SESSION_KEY = 'quicklist.session';
const ACCOUNTS_KEY = 'quicklist.accounts'; // device-local accounts (PBKDF2-hashed)
let state;            // assigned in init() (avoids TDZ on mkList/mkItem)
let homeQuery = '';   // runtime search text
let session = null;   // { uid, email, username, provider } | null  (set in init)

const dataKeyFor = uid => 'quicklist.data.' + uid;
const activeKey = () => session ? dataKeyFor(session.uid) : KEY;

const newStats = () => ({ created: 0, completed: 0, checked: 0, streak: 0, bestStreak: 0, streakDay: '', since: Date.now() });
function blank() { return { v: 1, lists: [], trash: [], nextColor: 0, sort: 'recent', filterColor: null, stats: newStats(), updatedAt: Date.now() }; }
const TRASH_DAYS = 30, TRASH_MAX = 50;    // restorable window ("Recently deleted")
// Deletion markers must outlive the restorable window: a stale copy of a list
// (old cloud doc, another device that was offline, an adopted guest copy) can
// show up long after the 30 days, and the ONLY thing standing between it and a
// silent resurrection is the tombstone. So expired/purged records degrade to a
// bare {id, deletedAt, purged} marker instead of vanishing.
const TOMB_DAYS = 180, TOMB_MAX = 300;    // tombstone (delete-marker) window
const trashFresh = t => Number.isFinite(t.deletedAt) && Date.now() - t.deletedAt < TRASH_DAYS * 864e5;
const tombFresh = t => Number.isFinite(t.deletedAt) && Date.now() - t.deletedAt < TOMB_DAYS * 864e5;
const validColor = c => (PALETTE.some(p => p.hex === c) ? c : PALETTE[0].hex);
const cleanId = id => (typeof id === 'string' && /^[\w-]{1,40}$/.test(id)) ? id : uid();
function normStats(st) {
  st = (st && typeof st === 'object') ? st : {};
  const n = v => (Number.isFinite(v) && v >= 0) ? Math.min(Math.floor(v), 1e7) : 0;
  return {
    created: n(st.created), completed: n(st.completed), checked: n(st.checked),
    streak: n(st.streak),
    bestStreak: Math.max(n(st.bestStreak), n(st.streak)),   // best can never trail current
    streakDay: (typeof st.streakDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(st.streakDay)) ? st.streakDay : '',
    since: Number.isFinite(st.since) ? st.since : Date.now(),
  };
}
/* Deep sanitiser — every state that enters the app (storage, cloud pull,
   shared link, merge) passes through here: malformed dropped, oversized clamped. */
function normList(l) {
  return {
    id: cleanId(l.id),
    title: cleanText(l.title, MAX.title),
    color: validColor(l.color),
    pinned: !!l.pinned,
    tidy: !!l.tidy,
    archived: !!l.archived,
    budget: normPrice(l.budget),
    currency: normCcy(l.currency),
    code: (typeof l.code === 'string' && /^[A-Z0-9]{4,10}$/.test(l.code)) ? l.code : null,
    shared: !!(l.shared && typeof l.code === 'string' && /^[A-Z0-9]{4,10}$/.test(l.code)),
    // ---- collaboration metadata (only meaningful once a list is shared) ----
    // ownerId: the auth uid that created the share; the only one who may change
    // permissions or revoke the share. members: everyone who has joined, so the
    // roster is visible and the rules can be enforced server-side. perms: what
    // NON-owners may do — 'edit' (default, unchanged behaviour) or 'view'.
    ownerId: cleanUid(l.ownerId),
    members: Array.isArray(l.members)
      ? [...new Set(l.members.map(cleanUid).filter(Boolean))].slice(0, MAX.members)
      : [],
    perms: l.perms === 'view' ? 'view' : 'edit',
    createdAt: Number.isFinite(l.createdAt) ? l.createdAt : Date.now(),
    updatedAt: Number.isFinite(l.updatedAt) ? l.updatedAt : Date.now(),
    items: l.items.slice(0, MAX.items)
      .filter(i => i && typeof i === 'object')
      .map(i => ({
        id: cleanId(i.id),
        text: cleanText(i.text, MAX.item),
        done: !!i.done,
        qty: (Number.isFinite(i.qty) && i.qty > 1) ? Math.min(999, Math.floor(i.qty)) : null,
        img: isImgData(i.img) ? i.img : null,
        bg: (typeof i.bg === 'string' && /^#[0-9A-Fa-f]{6}$/.test(i.bg)) ? i.bg : null,
        pri: [1, 2, 3, 4].includes(i.pri) ? i.pri : null,
        due: (Number.isFinite(i.due) && i.due > 0) ? Math.floor(i.due) : null,
        rem: !!(i.rem && i.due),
        price: normPrice(i.price),
      }))
      .filter(i => i.text.length > 0 || i.img),   // keep image-only items
  };
}
function normalize(s) {
  if (!s || typeof s !== 'object' || !Array.isArray(s.lists)) return null;
  const out = {
    v: 1,
    sort: ['recent', 'name', 'progress', 'color'].includes(s.sort) ? s.sort : 'recent',
    filterColor: PALETTE.some(p => p.hex === s.filterColor) ? s.filterColor : null,
    nextColor: Number.isFinite(s.nextColor) ? Math.max(0, Math.floor(s.nextColor)) : 0,
    stats: normStats(s.stats),
    updatedAt: Number.isFinite(s.updatedAt) ? s.updatedAt : Date.now(),
    lists: s.lists.slice(0, MAX.lists)
      .filter(l => l && typeof l === 'object' && Array.isArray(l.items))
      .map(normList),
    // Recently deleted: full lists stay restorable for 30 days, then the
    // record degrades to a bare tombstone (contents gone, deletion marker
    // kept) so stale copies elsewhere can never resurrect the list.
    trash: (Array.isArray(s.trash) ? s.trash : [])
      .filter(t => t && typeof t === 'object' && Array.isArray(t.items) && tombFresh(t))
      .sort((x, y) => (y.deletedAt || 0) - (x.deletedAt || 0))
      .slice(0, TOMB_MAX)
      .map((t, i) => {
        const rec = { ...normList(t), deletedAt: Math.floor(t.deletedAt) };
        if (t.purged || !trashFresh(t) || i >= TRASH_MAX) { rec.items = []; rec.purged = true; }
        return rec;
      }),
  };
  return out;
}
const readData = key => { try { return normalize(JSON.parse(localStorage.getItem(key))); } catch (e) { return null; } };
const writeData = (key, s) => { try { localStorage.setItem(key, JSON.stringify(s)); } catch (e) { } };

function load() {
  const s = readData(activeKey());
  if (s) return s;
  if (session) return blank();            // accounts start empty
  // A brand-new user arriving through a shared ?join= link must start EMPTY.
  // The demo seed ("Weekend groceries", the trip list, "Weekend ideas") looks
  // exactly like the sender's own lists — so people who joined one shared list
  // believed the sender had shared ALL of their lists.
  try { if (cleanCode(new URLSearchParams(location.search).get('join'))) return blank(); } catch (e) { }
  return seed();                          // normal first open: guest gets the demo
}
function save() {
  state.updatedAt = Date.now();
  writeData(activeKey(), state);
  schedulePush();                          // account cloud push (no-op unless signed into cloud)
  for (const l of state.lists) if (l.shared && l.code) schedulePushShared(l);   // collaborative lists
  scheduleRemindersSoon();                 // keep scheduled notifications in step with the data
}

const isBgHex = s => typeof s === 'string' && /^#[0-9A-Fa-f]{6}$/.test(s);
const mkItem = (text, done = false, qty = null, img = null, bg = null) => ({ id: uid(), text: cleanText(text, MAX.item), done: !!done, qty: qty && qty > 1 ? Math.min(999, Math.floor(qty)) : null, img: isImgData(img) ? img : null, bg: isBgHex(bg) ? bg : null, pri: null, due: null, rem: false, price: null });
function mkList(color) {
  return { id: uid(), title: '', color: color || nextColor(), items: [], pinned: false, tidy: false, budget: null, currency: null, createdAt: Date.now(), updatedAt: Date.now() };
}
function nextColor() { const c = PALETTE[state.nextColor % PALETTE.length].hex; state.nextColor++; return c; }
const getList = id => state.lists.find(l => l.id === id);
const touch = l => { l.updatedAt = Date.now(); };
function tidySort(l) { if (!l.tidy) return; const u = l.items.filter(i => !i.done), d = l.items.filter(i => i.done); l.items = [...u, ...d]; }

/* CRUD */
function createList() {
  if (state.lists.length >= MAX.lists) { toast(tr('You have reached the list limit')); return state.lists[0]; }
  const l = mkList(); state.lists.unshift(l); bumpStat('created'); save(); checkBadges(); return l;
}
function deleteList(id) {
  const i = state.lists.findIndex(l => l.id === id); if (i < 0) return;
  const [removed] = state.lists.splice(i, 1);
  // Safety net: deleted lists rest in "Recently deleted" for 30 days before
  // they're really gone — Undo on the toast is instant, the trash is the slow lane.
  if (removed.code) unsubscribeShared(removed.code);
  if (!state.trash) state.trash = [];
  state.trash.unshift({ ...removed, deletedAt: Date.now() });
  state.trash = state.trash.slice(0, TOMB_MAX);   // normalize() degrades the tail to tombstones
  // A delete is the one write that MUST reach the cloud immediately: the usual
  // 1.2s debounce dies silently if the user signs out or closes the app right
  // after, and the stale cloud copy then resurrects the list on the next
  // sign-in (the "deleted lists come back" bug).
  save(); cloudPushNow();
  if (view.name === 'detail' && view.id === id) showHome(false); else renderHome();
  toast(tr('List deleted'), tr('Undo'), () => {
    const t = state.trash.findIndex(x => x.id === id);
    if (t >= 0) state.trash.splice(t, 1);
    state.lists.splice(Math.min(i, state.lists.length), 0, removed);
    if (removed.shared && removed.code) subscribeShared(removed);
    save(); cloudPushNow(); rerender();
  });
}
function archiveList(id) {
  const l = getList(id); if (!l) return;
  l.archived = true; touch(l); save();
  if (view.name === 'detail' && view.id === id) showHome(false); else rerender();
  toast(tr('List archived'), tr('Undo'), () => { l.archived = false; touch(l); save(); rerender(); });
}
function unarchiveList(id) {
  const l = getList(id); if (!l) return;
  l.archived = false; touch(l); save(); rerender();
  toast(tr('Back on your home screen'));
}
function restoreTrash(id) {
  const t = (state.trash || []).findIndex(x => x.id === id); if (t < 0) return;
  if (state.trash[t].purged) return;               // bare tombstone — nothing left to restore
  const [rec] = state.trash.splice(t, 1);
  const { deletedAt, purged, ...list } = rec;
  list.archived = false; list.updatedAt = Date.now();
  state.lists.unshift(list);
  if (list.shared && list.code) subscribeShared(list);
  save(); cloudPushNow(); rerender();
  toast(tr('List restored'));
}
function purgeTrash(id) {
  const t = (state.trash || []).findIndex(x => x.id === id); if (t < 0) return;
  // The CONTENTS go now; the deletion marker stays. Dropping the record
  // entirely would leave nothing to veto a stale copy of this list arriving
  // from an old cloud doc or another device — the exact "deleted lists come
  // back" bug. normalize() ages the marker out after TOMB_DAYS.
  state.trash[t] = { id: state.trash[t].id, title: '', color: state.trash[t].color, items: [], deletedAt: state.trash[t].deletedAt, purged: true };
  save(); cloudPushNow();
  toast(tr('Deleted forever'));
}
function duplicateList(id) {
  const src = getList(id); if (!src) return;
  // Copy EVERY item field (a dropped argument here once silently lost photos on
  // duplicate). The copy is always PRIVATE: spreading src would carry code/shared
  // over, and two local lists pushing to the same shared/{code} doc fight forever.
  const copy = { ...src, id: uid(), pinned: false, code: null, shared: false, ownerId: null, members: [], perms: 'edit', title: src.title ? src.title + ' copy' : '', items: src.items.map(it => mkItem(it.text, it.done, it.qty, it.img, it.bg)), createdAt: Date.now(), updatedAt: Date.now() };
  state.lists.unshift(copy); bumpStat('created'); save(); checkBadges(); openDetailFromSheet(copy.id); toast(tr('List duplicated'));
}
function clearDone(id) {
  const l = getList(id); if (!l || !guardEdit(l)) return;
  const removed = l.items.filter(i => i.done);
  if (!removed.length) { toast(tr('Nothing checked off yet')); return; }
  l.items = l.items.filter(i => !i.done); touch(l); save(); rerender();
  toast(tr('Cleared {n}', { n: removed.length }), tr('Undo'), () => { l.items.push(...removed); tidySort(l); save(); rerender(); });
}
function togglePin(id) {
  const l = getList(id); if (!l) return;
  l.pinned = !l.pinned; touch(l); save();
  toast(l.pinned ? 'Pinned to top' : 'Unpinned');
}
function toggleTidy(id) {
  const l = getList(id); if (!l) return;
  l.tidy = !l.tidy; if (l.tidy) tidySort(l); touch(l); save(); rerender();
  toast(l.tidy ? tr('Checked items sink to the bottom') : tr('Manual order'));
}
function seed() {
  const s = blank();
  const groc = mkList('#21A971'); groc.title = tr('Weekend groceries'); groc.pinned = true; groc.tidy = true;
  groc.items = [mkItem(tr('Sourdough'), true), mkItem(tr('Oat milk'), false, 2), mkItem(tr('Avocados'), true, 3), mkItem(tr('Cherry tomatoes')), mkItem(tr('Parmesan')), mkItem(tr('Coffee beans'))];
  tidySort(groc);
  const trip = mkList('#2E97E8'); trip.title = '';
  trip.items = ['Charger', 'Passport', 'Sunglasses', 'Headphones', 'Swimsuit'].map(x => mkItem(tr(x)));
  const ideas = mkList('#9457D6'); ideas.title = tr('Weekend ideas');
  ideas.items = ['Bike along the river', 'That new ramen place', 'Finish the book', 'Call mum'].map((x, i) => mkItem(tr(x), i === 3));
  s.lists = [groc, trip, ideas]; s.nextColor = 3;
  return s;
}

/* ====================== 3c. Achievements (stats · badges · points) ======================
   Stats live inside `state` so they persist on the device and sync with the
   account. Points and badges are derived — no separate source of truth. */
const statsOf = () => (state && state.stats) || newStats();
function bumpStat(key, by = 1) {
  if (!state.stats) state.stats = newStats();
  state.stats[key] = (state.stats[key] || 0) + by;
}
const distinctColors = () => new Set((state.lists || []).map(l => l.color)).size;

/* ---- daily streak (Duolingo-style) ----
   `streak` = consecutive local days the app was opened/used, `streakDay` = the
   last counted day ('YYYY-MM-DD', local time), `bestStreak` = all-time high
   (monotonic, so streak badges never un-earn after a missed day). All three
   live in state.stats, so they persist and sync like the other counters. */
const dayKey = (d = new Date()) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
let streakJustUp = false;   // one-shot flag: makes the home chip pop after an increment
function touchStreak() {
  if (!state) return false;
  if (!state.stats) state.stats = newStats();
  const st = state.stats, today = dayKey();
  if (st.streakDay === today) return false;              // already counted today
  const y = new Date(); y.setDate(y.getDate() - 1);
  st.streak = (st.streakDay === dayKey(y)) ? (st.streak || 0) + 1 : 1;   // consecutive → extend, gap → restart
  st.streakDay = today;
  if (st.streak > (st.bestStreak || 0)) st.bestStreak = st.streak;
  streakJustUp = true;
  return true;
}
function renderStreakChip() {
  const b = $('#streak-btn'); if (!b) return;
  const n = statsOf().streak || 0;
  b.hidden = n < 1;
  if (n < 1) return;
  const num = $('#streak-n'); if (num) num.textContent = n;
  b.setAttribute('aria-label', `${n}-day streak — see details`);
  if (streakJustUp) { streakJustUp = false; b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); }
}
function streakToast() {
  const n = statsOf().streak || 0;
  if (n >= 2) toast(tr('🔥 {n}-day streak — keep it going!', { n }));
}
function streakWeekHTML() {
  // The trailing 7 days: day i-ago is part of the streak when i < streak.
  const n = statsOf().streak || 0, cells = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const lit = i < n;
    cells.push(`<div class="streak-day ${lit ? 'lit' : ''}"><i>${lit ? '🔥' : ''}</i><span>${esc(d.toLocaleDateString(undefined, { weekday: 'narrow' }))}</span></div>`);
  }
  return `<div class="streak-week">${cells.join('')}</div>`;
}
const nextStreakBadge = () => BADGES.filter(b => b.cat === 'streak' && b.goal > (statsOf().streak || 0)).sort((a, b) => a.goal - b.goal)[0];
/* The three live streak widgets shown on the streak page — the same designs
   the phone home-screen widgets will use (flame count, badge ring, week). */
function streakWidgetsHTML() {
  const st = statsOf(), n = st.streak || 0;
  const next = nextStreakBadge();
  const goal = next ? next.goal : Math.max(st.bestStreak || n, 1);
  const R = 26, C = 2 * Math.PI * R, pct = clamp(n / goal, 0, 1);
  return `
    <p class="field-label">Widgets</p>
    <div class="widget-grid">
      <div class="widget w-flame">
        <span class="wf-fl">🔥</span><b>${n}</b>
        <span class="wf-lab">day streak</span>
      </div>
      <div class="widget w-ring">
        <div class="ring-wrap">
          <svg viewBox="0 0 64 64" aria-hidden="true">
            <circle class="ring-bg" cx="32" cy="32" r="${R}"/>
            <circle class="ring-fg" cx="32" cy="32" r="${R}" stroke-dasharray="${(pct * C).toFixed(1)} ${C.toFixed(1)}"/>
          </svg>
          <span class="ring-mid">🔥</span>
        </div>
        <span class="wf-lab">${next ? `${n}/${goal} to “${esc(next.name)}”` : 'record pace'}</span>
      </div>
      <div class="widget w-week">
        <span class="ww-title">Your week</span>
        ${streakWeekHTML()}
        <span class="wf-lab">today counted ✓</span>
      </div>
    </div>
    <p class="widget-note">Live previews with your real streak. On Android, long-press the QuickList icon on your home screen to pin the “Streak” shortcut for one-tap access.</p>`;
}
function renderStreakPage() {
  const st = statsOf(), n = st.streak || 0, best = st.bestStreak || n;
  const next = nextStreakBadge();
  $('#streak-body').innerHTML = `
    <div class="streak-hero">
      <div class="streak-flame">🔥</div>
      <div class="streak-count">${n}-day streak</div>
      <p class="streak-best">Opened today ✓</p>
    </div>
    ${streakWeekHTML()}
    <div class="streak-stats">
      <div><b>${n}</b><span>Current</span></div>
      <div><b>${best}</b><span>Best</span></div>
      <div><b>${next ? next.goal - n : '—'}</b><span>${next ? `Days to ${esc(next.icon)}` : 'All badges'}</span></div>
    </div>
    <p class="streak-hint">Open QuickList every day to keep the flame alive — miss a day and the streak starts over.</p>
    ${streakWidgetsHTML()}
  `;
}
function showStreak(push = true) {
  view.name = 'streak'; view.id = null;
  $('#page-home').hidden = true; $('#page-detail').hidden = true;
  document.body.classList.remove('fmt-on', 'view-home', 'view-detail');
  document.body.classList.add('view-streak');
  const p = $('#page-streak'); p.hidden = false;
  p.style.animation = 'none'; void p.offsetWidth; p.style.animation = '';
  renderStreakPage();
  requestAnimationFrame(() => { p.scrollTop = 0; });
  if (push) pushNav({ v: 'streak' });
}
const listIsComplete = l => l.items.length > 0 && l.items.every(i => i.done);
const listCount = () => (state.lists || []).length;
const sharedCount = () => (state.lists || []).filter(l => l.shared).length;
const maxListSize = () => (state.lists || []).reduce((m, l) => Math.max(m, (l.items || []).length), 0);

/* 55 badges across 8 categories. All values are derived (no extra source of
   truth) — `val` reads stats / live lists / level. `cat` groups them in the UI. */
const BADGE_CATS = [
  { id: 'create', label: 'Creating' }, { id: 'finish', label: 'Completing' },
  { id: 'check', label: 'Checking off' }, { id: 'colour', label: 'Colours' },
  { id: 'collab', label: 'Collaboration' }, { id: 'streak', label: 'Streaks' },
  { id: 'level', label: 'Levels' }, { id: 'collect', label: 'Collecting' },
];
const BADGES = [
  // — Creating (lists created) —
  { id: 'cr1',  cat: 'create', icon: '🌱', name: 'First List',    desc: 'Create your first list', goal: 1,   val: s => s.created },
  { id: 'cr3',  cat: 'create', icon: '✏️', name: 'Getting Started',desc: 'Create 3 lists',        goal: 3,   val: s => s.created },
  { id: 'cr5',  cat: 'create', icon: '🗂️', name: 'Organiser',     desc: 'Create 5 lists',         goal: 5,   val: s => s.created },
  { id: 'cr10', cat: 'create', icon: '🧱', name: 'Builder',       desc: 'Create 10 lists',        goal: 10,  val: s => s.created },
  { id: 'cr15', cat: 'create', icon: '📚', name: 'Collector',     desc: 'Create 15 lists',        goal: 15,  val: s => s.created },
  { id: 'cr25', cat: 'create', icon: '🏗️', name: 'Architect',     desc: 'Create 25 lists',        goal: 25,  val: s => s.created },
  { id: 'cr40', cat: 'create', icon: '🏙️', name: 'Developer',     desc: 'Create 40 lists',        goal: 40,  val: s => s.created },
  { id: 'cr60', cat: 'create', icon: '🏛️', name: 'Master Planner',desc: 'Create 60 lists',        goal: 60,  val: s => s.created },
  { id: 'cr80', cat: 'create', icon: '🌆', name: 'Visionary',     desc: 'Create 80 lists',        goal: 80,  val: s => s.created },
  { id: 'cr120',cat: 'create', icon: '🌍', name: 'List Tycoon',   desc: 'Create 120 lists',       goal: 120, val: s => s.created },
  // — Completing (lists finished) —
  { id: 'fi1',  cat: 'finish', icon: '✅', name: 'Closer',        desc: 'Complete your first list', goal: 1,  val: s => s.completed },
  { id: 'fi3',  cat: 'finish', icon: '👍', name: 'Finisher',      desc: 'Complete 3 lists',       goal: 3,   val: s => s.completed },
  { id: 'fi5',  cat: 'finish', icon: '🔥', name: 'On a Roll',     desc: 'Complete 5 lists',       goal: 5,   val: s => s.completed },
  { id: 'fi10', cat: 'finish', icon: '⚡', name: 'Achiever',      desc: 'Complete 10 lists',      goal: 10,  val: s => s.completed },
  { id: 'fi20', cat: 'finish', icon: '🎯', name: 'Sharpshooter',  desc: 'Complete 20 lists',      goal: 20,  val: s => s.completed },
  { id: 'fi30', cat: 'finish', icon: '🏅', name: 'Champion',      desc: 'Complete 30 lists',      goal: 30,  val: s => s.completed },
  { id: 'fi50', cat: 'finish', icon: '🏆', name: 'Conqueror',     desc: 'Complete 50 lists',      goal: 50,  val: s => s.completed },
  { id: 'fi75', cat: 'finish', icon: '💪', name: 'Unstoppable',   desc: 'Complete 75 lists',      goal: 75,  val: s => s.completed },
  { id: 'fi100',cat: 'finish', icon: '👑', name: 'Legend',        desc: 'Complete 100 lists',     goal: 100, val: s => s.completed },
  { id: 'fi150',cat: 'finish', icon: '🦄', name: 'Mythic',        desc: 'Complete 150 lists',     goal: 150, val: s => s.completed },
  // — Checking off (items ticked) —
  { id: 'ch10', cat: 'check', icon: '☑️', name: 'Ticker',         desc: 'Check off 10 items',     goal: 10,  val: s => s.checked },
  { id: 'ch25', cat: 'check', icon: '✔️', name: 'Tidy',           desc: 'Check off 25 items',     goal: 25,  val: s => s.checked },
  { id: 'ch50', cat: 'check', icon: '🧹', name: 'Sweeper',        desc: 'Check off 50 items',     goal: 50,  val: s => s.checked },
  { id: 'ch100',cat: 'check', icon: '💯', name: 'Centurion',      desc: 'Check off 100 items',    goal: 100, val: s => s.checked },
  { id: 'ch200',cat: 'check', icon: '🚀', name: 'Productive',     desc: 'Check off 200 items',    goal: 200, val: s => s.checked },
  { id: 'ch300',cat: 'check', icon: '⭐', name: 'Star Checker',   desc: 'Check off 300 items',    goal: 300, val: s => s.checked },
  { id: 'ch500',cat: 'check', icon: '🌟', name: 'Power User',     desc: 'Check off 500 items',    goal: 500, val: s => s.checked },
  { id: 'ch750',cat: 'check', icon: '🔋', name: 'Machine',        desc: 'Check off 750 items',    goal: 750, val: s => s.checked },
  { id: 'ch1k', cat: 'check', icon: '🧠', name: 'Mastermind',     desc: 'Check off 1000 items',   goal: 1000,val: s => s.checked },
  { id: 'ch2k', cat: 'check', icon: '🛸', name: 'Legendary Doer', desc: 'Check off 2000 items',   goal: 2000,val: s => s.checked },
  // — Colours —
  { id: 'co2',  cat: 'colour', icon: '🎨', name: 'Two-Tone',      desc: 'Use 2 different colours',goal: 2,   val: () => distinctColors() },
  { id: 'co3',  cat: 'colour', icon: '🖌️', name: 'Colourful',     desc: 'Use 3 colours',          goal: 3,   val: () => distinctColors() },
  { id: 'co5',  cat: 'colour', icon: '🌸', name: 'Palette',       desc: 'Use 5 colours',          goal: 5,   val: () => distinctColors() },
  { id: 'co7',  cat: 'colour', icon: '🌷', name: 'Vivid',         desc: 'Use 7 colours',          goal: 7,   val: () => distinctColors() },
  { id: 'co10', cat: 'colour', icon: '🌈', name: 'Full Spectrum', desc: 'Use all 10 colours',     goal: 10,  val: () => distinctColors() },
  // — Collaboration (shared lists) —
  { id: 'cl1',  cat: 'collab', icon: '🔗', name: 'Sharer',        desc: 'Share a list with a code',goal: 1,  val: () => sharedCount() },
  { id: 'cl2',  cat: 'collab', icon: '🤝', name: 'Team Player',   desc: 'Have 2 shared lists',    goal: 2,   val: () => sharedCount() },
  { id: 'cl5',  cat: 'collab', icon: '👥', name: 'Collaborator',  desc: 'Have 5 shared lists',    goal: 5,   val: () => sharedCount() },
  // — Streaks (days in a row; uses the all-time best so they never un-earn) —
  { id: 'st3',  cat: 'streak', icon: '🕯️', name: 'Spark',          desc: 'Use QuickList 3 days in a row',  goal: 3,  val: s => s.bestStreak },
  { id: 'st7',  cat: 'streak', icon: '🧨', name: 'Week of Fire',   desc: 'A 7-day streak',         goal: 7,   val: s => s.bestStreak },
  { id: 'st14', cat: 'streak', icon: '☄️', name: 'Blazing',        desc: 'A 14-day streak',        goal: 14,  val: s => s.bestStreak },
  { id: 'st30', cat: 'streak', icon: '🌋', name: 'Inferno',        desc: 'A 30-day streak',        goal: 30,  val: s => s.bestStreak },
  { id: 'st60', cat: 'streak', icon: '🏮', name: 'Eternal Flame',  desc: 'A 60-day streak',        goal: 60,  val: s => s.bestStreak },
  // — Levels (points) —
  { id: 'lv2',  cat: 'level', icon: '🥉', name: 'Level 2',        desc: 'Reach level 2',          goal: 2,   val: () => levelOf() },
  { id: 'lv3',  cat: 'level', icon: '🥈', name: 'Level 3',        desc: 'Reach level 3',          goal: 3,   val: () => levelOf() },
  { id: 'lv5',  cat: 'level', icon: '🥇', name: 'Level 5',        desc: 'Reach level 5',          goal: 5,   val: () => levelOf() },
  { id: 'lv8',  cat: 'level', icon: '🎖️', name: 'Level 8',        desc: 'Reach level 8',          goal: 8,   val: () => levelOf() },
  { id: 'lv12', cat: 'level', icon: '🏵️', name: 'Level 12',       desc: 'Reach level 12',         goal: 12,  val: () => levelOf() },
  { id: 'lv16', cat: 'level', icon: '💠', name: 'Level 16',       desc: 'Reach level 16',         goal: 16,  val: () => levelOf() },
  { id: 'lv20', cat: 'level', icon: '🔱', name: 'Level 20',       desc: 'Reach level 20',         goal: 20,  val: () => levelOf() },
  // — Collecting (lists at once / big lists) —
  { id: 'ct5',  cat: 'collect', icon: '📦', name: 'Stocked',      desc: 'Have 5 lists at once',   goal: 5,   val: () => listCount() },
  { id: 'ct10', cat: 'collect', icon: '🗄️', name: 'Library',      desc: 'Have 10 lists at once',  goal: 10,  val: () => listCount() },
  { id: 'ct25', cat: 'collect', icon: '🏪', name: 'Warehouse',    desc: 'Have 25 lists at once',  goal: 25,  val: () => listCount() },
  { id: 'bg20', cat: 'collect', icon: '📜', name: 'Long List',    desc: 'A list with 20+ items',  goal: 20,  val: () => maxListSize() },
  { id: 'bg50', cat: 'collect', icon: '📃', name: 'Epic List',    desc: 'A list with 50+ items',  goal: 50,  val: () => maxListSize() },
];
const badgeValue = b => Math.min(b.val(statsOf()), b.goal);
const badgeEarned = b => b.val(statsOf()) >= b.goal;
const earnedCount = () => BADGES.filter(badgeEarned).length;
function points() { const s = statsOf(); return (s.completed || 0) * 15 + (s.created || 0) * 3 + (s.checked || 0); }
function levelOf(p = points()) { return Math.floor(Math.sqrt(p / 25)) + 1; }   // gentle curve: 1,2,3 at 0/25/100/225…

/* Celebrate a badge the first time it is earned (per session). Snapshot the
   already-earned set at load so reopening the app doesn't re-toast. */
let seenBadges = null, lastLevel = null;
function snapshotBadges() { seenBadges = new Set(BADGES.filter(badgeEarned).map(b => b.id)); lastLevel = levelOf(); }
function checkBadges() {
  if (!seenBadges) { snapshotBadges(); schedulePublishRank(); return; }
  for (const b of BADGES) {
    if (badgeEarned(b) && !seenBadges.has(b.id)) {
      seenBadges.add(b.id);
      buzz(18);
      toast(`${b.icon} ` + tr('Badge unlocked — {name}', { name: tr(b.name) }), tr('View'), () => { achvTab = 'badges'; openAchievementsSheet(); });
    }
  }
  // Level-up moment — fired after the badge loop so it's the toast that stays
  // visible. Most actions that change points route through here (create / check /
  // complete / duplicate / share), so the level on Home is always in step.
  const lvl = levelOf();
  if (lastLevel != null && lvl > lastLevel) {
    celebrate();
    buzz(26);
    toast(tr('🎉 Level up — you reached Level {n}', { n: lvl }), tr('View'), () => { achvTab = 'badges'; openAchievementsSheet(); });
  }
  lastLevel = lvl;
  schedulePublishRank();
}
// A short, premium confetti burst for wins (list completed, level up). Purely
// decorative; removes itself. Transform-based so it never blocks any content.
function celebrate() {
  try {
    const wrap = document.createElement('div');
    wrap.className = 'confetti';
    const colors = PALETTE.map(p => p.hex);
    let html = '';
    for (let i = 0; i < 28; i++) {
      const c = colors[i % colors.length];
      const x = ((Math.random() * 2 - 1) * 170).toFixed(0);
      const y = (-(70 + Math.random() * 200)).toFixed(0);
      const r = ((Math.random() * 2 - 1) * 420).toFixed(0);
      const delay = (Math.random() * 90).toFixed(0);
      html += `<i style="--c:${c};--x:${x}px;--y:${y}px;--r:${r}deg;animation-delay:${delay}ms"></i>`;
    }
    wrap.innerHTML = html;
    document.body.appendChild(wrap);
    setTimeout(() => wrap.remove(), 1400);
  } catch (e) { }
}

/* ====================== 3b. Accounts & Sync ======================
   Security: the browser only ever holds the PUBLIC Firebase config
   (config.js) — never a private/service key. Device-local account
   passwords are PBKDF2-hashed via Web Crypto (never stored in clear);
   cloud passwords are handled entirely by Firebase Auth over HTTPS.
   Cloud data lives at users/{uid}, locked to that uid by Firestore
   rules (see SECURITY.md).
   ================================================================ */
const CFG = (window.QUICKLIST_CONFIG || {});
const CLOUD_ENABLED = !!(CFG.firebase && CFG.firebase.apiKey);
let cloud = null, cloudUnsub = null, pushTimer = null, authMode = 'signin', authBusy = false;

const loadSession = () => { try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch (e) { return null; } };
const saveSession = s => { try { s ? localStorage.setItem(SESSION_KEY, JSON.stringify(s)) : localStorage.removeItem(SESSION_KEY); } catch (e) { } };
const initials = s => { const n = (s.username || s.email || 'You').trim(); const p = n.split(/[\s@._-]+/).filter(Boolean); return ((p[0]?.[0] || '') + (p[1]?.[0] || '')).toUpperCase() || '·'; };

/* ---- device-local accounts (Web Crypto PBKDF2) ---- */
const bytesToHex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const hexToBytes = h => new Uint8Array(h.match(/.{2}/g).map(x => parseInt(x, 16)));
// 600k iterations = the current OWASP recommendation for PBKDF2-HMAC-SHA-256.
// Accounts created before v49 were hashed at 150k; each record stores its own
// `iter` so old accounts still verify, and localSignIn transparently re-hashes
// them at the new strength on the next successful sign-in.
const PBKDF2_ITER = 600000, PBKDF2_ITER_LEGACY = 150000;
async function pbkdf2(password, saltHex, iterations = PBKDF2_ITER) {
  const salt = saltHex ? hexToBytes(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const km = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, km, 256);
  return { salt: bytesToHex(salt), hash: bytesToHex(new Uint8Array(bits)) };
}
const readAccounts = () => { try { return JSON.parse(localStorage.getItem(ACCOUNTS_KEY)) || {}; } catch (e) { return {}; } };
const writeAccounts = a => { try { localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(a)); } catch (e) { } };
const matchUser = (a, id) => !!id && (norm(a.username) === norm(id) || (!!a.email && norm(a.email) === norm(id)));

async function localSignUp({ username, email, password }) {
  username = cleanText(username, MAX.user); email = cleanText(email, MAX.email);
  password = String(password || '');
  if (username.length < 2) throw new Error('Pick a username (at least 2 characters)');
  if (password.length < 8) throw new Error('Password needs at least 8 characters');   // same floor as cloud accounts
  if (password.length > MAX.pw) throw new Error('Password is too long');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('That email address looks wrong');
  const accts = readAccounts();
  if (Object.values(accts).some(a => matchUser(a, username) || (email && matchUser(a, email)))) throw new Error('That username or email is already taken');
  const { salt, hash } = await pbkdf2(password);
  const u = { uid: 'local_' + uid(), username, email, salt, hash, iter: PBKDF2_ITER, createdAt: Date.now() };
  accts[u.uid] = u; writeAccounts(accts);
  return { uid: u.uid, username, email, provider: 'local' };
}
// One message for every sign-in failure: saying "no account found" vs "wrong
// password" lets anyone with the device confirm which usernames/emails have
// accounts (enumeration).
const AUTH_FAIL_MSG = 'Wrong username/email or password — try again.';
// Sign-in, Google and the reset form all reduce to this when the device is
// offline: none of them can do anything until there's a connection, and the
// Firebase code they'd otherwise surface ('network-request-failed') means
// nothing to the person holding the phone.
const OFFLINE_MSG = 'You’re offline — connect to the internet and try again.';
// Strictly `=== false`: an engine that doesn't implement onLine reports
// undefined, and treating "I don't know" as "offline" would block sign-in on
// the very devices least able to recover from it.
const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
async function localSignIn({ id, password }) {
  const a = Object.values(readAccounts()).find(x => matchUser(x, id));
  if (!a) {
    // Burn the same PBKDF2 work as a real check so "account exists" can't be
    // read from how fast the error comes back (timing side-channel).
    await pbkdf2(password || '', '00000000000000000000000000000000', PBKDF2_ITER);
    throw new Error(AUTH_FAIL_MSG);
  }
  const iter = Number.isInteger(a.iter) ? a.iter : PBKDF2_ITER_LEGACY;
  const { hash } = await pbkdf2(password || '', a.salt, iter);
  if (hash !== a.hash) throw new Error(AUTH_FAIL_MSG);
  if (iter < PBKDF2_ITER) {   // upgrade legacy hashes now that we hold the correct password
    try {
      const up = await pbkdf2(password, undefined, PBKDF2_ITER);
      const accts = readAccounts();
      if (accts[a.uid]) { accts[a.uid] = { ...accts[a.uid], salt: up.salt, hash: up.hash, iter: PBKDF2_ITER }; writeAccounts(accts); }
    } catch (e) { /* keep the legacy hash — sign-in itself succeeded */ }
  }
  return { uid: a.uid, username: a.username, email: a.email, provider: 'local' };
}

/* ---- cloud (Firebase, loaded only when configured) ---- */
const FB = 'https://www.gstatic.com/firebasejs/10.12.5/';
async function ensureCloud() {
  if (cloud) return cloud;
  if (!CLOUD_ENABLED) throw new Error('Cloud sync is not set up yet');
  const [app, authm, fs] = await Promise.all([
    import(FB + 'firebase-app.js'), import(FB + 'firebase-auth.js'), import(FB + 'firebase-firestore.js'),
  ]);
  const fbApp = app.initializeApp(CFG.firebase);
  // App Check (reCAPTCHA v3): proves requests come from the real app, so third-
  // party scripts can't burn the project quota with the public apiKey. Optional —
  // activates only when a site key is present in config.js, and any failure is
  // swallowed so cloud sync keeps working (enforcement is flipped in the console
  // only after the console metrics show verified traffic).
  if (CFG.appCheckSiteKey) {
    try {
      const ac = await import(FB + 'firebase-app-check.js');
      ac.initializeAppCheck(fbApp, { provider: new ac.ReCaptchaV3Provider(CFG.appCheckSiteKey), isTokenAutoRefreshEnabled: true });
    } catch (e) { console.warn('[QL] App Check init failed (continuing without it):', (e && e.message) || e); }
  }
  cloud = { authm, fs, auth: authm.getAuth(fbApp), db: fs.getFirestore(fbApp) };
  // Handle redirect result after Google sign-in on mobile
  try {
    const result = await authm.getRedirectResult(cloud.auth);
    if (result && result.user) {
      const u = result.user;
      await activateSession({ uid: u.uid, email: u.email || '', username: u.displayName || (u.email || 'You').split('@')[0], provider: 'cloud' }, { adoptGuest: true });
    }
  } catch (e) { /* ignore */ }
  return cloud;
}
async function cloudPull(uid) {
  const c = await ensureCloud();
  const snap = await c.fs.getDoc(c.fs.doc(c.db, 'users', uid));
  return snap.exists() ? normalize(snap.data()) : null;
}
function schedulePush() {
  if (!session || session.provider !== 'cloud') return;
  clearTimeout(pushTimer); pushTimer = setTimeout(() => { pushTimer = null; cloudPush(); }, 1200);
}
/* Push NOW, skipping the debounce — for writes whose loss corrupts data
   (deletes, restores, sign-out). Ordinary edits keep the 1.2s debounce. */
function cloudPushNow() {
  if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
  return cloudPush();
}
/* Flush every pending write (account doc + shared lists). Awaited on sign-out
   so nothing dies with the session; fired best-effort when the app is being
   backgrounded or closed. */
function flushPushes() {
  const jobs = [];
  if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; jobs.push(cloudPush()); }
  for (const code of Object.keys(sharedPushTimers)) {
    clearTimeout(sharedPushTimers[code]); delete sharedPushTimers[code];
    const l = (state && state.lists || []).find(x => x.code === code);
    if (l) jobs.push(pushSharedNow(l));
  }
  return Promise.allSettled(jobs);
}
/* Publishing is a read-modify-write inside a TRANSACTION, not a blind
   overwrite. A plain setDoc replaces the whole document, so whichever device
   pushed last silently erased anything the other one had just added —
   including the deletion markers in `trash`. That let a device which had not
   yet seen a delete republish the list, and it came back for everyone.
   Merging against the live document (same rules as any other sync: last write
   wins per list, deletion markers veto) makes the write order irrelevant. */
async function cloudPush() {
  if (!session || session.provider !== 'cloud') return;
  const uid = session.uid;
  try {
    const c = await ensureCloud();
    const ref = c.fs.doc(c.db, 'users', uid);
    await c.fs.runTransaction(c.db, async tx => {
      const snap = await tx.get(ref);
      const remote = snap.exists() ? normalize(snap.data()) : null;
      // Local state leads (it is what the user is looking at); the remote only
      // contributes lists this device hasn't seen and deletions it hasn't
      // learned about yet.
      const merged = remote ? mergeStates(state, remote) : state;
      tx.set(ref, JSON.parse(JSON.stringify(merged)));
    });
  } catch (e) {
    // Offline, or the transaction lost too many retries: the state is safe in
    // the local cache and the next change pushes again.
  }
}

/* ====================== 3d. Collaborative lists (share by code) ======================
   Anyone can share a list (gets a random code); others join with that code — NO
   account needed. Each shared list is mirrored to Firestore at shared/{code} and
   synced live both ways (last-write-wins at list level). Access uses Firebase
   ANONYMOUS auth so the rules can still require a token. One-time Firebase setup:
   enable Anonymous sign-in, and add the rule:
     match /shared/{code} { allow read, write: if request.auth != null; }
   (see SETUP-ACCOUNTS.md). Degrades gracefully with a clear message if absent. */
const sharedUnsubs = {};        // code -> firestore unsubscribe
const sharedPushTimers = {};    // code -> debounce timer
const SHARE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no ambiguous 0/O/1/I/L
// 8 chars since v50 (~1.1e12 combinations vs ~1.1e9 at 6) — the code is the only
// key to a shared list, so entropy is the defence. Existing 6-char codes keep
// working: joins accept 4–10 chars.
function genCode(n = 8) { let s = ''; const a = crypto.getRandomValues(new Uint8Array(n)); for (let i = 0; i < n; i++) s += SHARE_ALPHABET[a[i] % SHARE_ALPHABET.length]; return s; }
const cleanCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);

/* Ensure a Firebase auth token (the account, or an invisible anonymous one) so
   shared docs are reachable. The anon user is NEVER promoted to an account
   session (see the isAnonymous guard in initAuth). */
async function ensureAuthToken() {
  const c = await ensureCloud();
  if (!c.auth.currentUser) await c.authm.signInAnonymously(c.auth);
  return c;
}
const normRemoteList = rl => { const s = normalize({ lists: [rl] }); return s && s.lists[0]; };
/* The shared document. Beyond the content it carries the collaboration
   metadata: who owns the share (ownerId — the only one who may change the
   permission or revoke it), who has joined (members), which local list it
   originated from (listId), when it was created, and what non-owners may do
   (perms). The Firestore rules validate every one of these server-side. */
const sharePayload = l => ({
  code: l.code,
  listId: l.id,
  title: l.title || '',
  color: l.color,
  items: JSON.parse(JSON.stringify(l.items || [])),
  ownerId: l.ownerId || '',
  members: (l.members || []).slice(0, MAX.members),
  perms: l.perms === 'view' ? 'view' : 'edit',
  createdAt: l.createdAt || Date.now(),
  updatedAt: l.updatedAt || Date.now(),
});
/* The uid this device currently writes as: the signed-in account when there is
   one, otherwise the invisible anonymous identity used for shared lists. */
const authUid = () => (cloud && cloud.auth && cloud.auth.currentUser && cloud.auth.currentUser.uid) || null;
/* May I change this list? Always yes for a private or owned list; for a shared
   one, only when the owner left it editable. Single predicate — every guard
   and the read-only rendering ask this one question. */
function canEdit(l) {
  if (!l || !l.shared || l.perms !== 'view') return true;
  return !l.ownerId || l.ownerId === authUid();
}
/* Guard for every mutation boundary. Returns false (and says why once) when the
   list is view-only for this device — so a write can never be applied locally
   and then silently rejected by the security rules, which would look like data
   loss. The UI already hides the controls; this is the programmatic backstop
   for paste, voice, keyboard and drag paths. */
function guardEdit(l) {
  if (canEdit(l)) return true;
  toast(tr('This list is view-only — ask the owner for editing rights'));
  buzz(20);
  return false;
}

async function pushSharedNow(l) {
  if (!CLOUD_ENABLED || !l || !l.shared || !l.code) return;
  try { const c = await ensureAuthToken(); await c.fs.setDoc(c.fs.doc(c.db, 'shared', l.code), sharePayload(l)); }
  catch (e) { /* offline / not set up — retried on next change */ }
}
function schedulePushShared(l) {
  if (!CLOUD_ENABLED || !l || !l.shared || !l.code) return;
  clearTimeout(sharedPushTimers[l.code]);
  // The entry is removed once fired so flushPushes() only re-sends writes that
  // are genuinely still pending, not every list ever shared this session.
  sharedPushTimers[l.code] = setTimeout(() => { delete sharedPushTimers[l.code]; pushSharedNow(l); }, 900);
}
function subscribeShared(l) {
  if (!CLOUD_ENABLED || !l || !l.code || sharedUnsubs[l.code]) return;
  const code = l.code, localId = l.id;
  ensureAuthToken().then(c => {
    if (sharedUnsubs[code]) return;
    sharedUnsubs[code] = c.fs.onSnapshot(c.fs.doc(c.db, 'shared', code), snap => {
      if (!snap.exists() || snap.metadata.hasPendingWrites) return;   // ignore our own optimistic writes
      const remote = snap.data(); const rl = remote && normRemoteList(remote);
      if (!rl) return;
      const local = state.lists.find(x => x.id === localId || x.code === code);
      if (!local) return;
      if ((remote.updatedAt || 0) <= (local.updatedAt || 0)) return;  // ours is newer/equal
      local.title = rl.title; local.color = rl.color; local.items = rl.items; local.updatedAt = remote.updatedAt;
      // Collaboration metadata travels with the content, so a permission change
      // or a new member reaches every device on the same snapshot. ownerId is
      // only ever ADOPTED (never cleared) — a legacy doc without one must not
      // wipe the owner a newer client has already established.
      if (rl.ownerId) local.ownerId = rl.ownerId;
      local.members = rl.members; local.perms = rl.perms;
      writeData(activeKey(), state);   // persist WITHOUT re-pushing
      if (view.name === 'detail' && view.id === local.id) { if (!editingNow()) { noAnim = true; renderDetail(); } }
      else if (view.name === 'home') renderHome();
    }, () => { });
  }).catch(() => { });
}
function unsubscribeShared(code) { if (sharedUnsubs[code]) { try { sharedUnsubs[code](); } catch (e) { } delete sharedUnsubs[code]; } }
/* Drop every live shared-list listener. Called when the session changes: the
   lists belong to the account that is going away, so keeping their listeners
   attached both leaks them into the next session and makes them fire against
   an identity that no longer has access. */
function unsubscribeAllShared() { for (const code of Object.keys(sharedUnsubs)) unsubscribeShared(code); }
function resubscribeAllShared() { if (!CLOUD_ENABLED) return; for (const l of (state.lists || [])) if (l.shared && l.code) subscribeShared(l); }

/* Map Firebase failures to a message that tells the user exactly what to fix
   (the two one-time setup steps), instead of a vague "try again". */
function shareErrMsg(e) {
  const code = (e && e.code) || '';
  if (/operation-not-allowed/.test(code)) return 'Turn on "Anonymous" sign-in in your Firebase console, then retry.';
  if (/permission-denied|insufficient/.test(code)) return 'Deploy the Firestore rules first (firestore.rules), then retry.';
  if (/network|unavailable|failed/.test(code)) return 'Network problem — check your connection and try again.';
  return (e && !e.code && e.message) || 'Something went wrong — try again.';
}
/* Give the list a live share code if it doesn't have one yet: mirrors it to
   Firestore, marks it shared, starts live sync. Returns the code. */
async function ensureShared(l) {
  if (l.shared && l.code) return l.code;
  const c = await ensureAuthToken();
  const code = genCode();
  // Whoever presses Share owns the share: only this uid may later flip the
  // permission or revoke it, and the rules pin ownerId as immutable.
  const owner = authUid();
  const meta = { ...l, code, shared: true, ownerId: owner, members: owner ? [owner] : [], perms: 'edit' };
  // Write FIRST and await it: if the rules aren't deployed or anon auth is off,
  // this throws and we surface the reason — we never show a code that doesn't work.
  await c.fs.setDoc(c.fs.doc(c.db, 'shared', code), sharePayload(meta));
  l.code = code; l.shared = true; l.ownerId = owner; l.members = meta.members; l.perms = 'edit';
  touch(l); save();
  subscribeShared(l); checkBadges();
  return code;
}
async function createShare(id) {
  const l = getList(id); if (!l) return;
  if (l.shared && l.code) return openShareSheet(l);
  if (!CLOUD_ENABLED) { toast(tr('Cloud sharing is not set up yet')); return; }
  toast(tr('Creating share link…'));
  try { await ensureShared(l); openShareSheet(l); }
  catch (e) { toast(shareErrMsg(e)); }
}
function stopSharing(id) {
  const l = getList(id); if (!l) return;
  // This copy leaves the collaboration entirely: drop the share identity too,
  // or a later re-share would push under the old owner/roster.
  const code = l.code; l.shared = false; l.code = null; l.ownerId = null; l.members = []; l.perms = 'edit'; touch(l); save();
  if (code) unsubscribeShared(code);
  closeSheet(); rerender(); toast(tr('Stopped syncing — this copy is now private'));
}
async function joinByCode(raw) {
  const code = cleanCode(raw);
  if (code.length < 4) throw new Error('Enter the full code');
  if (!CLOUD_ENABLED) throw new Error('Cloud sharing is not set up yet');
  const existing = state.lists.find(x => x.code === code);
  if (existing) { subscribeShared(existing); return existing; }
  // Brute-force guard: wrong codes count against a sliding window; a correct
  // join clears it. Setup/network errors below do NOT count.
  const blk = joinThrottle.blocked();
  if (blk) throw new Error(`Too many wrong codes. Try again in ${throttleMins(blk)}.`);
  const c = await ensureAuthToken();
  const snap = await c.fs.getDoc(c.fs.doc(c.db, 'shared', code));
  if (!snap.exists()) { joinThrottle.recordFail(); throw new Error('No list found with that code'); }
  joinThrottle.reset();
  const remote = snap.data();
  const rl = normRemoteList(remote);
  const l = mkList(rl ? rl.color : undefined);
  l.title = rl ? rl.title : ''; l.items = rl ? rl.items : []; l.code = code; l.shared = true;
  // Adopt the share's identity: the local copy keeps its own list id, but owner,
  // roster and permission come from the shared document.
  l.ownerId = rl ? rl.ownerId : null;
  l.perms = rl ? rl.perms : 'edit';
  l.members = rl ? rl.members : [];
  l.updatedAt = remote.updatedAt || Date.now();
  // Join the roster so the owner can see who is in, then publish it. A legacy
  // document (created before this model) has no ownerId — claim nothing, just
  // register as a member; the owner's client fills ownerId on its next push.
  const me = authUid();
  if (me && !l.members.includes(me) && l.members.length < MAX.members) {
    l.members = [...l.members, me];
    // The roster edit needs a NEWER timestamp than the doc it came from, or
    // every other device's "ours is newer/equal" guard drops the update and
    // the owner never sees the new member.
    touch(l);
    state.lists.unshift(l); save(); pushSharedNow(l);
  } else {
    state.lists.unshift(l); save();
  }
  subscribeShared(l); checkBadges();
  return l;
}

/* ---- registration database: a profile record per signed-up user ----
   Lives at profiles/{uid}, separate from the list data at users/{uid}, so
   it survives every data push. Holds only identity + timestamps (no list
   content). createdAt is written once; lastLoginAt updates every sign-in. */
async function writeProfile(user) {
  if (!CLOUD_ENABLED || !user || user.provider !== 'cloud') return;
  try {
    const c = await ensureCloud();
    const ref = c.fs.doc(c.db, 'profiles', user.uid);
    let exists = false;
    try { exists = (await c.fs.getDoc(ref)).exists(); } catch (e) { }
    const rec = {
      uid: user.uid,
      email: cleanText(user.email || '', MAX.email),
      displayName: cleanText(user.username || '', MAX.user),
      provider: user.provider,
      lastLoginAt: Date.now(),
    };
    if (!exists) rec.createdAt = Date.now();
    await c.fs.setDoc(ref, rec, { merge: true });
  } catch (e) { /* profile is best-effort; never block sign-in on it */ }
}

/* ---- global ranking (opt-in) ----
   Publishes only a display name + score to leaderboard/{uid}. No email, no
   list content. Controlled by the Settings → "Show me on the ranking" toggle. */
let rankTimer = null;
function schedulePublishRank() {
  if (!session || session.provider !== 'cloud' || !settings.leaderboard) return;
  clearTimeout(rankTimer); rankTimer = setTimeout(publishLeaderboard, 1500);
}
async function publishLeaderboard() {
  if (!session || session.provider !== 'cloud' || !settings.leaderboard) return;
  try {
    const c = await ensureCloud();
    await c.fs.setDoc(c.fs.doc(c.db, 'leaderboard', session.uid), {
      uid: session.uid,
      name: cleanText(session.username || 'Anonymous', MAX.user) || 'Anonymous',
      points: points(),
      completed: statsOf().completed || 0,
      badges: earnedCount(),
      updatedAt: Date.now(),
    });
  } catch (e) { /* offline — retried on next change */ }
}
async function removeFromLeaderboard() {
  if (!CLOUD_ENABLED || !session || session.provider !== 'cloud') return;
  try { const c = await ensureCloud(); await c.fs.deleteDoc(c.fs.doc(c.db, 'leaderboard', session.uid)); } catch (e) { }
}
async function fetchLeaderboard(max = 100) {
  const c = await ensureCloud();
  const q = c.fs.query(c.fs.collection(c.db, 'leaderboard'), c.fs.orderBy('points', 'desc'), c.fs.limit(max));
  const snap = await c.fs.getDocs(q);
  // Coerce every field: leaderboard docs are written by OTHER users' clients,
  // so nothing here may reach the DOM as a non-escaped/non-numeric value.
  const rows = []; snap.forEach(d => {
    const v = d.data(); if (!v || !Number.isFinite(v.points)) return;
    rows.push({
      uid: typeof v.uid === 'string' ? v.uid : d.id,
      name: cleanText(v.name, MAX.user) || 'Anonymous',
      points: v.points,
      badges: Number(v.badges) || 0,
      completed: Number(v.completed) || 0,
    });
  });
  return rows;
}
function editingNow() {
  const a = document.activeElement;
  return a && (a.id === 'detail-title' || a.classList.contains('item-edit') || a.id === 'add-input' || a.id === 'home-search');
}
function cloudSubscribe() {
  if (!session || session.provider !== 'cloud') return;
  ensureCloud().then(c => {
    if (cloudUnsub) cloudUnsub();
    cloudUnsub = c.fs.onSnapshot(c.fs.doc(c.db, 'users', session.uid), snap => {
      if (!snap.exists() || snap.metadata.hasPendingWrites) return;   // ignore our own optimistic writes
      const remote = normalize(snap.data());
      if (!remote) return;
      // MERGE (never drop the list you're working on) instead of replacing wholesale
      const merged = mergeStates(remote, state);
      // Compare trash too: a snapshot that only carries a new deletion marker
      // from another device must still be persisted, or this device's cache
      // stays tombstone-blind and can resurrect the list later.
      if (JSON.stringify(merged.lists) === JSON.stringify(state.lists)
        && JSON.stringify(merged.trash) === JSON.stringify(state.trash)) return; // nothing actually changed
      state = merged; writeData(activeKey(), state);
      // re-render in place; a background sync must NEVER navigate you away or interrupt typing
      if (!sheetOpen() && !editingNow()) rerender();
    }, () => { });
  }).catch(() => { });
}

/* ---- merge (list-level last-write-wins) + session activation ---- */
function mergeStates(primary, secondary) {
  const a = primary || blank(), b = secondary || { lists: [] };
  const map = new Map();
  for (const l of [...(a.lists || []), ...(b.lists || [])]) {
    const ex = map.get(l.id);
    if (!ex || (l.updatedAt || 0) > (ex.updatedAt || 0)) map.set(l.id, l);
  }
  // Trash acts as a set of tombstones: a list deleted more recently than it was
  // last edited stays deleted on every device (before this, the union-merge
  // quietly resurrected lists you'd deleted elsewhere). A list edited AFTER the
  // deletion (restored, or changed on a device that hadn't synced the delete)
  // wins and leaves the trash.
  const trashMap = new Map();
  for (const t of [...(a.trash || []), ...(b.trash || [])]) {
    if (!tombFresh(t)) continue;   // tombstones stay valid far beyond the restorable window
    const ex = trashMap.get(t.id);
    if (!ex || (t.deletedAt || 0) > (ex.deletedAt || 0)) trashMap.set(t.id, t);
  }
  for (const [id, l] of [...map]) {
    const t = trashMap.get(id);
    if (t && (t.deletedAt || 0) >= (l.updatedAt || 0)) map.delete(id);   // deletion is newer → stays deleted
    else if (t) trashMap.delete(id);                                     // edit is newer → restored everywhere
  }
  // Achievement counters are cumulative and monotonic — take the max across
  // devices so progress (points/badges) is never lost or double-counted on sync.
  const sa = normStats(a.stats), sb = normStats(b.stats);
  // Streak is NOT monotonic (it resets after a missed day), so "max" would
  // resurrect dead streaks: trust whichever side was active most recently
  // (ISO day strings compare correctly; '' always loses). Best stays a max.
  const newer = sa.streakDay >= sb.streakDay ? sa : sb;
  const stats = {
    created: Math.max(sa.created, sb.created),
    completed: Math.max(sa.completed, sb.completed),
    checked: Math.max(sa.checked, sb.checked),
    streak: sa.streakDay === sb.streakDay ? Math.max(sa.streak, sb.streak) : newer.streak,
    streakDay: newer.streakDay,
    bestStreak: Math.max(sa.bestStreak, sb.bestStreak),
    since: Math.min(sa.since, sb.since),
  };
  return {
    ...a,
    lists: [...map.values()].sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0)),
    trash: [...trashMap.values()].sort((x, y) => (y.deletedAt || 0) - (x.deletedAt || 0)).slice(0, TOMB_MAX),
    stats,
    nextColor: Math.max(a.nextColor || 0, b.nextColor || 0),
    updatedAt: Date.now(),
  };
}
/* Adoption is a MOVE, not a copy. The guest store used to keep every list a
   sign-up had adopted into the account, so signing out re-showed (and a later
   sign-in into an emptied account even re-adopted) stale copies of lists the
   account had long deleted — the "deleted lists come back" bug. Any guest
   list whose id the account already carries — alive, or as a deletion marker
   in its trash — is by construction such an adopted copy (ids are random, a
   match can only mean "same list"), so it is removed from the guest store.
   Work done as a signed-out guest keeps its own fresh ids and is untouched. */
function scrubGuestStore(account) {
  if (!account) return;
  const guest = readData(KEY);
  if (!guest) return;
  const owned = new Set([...(account.lists || []).map(l => l.id), ...(account.trash || []).map(t => t.id)]);
  const lists = guest.lists.filter(l => !owned.has(l.id));
  const trash = (guest.trash || []).filter(t => !owned.has(t.id));
  if (lists.length === guest.lists.length && trash.length === (guest.trash || []).length) return;
  writeData(KEY, { ...guest, lists, trash, updatedAt: Date.now() });
}
async function activateSession(user, { adoptGuest = false } = {}) {
  unsubscribeAllShared();            // listeners from the previous session must not leak into this one
  session = user; saveSession(session);
  let base = readData(activeKey());                  // this account's cache on this device
  if (user.provider === 'cloud') {
    try { base = mergeStates(await cloudPull(user.uid), base); } catch (e) { }
  }
  if (!base) base = blank();
  if (adoptGuest) {                                  // bring the work you did as a guest into a fresh account
    const guest = readData(KEY);
    if (guest && guest.lists.length && base.lists.length === 0) base = mergeStates(base, guest);
  }
  state = normalize(base) || blank();
  touchStreak();                                     // count today for this account (quietly — no toast on sign-in)
  writeData(activeKey(), state);
  scrubGuestStore(state);                            // adopted copies leave the guest store for good
  snapshotBadges();                                  // baseline for this account (no false "unlocked" toasts)
  if (user.provider === 'cloud') { cloudPush(); cloudSubscribe(); writeProfile(user); schedulePublishRank(); }
  resubscribeAllShared();            // live sync for the shared lists this account holds
  refreshAccountUI();
}
async function endSession() {
  // A change made moments before signing out (typically a delete) still sits
  // in the 1.2s debounce; once session is null that push silently no-ops and
  // the stale cloud copy resurrects the list on the next sign-in. Flush first.
  try { await flushPushes(); } catch (e) { }
  if (cloudUnsub) { cloudUnsub(); cloudUnsub = null; }
  unsubscribeAllShared();                             // the account's shared lists go with it
  if (cloud && cloud.auth && cloud.auth.currentUser) cloud.authm.signOut(cloud.auth).catch(() => { });
  scrubGuestStore(state);                             // no ghost copies on the signed-out home
  session = null; saveSession(null);
  state = load();
  if (touchStreak()) writeData(activeKey(), state);   // the guest data keeps its own streak
  resubscribeAllShared();                             // …and the guest's own shared lists come back
  snapshotBadges(); refreshAccountUI();
}

/* ---- auth actions invoked by the UI ---- */
async function doGoogle() {
  const c = await ensureCloud();
  const provider = new c.authm.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  // Native app: Google sign-in through the OS-level Credential Manager sheet —
  // the same account picker Instagram/YouTube use — via @capgo/capacitor-social-login.
  // (The old @codetrix-studio plugin relied on Google's legacy GoogleSignIn API,
  // which Google shut down in favour of Credential Manager — that's why sign-in
  // failed on real phones.) Web popups/redirects can't run in the bundled WebView,
  // so on the phone we get an idToken natively and hand it to the Firebase JS SDK
  // the app already uses. Lazy — runs only on tap — so any misconfig surfaces as
  // a message here and never blocks app launch.
  const SL = window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function'
    && window.Capacitor.isNativePlatform() && window.Capacitor.Plugins
    && window.Capacitor.Plugins.SocialLogin;
  if (SL) {
    // The Web OAuth client id (type 3): Credential Manager mints an idToken for
    // this audience, which is exactly what Firebase verifies server-side.
    const WEB_CLIENT_ID = '491197590751-13eaa8v0e0478r59476r25kjj6ahm9vl.apps.googleusercontent.com';
    try {
      if (!doGoogle._init) {
        await SL.initialize({ google: { webClientId: WEB_CLIENT_ID, mode: 'online' } });
        doGoogle._init = true;
      }
    } catch (e) { console.warn('[QL] native Google initialize failed (continuing):', (e && e.message) || e); }
    let res;
    try {
      res = await SL.login({ provider: 'google', options: {} });
    } catch (e) {
      // A real, catchable failure (user closed the sheet, no Google account on the
      // device, outdated Play Services). Surface a message and keep the app open.
      const m = ((e && (e.message || e.code)) || '').toString();
      console.warn('[QL] native Google login failed:', m);
      if (/cancel|dismiss/i.test(m)) return;                       // user backed out — no error UI
      if (/no credential|no.*account/i.test(m)) throw new Error('No Google account on this phone yet — add one in Android Settings, or sign in with email below.');
      throw new Error('Google sign-in didn’t complete on this device. You can sign in with email instead.');
    }
    const idToken = res && res.result && res.result.idToken;
    if (!idToken) throw new Error('Google sign-in did not complete. Please try again.');
    const cred = c.authm.GoogleAuthProvider.credential(idToken);
    const fbres = await c.authm.signInWithCredential(c.auth, cred);
    const u = fbres.user;
    await activateSession({ uid: u.uid, email: u.email || '', username: u.displayName || (u.email || 'You').split('@')[0], provider: 'cloud' }, { adoptGuest: true });
    return;   // no console logging of account identity — never log a uid/email
  }

  // Use browserPopupRedirectResolver explicitly so the popup works inside TWA
  // (Android Chrome Custom Tab) without falling back to a full-page redirect.
  // signInWithRedirect is intentionally avoided: TWA environments don't preserve
  // sessionStorage across redirects, causing "missing initial state" errors.
  const resolver = c.authm.browserPopupRedirectResolver;
  try {
    const res = await c.authm.signInWithPopup(c.auth, provider, resolver);
    const u = res.user;
    await activateSession({ uid: u.uid, email: u.email || '', username: u.displayName || (u.email || 'You').split('@')[0], provider: 'cloud' }, { adoptGuest: true });
  } catch (e) {
    const code = (e && e.code) || '';
    // Popup unavailable (blocked, or a browser that can't open one): fall back to a
    // full-page redirect. The browser navigates to Google, then returns to the app,
    // and getRedirectResult() inside ensureCloud() completes the sign-in on reload.
    if (/popup-blocked|operation-not-supported-in-this-environment|web-storage-unsupported/i.test(code)) {
      try {
        await c.authm.signInWithRedirect(c.auth, provider, resolver);
        return;   // page navigates away here; resumes after the redirect
      } catch (e2) {
        throw new Error('Google sign-in is unavailable in this browser. Please use email/password.');
      }
    }
    throw e;   // popup-closed-by-user, network, etc. → surface a real message
  }
}
async function doEmailAuth(mode, f) {
  if (CLOUD_ENABLED) {
    const c = await ensureCloud();
    if (mode === 'signup') {
      const cred = await c.authm.createUserWithEmailAndPassword(c.auth, f.email, f.password);
      if (f.username) { try { await c.authm.updateProfile(cred.user, { displayName: f.username }); } catch (e) { } }
      await activateSession({ uid: cred.user.uid, email: f.email, username: f.username || f.email.split('@')[0], provider: 'cloud' }, { adoptGuest: true });
    } else {
      const cred = await c.authm.signInWithEmailAndPassword(c.auth, f.id, f.password);
      const u = cred.user;
      await activateSession({ uid: u.uid, email: u.email || '', username: u.displayName || (u.email || 'You').split('@')[0], provider: 'cloud' });
    }
  } else {
    const user = mode === 'signup' ? await localSignUp(f) : await localSignIn(f);
    await activateSession(user, { adoptGuest: mode === 'signup' });
  }
}

/* ---- failure throttles (sliding window per localStorage key) ----
   Client-side brute-force protection: sign-in (Firebase Auth also rate-limits
   server-side) and shared-list join codes (guessing codes = trying keys). */
function mkThrottle(key, max, windowMs) {
  const fails = () => {
    let f; try { f = JSON.parse(localStorage.getItem(key)) || []; } catch (e) { f = []; }
    const now = Date.now(); f = (Array.isArray(f) ? f : []).filter(t => now - t < windowMs);
    try { localStorage.setItem(key, JSON.stringify(f)); } catch (e) { }
    return f;
  };
  return {
    blocked() { const f = fails(); return f.length < max ? 0 : Math.max(0, windowMs - (Date.now() - f[0])); },  // ms until the oldest attempt expires
    recordFail() { const f = fails(); f.push(Date.now()); try { localStorage.setItem(key, JSON.stringify(f)); } catch (e) { } },
    reset() { try { localStorage.removeItem(key); } catch (e) { } },
  };
}
const signinThrottle = mkThrottle('quicklist.rl', 5, 50 * 60 * 1000);      // 5 fails / 50 min
const joinThrottle = mkThrottle('quicklist.rljoin', 8, 10 * 60 * 1000);   // 8 wrong codes / 10 min
const resetThrottle = mkThrottle('quicklist.rlreset', 3, 15 * 60 * 1000); // 3 reset emails / 15 min
const rlBlocked = () => signinThrottle.blocked();
const rlRecordFail = () => signinThrottle.recordFail();
const rlReset = () => signinThrottle.reset();
const throttleMins = ms => { const m = Math.ceil(ms / 60000); return `${m} ${m === 1 ? tr('minute') : tr('minutes')}`; };
const rlMessage = ms => tr('Too many sign-in attempts. Try again in {t}.').replace('{t}', throttleMins(ms));

/* Last identifier that signed in successfully on THIS device. Only the email or
   username — never the password, and never anything the browser's own password
   manager doesn't already keep. Wiped when the account is deleted. */
const LAST_ID_KEY = 'quicklist.lastid';
const lastLoginId = () => { try { return String(localStorage.getItem(LAST_ID_KEY) || '').slice(0, MAX.email); } catch (e) { return ''; } };
const rememberLoginId = v => { try { v ? localStorage.setItem(LAST_ID_KEY, String(v).slice(0, MAX.email)) : localStorage.removeItem(LAST_ID_KEY); } catch (e) { } };

/* ---- account deletion (right to be forgotten) ---- */
async function deleteAccount() {
  const cur = session; if (!cur) return;
  try {
    if (cur.provider === 'cloud') {
      const c = await ensureCloud();
      try { await c.fs.deleteDoc(c.fs.doc(c.db, 'users', cur.uid)); } catch (e) { }        // list data
      try { await c.fs.deleteDoc(c.fs.doc(c.db, 'profiles', cur.uid)); } catch (e) { }     // registration record
      try { await c.fs.deleteDoc(c.fs.doc(c.db, 'leaderboard', cur.uid)); } catch (e) { }  // ranking entry
      if (c.auth.currentUser) await c.authm.deleteUser(c.auth.currentUser);                // the auth identity
    } else {
      const accts = readAccounts(); delete accts[cur.uid]; writeAccounts(accts);
    }
    if (cloudUnsub) { cloudUnsub(); cloudUnsub = null; }
    try { localStorage.removeItem(dataKeyFor(cur.uid)); } catch (e) { }                // wipe local copy
    rememberLoginId('');                                                               // and the remembered sign-in address
    session = null; saveSession(null);
    state = load(); refreshAccountUI(); closeSheet(); showHome(false);
    toast(tr('Account deleted'));
  } catch (e) {
    if (e && e.code === 'auth/requires-recent-login') {
      closeSheet(); await endSession(); showHome(false);
      toast(tr('Please sign in again, then delete your account'));
    } else toast(tr('Could not delete account — try again'));
  }
}

/* ---- account UI ---- */
function refreshAccountUI() {
  const a = $('#avatar'); if (!a) return;
  if (session) { a.textContent = initials(session); a.classList.add('signed'); }
  else { a.innerHTML = I.person; a.classList.remove('signed'); }
}
/* A field with a floating label. Placeholder-only forms lose the label the
   moment you start typing — on a login form that is exactly when you most need
   to know which box you are in. The label starts where the placeholder was and
   slides up on focus/fill (CSS: .fld / :placeholder-shown), so the sheet stays
   as clean as before but never leaves an unlabelled box behind.
   `placeholder=" "` (a space) is required — :placeholder-shown is what drives it. */
function fld(label, attrs, extra = '') {
  return `<label class="fld${extra ? ' fld-pw' : ''}">
      <input class="field" placeholder=" " ${attrs}>
      <span class="fld-label">${esc(label)}</span>${extra}
    </label>`;
}
// A FUNCTION, not a const string: a module-level template literal would call
// tr() before boot() picks the language and freeze the label in English.
const pwEye = () => `<button type="button" class="pw-eye" data-auth="toggle-pw" aria-label="${esc(tr('Show password'))}" aria-pressed="false">${I.eye}</button>`;

function openAccountSheet() {
  if (session) return openProfileSheet();
  const signup = authMode === 'signup';
  pwFails = 0;                 // a freshly opened sheet is a fresh attempt
  // Sign-in is the one form where re-typing your email every time is pure
  // friction, so the last identifier that actually worked on this device comes
  // back prefilled (never the password). It survives sign-out on purpose —
  // signing back in is the common case — and is wiped when the account is
  // deleted. Sign-up starts blank: a new account is a different person.
  const remembered = signup ? '' : lastLoginId();
  const idLabel = signup ? tr('Email') : (CLOUD_ENABLED ? tr('Email') : tr('Email or username'));
  openSheet(`
    <h2 class="sheet-title">${esc(signup ? tr('Create your account') : tr('Welcome back'))}</h2>
    <p class="sheet-sub">${esc(CLOUD_ENABLED ? (signup ? tr('Save your lists and pick up where you left off on any device.') : tr('Sign in to get your lists back on this device.')) : tr('Keep your lists behind a login on this device. Add cloud config for cross-device sync.'))}</p>
    <button class="btn-google" data-auth="google">${GOOGLE_G}<span>${esc(tr('Continue with Google'))}</span></button><div class="auth-or"><span>${esc(tr('or'))}</span></div>
    <form id="auth-form" class="auth-form" autocomplete="on" novalidate>
      ${signup ? fld(tr('Username'), `name="username" autocomplete="username" enterkeyhint="next" maxlength="30"`) : ''}
      <!-- NEVER name this field "id": on a <form>, named controls shadow the
           form's own .id property, so e.target.id stopped matching "auth-form"
           in the submit handler — the form then submitted natively (page reload,
           credentials leaked into the URL) and login silently broke. -->
      ${fld(idLabel, `name="login" type="${signup ? 'email' : 'text'}" value="${esc(remembered)}" autocomplete="${signup ? 'email' : 'username'}" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" maxlength="${MAX.email}" ${signup || CLOUD_ENABLED ? 'inputmode="email"' : ''}`)}
      ${fld(signup ? tr('Password (8+ characters)') : tr('Password'), `name="password" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" enterkeyhint="${signup ? 'done' : 'go'}" maxlength="${MAX.pw}"`, pwEye())}
      <p class="caps-hint" id="caps-hint" hidden>${I.warn}<span>${esc(tr('Caps Lock is on'))}</span></p>
      <p class="auth-error" id="auth-error" role="alert"></p>
      <button class="btn btn-c btn-block btn-load" type="submit" id="auth-submit" style="--c:#5A63E0;--on:#fff"><span class="btn-txt">${esc(signup ? tr('Create account') : tr('Sign in'))}</span></button>
    </form>
    <div class="auth-links">
      <button class="link" data-auth="toggle">${esc(signup ? tr('Have an account? Sign in') : tr('New here? Create an account'))}</button>
      ${signup ? '' : `<button class="link" data-auth="forgot">${esc(tr('Forgot password?'))}</button>`}
    </div>
    <button class="btn btn-ghost btn-block" data-auth="guest">${esc(tr('Continue without an account'))}</button>
    <p class="auth-foot">${I.shield}<span>${esc(CLOUD_ENABLED ? tr('Passwords are handled by Google Firebase — never stored in plain text.') : tr('Passwords are hashed on your device (PBKDF2) — never stored in plain text.'))}</span></p>
  `);
  // Land the cursor where there is actually something to type: the password
  // when the address came back prefilled, the address otherwise. Skipped on
  // touch devices, where forcing focus throws the keyboard over the sheet
  // before the user has even read it.
  autoFocusField(remembered ? 'password' : (signup ? 'username' : 'login'));
}
/* Focus a named field once the sheet's open transition has started. Pointer-
   coarse devices (phones) are left alone on purpose: there, the on-screen
   keyboard would cover the form the instant it appears.
   setTimeout rather than requestAnimationFrame: rAF is suspended while the page
   isn't rendering, so a sheet opened from a background tab would come back with
   no cursor in it at all. */
function autoFocusField(name) {
  if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) return;
  setTimeout(() => {
    const el = document.querySelector('.sheet [name="' + name + '"]');
    if (el) try { el.focus(); } catch (e) { }
  }, 60);
}
function openProfileSheet() {
  const isCloud = session.provider === 'cloud';
  openSheet(`
    <div class="acct-head"><span class="acct-avatar">${esc(initials(session))}</span>
      <div class="acct-id"><div class="acct-name">${esc(session.username || 'You')}</div>${session.email ? `<div class="acct-mail">${esc(session.email)}</div>` : ''}</div></div>
    <div class="sync-badge ${isCloud ? 'on' : ''}">${isCloud ? I.cloudOn + '<span>Synced across your devices</span>' : I.device + '<span>Saved on this device</span>'}</div>
    <div class="menu-list">
      ${isCloud ? `<button class="menu-item" data-auth="sync">${I.refresh} Sync now</button>` : ''}
      <button class="menu-item" data-auth="signout">${I.signout} Sign out</button>
      <div class="menu-sep"></div>
      <button class="menu-item danger" data-auth="delete-account">${I.trash} Delete account</button>
    </div>
    ${!isCloud && CLOUD_ENABLED ? `<p class="auth-foot">${I.shield}<span>This account is on this device only. Sign in with Google or a cloud email account for cross-device sync.</span></p>` : ''}
  `);
}
/* ---- Settings ---- */
function openSettingsSheet() {
  const th = settings.theme;   // NOT `t`: that would shadow the tr() translator
  const opt = (val, icon, label) => `<button class="seg-btn ${th === val ? 'on' : ''}" data-set-theme="${val}">${icon}<span>${esc(label)}</span></button>`;
  const langNative = I18N ? I18N.meta().native : 'English';
  openSheet(`
    <h2 class="sheet-title">${esc(tr('Settings'))}</h2>
    <p class="sheet-sub">${esc(tr('Personalise QuickList on this device.'))}</p>
    <p class="field-label">${esc(tr('Appearance'))}</p>
    <div class="seg seg-theme">
      ${opt('system', I.monitor, tr('System'))}
      ${opt('light', I.sun, tr('Light'))}
      ${opt('dark', I.moon, tr('Dark'))}
    </div>
    <div class="set-list">
      <button class="set-row set-row-btn" data-auth="open-language">
        <div class="set-label"><div class="set-title">${esc(tr('Language'))}</div><div class="set-desc">${esc(tr('Choose the language for the whole app.'))}</div></div>
        <span class="set-value">${esc(langNative)}${I.chev}</span>
      </button>
      <div class="set-row">
        <div class="set-label"><div class="set-title">${esc(tr('Haptic feedback'))}</div><div class="set-desc">${esc(tr('Subtle vibrations on taps and actions.'))}</div></div>
        <button class="toggle ${settings.haptics ? 'on' : ''}" data-auth="toggle-haptics" role="switch" aria-checked="${settings.haptics}" aria-label="${esc(tr('Haptic feedback'))}"></button>
      </div>
      <div class="set-row">
        <div class="set-label"><div class="set-title">${esc(tr('Show me on the global ranking'))}</div><div class="set-desc">${esc(tr('Shares only your display name and score — never your email or list contents.'))}${CLOUD_ENABLED ? '' : ' ' + esc(tr('Needs an account with cloud sync.'))}</div></div>
        <button class="toggle ${settings.leaderboard ? 'on' : ''}" data-auth="toggle-leaderboard" role="switch" aria-checked="${settings.leaderboard}" aria-label="${esc(tr('Show me on the global ranking'))}"></button>
      </div>
    </div>
    <button class="btn btn-ghost btn-block" style="margin-top:14px" data-auth="close">${I.check}<span>${esc(tr('Done'))}</span></button>
    <p class="auth-foot">${I.shield}<span>${esc(tr('Settings stay on this device and are never uploaded.'))}</span></p>
  `);
}

/* ---- Language picker ----
   Each language is listed in its OWN script (Italiano, 日本語, العربية) because
   that is what a speaker of it recognises; the English name sits underneath as
   a secondary line for anyone who landed here by accident and needs to get
   back. Selecting applies immediately — see the data-set-lang handler. */
function openLanguageSheet() {
  const cur = I18N ? I18N.current() : 'en';
  const rows = (I18N ? I18N.langs() : []).map(l => `
    <button class="lang-row ${l.code === cur ? 'on' : ''}" data-set-lang="${esc(l.code)}" lang="${esc(l.code)}">
      <span class="lang-names">
        <span class="lang-native" dir="auto">${esc(l.native)}</span>
        <span class="lang-en">${esc(tr(l.english))}</span>
      </span>
      ${l.code === cur ? `<span class="lang-check">${I.check}</span>` : ''}
    </button>`).join('');
  openSheet(`
    <h2 class="sheet-title">${esc(tr('Language'))}</h2>
    <p class="sheet-sub">${esc(tr('Applies straight away. Anything not yet translated stays in English.'))}</p>
    <div class="lang-list">${rows}</div>
    <button class="btn btn-ghost btn-block" style="margin-top:14px" data-auth="close">${I.check}<span>${esc(tr('Done'))}</span></button>
  `);
}

/* ---- Achievements (its own full-height screen: Badges + Ranking) ---- */
let achvTab = 'badges';
function badgeCardHTML(b) {
  const earned = badgeEarned(b);
  const pct = Math.round(badgeValue(b) / b.goal * 100);
  return `<div class="badge-card ${earned ? 'earned' : 'locked'}">
    ${earned ? `<span class="badge-check">${I.check}</span>` : ''}
    <span class="badge-ic">${b.icon}</span>
    <span class="badge-name">${esc(tr(b.name))}</span>
    <span class="badge-desc">${esc(tr(b.desc))}</span>
    ${earned ? '' : `<span class="badge-prog"><i style="width:${pct}%"></i></span>`}
  </div>`;
}
function badgesHTML() {
  // Grouped by category with a small section header + per-section earned count.
  return BADGE_CATS.map(cat => {
    const items = BADGES.filter(b => b.cat === cat.id);
    if (!items.length) return '';
    const got = items.filter(badgeEarned).length;
    return `<div class="badge-cat">
      <div class="badge-cat-head"><span>${esc(tr(cat.label))}</span><span class="badge-cat-count">${got}/${items.length}</span></div>
      <div class="badge-grid">${items.map(badgeCardHTML).join('')}</div>
    </div>`;
  }).join('');
}
function rankingHTML() {
  if (!CLOUD_ENABLED || !session || session.provider !== 'cloud') {
    return `<div class="rank-empty">${session
      ? 'This account is saved on this device only.<br>Sign in with Google or a cloud email account to join the global ranking.'
      : 'Sign in to climb the leaderboard and compete with QuickList players everywhere.'}<br><br>
      <button class="btn btn-c" style="--c:#5A63E0;--on:#fff" data-auth="go-signin">${session ? 'Manage account' : 'Sign in to compete'}</button></div>`;
  }
  return `${settings.leaderboard ? '' : `<p class="rank-empty" style="padding:6px 10px 14px">You're hidden from the ranking — turn it on in Settings.</p>`}
    <div class="rank-list" id="rank-list"><div class="rank-empty">Loading the leaderboard…</div></div>`;
}
function fillRanking() {
  if (!CLOUD_ENABLED || !session || session.provider !== 'cloud') return;
  fetchLeaderboard(100).then(rows => {
    const el = $('#rank-list'); if (!el) return;
    const medals = ['🥇', '🥈', '🥉'];
    if (!rows.length) { el.innerHTML = `<div class="rank-empty">No one's on the board yet — be the first!<br>Your points: <b>${points().toLocaleString()}</b></div>`; return; }
    el.innerHTML = rows.map((r, i) => {
      const me = r.uid === session.uid, rank = i + 1;
      const av = (cleanText(r.name || '?', MAX.user).trim()[0] || '?').toUpperCase();
      return `<div class="rank-row ${me ? 'me' : ''}">
        <span class="rank-num ${rank <= 3 ? 'top' : ''}">${rank <= 3 ? medals[rank - 1] : rank}</span>
        <span class="rank-av">${esc(av)}</span>
        <span class="rank-id"><div class="rank-name">${esc(r.name || 'Anonymous')}${me ? ' · you' : ''}</div><div class="rank-sub">${(r.badges || 0)} badges · ${(r.completed || 0)} completed</div></span>
        <span class="rank-pts">${(r.points || 0).toLocaleString()}</span>
      </div>`;
    }).join('');
  }).catch(() => { const el = $('#rank-list'); if (el) el.innerHTML = `<div class="rank-empty">Couldn't load the ranking right now — check your connection and try again.</div>`; });
}
function openAchievementsSheet() {
  const tab = achvTab;
  openSheet(`
    <div class="achv-head">
      <div class="stat-points"><b>${points().toLocaleString()}</b><span>points</span><span class="stat-level">Level ${levelOf()}</span></div>
      <p class="achv-sub">${earnedCount()} of ${BADGES.length} badges unlocked${(statsOf().streak || 0) > 1 ? ` · 🔥 ${statsOf().streak}-day streak` : ''}</p>
    </div>
    <div class="seg seg-ico">
      <button class="seg-btn ${tab === 'badges' ? 'on' : ''}" data-achv-tab="badges">${I.medal}<span>Badges</span></button>
      <button class="seg-btn ${tab === 'ranking' ? 'on' : ''}" data-achv-tab="ranking">${I.trophy}<span>Ranking</span></button>
    </div>
    <div id="achv-body">${tab === 'badges' ? badgesHTML() : rankingHTML()}</div>
  `, { tall: true });
  if (tab === 'ranking') fillRanking();
}
function setAchvTab(tab) {
  achvTab = tab;
  const body = $('#achv-body'); if (!body) return;
  body.innerHTML = tab === 'badges' ? badgesHTML() : rankingHTML();
  [...document.querySelectorAll('[data-achv-tab]')].forEach(b => b.classList.toggle('on', b.dataset.achvTab === tab));
  if (tab === 'ranking') fillRanking();
}

async function handleAuth(kind) {
  if (kind === 'toggle') { authMode = authMode === 'signin' ? 'signup' : 'signin'; return openAccountSheet(); }
  if (kind === 'close') return closeSheet();
  if (kind === 'open-language') return openLanguageSheet();
  if (kind === 'go-signin') { authMode = 'signin'; return openAccountSheet(); }
  if (kind === 'toggle-haptics') { settings.haptics = !settings.haptics; saveSettings(); buzz(12); return openSettingsSheet(); }
  if (kind === 'toggle-leaderboard') {
    settings.leaderboard = !settings.leaderboard; saveSettings();
    if (settings.leaderboard) { publishLeaderboard(); toast(tr('You\'re on the ranking')); }
    else { removeFromLeaderboard(); toast(tr('Hidden from the ranking')); }
    return openSettingsSheet();
  }
  if (kind === 'guest') { closeSheet(); return; }
  if (kind === 'signout') { closeSheet(); endSession().then(() => { showHome(false); toast(tr('Signed out')); }); return; }
  if (kind === 'sync') {
    try { const r = await cloudPull(session.uid); if (r) { state = mergeStates(r, state); writeData(activeKey(), state); cloudPush(); rerender(); } toast(tr('Synced')); }
    catch (e) { toast(tr('Could not sync right now')); }
    return;
  }
  if (kind === 'forgot') {
    if (!CLOUD_ENABLED) { setAuthError(tr('Password reset needs cloud sync. A device account can only be replaced with a new one.')); return; }
    // Carry over whatever they already typed (or last signed in with) — being
    // asked for the same address twice is the most annoying part of a reset.
    const typed = ($('#auth-form') && new FormData($('#auth-form')).get('login')) || '';
    openForgotSheet(String(typed).trim() || lastLoginId());
    return;
  }
  if (kind === 'resend') { return resendReset(); }
  if (kind === 'toggle-pw') {
    const wrap = $('.fld-pw'); if (!wrap) return;
    const inp = wrap.querySelector('input'), btn = wrap.querySelector('.pw-eye');
    const show = inp.type === 'password';
    // Keep the caret where it was: switching `type` resets selection in some
    // engines, and losing your place mid-password is worse than not seeing it.
    const pos = inp.selectionStart;
    inp.type = show ? 'text' : 'password';
    try { inp.setSelectionRange(pos, pos); } catch (e) { }
    btn.innerHTML = show ? I.eyeOff : I.eye;
    btn.setAttribute('aria-pressed', show ? 'true' : 'false');
    btn.setAttribute('aria-label', show ? tr('Hide password') : tr('Show password'));
    return;
  }
  if (kind === 'back-to-signin') { authMode = 'signin'; openAccountSheet(); return; }
  if (kind === 'google') {
    if (!CLOUD_ENABLED) { setAuthError('Google sign-in needs cloud setup (one-time). You can still use a device account below.'); return; }
    if (isOffline()) { setAuthError(tr(OFFLINE_MSG)); return; }
    const blk = rlBlocked(); if (blk) { setAuthError(rlMessage(blk)); return; }
    setAuthBusy(true);
    try { await doGoogle(); rlReset(); closeSheet(); showHome(false); toast(tr('Signed in with Google')); }
    catch (e) { rlRecordFail(); setAuthError(humanAuthError(e)); }
    setAuthBusy(false);
  }
  if (kind === 'delete-account') {
    return openSheet(`
      <h2 class="sheet-title">Delete account?</h2>
      <p class="sheet-sub">This permanently removes your account and all its lists from the database. This can't be undone.</p>
      <div class="sheet-actions">
        <button class="btn btn-soft" data-auth="cancel-delete">Keep my account</button>
        <button class="btn btn-danger" data-auth="confirm-delete">Delete forever</button>
      </div>`);
  }
  if (kind === 'cancel-delete') { closeSheet(); return; }
  if (kind === 'confirm-delete') { await deleteAccount(); return; }
}
/* ---- sign-up validation (standard, like a normal app): valid email, a strong
   enough password, and no offensive words in the username/email. The profanity
   filter de-leets (sh1t→shit, c@zzo→cazzo) then substring-matches a curated
   EN+IT word list. */
const WEAK_PW = ['password', 'password1', '12345678', '123456789', '1234567890', '11111111', '00000000', 'qwertyui', 'qwerty123', 'iloveyou', 'letmein1', 'abc12345', 'football', 'baseball', 'sunshine', 'princess', 'dragon12', 'monkey12', '11223344', 'aaaaaaaa'];
const PROFANITY = [
  'fuck', 'shit', 'bitch', 'cunt', 'asshole', 'motherfucker', 'bullshit', 'dickhead', 'pussy', 'whore', 'slut', 'faggot', 'nigger', 'nigga', 'retard', 'rapist', 'cumshot', 'blowjob', 'wanker', 'bollocks', 'jerkoff', 'dumbass', 'jackass', 'bastard',
  'cazzo', 'merda', 'stronzo', 'stronza', 'puttana', 'troia', 'vaffanculo', 'vaffa', 'coglione', 'frocio', 'froci', 'mignotta', 'minchia', 'zoccola', 'inculo', 'ricchione', 'succhiacazzi', 'testadicazzo'
];
function deLeet(s) {
  return String(s == null ? '' : s).toLowerCase()
    .replace(/[@4]/g, 'a').replace(/3/g, 'e').replace(/[1!|]/g, 'i').replace(/0/g, 'o').replace(/[5$]/g, 's').replace(/7/g, 't')
    .replace(/[^a-z]/g, '');
}
function hasProfanity(s) { const n = deLeet(s); return n.length > 0 && PROFANITY.some(w => n.includes(w)); }
/* Returns [message, offending field name] so the caller can put the cursor
   straight into the box that needs fixing, or null when everything is fine. */
function validateSignup(f) {
  const u = (f.username || '').trim(), email = (f.email || '').trim(), pw = f.password || '';
  if (u.length < 2) return [tr('Choose a username (at least 2 characters).'), 'username'];
  if (u.length > 30) return [tr('Username is too long (max 30 characters).'), 'username'];
  if (!/[a-zA-Z0-9]/.test(u)) return [tr('Username must contain letters or numbers.'), 'username'];
  if (hasProfanity(u)) return [tr('Please choose a username without offensive words.'), 'username'];
  if (CLOUD_ENABLED || email) {
    if (!EMAIL_RE.test(email)) return [tr('Enter a valid email address.'), 'login'];
    if (email.length > MAX.email) return [tr('That email address is too long.'), 'login'];
    if (hasProfanity(email.split('@')[0])) return [tr('Please use an email without offensive words.'), 'login'];
  }
  if (pw.length < 8) return [tr('Password must be at least 8 characters.'), 'password'];
  if (pw.length > MAX.pw) return [tr('That password is too long.'), 'password'];
  if (!/[a-zA-Z]/.test(pw)) return [tr('Password must include at least one letter.'), 'password'];
  if (WEAK_PW.includes(pw.toLowerCase())) return [tr('That password is too common — choose a stronger one.'), 'password'];
  return null;
}

async function handleAuthSubmit(form) {
  if (authBusy) return;
  const fd = new FormData(form);
  const mode = authMode;
  const f = mode === 'signup'
    ? { username: (fd.get('username') || '').trim(), email: (fd.get('login') || '').trim(), password: fd.get('password') || '' }
    : { id: (fd.get('login') || '').trim(), password: fd.get('password') || '' };
  if (mode === 'signup') { const err = validateSignup(f); if (err) { setAuthError(err[0], err[1]); return; } }
  if (mode === 'signin') {
    // Say which box is empty instead of bouncing them off the server with a
    // generic "wrong email or password" they can't act on.
    if (!f.id) { setAuthError(CLOUD_ENABLED ? tr('Enter your email.') : tr('Enter your email or username.'), 'login'); return; }
    if (!f.password) { setAuthError(tr('Enter your password.'), 'password'); return; }
    const blk = rlBlocked(); if (blk) { setAuthError(rlMessage(blk)); return; }
  }
  // Offline is not a credentials problem: a round trip that can only fail costs
  // the user a retry AND burns one of their five attempts before the lockout.
  if (CLOUD_ENABLED && isOffline()) { setAuthError(tr(OFFLINE_MSG)); return; }
  setAuthError(''); setAuthBusy(true);
  try {
    await doEmailAuth(mode, f);
    if (mode === 'signin') rlReset();
    rememberLoginId(mode === 'signup' ? f.email : f.id);
    closeSheet(); showHome(false); toast(mode === 'signup' ? tr('Account created') : tr('Signed in'));
  }
  // A wrong password is the overwhelmingly common failure, so land the cursor
  // there — but never on a rate-limit/network error, where retyping won't help.
  catch (e) {
    if (mode === 'signin') rlRecordFail();
    const code = (e && e.code) || '';
    const pwField = AUTH_FAIL_CODES.includes(code) || (e && e.message === AUTH_FAIL_MSG);
    setAuthError(humanAuthError(e), pwField ? 'password' : '');
    // Two rejected passwords in a row is the point where "try again" stops
    // being useful advice. Surface the reset link right under the error, where
    // they are already looking, instead of leaving them to find it themselves.
    if (pwField && mode === 'signin') offerReset();
  }
  setAuthBusy(false);
}
/* After repeated credential failures, promote "Forgot password?" from a quiet
   link at the bottom of the sheet to a suggestion attached to the error. Only
   from the second failure on: offering it after one typo is noise. */
let pwFails = 0;
function offerReset() {
  if (++pwFails < 2 || !CLOUD_ENABLED) return;
  const el = $('#auth-error'); if (!el || el.querySelector('.auth-nudge')) return;
  el.insertAdjacentHTML('beforeend',
    `<button type="button" class="link auth-nudge" data-auth="forgot">${esc(tr('Reset your password'))}</button>`);
}
/* ---- forgot password ----
   Three deliberate choices here. (1) The sheet does not close on success: a
   toast that vanishes is the wrong place to say "now go and check your inbox",
   and people need to re-read the address they typed. (2) The confirmation is
   worded so it never reveals whether the address is registered (same rule as
   AUTH_FAIL_MSG). (3) Resend is offered, but on a cooldown — the real reason a
   link "doesn't arrive" is usually the spam folder, so say that first. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
let resetEmail = '';           // address the last link was sent to (for Resend)
let resendAt = 0;              // timestamp the Resend button unlocks
function openForgotSheet(prefill = '') {
  openSheet(`
    <h2 class="sheet-title">${esc(tr('Reset your password'))}</h2>
    <p class="sheet-sub">${esc(tr('Enter the email you signed up with and we\'ll send you a link to choose a new password.'))}</p>
    <form id="reset-form" class="auth-form" novalidate>
      ${fld(tr('Email'), `name="email" type="email" value="${esc(prefill)}" autocomplete="email" inputmode="email" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="send" maxlength="${MAX.email}"`)}
      <p class="auth-error" id="reset-error" role="alert"></p>
      <button class="btn btn-c btn-block btn-load" type="submit" id="reset-submit" style="--c:#5A63E0;--on:#fff"><span class="btn-txt">${esc(tr('Send reset link'))}</span></button>
    </form>
    <button class="btn btn-ghost btn-block" style="margin-top:8px" data-auth="back-to-signin">${esc(tr('Back to sign in'))}</button>
    <p class="auth-foot">${I.shield}<span>${esc(tr('The link works once and expires after an hour. Your current password keeps working until you choose a new one.'))}</span></p>
  `);
  autoFocusField('email');
}
function openResetSentSheet(email) {
  resetEmail = email;
  resendAt = Date.now() + 30000;
  openSheet(`
    <div class="auth-done">
      <span class="auth-done-ic">${I.mailSent}</span>
      <h2 class="sheet-title">${esc(tr('Check your inbox'))}</h2>
      <p class="sheet-sub">${tr('If {email} has a QuickList account, a link to set a new password is on its way.').replace('{email}', `<b class="auth-mail">${esc(email)}</b>`)}</p>
      <p class="auth-tip">${esc(tr('It can take a minute to arrive. If you don\'t see it, look in your spam folder.'))}</p>
    </div>
    <button class="btn btn-c btn-block" data-auth="back-to-signin" style="--c:#5A63E0;--on:#fff">${esc(tr('Back to sign in'))}</button>
    <div class="auth-links auth-links-c"><button class="link" id="resend-btn" data-auth="resend"></button></div>
  `);
  tickResend();
}
/* Self-cleaning countdown: it stops as soon as its own button leaves the DOM,
   so closing the sheet can never leave a timer running. */
function tickResend() {
  const btn = document.getElementById('resend-btn');
  if (!btn) return;
  const left = Math.ceil((resendAt - Date.now()) / 1000);
  if (left > 0) {
    btn.textContent = tr('Send it again in {n}s').replace('{n}', left);
    btn.disabled = true; btn.classList.add('link-off');
    setTimeout(tickResend, 500);
  } else {
    btn.textContent = tr('Send it again');
    btn.disabled = false; btn.classList.remove('link-off');
  }
}
async function resendReset() {
  if (!resetEmail || Date.now() < resendAt) return;
  const btn = document.getElementById('resend-btn');
  if (isOffline()) { toast(tr(OFFLINE_MSG)); return; }
  const blk = resetThrottle.blocked();
  if (blk) { if (btn) { btn.textContent = tr('Too many reset emails. Try again in {t}.').replace('{t}', throttleMins(blk)); btn.disabled = true; btn.classList.add('link-off'); } return; }
  if (btn) { btn.textContent = tr('Sending…'); btn.disabled = true; btn.classList.add('link-off'); }
  const e = await sendReset(resetEmail);
  if (e) {
    // Don't claim it went out when it didn't — let them try again straight away.
    toast(humanAuthError(e));
    resendAt = 0; tickResend();
    return;
  }
  resendAt = Date.now() + 30000;
  toast(tr('Sent again'));
  tickResend();
}
/* Sends the link and swallows "user-not-found" — answering differently for an
   unknown address would turn this form into an account-existence oracle. */
async function sendReset(email) {
  try {
    const c = await ensureCloud();
    resetThrottle.recordFail();   // count every request, sent or not
    await c.authm.sendPasswordResetEmail(c.auth, email);
    return null;
  } catch (e) {
    if (((e && e.code) || '') === 'auth/user-not-found') return null;
    return e;
  }
}
async function handleResetSubmit(form) {
  const email = (new FormData(form).get('email') || '').trim();
  const err = document.getElementById('reset-error');
  const fail = m => { if (err) { err.innerHTML = I.warn + '<span>' + esc(m) + '</span>'; } shakeForm(form); const f = form.querySelector('[name="email"]'); if (f) f.focus(); };
  // Catch a mistyped address here rather than after a round trip that would
  // "succeed" silently (the anti-enumeration answer hides real typos).
  if (!email) return fail(tr('Enter the email you signed up with.'));
  if (!EMAIL_RE.test(email) || email.length > MAX.email) return fail(tr('That email address looks wrong.'));
  // Nothing can be sent without a connection, and "Check your inbox" for a mail
  // that was never sent is the one outcome this screen must never produce.
  if (isOffline()) return fail(tr(OFFLINE_MSG));
  // Reset emails cost nothing to request, so without a cap this form can be
  // used to flood someone's inbox from any device.
  const blk = resetThrottle.blocked();
  if (blk) return fail(tr('Too many reset emails. Try again in {t}.').replace('{t}', throttleMins(blk)));
  const btn = document.getElementById('reset-submit');
  if (btn) { btn.disabled = true; btn.classList.add('loading'); }
  const e = await sendReset(email);
  if (e) {
    fail(humanAuthError(e));
    if (btn) { btn.disabled = false; btn.classList.remove('loading'); }
    return;
  }
  openResetSentSheet(email);
}
/* An error nobody notices is an error that gets hit twice: the message now
   carries an icon, nudges the form, and puts the cursor back in the field that
   needs fixing (`field` = a name= attribute, when we know which one it was). */
function shakeForm(form) {
  if (!form) return;
  form.classList.remove('shake'); void form.offsetWidth; form.classList.add('shake');
  buzz(18);
}
function setAuthError(msg, field) {
  const el = $('#auth-error'); if (!el) return;
  el.innerHTML = msg ? I.warn + '<span>' + esc(msg) + '</span>' : '';
  if (!msg) return;
  const form = $('#auth-form');
  shakeForm(form);
  const f = form && field && form.querySelector('[name="' + field + '"]');
  if (f) { try { f.focus(); if (f.type !== 'password') f.select(); } catch (e) { } }
}
function setAuthBusy(b) {
  // The label stays put and a spinner fades in over it — swapping the text for
  // "Please wait…" made the button jump width mid-tap.
  authBusy = b; const btn = $('#auth-submit');
  if (btn) { btn.disabled = b; btn.classList.toggle('loading', !!b); }
  const g = $('.btn-google'); if (g) g.disabled = !!b;
}
/* Firebase codes that mean "those credentials don't work" and MUST all read the
   same, or the form turns into an account-existence oracle. `invalid-credential`
   and `invalid-login-credentials` are what a modern project returns once email
   enumeration protection is on — the older wrong-password / user-not-found pair
   still comes back from projects with it off. */
const AUTH_FAIL_CODES = ['auth/wrong-password', 'auth/user-not-found', 'auth/invalid-credential', 'auth/invalid-login-credentials'];
function humanAuthError(e) {
  const c = (e && e.code) || '';
  // The phone knows it has no connection before Firebase does, and "check your
  // connection" is the only useful thing to say — whatever code comes back.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return tr(OFFLINE_MSG);
  const map = {
    'auth/email-already-in-use': 'That email already has an account — try signing in.',
    'auth/invalid-email': 'That email address looks wrong.',
    'auth/missing-email': 'Enter your email.',
    'auth/missing-password': 'Enter your password.',
    'auth/weak-password': 'Password needs at least 8 characters.',
    'auth/password-does-not-meet-requirements': 'Password needs at least 8 characters.',
    'auth/too-many-requests': 'Too many attempts from this device. Wait a moment and try again.',
    'auth/user-disabled': 'This account has been disabled.',
    'auth/popup-closed-by-user': 'Sign-in was cancelled.',
    'auth/cancelled-popup-request': 'Sign-in was cancelled.',
    'auth/popup-blocked': 'Your browser blocked the Google window — allow pop-ups and try again.',
    'auth/network-request-failed': OFFLINE_MSG,
    'auth/timeout': OFFLINE_MSG,
    'auth/operation-not-allowed': 'Email sign-in is switched off for this app right now.',
    'auth/requires-recent-login': 'Please sign in again to confirm it\'s you.',
    'auth/quota-exceeded': 'QuickList is busy right now — try again in a minute.',
    'auth/internal-error': 'Something went wrong on our side — try again.',
  };
  AUTH_FAIL_CODES.forEach(k => { map[k] = AUTH_FAIL_MSG; });
  // The map holds English source strings (they ARE the translation keys), so
  // translating happens once, here, at display time — never at module load,
  // where the language isn't known yet.
  if (map[c]) return tr(map[c]);
  // An unmapped auth/* code must NOT fall through to e.message: that prints the
  // raw SDK string ("Firebase: Error (auth/xyz)."), which is untranslatable,
  // unactionable, and leaks the backend at the worst possible moment. Only a
  // message we raised ourselves — plain prose, no code — is worth showing.
  if (/^auth\//.test(c)) return tr('Something went wrong — try again.');
  const m = e && e.message;
  return tr(m && !/^Firebase:/.test(m) ? m : 'Something went wrong — try again.');
}
function initAuth() {
  if (!CLOUD_ENABLED) return;            // local/guest only — nothing async to do
  ensureCloud().then(c => {
    c.authm.onAuthStateChanged(c.auth, u => {
      if (u && u.isAnonymous) return;        // anonymous = shared-list access only, never an account session
      if (u) {
        if (!session || session.uid !== u.uid || session.provider !== 'cloud') {
          activateSession({ uid: u.uid, email: u.email || '', username: u.displayName || (u.email || 'You').split('@')[0], provider: 'cloud' }).then(() => rerender());
        } else cloudSubscribe();
      } else if (session && session.provider === 'cloud') {
        session = null; saveSession(null); state = load(); refreshAccountUI(); rerender();
      }
    });
  }).catch(() => { /* SDK blocked/offline — stay in local/guest mode */ });
}

/* ====================== 4. Router / Views ====================== */
const view = { name: 'home', id: null };
let histOK = true;
const pushNav = o => { if (histOK) try { history.pushState(o, ''); } catch (e) { histOK = false; } };
function navBack() { if (histOK) history.back(); else manualBack(); }
function manualBack() { if (sheetOpen()) return closeSheet(); if (view.name !== 'home') showHome(false); }
window.addEventListener('popstate', e => {
  if (sheetOpen()) return closeSheetNow();
  if (e.state && e.state.v === 'detail' && getList(e.state.id)) showDetail(e.state.id, false);
  else if (e.state && e.state.v === 'streak') showStreak(false);
  else showHome(false);
});

function showHome(push = false) {
  view.name = 'home'; view.id = null;
  document.body.classList.remove('fmt-on', 'view-detail', 'view-streak');
  document.body.classList.add('view-home');
  $('#page-detail').hidden = true;
  $('#page-streak').hidden = true;
  const h = $('#page-home'); h.hidden = false;
  h.style.animation = 'none'; void h.offsetWidth; h.style.animation = '';
  renderHome();
  requestAnimationFrame(() => { h.scrollTop = 0; updateScrollbar(); });
  if (push) pushNav({ v: 'home' });
}
function showDetail(id, push = true) {
  if (!getList(id)) return showHome(false);
  view.name = 'detail'; view.id = id;
  $('#page-home').hidden = true;
  $('#page-streak').hidden = true;
  const d = $('#page-detail'); d.hidden = false;
  d.style.animation = 'none'; void d.offsetWidth; d.style.animation = '';
  edClear(edEl()); pendingBg = null; applyAddbarBg();
  pendingPri = null; pendingDue = null; pendingRem = false; pendingPrice = null; renderPendChips();
  syncSend();
  document.body.classList.remove('fmt-on', 'view-home', 'view-streak');
  document.body.classList.add('view-detail');
  renderDetail();
  requestAnimationFrame(() => { d.scrollTop = 0; updateScrollbar(); });
  if (push) pushNav({ v: 'detail', id });
}
const rerender = () => view.name === 'detail' ? renderDetail() : view.name === 'streak' ? renderStreakPage() : renderHome();

// Open a list straight from an open sheet, deterministically. The old pattern
// (closeSheet() → history.back() → setTimeout → showDetail() → pushState) was a
// timing race: on a slow device the pushState could land before the back's
// popstate, leaving a phantom history entry, so the list's back button needed
// several taps to leave (the "can't exit a shared list" bug). Instead we remove
// the sheet's DOM now and REPLACE its single history entry with the detail entry
// — one atomic step, so back works on the first tap.
function openDetailFromSheet(id) {
  if (!getList(id)) return;
  if (sheetOpen()) {
    closeSheetNow();
    if (histOK) { try { history.replaceState({ v: 'detail', id }, ''); } catch (e) { histOK = false; } }
    showDetail(id, false);
  } else {
    showDetail(id);
  }
}

/* ====================== 5. Components (markup) ====================== */
const titleOr = l => l.title.trim();
const progress = l => { const t = l.items.length; return t ? l.items.filter(i => i.done).length / t : 1.1; };

// home ordering: pinned first, then chosen sort; with text + colour filters
function homeView() {
  let ls = state.lists.filter(l => !l.archived);   // archived lists live behind the footer
  if (state.filterColor) ls = ls.filter(l => l.color === state.filterColor);
  const q = norm(homeQuery);
  if (q) ls = ls.filter(l => norm(l.title).includes(q) || l.items.some(i => norm(i.text).includes(q)));
  const cmp = {
    recent: (a, b) => b.updatedAt - a.updatedAt,
    name: (a, b) => (a.title || '￿').localeCompare(b.title || '￿'),
    progress: (a, b) => progress(a) - progress(b),
    color: (a, b) => colorIndex(a.color) - colorIndex(b.color) || b.updatedAt - a.updatedAt,
  }[state.sort] || ((a, b) => b.updatedAt - a.updatedAt);
  ls.sort(cmp);
  ls.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)); // stable: pinned to front
  return ls;
}
function previewItems(l, q) {
  let its = l.items.slice();
  if (q) its.sort((a, b) => (norm(b.text).includes(q) ? 1 : 0) - (norm(a.text).includes(q) ? 1 : 0));
  return its.slice(0, 3);
}
const hl = (text, q) => q ? esc(text).replace(new RegExp(`(${reEsc(q)})`, 'ig'), '<mark>$1</mark>') : esc(text);

/* Inline text formatting for list items, stored as lightweight markers in the
   plain-text value (so it persists & syncs unchanged, with no data migration).
   EXTENSIBLE: add italic / strikethrough / etc. by adding one rule below and
   (optionally) one toolbar button — fmtText() and stripFmt() pick it up
   automatically. The text is ESCAPED first and tags are introduced only after,
   so user input can never inject HTML (XSS-safe). Rules are applied outer→inner
   so styles combine, e.g. **__both__** → <strong><u>both</u></strong>. */
const FORMAT_RULES = [
  // {c:#RRGGBB}coloured text{/c} — the hex is locked to exactly 6 hex digits by
  // the regex, so the value interpolated into the style attribute can only ever
  // be a colour (no style/HTML injection). Runs first so colour wraps cleanly
  // around bold/underline and vice versa.
  { re: /\{c:(#[0-9A-Fa-f]{6})\}([\s\S]+?)\{\/c\}/g, sub: '<span style="color:$1">$2</span>', plain: '$2' },
  { re: /\*\*([^*]+?)\*\*/g, tag: 'strong' },   // **bold**
  { re: /__([^_]+?)__/g,     tag: 'u' },         // __underline__
  // future, e.g.: { re: /~~([^~]+?)~~/g, tag: 's' }  // ~~strikethrough~~
];
function fmtText(s) {
  let h = esc(s);
  for (const r of FORMAT_RULES) h = h.replace(r.re, r.sub || `<${r.tag}>$1</${r.tag}>`);
  return h;
}
function stripFmt(s) {
  let t = String(s == null ? '' : s);
  for (const r of FORMAT_RULES) t = t.replace(r.re, r.plain || '$1');
  return t;
}

function ListCard(l) {
  const done = l.items.filter(i => i.done).length, total = l.items.length;
  const pct = total ? Math.round(done / total * 100) : 0;
  const t = titleOr(l), q = norm(homeQuery);
  return `<button class="card" style="--c:${l.color}" data-open="${l.id}" aria-label="${esc(t || 'Untitled list')}">
    <span class="card-top">
      <span class="swatch-dot">${l.pinned ? `<span class="pin-flag">${I.pin}</span>` : ''}${l.shared ? `<span class="share-flag" aria-label="Shared list">${I.users}</span>` : ''}</span>
      <span class="card-menu" data-menu="${l.id}" role="button" aria-label="List options">${I.dots}</span>
    </span>
    <span class="card-title ${t ? '' : 'untitled'}">${t ? hl(t, q) : esc(tr('Untitled'))}</span>
    ${total ? `<span class="card-preview">${previewItems(l, q).map(it =>
      `<span class="pl ${it.done ? 'done' : ''}">${hl(stripFmt(it.text), q)}</span>`).join('')}</span>` : ''}
    <span class="card-foot">
      <span class="card-bar"><i style="width:${pct}%"></i></span>
      <span class="card-count">${total ? `${done}/${total}` : 'empty'}</span>
    </span>
  </button>`;
}

/* Priority scale — colours picked from the identity palette so flags feel native */
const PRI = {
  1: { label: 'Low', color: '#2E97E8' },
  2: { label: 'Medium', color: '#E8A917' },
  3: { label: 'High', color: '#F2883E' },
  4: { label: 'Urgent', color: '#F2555A' },
};
/* Short human date for due chips: Today 18:00 · Tomorrow · Fri · 12 Aug */
function dueLabel(ts) {
  const d = new Date(ts), now = new Date();
  const sameDay = (a, b) => a.toDateString() === b.toDateString();
  const tom = new Date(now); tom.setDate(tom.getDate() + 1);
  const hasTime = d.getHours() || d.getMinutes();
  const time = hasTime ? ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '';
  if (sameDay(d, now)) return 'Today' + time;
  if (sameDay(d, tom)) return 'Tomorrow' + time;
  const days = (d - now) / 864e5;
  if (days > 0 && days < 6) return d.toLocaleDateString(undefined, { weekday: 'short' }) + time;
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
    + (d.getFullYear() !== now.getFullYear() ? ' ' + d.getFullYear() : '') + time;
}
/* ====================== Budget & prices ======================
   A list can carry a budget and every item a unit price, so QuickList adds the
   list up as you shop. Totals are ALWAYS recomputed from the items — nothing is
   cached — so an edited price, quantity or deletion can never leave a stale sum.
   Amounts are plain numbers in the list's own currency: no FX, no conversion. */
const normPrice = v => (Number.isFinite(v) && v > 0) ? Math.min(99999999, Math.round(v * 100) / 100) : null;
const normCcy = c => (typeof c === 'string' && /^[A-Z]{3}$/.test(c)) ? c : null;

/* A sensible default per shipped language; overridable per list. */
const CCY_BY_LANG = { en: 'USD', it: 'EUR', es: 'EUR', fr: 'EUR', de: 'EUR', nl: 'EUR', 'pt-BR': 'BRL', pl: 'PLN', ru: 'RUB', tr: 'TRY', 'zh-Hans': 'CNY', ja: 'JPY', ar: 'SAR', hi: 'INR' };
const CCY_CHOICES = ['EUR', 'USD', 'GBP', 'CHF', 'BRL', 'PLN', 'RUB', 'TRY', 'CNY', 'JPY', 'INR', 'SEK', 'CAD', 'AUD'];
const defaultCcy = () => CCY_BY_LANG[(window.I18N && I18N.current()) || 'en'] || 'EUR';
const listCcy = l => (l && l.currency) || defaultCcy();
const viewCcy = () => listCcy(getList(view.id));

/* Intl handles symbol placement, separators and non-decimal currencies (JPY has
   no minor unit) correctly per language, so never hand-format money. */
function money(n, ccy) {
  const v = Number(n) || 0;
  try {
    return new Intl.NumberFormat((window.I18N && I18N.bcp47()) || undefined, { style: 'currency', currency: ccy || defaultCcy() }).format(v);
  } catch (e) { return (ccy || '') + ' ' + v.toFixed(2); }
}
/* A line costs unit price x quantity — the qty pill already means "times N". */
const itemCost = it => (it.price ? it.price * (it.qty > 1 ? it.qty : 1) : 0);
const listTotal = l => l.items.reduce((sum, i) => sum + itemCost(i), 0);
const listChecked = l => l.items.reduce((sum, i) => sum + (i.done ? itemCost(i) : 0), 0);
/* The budget bar only earns its space once there is something to show. */
const hasMoney = l => !!(l && (l.budget || l.items.some(i => i.price)));

/* Pull a price out of typed text: "Milk 2.50", "EUR3", "4,20". Deliberately
   conservative — a bare integer ("Vitamin 3", "Level 5") is NOT a price, so a
   token needs either a currency symbol or a real decimal. parseQty runs first,
   so an "x2" token is already gone before this sees the line. */
const PRICE_RE = /(?:^|\s)(?:([€$£¥₹₺₽])\s?(\d{1,7}(?:[.,]\d{1,2})?)|(\d{1,7}(?:[.,]\d{1,2})?)\s?([€$£¥₹₺₽])|(\d{1,7}[.,]\d{2}))(?=\s|$)/;
function parsePrice(text) {
  const t0 = String(text == null ? '' : text);
  const m = t0.match(PRICE_RE);
  if (!m) return { text: t0, price: null };
  const price = normPrice(parseFloat(String(m[2] || m[3] || m[5]).replace(',', '.')));
  if (!price) return { text: t0, price: null };
  const rest = (t0.slice(0, m.index) + ' ' + t0.slice(m.index + m[0].length)).replace(/\s{2,}/g, ' ').trim();
  return { text: rest, price };
}

const itemMetaHTML = it => (it.pri || it.due || it.price) ? `<span class="item-meta">
    ${it.pri ? `<span class="pri-flag" style="--pc:${PRI[it.pri].color}">${I.flag}${PRI[it.pri].label}</span>` : ''}
    ${it.due ? `<span class="due-chip ${!it.done && it.due < Date.now() ? 'over' : ''}">${I.cal}${esc(dueLabel(it.due))}${it.rem ? I.bell : ''}</span>` : ''}
    ${it.price ? `<button type="button" class="price-chip" data-price="${it.id}" aria-label="${esc(tr('Price'))}">${I.tag}${esc(money(itemCost(it), viewCcy()))}</button>` : ''}
  </span>` : '';

function ItemRow(it) {
  return `<div class="item-wrap">
    <div class="item ${it.done ? 'done' : ''}${it.bg ? ' tinted' : ''}" data-id="${it.id}"${it.bg ? ` style="--bg:${it.bg}"` : ''}>
      <span class="handle" data-handle aria-label="Drag to reorder">${I.grip}</span>
      <button class="check" data-check="${it.id}" role="checkbox" aria-checked="${it.done}" aria-label="${esc(stripFmt(it.text))}">${I.tick}</button>
      <span class="item-main">
        <span class="item-text ${it.text ? '' : (it.img ? 'photo-only' : '')}" data-edit="${it.id}"><span class="tx">${fmtText(it.text)}</span></span>
        ${itemMetaHTML(it)}
      </span>
      ${it.img ? `<button class="item-img" data-img="${it.id}" aria-label="View photo"><img src="${esc(it.img)}" alt="" loading="lazy"></button>` : ''}
      <button class="item-del" data-del="${it.id}" aria-label="Delete item">${I.trash}</button>
      ${it.qty > 1 ? `<button class="qty" data-qty="${it.id}" aria-label="Quantity ${it.qty}, tap to add one">×${it.qty}</button>` : ''}
    </div>
  </div>`;
}

/* ---- Home view ---- */
function renderHome() {
  requestAnimationFrame(updateScrollbar);   // refresh the scrollbar thumb after the grid re-renders
  renderStreakChip();
  const total = state.lists.filter(l => !l.archived).length;
  const ls = homeView();
  const filtering = !!(homeQuery.trim() || state.filterColor);
  $('#home-sub').textContent = total
    ? (filtering ? `${ls.length} of ${total} shown` : `${total} ${total === 1 ? 'list' : 'lists'} · Level ${levelOf()}`)
    : 'Tap + to start';
  $('#search-wrap').hidden = total === 0;
  $('#search-clear').hidden = !homeQuery;
  renderHomeFoot();

  const grid = $('#grid');
  if (total === 0) {
    grid.innerHTML = `<div class="empty" style="grid-column:1/-1">
      <div class="empty-dots">${PALETTE.slice(0, 5).map(p => `<i style="background:${p.hex}"></i>`).join('')}</div>
      <h2>A blank canvas</h2>
      <p>Make a list for anything — groceries, a trip, an idea. Pick a colour, no title needed.</p>
      <button class="btn btn-c" style="--c:#5A63E0;--on:#fff" data-new>${I.plus} New list</button>
    </div>`;
    return;
  }
  if (ls.length === 0) {
    grid.innerHTML = `<div class="empty" style="grid-column:1/-1">
      <div class="glyph">🔍</div><h2>No matches</h2>
      <p>Nothing here fits that search${state.filterColor ? ' and colour' : ''}.</p>
      <button class="btn btn-soft" data-clear-filters>Clear filters</button>
    </div>`;
    return;
  }
  grid.innerHTML = ls.map(ListCard).join('');
  [...grid.querySelectorAll('.card')].forEach((c, i) => c.style.animationDelay = Math.min(i * 35, 250) + 'ms');
}
/* Quiet footer under the grid: doors to Archived and Recently deleted. */
function renderHomeFoot() {
  const el = $('#home-foot'); if (!el) return;
  const nArch = state.lists.filter(l => l.archived).length;
  const nTrash = (state.trash || []).filter(t => !t.purged).length;   // bare tombstones are sync markers, not content
  el.innerHTML = (nArch || nTrash) ? `<div class="home-foot">
    ${nArch ? `<button class="foot-btn" data-open-archived>${I.box}<span>Archived</span><b>${nArch}</b></button>` : ''}
    ${nTrash ? `<button class="foot-btn" data-open-trash>${I.trash}<span>Recently deleted</span><b>${nTrash}</b></button>` : ''}
  </div>` : '';
}
const listRowHTML = (l, actions) => `<div class="al-row">
    <span class="al-dot" style="background:${l.color}"></span>
    <span class="al-main">
      <span class="al-title">${esc(titleOr(l) || 'Untitled')}</span>
      <span class="al-sub">${l.items.length} ${l.items.length === 1 ? 'item' : 'items'}${l.sub ? ' · ' + esc(l.sub) : ''}</span>
    </span>${actions}
  </div>`;
function openArchivedSheet() {
  const archived = state.lists.filter(l => l.archived);
  if (!archived.length) { closeSheet(); renderHome(); return; }
  openSheet(`
    <h2 class="sheet-title">Archived</h2>
    <p class="sheet-sub">Out of the way, not gone — bring a list back whenever you need it.</p>
    <div class="al-list">${archived.map(l => listRowHTML(l, `
      <button class="al-act" data-act="unarchive" data-id="${l.id}" aria-label="Unarchive">${I.restore}</button>
      <button class="al-act danger" data-act="delete" data-id="${l.id}" aria-label="Delete">${I.trash}</button>`)).join('')}
    </div>`);
}
function openTrashSheet() {
  const trash = (state.trash || []).filter(t => !t.purged);
  if (!trash.length) { closeSheet(); renderHome(); return; }
  const days = t => { const d = Math.floor((Date.now() - t.deletedAt) / 864e5); return d < 1 ? 'today' : d === 1 ? 'yesterday' : d + ' days ago'; };
  openSheet(`
    <h2 class="sheet-title">Recently deleted</h2>
    <p class="sheet-sub">Kept for ${TRASH_DAYS} days, then removed forever.</p>
    <div class="al-list">${trash.map(t => listRowHTML({ ...t, sub: 'Deleted ' + days(t) }, `
      <button class="al-act" data-act="restore" data-id="${t.id}" aria-label="Restore">${I.restore}</button>
      <button class="al-act danger" data-act="purge" data-id="${t.id}" aria-label="Delete forever">${I.trash}</button>`)).join('')}
    </div>`);
}

/* ---- Detail view ---- */
function renderDetail() {
  const l = getList(view.id); if (!l) return showHome(false);
  applyHue($('#page-detail'), l.color);

  // View-only shares: one class drives the whole read-only presentation
  // (composer hidden, grips and row actions gone, title not editable), so the
  // rule lives in ONE place instead of in every control.
  const editable = canEdit(l);
  document.body.classList.toggle('view-readonly', !editable);
  const ti = $('#detail-title');
  if (ti.value !== l.title) ti.value = l.title;
  ti.readOnly = !editable;

  const done = l.items.filter(i => i.done).length, total = l.items.length;
  $('#detail-meta').innerHTML = `<span class="chip-color"></span>${total ? `${done} of ${total} done` : 'Empty list'}${l.pinned ? ' · pinned' : ''}${l.shared ? ' · shared' : ''}${!editable ? ' · ' + esc(tr('view-only')) : ''}`;
  $('#progress').style.display = total ? '' : 'none';
  $('#progress-fill').style.width = (total ? Math.round(done / total * 100) : 0) + '%';
  renderBudgetBar(l);

  const wrap = $('#items');
  if (total) {
    wrap.innerHTML = l.items.map(ItemRow).join('');
    // Long lists: skip the staggered entry animation entirely — keeps scrolling
    // and toggling snappy even with hundreds of rows.
    const animate = !noAnim && total <= 40;
    [...wrap.querySelectorAll('.item')].forEach((r, i) => { if (animate) r.style.animationDelay = Math.min(i * 26, 160) + 'ms'; else r.style.animation = 'none'; });
  } else wrap.innerHTML = '';
  noAnim = false;

  $('#detail-empty').innerHTML = total ? '' : `<div class="detail-empty">
    <div class="ring">${I.spark}</div>
    <h3>Nothing here yet</h3>
    <p>Type below, paste a whole list, or tap the mic and say it.</p>
  </div>`;
  requestAnimationFrame(updateScrollbar);   // resize/position the thumb for the new content
}
let noAnim = false;

/* ====================== 6a. Smart add / paste / quantity ====================== */
const stripMarker = s => s.replace(/^\s*(?:[-*•·–—‣]|\d+[.)]|\[\s*[xX·]?\s*\])\s+/, '');
function parseQty(text) {
  // WYSIWYG can leave formatting hugging the quantity token (select-all +
  // underline → "__x2__"): unwrap markers around a pure qty token first, so the
  // quantity still parses — styling on the qty pill has no meaning anyway.
  let t = text
    .replace(/(?:\*\*|__)+([x×]\d{1,3}|\d{1,3}\s*[x×])(?:\*\*|__)+/gi, '$1')
    .replace(/\{c:#[0-9A-Fa-f]{6}\}([x×]\d{1,3}|\d{1,3}\s*[x×])\{\/c\}/gi, '$1');
  let qty = null, m;
  if ((m = t.match(/(?:^|\s)[x×](\d{1,3})\b/i)) || (m = t.match(/\b(\d{1,3})\s*[x×](?=\s|$)/i))) {
    qty = clamp(parseInt(m[1], 10), 1, 999);
    t = (t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)).replace(/\s{2,}/g, ' ').trim();
  }
  return { text: t, qty: qty && qty > 1 ? qty : null };
}
/* Filler verbs people say before an item ("add milk", "buy bread", "I need
   eggs") in each shipped language. Stripped ONLY from spoken input — typed text
   is left exactly as written. Kept conservative: a single leading verb, and
   never if it would empty the phrase, so "buy" alone still adds "buy". */
const VOICE_LEAD = {
  en: ['add', 'buy', 'get', 'need', 'i need', 'remember', 'remember to', 'put', 'grab'],
  it: ['aggiungi', 'compra', 'comprare', 'prendi', 'prendere', 'ricorda', 'ricordati di', 'metti', 'mi serve', 'mi servono'],
  es: ['añade', 'añadir', 'compra', 'comprar', 'necesito', 'recuerda', 'pon', 'coge'],
  fr: ['ajoute', 'ajouter', 'achète', 'acheter', 'prends', 'prendre', 'il faut', 'noter'],
  de: ['füge hinzu', 'kaufe', 'kaufen', 'hol', 'holen', 'brauche', 'ich brauche', 'notiere'],
  'pt-BR': ['adicione', 'adicionar', 'compre', 'comprar', 'preciso de', 'pegue', 'lembre de'],
  nl: ['voeg toe', 'koop', 'kopen', 'haal', 'halen', 'ik heb nodig', 'onthoud'],
  pl: ['dodaj', 'kup', 'kupić', 'weź', 'potrzebuję', 'zapamiętaj'],
  ru: ['добавь', 'добавить', 'купи', 'купить', 'возьми', 'нужно', 'мне нужно'],
  tr: ['ekle', 'al', 'almam lazım', 'ihtiyacım var', 'unutma'],
  'zh-Hans': ['添加', '买', '购买', '需要', '记得'],
  ja: ['追加', '買う', '買って', '必要', 'メモ'],
  ar: ['أضف', 'اشتر', 'اشتري', 'أحتاج', 'تذكر'],
  hi: ['जोड़ो', 'जोड़ें', 'खरीदो', 'चाहिए', 'याद रखना'],
};
/* Strip one leading command verb from a spoken line so "add eggs" → "eggs".
   Runs per line, so "add milk, buy bread" cleans both once addItems splits it.
   Uses the app's language, then falls back to English commands. */
function stripVoiceCommands(raw) {
  if (!raw) return raw;
  const lang = (window.I18N && I18N.current()) || 'en';
  const verbs = [...(VOICE_LEAD[lang] || []), ...(lang === 'en' ? [] : VOICE_LEAD.en)]
    .sort((a, b) => b.length - a.length);   // longest first ("i need" before "need")
  const clean = seg => {
    let s = seg.replace(/^[\s,.:;]+/, '');
    const low = s.toLowerCase();
    for (const v of verbs) {
      // whole-word for space-delimited scripts; prefix match for CJK (no spaces)
      if (low.startsWith(v + ' ')) { const rest = s.slice(v.length).replace(/^[\s,.:]+/, ''); return rest || s; }
      if (/[぀-鿿]/.test(v) && low.startsWith(v)) { const rest = s.slice(v.length).replace(/^[\s,.:]+/, ''); return rest || s; }
    }
    return s;
  };
  // Preserve the caller's separators; strip a verb at the start of each chunk.
  return raw.split(/(\s*[,\n]\s*)/).map((part, i) => (i % 2 === 0 ? clean(part) : part)).join('');
}

/* Spoken conjunctions that separate items ("milk and bread" → two items).
   VOICE input only — typed text is never rewritten. Deliberately small: one
   everyday word per language, because every entry is also a word that can
   appear INSIDE an item name, and a false split is worse than no split. */
const VOICE_AND = {
  en: ['and'], it: ['e', 'ed'], es: ['y', 'e'], fr: ['et'], de: ['und'],
  'pt-BR': ['e'], nl: ['en'], pl: ['i', 'oraz'], ru: ['и'], tr: ['ve'], hi: ['और'], ar: ['و'],
};
/* Turn one spoken utterance into addItems()-ready text:
   1. CJK/Arabic list separators become plain commas;
   2. trailing recogniser punctuation is dropped ("milk." → "milk");
   3. conjunctions become commas — with a script guard for zh/ja so words that
      merely CONTAIN 和/と (和牛, ちょっと) never get torn apart;
   4. each resulting chunk loses its leading command verb ("add …"). */
function voiceToItems(raw) {
  if (!raw) return raw;
  let s = String(raw).replace(/[、，،]/g, ',').replace(/[.。!！?？]+\s*(?=,|$)/g, '');
  const lang = (window.I18N && I18N.current()) || 'en';
  const words = [...(VOICE_AND[lang] || []), ...(lang === 'en' ? [] : VOICE_AND.en)];
  for (const w of words) {
    const escd = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp('\\s+' + escd + '\\s+', 'giu'), ', ');
  }
  // 和 between ideographs; と only after kanji/katakana (a hiragana left side —
  // ちょっと, きっと — is far more likely to be part of the word itself).
  if (lang === 'zh-Hans') s = s.replace(/([一-鿿])和(?=[一-鿿])/g, '$1, ');
  if (lang === 'ja') s = s.replace(/([゠-ヿ一-鿿])と(?=[぀-ヿ一-鿿])/g, '$1, ');
  return stripVoiceCommands(s);
}

function smartLine(line) {
  const done = /^\s*(?:[-*•]\s*)?\[\s*[xX]\s*\]/.test(line);
  const q = parseQty(stripMarker(line).trim());
  const pr = parsePrice(q.text);          // qty first, so "x2" never reads as money
  return pr.text ? { text: pr.text, qty: q.qty, done, price: pr.price } : null;
}
function addItems(raw) {
  const l = getList(view.id); if (!l || !guardEdit(l)) return;
  // split on new lines first (preserves per-line markers), then commas within a line
  // Split on newlines, then on commas that SEPARATE items — never on a decimal
  // comma. Most of the world writes "1,20", and the old plain split(',') tore
  // that into two items ("Bread 1" and "20"), losing the price entirely.
  const parts = raw.split(/\r?\n/).flatMap(line => line.split(/,(?!\d{1,2}\b)/)).map(s => s.trim()).filter(Boolean);
  let added = 0;
  for (const p of parts) {
    const it = smartLine(p);
    if (it) {
      const m = mkItem(it.text, it.done, it.qty, null, pendingBg);
      m.pri = pendingPri; m.due = pendingDue; m.rem = !!(pendingDue && pendingRem);
      m.price = it.price || pendingPrice;   // a typed price wins over the pending chip
      l.items.push(m); added++;
    }
  }
  if (!added) return;
  // container colour stays sticky (the tinted bar shows it); priority, due
  // date and price are one-shot — they belong to the item you just added.
  // (pendingPrice was missing here, so one pending price silently attached
  // itself to every later item until the list was closed.)
  pendingPri = null; pendingDue = null; pendingRem = false; pendingPrice = null; renderPendChips();
  if (l.tidy) tidySort(l);
  touch(l); save(); buzz(8); renderDetail();
  requestAnimationFrame(() => { const d = $('#page-detail'); if (d) d.scrollTo({ top: d.scrollHeight, behavior: 'smooth' }); updateScrollbar(); });
}
function bumpQty(id) {
  const l = getList(view.id); if (!l || !guardEdit(l)) return;
  const it = l.items.find(i => i.id === id); if (!it) return;
  it.qty = (it.qty || 1) >= 9 ? 2 : (it.qty || 1) + 1;
  touch(l); save(); buzz(6);
  const b = document.querySelector(`.qty[data-qty="${id}"]`);
  if (b) { b.textContent = '×' + it.qty; b.style.transform = 'scale(1.25)'; setTimeout(() => b.style.transform = '', 130); }
}
function syncSend() { $('#add-send').disabled = !edPlain(edEl()); }

/* ====================== 6a-2. Photos on items ======================
   An item can hold an optional photo (with or without text). Images are
   downscaled & re-encoded to a small JPEG data-URL on-device, so they store in
   localStorage, sync to shared lists via Firestore, and work fully offline —
   no Firebase Storage needed. */
/* Resize the longest side to <=maxDim and compress until under ~targetBytes. */
function compressImage(file, maxDim = 1000, targetBytes = 280000) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type)) return reject(new Error('That file is not an image'));
    // Read as a data: URL (NOT a blob: object URL) — the strict CSP blocks blob:
    // images on purpose, but allows data:. Then draw to a canvas and re-encode.
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read that image'));
    reader.onload = () => {
      const im = new Image();
      im.onerror = () => reject(new Error('Could not read that image'));
      im.onload = () => {
        let w = im.naturalWidth, h = im.naturalHeight;
        const scale = Math.min(1, maxDim / Math.max(w, h));
        w = Math.max(1, Math.round(w * scale)); h = Math.max(1, Math.round(h * scale));
        const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d'); ctx.drawImage(im, 0, 0, w, h);
        let q = 0.72, data = cv.toDataURL('image/jpeg', q), guard = 0;
        while (data.length > targetBytes && guard++ < 7) {
          q -= 0.12;
          if (q < 0.35) { w = Math.round(w * 0.82); h = Math.round(h * 0.82); cv.width = w; cv.height = h; ctx.drawImage(im, 0, 0, w, h); q = 0.6; }
          data = cv.toDataURL('image/jpeg', Math.max(0.32, q));
        }
        resolve(data);
      };
      im.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
let imgTarget = 'new';        // 'new' or an existing item id
function pickImageFor(target) { imgTarget = target || 'new'; const inp = $('#img-input'); if (inp) { inp.value = ''; inp.click(); } }
async function onImagePicked(file) {
  if (!file) return;
  if (view.name !== 'detail') return;
  try {
    toast(tr('Adding photo…'));
    const data = await compressImage(file);
    if (data.length > MAX.img) { toast(tr('That photo is too large')); return; }
    const l = getList(view.id); if (!l) return;
    const target = imgTarget;
    if (target !== 'new') {
      const it = l.items.find(i => i.id === target);
      if (it) { it.img = data; touch(l); save(); buzz(8); renderDetail(); return; }
    }
    // new item: compose with any typed text (formatting markers preserved)
    const raw = editorValue(edEl()).trim();
    const parsed = raw ? smartLine(raw) : null;
    l.items.push(mkItem(parsed ? parsed.text : '', parsed ? parsed.done : false, parsed ? parsed.qty : null, data, pendingBg));
    if (l.tidy) tidySort(l);
    edClear(edEl()); syncSend();
    touch(l); save(); buzz(8); renderDetail();
    requestAnimationFrame(() => { const d = $('#page-detail'); if (d) d.scrollTo({ top: d.scrollHeight, behavior: 'smooth' }); updateScrollbar(); });
  } catch (e) { toast((e && e.message) || 'Could not add photo'); }
}
/* Fullscreen photo viewer with Replace / Remove. */
function openImage(itemId) {
  const l = getList(view.id); const it = l && l.items.find(i => i.id === itemId);
  if (!it || !it.img) return;
  const lb = document.createElement('div'); lb.className = 'lightbox';
  lb.innerHTML = `<img src="${esc(it.img)}" alt="Item photo">
    <div class="lb-actions">
      <button class="btn btn-soft" data-lb="replace" data-id="${itemId}">${I.camera}<span>Replace</span></button>
      <button class="btn btn-danger" data-lb="remove" data-id="${itemId}">${I.trash}<span>Remove</span></button>
    </div>
    <button class="lb-close" data-lb="close" aria-label="Close">${I.x}</button>`;
  document.body.appendChild(lb);
  requestAnimationFrame(() => lb.classList.add('show'));
  lb.addEventListener('click', e => {
    const b = e.target.closest('[data-lb]');
    const kind = b ? b.dataset.lb : (e.target === lb ? 'close' : '');
    if (kind === 'close') { lb.classList.remove('show'); setTimeout(() => lb.remove(), 200); }
    else if (kind === 'replace') { lb.remove(); pickImageFor(itemId); }
    else if (kind === 'remove') { lb.remove(); removeItemImage(itemId); }
  });
}
function removeItemImage(itemId) {
  if (!guardEdit(getList(view.id))) return;
  const l = getList(view.id); const it = l && l.items.find(i => i.id === itemId); if (!it) return;
  it.img = null;
  if (!it.text.trim()) { const idx = l.items.indexOf(it); if (idx >= 0) l.items.splice(idx, 1); }   // image-only item → remove when emptied
  touch(l); save(); buzz(8); renderDetail(); toast(tr('Photo removed'));
}

/* ====================== 6b. Voice ====================== */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, listening = false, micGranted = false, hintTimer = 0;

/* Plain-language reason for every SpeechRecognition error code. Only
   'not-allowed' used to be handled — and onend blanked even that a moment
   later — so any failure looked like a dead button. */
/* Resolved at call time, never at parse time: this module is evaluated before
   I18N.boot() finishes, so a pre-built table would freeze the English text. */
const VOICE_ERR_KEYS = {
  'not-allowed': 'Microphone blocked — allow it in your browser settings',
  'service-not-allowed': 'Voice input is unavailable on this device',
  'audio-capture': 'No microphone found',
  'network': 'Voice input needs an internet connection',
  'no-speech': 'Didn’t catch that — tap the mic and try again',
  'aborted': ''   // the user tapped stop: not a failure, keep what was heard
};
const voiceErr = code => {
  const key = VOICE_ERR_KEYS[code];
  if (key === '') return '';
  return key ? tr(key) : tr('Voice input failed — please try again');
};

/* Single writer for the line under the add bar. Messages clear themselves so a
   stale error can never sit there; '' clears immediately. */
function voiceHint(msg, live) {
  clearTimeout(hintTimer);
  const el = $('#voice-hint'); if (!el) return;
  el.textContent = msg || '';
  el.classList.toggle('live', !!live);   // gentle breathing while actually recording
  if (msg && !live) hintTimer = setTimeout(() => { if (!listening) el.textContent = ''; }, 4200);
}

/* Ask for the microphone explicitly BEFORE starting recognition.
   SpeechRecognition on its own never raises a permission prompt inside an
   Android WebView (and Safari is inconsistent), so start() just failed as
   'not-allowed' forever with no way for the user to recover. getUserMedia
   shows the real dialog; the track is stopped at once because recognition
   opens its own stream. Resolves true when it's safe to proceed. */
async function ensureMic() {
  if (micGranted) return true;
  const md = navigator.mediaDevices;
  if (!md || !md.getUserMedia) return true;          // older engine: let SR try unaided
  try {
    const stream = await md.getUserMedia({ audio: true });
    stream.getTracks().forEach(t => t.stop());       // release the recording light
    micGranted = true;
    return true;
  } catch (e) {
    const n = e && e.name;
    if (n === 'NotFoundError' || n === 'DevicesNotFoundError') voiceHint(tr('No microphone found'));
    else openMicHelpSheet();   // blocked: show the way out, not a one-line mystery
    buzz(20);
    return false;
  }
}

/* The polite dead-end screen for a blocked microphone: which switch to flip,
   where it lives, and what happens to speech. Instructions differ between the
   installed app (Android app settings) and a browser tab (site permissions). */
function openMicHelpSheet() {
  const steps = IS_NATIVE
    ? [tr('Open your phone’s Settings'), tr('Apps → QuickList → Permissions'), tr('Allow the Microphone, then come back')]
    : [tr('Tap the lock icon next to the address'), tr('Site settings → Microphone'), tr('Choose Allow, then reload the page')];
  openSheet(`
    <h2 class="sheet-title">${esc(tr('Let QuickList hear you'))}</h2>
    <p class="sheet-sub">${esc(tr('Voice input needs the microphone, and right now it’s blocked.'))}</p>
    <div class="mic-steps">${steps.map((s, i) => `<div class="mic-step"><b>${i + 1}</b><span>${esc(s)}</span></div>`).join('')}</div>
    <p class="auth-foot">${I.mic}<span>${esc(tr('Your speech is used only to write the items — QuickList never stores audio.'))}</span></p>
  `);
}

/* ---- native speech (installed app) ----
   Android's WebView ships no Web Speech API, so inside the APK the mic button
   drives @capacitor-community/speech-recognition instead — the same on-device
   recogniser the keyboard mic uses. Identical UI and the same voiceToItems
   pipeline; only the engine differs. Everything is feature-detected and
   wrapped, so a missing/broken plugin degrades to a visible error hint, never
   a dead button or a crash. */
const nativeSR = () => (IS_NATIVE && window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SpeechRecognition) || null;

/* RECORD_AUDIO ships as <uses-permission-sdk-23> so that Android 5.1 users keep
   getting updates (see variables.gradle) — which means on 5.x the app simply
   does not hold the permission and the recogniser can never start. Detect that
   here and treat voice as absent, so those users get no mic button rather than
   a button that opens a "grant the microphone" sheet with no switch to flip. */
const androidBelowM = () => {
  const m = /Android\s+(\d+)/i.exec(navigator.userAgent || '');
  return !!m && Number(m[1]) < 6;
};
/* The single answer to "can this device dictate?", used both to draw the button
   and to decide which engine drives it. */
const voiceEngine = () => (nativeSR() && !androidBelowM()) ? 'native' : (SR ? 'web' : null);

let nBase = '', nTimer = 0, nBound = false;

function finishNativeVoice() {
  if (!listening) return;
  listening = false;
  clearTimeout(nTimer);
  $('#mic').classList.remove('listening');
  voiceHint('');
  const el = edEl();
  const now = edPlain(el);
  // Same guard as the web engine: no dictation happened → leave whatever the
  // user had typed untouched, never auto-submit it.
  if (!now || now === nBase) { syncSend(); return; }
  const txt = voiceToItems(now);
  if (txt) { addItems(txt); edClear(el); syncSend(); }
}

async function toggleVoiceNative(P) {
  if (listening) { try { await P.stop(); } catch (e) { } finishNativeVoice(); return; }
  try {
    const av = await P.available();
    if (av && av.available === false) { toast(tr('Voice input is unavailable on this device')); return; }
  } catch (e) { /* older plugin without available() — just try */ }
  try {
    const perm = await P.requestPermissions();
    const st = perm && (perm.speechRecognition || perm.microphone);
    // A denied permission is a dead end the user can't see past — explain the
    // way out (Settings → Apps → QuickList) instead of a one-line mystery.
    if (st && st !== 'granted') { openMicHelpSheet(); buzz(20); return; }
  } catch (e) { /* some versions prompt inside start() instead */ }
  if (!nBound) {
    nBound = true;
    // Each partial is the WHOLE utterance so far — replace, don't append.
    P.addListener('partialResults', d => {
      const m = d && d.matches && d.matches[0];
      if (typeof m !== 'string') return;
      const el = edEl();
      edSetText(el, ((nBase ? nBase + ' ' : '') + m).replace(/\s+/g, ' ').trimStart());
      scrollCaretIntoView(el); syncSend();
    });
    // Android reports when the recogniser stops on its own (end of speech).
    P.addListener('listeningState', d => { if (!d || d.status !== 'started') finishNativeVoice(); });
  }
  nBase = edPlain(edEl());        // dictation appends to typed text, like the web path
  listening = true;
  $('#mic').classList.add('listening');
  voiceHint(tr('Listening… tap the mic when you’re done'), true);
  buzz(10);
  clearTimeout(nTimer);
  nTimer = setTimeout(() => { try { P.stop(); } catch (e) { } finishNativeVoice(); }, 90000);
  try {
    const res = await P.start({ language: (window.I18N && I18N.bcp47()) || 'en-US', partialResults: true, popup: false });
    // Most Androids stream partials and end via the listeningState listener,
    // with start() resolving early and empty — nothing to do here. But some
    // engines/versions deliver the transcript ONLY as start()'s resolution:
    // without this, those devices "heard" the user and committed nothing.
    const heard = res && Array.isArray(res.matches) && res.matches[0];
    if (typeof heard === 'string' && heard) {
      if (listening && edPlain(edEl()) === nBase) {
        const el = edEl();
        edSetText(el, ((nBase ? nBase + ' ' : '') + heard).replace(/\s+/g, ' ').trimStart());
        scrollCaretIntoView(el); syncSend();
      }
      finishNativeVoice();
    }
  } catch (e) {
    // "No match" after silence is a natural end; anything heard is committed.
    const had = edPlain(edEl()) !== nBase;
    finishNativeVoice();
    if (!had) voiceHint(tr('Didn’t catch that — tap the mic and try again'));
  }
}

async function toggleVoice() {
  const engine = voiceEngine();
  if (engine === 'native') return toggleVoiceNative(nativeSR());   // installed app → native recogniser
  if (!engine) { toast(tr("Voice input isn't supported on this browser")); return; }
  if (listening) { try { rec && rec.stop(); } catch (e) { } return; }
  if (!(await ensureMic())) return;

  rec = new SR();
  // Dictate in the language the user picked in Settings, not the browser's.
  rec.lang = (window.I18N && I18N.bcp47()) || navigator.language || 'en-US';
  // Continuous: recognition survives natural pauses, so several items can be
  // dictated in one breath-paced session; the user taps the mic to finish.
  rec.interimResults = true; rec.continuous = true;

  // Dictation APPENDS to whatever is already typed — starting the mic must
  // never wipe a half-written item out of the composer (it used to).
  const base = edPlain(edEl());
  let finalText = '', failure = '', maxTimer = 0;
  const compose = interim =>
    ((base ? base + ' ' : '') + finalText + interim).replace(/\s+/g, ' ').trimStart();

  rec.onstart = () => {
    listening = true;
    $('#mic').classList.add('listening');
    voiceHint(tr('Listening… tap the mic when you’re done'), true);
    buzz(10);
    // Never record forever if the user walks away mid-dictation: stop() after
    // 90s — a natural end, so everything heard so far is still committed.
    maxTimer = setTimeout(() => { try { rec.stop(); } catch (e) { } }, 90000);
  };
  rec.onresult = e => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) finalText += r[0].transcript + ' '; else interim += r[0].transcript; }
    const el = edEl();
    edSetText(el, compose(interim));
    scrollCaretIntoView(el);   // a long dictation stays visible in the composer
    syncSend();
  };
  // Record the reason; onend fires straight after and used to wipe it.
  rec.onerror = ev => {
    // A silence timeout AFTER items were heard is the natural end of a
    // continuous dictation, not a failure — flagging it would throw away
    // everything the user just said.
    if (ev.error === 'no-speech' && (finalText || base)) return;
    failure = voiceErr(ev.error);
  };
  rec.onend = () => {
    clearTimeout(maxTimer);
    listening = false;
    $('#mic').classList.remove('listening');
    voiceHint(failure);                 // '' on a clean run
    if (failure) return;                // never commit a half-heard item
    const el = edEl();
    // Nothing was actually dictated (mic toggled straight off, or pure
    // silence): put the composer back exactly as it was and DON'T submit —
    // text the user merely typed must never be committed by the mic button.
    if (!finalText.trim()) { edSetText(el, base); syncSend(); return; }
    edSetText(el, compose(''));         // drop any dangling interim text
    const txt = voiceToItems(edPlain(el));
    if (txt) { addItems(txt); edClear(el); syncSend(); }
  };

  try {
    rec.start();
  } catch (e) {
    // start() throws InvalidStateError when a previous session is still closing
    listening = false;
    $('#mic').classList.remove('listening');
    voiceHint(tr('Voice input is busy — try again'));
  }
}

/* ====================== 6c. Drag to reorder (hold the grip) ======================
   A short swipe on the grip scrolls the list normally (pan-y) — nothing
   is intercepted, so scrolling is NEVER affected. HOLD the grip for 300 ms to
   grab that row, then drag up/down to reorder and release to drop. */
let drag = null;
/* Press the grip (the six dots) and drag immediately — no long-press, no
   double-tap. The grip has touch-action:none (CSS) so pressing it starts the
   drag at once; touching anywhere ELSE on the list scrolls natively as before,
   so the scroll is unchanged. */
function onPointerDown(e) {
  const handle = e.target.closest('[data-handle]');
  if (!handle) return;                       // anywhere else → 100% native scroll
  if (!canEdit(getList(view.id))) return;    // view-only: reorder is a mutation too
  const row = handle.closest('.item'); if (!row) return;
  e.preventDefault();
  startDrag(row, e.clientY, e.pointerId);
}
function startDrag(row, startY, pointerId) {
  if (!row) return;
  const container = $('#items');
  const scroller = $('#page-detail');
  const rows = [...container.querySelectorAll('.item')];
  const rects = rows.map(r => r.getBoundingClientRect());
  const idx = rows.indexOf(row);
  // Measure from the dragged row (always on-screen, so its size is real even
  // with content-visibility windowing) and an adjacent row for the gap.
  const h = (rects[idx] && rects[idx].height) || 56;
  const gap = rects[idx + 1] ? rects[idx + 1].top - rects[idx].bottom
            : rects[idx - 1] ? rects[idx].top - rects[idx - 1].bottom : 9;
  drag = { row, rows, rects, container, scroller, h, gap, startY, index: idx, current: idx,
           startScroll: scroller ? scroller.scrollTop : 0, lastY: startY, sv: 0, raf: 0 };
  row.classList.add('dragging');
  rows.forEach(r => { if (r !== row) r.classList.add('shift'); });
  container.style.touchAction = 'none';
  try { row.setPointerCapture(pointerId); } catch (x) { }
  buzz(14);
  window.addEventListener('pointermove', onDragMove, { passive: false });
  window.addEventListener('pointerup', onDragEnd);
  window.addEventListener('pointercancel', onDragEnd);
}
/* One layout pass: position the dragged row under the finger and shift the
   others. All positions use the rects captured at drag start, compensated by
   how far the page has auto-scrolled since (sd) — so the math stays correct
   while the list scrolls under the finger. */
function dragUpdate() {
  if (!drag) return;
  const sd = drag.scroller ? drag.scroller.scrollTop - drag.startScroll : 0;
  const y = drag.lastY + sd;                     // finger position in drag-start coordinates
  drag.row.style.transform = `translateY(${y - drag.startY}px) scale(1.02)`;
  let target = 0;
  for (let i = 0; i < drag.rects.length; i++) {
    const mid = drag.rects[i].top + drag.rects[i].height / 2;
    if (y > mid) target = i + (i >= drag.index ? 1 : 0); else { target = i; break; }
  }
  target = clamp(target > drag.index ? target - 1 : target, 0, drag.rows.length - 1);
  if (target !== drag.current) {
    drag.current = target; buzz(5);
    const step = drag.h + drag.gap;
    drag.rows.forEach((r, i) => {
      if (r === drag.row) return;
      let shift = 0;
      if (drag.index < target && i > drag.index && i <= target) shift = -step;
      else if (drag.index > target && i >= target && i < drag.index) shift = step;
      r.style.transform = shift ? `translateY(${shift}px)` : '';
    });
  }
}
/* Auto-scroll while dragging near the top/bottom edge — without this, on a
   phone an item can never travel further than one screen. Speed ramps up the
   closer the finger gets to the edge; the rAF loop keeps scrolling while the
   finger rests in the zone (pointermove stops firing when the finger is still). */
function dragAutoScroll(clientY) {
  const sc = drag && drag.scroller; if (!sc) return;
  const r = sc.getBoundingClientRect();
  const topZ = r.top + 100, botZ = r.bottom - 150, MAXV = 14;
  let v = 0;
  if (clientY < topZ) v = -Math.ceil(Math.min(1, (topZ - clientY) / 90) * MAXV);
  else if (clientY > botZ) v = Math.ceil(Math.min(1, (clientY - botZ) / 90) * MAXV);
  drag.sv = v;
  if (v && !drag.raf) {
    const step = () => {
      if (!drag || !drag.sv) { if (drag) drag.raf = 0; return; }
      const s = drag.scroller;
      const next = clamp(s.scrollTop + drag.sv, 0, s.scrollHeight - s.clientHeight);
      if (next === s.scrollTop) { drag.raf = 0; drag.sv = 0; return; }   // reached an end
      s.scrollTop = next;
      dragUpdate();
      drag.raf = requestAnimationFrame(step);
    };
    drag.raf = requestAnimationFrame(step);
  }
}
function onDragMove(e) {
  if (!drag) return;
  e.preventDefault();
  drag.lastY = e.clientY;
  dragAutoScroll(e.clientY);
  dragUpdate();
}
function onDragEnd() {
  if (!drag) return;
  window.removeEventListener('pointermove', onDragMove);
  window.removeEventListener('pointerup', onDragEnd);
  window.removeEventListener('pointercancel', onDragEnd);
  if (drag.raf) cancelAnimationFrame(drag.raf);
  const { index, current, container } = drag;
  drag.rows.forEach(r => { r.classList.remove('shift', 'dragging'); r.style.transform = ''; });
  container.style.touchAction = '';
  if (current !== index) {
    const l = getList(view.id);
    const [moved] = l.items.splice(index, 1);
    l.items.splice(current, 0, moved);
    if (l.tidy) tidySort(l);
    touch(l); save(); buzz(14);
  }
  drag = null; noAnim = true; renderDetail();
}

/* Note: there is no horizontal swipe-to-delete. Deletion is an explicit trash
   button on each row (clearer, and it never competes with vertical scrolling).
   Tap-to-edit is wired via the #items click listener. */

/* ====================== item mutations ====================== */
function toggleItem(itemId) {
  const l = getList(view.id); if (!l || !guardEdit(l)) return;
  const it = l.items.find(i => i.id === itemId); if (!it) return;
  const wasComplete = listIsComplete(l);
  it.done = !it.done; touch(l);
  if (it.done) bumpStat('checked');
  const nowComplete = listIsComplete(l);
  if (nowComplete && !wasComplete) bumpStat('completed');
  if (l.tidy) { tidySort(l); save(); noAnim = true; renderDetail(); }
  else {
    save();
    const row = document.querySelector(`.item[data-id="${itemId}"]`);
    if (row) { row.classList.toggle('done', it.done); const cb = row.querySelector('.check'); cb && cb.setAttribute('aria-checked', it.done); }
  }
  buzz(it.done ? 10 : 6);
  const done = l.items.filter(i => i.done).length, total = l.items.length;
  $('#progress-fill').style.width = Math.round(done / total * 100) + '%';
  $('#detail-meta').innerHTML = `<span class="chip-color"></span>${done} of ${total} done${l.pinned ? ' · pinned' : ''}${l.shared ? ' · shared' : ''}`;
  if (nowComplete && !wasComplete) { celebrate(); toast(tr('🎉 List complete · +15 points')); }
  checkBadges();
}
function deleteItem(itemId) {
  const l = getList(view.id); if (!l || !guardEdit(l)) return;
  const idx = l.items.findIndex(i => i.id === itemId); if (idx < 0) return;
  const row = document.querySelector(`.item[data-id="${itemId}"]`);
  const [removed] = l.items.splice(idx, 1); touch(l); save(); buzz(12);
  if (row) { row.classList.add('removing'); setTimeout(renderDetail, 180); } else renderDetail();
  toast(tr('Item deleted'), tr('Undo'), () => { l.items.splice(idx, 0, removed); save(); renderDetail(); });
}
function beginEdit(itemId) {
  const l = getList(view.id); if (!l || !guardEdit(l)) return;
  const it = l.items.find(i => i.id === itemId); if (!it) return;
  const span = document.querySelector(`.item-text[data-edit="${itemId}"]`); if (!span) return;
  const raw = it.text + (it.qty > 1 ? ` x${it.qty}` : '');
  // WYSIWYG: the editor shows the item's RENDERED formatting (bold/underline/
  // colour live), never the markers. fmtText escapes first, so this innerHTML
  // can only ever be the item's own safe markup.
  const ed = document.createElement('div');
  ed.className = 'item-edit'; ed.contentEditable = 'true';
  ed.setAttribute('role', 'textbox'); ed.setAttribute('aria-label', 'Edit item');
  ed.setAttribute('enterkeyhint', 'done'); ed.setAttribute('spellcheck', 'false');
  ed.innerHTML = fmtText(raw);
  span.replaceWith(ed); ed.focus(); placeCaretEnd(ed);
  let cancelled = false;
  const commit = () => {
    if (cancelled) { noAnim = true; renderDetail(); return; }
    const v = editorValue(ed).replace(/\n+/g, ' ').trim();
    if (!v) { const i = l.items.indexOf(it); if (i >= 0 && !it.img) l.items.splice(i, 1); else it.text = ''; }
    else { const { text, qty } = parseQty(stripMarker(v)); it.text = cleanText(text || v, MAX.item); it.qty = qty; }
    touch(l); save(); noAnim = true; renderDetail();
  };
  ed.addEventListener('blur', commit, { once: true });
  ed.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); ed.blur(); }
    if (e.key === 'Escape') { cancelled = true; ed.blur(); }
  });
}

/* ====================== 6e. Share / Copy ====================== */
/* Each palette colour → the nearest coloured-circle emoji, so the shared list
   opens with its own identity (QuickList lists ARE colours; there are no
   categories in the model, so the colour is the honest grouping to show). */
const COLOR_DOT = {
  coral: '🔴', tangerine: '🟠', amber: '🟡', lime: '🟢', emerald: '🟢',
  teal: '🟢', sky: '🔵', indigo: '🔵', violet: '🟣', pink: '🩷',
};
const colorDot = hex => { const p = PALETTE.find(x => x.hex === hex); return (p && COLOR_DOT[p.id]) || '📝'; };

/* A single item as a shareable line: checkbox + text (+ qty + line price). */
function shareItemLine(l, it) {
  const box = it.done ? '☑' : '☐';
  let text = stripFmt(it.text) || (it.img ? '📷' : '');
  if (it.img && it.text) text += ' 📷';
  if (it.qty > 1) text += ` ×${it.qty}`;
  if (it.due) text += ` ⏰ ${dueLabel(it.due)}`;
  if (it.price) text += ` · ${money(itemCost(it), listCcy(l))}`;
  return `${box} ${text}`;
}

/* A polished, plain-text rendering of a list — used by both "Copy as text" and
   the WhatsApp share. Groups active items above completed ones (a real, useful
   grouping), surfaces quantities/prices, and adds a budget summary when the
   list has money on it. Stays pure plain text so it pastes cleanly anywhere. */
function listToText(l) {
  const lines = [];
  const title = stripFmt(l.title).trim() || tr('My list');
  lines.push(`${colorDot(l.color)} ${title}`);

  const active = l.items.filter(i => !i.done);
  const done = l.items.filter(i => i.done);

  if (active.length) {
    lines.push('');
    active.forEach(it => lines.push(shareItemLine(l, it)));
  }
  if (done.length) {
    lines.push('');
    lines.push(`✅ ${tr('Done')} (${done.length}/${l.items.length})`);
    done.forEach(it => lines.push(shareItemLine(l, it)));
  }
  if (hasMoney(l)) {
    const ccy = listCcy(l), spent = listTotal(l), bud = l.budget || 0;
    lines.push('');
    lines.push(bud > 0
      ? `💰 ${money(spent, ccy)} ${tr('of {total}', { total: money(bud, ccy) })} · ${spent > bud
          ? tr('{amount} over', { amount: money(spent - bud, ccy) })
          : tr('{amount} left', { amount: money(bud - spent, ccy) })}`
      : `💰 ${tr('Total')}: ${money(spent, ccy)}`);
  }
  lines.push('');
  lines.push(`— ${tr('Shared from QuickList')}`);
  return lines.join('\n');
}
/* One exit door for every invite: the OS share sheet when we have one (the
   installed app via @capacitor/share, mobile browsers via navigator.share —
   so WhatsApp, Telegram, SMS, email are all one tap), and a WhatsApp web
   link only as the desktop fallback. A cancelled share sheet is a user
   decision, not an error. */
const nativeShare = () => (IS_NATIVE && window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Share) || null;
async function shareOut(text) {
  const S = nativeShare();
  if (S) { try { await S.share({ text }); } catch (e) { } return; }
  if (navigator.share) { try { await navigator.share({ text }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
  const url = 'https://wa.me/?text=' + encodeURIComponent(text);
  const w = window.open(url, '_blank', 'noopener');
  // Popup blockers can eat a window.open that follows a network wait — offer
  // the same link again from a direct tap, which is always allowed.
  if (!w) toast(tr('List ready to share'), tr('Open WhatsApp'), () => window.open(url, '_blank', 'noopener'));
}
/* Sharing a list sends an INVITE to that one list, never a dump of its
   contents (and never anything about other lists). The list gets its live
   share code on first use, so sender and recipient land in the SAME synced
   list. No cloud / offline → the plain text export is all that can be sent.
   "Copy as text" still exports the full formatted list when that's wanted. */
async function shareInvite(id) {
  const l = getList(id); if (!l) return;
  if (!l.items.length) { toast(tr('Add an item first')); return; }
  let code = '';
  if (CLOUD_ENABLED) {
    try {
      const wasShared = !!(l.shared && l.code);
      code = await ensureShared(l);
      if (!wasShared) rerender();   // show the "shared" pill straight away
    } catch (e) { /* offline / rules missing — still share the text */ }
  }
  await shareOut(code ? shareMessage(l) : listToText(l));
}
async function copyList(id) {
  const l = getList(id); if (!l) return;
  if (!l.items.length) { toast(tr('Add an item first')); return; }
  const text = listToText(l);
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(text);
    else { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
    buzz(10); toast(tr('Copied as text'));
  } catch (e) { toast(tr('Could not copy')); }
}

/* ====================== 6f. Sheets ====================== */
const sheetOpen = () => !!$('#sheet-root').firstElementChild;
function openSheet(html, opts = {}) {
  if (sheetOpen()) closeSheetNow(true); else pushNav({ v: 'sheet' });
  $('#sheet-root').innerHTML = `<div class="sheet${opts.tall ? ' sheet-tall' : ''}" role="dialog" aria-modal="true"><div class="handle-bar"></div>${html}</div>`;
  const bd = $('#backdrop'); bd.hidden = false;
  requestAnimationFrame(() => { $('#sheet-root').firstElementChild.classList.add('show'); bd.classList.add('show'); });
}
function closeSheetNow(keepBd) {
  const el = $('#sheet-root').firstElementChild; if (!el) return;
  el.classList.remove('show');
  if (!keepBd) { $('#backdrop').classList.remove('show'); setTimeout(() => { $('#backdrop').hidden = true; }, 240); }
  setTimeout(() => { if ($('#sheet-root').firstElementChild === el) $('#sheet-root').innerHTML = ''; }, 260);
}
const closeSheet = () => { if (sheetOpen()) navBack(); };

function openFindSheet() {
  const sorts = [['recent', 'Recent'], ['name', 'Name'], ['progress', 'To-do first'], ['color', 'Colour']];
  openSheet(`
    <h2 class="sheet-title">Sort &amp; filter</h2>
    <p class="sheet-sub">How your lists are arranged on the home screen.</p>
    <div class="seg">${sorts.map(([k, lab]) => `<button class="seg-btn ${state.sort === k ? 'on' : ''}" data-sort="${k}">${lab}</button>`).join('')}</div>
    <p class="field-label">Filter by colour</p>
    <div class="filter-row">
      <button class="fcell all ${!state.filterColor ? 'on' : ''}" data-filter="">All</button>
      ${PALETTE.map(p => `<button class="fcell ${state.filterColor === p.hex ? 'on' : ''}" style="background:${p.hex};color:${p.hex}" data-filter="${p.hex}" aria-label="${p.id}"></button>`).join('')}
    </div>`);
}
function openListMenu(id) {
  const l = getList(id); if (!l) return;
  openSheet(`
    <h2 class="sheet-title">${esc(titleOr(l) || 'Untitled list')}</h2>
    <p class="sheet-sub">${l.items.length} ${l.items.length === 1 ? 'item' : 'items'}</p>
    <div class="menu-list">
      <button class="menu-item" data-act="open" data-id="${id}">${I.spark} Open</button>
      <button class="menu-item" data-act="pin" data-id="${id}">${l.pinned ? I.unpin + ' Unpin' : I.pin + ' Pin to top'}</button>
      <button class="menu-item" data-act="color" data-id="${id}">${I.palette} Change colour</button>
      <button class="menu-item" data-act="copy" data-id="${id}">${I.copy} Copy as text</button>
      <button class="menu-item" data-act="whatsapp" data-id="${id}">${I.whatsapp} Share this list</button>
      <button class="menu-item" data-act="duplicate" data-id="${id}">${I.duplicate} Duplicate</button>
      <button class="menu-item" data-act="archive" data-id="${id}">${I.box} Archive</button>
      <div class="menu-sep"></div>
      <button class="menu-item danger" data-act="delete" data-id="${id}">${I.trash} Delete</button>
    </div>`);
}
function openDetailMenu(id) {
  const l = getList(id); if (!l) return;
  openSheet(`
    <h2 class="sheet-title">List options</h2>
    <div class="menu-list">
      <button class="menu-item" data-act="pin" data-id="${id}">${l.pinned ? I.unpin + ' Unpin from home' : I.pin + ' Pin to top'}</button>
      <button class="menu-item ${l.tidy ? 'on' : ''}" data-act="tidy" data-id="${id}">${I.sink} Keep checked at bottom <span class="mi-note">${l.tidy ? 'On' : 'Off'}</span></button>
      <button class="menu-item" data-act="color" data-id="${id}">${I.palette} Change colour</button>
      <button class="menu-item ${l.shared ? 'on' : ''}" data-act="share" data-id="${id}">${I.users} ${l.shared ? 'Sharing — show code' : 'Share &amp; collaborate'}${l.shared ? ` <span class="mi-note">${esc(l.code)}</span>` : ''}</button>
      <button class="menu-item" data-budget-open="${id}">${I.tag} ${esc(tr('Budget'))}${l.budget ? ` <span class="mi-note">${esc(money(l.budget, listCcy(l)))}</span>` : ''}</button>
      <button class="menu-item" data-act="cleardone" data-id="${id}">${I.broom} Clear checked items</button>
      <button class="menu-item" data-act="duplicate" data-id="${id}">${I.duplicate} Duplicate list</button>
      <button class="menu-item" data-act="archive" data-id="${id}">${I.box} Archive list</button>
      <div class="menu-sep"></div>
      <button class="menu-item danger" data-act="delete" data-id="${id}">${I.trash} Delete list</button>
    </div>`);
}
function openColorSheet(id) {
  const l = getList(id); if (!l) return;
  openSheet(`
    <h2 class="sheet-title">Colour</h2>
    <p class="sheet-sub">Sets the identity for this list everywhere.</p>
    <div class="color-grid">
      ${PALETTE.map(p => `<button class="color-cell ${l.color === p.hex ? 'sel' : ''}" style="background:${p.hex};color:${p.hex}" data-color="${p.hex}" data-id="${id}" aria-label="${p.id}"></button>`).join('')}
    </div>`);
}
function setColor(id, hex) {
  const l = getList(id); if (!l) return;
  l.color = hex; touch(l); save(); buzz(8); closeSheet(); rerender();
}

/* ---- collaborative sharing sheets ---- */
/* The ONE invite text, used by every share button.

   A single https link does all the work: it is registered as a verified
   Android App Link (intent-filter in android.yml + assetlinks.json at the
   domain root), so on a phone with QuickList installed the tap opens the APP
   directly — no browser, no web page in between. Without the app the same
   link opens the web version, which joins the list and offers the Play Store.
   The code line is the universal fallback (works after a store install, on a
   borrowed phone, read out loud): Open QuickList → Join → type it.
   quicklist://join?code=… stays registered for QR codes, but has no place in
   the message — chat apps don't make custom schemes tappable. */
function shareMessage(l) {
  const title = stripFmt(l.title).trim() || tr('My list');
  const done = l.items.filter(i => i.done).length;
  return [
    `${colorDot(l.color)} ${title} — QuickList`,
    `🛒 ${tr('{n} items', { n: l.items.length })}${done ? ` · ✅ ${done}/${l.items.length}` : ''}`,
    '',
    `👉 ${tr('Tap to open the list and edit it with me:')}`,
    `${APP_URL}?join=${l.code}`,
    '',
    `🔑 ${tr('Or in QuickList: Join → code')} ${l.code}`,
  ].join('\n');
}
/* Deep link into the installed app. Kept in one place so the scheme can never
   drift from the intent-filter registered in .github/workflows/android.yml. */
const joinDeepLink = code => `quicklist://join?code=${encodeURIComponent(code)}`;
function openShareSheet(l) {
  if (typeof l === 'string') l = getList(l); if (!l) return;
  // Only the person who created the share may change what others can do with
  // it — everyone else sees the current setting as plain text.
  const owner = !l.ownerId || l.ownerId === authUid();
  const viewOnly = l.perms === 'view';
  const others = Math.max(0, (l.members || []).length - 1);
  openSheet(`
    <h2 class="sheet-title">Share &amp; collaborate</h2>
    <p class="sheet-sub">Anyone with this code can open this list — no account needed. Changes sync live for everyone.</p>
    <div class="share-code" id="share-code">${esc(l.code || '')}</div>
    <div class="sheet-actions">
      <button class="btn btn-soft" data-act="copycode" data-id="${l.id}">${I.copy} ${esc(tr('Copy code'))}</button>
      <button class="btn btn-c" style="--c:#21A971;--on:#fff" data-act="sharecode" data-id="${l.id}">${I.whatsapp} ${esc(tr('Share'))}</button>
    </div>
    <p class="field-label">${esc(tr('Who can change it'))}</p>
    ${owner ? `<div class="seg">
      <button class="seg-btn ${viewOnly ? '' : 'on'}" data-perms="edit" data-id="${l.id}">${esc(tr('Everyone can edit'))}</button>
      <button class="seg-btn ${viewOnly ? 'on' : ''}" data-perms="view" data-id="${l.id}">${esc(tr('View only'))}</button>
    </div>` : `<p class="sheet-sub">${esc(viewOnly ? tr('The owner made this list view-only.') : tr('Everyone with the code can edit this list.'))}</p>`}
    <div class="menu-list">
      <div class="menu-item" style="pointer-events:none">${I.users} ${esc(tr('In this list'))} <span class="mi-note">${esc(others ? tr('you + {n}', { n: others }) : tr('just you'))}</span></div>
      <button class="menu-item danger" data-act="stopshare" data-id="${l.id}">${I.trash} ${esc(tr('Stop sharing this copy'))}</button>
    </div>
    <p class="auth-foot">${I.shield}<span>${esc(tr('The code is like a key — only share it with people you want in this list.'))}</span></p>
  `);
}
/* Owner flips the collaboration permission. Pushed immediately (not debounced)
   so a revoked editing right takes effect on the other devices at once. */
function setPerms(id, perms) {
  const l = getList(id); if (!l || !l.shared) return;
  if (l.ownerId && l.ownerId !== authUid()) { toast(tr('Only the owner can change this')); return; }
  const next = perms === 'view' ? 'view' : 'edit';
  if (l.perms === next) return;
  l.perms = next; touch(l); save(); pushSharedNow(l);
  buzz(8); openShareSheet(l); rerender();
  toast(next === 'view' ? tr('Now view-only for everyone else') : tr('Everyone with the code can edit'));
}
function openJoinSheet() {
  openSheet(`
    <h2 class="sheet-title">Join a shared list</h2>
    <p class="sheet-sub">Enter a code someone shared with you to open their list and edit it together — no account needed.</p>
    <form id="join-form" class="auth-form" autocomplete="off">
      <input class="field code-input" name="code" placeholder="ABC123" autocapitalize="characters" autocomplete="off" maxlength="10" aria-label="List code">
      <p class="auth-error" id="join-error" role="alert"></p>
      <button class="btn btn-c btn-block" style="--c:#5A63E0;--on:#fff" type="submit">Join list</button>
    </form>
    <p class="auth-foot">${I.users}<span>${CLOUD_ENABLED ? 'You and everyone with the code see the same list, live.' : 'Cloud sharing isn\'t set up on this build yet.'}</span></p>
  `);
}
/* App-shortcut launches (?new=1 / ?streak=1 / ?joincode=1) — the manifest
   shortcuts a user pins from the home screen (long-press the app icon). The
   param is stripped first so a reload doesn't repeat the action. */
function handleShortcutParams() {
  let q; try { q = new URLSearchParams(location.search); } catch (e) { return; }
  const act = q.get('new') ? 'new' : q.get('streak') ? 'streak' : q.get('joincode') ? 'join' : '';
  if (!act) return;
  try { history.replaceState({ v: 'home' }, '', location.pathname); } catch (e) { }
  if (act === 'new') { const l = createList(); showDetail(l.id); setTimeout(() => $('#add-input').focus(), 320); }
  else if (act === 'streak') showStreak();
  else openJoinSheet();
}

/* Opened from a shared link (…/?join=CODE): join that list straight away.
   The param is stripped from the URL first so a reload doesn't re-trigger it. */
/* Join a shared list by code and open it. Single implementation behind every
   entry point: the web ?join= link, and the quicklist://join deep link that a
   WhatsApp tap fires straight into the installed app. */
async function joinByCodeFlow(code) {
  if (!code || code.length < 4) return;
  toast(tr('Opening the shared list…'));
  try {
    const l = await joinByCode(code);
    showDetail(l.id);
    toast(tr('Joined the list'));
    maybeSuggestApp();
  } catch (e) { toast(shareErrMsg(e)); }
}
/* An invite should end inside the installed app whenever possible: after a
   successful WEB join on an Android phone, offer the Play Store once. The
   join already happened — this is a doorway, never a wall. */
function maybeSuggestApp() {
  if (IS_NATIVE || !/Android/i.test(navigator.userAgent || '')) return;
  setTimeout(() => toast(tr('QuickList is also on Google Play'), tr('Get the app'), () => window.open(PLAY_URL, '_blank', 'noopener')), 1600);
}

async function handleJoinLink() {
  let code = '';
  try { code = cleanCode(new URLSearchParams(location.search).get('join')); } catch (e) { }
  if (!code || code.length < 4) return;
  try { history.replaceState(null, '', location.pathname); } catch (e) { }
  await joinByCodeFlow(code);
}

async function handleJoinSubmit(form) {
  const err = $('#join-error'), btn = form.querySelector('button[type=submit]');
  const code = (new FormData(form).get('code') || '').trim();
  if (err) err.textContent = '';
  if (btn) { btn.disabled = true; btn.textContent = 'Joining…'; }
  try {
    const l = await joinByCode(code);
    // Deterministic hand-off from the join sheet to the list (no history race) so
    // the back button leaves the list on the first tap. See openDetailFromSheet.
    openDetailFromSheet(l.id);
    toast(tr('Joined the list'));
  } catch (e) {
    if (err) err.textContent = shareErrMsg(e);
    if (btn) { btn.disabled = false; btn.textContent = 'Join list'; }
  }
}
async function shareCodeOut(id) {
  const l = getList(id); if (!l || !l.code) return;
  await shareOut(shareMessage(l));
}
async function copyCode(id) {
  const l = getList(id); if (!l || !l.code) return;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(l.code);
    else { const ta = document.createElement('textarea'); ta.value = l.code; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
    buzz(10); toast(tr('Code copied'));
  } catch (e) { toast(tr('Could not copy')); }
}

/* ====================== 6g. Scroll + minimal custom scrollbar ======================
   The detail page is a dedicated scroll container (#page-detail, see CSS) with
   native momentum scrolling. On top of that we draw ONE minimal, always-visible,
   grabbable thumb on the right edge — it reflects the scroll position and can be
   dragged or tapped to move through long lists. It never blocks normal scrolling
   (it's a narrow overlay; the rest of the page scrolls natively as usual). */
/* The active scroll container: the detail list OR the home list-of-lists.
   Both are dedicated scroll containers, so the scrollbar works on either. */
const activeScroller = () => view.name === 'detail' ? $('#page-detail') : $('#page-home');
function updateScrollbar() {
  const sc = activeScroller(), bar = $('#scrollbar'), thumb = $('#scrollthumb');
  if (!sc || !bar || !thumb) return;
  const ch = sc.clientHeight, sh = sc.scrollHeight, st = sc.scrollTop;
  const trackH = bar.clientHeight;
  if (sh <= ch + 4 || trackH <= 0) { thumb.style.opacity = '0'; return; }   // nothing to scroll
  thumb.style.opacity = '1';
  const thumbH = clamp((ch / sh) * trackH, 44, trackH);
  const maxScroll = sh - ch;
  const top = maxScroll > 0 ? (st / maxScroll) * (trackH - thumbH) : 0;
  thumb.style.height = thumbH + 'px';
  thumb.style.transform = `translateY(${Math.round(top)}px)`;
}
let sbRaf = 0;
function onDetailScroll() { if (sbRaf) return; sbRaf = requestAnimationFrame(() => { sbRaf = 0; updateScrollbar(); }); }
function initScrollbar() {
  const bar = $('#scrollbar');
  if (!bar) return;
  // Listen to both scroll containers (home + detail); only the active one is visible.
  ['#page-home', '#page-detail'].forEach(sel => { const el = $(sel); if (el) el.addEventListener('scroll', onDetailScroll, { passive: true }); });
  window.addEventListener('resize', () => updateScrollbar(), { passive: true });
  // Only the THUMB is interactive (the track has pointer-events:none in CSS).
  // A finger scrolling near the right edge must always get native scrolling —
  // grabbing is opt-in by pressing the thumb itself, like WhatsApp's handle.
  const thumb = $('#scrollthumb');
  thumb.addEventListener('pointerdown', e => {
    const sc = activeScroller(); if (!sc) return;
    const barRect = bar.getBoundingClientRect();
    const thumbRect = thumb.getBoundingClientRect();
    const trackH = bar.clientHeight, thumbH = thumbRect.height;
    const maxScroll = sc.scrollHeight - sc.clientHeight;
    if (maxScroll <= 0) return;
    e.preventDefault();
    bar.classList.add('dragging');
    try { thumb.setPointerCapture(e.pointerId); } catch (_) { }
    const grabOffset = e.clientY - thumbRect.top;   // keep the grab point under the finger
    const apply = clientY => {
      const range = trackH - thumbH;
      const frac = range > 0 ? clamp((clientY - barRect.top - grabOffset) / range, 0, 1) : 0;
      sc.scrollTop = frac * maxScroll;
    };
    const move = me => apply(me.clientY);
    const end = () => {
      bar.classList.remove('dragging');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('pointerup', end, { once: true });
    window.addEventListener('pointercancel', end, { once: true });
  });
}

/* ====================== 6h. Toast ====================== */
let toastT = null, toastFn = null;
function toast(msg, actionLabel, fn) {
  toastFn = fn || null;
  $('#toast-root').innerHTML = `<div class="toast">${esc(msg)}${actionLabel ? `<button class="toast-action" data-toast-action>${esc(actionLabel)}</button>` : ''}</div>`;
  requestAnimationFrame(() => $('#toast-root').firstElementChild?.classList.add('show'));
  clearTimeout(toastT);
  toastT = setTimeout(() => { const el = $('#toast-root').firstElementChild; if (el) { el.classList.remove('show'); setTimeout(() => $('#toast-root').innerHTML = '', 280); } }, 3800);
}

/* ====================== Event wiring ====================== */
document.addEventListener('click', e => {
  const t = e.target.closest('[data-open],[data-menu],[data-new],[data-act],[data-color],[data-check],[data-qty],[data-del],[data-sort],[data-filter],[data-clear-filters],[data-toast-action],[data-auth],[data-set-theme],[data-achv-tab],[data-open-archived],[data-open-trash],[data-due-q],[data-due-rem],[data-due-remove],[data-pend-clear],[data-set-lang],[data-price],[data-price-remove],[data-budget-remove],[data-budget-open],[data-tour],[data-perms]');
  if (!t) return;

  if (t.hasAttribute('data-perms')) return setPerms(t.dataset.id, t.dataset.perms);

  if (t.dataset.setTheme) { setTheme(t.dataset.setTheme); buzz(8); return openSettingsSheet(); }
  if (t.dataset.achvTab) { buzz(6); return setAchvTab(t.dataset.achvTab); }
  if (t.hasAttribute('data-open-archived')) return openArchivedSheet();
  if (t.hasAttribute('data-open-trash')) return openTrashSheet();
  if (t.hasAttribute('data-due-q')) return applyDue(parseInt(t.dataset.dueQ, 10) || null);
  if (t.hasAttribute('data-due-remove')) return applyDue(null);
  if (t.hasAttribute('data-due-rem')) {
    dueRem = !dueRem;
    t.classList.toggle('on', dueRem); t.setAttribute('aria-checked', dueRem);
    buzz(8); return;
  }
  if (t.hasAttribute('data-pend-clear')) {
    const k = t.dataset.pendClear;
    if (k === 'pri') pendingPri = null;
    if (k === 'due') { pendingDue = null; pendingRem = false; }
    if (k === 'price') pendingPrice = null;
    renderPendChips(); buzz(6); return;
  }
  if (t.dataset.tour) { tourAction(t.dataset.tour); return; }
  if (t.dataset.price) { openPriceSheet(t.dataset.price); return; }
  if (t.hasAttribute('data-price-remove')) { applyPrice(null); return; }
  if (t.dataset.budgetOpen) { openBudgetSheet(t.dataset.budgetOpen); return; }
  if (t.dataset.budgetRemove) {
    const bl = getList(t.dataset.budgetRemove);
    if (bl) { bl.budget = null; touch(bl); save(); noAnim = true; renderDetail(); }
    closeSheet(); buzz(8); toast(tr('Budget removed'));
    return;
  }
  if (t.dataset.setLang) {
    const code = t.dataset.setLang;
    if (window.I18N && code !== I18N.current()) {
      settings.lang = code; saveSettings(); buzz(12);
      // onChange → relocalize() repaints the app; reopen the picker so the
      // user sees the new language applied to the sheet they are looking at.
      I18N.setLang(code).then(() => openLanguageSheet());
    }
    return;
  }
  if (t.dataset.auth) return handleAuth(t.dataset.auth);
  if (t.dataset.menu) { e.stopPropagation(); return openListMenu(t.dataset.menu); }
  if (t.hasAttribute('data-open')) return showDetail(t.dataset.open);
  if (t.hasAttribute('data-new')) { const l = createList(); showDetail(l.id); setTimeout(() => $('#add-input').focus(), 320); return; }
  if (t.dataset.check) return toggleItem(t.dataset.check);
  if (t.dataset.del) return deleteItem(t.dataset.del);
  if (t.dataset.qty) return bumpQty(t.dataset.qty);
  if (t.dataset.color) return setColor(t.dataset.id, t.dataset.color);
  if (t.hasAttribute('data-clear-filters')) { homeQuery = ''; $('#home-search').value = ''; state.filterColor = null; save(); renderHome(); return; }
  if (t.hasAttribute('data-toast-action')) { if (toastFn) { toastFn(); toastFn = null; } $('#toast-root').innerHTML = ''; return; }

  if (t.hasAttribute('data-sort')) {
    state.sort = t.dataset.sort; save(); renderHome();
    [...document.querySelectorAll('.seg-btn')].forEach(b => b.classList.toggle('on', b.dataset.sort === state.sort));
    return;
  }
  if (t.hasAttribute('data-filter')) {
    state.filterColor = t.dataset.filter || null; save(); renderHome();
    [...document.querySelectorAll('.fcell')].forEach(b => b.classList.toggle('on', (b.dataset.filter || '') === (state.filterColor || '')));
    return;
  }

  if (t.dataset.act) {
    const id = t.dataset.id, act = t.dataset.act;
    if (act === 'open') { openDetailFromSheet(id); }
    else if (act === 'pin') { closeSheet(); togglePin(id); rerender(); }
    else if (act === 'tidy') { closeSheet(); toggleTidy(id); }
    else if (act === 'color') { closeSheet(); setTimeout(() => openColorSheet(id), 280); }
    else if (act === 'copy') { closeSheet(); copyList(id); }
    else if (act === 'whatsapp') { closeSheet(); shareInvite(id); }
    else if (act === 'duplicate') { duplicateList(id); }
    else if (act === 'cleardone') { closeSheet(); clearDone(id); }
    else if (act === 'archive') { closeSheet(); setTimeout(() => archiveList(id), 60); }
    else if (act === 'unarchive') { unarchiveList(id); openArchivedSheet(); }
    else if (act === 'restore') { restoreTrash(id); openTrashSheet(); }
    else if (act === 'purge') { purgeTrash(id); openTrashSheet(); }
    else if (act === 'delete') { closeSheet(); setTimeout(() => deleteList(id), 60); }
    else if (act === 'share') { closeSheet(); setTimeout(() => createShare(id), 60); }
    else if (act === 'stopshare') { stopSharing(id); }
    else if (act === 'copycode') { copyCode(id); }
    else if (act === 'sharecode') { shareCodeOut(id); }
    else if (act === 'join') { openJoinSheet(); }
  }
});

$('#fab').addEventListener('click', () => { const l = createList(); showDetail(l.id); setTimeout(() => $('#add-input').focus(), 320); });
$('#join-fab').addEventListener('click', openJoinSheet);
$('#sort-btn').addEventListener('click', openFindSheet);
$('#achv-btn').addEventListener('click', () => { achvTab = 'badges'; openAchievementsSheet(); });
$('#settings-btn').addEventListener('click', openSettingsSheet);
$('#avatar').addEventListener('click', () => { authMode = 'signin'; openAccountSheet(); });
/* Caps Lock is the single most common reason a password "stops working", and on
   a hardware keyboard nothing tells you it's on — the field just keeps failing.
   Capture phase so it still fires while the sheet handles its own keys. */
function updateCapsHint(e) {
  const el = e.target;
  if (!el || el.name !== 'password') return;
  const hint = $('#caps-hint'); if (!hint) return;
  let on = false;
  try { on = !!(e.getModifierState && e.getModifierState('CapsLock')); } catch (err) { }
  hint.hidden = !on;
}
document.addEventListener('keydown', updateCapsHint, true);
document.addEventListener('keyup', updateCapsHint, true);
document.addEventListener('focusout', e => {
  if (e.target && e.target.name === 'password') { const h = $('#caps-hint'); if (h) h.hidden = true; }
}, true);

document.addEventListener('submit', e => {
  // getAttribute, NOT .id: a form control named "id" shadows the form's .id
  // property (that's how the login form once slipped past this handler and
  // submitted natively). The attribute lookup can't be shadowed.
  const fid = e.target.getAttribute && e.target.getAttribute('id');
  if (fid === 'auth-form') { e.preventDefault(); handleAuthSubmit(e.target); }
  if (fid === 'reset-form') { e.preventDefault(); handleResetSubmit(e.target); }
  if (fid === 'join-form') { e.preventDefault(); handleJoinSubmit(e.target); }
  if (fid === 'due-form') {
    e.preventDefault();
    const v = document.getElementById('due-custom') && document.getElementById('due-custom').value;
    const ts = v ? new Date(v).getTime() : NaN;
    if (Number.isFinite(ts)) applyDue(ts);
  }
});
$('#detail-back').addEventListener('click', () => { try { document.activeElement && document.activeElement.blur(); } catch (e) { } navBack(); });
$('#detail-copy').addEventListener('click', () => copyList(view.id));
$('#detail-whatsapp').addEventListener('click', () => shareInvite(view.id));
$('#detail-menu').addEventListener('click', () => openDetailMenu(view.id));
$('#detail-meta').addEventListener('click', () => openColorSheet(view.id));

$('#detail-title').addEventListener('input', () => { const l = getList(view.id); if (l && canEdit(l)) { l.title = cleanText($('#detail-title').value, MAX.title); touch(l); save(); } });

$('#home-search').addEventListener('input', e => { homeQuery = e.target.value; renderHome(); });
$('#search-clear').addEventListener('click', () => { homeQuery = ''; $('#home-search').value = ''; renderHome(); $('#home-search').focus(); });

function submitAdd() {
  const el = edEl(), v = editorValue(el).trim();
  if (!v) return;
  addItems(v);
  edClear(el); syncSend();
}
$('#addbar').addEventListener('submit', e => { e.preventDefault(); submitAdd(); });
// contenteditable: Enter adds the item (a form never auto-submits from a div)
$('#add-input').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitAdd(); }
});
// keep the :empty placeholder honest — a lone <br> left after deleting all text
// still counts as empty (paste is handled by the document-level listener above)
$('#add-input').addEventListener('input', () => { const el = edEl(); if (el && !el.textContent) el.innerHTML = ''; syncSend(); scrollCaretIntoView(el); });
$('#mic').addEventListener('click', toggleVoice);
$('#img-btn').addEventListener('click', () => pickImageFor('new'));
$('#img-input').addEventListener('change', e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) onImagePicked(f); });

$('#items').addEventListener('pointerdown', onPointerDown);
// Tap item text to edit — click never fires during scroll, so this never conflicts
$('#items').addEventListener('click', e => {
  if (drag) return;
  const img = e.target.closest('[data-img]');
  if (img) { openImage(img.dataset.img); return; }
  const text = e.target.closest('.item-text');
  if (text) beginEdit(text.dataset.edit);
});

/* ---- WYSIWYG rich text (bold / underline / text colour / container colour) ----
   The user NEVER sees markup. The add bar and the inline item editor are
   contenteditable surfaces: tapping B/U/A applies the style visually to the
   live selection, exactly like Apple Notes / Google Docs. PERSISTENCE IS
   UNCHANGED — on save the editor DOM is serialised back to the same
   lightweight markers as before (**bold**, __underline__, {c:#hex}…{/c}), so
   storage, cloud sync, shared lists and every existing list keep working with
   zero migration, and fmtText() renders rows exactly as it always has. */
const edEl = () => $('#add-input');
const edPlain = el => String((el && el.textContent) || '').replace(/\u00A0/g, ' ').trim();
function edClear(el) { if (el) el.innerHTML = ''; }
function edSetText(el, text) { if (el) el.textContent = text; }
/* Keep the caret inside the visible box while typing.
   A <textarea> scrolls to follow the caret for free; a contenteditable does
   NOT. Once the composer hit its max-height the line being typed sat below the
   fold with scrollTop stuck at 0 — you were writing blind. Called on every
   input in both editors, and after each voice transcript. */
function scrollCaretIntoView(el) {
  if (!el || el.scrollHeight <= el.clientHeight) return;   // nothing to scroll
  const sel = getSelection();
  if (!sel || !sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer)) return;          // caret is in another field
  const rect = range.getClientRects()[0] || range.getBoundingClientRect();
  // A collapsed caret on a fresh line can measure as all-zero; the only way to
  // get there is by appending, so following the bottom is the right guess.
  if (!rect || (!rect.height && !rect.top)) { el.scrollTop = el.scrollHeight; return; }
  const box = el.getBoundingClientRect();
  if (rect.bottom > box.bottom) el.scrollTop += rect.bottom - box.bottom;
  else if (rect.top < box.top) el.scrollTop -= box.top - rect.top;
}
function placeCaretEnd(el) {
  try {
    const r = document.createRange(); r.selectNodeContents(el); r.collapse(false);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  } catch (e) { }
}
function cssColorToHex(c) {
  if (!c) return null;
  c = String(c).trim();
  if (/^#[0-9A-Fa-f]{6}$/.test(c)) return c.toUpperCase();
  if (/^#[0-9A-Fa-f]{3}$/.test(c)) return ('#' + c[1] + c[1] + c[2] + c[2] + c[3] + c[3]).toUpperCase();
  const m = c.match(/^rgba?\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)/i);
  if (!m) return null;
  return '#' + [m[1], m[2], m[3]].map(n => Math.min(255, +n).toString(16).padStart(2, '0')).join('').toUpperCase();
}
/* Editor DOM → marker text. Walks the edited nodes tracking the inherited
   bold/underline/colour context (handles <b>/<strong>/<u>/<font>/styled spans —
   everything the browser's rich-text commands can produce). Block boundaries
   become newlines FIRST, and each line's runs are wrapped independently, so a
   marker can never span two lines (multi-line paste → clean per-item markers). */
function editorValue(root) {
  if (!root) return '';
  let defColor = null;
  try { defColor = cssColorToHex(getComputedStyle(root).color); } catch (e) { }
  const lines = [[]];
  const put = (text, f) => { if (text) lines[lines.length - 1].push({ t: text, b: f.b, u: f.u, c: f.c }); };
  const nl = () => { if (lines[lines.length - 1].length) lines.push([]); };
  const BLOCK = /^(DIV|P|LI|UL|OL|BLOCKQUOTE|H[1-6])$/;
  (function walk(node, f) {
    for (const ch of node.childNodes) {
      if (ch.nodeType === 3) { put(ch.nodeValue.replace(/\u00A0/g, ' '), f); continue; }
      if (ch.nodeType !== 1) continue;
      const tag = ch.tagName;
      if (tag === 'BR') { nl(); continue; }
      const st = ch.style || {};
      const g = { ...f };
      if (tag === 'B' || tag === 'STRONG') g.b = true;
      if (tag === 'U') g.u = true;
      const fw = String(st.fontWeight || '');
      if (fw) g.b = fw === 'bold' || fw === 'bolder' || parseInt(fw, 10) >= 600;
      const td = String(st.textDecorationLine || st.textDecoration || '');
      if (/underline/.test(td)) g.u = true; else if (/\bnone\b/.test(td)) g.u = false;
      const col = cssColorToHex((tag === 'FONT' && ch.getAttribute('color')) || st.color);
      if (col) g.c = (col === defColor) ? null : col;
      const block = BLOCK.test(tag);
      if (block) nl();
      walk(ch, g);
      if (block) nl();
    }
  })(root, { b: false, u: false, c: null });
  return lines.map(runs => {
    const merged = [];                                    // fuse equal neighbours so markers don't fragment
    for (const r of runs) {
      const last = merged[merged.length - 1];
      if (last && last.b === r.b && last.u === r.u && last.c === r.c) last.t += r.t;
      else merged.push({ ...r });
    }
    return merged.map(r => {
      const lead = r.t.match(/^\s*/)[0], rest = r.t.slice(lead.length);
      const trail = rest.match(/\s*$/)[0], core = rest.slice(0, rest.length - trail.length);
      if (!core || (!r.b && !r.u && !r.c)) return r.t;    // whitespace / unformatted → as-is
      let w = core;
      if (r.u) w = '__' + w + '__';
      if (r.b) w = '**' + w + '**';
      if (r.c) w = '{c:' + r.c + '}' + w + '{/c}';
      return lead + w + trail;
    }).join('');
  }).filter(s => s.trim()).join('\n').trim();
}
const fmtTarget = () => { const a = document.activeElement; return (a && (a.id === 'add-input' || a.classList.contains('item-edit'))) ? a : edEl(); };
function execFmt(cmd, val) {
  const input = fmtTarget(); if (!input) return;
  if (document.activeElement !== input) { input.focus(); placeCaretEnd(input); }
  // foreColor via CSS spans; bold/underline as plain <b>/<u> — both serialise fine
  try { document.execCommand('styleWithCSS', false, cmd === 'foreColor'); } catch (e) { }
  try { document.execCommand(cmd, false, val); } catch (e) { }
  syncFmtState();
  if (input.id === 'add-input') syncSend();
}
function syncFmtState() {
  try {
    const bb = document.querySelector('[data-fmt="bold"]'), ub = document.querySelector('[data-fmt="underline"]');
    if (bb) bb.classList.toggle('on', document.queryCommandState('bold'));
    if (ub) ub.classList.toggle('on', document.queryCommandState('underline'));
  } catch (e) { }
}
document.addEventListener('selectionchange', () => {
  const a = document.activeElement;
  if (a && (a.id === 'add-input' || a.classList.contains('item-edit'))) syncFmtState();
});

/* ---- container colour (per-item card background) ----
   While editing an item it recolours THAT row live; in the add bar it tints the
   composer so you see exactly what the next item will look like (sticky until
   cleared or you leave the list). */
let pendingBg = null;
function applyAddbarBg() {
  const bar = $('#addbar'); if (!bar) return;
  bar.classList.toggle('tinted', !!pendingBg);
  if (pendingBg) bar.style.setProperty('--bg', pendingBg); else bar.style.removeProperty('--bg');
}
function setContainerBg(hex) {
  const a = document.activeElement;
  if (a && a.classList.contains('item-edit')) {
    const row = a.closest('.item'); const l = getList(view.id);
    const it = l && row && l.items.find(i => i.id === row.dataset.id);
    if (!it) return;
    it.bg = isBgHex(hex) ? hex : null; touch(l); save();
    row.classList.toggle('tinted', !!it.bg);
    if (it.bg) row.style.setProperty('--bg', it.bg); else row.style.removeProperty('--bg');
  } else {
    pendingBg = isBgHex(hex) ? hex : null;
    applyAddbarBg();
  }
}

/* ---- priority + due date (item metadata) ----
   Same dual targeting as the container colour: while editing an item they apply
   to THAT item instantly; from the add bar they park as pending chips shown
   above the composer and ride along with the next item added. */
let pendingPri = null, pendingDue = null, pendingRem = false, pendingPrice = null;
function renderPendChips() {
  const el = $('#pend-chips'); if (!el) return;
  const chips = [];
  if (pendingPri) chips.push(`<button class="pend-chip" data-pend-clear="pri" style="--pc:${PRI[pendingPri].color}" aria-label="Remove priority">${I.flag}<span>${PRI[pendingPri].label}</span>${I.x}</button>`);
  if (pendingDue) chips.push(`<button class="pend-chip" data-pend-clear="due" aria-label="Remove due date">${I.cal}<span>${esc(dueLabel(pendingDue))}</span>${pendingRem ? I.bell : ''}${I.x}</button>`);
  if (pendingPrice) chips.push(`<button class="pend-chip" data-pend-clear="price" aria-label="${esc(tr('Remove price'))}">${I.tag}<span>${esc(money(pendingPrice, viewCcy()))}</span>${I.x}</button>`);
  el.innerHTML = chips.join('');
  el.hidden = !chips.length;
}
/* Refresh one row's meta chips in place (keeps an open editor alive). */
function updateRowMeta(row, it) {
  const main = row && row.querySelector('.item-main'); if (!main) return;
  const old = main.querySelector('.item-meta'); if (old) old.remove();
  const html = itemMetaHTML(it);
  if (html) main.insertAdjacentHTML('beforeend', html);
}
function setPriority(p) {
  p = p ? parseInt(p, 10) : null;
  if (p && !PRI[p]) return;
  const a = document.activeElement;
  if (a && a.classList.contains('item-edit')) {
    const row = a.closest('.item'); const l = getList(view.id);
    const it = l && row && l.items.find(i => i.id === row.dataset.id);
    if (!it) return;
    it.pri = p; touch(l); save();
    updateRowMeta(row, it);
  } else {
    pendingPri = p;
    renderPendChips();
  }
}

/* ---- due-date sheet ---- */
let dueTarget = 'pending', dueRem = true;
const atTime = (d, h, m = 0) => { const x = new Date(d); x.setHours(h, m, 0, 0); return x; };
function quickEvening() {
  const now = new Date(); let d = atTime(now, 18), label = 'This evening';
  if (d - now < 15 * 60000) { d = atTime(new Date(now.getTime() + 864e5), 18); label = 'Tomorrow evening'; }
  return { ts: +d, label };
}
const quickTomorrow = () => +atTime(new Date(Date.now() + 864e5), 9);
function quickWeekend() {
  const now = new Date(); let add = (6 - now.getDay() + 7) % 7; if (!add) add = 7;
  return +atTime(new Date(now.getTime() + add * 864e5), 10);
}
function toLocalInput(ts) {
  const d = new Date(ts), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
function openDueSheet(target) {
  let cur = null, curRem = true;
  if (target !== 'pending') {
    const l = getList(view.id); const it = l && l.items.find(i => i.id === target);
    if (!it) return;
    cur = it.due; curRem = it.due ? it.rem !== false : true;
  } else { cur = pendingDue; curRem = pendingDue ? pendingRem : true; }
  dueTarget = target; dueRem = curRem;
  const eve = quickEvening();
  openSheet(`
    <h2 class="sheet-title">Due date</h2>
    <p class="sheet-sub">Give it a deadline — QuickList reminds you on time.</p>
    <div class="menu-list">
      <button class="menu-item" data-due-q="${eve.ts}">${I.cal} ${eve.label} <span class="mi-note">18:00</span></button>
      <button class="menu-item" data-due-q="${quickTomorrow()}">${I.cal} Tomorrow <span class="mi-note">09:00</span></button>
      <button class="menu-item" data-due-q="${quickWeekend()}">${I.cal} This weekend <span class="mi-note">Sat 10:00</span></button>
    </div>
    <p class="field-label">Pick date &amp; time</p>
    <form id="due-form" class="due-form">
      <input class="field" type="datetime-local" id="due-custom" value="${toLocalInput(cur || quickTomorrow())}">
      <button class="btn btn-c" type="submit" style="--c:#5A63E0;--on:#fff">Set</button>
    </form>
    <div class="set-list"><div class="set-row">
      <div class="set-label"><div class="set-title">Remind me</div><div class="set-desc">Notification when it's due.</div></div>
      <button class="toggle ${dueRem ? 'on' : ''}" data-due-rem role="switch" aria-checked="${dueRem}" aria-label="Remind me"></button>
    </div></div>
    ${cur ? `<button class="btn btn-ghost btn-block" data-due-remove style="margin-top:8px">${I.x}<span>Remove due date</span></button>` : ''}
  `);
}
function applyDue(ts) {
  const rem = ts ? dueRem : false;
  if (dueTarget === 'pending') { pendingDue = ts; pendingRem = rem; renderPendChips(); }
  else {
    const l = getList(view.id); const it = l && l.items.find(i => i.id === dueTarget);
    if (it) { it.due = ts; it.rem = rem; touch(l); save(); noAnim = true; renderDetail(); }
  }
  closeSheet();
  if (ts && rem) ensureNotifPermission();
  scheduleRemindersSoon();
  buzz(8);
  toast(ts ? 'Due ' + dueLabel(ts) : 'Due date removed');
}

/* ====================== First-run tutorial ======================
   Four cards shown ONCE, the first time the app is opened on this device.

   "Never again" is guaranteed by marking it seen the moment it is SHOWN, not
   when it is finished — otherwise swiping the sheet away or pressing back
   would bring it back on the next launch. The flag lives in the device-local
   settings (never synced), so it is per-device by design. */
const TOUR_STEPS = () => [
  { icon: I.palette, title: tr('Every list is a colour'),
    body: tr('Tap “New list” and pick a colour. No folders, no categories — the colour is how you spot it.') },
  { icon: I.mic, title: tr('Add things fast'),
    body: tr('Type it, paste a whole list at once, or tap the mic and say it. “Milk x2” sets the quantity, “Milk 2.50” sets the price.') },
  { icon: I.flag, title: tr('Organise as you go'),
    body: tr('Check things off, hold the grip to reorder, and add a priority, a due date or a reminder from the toolbar.') },
  { icon: I.tag, title: tr('Budgets and sharing'),
    body: tr('Prices add up against a budget while you shop. Share a list on WhatsApp, or let someone join it with a code.') },
];
let tourStep = 0;
function openTour() {
  tourStep = 0;
  settings.seenTour = true; saveSettings();   // mark seen up front — see note above
  renderTour();
}
function renderTour() {
  const steps = TOUR_STEPS(), s = steps[tourStep], last = tourStep === steps.length - 1;
  openSheet(`
    <div class="tour">
      <span class="tour-ic">${s.icon}</span>
      <h2 class="sheet-title">${esc(s.title)}</h2>
      <p class="tour-body">${esc(s.body)}</p>
      <div class="tour-dots">${steps.map((_, i) => `<i class="${i === tourStep ? 'on' : ''}"></i>`).join('')}</div>
      <button class="btn btn-c btn-block" data-tour="next">${esc(last ? tr('Start using QuickList') : tr('Next'))}</button>
      ${last ? '' : `<button class="btn btn-ghost btn-block" data-tour="skip" style="margin-top:8px">${esc(tr('Skip'))}</button>`}
    </div>`);
}
function tourAction(kind) {
  const steps = TOUR_STEPS();
  if (kind === 'skip' || tourStep >= steps.length - 1) { closeSheet(); buzz(8); return; }
  tourStep++; renderTour(); buzz(6);
}

/* ---- budget bar (detail view) ----
   Sits under the completion progress and only appears once the list actually
   involves money. With no budget set it still shows the running total, so
   pricing items is useful on its own. */
function renderBudgetBar(l) {
  const el = $('#budget-bar'); if (!el) return;
  if (!hasMoney(l)) { el.hidden = true; el.innerHTML = ''; return; }
  const ccy = listCcy(l), spent = listTotal(l), bud = l.budget || 0;
  const over = bud > 0 && spent > bud;
  const pct = bud > 0 ? Math.min(100, Math.round(spent / bud * 100)) : 0;
  el.hidden = false;
  el.classList.toggle('over', over);
  el.dataset.budgetOpen = l.id;
  el.innerHTML = `
    <span class="bud-row">
      <span class="bud-total">${I.tag}${esc(money(spent, ccy))}</span>
      <span class="bud-of">${bud > 0 ? esc(tr('of {total}', { total: money(bud, ccy) })) : esc(tr('Set a budget'))}</span>
      ${bud > 0 ? `<span class="bud-left">${esc(over
        ? tr('{amount} over', { amount: money(spent - bud, ccy) })
        : tr('{amount} left', { amount: money(bud - spent, ccy) }))}</span>` : ''}
    </span>
    ${bud > 0 ? `<span class="bud-track"><i style="width:${pct}%"></i></span>` : ''}`;
}

/* ---- budget sheet (per list) ---- */
function openBudgetSheet(id) {
  const l = getList(id); if (!l) return;
  const ccy = listCcy(l);
  const opts = [...new Set([ccy, ...CCY_CHOICES])]
    .map(c => `<option value="${c}"${c === ccy ? ' selected' : ''}>${c}</option>`).join('');
  openSheet(`
    <h2 class="sheet-title">${esc(tr('Budget'))}</h2>
    <p class="sheet-sub">${esc(tr('Set a spending limit — QuickList adds up the prices for you.'))}</p>
    <form id="budget-form" class="due-form" data-id="${id}">
      <input class="field" type="number" id="budget-amount" inputmode="decimal" step="0.01" min="0"
             placeholder="0.00" value="${l.budget || ''}" aria-label="${esc(tr('Budget'))}">
      <select class="field field-ccy" id="budget-ccy" aria-label="${esc(tr('Currency'))}">${opts}</select>
      <button class="btn btn-c" type="submit" style="--c:#5A63E0;--on:#fff">${esc(tr('Save'))}</button>
    </form>
    <div class="set-list">
      <div class="set-row">
        <div class="set-label"><div class="set-title">${esc(tr('Total'))}</div><div class="set-desc">${esc(tr('Every item price × its quantity.'))}</div></div>
        <span class="set-value">${esc(money(listTotal(l), ccy))}</span>
      </div>
      <div class="set-row">
        <div class="set-label"><div class="set-title">${esc(tr('Checked'))}</div><div class="set-desc">${esc(tr('What you have already ticked off.'))}</div></div>
        <span class="set-value">${esc(money(listChecked(l), ccy))}</span>
      </div>
    </div>
    <p class="auth-foot">${I.tag}<span>${esc(tr('Tip: type the price with the item — “Milk 2.50”.'))}</span></p>
    ${l.budget ? `<button class="btn btn-ghost btn-block" data-budget-remove="${id}" style="margin-top:8px">${I.x}<span>${esc(tr('Remove budget'))}</span></button>` : ''}
  `);
}
function saveBudget(form) {
  const l = getList(form.dataset.id); if (!l) return closeSheet();
  if (!guardEdit(l)) return closeSheet();
  const amount = normPrice(parseFloat(String($('#budget-amount').value).replace(',', '.')));
  const ccy = normCcy(($('#budget-ccy') || {}).value);
  l.budget = amount; l.currency = ccy || l.currency;
  touch(l); save(); noAnim = true; renderDetail();
  closeSheet(); buzz(8);
  toast(amount ? tr('Budget saved') : tr('Budget removed'));
}

/* ---- price sheet (per item, or pending for the next one added) ---- */
let priceTarget = null;
function openPriceSheet(target) {
  const l = getList(view.id); if (!l) return;
  let cur = null;
  if (target !== 'pending') {
    const it = l.items.find(i => i.id === target); if (!it) return;
    cur = it.price;
  } else cur = pendingPrice;
  priceTarget = target;
  openSheet(`
    <h2 class="sheet-title">${esc(tr('Price'))}</h2>
    <p class="sheet-sub">${esc(tr('Counts towards the list total.'))}</p>
    <form id="price-form" class="due-form">
      <input class="field" type="number" id="price-amount" inputmode="decimal" step="0.01" min="0"
             placeholder="0.00" value="${cur || ''}" aria-label="${esc(tr('Price'))}">
      <button class="btn btn-c" type="submit" style="--c:#5A63E0;--on:#fff">${esc(tr('Set'))}</button>
    </form>
    ${cur ? `<button class="btn btn-ghost btn-block" data-price-remove style="margin-top:8px">${I.x}<span>${esc(tr('Remove price'))}</span></button>` : ''}
  `);
}
function applyPrice(v) {
  const price = normPrice(typeof v === 'number' ? v : parseFloat(String(v == null ? '' : v).replace(',', '.')));
  if (priceTarget === 'pending') { pendingPrice = price; renderPendChips(); }
  else {
    const l = getList(view.id); const it = l && l.items.find(i => i.id === priceTarget);
    if (it) { it.price = price; touch(l); save(); noAnim = true; renderDetail(); }
  }
  closeSheet(); buzz(8);
  toast(price ? tr('Price set') : tr('Price removed'));
}
/* Sheet forms are rebuilt on every open, so listen at the document level.
   Scoped by id so the add bar's own submit is untouched. */
document.addEventListener('submit', e => {
  const f = e.target;
  if (!f || !f.id) return;
  if (f.id === 'price-form') { e.preventDefault(); applyPrice($('#price-amount').value); }
  else if (f.id === 'budget-form') { e.preventDefault(); saveBudget(f); }
});

/* ---- reminders engine ----
   In the installed app, @capacitor/local-notifications schedules REAL OS
   notifications (they fire with the app closed). On the plain web there is no
   reliable closed-tab scheduling, so the fallback is an in-page timer + the
   Notification API while QuickList is open. The schedule is re-synced from the
   data (debounced) after every save, so done/deleted/edited items are always
   reflected — the state is the single source of truth. */
const LN = () => (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications) || null;
const notifId = id => { let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h) % 2147483000; };
let remTimer = null, remSyncT = null;
function scheduleRemindersSoon() { clearTimeout(remSyncT); remSyncT = setTimeout(() => { syncReminders().catch(() => { }); }, 1500); }
function dueRemindables() {
  const out = [];
  for (const l of (state && state.lists) || []) {
    if (l.archived) continue;
    for (const it of l.items) if (!it.done && it.rem && it.due && it.due > Date.now()) out.push({ l, it });
  }
  out.sort((a, b) => a.it.due - b.it.due);
  return out.slice(0, 50);   // Android caps pending alarms; 50 nearest is plenty
}
async function syncReminders() {
  const top = dueRemindables();
  const ln = LN();
  if (ln) {
    try {
      const perm = await ln.checkPermissions();
      if (!perm || perm.display !== 'granted') return;
      const pending = await ln.getPending();
      if (pending && pending.notifications && pending.notifications.length) {
        await ln.cancel({ notifications: pending.notifications.map(n => ({ id: n.id })) });
      }
      if (top.length) {
        await ln.schedule({
          notifications: top.map(({ l, it }) => ({
            id: notifId(it.id),
            title: cleanText(stripFmt(it.text), 60) || 'Reminder',
            body: (l.title ? cleanText(stripFmt(l.title), 40) : 'QuickList') + ' · due now',
            schedule: { at: new Date(it.due), allowWhileIdle: true },
          })),
        });
      }
    } catch (e) { /* plugin missing from an old build — web fallback below is separate */ }
    return;
  }
  // Web: one timer for the nearest reminder while the app is open
  clearTimeout(remTimer);
  if (!top.length) return;
  const next = top[0];
  const wait = Math.min(next.it.due - Date.now(), 2147000000);
  remTimer = setTimeout(() => {
    const txt = stripFmt(next.it.text) || 'Reminder';
    buzz(20);
    toast('⏰ ' + txt);
    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification('QuickList', { body: txt });
      }
    } catch (e) { }
    syncReminders().catch(() => { });
  }, wait);
}
async function ensureNotifPermission() {
  try {
    const ln = LN();
    if (ln) {
      const p = await ln.checkPermissions();
      if (!p || p.display !== 'granted') { await ln.requestPermissions(); scheduleRemindersSoon(); }
    } else if ('Notification' in window && Notification.permission === 'default') {
      await Notification.requestPermission();
    }
  } catch (e) { }
}

// pointerdown + preventDefault keeps the editor focused and its selection intact
document.addEventListener('pointerdown', e => {
  const sw = e.target.closest('[data-fmt-color]');
  if (sw) {
    e.preventDefault();
    const input = fmtTarget(), hex = sw.dataset.fmtColor;
    // "remove colour" = repaint with the editor's own default ink — the
    // serialiser resolves that back to "no colour marker"
    let val = hex;
    if (!val) { try { val = getComputedStyle(input).color; } catch (x) { val = 'inherit'; } }
    execFmt('foreColor', val);
    $('#fmt-colors').hidden = true;
    buzz(6);
    return;
  }
  const fill = e.target.closest('[data-fmt-fill]');
  if (fill) {
    e.preventDefault();
    setContainerBg(fill.dataset.fmtFill || null);
    $('#fmt-fills').hidden = true;
    buzz(6);
    return;
  }
  const pri = e.target.closest('[data-fmt-pri]');
  if (pri) {
    e.preventDefault();
    setPriority(pri.dataset.fmtPri || null);
    $('#fmt-pris').hidden = true;
    buzz(6);
    return;
  }
  const b = e.target.closest('[data-fmt]'); if (!b) return;
  const kind = b.dataset.fmt;
  // The due button deliberately does NOT preventDefault: the editor should blur
  // (committing an in-progress edit) before the sheet opens. Grab the target
  // item NOW, while the editor still exists.
  if (kind === 'due' || kind === 'price') {
    const a = document.activeElement;
    const row = a && a.classList.contains('item-edit') ? a.closest('.item') : null;
    const target = row ? row.dataset.id : 'pending';
    const open = kind === 'due' ? openDueSheet : openPriceSheet;
    setTimeout(() => open(target), 120);
    buzz(6);
    return;
  }
  e.preventDefault();
  const hideRows = except => ['#fmt-colors', '#fmt-fills', '#fmt-pris'].forEach(s => { if (s !== except) $(s).hidden = true; });
  if (kind === 'color') { const row = $('#fmt-colors'); const show = row.hidden; hideRows('#fmt-colors'); row.hidden = !show; buzz(6); return; }
  if (kind === 'fill') { const row = $('#fmt-fills'); const show = row.hidden; hideRows('#fmt-fills'); row.hidden = !show; buzz(6); return; }
  if (kind === 'pri') { const row = $('#fmt-pris'); const show = row.hidden; hideRows('#fmt-pris'); row.hidden = !show; buzz(6); return; }
  execFmt(kind === 'bold' ? 'bold' : 'underline');
  buzz(6);
});
// The formatting bar only appears while an editor is focused (add or edit)
document.addEventListener('focusin', e => {
  if (!e.target.matches('#add-input, .item-edit')) return;
  document.body.classList.add('fmt-on');
  $('#fmt-colors').hidden = true;   // swatch rows start collapsed for each field
  $('#fmt-fills').hidden = true;
  $('#fmt-pris').hidden = true;
  syncFmtState();
});
document.addEventListener('focusout', e => {
  if (!e.target.matches('#add-input, .item-edit')) return;
  setTimeout(() => { const a = document.activeElement; if (!a || !a.matches('#add-input, .item-edit')) { document.body.classList.remove('fmt-on'); $('#fmt-colors').hidden = true; $('#fmt-fills').hidden = true; $('#fmt-pris').hidden = true; } }, 60);
});
/* Follow the caret in BOTH editors — typing, pasting, and arrowing/clicking
   around. The composer is the one that can overflow (it has a max-height), but
   wiring the inline editor too keeps the behaviour identical in each. */
document.addEventListener('input', e => {
  const el = e.target && e.target.closest && e.target.closest('#add-input, .item-edit');
  if (el) scrollCaretIntoView(el);
});
document.addEventListener('keyup', e => {
  if (!/^(Arrow|Page|Home|End)/.test(e.key)) return;
  const el = e.target && e.target.closest && e.target.closest('#add-input, .item-edit');
  if (el) scrollCaretIntoView(el);
});
// Paste lands as PLAIN text (no foreign HTML can enter the editor). A block
// pasted into the add bar still becomes multiple clean items, as before.
document.addEventListener('paste', e => {
  const el = e.target && e.target.closest && e.target.closest('#add-input, .item-edit');
  if (!el) return;
  e.preventDefault();
  const txt = (e.clipboardData || window.clipboardData)?.getData('text') || '';
  if (!txt.trim()) return;
  if (el.id === 'add-input' && /[\n,]/.test(txt)) { addItems(txt); edClear(el); syncSend(); return; }
  try { document.execCommand('insertText', false, txt.replace(/\s+/g, ' ')); } catch (x) { }
  if (el.id === 'add-input') syncSend();
});

/* Keep the add bar visible above the on-screen keyboard. The visualViewport
   shrinks when the keyboard opens; lift the bar by that amount so you can always
   see what you're typing. Works whether or not the WebView honours
   interactive-widget=resizes-content. */
function syncKeyboard() {
  const vv = window.visualViewport; if (!vv) return;
  const kb = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
  document.documentElement.style.setProperty('--kb', kb + 'px');
  document.body.classList.toggle('kb-open', kb > 80);
}
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncKeyboard);
  window.visualViewport.addEventListener('scroll', syncKeyboard);
}
$('#add-input').addEventListener('focus', () => {
  setTimeout(() => { syncKeyboard(); try { $('#add-input').scrollIntoView({ block: 'nearest' }); } catch (e) { } }, 250);
});
$('#add-input').addEventListener('blur', () => { setTimeout(syncKeyboard, 50); });

$('#backdrop').addEventListener('click', closeSheet);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { if (sheetOpen()) closeSheet(); else if (view.name !== 'home') navBack(); }
});

/* Drag-state safety cleanup (native scroll needs no JS) */
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (drag) onDragEnd(); return; }
  // Coming back to an app that stayed open across midnight (or all day in the
  // background) must still count the new day — reload isn't required.
  if (state && touchStreak()) {
    save(); streakToast(); checkBadges(); renderStreakChip();
    if (view.name === 'streak') renderStreakPage();
  }
  scheduleRemindersSoon();   // returning to the app: re-arm the reminder schedule
});

/* ====================== 7. Init ====================== */
/* ====================== i18n glue ====================== */
/* Translate the static markup that lives in index.html.

   The ORIGINAL English text is snapshotted into a data-* attribute on the
   first pass — which runs before anything dynamic is rendered — and every
   later pass translates from that snapshot. Without the snapshot a second
   pass would feed an already-translated string back in as the lookup key and
   permanently lose the original. */
let staticI18nReady = false;
function applyStaticI18n() {
  const swap = (sel, attr, cache) => document.querySelectorAll(sel).forEach(el => {
    if (!staticI18nReady && !el.dataset[cache]) el.dataset[cache] = el.getAttribute(attr) || '';
    if (el.dataset[cache]) el.setAttribute(attr, tr(el.dataset[cache]));
  });
  swap('[aria-label]', 'aria-label', 'i18nAria');
  swap('[placeholder]', 'placeholder', 'i18nPh');
  swap('[data-ph]', 'data-ph', 'i18nDph');
  document.querySelectorAll('[data-i18n]').forEach(el => {
    if (!staticI18nReady && !el.dataset.i18nText) el.dataset.i18nText = el.textContent.trim();
    if (el.dataset.i18nText) el.textContent = tr(el.dataset.i18nText);
  });
  // The FAB keeps its icon <span> and carries its label as a trailing text node.
  const fab = $('#fab');
  if (fab && fab.lastChild && fab.lastChild.nodeType === 3) {
    if (!staticI18nReady && !fab.dataset.i18nText) fab.dataset.i18nText = fab.lastChild.nodeValue.trim();
    if (fab.dataset.i18nText) fab.lastChild.nodeValue = tr(fab.dataset.i18nText);
  }
  document.title = tr('QuickList — lists, by color');
  staticI18nReady = true;
}

/* Re-render everything after a language change. Sheets are rebuilt rather than
   patched because their markup was generated in the previous language. */
function relocalize() {
  applyStaticI18n();
  renderHome();
  renderStreakChip();
  if (view.name === 'detail') renderDetail();
  if (view.name === 'streak') renderStreakPage();
}

function init() {
  applyStaticI18n();            // translate the shell BEFORE the first render
  if (window.I18N) I18N.onChange(relocalize);
  session = loadSession();      // restore account (if any) BEFORE loading its data
  // Is this a brand-new install? Checked BEFORE load(), which seeds the demo
  // lists in memory and would otherwise make every user look "new".
  let freshInstall = false;
  try { freshInstall = !localStorage.getItem(activeKey()); } catch (e) { }
  state = load();               // synchronous, never blocks on the network
  try { history.replaceState({ v: 'home' }, ''); } catch (e) { histOK = false; }
  $('#page-detail').hidden = true; $('#page-home').hidden = false; $('#backdrop').hidden = true;

  $('#avatar').innerHTML = I.person;
  $('#detail-back').innerHTML = I.back;
  $('#detail-copy').innerHTML = I.copy;
  $('#detail-whatsapp').innerHTML = I.whatsapp;
  $('#detail-menu').innerHTML = I.dots;
  $('#sort-btn').innerHTML = I.sliders;
  $('#achv-btn').innerHTML = I.trophy;
  $('#join-fab').innerHTML = I.users;
  $('#settings-btn').innerHTML = I.gear;
  $('#search-ic').innerHTML = I.search;
  $('#search-clear').innerHTML = I.x;
  $('#mic').innerHTML = I.mic;
  $('#img-btn').innerHTML = I.camera;
  $('#add-send').innerHTML = I.send;
  $('#fab-icon').innerHTML = I.plus;
  $('#fmt-pri-btn').innerHTML = I.flag;
  $('#fmt-due-btn').innerHTML = I.cal;
  $('#fmt-price-btn').innerHTML = I.tag;
  // The mic shows whenever SOME speech engine exists: Web Speech in browsers,
  // or the native recogniser plugin inside the installed app. Only when
  // neither is available (e.g. Firefox without Web Speech) does it hide.
  if (!voiceEngine()) $('#mic').style.display = 'none';

  // Text-colour swatches for the formatting bar (same 10-colour identity palette)
  $('#fmt-colors').innerHTML = PALETTE.map(p =>
    `<button type="button" class="fmt-swatch" style="background:${p.hex}" data-fmt-color="${p.hex}" aria-label="${p.id} text"></button>`).join('')
    + `<button type="button" class="fmt-swatch clear" data-fmt-color="" aria-label="Remove colour">${I.x}</button>`;
  // Container-colour swatches (the fill button): recolours the item's card itself
  $('#fmt-fills').innerHTML = PALETTE.map(p =>
    `<button type="button" class="fmt-swatch" style="background:${p.hex}" data-fmt-fill="${p.hex}" aria-label="${p.id} container"></button>`).join('')
    + `<button type="button" class="fmt-swatch clear" data-fmt-fill="" aria-label="Remove container colour">${I.x}</button>`;
  // Priority cells (the flag button): Urgent → Low, plus none
  $('#fmt-pris').innerHTML = [4, 3, 2, 1].map(p =>
    `<button type="button" class="pri-cell" data-fmt-pri="${p}" style="--pc:${PRI[p].color}">${I.flag}<span>${esc(tr(PRI[p].label))}</span></button>`).join('')
    + `<button type="button" class="pri-cell none" data-fmt-pri="">${I.x}<span>${esc(tr('None'))}</span></button>`;
  $('#streak-btn').addEventListener('click', () => showStreak());
  $('#streak-back').innerHTML = I.back;
  $('#streak-back').addEventListener('click', () => navBack());

  applyTheme();                // re-assert saved theme + sync the address-bar colour
  if (window.matchMedia) {     // keep "System" theme live if the OS flips light/dark
    try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (settings.theme === 'system') applyTheme(); }); } catch (e) { }
  }
  refreshAccountUI();
  snapshotBadges();            // baseline so existing progress doesn't fire "unlocked" toasts on load
  // Daily streak: this open counts today as active — extend/reset it before the
  // first render. Snapshot came first, so a streak badge crossed right now still
  // celebrates (checkBadges toasts it, replacing the plain streak toast).
  if (touchStreak()) { save(); streakToast(); checkBadges(); }
  initScrollbar();
  resubscribeAllShared();      // resume live sync for any lists shared on this device
  showHome(false);
  syncSend();
  initAuth();                  // async; failures stay contained, app already usable

  // Native Android hardware back + edge-swipe gesture. Route it through the SAME
  // in-app navigation as the on-screen back arrow, and only EXIT the app when
  // we're already on Home with nothing open. Without this the OS back gesture
  // left the app straight away instead of returning to the previous page.
  try {
    const CApp = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
    if (CApp && typeof CApp.addListener === 'function') {
      CApp.addListener('backButton', () => {
        if (sheetOpen() || view.name !== 'home') navBack();
        else CApp.exitApp();
      });
      // The home-screen widget's "+" launches the app with quicklist://new —
      // warm start arrives via appUrlOpen, cold start via getLaunchUrl.
      const handleAppUrl = url => {
        if (typeof url !== 'string') return;
        // Widget "+" → straight into a new list.
        if (/^quicklist:\/\/new/i.test(url)) {
          const l = createList(); showDetail(l.id);
          setTimeout(() => { try { $('#add-input').focus(); } catch (e) { } }, 320);
          return;
        }
        // Shared join link tapped in WhatsApp → open that list in THIS app,
        // with no website in between. Accepts quicklist://join?code=ABCD and
        // the shorter quicklist://join/ABCD.
        const m = /^quicklist:\/\/join(?:\/([^?#]+))?/i.exec(url);
        if (m) {
          let code = m[1] || '';
          if (!code) { try { code = new URL(url).searchParams.get('code') || ''; } catch (e) { } }
          joinByCodeFlow(cleanCode(code));
          return;
        }
        // Verified Android App Link: the SAME https invite URL that would open
        // the website lands here instead when the app is installed (intent
        // filter in android.yml + assetlinks.json at the domain root). This is
        // what keeps the whole invite flow inside the app.
        try {
          const u = new URL(url);
          // Only our own host: the intent filter already limits what Android
          // routes here, but the app should never act on a link just because
          // it happens to carry a ?join= parameter.
          if (/^https?:$/.test(u.protocol) && u.host === new URL(APP_URL).host) {
            const code = cleanCode(u.searchParams.get('join'));
            if (code) joinByCodeFlow(code);
            else if (u.searchParams.get('new')) { const l = createList(); showDetail(l.id); }
          }
        } catch (e) { }
      };
      CApp.addListener('appUrlOpen', d => handleAppUrl(d && d.url));
      if (typeof CApp.getLaunchUrl === 'function') {
        CApp.getLaunchUrl().then(d => handleAppUrl(d && d.url)).catch(() => { });
      }
    }
  } catch (e) { }
  scheduleRemindersSoon();       // arm notifications for any due items (native or web fallback)

  // The push debounce must never outlive the page: flush pending cloud writes
  // the moment the app is backgrounded or closed, or a change made just before
  // switching apps (typically a delete) would never leave this device.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushPushes(); });
  window.addEventListener('pagehide', () => { flushPushes(); });

  // Register the SW only on the web (PWA offline). In the native APK (Capacitor)
  // the assets are already bundled locally, so we SKIP the SW — this prevents any
  // stale cached shell from masking an app update.
  try {
    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol) && !window.Capacitor) {
      navigator.serviceWorker.register('sw.js');
    } else if (window.Capacitor && 'serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then(rs => rs.forEach(r => r.unregister())).catch(() => {});
    }
  } catch (e) { }
  checkForceUpdate();
  handleShortcutParams();      // pinned app shortcuts: ?new=1 / ?streak=1 / ?joincode=1
  handleJoinLink();            // opened from a shared ?join=CODE link → join + open the list

  // First run → show the tutorial once. An EXISTING install is silently marked
  // as seen instead: someone already using QuickList should not be walked
  // through it on an update. Someone arriving on a ?join= link is heading
  // straight for a shared list, so the tour would only be in the way there.
  if (!settings.seenTour) {
    let joining = false;
    try { joining = !!new URLSearchParams(location.search).get('join'); } catch (e) { }
    if (freshInstall && !joining) setTimeout(openTour, INTRO_MIN_MS + 450);   // after the intro clears
    else { settings.seenTour = true; saveSettings(); }
  }

  endIntro();   // home is built — hand the screen over
}
/* The launch intro (markup in index.html) covers the boot so the first frame is
   the brand rather than a half-built home. It comes down as soon as the app is
   ready, but never before the animation has had time to play — otherwise a warm
   start would flash it for two frames, which looks like a glitch rather than an
   intro. theme.js keeps an independent fallback timer for the case where this
   is never reached at all. */
const INTRO_MIN_MS = 1450;
function endIntro() {
  const el = document.getElementById('intro');
  if (!el) return;
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // performance.now() is ms since navigation start — i.e. how long the intro
  // has actually been on screen, whatever made boot slow.
  const wait = Math.max(0, (reduce ? 450 : INTRO_MIN_MS) - performance.now());
  setTimeout(() => {
    el.classList.add('gone');
    setTimeout(() => { if (el.parentNode) el.remove(); }, 420);
  }, wait);
}

/* Boot once the saved language is loaded, so the first paint is already
   translated (no flash of English). A failed or missing resource file must
   never stop the app: I18N.boot() resolves either way, and the `catch` here is
   a last-ditch guard so a broken i18n.js still yields a working English app. */
function bootApp() { try { init(); } catch (err) { showFatal(err); } }
if (window.I18N && typeof window.I18N.boot === 'function') {
  window.I18N.boot().then(bootApp, bootApp);
} else {
  bootApp();
}
