import { cumulative } from './geo.js';

const SPEEDS = { motorway: 80, motorway_link: 50, trunk: 60, trunk_link: 40, primary: 45, primary_link: 35,
  secondary: 40, secondary_link: 30, tertiary: 35, tertiary_link: 30, unclassified: 30, residential: 25,
  living_street: 10, service: 15 };

function speedKmh(tags) {
  const ms = tags.maxspeed;
  if (ms) {
    const m = /^(\d+)\s*(mph)?$/.exec(ms);
    if (m) return Number(m[1]) * (m[2] ? 1.609 : 1) * 0.8;
  }
  return SPEEDS[tags.highway] ?? 25;
}

// 対向車線がある道路か: 対面通行かつ車線数2以上(lanes 不明時は道路種別から推定)
const WIDE = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
function hasOncoming(tags, oneway) {
  if (oneway) return false;
  const l = parseInt(tags.lanes, 10);
  return Number.isFinite(l) ? l >= 2 : WIDE.has(tags.highway);
}

const CELL = 0.001;
const cellKey = (ix, iy) => ix * 200000 + iy;

const mPerLat = 110540;
const mPerLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);
function dist(lat1, lon1, lat2, lon2) {
  const dy = (lat1 - lat2) * mPerLat, dx = (lon1 - lon2) * mPerLon(lat1);
  return Math.hypot(dx, dy);
}

export function buildGraph(ways) {
  const idMap = new Map();
  const lat = [], lon = [];
  const sa = [], sb = []; // 描画用セグメント
  const af = [], at = [], atime = [], aseg = [], awide = [], alen = [], ahead = []; // 有向弧
  const nodeIdx = (id, g) => {
    let i = idMap.get(id);
    if (i === undefined) { i = lat.length; idMap.set(id, i); lat.push(g.lat); lon.push(g.lon); }
    return i;
  };
  for (const w of ways) {
    const tags = w.tags || {};
    const v = (speedKmh(tags) * 1000) / 3600;
    const ow = tags.oneway;
    const oneway = ow === 'yes' || ow === '1' || ow === 'true' || tags.junction === 'roundabout' ||
      (tags.highway === 'motorway' && ow !== 'no');
    const rev = ow === '-1';
    const wide = hasOncoming(tags, oneway || rev) ? 1 : 0;
    let prev = nodeIdx(w.nodes[0], w.geometry[0]);
    for (let k = 1; k < w.nodes.length; k++) {
      const cur = nodeIdx(w.nodes[k], w.geometry[k]);
      if (cur !== prev) {
        const len = dist(lat[prev], lon[prev], lat[cur], lon[cur]), t = len / v;
        const hd = (Math.atan2((lon[cur] - lon[prev]) * mPerLon(lat[prev]), (lat[cur] - lat[prev]) * mPerLat) * 180) / Math.PI; // 方位[度]
        const si = sa.length;
        sa.push(prev); sb.push(cur);
        if (!rev) { af.push(prev); at.push(cur); atime.push(t); aseg.push(si); awide.push(wide); alen.push(len); ahead.push(hd); }
        if (rev || !oneway) { af.push(cur); at.push(prev); atime.push(t); aseg.push(si); awide.push(wide); alen.push(len); ahead.push(hd + 180); }
      }
      prev = cur;
    }
  }
  const n = lat.length;
  const csr = (from, to) => {
    const off = new Uint32Array(n + 1);
    for (const f of from) off[f + 1]++;
    for (let i = 0; i < n; i++) off[i + 1] += off[i];
    const pos = off.slice(0, n);
    const dst = new Uint32Array(from.length), tm = new Float32Array(from.length), eid = new Uint32Array(from.length);
    for (let i = 0; i < from.length; i++) { const p = pos[from[i]]++; dst[p] = to[i]; tm[p] = atime[i]; eid[p] = i; }
    return { off, dst, tm, eid };
  };
  // 交差点判定用の接続区間数(2以下は交差点ではない)
  const deg = new Uint16Array(n);
  for (let i = 0; i < sa.length; i++) { deg[sa[i]]++; deg[sb[i]]++; }
  // 区間 -> 弧(最大2本, 無ければ -1)
  const segArc = new Int32Array(sa.length * 2).fill(-1);
  for (let e = 0; e < aseg.length; e++) segArc[aseg[e] * 2 + (segArc[aseg[e] * 2] < 0 ? 0 : 1)] = e;
  const grid = new Map();
  for (let i = 0; i < n; i++) {
    const k = cellKey(Math.floor((lon[i] + 180) / CELL), Math.floor((lat[i] + 90) / CELL));
    const a = grid.get(k);
    if (a) a.push(i); else grid.set(k, [i]);
  }
  return { n, lat: Float64Array.from(lat), lon: Float64Array.from(lon), sa: Uint32Array.from(sa), sb: Uint32Array.from(sb),
    fwd: csr(af, at), rev: csr(at, af), grid, deg, segArc,
    arc: { m: af.length, from: Uint32Array.from(af), to: Uint32Array.from(at), tm: Float32Array.from(atime),
      seg: Uint32Array.from(aseg), wide: Uint8Array.from(awide), len: Float32Array.from(alen), head: Float32Array.from(ahead) } };
}

export function nearestNode(g, la, lo, maxRing = 40) {
  const cx = Math.floor((lo + 180) / CELL), cy = Math.floor((la + 90) / CELL);
  const cellM = Math.min(CELL * mPerLat, CELL * mPerLon(la));
  let best = -1, bd = Infinity;
  for (let r = 0; r <= maxRing; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const a = g.grid.get(cellKey(cx + dx, cy + dy));
        if (!a) continue;
        for (const i of a) {
          const d = dist(la, lo, g.lat[i], g.lon[i]);
          if (d < bd) { bd = d; best = i; }
        }
      }
    }
    if (best >= 0 && bd <= r * cellM) break;
  }
  return best < 0 ? null : { idx: best, d: bd };
}

export function dijkstra(csr, n, src, limit = Infinity, targets = null) {
  let remaining = targets ? new Set(targets) : null;
  const dist = new Float64Array(n).fill(Infinity);
  dist[src] = 0;
  const hd = [0], hn = [src];
  while (hd.length) {
    // pop
    const d = hd[0], u = hn[0];
    const ld = hd.pop(), ln = hn.pop();
    if (hd.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= hd.length) break;
        if (c + 1 < hd.length && hd[c + 1] < hd[c]) c++;
        if (hd[c] >= ld) break;
        hd[i] = hd[c]; hn[i] = hn[c]; i = c;
      }
      hd[i] = ld; hn[i] = ln;
    }
    if (d > dist[u] || d > limit) continue;
    if (remaining && remaining.delete(u) && remaining.size === 0) break;
    for (let e = csr.off[u]; e < csr.off[u + 1]; e++) {
      const v = csr.dst[e], nd = d + csr.tm[e];
      if (nd < dist[v]) {
        dist[v] = nd;
        let i = hd.length;
        hd.push(nd); hn.push(v);
        while (i > 0) {
          const p = (i - 1) >> 1;
          if (hd[p] <= nd) break;
          hd[i] = hd[p]; hn[i] = hn[p]; i = p;
        }
        hd[i] = nd; hn[i] = v;
      }
    }
  }
  return dist;
}

/**
 * A(現在地)->B(P1先)->C(任意)->D(目的地) の所要時間が T+P2 以下となる C の集合 R。
 * 全て同一の道路グラフ上で計算し、基準 T は A->D の最短時間(グラフ上)。
 */
export function computeRange(g, A, B, D, p2) {
  const a = nearestNode(g, A[0], A[1]), b = nearestNode(g, B[0], B[1]), d = nearestNode(g, D[0], D[1]);
  if (!a || !b || !d || a.d > 1000 || d.d > 1000) return { error: '現在地/目的地がグラフ化範囲の外です。範囲を指定してグラフ計算してください' };
  const dA = dijkstra(g.fwd, g.n, a.idx, Infinity, [d.idx, b.idx]);
  const T = dA[d.idx], tAB = dA[b.idx];
  if (!isFinite(T) || !isFinite(tAB)) return { error: 'グラフ上で目的地に到達できません(取得範囲外/不連結)' };
  const budget = T + p2;
  const dB = dijkstra(g.fwd, g.n, b.idx, budget);
  const dD = dijkstra(g.rev, g.n, d.idx, budget);
  const cost = new Float64Array(g.n);
  const inR = new Uint8Array(g.n);
  for (let i = 0; i < g.n; i++) {
    cost[i] = tAB + dB[i] + dD[i];
    inR[i] = cost[i] <= budget ? 1 : 0;
  }
  return { inR, cost, T, tAB, budget, nNodes: g.n, nodes: { a: a.idx, b: b.idx, d: d.idx } };
}

// ---- 対向車線をまたがないモード ----
// 探索の状態は、弧e(0..m-1) と、短いリンクKを入口の弧xから通り抜けた状態 pair(x,K)(m 以降)。
// リンク = 交差点(接続区間数≠2のノード)間の弧の列。長さ linkMax[m] 以下のリンクは1単位で通過し、
// 「入口の弧x → K → 次の弧f」で x→f の向きの差が angMin~angMax[度] なら、同じ道路を引き返すUターンとみなす。
// opt: { uturn: Uターン1回の追加時間[s], linkMax, angMin, angMax }

// 弧e(u->v) から弧e2(v->w) へ進むときの追加時間[s]。
// 対向車線のある道路での交差点以外の折り返し(右折)は禁止(Infinity)、それ以外の折り返しは uturn[s]
function turnCost(g, e, e2, uturn) {
  const A = g.arc;
  if (A.to[e2] !== A.from[e]) return 0;
  return A.wide[e] && g.deg[A.to[e]] === 2 ? Infinity : uturn;
}

// 短いリンクと pair 状態の表(グラフと linkMax ごとにキャッシュ)
const TG = new WeakMap();
function turnGraph(g, linkMax) {
  const c = TG.get(g);
  if (c && c.linkMax === linkMax) return c;
  const A = g.arc, m = A.m;
  const inLink = new Int32Array(m).fill(-1), pos = new Int32Array(m);
  const after = new Float32Array(m), before = new Float32Array(m); // リンク内で弧eの後/eまで(含む)の所要時間
  const links = [];
  if (linkMax > 0) {
    for (let f = 0; f < m; f++) {
      if (g.deg[A.from[f]] === 2 || inLink[f] >= 0) continue;
      const arcs = [f];
      let len = A.len[f], node = A.to[f], pa = f;
      while (g.deg[node] === 2 && len <= linkMax && arcs.length < 500) {
        let nx = -1;
        for (let s = g.fwd.off[node]; s < g.fwd.off[node + 1]; s++) { const e = g.fwd.eid[s]; if (A.to[e] !== A.from[pa]) { nx = e; break; } }
        if (nx < 0) break;
        arcs.push(nx); len += A.len[nx]; node = A.to[nx]; pa = nx;
      }
      if (len > linkMax || g.deg[node] === 2 || node === A.from[f]) continue;
      const k = links.length;
      let time = 0;
      arcs.forEach((e, i) => { before[e] = time += A.tm[e]; inLink[e] = k; pos[e] = i; });
      for (const e of arcs) after[e] = time - before[e];
      links.push({ arcs, time, first: f, last: arcs[arcs.length - 1], pairs: [] });
    }
  }
  const pEntry = [], pLink = [], byLast = new Map(); // byLast: 弧 -> その弧で終わる pair 状態
  const addPair = (x, k) => {
    const s = m + pEntry.length;
    pEntry.push(x); pLink.push(k); links[k].pairs.push(s);
    const la = links[k].last;
    if (!byLast.has(la)) byLast.set(la, []);
    byLast.get(la).push(s);
  };
  links.forEach((L, k) => {
    addPair(-1, k); // pairs[0]: リンク内から出発(入口なし)
    const v = A.from[L.first];
    for (let s = g.rev.off[v]; s < g.rev.off[v + 1]; s++) {
      const x = g.rev.eid[s];
      if (turnCost(g, x, L.first, 0) < Infinity) addPair(x, k);
    }
  });
  const NONE = [];
  const lastOf = Array.from({ length: m }, (_, e) => byLast.get(e) || NONE); // 弧 -> その弧で終わる pair 状態
  const r = { linkMax, m, inLink, pos, after, before, links, pEntry: Int32Array.from(pEntry), pLink: Int32Array.from(pLink), lastOf, S: m + pEntry.length };
  TG.set(g, r);
  return r;
}

/**
 * 状態単位のダイクストラ。seeds: [[弧, 初期値]]
 * 順方向: 値 = 弧(状態)を通り終えた時刻 / 逆方向(rev): 値 = 通り終えてから目標の弧を通り終えるまで
 * 弧ごとの値は arcFwd / arcRev で取り出す
 */
export function arcDijkstra(g, seeds, { rev = false, limit = Infinity, targets = null, wantPrev = false, uturn = 0, linkMax = 0, angMin = 150, angMax = 210 } = {}) {
  const A = g.arc, m = A.m, tg = turnGraph(g, linkMax);
  const { inLink, pos, after, before, links, pEntry, pLink, lastOf, S } = tg;
  const lastArc = (s) => (s < m ? s : links[pLink[s - m]].last);
  const angIn = (x, f) => {
    const d = (((A.head[f] - A.head[x]) % 360) + 360) % 360;
    return d >= angMin && d <= angMax;
  };
  const dist = new Float64Array(S).fill(Infinity);
  const prev = wantPrev ? new Int32Array(S).fill(-1) : null;
  const freePos = new Map(); // リンク内から出発したリンク -> 出発した弧の位置
  const seedOf = new Map(); // 出発状態 -> 出発の弧
  const hd = [], hn = [];
  const push = (nd, v) => {
    let i = hd.length;
    hd.push(nd); hn.push(v);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hd[p] <= nd) break;
      hd[i] = hd[p]; hn[i] = hn[p]; i = p;
    }
    hd[i] = nd; hn[i] = v;
  };
  const relax = (t, nd, s) => { if (nd < dist[t]) { dist[t] = nd; if (prev) prev[t] = s; push(nd, t); } };
  for (const [e, d0] of seeds) {
    const k = inLink[e];
    if (k < 0) { relax(e, d0, -1); seedOf.set(e, e); continue; }
    const L = links[k];
    if (!rev) {
      const s = L.pairs[0];
      if (d0 + after[e] < dist[s]) { seedOf.set(s, e); freePos.set(k, pos[e]); }
      relax(s, d0 + after[e], -1);
    } else {
      // リンク内の目標: リンクへ入る全ての状態から
      for (const p of L.pairs) {
        const x = pEntry[p - m];
        if (x < 0) continue;
        const c = d0 + turnCost(g, x, L.first, uturn) + before[e];
        if (inLink[x] < 0) relax(x, c, -1);
        for (const q of lastOf[x]) relax(q, c, -1);
      }
    }
  }
  let remaining = null;
  if (targets) {
    remaining = new Set();
    for (const e of targets) { const k = inLink[e]; if (k < 0) remaining.add(e); else for (const p of links[k].pairs) remaining.add(p); }
  }
  while (hd.length) {
    const d = hd[0], u = hn[0];
    const ld = hd.pop(), ln = hn.pop();
    if (hd.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= hd.length) break;
        if (c + 1 < hd.length && hd[c + 1] < hd[c]) c++;
        if (hd[c] >= ld) break;
        hd[i] = hd[c]; hn[i] = hn[c]; i = c;
      }
      hd[i] = ld; hn[i] = ln;
    }
    if (d > dist[u] || d > limit) continue;
    if (remaining && remaining.delete(u) && remaining.size === 0) break;
    if (!rev) {
      const la = lastArc(u), ent = u < m ? -1 : pEntry[u - m], v = A.to[la];
      for (let s = g.fwd.off[v]; s < g.fwd.off[v + 1]; s++) {
        const f = g.fwd.eid[s];
        const tc = turnCost(g, la, f, uturn);
        if (tc === Infinity) continue;
        const k = inLink[f];
        let t, step;
        if (k < 0) { t = f; step = A.tm[f]; } else {
          const L = links[k];
          if (L.first !== f) continue;
          t = -1;
          for (const p of L.pairs) if (pEntry[p - m] === la) { t = p; break; }
          if (t < 0) continue;
          step = L.time;
        }
        const pen = ent >= 0 && A.to[f] !== A.from[la] && angIn(ent, f) ? uturn : 0;
        relax(t, d + tc + step + pen, u);
      }
    } else {
      let f, step, x = -1;
      if (u < m) { f = u; step = A.tm[u]; } else {
        x = pEntry[u - m];
        if (x < 0) continue;
        const L = links[pLink[u - m]];
        f = L.first; step = L.time;
      }
      const visit = (a) => {
        const tc = turnCost(g, a, f, uturn);
        if (tc === Infinity) return;
        const isU = A.to[f] === A.from[a];
        if (inLink[a] < 0) relax(a, d + tc + step, u);
        for (const q of lastOf[a]) {
          const ent = pEntry[q - m];
          relax(q, d + tc + step + (ent >= 0 && !isU && angIn(ent, f) ? uturn : 0), u);
        }
      };
      if (x >= 0) visit(x);
      else { const v = A.from[f]; for (let s = g.rev.off[v]; s < g.rev.off[v + 1]; s++) visit(g.rev.eid[s]); }
    }
  }
  return { dist, prev, tg, freePos, seedOf };
}

// 順方向の結果から、弧eを通り終えた時刻 [値, 状態]
function arcFwdS(r, e) {
  const { inLink, links, after, pos } = r.tg;
  const k = inLink[e];
  if (k < 0) return [r.dist[e], e];
  let best = Infinity, bs = -1;
  const ps = links[k].pairs;
  for (let i = 0; i < ps.length; i++) {
    if (i === 0 && !(r.freePos.get(k) <= pos[e])) continue; // リンク内出発は、出発点より先の弧のみ
    const v = r.dist[ps[i]] - after[e];
    if (v < best) { best = v; bs = ps[i]; }
  }
  return [best, bs];
}
const arcFwd = (r, e) => arcFwdS(r, e)[0];
// 逆方向の結果から、弧eを通り終えてから目標までの時間
function arcRev(r, e) {
  const { inLink, links, after } = r.tg;
  const k = inLink[e];
  return k < 0 ? r.dist[e] : after[e] + r.dist[links[k].pairs[0]];
}

/**
 * 点に最も近い道路区間へ紐付け、その点に到達できる弧を返す。
 * 対向車線のある区間では、点が左側に見える向きの弧のみ(both=true なら両方向)。
 */
export function snapArcs(g, la, lo, maxM = 250, both = false) {
  const A = g.arc;
  const cx = Math.floor((lo + 180) / CELL), cy = Math.floor((la + 90) / CELL);
  const kx = mPerLon(la);
  const ring = Math.max(1, Math.ceil(maxM / (CELL * Math.min(mPerLat, kx))));
  let best = -1, bd = Infinity, bside = 0;
  const seen = new Set();
  const test = (e) => {
    const sg = A.seg[e];
    if (seen.has(sg)) return;
    seen.add(sg);
    const u = A.from[e], v = A.to[e];
    const ux = (g.lon[u] - lo) * kx, uy = (g.lat[u] - la) * mPerLat;
    const dx = (g.lon[v] - g.lon[u]) * kx, dy = (g.lat[v] - g.lat[u]) * mPerLat;
    const L = dx * dx + dy * dy || 1;
    const t = Math.min(1, Math.max(0, -(ux * dx + uy * dy) / L));
    const d = Math.hypot(ux + dx * t, uy + dy * t);
    if (d < bd) { bd = d; best = e; bside = dx * -uy - dy * -ux; } // >0: 点は弧eの左側
  };
  for (let dx = -ring; dx <= ring; dx++) {
    for (let dy = -ring; dy <= ring; dy++) {
      const a = g.grid.get(cellKey(cx + dx, cy + dy));
      if (!a) continue;
      for (const i of a) {
        for (let s = g.fwd.off[i]; s < g.fwd.off[i + 1]; s++) test(g.fwd.eid[s]);
        for (let s = g.rev.off[i]; s < g.rev.off[i + 1]; s++) test(g.rev.eid[s]);
      }
    }
  }
  if (best < 0 || bd > maxM) return null;
  const sg = A.seg[best];
  const arcs = [g.segArc[sg * 2], g.segArc[sg * 2 + 1]].filter((e) => e >= 0);
  if (both || arcs.length < 2 || !A.wide[best]) return { arcs, d: bd };
  const other = arcs[0] === best ? arcs[1] : arcs[0];
  return { arcs: [bside >= 0 ? best : other], d: bd };
}

/** 点に最も近い道路区間上の点 [lat, lon](maxM 以内に道路が無ければ null) */
export function nearestRoadPoint(g, la, lo, maxM = 500) {
  const A = g.arc;
  const cx = Math.floor((lo + 180) / CELL), cy = Math.floor((la + 90) / CELL);
  const kx = mPerLon(la);
  const ring = Math.max(1, Math.ceil(maxM / (CELL * Math.min(mPerLat, kx))));
  let bd = Infinity, bp = null;
  const seen = new Set();
  const test = (e) => {
    const sg = A.seg[e];
    if (seen.has(sg)) return;
    seen.add(sg);
    const u = A.from[e], v = A.to[e];
    const ux = (g.lon[u] - lo) * kx, uy = (g.lat[u] - la) * mPerLat;
    const dx = (g.lon[v] - g.lon[u]) * kx, dy = (g.lat[v] - g.lat[u]) * mPerLat;
    const L = dx * dx + dy * dy || 1;
    const t = Math.min(1, Math.max(0, -(ux * dx + uy * dy) / L));
    const d = Math.hypot(ux + dx * t, uy + dy * t);
    if (d < bd) { bd = d; bp = [g.lat[u] + (g.lat[v] - g.lat[u]) * t, g.lon[u] + (g.lon[v] - g.lon[u]) * t]; }
  };
  for (let dx = -ring; dx <= ring; dx++) {
    for (let dy = -ring; dy <= ring; dy++) {
      const a = g.grid.get(cellKey(cx + dx, cy + dy));
      if (!a) continue;
      for (const i of a) {
        for (let s = g.fwd.off[i]; s < g.fwd.off[i + 1]; s++) test(g.fwd.eid[s]);
        for (let s = g.rev.off[i]; s < g.rev.off[i + 1]; s++) test(g.rev.eid[s]);
      }
    }
  }
  return bp && bd <= maxM ? bp : null;
}

// 経路上の距離 d[m] にある弧の、arcPath 上の位置
export function arcIndexAt(route, d) {
  const c = route.cum;
  let lo = 0, hi = route.arcPath.length - 1;
  if (d <= 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (c[mid] <= d) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/**
 * 現在地 -> 経由地... -> 目的地 を、対向車線をまたがないルールでグラフ上で探索。
 * 返り値は fetchRoute と同じ形 + arcPath(弧の列, geometry[k]→geometry[k+1] が arcPath[k])
 */
export function routeOnGraph(g, cur, vias, dest, opt = {}) {
  const A = g.arc;
  const start = cur.arc != null && cur.arc < A.m ? { arcs: [cur.arc] } : snapArcs(g, cur.lat, cur.lon, 1000, true);
  if (!start) return { error: '現在地がグラフ化範囲の外です。範囲を指定してグラフ計算してください' };
  const stops = [];
  for (const v of vias) {
    const s = snapArcs(g, v.lat, v.lon, 250);
    if (!s) return { error: '経由地の近くに道路がありません' };
    stops.push(s.arcs);
  }
  const ds = snapArcs(g, dest.lat, dest.lon, 1000, true);
  if (!ds) return { error: '目的地がグラフ化範囲の外です' };
  stops.push(ds.arcs);
  const path = [];
  let seeds = start.arcs, duration = 0;
  const viaK = [];
  for (const tgt of stops) {
    const r = arcDijkstra(g, seeds.map((e) => [e, 0]), { ...opt, targets: tgt, wantPrev: true });
    const { m, links, pLink, pos, inLink } = r.tg;
    let end = -1, endS = -1, bd = Infinity;
    for (const e of tgt) { const [v, st] = arcFwdS(r, e); if (v < bd) { bd = v; end = e; endS = st; } }
    if (end < 0) return { error: 'グラフ上で到達できません(取得範囲外/不連結)' };
    const chain = [];
    for (let st = endS; st >= 0; st = r.prev[st]) chain.push(st);
    chain.reverse();
    chain.forEach((st, i) => {
      let arcs = st < m ? [st] : links[pLink[st - m]].arcs;
      if (i === 0) { // 出発の状態: 出発の弧から(2区間目以降は出発の弧は既に経路にある)
        if (st >= m) arcs = arcs.slice(pos[r.seedOf.get(st)]);
        if (path.length) arcs = arcs.slice(1);
      }
      if (i === chain.length - 1 && inLink[end] >= 0) arcs = arcs.slice(0, arcs.indexOf(end) + 1);
      path.push(...arcs);
    });
    viaK.push(path.length - 1);
    duration += bd; // Uターンのペナルティ込み
    seeds = [end];
  }
  const geometry = [[g.lat[A.from[path[0]]], g.lon[A.from[path[0]]]]];
  for (const e of path) geometry.push([g.lat[A.to[e]], g.lon[A.to[e]]]);
  const cum = cumulative(geometry);
  // 経由地の通過位置 = 経由地の弧の中点
  const viaD = viaK.slice(0, -1).map((k) => (cum[k] + cum[k + 1]) / 2);
  return { geometry, cum, distance: cum[cum.length - 1], duration, viaD, arcPath: Uint32Array.from(path) };
}

/** computeRange の弧版(opt は arcDijkstra と同じ)。aArcs: 現在の弧, bArc: B の弧, dArcs: 次の目的地に到達できる弧 */
export function computeRangeArc(g, aArcs, bArc, dArcs, p2, opt = {}) {
  const A = g.arc;
  const dA = arcDijkstra(g, aArcs.map((e) => [e, 0]), { ...opt, targets: [...dArcs, bArc] });
  let T = Infinity;
  for (const e of dArcs) T = Math.min(T, arcFwd(dA, e));
  const tAB = arcFwd(dA, bArc);
  if (!isFinite(T) || !isFinite(tAB)) return { error: 'グラフ上で目的地に到達できません(取得範囲外/不連結)' };
  const budget = T + p2;
  const dB = arcDijkstra(g, [[bArc, 0]], { ...opt, limit: budget });
  const dD = arcDijkstra(g, dArcs.map((e) => [e, 0]), { ...opt, rev: true, limit: budget });
  const cost = new Float64Array(A.m);
  const inArc = new Uint8Array(A.m);
  const segIn = new Uint8Array(g.sa.length);
  for (let e = 0; e < A.m; e++) {
    cost[e] = tAB + (dB.tg.inLink[e] < 0 ? dB.dist[e] : arcFwd(dB, e)) + arcRev(dD, e);
    if (cost[e] <= budget) { inArc[e] = 1; segIn[A.seg[e]] = 1; }
  }
  return { inArc, segIn, cost, T, tAB, budget, nNodes: g.n };
}

// 事物 p が範囲R内か(ノード版/弧版共通)
export function poiInside(range, p) {
  if (!range || !(p.nd <= 250)) return false;
  if (range.inArc) return !!p.arcs && p.arcs.some((e) => range.inArc[e]);
  return p.node >= 0 && !!range.inR[p.node];
}
