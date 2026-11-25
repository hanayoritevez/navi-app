// Mapillary Graph API v4 から、指定地点付近で進行方向に合う画像を1枚選ぶ
import { hav } from './geo.js';

const KEY_STORE = 'navi-mapillary-token'; // 「設定を初期化」で消えないよう設定とは別に保存
const RADIUS = 30; // 探す範囲[m]
const cache = new Map();

export function loadMlyToken() {
  try { return localStorage.getItem(KEY_STORE) || ''; } catch { return ''; }
}
export function saveMlyToken(k) {
  try { if (k) localStorage.setItem(KEY_STORE, k); else localStorage.removeItem(KEY_STORE); } catch { /* noop */ }
}

const angDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

// 見つからなければ null。通信失敗は例外
export async function findImage(token, lat, lon, heading, signal) {
  const ck = `${lat.toFixed(4)},${lon.toFixed(4)},${Math.round(heading / 30)}`;
  if (cache.has(ck)) return cache.get(ck);
  const dLat = RADIUS / 111320, dLon = RADIUS / (111320 * Math.cos((lat * Math.PI) / 180));
  const url = 'https://graph.mapillary.com/images?' + new URLSearchParams({
    access_token: token,
    fields: 'id,computed_geometry,compass_angle,is_pano',
    bbox: [lon - dLon, lat - dLat, lon + dLon, lat + dLat].join(','),
    limit: '100',
  });
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(res.status === 401 || res.status === 400 ? 'トークンが無効です' : `Mapillary エラー ${res.status}`);
  const { data = [] } = await res.json();
  let best = null, bs = Infinity;
  for (const im of data) {
    const c = im.computed_geometry?.coordinates;
    if (!c) continue;
    const dist = hav([lat, lon], [c[1], c[0]]);
    // 近さ + 進行方向とのずれ(パノラマは向きを問わない)
    const score = dist + (im.is_pano || im.compass_angle == null ? 0 : angDiff(im.compass_angle, heading) * 0.3);
    if (score < bs) { bs = score; best = { id: im.id, lat: c[1], lon: c[0], pano: !!im.is_pano }; }
  }
  cache.set(ck, best);
  return best;
}
