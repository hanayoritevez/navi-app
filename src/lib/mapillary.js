// Mapillary Graph API v4 から、指定地点付近で進行方向に合う画像を1枚選ぶ
import { hav } from './geo.js';

const KEY_STORE = 'navi-mapillary-token'; // 「設定を初期化」で消えないよう設定とは別に保存
const RADII = [30, 120]; // 探す範囲[m]。近くに無ければ広げる
const cache = new Map();

export function loadMlyToken() {
  try { return localStorage.getItem(KEY_STORE) || ''; } catch { return ''; }
}
export function saveMlyToken(k) {
  try { if (k) localStorage.setItem(KEY_STORE, k); else localStorage.removeItem(KEY_STORE); } catch { /* noop */ }
}

const angDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

// ---- 経路沿いの写真の一覧(先読み) ----
// 経路が決まったら、経路を区切った箱ごとに写真の位置を取得して手元に持つ。なぞったときは通信せずにここから選ぶ
const local = { images: new Map(), boxes: [] }; // images: id → {id,lat,lon,angle,pano,thumb}, boxes: 取得済みの箱
const LOCAL_R = 30; // 手元の一覧から選ぶ範囲[m]
const SEG_M = 300, PAD_M = 40;

const toImage = (im) => {
  const c = im.computed_geometry?.coordinates || im.geometry?.coordinates;
  if (!c) return null;
  return { id: im.id, lat: c[1], lon: c[0], angle: im.compass_angle, pano: !!im.is_pano, thumb: im.thumb_256_url || '' };
};

async function fetchBox(token, box, signal) {
  const url = 'https://graph.mapillary.com/images?' + new URLSearchParams({
    access_token: token,
    fields: 'id,computed_geometry,geometry,compass_angle,is_pano,thumb_256_url',
    bbox: [box[1], box[0], box[3], box[2]].map((v) => v.toFixed(6)).join(','),
    limit: '2000',
  });
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Mapillary ${res.status}`);
  const { data = [] } = await res.json();
  for (const im of data) { const x = toImage(im); if (x) local.images.set(x.id, x); }
  local.boxes.push(box);
}

/** 経路(geometry: [[lat,lon],...])沿いの写真の一覧を裏で取得する(同時3本) */
export async function prefetchRoute(token, geometry, signal) {
  const boxes = [];
  let cur = null, acc = 0;
  for (let i = 0; i < geometry.length; i++) {
    const [la, lo] = geometry[i];
    if (!cur) cur = [la, lo, la, lo];
    cur = [Math.min(cur[0], la), Math.min(cur[1], lo), Math.max(cur[2], la), Math.max(cur[3], lo)];
    if (i) acc += hav(geometry[i - 1], geometry[i]);
    if (acc >= SEG_M || i === geometry.length - 1) {
      const dLat = PAD_M / 111320, dLon = PAD_M / (111320 * Math.cos((la * Math.PI) / 180));
      boxes.push([cur[0] - dLat, cur[1] - dLon, cur[2] + dLat, cur[3] + dLon]);
      cur = [la, lo, la, lo]; acc = 0;
    }
  }
  const todo = boxes.filter((b) => !local.boxes.some((o) => b[0] >= o[0] && b[1] >= o[1] && b[2] <= o[2] && b[3] <= o[3]));
  let k = 0;
  const worker = async () => { while (k < todo.length && !signal?.aborted) await fetchBox(token, todo[k++], signal).catch((e) => { if (e.name === 'AbortError') throw e; }); };
  await Promise.all([worker(), worker(), worker()]);
}

// 手元の一覧から選ぶ。その地点が取得済みの箱の中で、近くに写真が無ければ「無い」(false)、箱の外なら undefined
function findLocal(lat, lon, heading) {
  if (!local.boxes.some((b) => lat >= b[0] && lat <= b[2] && lon >= b[1] && lon <= b[3])) return undefined;
  let best = null, bs = Infinity;
  for (const im of local.images.values()) {
    if (Math.abs(im.lat - lat) > 0.0005 || Math.abs(im.lon - lon) > 0.0006) continue;
    const dist = hav([lat, lon], [im.lat, im.lon]);
    if (dist > LOCAL_R) continue;
    const score = dist + (im.pano || im.angle == null ? 0 : angDiff(im.angle, heading) * 0.3);
    if (score < bs) { bs = score; best = im; }
  }
  return best || false;
}

// 見つからなければ null。通信失敗は例外。結果は {id, lat, lon, pano, thumb}
export async function findImage(token, lat, lon, heading, signal) {
  const hit = findLocal(lat, lon, heading);
  if (hit) return hit;
  const ck = `${lat.toFixed(4)},${lon.toFixed(4)},${Math.round(heading / 30)}`;
  if (cache.has(ck)) return cache.get(ck);
  let best = null;
  for (const R of RADII) {
    best = await search(token, lat, lon, heading, R, signal);
    if (best) break;
  }
  cache.set(ck, best);
  return best;
}

// 接続テスト: トークンの有効性と、指定地点の半径約300m内の画像数を調べる
export async function testToken(token, lat, lon) {
  if (!token) return '開発設定にトークンが入っていません';
  if (!token.startsWith('MLY|')) return '⚠ トークンが「MLY|」で始まっていません。Client Secret ではなく Client Token を貼ってください';
  const dLat = 300 / 111320, dLon = 300 / (111320 * Math.cos((lat * Math.PI) / 180));
  const url = 'https://graph.mapillary.com/images?' + new URLSearchParams({
    access_token: token, fields: 'id', limit: '50',
    bbox: [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map((v) => v.toFixed(6)).join(','),
  });
  let res;
  try { res = await fetch(url); } catch { return '✕ Mapillary に接続できません(通信・広告ブロッカー等を確認)'; }
  let body = null;
  try { body = await res.json(); } catch { /* noop */ }
  if (!res.ok) return `✕ トークンが使えません (${res.status}: ${body?.error?.message || '不明なエラー'})`;
  const n = body?.data?.length || 0;
  return n ? `✓ トークンOK。地図の中心付近に画像 ${n}${n >= 50 ? '+' : ''} 件` : '✓ トークンOK。ただし地図の中心付近(300m)に画像がありません';
}

async function search(token, lat, lon, heading, R, signal) {
  const dLat = R / 111320, dLon = R / (111320 * Math.cos((lat * Math.PI) / 180));
  const url = 'https://graph.mapillary.com/images?' + new URLSearchParams({
    access_token: token,
    fields: 'id,computed_geometry,geometry,compass_angle,is_pano,thumb_256_url',
    bbox: [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map((v) => v.toFixed(6)).join(','),
    limit: '100',
  });
  let res;
  try { res = await fetch(url, { signal }); } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error('Mapillary に接続できません(通信を確認してください)');
  }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json())?.error?.message || ''; } catch { /* noop */ }
    if (res.status === 401 || res.status === 403 || /token|OAuth/i.test(detail)) throw new Error('トークンが無効です(「MLY|」で始まるクライアントトークンを入力してください)');
    throw new Error(`Mapillary エラー ${res.status}${detail ? ': ' + detail : ''}`);
  }
  const { data = [] } = await res.json();
  let best = null, bs = Infinity;
  for (const im of data) {
    const c = im.computed_geometry?.coordinates || im.geometry?.coordinates;
    if (!c) continue;
    const dist = hav([lat, lon], [c[1], c[0]]);
    // 近さ + 進行方向とのずれ(パノラマは向きを問わない)
    const score = dist + (im.is_pano || im.compass_angle == null ? 0 : angDiff(im.compass_angle, heading) * 0.3);
    if (score < bs) { bs = score; best = { id: im.id, lat: c[1], lon: c[0], pano: !!im.is_pano, thumb: im.thumb_256_url || '' }; }
  }
  return best;
}
