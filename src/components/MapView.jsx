import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { POI_TYPES, dimColor } from '../lib/settings.js';
import { poiInside } from '../lib/graph.js';
import { nearestOnLine } from '../lib/geo.js';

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

function drawScene(ctx, projRaw, size, sc) {
  const { graph, range, route, shortRoute, progress, pois, settings: st, areaBox, draftBox } = sc;
  const W = size.x, H = size.y;
  // 進行方向上向き: 画面中心まわりに回転
  const rot = sc.rot || 0, cx = W / 2, cy = H / 2, cs = Math.cos(rot), sn = Math.sin(rot);
  const proj = (la, lo) => {
    const p = projRaw(la, lo), dx = p.x - cx, dy = p.y - cy;
    return { x: cx + dx * cs - dy * sn, y: cy + dx * sn + dy * cs };
  };
  for (const [bx, color, dash] of [[areaBox, '#3b82f6', [6, 4]], [draftBox, '#fbbf24', [3, 3]]]) {
    if (!bx) continue;
    ctx.save(); ctx.setLineDash(dash); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath();
    [[bx[2], bx[1]], [bx[2], bx[3]], [bx[0], bx[3]], [bx[0], bx[1]]].forEach(([la, lo], i) => {
      const p = proj(la, lo); i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y);
    });
    ctx.closePath(); ctx.stroke(); ctx.restore();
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

  // 経路の直接操作: 長押しした地点から指/カーソルまでの線
  if (sc.edit) {
    const p = proj(sc.edit.from[0], sc.edit.from[1]), q = proj(sc.edit.to[0], sc.edit.to[1]);
    ctx.save(); ctx.lineCap = 'round'; ctx.lineWidth = st.road.routeWidth; ctx.strokeStyle = '#f59e0b'; ctx.setLineDash([10, 6]);
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke(); ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(q.x, q.y, 11, 0, 6.2832); ctx.fillStyle = '#f59e0b'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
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

export default function MapView({ scene, onClick, apiRef, onDragStart, onTrace, onEdit, onEditEnd }) {
  const elRef = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);
  const tileRef = useRef(null);
  const wasFollow = useRef(false);
  const stateRef = useRef({ touches: 0, zooming: false, dragging: false, pinched: false, released: false, start: null });
  const sceneRef = useRef(scene);
  const clickRef = useRef(onClick);
  const dragRef = useRef(onDragStart);
  const traceRef = useRef(onTrace);
  const editRef = useRef(onEdit);
  const editEndRef = useRef(onEditEnd);
  sceneRef.current = scene; clickRef.current = onClick; dragRef.current = onDragStart; traceRef.current = onTrace; editRef.current = onEdit; editEndRef.current = onEditEnd;

  useEffect(() => {
    const map = L.map(elRef.current, { zoomControl: false, preferCanvas: true, touchZoom: 'center', scrollWheelZoom: 'center', doubleClickZoom: 'center' }).setView([35.681, 139.767], 13);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    layerRef.current = new NaviLayer((ctx, proj, size) => drawScene(ctx, proj, size, sceneRef.current)).addTo(map);
    // 画面上の点 → 緯度経度(描画の回転を戻す)
    const unrotate = (pt) => {
      const rot = sceneRef.current.rot || 0, sz = map.getSize(), cx = sz.x / 2, cy = sz.y / 2;
      const dx = pt.x - cx, dy = pt.y - cy, c = Math.cos(-rot), sn = Math.sin(-rot);
      return map.containerPointToLatLng([cx + dx * c - dy * sn, cy + dx * sn + dy * c]);
    };
    map.on('click', (e) => {
      const rot = sceneRef.current.rot || 0, sz = map.getSize(), cx = sz.x / 2, cy = sz.y / 2;
      const ll = unrotate(e.containerPoint);
      // タップ位置に近い事物(表示中のもの)を拾う
      const sc = sceneRef.current;
      let best = null, bd = 32;
      for (const t of POI_TYPES) {
        if (!sc.settings.poi[t.key]?.enabled) continue;
        for (const q of sc.pois[t.key] || []) {
          const pp = map.latLngToContainerPoint([q.lat, q.lon]);
          const ex = pp.x - cx, ey = pp.y - cy, c2 = Math.cos(rot), s2 = Math.sin(rot);
          const d = Math.hypot(cx + ex * c2 - ey * s2 - e.containerPoint.x, cy + ex * s2 + ey * c2 - e.containerPoint.y);
          if (d < bd) { bd = d; best = { lat: q.lat, lon: q.lon, name: q.name, type: t.key }; }
        }
      }
      clickRef.current?.({ lat: ll.lat, lon: ll.lng, poi: best });
    });
    // 経路Sの近く(約30px以内)の操作:
    //  ・タップ/なぞり → その地点のストリートビューを表示・追従
    //  ・長押し(動かさず約0.5秒)→ 経路を直接操作。動かした方向に線を引き、離した位置を経由地にする
    const LONG_MS = 500, MOVE_PX = 8, MIN_EDIT_PX = 15;
    let tracing = false, editing = null, timer = 0, down = null, from = null;
    const llAt = (ev) => { const r = map.getContainer().getBoundingClientRect(); return unrotate(L.point(ev.clientX - r.left, ev.clientY - r.top)); };
    const traceAt = (ev, force) => {
      const r = sceneRef.current.route;
      if (!r) return null;
      const ll = llAt(ev);
      const n = nearestOnLine(r.geometry, r.cum, [ll.lat, ll.lng]);
      const mpp = (156543.03 * Math.cos((ll.lat * Math.PI) / 180)) / 2 ** map.getZoom();
      if (!n || n.dist > 30 * mpp) return null;
      traceRef.current?.({ lat: n.pt[0], lon: n.pt[1], heading: n.heading }, force);
      return n;
    };
    const finish = () => { clearTimeout(timer); tracing = false; editing = null; down = null; map.dragging.enable(); };
    const mel = map.getContainer();
    mel.addEventListener('contextmenu', (ev) => { if (sceneRef.current.svMode) ev.preventDefault(); });
    mel.addEventListener('pointerdown', (ev) => {
      if (!sceneRef.current.svMode || (ev.target.closest && ev.target.closest('.leaflet-control'))) return;
      const n = traceAt(ev);
      if (!n) return;
      tracing = true; from = n; down = { x: ev.clientX, y: ev.clientY };
      map.dragging.disable();
      timer = setTimeout(() => { // 長押し成立: ストリートビューから経路編集へ
        tracing = false; editing = { to: n.pt };
        editRef.current?.({ from: n.pt, to: n.pt });
      }, LONG_MS);
    }, true);
    mel.addEventListener('pointermove', (ev) => {
      if (editing) { const ll = llAt(ev); editing.to = [ll.lat, ll.lng]; editRef.current?.({ from: from.pt, to: editing.to }); return; }
      if (!tracing) return;
      if (timer && Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > MOVE_PX) { clearTimeout(timer); timer = 0; }
      if (!timer) traceAt(ev);
    });
    mel.addEventListener('pointerup', (ev) => {
      if (editing) {
        const a = map.latLngToContainerPoint(from.pt), b = map.latLngToContainerPoint(editing.to);
        const to = editing.to, d = from.d;
        editRef.current?.(null);
        if (Math.hypot(a.x - b.x, a.y - b.y) >= MIN_EDIT_PX) editEndRef.current?.({ lat: to[0], lon: to[1], d });
      } else if (tracing) traceAt(ev, true);
      finish();
    });
    mel.addEventListener('pointercancel', () => { if (editing) editRef.current?.(null); finish(); });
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
      if (sc.follow && sc.pos && !st.zooming && !st.dragging) map.setView(sc.pos, map.getZoom(), { animate: false });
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
    mapRef.current = map;
    if (apiRef) apiRef.current = { zoomBy: (d) => map.setZoom(map.getZoom() + d), panTo: (la, lo) => map.panTo([la, lo]), fitBox: (b) => map.fitBounds([[b[0], b[1]], [b[2], b[3]]]), getBox: () => { const b = map.getBounds(); return [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()]; } };
    return () => map.remove();
  }, []);

  // 背景/タイル
  useEffect(() => {
    elRef.current.style.background = scene.settings.map.bg;
    const m = mapRef.current;
    if (scene.settings.map.tiles) {
      if (!tileRef.current) tileRef.current = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '&copy; OpenStreetMap contributors',
      }).addTo(m);
      tileRef.current.setOpacity(scene.settings.map.tileOpacity);
    } else if (tileRef.current) { tileRef.current.remove(); tileRef.current = null; }
  }, [scene.settings.map]);

  // ナビ中は自車を中心に固定(ドラッグ無効)
  useEffect(() => {
    const m = mapRef.current;
    const st = stateRef.current;
    if (scene.follow && scene.pos && !st.zooming && !st.dragging) {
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
