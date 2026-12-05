// Based on Boxshelf by sassiestrhihno (https://github.com/sassiestrhihno/boxshelf-source, GPL-3.0): most of this file is Boxshelf's
// main/pccovers.js; modified for (T)rustyShelf (see the git history).
// (beta.5) Choosing a PC game's cover: Steam, Epic, Quiver and games added by hand (console games have the Art Studio).
// The options: SteamGridDB's posters (with the player's own SteamGridDB key, Settings → Accounts & services), Steam's own
// cover for a Steam game, and a picture of your own. The chosen one is kept as data\pc-covers\<game id>.<ext> and wins over
// every automatic cover (cover(id)); Reset goes back to the automatic one.
// The page may only show local files, so the posters' thumbnails are fetched here into data\pc-cover-cache (by address,
// a few at a time) and handed back as bsfile: addresses. The page only ever names a game id and an option's key: the
// addresses stay here (last options per game).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let o = { dataDir: '', log: () => {} };
const EXTS = ['jpg', 'png', 'webp'];
const safeId = id => String(id || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 120);
const dir = () => path.join(o.dataDir, 'pc-covers'), cacheDir = () => path.join(o.dataDir, 'pc-cover-cache'), autoDir = () => path.join(o.dataDir, 'pc-covers-auto');
const isFile = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const sha = s => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 24);
const steamArt = (appid, name) => [`https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/${appid}/${name}`, `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/${name}`]; // (Steam's public store CDN, as steamart.js)
const { isImageBuf: isImg } = require('./imgcheck'); // (beta.10: PNG / JPEG / WebP / GIF / BMP / AVIF by its first bytes)
const extOf = (u, buf) => { if (buf && buf[0] === 0x89 && buf[1] === 0x50) return 'png'; if (buf && buf.slice(8, 12).toString() === 'WEBP') return 'webp'; const m = /\.(png|webp|jpe?g)(?:$|\?)/i.exec(String(u || '')); return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg'; };

function init(opts) { o = Object.assign(o, opts || {}); }

// the chosen cover of a game, or null
function cover(id) { const b = path.join(dir(), safeId(id)); for (const e of EXTS) if (isFile(b + '.' + e)) return b + '.' + e; return null; }

// (fork) a PC game's back and spine picked on their own: data\pc-art-parts\<game id>-back.<ext> / -spine.<ext>. They win over the
// console box's, and they show with any front (Steam's cover, SteamGridDB's, a picture of yours), not only with a console box's
const PARTS = ['back', 'spine'];
const partsDir = () => path.join(o.dataDir, 'pc-art-parts');
function partCover(id, part) { if (!PARTS.includes(part)) return null; const b = path.join(partsDir(), safeId(id) + '-' + part); for (const e of EXTS) if (isFile(b + '.' + e)) return b + '.' + e; return null; }
function resetPart(id, part) { if (!PARTS.includes(part)) return; const b = path.join(partsDir(), safeId(id) + '-' + part); for (const e of EXTS) { try { fs.unlinkSync(b + '.' + e); } catch {} } }
async function savePart(id, part, buf, ext) {
  fs.mkdirSync(partsDir(), { recursive: true });
  const dest = path.join(partsDir(), safeId(id) + '-' + part + '.' + ext), tmp = dest + '.tmp';
  await fs.promises.writeFile(tmp, buf); resetPart(id, part); await fs.promises.rename(tmp, dest); return dest;
}
// (fork) THE PC CASE LAYOUT (renderer/pc-case: front, back and spine layouts of the player's own design, laid over the pictures by
// renderer/img-tools.js 'pccase'). The pictures the player picked are kept as they came, in data\pc-art-src\<game id>-front /
// -back / -logo, and the front, back and spine shown on the shelf are made from them (so a new front remakes the spine, which is the
// front blurred, and a new logo remakes it too):
//   front: a poster (SteamGridDB's, Steam's, your picture) + the "PC GAME" tab        -> data\pc-covers\<id>.jpg
//   back:  a wide picture (SteamGridDB's, or yours) + the layout                      -> data\pc-art-parts\<id>-back.jpg
//   spine: the front blurred + the layout + the game's logo (or its title)            -> data\pc-art-parts\<id>-spine.png
// progress for the picker's bar: o.progress(id, text, pct) (pct 0-100, or -1 when it can't be told); o.pcWarm() opens the image helper early
const prog = (id, text, pct) => { try { if (o.progress) o.progress(String(id), text, pct); } catch {} };
const warm = () => { try { if (o.pcWarm) o.pcWarm(); } catch {} };
const lap = (id, what, t0) => o.log('PC case timing:', id, what, Date.now() - t0, 'ms');
// the download of one picture, its progress mapped from `a` to `b` percent
const download = (id, text, a, b) => u => o.fetchImage(u, f => prog(id, text, f == null ? -1 : Math.round(a + f * (b - a))));
const LAYOUT_ON_OWN_FRONT = true; // a picture of your own as the front gets the layout too (false: it is used as it is)
const srcDir = () => path.join(o.dataDir, 'pc-art-src');
function srcFile(id, kind) { const b = path.join(srcDir(), safeId(id) + '-' + kind); for (const e of EXTS) if (isFile(b + '.' + e)) return b + '.' + e; return null; }
function dropSrc(id, kind) { const b = path.join(srcDir(), safeId(id) + '-' + kind); for (const e of EXTS) { try { fs.unlinkSync(b + '.' + e); } catch {} } }
async function saveSrc(id, kind, buf, ext) {
  fs.mkdirSync(srcDir(), { recursive: true }); const dest = path.join(srcDir(), safeId(id) + '-' + kind + '.' + ext), tmp = dest + '.tmp';
  await fs.promises.writeFile(tmp, buf); dropSrc(id, kind); await fs.promises.rename(tmp, dest); return dest;
}
const clampN = (v, a, b, d) => { v = +v; return Number.isFinite(v) ? Math.min(b, Math.max(a, v)) : d; };
// (fork) the zoom / pan / blur picked for the picture behind the spine's logo: { z: zoom 1-8, x, y: 0-1 (which part of the picture shows), blur }
const cropFile = (id, kind = 'spinebg') => path.join(srcDir(), safeId(id) + '-' + kind + '.crop.json'); // (kind: spinebg, or front / back: the same zoom / pan for those pictures)
function readCrop(id, kind = 'spinebg') { try { const c = JSON.parse(fs.readFileSync(cropFile(id, kind), 'utf8')); return { z: clampN(c.z, 1, 8, 1), x: clampN(c.x, 0, 1, .5), y: clampN(c.y, 0, 1, .5), blur: clampN(c.blur, 0, 30, 15) }; } catch { return null; } }
const genMark = id => path.join(partsDir(), safeId(id) + '-spine.gen'); // (there: the spine was made by the layout, not picked as a file)
const keys0 = id => last.get(String(id)) || {};
// the spine, made from the front's picture (or the chosen front, or none) and the logo, if there is one
async function refreshSpine(id, force, msg = ['Making the spine from the front…', 80]) {
  if (!o.pcCase) return; id = String(id);
  if (!force && !isFile(genMark(id))) return;
  prog(id, msg[0], msg[1]); const t0 = Date.now();
  const fsrc = srcFile(id, 'spinebg') || srcFile(id, 'front') || cover(id), lsrc = srcFile(id, 'logo'); // (a background picked for the spine, else the front)
  const title = (o.titleOf && o.titleOf(id)) || keys0(id)._title || '';
  const buf = await o.pcCase({ part: 'spine', data: fsrc ? await fs.promises.readFile(fsrc) : null, logo: lsrc ? await fs.promises.readFile(lsrc) : null, title, crop: srcFile(id, 'spinebg') ? readCrop(id) : null }); // (fork) crop: the zoom / pan / blur chosen for the picture behind the logo
  if (!buf) throw new Error("Couldn't make the spine. Try again in a moment.");
  await savePart(id, 'spine', buf, 'png'); fs.mkdirSync(partsDir(), { recursive: true }); await fs.promises.writeFile(genMark(id), '1'); lap(id, 'spine', t0);
}
// a front picture + the layout, saved as the game's cover; the spine follows it
async function applyFront(id, buf, ext, layout = true, crop = null) {
  if (!o.pcCase || !layout) { dropSrc(id, 'front'); return save(id, buf, ext); }
  prog(id, 'Applying the PC GAME layout to the front…', 55); const t0 = Date.now();
  const made = await o.pcCase({ part: 'front', data: buf, crop });
  if (!made) throw new Error("Couldn't prepare that cover. Try again in a moment.");
  lap(id, 'front layout', t0); prog(id, 'Saving the front…', 72);
  await saveSrc(id, 'front', buf, ext); if (!crop) { try { fs.unlinkSync(cropFile(id, 'front')); } catch {} } const dest = await save(id, made, 'jpg');
  try { await refreshSpine(id, true); } catch (e) { o.log('PC spine not made:', e.message); }
  return dest;
}
// the back (a picture + the layout) or the spine's logo (the spine is made again)
async function applyPart(id, part, buf, ext) {
  if (!o.pcCase) return savePart(id, part, buf, ext);
  if (part === 'back') {
    prog(id, 'Applying the PC GAME layout to the back…', 60); const t0 = Date.now();
    const made = await o.pcCase({ part: 'back', data: buf }); if (!made) throw new Error("Couldn't make the back. Try again in a moment.");
    lap(id, 'back layout', t0); prog(id, 'Saving the back…', 90);
    await saveSrc(id, 'back', buf, ext); try { fs.unlinkSync(cropFile(id, 'back')); } catch {} return savePart(id, 'back', made, 'jpg');
  }
  if (part === 'spinebg') { await saveSrc(id, 'spinebg', buf, ext); await refreshSpine(id, true, ['Making the spine with this picture…', 60]); return partCover(id, 'spine'); } // (the picture is the spine's blurred background; no layout of its own)
  await saveSrc(id, 'logo', buf, ext); await refreshSpine(id, true, ['Making the spine with the logo…', 60]); return partCover(id, 'spine');
}
// "Remove my back / logo": the back goes; the spine stays, made again without the logo (just the game's title)
async function revertPart(id, part) {
  id = String(id); if (!PARTS.includes(part) && part !== 'spinebg') return;
  if (part === 'spinebg') { dropSrc(id, 'spinebg'); dropSrc(id, 'spinebg-pending'); try { fs.unlinkSync(cropFile(id)); } catch {} if (isFile(genMark(id))) { try { await refreshSpine(id, true); } catch {} } return; } // (back to the front, blurred)
  if (part === 'back') { dropSrc(id, 'back'); dropSrc(id, 'back-pending'); try { fs.unlinkSync(cropFile(id, 'back')); } catch {} resetPart(id, 'back'); return; }
  dropSrc(id, 'logo');
  if (isFile(genMark(id))) { try { await refreshSpine(id, true); return; } catch {} }
  resetPart(id, 'spine'); try { fs.unlinkSync(genMark(id)); } catch {}
}
function clear(id) { const b = path.join(dir(), safeId(id)); for (const e of EXTS) { try { fs.unlinkSync(b + '.' + e); } catch {} } try { fs.unlinkSync(b + '.plat'); } catch {} try { fs.unlinkSync(b + '.from'); } catch {} }
async function save(id, buf, ext) {
  fs.mkdirSync(dir(), { recursive: true });
  const dest = path.join(dir(), safeId(id) + '.' + ext), tmp = dest + '.tmp';
  await fs.promises.writeFile(tmp, buf); clear(id); await fs.promises.rename(tmp, dest); return dest;
}

// ((T)rustyShelf) custom PC game art found directly inside the game's directory or subdirectories
function folderCover(dirOrExe) {
  if (!dirOrExe) return null;
  let d = dirOrExe, base = '';
  try {
    const st = fs.statSync(dirOrExe);
    if (st.isFile()) {
      d = path.dirname(dirOrExe);
      base = path.basename(dirOrExe, path.extname(dirOrExe)).toLowerCase();
    }
  } catch {
    return null;
  }
  const folderName = path.basename(d).toLowerCase();
  const names = ['cover', 'folder', 'box', 'front', 'poster', 'artwork', 'default'];
  if (base && !names.includes(base)) names.push(base);
  if (folderName && !names.includes(folderName)) names.push(folderName);

  const subdirs = [d, path.join(d, 'covers'), path.join(d, 'art'), path.join(d, 'media')];
  for (const s of subdirs) {
    let ents;
    try { ents = fs.readdirSync(s, { withFileTypes: true }); } catch { continue; }
    for (const name of names) {
      const match = ents.find(e => {
        if (!e.isFile()) return false;
        const ext = path.extname(e.name).toLowerCase();
        if (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) return false;
        const b = path.basename(e.name, ext).toLowerCase();
        return b === name;
      });
      if (match) return path.join(s, match.name);
    }
  }
  return null;
}

// (Linux) the store's own cover of a game, downloaded once and used while no cover was chosen: Epic's box art (legendary's
// store details). data\pc-covers-auto\<game id>.<ext>; the address it came from is kept beside it, so a cover Epic
// changes is fetched again.
function autoCover(id) { const b = path.join(autoDir(), safeId(id)); for (const e of EXTS) if (isFile(b + '.' + e)) return b + '.' + e; return null; }
const autoFrom = id => { try { return fs.readFileSync(path.join(autoDir(), safeId(id) + '.from'), 'utf8'); } catch { return ''; } };
async function fetchAuto(id, url) {
  id = String(id); if (!url || !/^https:\/\//.test(url)) return null;
  if (autoCover(id) && autoFrom(id) === url) return autoCover(id);
  const buf = await o.fetchImage(url); if (!buf) return null;
  fs.mkdirSync(autoDir(), { recursive: true });
  const b = path.join(autoDir(), safeId(id)), dest = b + '.' + extOf(url, buf);
  for (const e of EXTS) { try { fs.unlinkSync(b + '.' + e); } catch {} }
  await fs.promises.writeFile(dest + '.tmp', buf); await fs.promises.rename(dest + '.tmp', dest); await fs.promises.writeFile(b + '.from', url);
  return dest;
}
// a thumbnail, fetched once into the cache (three at a time); null when it couldn't be fetched
let slots = 6; const waiting = [];
async function slot(fn) { if (slots > 0) slots--; else await new Promise(r => waiting.push(r)); try { return await fn(); } finally { const n = waiting.shift(); if (n) n(); else slots++; } }
async function thumb(url) {
  if (!url) return null;
  const f = path.join(cacheDir(), sha(url));
  for (const e of EXTS) if (isFile(f + '.' + e)) return f + '.' + e;
  // (beta.10) only a picture is kept, and through a temp name: a cached thumbnail is trusted whenever it's there
  return slot(async () => { const b = await o.fetchImage(url); if (!b || !isImg(b)) return null; fs.mkdirSync(cacheDir(), { recursive: true }); const p = f + '.' + extOf(url, b), tmp = p + '.tmp';
    try { await fs.promises.writeFile(tmp, b); await fs.promises.rename(tmp, p); } catch (e) { await fs.promises.unlink(tmp).catch(() => {}); o.log('PC cover: thumbnail not saved', e.message); return null; } return p; });
}

// the options for one game: { list: [{ key, thumb, source, label, sub }], sgdb: has a SteamGridDB key, current: chosen? }
const last = new Map(); // game id → { key → full address }
async function options(game, part = '', page = 0) {
  warm(); // (the image helper window opens while the pictures load)
  page = Math.max(0, Math.min(40, Math.floor(+page) || 0)); // (fork) SteamGridDB's page: 0 is the first
  if (PARTS.includes(part) || part === 'spinebg') return partOptions(game, part, page);
  const id = String(game.id), keys = {}, list = [], first = !page; // (further pages: only SteamGridDB's)
  const mine = first && cover(id); if (mine) list.push({ key: 'current', thumb: o.fileUrl(mine), source: 'yours', label: 'Your choice now', sub: 'Chosen before' });
  if (first && game.appid) { const s = o.steamCover(game.appid); if (s) { keys.steam = { file: s }; list.push({ key: 'steam', thumb: o.fileUrl(s), source: 'steam', label: "Steam's cover", sub: 'From your Steam library' }); } }
  // (beta.9) with no key at all: Steam's official cover from its public store (no account): a Steam game's own when Steam
  // hasn't kept it on this PC, and for any other game the Steam games of that name (the player picks: a name can be shared)
  if (first) try {
    const apps = game.appid ? (keys.steam ? [] : [{ id: String(game.appid), name: '' }]) : (o.steamSearch ? await o.steamSearch(game.title, !game.term) : []);
    const got = await Promise.all(apps.map(async (a, i) => ({ a, i, t: await thumb(steamArt(a.id, 'library_600x900.jpg')[0]) || await thumb(steamArt(a.id, 'library_600x900.jpg')[1]) })));
    for (const { a, i, t } of got) { if (!t) continue; const k = 'st' + i; keys[k] = { urls: [...steamArt(a.id, 'library_600x900_2x.jpg'), ...steamArt(a.id, 'library_600x900.jpg')] };
      list.push({ key: k, thumb: o.fileUrl(t), source: 'steamstore', label: "Steam's cover", sub: a.name ? `${a.name} on Steam` : "From Steam's store" }); }
  } catch (e) { o.log('PC cover: Steam store', e.message); }
  // ((T)rustyShelf) console release boxes (PS5, Xbox Series X|S, PS4, Xbox One, Switch)
  if (first && o.consoleBoxes && game.title) {
    try {
      const reg = o.artRegion ? o.artRegion() : '';
      const boxes = o.consoleBoxes(game.title, reg) || [];
      const cgot = await Promise.all(boxes.map(async (cb, i) => ({ cb, i, t: await thumb(cb.url) })));
      for (const { cb, i, t } of cgot) {
        if (!t) continue; const k = 'cb' + i; keys[k] = { consoleBox: cb };
        list.push({ key: k, plat: cb.plat, thumb: o.fileUrl(t), source: 'console', label: `${cb.platform} box`, sub: 'Physical console release' });
      }
    } catch (e) { o.log('PC cover: console boxes', e.message); }
  }
  const sgdb = !!(o.steamgrid && o.steamgrid.enabled && o.steamgrid.enabled()); let more = false;
  if (sgdb) {
    let posters = [];
    try { posters = await o.steamgrid.posters(game.appid ? { appid: game.appid, title: game.title } : { title: game.title, names: [game.title] }, o.match, page); more = !!posters.more; } catch (e) { o.log('PC cover: SteamGridDB', e.message); }
    const shown = posters.slice(0, 50); let n = 0; prog(id, `Loading previews (0 of ${shown.length})…`, 0);
    const got = await Promise.all(shown.map(async (p, i) => { const t = await thumb(p.thumbUrl || p.url); n++; prog(id, `Loading previews (${n} of ${shown.length})…`, Math.round(n / shown.length * 100)); return { p, i, t }; }));
    for (const { p, i, t } of got) { if (!t) continue; const k = 'sg' + i; keys[k] = { url: p.url }; list.push({ key: k, thumb: o.fileUrl(t), source: 'steamgriddb', label: p.styleName ? `SteamGridDB · ${p.styleName}` : 'SteamGridDB', sub: p.author ? 'by ' + p.author : '' }); }
  }
  if (game.title && !game.term) keys._title = String(game.title);
  last.set(id, keys);
  return { list, sgdb, current: !!mine, page, more };
}
// (fork) the back or the spine: SteamGridDB's wide pictures (the back) or logos (the spine); the PC case layout goes on top
async function partOptions(game, part, page = 0) {
  const id = String(game.id), keys = {}, list = [];
  const mine = part === 'spinebg' ? null : (page ? null : partCover(id, part)); if (mine) list.push({ key: 'current', thumb: o.fileUrl(mine), source: 'yours', label: 'Your choice now', sub: 'Chosen before' });
  const sgdb = !!(o.steamgrid && o.steamgrid.enabled && o.steamgrid.enabled()); let more = false;
  if (sgdb) {
    let items = [];
    try { const spec = game.appid ? { appid: game.appid, title: game.title } : { title: game.title, names: [game.title] }; items = (part === 'spine' ? await o.steamgrid.logos(spec, o.match, page) : await o.steamgrid.backs(spec, o.match, page)) || []; more = !!items.more; }
    catch (e) { o.log('PC cover: SteamGridDB ' + part, e.message); }
    const shown = items.slice(0, 50); let n = 0; prog(id, `Loading previews (0 of ${shown.length})…`, 0);
    const got = await Promise.all(shown.map(async (p, i) => { const t = await thumb(p.thumbUrl) || await thumb(p.url); n++; prog(id, `Loading previews (${n} of ${shown.length})…`, Math.round(n / shown.length * 100)); return { p, i, t }; }));
    for (const { p, i, t } of got) {
      if (!t) continue; const k = (part === 'back' ? 'bk' : part === 'spinebg' ? 'bg' : 'lg') + i; keys[k] = { part, url: p.url };
      list.push({ key: k, thumb: o.fileUrl(t), source: 'steamgriddb', label: part === 'spine' ? 'SteamGridDB · Logo' : 'SteamGridDB · Grid', sub: p.author ? 'by ' + p.author : (p.w ? `${p.w}×${p.h}` : '') });
    }
  }
  last.set(id + '|' + part, keys);
  return { list, sgdb, current: part === 'spinebg' ? !!srcFile(id, 'spinebg') : !!partCover(id, part), part, page, more };
}
async function usePart(id, key, part) {
  id = String(id); const k = (last.get(id + '|' + part) || {})[String(key || '')]; if (!k) throw new Error('That picture isn\'t in the list any more. Open the picker again.');
  warm(); const t0 = Date.now();
  const buf = await download(id, part === 'back' ? 'Downloading the back picture from SteamGridDB…' : part === 'spinebg' ? 'Downloading the spine from SteamGridDB…' : 'Downloading the logo from SteamGridDB…', 3, 55)(k.url);
  if (!buf || !isImg(buf)) throw new Error("Couldn't download that picture. Check the connection and try again.");
  lap(id, 'download ' + part + ' ' + Math.round(buf.length / 1024) + ' KB', t0);
  await applyPart(id, part, buf, extOf(k.url, buf)); prog(id, 'Done', 100); o.log('PC ' + part + ' chosen:', id, 'SteamGridDB'); return partCover(id, part);
}
async function ownPart(id, file, part) {
  if (!PARTS.includes(part) && part !== 'spinebg') throw new Error('Unknown part.');
  const ext = String(path.extname(file)).slice(1).toLowerCase().replace('jpeg', 'jpg'); if (!EXTS.includes(ext)) throw new Error('Pick a JPG, PNG or WebP picture.');
  const st = await fs.promises.stat(file); if (st.size > 25e6) throw new Error('That picture is too big (over 25 MB).');
  return applyPart(String(id), part, await fs.promises.readFile(file), ext); // (the back: a picture; the spine: the logo, a PNG with a clear background is best)
}
// use one of the last options (by key) as the game's cover
async function use(id, key, part = '') {
  if (PARTS.includes(part) || part === 'spinebg') return usePart(id, key, part);
  id = String(id); const k = (last.get(id) || {})[String(key || '')]; if (!k) throw new Error('That cover isn\'t in the list any more. Open the picker again.');
  let buf = null, ext = 'jpg'; warm(); const tUse = Date.now();
  if (k.consoleBox) {
    const cb = k.consoleBox;
    const buf0 = await o.fetchImage(cb.url);
    if (!buf0 || !isImg(buf0)) throw new Error("Couldn't download that cover. Check the connection and try again.");
    // Front cover: preserve clean artwork without Steam banner overlay
    const finalBuf = buf0;
    const dest = await save(id, finalBuf, 'jpg');
    const b = path.join(dir(), safeId(id));
    await fs.promises.writeFile(b + '.plat', cb.plat);
    await fs.promises.writeFile(b + '.from', `${cb.platform} ${cb.url}`);
    try {
      await saveConsole(id, finalBuf, `${cb.platform} ${cb.url}`, '', cb.plat);
      for (const [part, url] of [['back', cb.back], ['spine', cb.spine]]) {
        if (!url) continue;
        const pbuf = await o.fetchImage(url);
        if (!pbuf || !isImg(pbuf)) continue;
        let pmBuf = null;
        if (o.rebrand && part === 'spine') {
          try { pmBuf = await o.rebrand(pbuf, { plat: cb.plat, part }); } catch {}
        }
        await saveConsole(id, pmBuf || pbuf, `${cb.platform} ${url}`, part, cb.plat);
      }
    } catch {}
    o.log('PC cover chosen:', id, `${cb.platform} box`);
    return dest;
  }
  if (k.file) { buf = await fs.promises.readFile(k.file); ext = extOf(k.file, buf); }
  else if (k.url || k.urls) { const us = k.urls || [k.url]; let u = null; for (const x of us) { buf = await download(id, key.startsWith('sg') ? 'Downloading the poster from SteamGridDB…' : "Downloading Steam's cover…", 3, 50)(x); if (buf && isImg(buf)) { u = x; break; } buf = null; } // (the sharpest first: Steam's 2x cover, then its 1x; beta.10: an error page is never the cover)
    if (!buf) throw new Error("Couldn't download that cover. Check the connection and try again."); ext = extOf(u, buf); }
  const dest = await applyFront(id, buf, ext); // (fork) with the PC case layout on it
  prog(id, 'Done', 100); lap(id, 'front total', tUse);
  o.log('PC cover chosen:', id, key.startsWith('sg') ? 'SteamGridDB' : key.startsWith('st') ? "Steam's store" : key); return dest;
}
// (fork) a picture from the same sources as the console games' Art Studio (artstudio.js pcUse), already downloaded: the front (a
// console's box keeps that console's case: plat, one of PC_BOX_PLATS' ps5 / xsx / ps4 / xone / sw), or a back / spine on its own
async function useFrontFile(id, file, plat = '', from = '') {
  id = String(id); const buf = await fs.promises.readFile(file); if (!isImg(buf)) throw new Error('That picture is not usable.');
  // (fork) a picture that is not a console's box (SteamGridDB's, libretro's…) gets the PC case layout; a console's box stays as the box it is
  if (!plat) { const d = await applyFront(id, buf, extOf(file, buf)); o.log('PC cover chosen:', id, from || 'Art Studio source'); return d; }
  const dest = await save(id, buf, extOf(file, buf)), b = path.join(dir(), safeId(id));
  if (plat) { await fs.promises.writeFile(b + '.plat', plat); await fs.promises.writeFile(b + '.from', from || plat); }
  o.log('PC cover chosen:', id, from || 'Art Studio source'); return dest;
}
async function usePartFile(id, part, file) {
  if (!PARTS.includes(part)) throw new Error('Unknown part.');
  const buf = await fs.promises.readFile(file); if (!isImg(buf)) throw new Error('That picture is not usable.');
  const dest = await savePart(String(id), part, buf, extOf(file, buf)); o.log('PC ' + part + ' chosen:', id, 'Art Studio source'); return dest;
}
// a picture of your own (a file the player picked in the dialog)
async function own(id, file) {
  const ext = String(path.extname(file)).slice(1).toLowerCase().replace('jpeg', 'jpg'); if (!EXTS.includes(ext)) throw new Error('Pick a JPG, PNG or WebP picture.');
  const st = await fs.promises.stat(file); if (st.size > 25e6) throw new Error('That picture is too big (over 25 MB).');
  return applyFront(String(id), await fs.promises.readFile(file), ext, LAYOUT_ON_OWN_FRONT);
}

// (supalii's fork) PC games with no cover at all (programs added by hand, Quiver's, a store game Steam has no art for): the
// best SteamGridDB poster for the exact title, kept with the automatic covers, so a cover you chose, the store's own or
// Steam's always wins. Only with a SteamGridDB key (Settings → Accounts & services); a game is looked up once it has none.
async function fillMissing(games) {
  if (!o.steamgrid || !o.steamgrid.enabled()) return { checked: 0, downloaded: 0 };
  const want = new Map();
  for (const g of Array.isArray(games) ? games : []) { if (!g || !g.id || !g.title || (g.art && g.art.front) || cover(g.id) || autoCover(g.id)) continue; want.set(String(g.id), g); }
  let checked = 0, downloaded = 0;
  for (const g of want.values()) {
    checked++; let posters = [];
    try { posters = await o.steamgrid.posters(g.appid ? { appid: g.appid, title: g.title } : { title: g.title, names: [g.title] }, o.match) || []; } catch (e) { o.log('PC poster', g.title, e.message); continue; }
    for (const p of posters.slice(0, 3)) { let f = null; try { f = await fetchAuto(g.id, p.url); } catch {} if (f) { downloaded++; break; } }
  }
  return { checked, downloaded };
}

// ((T)rustyShelf, asked for in Boxshelf's discussions) a PC game's console box made into a PC copy (main.js pcConsoleBoxes):
// data\pc-console-covers\<game id>.jpg, with where it came from beside it. Used only while Settings → PC games → Console box
// art is on; a cover you chose comes first
const boxDir = () => path.join(o.dataDir, 'pc-console-covers');
// part: '' (the front), 'back' or 'spine' (<game id>-back.jpg / -spine.jpg, when that release's are scanned)
function consoleCover(id, part = '') { const f = path.join(boxDir(), safeId(id) + (part ? '-' + part : '') + '.jpg'); return isFile(f) ? f : null; }
async function saveConsole(id, buf, from, part = '', plat = '') {
  fs.mkdirSync(boxDir(), { recursive: true }); const b = path.join(boxDir(), safeId(id)), f = b + (part ? '-' + part : '') + '.jpg';
  await fs.promises.writeFile(f + '.tmp', buf); await fs.promises.rename(f + '.tmp', f);
  if (!part) {
    await fs.promises.writeFile(b + '.from', String(from || ''));
    if (plat) await fs.promises.writeFile(b + '.plat', String(plat));
  }
  return f;
}
// the console a game's box comes from ('ps5', 'xone'…, covers.js PC_BOX_PLATS), or null. ((T)rustyShelf, issue 1) Only the cover in use counts:
// a cover you chose (data\pc-covers) is a console box only when it was picked as one (its .plat beside it); the
// automatic console box (data\pc-console-covers) only while no cover is chosen. A Steam or SteamGridDB cover picked over
// an automatic console box used to get that console's case (its proportions and colour), mixed up with the art.
// The .from note is read by the platform name written before the address, never by letters anywhere in the address.
const FROM_PLAT = [[/^(sony )?playstation 5\b/, 'ps5'], [/^(microsoft )?xbox series x/, 'xsx'], [/^(sony )?playstation 4\b/, 'ps4'], [/^(microsoft )?xbox one\b/, 'xone'], [/^nintendo switch\b/, 'sw']]; // (covers.js PC_BOX_PLATS names)
function consolePlat(id) {
  const sid = safeId(id), chosen = !!cover(id);
  const d = chosen ? dir() : boxDir();
  const p = path.join(d, sid + '.plat');
  if (isFile(p)) { try { return fs.readFileSync(p, 'utf8').trim() || null; } catch {} }
  if (chosen) return null; // (a picture of yours, Steam's or SteamGridDB's: no console case)
  const fromFile = path.join(d, sid + '.from');
  if (isFile(fromFile)) {
    try { const from = fs.readFileSync(fromFile, 'utf8').trim().toLowerCase(); const hit = FROM_PLAT.find(([re]) => re.test(from)); if (hit) return hit[1]; } catch {}
  }
  return null;
}

// (fork) Spine: the picture is staged first (downloaded or read, not applied), the player zooms / pans / crops it, and Save makes the spine
async function spineEditInfo(id, pending) {
  id = String(id); const f = (pending && srcFile(id, 'spinebg-pending')) || srcFile(id, 'spinebg') || srcFile(id, 'front') || cover(id);
  if (!f) throw new Error('This game has no picture to adjust yet. Pick one first.');
  const lg = srcFile(id, 'logo'), title = (o.titleOf && o.titleOf(id)) || keys0(id)._title || '';
  return { ok: true, src: o.fileUrl(f), logo: lg ? o.fileUrl(lg) : null, title, crop: readCrop(id) || { z: 1, x: .5, y: .5, blur: PC_BLUR }, pending: !!(pending && srcFile(id, 'spinebg-pending')) };
}
const PC_BLUR = 15;
async function stageSpine(id, key) {
  id = String(id); const k = (last.get(id + '|spinebg') || {})[String(key || '')]; if (!k) throw new Error('That picture isn\'t in the list any more. Open the picker again.');
  warm(); const buf = await download(id, 'Downloading the spine picture from SteamGridDB…', 3, 55)(k.url);
  if (!buf || !isImg(buf)) throw new Error("Couldn't download that picture. Check the connection and try again.");
  await saveSrc(id, 'spinebg-pending', buf, extOf(k.url, buf)); prog(id, 'Done', 100); return spineEditInfo(id, true);
}
async function stageSpineFile(id, file) {
  const ext = String(path.extname(file)).slice(1).toLowerCase().replace('jpeg', 'jpg'); if (!EXTS.includes(ext)) throw new Error('Pick a JPG, PNG or WebP picture.');
  const st = await fs.promises.stat(file); if (st.size > 25e6) throw new Error('That picture is too big (over 25 MB).');
  await saveSrc(String(id), 'spinebg-pending', await fs.promises.readFile(file), ext); return spineEditInfo(id, true);
}
async function saveSpine(id, crop) {
  id = String(id); const p = srcFile(id, 'spinebg-pending'), from = p || (srcFile(id, 'spinebg') ? null : (srcFile(id, 'front') || cover(id)));
  if (from) { const ext = String(path.extname(from)).slice(1).toLowerCase() || 'jpg'; await saveSrc(id, 'spinebg', await fs.promises.readFile(from), ext); dropSrc(id, 'spinebg-pending'); }
  const c = { z: clampN(crop && crop.z, 1, 8, 1), x: clampN(crop && crop.x, 0, 1, .5), y: clampN(crop && crop.y, 0, 1, .5), blur: clampN(crop && crop.blur, 0, 30, PC_BLUR) };
  fs.mkdirSync(srcDir(), { recursive: true }); await fs.promises.writeFile(cropFile(id), JSON.stringify(c));
  await refreshSpine(id, true, ['Making the spine with this picture…', 60]); prog(id, 'Done', 100); return partCover(id, 'spine');
}
function cancelSpine(id) { dropSrc(String(id), 'spinebg-pending'); }

// (fork) Front and back: the same zoom / pan editor as the spine. The picture is staged first (downloaded or read, not applied), the player
// moves a window over it, and Save makes the front / back from it with the PC case layout on top. kind: 'front' or 'back'
const editKind = k => (k === 'back' ? 'back' : 'front');
function partEditInfo(id, part, pending) {
  id = String(id); part = editKind(part);
  const f = (pending && srcFile(id, part + '-pending')) || srcFile(id, part); // (no fallback to the finished cover: it already has the layout on it)
  if (!f) throw new Error('This ' + part + ' has no picture to adjust yet. Pick one first.');
  return { ok: true, part, src: o.fileUrl(f), crop: readCrop(id, part) || { z: 1, x: .5, y: .5, blur: 0 }, pending: !!(pending && srcFile(id, part + '-pending')) };
}
async function stagePartFile(id, part, file) {
  part = editKind(part);
  const ext = String(path.extname(file)).slice(1).toLowerCase().replace('jpeg', 'jpg'); if (!EXTS.includes(ext)) throw new Error('Pick a JPG, PNG or WebP picture.');
  const st = await fs.promises.stat(file); if (st.size > 25e6) throw new Error('That picture is too big (over 25 MB).');
  const buf = await fs.promises.readFile(file); if (!isImg(buf)) throw new Error('That picture is not usable.');
  await saveSrc(String(id), part + '-pending', buf, ext); return partEditInfo(id, part, true);
}
async function stagePart(id, part, key) {
  id = String(id); part = editKind(part);
  const k = (last.get(part === 'back' ? id + '|back' : id) || {})[String(key || '')]; if (!k) throw new Error('That picture isn\'t in the list any more. Open the picker again.');
  if (k.consoleBox) throw new Error("That one is a whole console box: use it as it is.");
  warm(); let buf = null, ext = 'jpg';
  if (k.file) { buf = await fs.promises.readFile(k.file); ext = extOf(k.file, buf); }
  else { let u = null; for (const x of (k.urls || [k.url])) { buf = await download(id, 'Downloading the picture…', 3, 55)(x); if (buf && isImg(buf)) { u = x; break; } buf = null; } if (!buf) throw new Error("Couldn't download that picture. Check the connection and try again."); ext = extOf(u, buf); }
  if (!isImg(buf)) throw new Error("Couldn't download that picture. Check the connection and try again.");
  await saveSrc(id, part + '-pending', buf, ext); prog(id, 'Done', 100); return partEditInfo(id, part, true);
}
async function savePartCrop(id, part, crop) {
  id = String(id); part = editKind(part);
  const from = srcFile(id, part + '-pending') || srcFile(id, part);
  if (!from) throw new Error('This ' + part + ' has no picture to adjust yet. Pick one first.');
  if (!o.pcCase) throw new Error("The picture helper isn't ready. Try again in a moment.");
  const buf = await fs.promises.readFile(from), ext = String(path.extname(from)).slice(1).toLowerCase() || 'jpg';
  const c = { z: clampN(crop && crop.z, 1, 8, 1), x: clampN(crop && crop.x, 0, 1, .5), y: clampN(crop && crop.y, 0, 1, .5), blur: 0 };
  warm(); prog(id, 'Making the ' + part + ' with this picture…', 55);
  const made = await o.pcCase({ part, data: buf, crop: c }); if (!made) throw new Error("Couldn't make the " + part + ". Try again in a moment.");
  prog(id, 'Saving the ' + part + '…', 85);
  await saveSrc(id, part, buf, ext); dropSrc(id, part + '-pending');
  fs.mkdirSync(srcDir(), { recursive: true }); await fs.promises.writeFile(cropFile(id, part), JSON.stringify(c));
  let dest;
  if (part === 'front') { dest = await save(id, made, 'jpg'); try { await refreshSpine(id, true); } catch (e) { o.log('PC spine not made:', e.message); } }
  else dest = await savePart(id, 'back', made, 'jpg');
  prog(id, 'Done', 100); o.log('PC ' + part + ' made with a crop:', id); return dest;
}
function cancelPart(id, part) { dropSrc(String(id), editKind(part) + '-pending'); }
module.exports = { partEditInfo, stagePart, stagePartFile, savePartCrop, cancelPart, spineEditInfo, stageSpine, stageSpineFile, saveSpine, cancelSpine, useFrontFile, usePartFile, partCover, resetPart, ownPart, init, cover, autoCover, fetchAuto, fillMissing, consoleCover, saveConsole, consolePlat, folderCover, options, use, own, reset: async id => { id = String(id); clear(id); dropSrc(id, 'front'); dropSrc(id, 'front-pending'); try { fs.unlinkSync(cropFile(id, 'front')); } catch {} if (isFile(genMark(id))) { try { await refreshSpine(id, true); } catch {} } }, revertPart, refreshSpine };
