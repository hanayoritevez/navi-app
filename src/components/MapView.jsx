import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { POI_TYPES, DEFAULTS, dimColor } from '../lib/settings.js';
import { poiInside, nearestRoadPoint } from '../lib/graph.js';
import { nearestOnLine, bearing, hav } from '../lib/geo.js';
import { EDO_MAPS, EDO_ATTRIBUTION, edoTileUrl } from '../lib/edomaps.js';

// ---- Canvas overlay (道路・経路・事物をまとめて描画) ----
const NaviLayer = L.Layer.extend({
  initialize(drawFn) { this._drawFn = drawFn; },
  onAdd(map) {
    this._map = map;
    this._canvas = L.DomUtil.create('canvas', 'navi-canvas leaflet-zoom-hide');
    map.getPane('overlayPane').appendChild(this._canvas);
    map.on('moveend zoomend resize', this._reset, this);
    this._reset();
  },
  onRemove(map) {
    map.off('moveend zoomend resize', this._reset, this);
    this._canvas.remove();
  },
  _reset() {
    const m = this._map, size = m.getSize(), dpr = window.devicePixelRatio || 1;
    L.DomUtil.setPosition(this._canvas, m.containerPointToLayerPoint([0, 0]));
    this._canvas.width = size.x * dpr; this._canvas.height = size.y * dpr;
    this._canvas.style.width = size.x + 'px'; this._canvas.style.height = size.y + 'px';
    this._dpr = dpr;
    this.redraw();
  },
  redraw() {
    if (!this._map) return;
    const ctx = this._canvas.getContext('2d');
    ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    ctx.clearRect(0, 0, this._canvas.width, this._canvas.height);
    const size = this._map.getSize();
    this._drawFn(ctx, (la, lo) => this._map.latLngToContainerPoint([la, lo]), size);
  },
});

// 画像タイル(OSM・古地図)。「進行方向が上」で回転している間は、回しても四隅が欠けないよう
// 画面の対角線ぶんの範囲まで読み込む(map._naviRot は回転中に MapView が立てる)
const RotTileLayer = L.TileLayer.extend({
  _getTiledPixelBounds(center) {
    const b = L.TileLayer.prototype._getTiledPixelBounds.call(this, center);
    if (!this._map?._naviRot) return b;
    const c = b.getCenter(), s = b.getSize(), r = Math.hypot(s.x, s.y) / 2;
    return L.bounds([c.x - r, c.y - r], [c.x + r, c.y + r]);
  },
});

function drawScene(ctx, projRaw, size, sc) {
  const { graph, range, route, shortRoute, progress, pois, settings: st } = sc;
  const W = size.x, H = size.y;
  // 進行方向上向き: 画面中心まわりに回転
  const rot = sc.rot || 0, cx = W / 2, cy = H / 2, cs = Math.cos(rot), sn = Math.sin(rot);
  const proj = (la, lo) => {
    const p = projRaw(la, lo), dx = p.x - cx, dy = p.y - cy;
    return { x: cx + dx * cs - dy * sn, y: cy + dx * sn + dy * cs };
  };
  // 建物(読み込んだOSMにあるもの)。ズームが小さいときは描かない
  if (sc.buildings?.length && st.map.buildings && sc.zoom >= 14) {
    const vb = sc.viewBox; // 回転を考慮して広めにとった表示範囲 [s,w,n,e]
    ctx.beginPath();
    for (const b of sc.buildings) {
      const bb = b.bb;
      if (vb && (bb[2] < vb[0] || bb[0] > vb[2] || bb[3] < vb[1] || bb[1] > vb[3])) continue;
      const g = b.g;
      for (let i = 0; i < g.length; i += 2) { const p = proj(g[i], g[i + 1]); i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); }
      ctx.closePath();
    }
    ctx.fillStyle = st.map.buildingColor; ctx.fill();
  }
  // 道路
  if (graph) {
    const inR = range?.inR;
    for (const pass of [0, 1]) {
      ctx.beginPath();
      for (let i = 0; i < graph.sa.length; i++) {
        const a = graph.sa[i], b = graph.sb[i];
        const isIn = range?.segIn ? range.segIn[i] : inR && (inR[a] || inR[b]) ? 1 : 0;
        if (isIn !== pass) continue;
        const p = proj(graph.lat[a], graph.lon[a]), q = proj(graph.lat[b], graph.lon[b]);
        if ((p.x < 0 && q.x < 0) || (p.y < 0 && q.y < 0) || (p.x > W && q.x > W) || (p.y > H && q.y > H)) continue;
        ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y);
      }
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.strokeStyle = pass ? st.road.inColor : st.road.outColor;
      ctx.lineWidth = pass ? st.road.inWidth : st.road.outWidth;
      ctx.stroke();
    }
  }
  // 最短経路(経由地なし)
  if (shortRoute) {
    ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.lineWidth = st.road.shortWidth; ctx.strokeStyle = st.road.shortColor;
    ctx.beginPath();
    shortRoute.geometry.forEach(([la, lo], i) => { const p = proj(la, lo); i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); });
    ctx.stroke();
  }
  // 経路S
  if (route) {
    const g = route.geometry;
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.lineWidth = st.road.routeWidth;
    ctx.beginPath();
    g.forEach(([la, lo], i) => { const p = proj(la, lo); i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); });
    ctx.strokeStyle = st.road.routeColor; ctx.globalAlpha = progress > 0 ? 0.3 : 1; ctx.stroke();
    if (progress > 0) {
      let k = 0; while (k < route.cum.length - 1 && route.cum[k + 1] < progress) k++;
      ctx.beginPath();
      g.slice(k).forEach(([la, lo], i) => { const p = proj(la, lo); i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); });
      ctx.globalAlpha = 1; ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  // 事物
  const labels = [];
  for (const t of POI_TYPES) {
    const cfg = st.poi[t.key];
    const list = pois[t.key];
    if (!cfg?.enabled || !list) continue;
    const colIn = cfg.color, colOut = dimColor(cfg.color, st.poiDim);
    for (const p of list) {
      const inside = poiInside(range, p);
      const sz = inside ? st.poiStyle.in : st.poiStyle.out;
      const c = { color: inside ? colIn : colOut, size: sz.size, blur: sz.blur };
      const q = proj(p.lat, p.lon);
      if (q.x < -50 || q.y < -50 || q.x > W + 50 || q.y > H + 50) continue;
      if (inside && p.name && st.poiLabel.show) labels.push({ x: q.x + c.size / 2 + c.blur / 2 + 4, y: q.y, text: p.name });
      const r0 = Math.max(c.size, 1) / 2, r1 = r0 + Math.max(c.blur, 0);
      if (c.blur > 0) { // 背面: ブラーのある円(中心から外へ滑らかに透明化)
        const gr = ctx.createRadialGradient(q.x, q.y, 0, q.x, q.y, r1);
        gr.addColorStop(0, c.color + 'cc'); gr.addColorStop(1, c.color + '00');
        ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(q.x, q.y, r1, 0, 6.2832); ctx.fill();
      }
      // 前面: ブラーのない円
      ctx.fillStyle = c.color; ctx.beginPath(); ctx.arc(q.x, q.y, r0, 0, 6.2832); ctx.fill();
    }
  }
  // 範囲R内の事物の名前(常に正立・重なりは省略)
  if (labels.length) {
    ctx.font = `${st.poiLabel.size}px sans-serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round'; ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.fillStyle = st.poiLabel.color;
    const used = [], h = st.poiLabel.size;
    for (const l of labels) {
      const w = ctx.measureText(l.text).width;
      const r = [l.x, l.y - h / 2, l.x + w, l.y + h / 2];
      if (used.some((u) => r[0] < u[2] && r[2] > u[0] && r[1] < u[3] && r[3] > u[1])) continue;
      used.push(r);
      ctx.strokeText(l.text, l.x, l.y); ctx.fillText(l.text, l.x, l.y);
    }
  }

  // 経路をつまんだ瞬間の目印
  if (sc.grab && !sc.edit) {
    const g = proj(sc.grab[0], sc.grab[1]);
    ctx.save(); ctx.beginPath(); ctx.arc(g.x, g.y, 16, 0, 6.2832);
    ctx.fillStyle = 'rgba(245,158,11,.35)'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#f59e0b'; ctx.stroke(); ctx.restore();
  }
  // 経路の直接操作: つまんだ地点から指/カーソルまでの線
  if (sc.edit) {
    // 経路に戻している(離すと取り消し)ときは灰色+✕
    const p = proj(sc.edit.from[0], sc.edit.from[1]), q = proj(sc.edit.to[0], sc.edit.to[1]);
    const col = sc.edit.cancel ? '#9ca3af' : '#f59e0b', picks = sc.edit.cancel ? [] : sc.edit.picks || [];
    ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    // 指の軌跡(投げ縄)
    if (sc.edit.path?.length > 1) {
      ctx.globalAlpha = 0.5; ctx.lineWidth = 2; ctx.strokeStyle = col; ctx.beginPath();
      sc.edit.path.forEach((a, i) => { const t = proj(a[0], a[1]); i ? ctx.lineTo(t.x, t.y) : ctx.moveTo(t.x, t.y); });
      ctx.lineTo(q.x, q.y); ctx.stroke(); ctx.globalAlpha = 1;
    }
    // 経由地になる先: 囲んだ事物・道路上の点があればそれら(囲んだ順)、なければ指の位置
    const vs = picks.length ? picks.map((a) => proj(a.lat, a.lon)) : [q];
    ctx.lineWidth = st.road.routeWidth; ctx.strokeStyle = col; ctx.setLineDash([10, 6]);
    ctx.beginPath(); ctx.moveTo(p.x, p.y); vs.forEach((v) => ctx.lineTo(v.x, v.y)); ctx.stroke(); ctx.setLineDash([]);
    picks.forEach((a, i) => {
      const v = vs[i];
      ctx.beginPath(); ctx.arc(v.x, v.y, 16, 0, 6.2832); ctx.lineWidth = 3; ctx.strokeStyle = '#f59e0b'; ctx.stroke();
      ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.lineWidth = 4; ctx.strokeStyle = '#000';
      const label = (picks.length > 1 ? `経由${i + 1}: ` : '経由: ') + (a.road ? '道路上の地点' : a.name || '(名前なし)');
      ctx.strokeText(label, v.x, v.y - 20); ctx.fillStyle = '#fbbf24'; ctx.fillText(label, v.x, v.y - 20);
    });
    // どこに挿入されるか(ドラッグを始めた地点の経路上の位置で決まる)を指の下に表示
    {
      const vd = route?.viaD || [], prog = progress || 0, d = sc.edit.d ?? 0;
      const rest = vd.map((x, i) => i).filter((i) => vd[i] > prog + 30); // 未通過の経由地
      const k = rest.find((i) => vd[i] > d);
      const what = picks.length > 1 ? `${picks.length}地点を` : '';
      const text = sc.edit.cancel ? '離すと取り消し'
        : !rest.length ? `${what}経由地として追加`
          : k === undefined ? `${what}経由地${rest[rest.length - 1] + 1}の後に追加`
            : k === rest[0] ? `${what}経由地${k + 1}の前に追加`
              : `${what}経由地${k}と${k + 1}の間に追加`;
      ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.lineWidth = 4; ctx.strokeStyle = '#000'; ctx.strokeText(text, q.x, q.y + 16);
      ctx.fillStyle = sc.edit.cancel ? '#d1d5db' : '#fbbf24'; ctx.fillText(text, q.x, q.y + 16);
    }
    ctx.beginPath(); ctx.arc(q.x, q.y, 11, 0, 6.2832); ctx.fillStyle = col; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
    if (sc.edit.cancel) {
      ctx.beginPath(); ctx.moveTo(q.x - 5, q.y - 5); ctx.lineTo(q.x + 5, q.y + 5); ctx.moveTo(q.x + 5, q.y - 5); ctx.lineTo(q.x - 5, q.y + 5); ctx.stroke();
    }
    ctx.restore();
  }

  // マーカー(回転に追従させるためキャンバスで描画)
  const COL = { cur: '#16a34a', dest: '#dc2626', via: '#f59e0b', bpt: '#2f7bff', probe: '#a855f7', sv: '#ec4899', car: '#111' };
  for (const m of sc.markers || []) {
    const q = proj(m.lat, m.lon);
    ctx.save(); ctx.translate(q.x, q.y);
    if (m.cls === 'car') {
      ctx.rotate(((sc.heading || 0) * Math.PI) / 180 + rot);
      ctx.beginPath(); ctx.moveTo(0, -15); ctx.lineTo(11, 11); ctx.lineTo(0, 5); ctx.lineTo(-11, 11); ctx.closePath();
      ctx.fillStyle = '#2f7bff'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
    } else {
      const r = m.cls === 'bpt' ? 10 : 13;
      ctx.beginPath(); ctx.arc(0, 0, r, 0, 6.2832);
      ctx.fillStyle = COL[m.cls] || '#888'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = 'bold 12px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(m.label, 0, 1);
    }
    ctx.restore();
  }
}

export default function MapView({ scene, onClick, apiRef, onDragStart, onTrace, onEditEnd, onGesture, onFinger }) {
  const fingerCb = useRef(onFinger); // 経路を掴んでいる間の指の画面座標(写真の窓の位置合わせ)
  fingerCb.current = onFinger;
  const elRef = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);
  const tileRef = useRef(null);
  const edoRef = useRef(null); // 江戸切絵図のレイヤー群
  const rotRef = useRef(null); // 画像タイルの回転を更新する関数
  const wasFollow = useRef(false);
  const stateRef = useRef({ touches: 0, zooming: false, dragging: false, gesture: false, pinched: false, released: false, start: null });
  const sceneRef = useRef(scene);
  const clickRef = useRef(onClick);
  const dragRef = useRef(onDragStart);
  const traceRef = useRef(onTrace);
  const editEndRef = useRef(onEditEnd);
  const gestureRef = useRef(onGesture); // 経路操作の開始(true)・終了(false)
  const liveRef = useRef({ edit: null, grab: null }); // 操作中のプレビュー(state を通さない)
  sceneRef.current = scene; clickRef.current = onClick; dragRef.current = onDragStart; traceRef.current = onTrace; editEndRef.current = onEditEnd; gestureRef.current = onGesture;

  useEffect(() => {
    const map = L.map(elRef.current, { zoomControl: false, preferCanvas: true, touchZoom: 'center', scrollWheelZoom: 'center', doubleClickZoom: 'center' }).setView([35.681, 139.767], 13);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    layerRef.current = new NaviLayer((ctx, proj, size) => {
      // 回転していても欠けないよう表示範囲を広げ、建物の間引きに使う
      // (ズームのアニメーション中などは範囲が求まらないことがあるので、そのときは間引かない)
      let viewBox = null;
      try { const b = map.getBounds().pad(0.5); viewBox = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()]; } catch { /* noop */ }
      drawScene(ctx, proj, size, { ...sceneRef.current, ...liveRef.current, zoom: map.getZoom(), viewBox });
    }).addTo(map);
    let raf = 0;
    const requestRedraw = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; layerRef.current?.redraw(); }); };
    // 画面上の点 → 緯度経度(描画の回転を戻す)
    const unrotate = (pt) => {
      const rot = sceneRef.current.rot || 0, sz = map.getSize(), cx = sz.x / 2, cy = sz.y / 2;
      const dx = pt.x - cx, dy = pt.y - cy, c = Math.cos(-rot), sn = Math.sin(-rot);
      return map.containerPointToLatLng([cx + dx * c - dy * sn, cy + dx * sn + dy * c]);
    };
    let suppressClick = 0; // なぞり・経路操作の直後に来る click は無視
    // 画面上の点(回転後)から 32px 以内で最も近い表示中の事物
    const poiAt = (pt) => {
      const sc = sceneRef.current, rot = sc.rot || 0, sz = map.getSize(), cx = sz.x / 2, cy = sz.y / 2;
      const c2 = Math.cos(rot), s2 = Math.sin(rot);
      let best = null, bd = 32;
      for (const t of POI_TYPES) {
        if (!sc.settings.poi[t.key]?.enabled) continue;
        for (const q of sc.pois[t.key] || []) {
          const pp = map.latLngToContainerPoint([q.lat, q.lon]);
          const ex = pp.x - cx, ey = pp.y - cy;
          const d = Math.hypot(cx + ex * c2 - ey * s2 - pt.x, cy + ex * s2 + ey * c2 - pt.y);
          if (d < bd) { bd = d; best = { lat: q.lat, lon: q.lon, name: q.name, type: t.key }; }
        }
      }
      return best;
    };
    map.on('click', (e) => {
      if (Date.now() - suppressClick < 400) return;
      const ll = unrotate(e.containerPoint);
      clickRef.current?.({ lat: ll.lat, lon: ll.lng, poi: poiAt(e.containerPoint) });
    });
    // 経路Sの近く(settings.gesture.hitTouch/hitMouse 以内)の操作:
    //  ・タップ/経路に沿ってなぞる → その地点のストリートビューを表示・追従
    //  ・経路から横へ引っ張る(sideDeg 超)、または長押し(longMs)→ 経路を直接操作。離した位置を経由地にする
    // 数値は開発設定で調整でき、都度 sceneRef から読むので即反映される
    // 描画中のプレビューは React の state を通さずキャンバスを直接再描画して軽くする
    const MIN_EDIT_PX = 15;
    // 保存済みの古い設定に項目が無くても既定値で動くようにする
    const G = () => ({ ...DEFAULTS.gesture, ...sceneRef.current.settings.gesture });
    let gs = null; // { id, state: 'pending'|'trace'|'edit', from, down, timer }
    const live = liveRef.current;
    const llAt = (ev) => { const r = map.getContainer().getBoundingClientRect(); return unrotate(L.point(ev.clientX - r.left, ev.clientY - r.top)); };
    const hitRoute = (ev, tolPx) => {
      const sc = sceneRef.current, r = sc.route;
      if (!r) return null;
      const ll = llAt(ev), p = [ll.lat, ll.lng];
      const mpp = (156543.03 * Math.cos((ll.lat * Math.PI) / 180)) / 2 ** map.getZoom();
      // 追従中は自車の周りを地図操作用に空けておく(自車は常に経路上にいるため)
      if (!gs && sc.follow && sc.pos && hav(p, sc.pos) < G().carPx * mpp) return null;
      const n = nearestOnLine(r.geometry, r.cum, p);
      if (!n || n.dist > tolPx * mpp) return null;
      if (!gs && sc.progress > 0 && n.d < sc.progress) return null; // 通過済みの区間は掴めない
      return n;
    };
    const traceAt = (ev, force) => {
      const n = hitRoute(ev, gs && gs.state === 'trace' ? Math.max(G().traceKeep, gs.tol) : gs?.tol || G().hitTouch); // なぞり中は多少外れても追従
      if (n) traceRef.current?.({ lat: n.pt[0], lon: n.pt[1], heading: n.heading }, force);
      return n;
    };
    const startEdit = (ev) => {
      if (!gs) return;
      clearTimeout(gs.timer); gs.timer = 0; gs.state = 'edit';
      const ll = ev ? llAt(ev) : null;
      live.edit = { from: gs.from.pt, d: gs.from.d, to: ll ? [ll.lat, ll.lng] : gs.from.pt, cancel: ll ? !!hitRoute(ev, G().undoPx) : true, path: [gs.from.pt], picks: [], lassoFrom: 0 };
      try { navigator.vibrate?.(15); } catch { /* noop */ }
      requestRedraw();
    };
    const finish = () => {
      if (gs) clearTimeout(gs.timer);
      const was = !!gs;
      gs = null; lastEv = null; live.edit = null; live.grab = null; map.dragging.enable(); requestRedraw();
      if (was) { stateRef.current.gesture = false; stateRef.current.recenter?.(); gestureRef.current?.(false); }
    };
    // 引き直し中のストリートビュー: 指の位置の写真。向きは掴んだ地点→指の方向。取り消し位置なら経路上の最寄り点
    const editTrace = (ev) => {
      const e = live.edit;
      if (!e) return;
      if (e.cancel) { traceAt(ev); return; }
      traceRef.current?.({ lat: e.to[0], lon: e.to[1], heading: bearing(e.from, e.to) });
    };
    // 画面の端に指を持っていくと、その方向へ地図を自動スクロール(なぞり・引き直し中)
    let lastEv = null, edgeRaf = 0;
    const edgeTick = () => {
      edgeRaf = 0;
      if (!gs || !lastEv || (gs.state !== 'edit' && gs.state !== 'trace')) return;
      const g = G(), r = mel.getBoundingClientRect();
      if (!(g.edgePx > 0)) return;
      const E = g.edgePx, f = (d) => (d < E ? Math.min(1, (E - d) / E) : 0);
      const vx = (f(r.right - lastEv.clientX) - f(lastEv.clientX - r.left)) * g.edgeSpeed;
      const vy = (f(r.bottom - lastEv.clientY) - f(lastEv.clientY - r.top)) * g.edgeSpeed;
      if (!vx && !vy) return;
      // 画面上の向き → 回転前の地図の向き
      const rot = sceneRef.current.rot || 0, c = Math.cos(-rot), s = Math.sin(-rot);
      map.panBy([vx * c - vy * s, vx * s + vy * c], { animate: false });
      onMove(lastEv); // 地図が動いた分、指の下の地点を更新
      if (!edgeRaf) edgeRaf = requestAnimationFrame(edgeTick);
    };
    const mel = map.getContainer();
    mel.addEventListener('contextmenu', (ev) => { if (sceneRef.current.svMode) ev.preventDefault(); });
    // 経路を掴んでいる間は、タッチ/マウスのイベントを地図(Leaflet)へ一切渡さない → 地図が一緒に動かない。
    // pointer 系は自前の処理で使うので止めない(下の pointerdown/move/up は同じ要素の capture で先に受ける)
    for (const type of ['touchstart', 'touchmove', 'touchend', 'mousedown', 'mousemove', 'mouseup', 'wheel']) {
      mel.addEventListener(type, (ev) => {
        if (!gs) return;
        ev.stopPropagation();
        if (ev.cancelable && type !== 'touchend' && type !== 'mouseup') ev.preventDefault();
      }, { capture: true, passive: false });
    }
    mel.addEventListener('pointerdown', (ev) => {
      if (gs) { finish(); return; } // 2本目の指(ピンチ)は通常の地図操作へ
      if (!sceneRef.current.svMode || ev.button > 0 || (ev.target.closest && ev.target.closest('.leaflet-control'))) return;
      // 指の下に事物があれば経路は掴まず、タップ(経由地に追加)を優先する
      { const r = mel.getBoundingClientRect(); if (poiAt({ x: ev.clientX - r.left, y: ev.clientY - r.top })) return; }
      const g = G(), mouse = ev.pointerType === 'mouse';
      const tol = mouse ? g.hitMouse : g.hitTouch;
      const n = hitRoute(ev, tol);
      if (!n) return;
      gs = { id: ev.pointerId, state: 'pending', from: n, tol, move: mouse ? g.movePx / 2 : g.movePx, down: { x: ev.clientX, y: ev.clientY } };
      gs.timer = g.longMs > 0 ? setTimeout(() => startEdit(null), g.longMs) : 0;
      map.stop(); // 直前のドラッグの慣性移動も止める
      live.grab = n.pt; requestRedraw();
      map.dragging.disable();
      stateRef.current.gesture = true; // 操作中は自車への再センタリングを止め、経路が指の下から逃げないようにする
      try { mel.setPointerCapture(ev.pointerId); } catch { /* noop */ }
      // 掴んだ時点で写真の窓を指の近くに開き、掴んだ地点の写真を読み込み始める
      fingerCb.current?.({ x: ev.clientX, y: ev.clientY });
      gestureRef.current?.(true);
      traceRef.current?.({ lat: n.pt[0], lon: n.pt[1], heading: n.heading }, true);
    }, true);
    // 投げ縄: 軌跡の終点が、lassoFrom 以降の軌跡の点に lassoPx 以内まで戻ってきたら輪が閉じたとみなす。
    // 輪の中に(まだ選んでいない)表示中の事物があれば、一覧(種類の順→名前順)の先頭を、
    // 無ければ輪の中心に最も近い道路上の点を返す。閉じた輪は使い切り、続けて描いた次の輪で次の地点を選べる
    const findLasso = (path, from, picked) => {
      const g = G(), E = g.lassoPx;
      if (!(E > 0) || path.length - from < 6) return null;
      const P = path.map((p) => map.latLngToContainerPoint(p)); // 回転前の画面座標(内外判定は回転に関係しない)
      const n = P.length, end = P[n - 1], L = [0];
      for (let i = 1; i < n; i++) L.push(L[i - 1] + Math.hypot(P[i].x - P[i - 1].x, P[i].y - P[i - 1].y));
      let s = -1;
      for (let i = from; i < n - 2; i++) {
        if (L[n - 1] - L[i] > E * 3 && Math.hypot(P[i].x - end.x, P[i].y - end.y) < E) { s = i; break; }
      }
      if (s < 0) return null;
      const poly = P.slice(s);
      const inside = (x, y) => {
        let c = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          const a = poly[i], b = poly[j];
          if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
        }
        return c;
      };
      const sc = sceneRef.current;
      let any = false; // 輪の中に事物はあるが、全て選択済み
      for (const t of POI_TYPES) { // 種類の順
        if (!sc.settings.poi[t.key]?.enabled) continue;
        const hits = (sc.pois[t.key] || []).filter((q) => { const p = map.latLngToContainerPoint([q.lat, q.lon]); return inside(p.x, p.y); });
        if (!hits.length) continue;
        any = true;
        hits.sort((a, b) => (a.name || '￿').localeCompare(b.name || '￿', 'ja')); // 一覧と同じ名前順
        const q = hits.find((h) => !picked.some((x) => !x.road && x.lat === h.lat && x.lon === h.lon));
        if (q) return { pick: { lat: q.lat, lon: q.lon, name: q.name, type: t.key }, end: n - 1 };
      }
      if (any || !g.lassoRoad) return { pick: null, end: n - 1 };
      // 事物が無い → 輪の中心(面積重心)に最も近い道路上の点
      let A = 0, cx = 0, cy = 0;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[j], b = poly[i], f = a.x * b.y - b.x * a.y;
        A += f; cx += (a.x + b.x) * f; cy += (a.y + b.y) * f;
      }
      let c;
      if (Math.abs(A) > 1) c = [cx / (3 * A), cy / (3 * A)];
      else c = [poly.reduce((u, p) => u + p.x, 0) / poly.length, poly.reduce((u, p) => u + p.y, 0) / poly.length];
      const ll = map.containerPointToLatLng(c);
      const r = sc.graph ? nearestRoadPoint(sc.graph, ll.lat, ll.lng, 500) : [ll.lat, ll.lng];
      return { pick: r ? { lat: r[0], lon: r[1], road: true } : null, end: n - 1 };
    };
    const onMove = (ev) => {
      if (gs.state === 'edit') {
        // 指を経路に戻したら取り消し扱い(離しても経路は変わらない)。境目をまたいだら軽く振動
        const ll = llAt(ev), cancel = !!hitRoute(ev, G().undoPx);
        if (cancel !== !!live.edit?.cancel) { try { navigator.vibrate?.(10); } catch { /* noop */ } }
        const prev = live.edit || { path: [gs.from.pt], picks: [], lassoFrom: 0 };
        const to = [ll.lat, ll.lng], path = prev.path;
        // 指の軌跡を記録(画面上で4px以上動いたら1点)
        const lp = map.latLngToContainerPoint(path[path.length - 1]), cp = map.latLngToContainerPoint(to);
        if (Math.hypot(lp.x - cp.x, lp.y - cp.y) > 4) path.push(to);
        live.edit = { from: gs.from.pt, d: gs.from.d, to, cancel, path, picks: prev.picks, lassoFrom: prev.lassoFrom };
        // 軌跡で事物(または何もない道路)を囲んだら、その地点を経由地の候補に加える。
        // 指を離さずに続けて別の場所を囲めば、囲んだ順に追加していく
        const hit = findLasso(path, prev.lassoFrom, prev.picks);
        if (hit) {
          live.edit.lassoFrom = hit.end;
          if (hit.pick) { live.edit.picks = [...prev.picks, hit.pick]; try { navigator.vibrate?.([10, 40, 10]); } catch { /* noop */ } }
        }
        requestRedraw();
        editTrace(ev);
        return;
      }
      if (gs.state === 'pending') {
        if (Math.hypot(ev.clientX - gs.down.x, ev.clientY - gs.down.y) <= gs.move) return;
        // 動かし始めの向きで判定: 経路に対して横向き(sideDeg 超) → 経路を引っ張る / 沿う向き → なぞる
        const g = G();
        if (g.pullEdit) {
          const ll = llAt(ev);
          const b = bearing(gs.from.pt, [ll.lat, ll.lng]);
          const diff = Math.abs(((b - gs.from.heading) % 180 + 180) % 180);
          const side = Math.min(diff, 180 - diff);
          if (side > g.sideDeg) { startEdit(ev); return; }
        }
        clearTimeout(gs.timer); gs.timer = 0; gs.state = 'trace'; live.grab = null; requestRedraw();
      }
      traceAt(ev);
    };
    mel.addEventListener('pointermove', (ev) => {
      if (!gs || ev.pointerId !== gs.id) return;
      lastEv = { clientX: ev.clientX, clientY: ev.clientY };
      fingerCb.current?.({ x: ev.clientX, y: ev.clientY });
      onMove(ev);
      if (gs && (gs.state === 'edit' || gs.state === 'trace') && !edgeRaf) edgeRaf = requestAnimationFrame(edgeTick);
    });
    const onUp = (ev) => {
      if (!gs || ev.pointerId !== gs.id) return;
      if (gs.state === 'edit' && live.edit) {
        const a = map.latLngToContainerPoint(gs.from.pt), b = map.latLngToContainerPoint(live.edit.to);
        const to = live.edit.to, d = gs.from.d;
        const picks = live.edit.picks;
        if (!live.edit.cancel && (picks.length || Math.hypot(a.x - b.x, a.y - b.y) >= MIN_EDIT_PX)) editEndRef.current?.({ lat: to[0], lon: to[1], d, picks });
        suppressClick = Date.now();
      } else if (gs.state === 'trace') { traceAt(ev, true); suppressClick = Date.now(); }
      else traceAt(ev, true); // タップ
      finish();
    };
    mel.addEventListener('pointerup', onUp);
    mel.addEventListener('pointercancel', (ev) => { if (gs && ev.pointerId === gs.id) finish(); });
    // 追従中の縮尺変更: ズーム中は自車への再センタリングを止め、終了後に中心へ戻す。
    // ピンチ操作(複数指)やわずかな指のズレでは追従を解除しない。
    const st = stateRef.current;
    const el = map.getContainer();
    const onTouch = (e) => { st.touches = e.touches.length; if (st.touches > 1) st.pinched = true; };
    el.addEventListener('touchstart', onTouch, { passive: true });
    el.addEventListener('touchmove', onTouch, { passive: true });
    el.addEventListener('touchend', onTouch, { passive: true });
    el.addEventListener('touchcancel', onTouch, { passive: true });
    const recenter = () => {
      const sc = sceneRef.current;
      if (sc.follow && sc.pos && !st.zooming && !st.dragging && !st.gesture) map.setView(sc.pos, map.getZoom(), { animate: false });
    };
    st.recenter = recenter;
    map.on('zoomstart', () => { st.zooming = true; });
    map.on('zoomend', () => { st.zooming = false; recenter(); });
    map.on('dragstart', () => { st.dragging = true; st.released = false; st.pinched = st.touches > 1; st.start = map.getCenter(); });
    map.on('drag', () => {
      if (st.released || st.pinched || st.zooming || st.touches > 1 || !st.start) return;
      const a = map.latLngToContainerPoint(st.start), sz = map.getSize();
      if (Math.hypot(a.x - sz.x / 2, a.y - sz.y / 2) > 30) { st.released = true; dragRef.current?.(); }
    });
    map.on('dragend', () => { st.dragging = false; st.start = null; if (!st.released) recenter(); });
    // 画像タイルの回転: tilePane を CSS の rotate で回す(Leaflet が使う transform とは別のプロパティ)
    const applyRot = () => {
      const rot = sceneRef.current.rot || 0, pane = map.getPane('tilePane');
      const was = !!map._naviRot;
      map._naviRot = rot !== 0;
      if (!rot) pane.style.rotate = '';
      else {
        const c = map.containerPointToLayerPoint(map.getSize().divideBy(2));
        pane.style.transformOrigin = `${c.x}px ${c.y}px`;
        pane.style.rotate = `${rot}rad`;
      }
      if (was !== map._naviRot) map.eachLayer((l) => { if (l instanceof L.GridLayer) l._update?.(); }); // 読み込む範囲を広げ直す
    };
    rotRef.current = applyRot;
    map.on('move zoomend resize viewreset', applyRot);
    mapRef.current = map;
    if (apiRef) apiRef.current = { zoomBy: (d) => map.setZoom(map.getZoom() + d), panTo: (la, lo) => map.panTo([la, lo]), fitBox: (b) => map.fitBounds([[b[0], b[1]], [b[2], b[3]]]), getBox: () => { const b = map.getBounds(); return [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()]; } };
    return () => map.remove();
  }, []);

  // 背景/タイル
  useEffect(() => {
    elRef.current.style.background = scene.settings.map.bg;
    const m = mapRef.current;
    // 地図を表示: 種類(OSM / 江戸切絵図)のどちらか一方を重ねる
    const mp = scene.settings.map, kind = mp.tiles ? mp.tileKind || 'osm' : null;
    if (kind === 'osm') {
      if (!tileRef.current) tileRef.current = new RotTileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '&copy; OpenStreetMap contributors', zIndex: 1,
      }).addTo(m);
      tileRef.current.setOpacity(scene.settings.map.tileOpacity);
    } else if (tileRef.current) { tileRef.current.remove(); tileRef.current = null; }
    // 江戸切絵図(尾張屋版): 全図を番号順に重ねる(番号の大きい図が上)。各図の範囲外のタイルは要求しない
    if (kind === 'edo') {
      if (!edoRef.current) {
        edoRef.current = L.layerGroup(EDO_MAPS.map((e) => new RotTileLayer(edoTileUrl(e.id), {
          bounds: [[e.bb[0], e.bb[1]], [e.bb[2], e.bb[3]]], minNativeZoom: 12, maxNativeZoom: 20, maxZoom: 22, zIndex: 2,
          attribution: EDO_ATTRIBUTION,
        }))).addTo(m);
      }
      edoRef.current.eachLayer((l) => l.setOpacity(scene.settings.map.oldmapOpacity));
    } else if (edoRef.current) { edoRef.current.remove(); edoRef.current = null; }
  }, [scene.settings.map]);

  // 進行方向が上のとき、画像タイルも道路と同じ角度で回す(画面中心まわり)
  useEffect(() => { rotRef.current?.(); }, [scene.rot]);

  // ナビ中は自車を中心に固定(ドラッグ無効)
  useEffect(() => {
    const m = mapRef.current;
    const st = stateRef.current;
    if (scene.follow && scene.pos && !st.zooming && !st.dragging && !st.gesture) {
      const z = wasFollow.current ? m.getZoom() : Math.max(m.getZoom(), 16);
      m.setView(scene.pos, z, { animate: false });
    }
    wasFollow.current = !!scene.follow;
  }, [scene.follow, scene.pos?.[0], scene.pos?.[1]]); // eslint-disable-line

  // 再描画
  useEffect(() => { layerRef.current?.redraw(); });

  // 経路が出来たら全体表示
  useEffect(() => {
    if (scene.route && scene.fitKey) {
      const b = scene.route.geometry;
      mapRef.current.fitBounds(L.latLngBounds(b), { padding: [40, 40] });
    }
  }, [scene.fitKey]); // eslint-disable-line

  return <div ref={elRef} className="map" />;
}
