import { useEffect, useMemo, useRef, useState } from 'react';
import MapView from './components/MapView.jsx';
import StreetViewWindow from './components/StreetViewWindow.jsx';
import { POI_TYPES as TYPES } from './lib/settings.js';
import { poiKey } from './lib/poitypes.js';
import { askClaude, applyAssistant, buildCatalog, errorText, loadApiKey, saveApiKey, loadModel, saveModel, loadRules, saveRules } from './lib/assistant.js';
import Panel from './components/Panel.jsx';
import { POI_TYPES, useSettings } from './lib/settings.js';
import { fetchRoute } from './lib/osrm.js';
import { fetchRoads, fetchPois } from './lib/overpass.js';
import { buildGraph, computeRange, nearestNode, snapArcs, routeOnGraph, computeRangeArc, arcIndexAt, poiInside } from './lib/graph.js';
import { bounds, pointAt, bearing, hav, nearestOnLine } from './lib/geo.js';
import { loadMlyToken, saveMlyToken, prefetchRoute } from './lib/mapillary.js';
import { parseOsmXml } from './lib/osmxml.js';
import { useVoiceLoop } from './lib/voiceLoop.js';
import { fetchIndex, loadPrepared, sliceArea } from './lib/prepared.js';

const MAX_SPAN = [0.4, 0.5]; // 取得範囲の上限(度)

function graphBox(route, km) {
  const [s, w, n, e] = bounds(route.geometry);
  const mLat = km / 110.54, mLon = km / (111.32 * Math.cos((((s + n) / 2) * Math.PI) / 180));
  return [s - mLat, w - mLon, n + mLat, e + mLon];
}
const contains = (o, i) => i[0] >= o[0] && i[1] >= o[1] && i[2] <= o[2] && i[3] <= o[3];

export default function App() {
  const [settings, setSettings] = useSettings();
  const [cur, setCur] = useState(null);
  const [dest, setDest] = useState(null);
  const [vias, setVias] = useState([]);
  const [mode, setMode] = useState(null); // 'cur' | 'dest' | 'via' | 'probe'
  const [osrmRoute, setOsrmRoute] = useState(null); // OSRMの経路(標準モードの経路S / 自動グラフ範囲の決定用)
  const [fitKey, setFitKey] = useState(0);
  const [gs, setGs] = useState(null); // {graph, box}
  const [poiRaw, setPoiRaw] = useState({ boxKey: '', data: {} });
  const [progress, setProgress] = useState(0);
  const [running, setRunning] = useState(false);
  const [probe, setProbe] = useState(null);
  const [status, setStatus] = useState('');
  const [area, setArea] = useState(null); // 指定されたグラフ化範囲 [s,w,n,e]
  const [corner, setCorner] = useState(null); // 範囲指定の1点目
  const [building, setBuilding] = useState(false);
  const apiRef = useRef(null);
  const [maps, setMaps] = useState([]); // 事前取得済み地図の一覧
  const [prepared, setPrepared] = useState(null); // 読み込み済みの地図データ
  // 起動時は既定の地図(宇都宮)を読み込んでおく
  const DEFAULT_MAP = 'tochigi_utsunomiya_map';
  useEffect(() => {
    fetchIndex().then((list) => {
      setMaps(list);
      const d = list.find((m) => m.name === DEFAULT_MAP);
      if (d) loadMap(d);
    });
  }, []); // eslint-disable-line
  const [followUser, setFollowUser] = useState(true); // ナビ中に自車へ追従するか(ドラッグで解除)
  const keepRun = useRef(false); // シミュレーション中の再探索では走行を継続
  const keepLeft = settings.routing.algo === 'keepLeft';
  const { uturn, uturnLink, uturnAngMin, uturnAngMax } = settings.routing;
  const turnOpt = useMemo(() => ({ uturn, linkMax: uturnLink, angMin: uturnAngMin, angMax: uturnAngMax }), [uturn, uturnLink, uturnAngMin, uturnAngMax]);

  // 経路S(OSRM)
  useEffect(() => {
    if (!keepRun.current) { setRunning(false); setProgress(0); }
    if (!cur || !dest) { setOsrmRoute(null); return; }
    let cancel = false;
    if (!keepLeft) setStatus('経路探索中…');
    fetchRoute([cur, ...vias, dest]).then((r) => {
      if (cancel) return;
      setOsrmRoute(r); if (!keepLeft) setStatus('');
    }).catch((e) => !cancel && !keepLeft && setStatus('経路エラー: ' + e.message));
    return () => { cancel = true; };
  }, [cur, dest, vias, keepLeft]);

  // 経路S(グラフ上, 対向車線をまたがない)
  const localRoute = useMemo(() => {
    if (!keepLeft || !cur || !dest) return null;
    if (!gs) return { error: '対向車線をまたがない探索にはグラフが必要です。グラフ計算してください' };
    return routeOnGraph(gs.graph, cur, vias, dest, turnOpt);
  }, [keepLeft, gs, cur, dest, vias, turnOpt]);
  const routeErr = useRef('');
  useEffect(() => {
    const err = localRoute?.error || '';
    if (err) setStatus(err); else if (routeErr.current) setStatus((st) => (st === routeErr.current ? '' : st));
    routeErr.current = err;
  }, [localRoute]);
  const route = keepLeft ? (localRoute && !localRoute.error ? localRoute : null) : osrmRoute;

  // 最短経路(経由地なし・常に表示): 現在地(走行中は自車位置)から目的地へ。基準の参考線
  const [shortRoute, setShortRoute] = useState(null);
  const shortFrom = route && progress > 0 ? pointAt(route.geometry, route.cum, Math.floor(progress / 150) * 150) : cur ? [cur.lat, cur.lon] : null;
  useEffect(() => {
    if (!shortFrom || !dest) { setShortRoute(null); return; }
    let cancel = false;
    fetchRoute([{ lat: shortFrom[0], lon: shortFrom[1] }, dest]).then((r) => { if (!cancel) setShortRoute(r); }).catch(() => { if (!cancel) setShortRoute(null); });
    return () => { cancel = true; };
  }, [shortFrom?.[0], shortFrom?.[1], dest]); // eslint-disable-line

  // 経路Sが変わったら走行位置をリセット(走行中の再探索では継続)
  useEffect(() => {
    if (!route) return;
    setProgress(0);
    if (keepRun.current) { setRunning(true); keepRun.current = false; } else { setRunning(false); setFitKey((k) => k + 1); }
  }, [route]);

  // 道路グラフ
  useEffect(() => {
    const route = osrmRoute;
    if (!route || !settings.graph.auto) return;
    const km = settings.graph.marginKm, level = settings.graph.level;
    const key = `${km}|${level}`;
    const need = graphBox(route, km);
    const keep = graphBox(route, km * 0.4);
    if (gs && gs.key === key && contains(gs.box, keep)) return;
    if (need[2] - need[0] > MAX_SPAN[0] || need[3] - need[1] > MAX_SPAN[1]) {
      setStatus('距離が長すぎます(約40km四方以内にしてください)'); return;
    }
    let cancel = false;
    setStatus('道路データ取得中(Overpass)…');
    fetchRoads(need, level).then((ways) => {
      if (cancel) return;
      const t0 = performance.now();
      const graph = buildGraph(ways);
      setGs({ graph, box: need, key, buildMs: performance.now() - t0 });
      setStatus('');
    }).catch((e) => !cancel && setStatus('道路取得エラー: ' + e.message));
    return () => { cancel = true; };
  }, [osrmRoute, settings.graph.auto, settings.graph.marginKm, settings.graph.level]); // eslint-disable-line

  // 事物
  const enabledKeys = POI_TYPES.filter((t) => settings.poi[t.key].enabled).map((t) => t.key);
  const enabledStr = enabledKeys.join(',');
  useEffect(() => {
    if (!gs) return;
    const boxKey = gs.box.join(',');
    const have = poiRaw.boxKey === boxKey ? poiRaw.data : {};
    const missing = POI_TYPES.filter((t) => enabledKeys.includes(t.key) && !have[t.key]);
    if (poiRaw.boxKey !== boxKey) setPoiRaw({ boxKey, data: {} });
    if (!missing.length) return;
    let cancel = false;
    fetchPois(gs.box, missing).then((res) => {
      if (cancel) return;
      setPoiRaw((p) => ({ boxKey, data: { ...(p.boxKey === boxKey ? p.data : {}), ...res } }));
    }).catch((e) => !cancel && setStatus('事物取得エラー: ' + e.message));
    return () => { cancel = true; };
  }, [gs, enabledStr]); // eslint-disable-line

  // 事物を最寄りノードに紐付け
  const pois = useMemo(() => {
    const out = {};
    if (!gs) return out;
    for (const [k, list] of Object.entries(poiRaw.data)) {
      out[k] = list.map((p) => {
        if (keepLeft) { // 左側から入れる弧に紐付け
          const s = snapArcs(gs.graph, p.lat, p.lon, 250);
          return { ...p, arcs: s ? s.arcs : null, nd: s ? s.d : Infinity };
        }
        const n = nearestNode(gs.graph, p.lat, p.lon, 3);
        return { ...p, node: n ? n.idx : -1, nd: n ? n.d : Infinity };
      });
    }
    return out;
  }, [gs, poiRaw, keepLeft]);
  // 1件ずつ非表示にした事物を除く(描画・件数・経由地のタップ判定)
  const shownPois = useMemo(() => {
    const h = settings.poiHidden, out = {};
    for (const [k, list] of Object.entries(pois)) out[k] = list.filter((p) => !h[poiKey(k, p)]);
    return out;
  }, [pois, settings.poiHidden]);
  // ストリートビュー(経路Sをなぞった地点の道路写真)
  const [svOn, setSvOn] = useState(false); // 窓の表示(経路を操作している間だけ)
  const [sv, setSv] = useState(null); // {lat, lon, heading}
  const [mlyToken, setMlyTokenState] = useState(loadMlyToken);
  const setMlyToken = (k) => { setMlyTokenState(k); saveMlyToken(k); };
  const svLast = useRef({ t: 0, p: null });
  const onTrace = (p, force) => {
    const l = svLast.current, now = Date.now();
    if (!force && (now - l.t < 250 || (l.p && hav(l.p, [p.lat, p.lon]) < 10))) return;
    svLast.current = { t: now, p: [p.lat, p.lon] };
    setSv(p);
  };
  useEffect(() => { if (!route) { setSvOn(false); setSv(null); } }, [route]);
  // 経路が決まったら、経路沿いの写真の一覧を裏で先読み(なぞったときに通信を待たない)
  useEffect(() => {
    if (!route || !mlyToken) return;
    const ac = new AbortController();
    prefetchRoute(mlyToken, route.geometry, ac.signal).catch(() => { /* 失敗しても都度検索で動く */ });
    return () => ac.abort();
  }, [route, mlyToken]);
  // 写真の窓は指に合わせて動かす(React を通さず窓の位置だけ更新)
  const svWinRef = useRef(null);
  const fingerRef = useRef(null);
  const onFinger = (pt) => { fingerRef.current = pt; svWinRef.current?.place(pt); };
  // AIアシスタント(プロンプトで開発設定を調整)
  const [apiKey, setApiKeyState] = useState(loadApiKey);
  const setApiKey = (k) => { setApiKeyState(k); saveApiKey(k); };
  const [aiModel, setAiModelState] = useState(loadModel);
  const setAiModel = (m) => { setAiModelState(m); saveModel(m); };
  const [aiRules, setAiRulesState] = useState(loadRules); // 開発設定の「AIへの追加ルール」
  const setAiRules = (r) => { setAiRulesState(r); saveRules(r); };
  const [aiBusy, setAiBusy] = useState(false);
  const [aiResult, setAiResult] = useState(null); // { reply, changes } | { error }
  const [aiUndo, setAiUndo] = useState(null); // 送信前の設定
  const askAssistant = async (text) => {
    setAiBusy(true); setAiResult(null);
    try {
      const catalog = buildCatalog(poiRaw.data);
      const out = await askClaude({ apiKey, model: aiModel, rules: aiRules }, text, settings, catalog);
      const { settings: next, changes } = applyAssistant(settings, out, catalog);
      if (changes.length) { setAiUndo(settings); setSettings(next); }
      setAiResult({ reply: out.reply, changes });
    } catch (e) { setAiResult({ error: errorText(e) }); }
    setAiBusy(false);
  };
  // 音声の常時モード(パネルを閉じても聞き続ける)
  const voice = useVoiceLoop({ settings, askAssistant: (t) => askAssistant(t), aiBusy, apiKey });
  const undoAssistant = () => { if (aiUndo) { setSettings(aiUndo); setAiUndo(null); setAiResult({ reply: '元の設定に戻しました', changes: [] }); } };
  const setHidden = (keys, hide) => setSettings((s) => {
    const h = { ...s.poiHidden };
    for (const key of keys) { if (hide) h[key] = 1; else delete h[key]; }
    return { ...s, poiHidden: h };
  });

  useEffect(() => { if (running) setFollowUser(true); }, [running]);

  // 現在位置(シミュレーション中は経路上)
  const pos = route && progress > 0 ? pointAt(route.geometry, route.cum, progress) : cur ? [cur.lat, cur.lon] : null;
  const nextStop = useMemo(() => {
    if (!dest) return null;
    if (route) {
      const i = route.viaD.findIndex((d) => d > progress + 30);
      if (i >= 0) return { ...vias[i], via: i };
    }
    return dest;
  }, [route, vias, dest, progress]);
  const bucket = Math.floor(progress / 30);

  // 範囲R
  const range = useMemo(() => {
    if (!gs || !route || !pos || !nextStop) return null;
    const B = pointAt(route.geometry, route.cum, progress + settings.p1);
    const t0 = performance.now();
    let r;
    if (route.arcPath) {
      const g = gs.graph;
      const aArc = route.arcPath[arcIndexAt(route, progress)], bArc = route.arcPath[arcIndexAt(route, progress + settings.p1)];
      const s = snapArcs(g, nextStop.lat, nextStop.lon, nextStop.via != null ? 250 : 1000, nextStop.via == null);
      r = s ? computeRangeArc(g, [aArc], bArc, s.arcs, settings.p2, turnOpt) : { error: '次の目的地の近くに道路がありません' };
    } else r = computeRange(gs.graph, pos, B, [nextStop.lat, nextStop.lon], settings.p2);
    return { ...r, B, ms: performance.now() - t0 };
  }, [gs, route, bucket, settings.p1, settings.p2, turnOpt, nextStop]); // eslint-disable-line
  const rangeOk = range && !range.error ? range : null;

  // 任意の点C
  const probeRes = useMemo(() => {
    if (!probe || !rangeOk || !gs) return null;
    let t;
    if (rangeOk.inArc) {
      const s = snapArcs(gs.graph, probe.lat, probe.lon, 1000);
      if (!s) return null;
      t = Math.min(...s.arcs.map((e) => rangeOk.cost[e]));
    } else {
      const n = nearestNode(gs.graph, probe.lat, probe.lon);
      if (!n) return null;
      t = rangeOk.cost[n.idx];
    }
    return { t, T: rangeOk.T, inside: t <= rangeOk.budget, extra: t - rangeOk.T };
  }, [probe, rangeOk, gs]);

  // シミュレーション
  useEffect(() => {
    if (!running || !route) return;
    const v = (route.distance / route.duration) * settings.sim.mult;
    const id = setInterval(() => {
      setProgress((p) => {
        const np = Math.min(p + v * 0.25, route.distance);
        if (np >= route.distance) setRunning(false);
        return np;
      });
    }, 250);
    return () => clearInterval(id);
  }, [running, route, settings.sim.mult]);

  const buildArea = async (box = area, map = prepared) => {
    if (!box) return;
    // 事前取得データが範囲を覆っていれば、手元データから即座に構築
    if (map && contains(map.box, box)) {
      const t0 = performance.now();
      const { ways, pois: pd } = sliceArea(map, box);
      const graph = buildGraph(ways);
      const data = {};
      for (const t of POI_TYPES) data[t.key] = pd[t.key] || [];
      setGs({ graph, box, key: 'local', buildMs: performance.now() - t0, fetchMs: 0 });
      setPoiRaw({ boxKey: box.join(','), data });
      setStatus('');
      return;
    }
    if (box[2] - box[0] > MAX_SPAN[0] || box[3] - box[1] > MAX_SPAN[1]) { setStatus('範囲が広すぎます(約40km四方以内)'); return; }
    setBuilding(true); setStatus('事前取得データの範囲外 → Overpassから取得中(遅い場合があります)…');
    try {
      const t0 = performance.now();
      const ways = await fetchRoads(box, settings.graph.level);
      const t1 = performance.now();
      const graph = buildGraph(ways);
      setGs({ graph, box, key: 'manual', buildMs: performance.now() - t1, fetchMs: t1 - t0 });
      setStatus('');
    } catch (e) { setStatus('道路取得エラー: ' + e.message); }
    setBuilding(false);
  };
  // .osm テキストを解析 → 範囲をグラフ化して表示
  const importOsmText = async (text, name) => {
    setBuilding(true); setStatus(`${name} を解析中…`);
    await new Promise((r) => setTimeout(r, 30)); // 状態表示を先に描画
    try {
      const m = parseOsmXml(text, name, settings.graph.level);
      setPrepared(m); setArea(m.box);
      await buildArea(m.box, m);
      apiRef.current?.fitBox(m.box);
      setStatus(`${name}: 道路${m.ways.length}本 / 事物${m.pois.length}件を取り込みました`);
    } catch (e) { setStatus('インポートエラー: ' + e.message); }
    setBuilding(false);
  };
  const importOsm = async (file) => { if (file) await importOsmText(await file.text(), file.name); };
  // プルダウンで選んだ地図(entry)を読み込む
  const loadMap = async (entry) => {
    if (!entry) { setPrepared(null); return; }
    if (entry.kind === 'osm') {
      setBuilding(true); setStatus(`${entry.name} を読み込み中…`);
      try {
        const r = await fetch(entry.url);
        if (!r.ok) throw new Error('地図ファイルを読み込めません');
        await importOsmText(await r.text(), entry.name);
      } catch (e) { setStatus(e.message); setBuilding(false); }
      return;
    }
    setBuilding(true); setStatus('地図ファイル読み込み中…');
    try {
      const m = await loadPrepared(entry.file);
      setPrepared(m); setStatus('');
      if (!area) setArea(m.box);
    } catch (e) { setStatus(e.message); }
    setBuilding(false);
  };
  const useView = () => { const b = apiRef.current?.getBox(); if (b) { setArea(b); setCorner(null); } };

  // 走行中は車両の現在位置から、未通過の経由地で再探索(走行は継続)
  const changeVias = (fn) => {
    if (route && progress > 0 && pos) {
      keepRun.current = running || keepRun.current;
      const rest = vias.map((v, i) => ({ v, i })).filter(({ i }) => route.viaD[i] > progress + 30);
      // 弧で探索する場合は、今走っている弧(向き)から再探索
      setCur({ lat: pos[0], lon: pos[1], arc: route.arcPath ? route.arcPath[arcIndexAt(route, progress)] : undefined });
      setVias(fn(rest.map((x) => x.v), rest.map((x) => x.i)));
    } else setVias(fn(vias, vias.map((_, i) => i)));
  };
  // 経由地を全て解除し、現在位置からの最短経路の案内に戻す(走行中は自車位置から再探索)
  const clearVias = () => changeVias(() => []);
  const addVia = (v) => changeVias((list) => [...list, v]);
  // 経路上の距離位置 d の並びに合わせて経由地を挿入(長押しで経路を直接操作)
  // picks があれば(事物や道路を囲んで選んだ場合)それらを囲んだ順に経由地にし、無ければ離した位置を経由地にする
  const addViaAt = ({ lat, lon, d, picks }) => changeVias((list, idxs) => {
    const k = idxs.findIndex((i) => route.viaD[i] > d);
    const at = k < 0 ? list.length : k;
    const vs = picks?.length
      ? picks.map((p) => (p.road ? { lat: p.lat, lon: p.lon } : { lat: p.lat, lon: p.lon, name: p.name, type: p.type }))
      : [{ lat, lon }];
    return [...list.slice(0, at), ...vs, ...list.slice(at)];
  });
  const removeVia = (idx) => changeVias((list, idxs) => list.filter((_, k) => idxs[k] !== idx));

  const onMapClick = (p) => {
    if (mode === 'box') {
      if (!corner) { setCorner(p); return; }
      setArea([Math.min(corner.lat, p.lat), Math.min(corner.lon, p.lon), Math.max(corner.lat, p.lat), Math.max(corner.lon, p.lon)]);
      setCorner(null); setMode(null); return;
    }
    if (mode === 'cur') setCur(p);
    else if (mode === 'dest') setDest(p);
    else if (mode === 'probe') setProbe(p);
    else if (!mode && p.poi) { tapPoi(p.poi); return; }
    else return;
    if (mode !== 'probe') setMode(null);
  };
  // 表示中の事物をタップ → すぐ経由地に追加(経路上の位置の順に挿入。取り消しはカードの✕)
  const tapPoi = (poi) => {
    if (!dest) { setStatus('事物を経由地にするには、先に目的地を設定してください'); return; }
    if (vias.some((v) => v.lat === poi.lat && v.lon === poi.lon)) { setStatus(`${poi.name || 'この事物'}はすでに経由地です`); return; }
    setStatus('');
    const v = { lat: poi.lat, lon: poi.lon, name: poi.name, type: poi.type };
    if (route) {
      const n = nearestOnLine(route.geometry, route.cum, [poi.lat, poi.lon]);
      addViaAt({ lat: v.lat, lon: v.lon, d: n ? n.d : route.distance, picks: [v] });
    } else addVia(v);
  };

  const gps = () => {
    if (!navigator.geolocation) return setStatus('このブラウザは位置情報に非対応です');
    navigator.geolocation.getCurrentPosition(
      (p) => setCur({ lat: p.coords.latitude, lon: p.coords.longitude }),
      (e) => setStatus('位置情報エラー: ' + e.message + '(HTTPS接続が必要です)'),
      { enableHighAccuracy: true });
  };

  const markers = [];
  if (cur && progress === 0) markers.push({ ...cur, cls: 'cur', label: 'A' });
  if (pos && progress > 0) markers.push({ lat: pos[0], lon: pos[1], cls: 'car', label: '' });
  vias.forEach((v, i) => markers.push({ ...v, cls: 'via', label: String(i + 1) }));
  if (dest) markers.push({ ...dest, cls: 'dest', label: 'D' });
  if (rangeOk && settings.map.showB) markers.push({ lat: rangeOk.B[0], lon: rangeOk.B[1], cls: 'bpt', label: 'B' });
  if (corner) markers.push({ ...corner, cls: 'probe', label: '□' });
  if (probe) markers.push({ ...probe, cls: 'probe', label: 'C' });
  if (svOn && sv) markers.push({ ...sv, cls: 'sv', label: '📷' });

  const navigating = !!(route && (running || progress > 0));
  const follow = navigating && followUser;
  const heading = useMemo(() => {
    if (!route) return 0;
    const d0 = Math.max(0, Math.min(progress, route.distance - 60));
    return bearing(pointAt(route.geometry, route.cum, d0), pointAt(route.geometry, route.cum, d0 + 60));
  }, [route, bucket]); // eslint-disable-line
  const rot = follow && settings.map.headingUp ? (-heading * Math.PI) / 180 : 0;

  const scene = { markers, follow, heading, rot, pos, graph: gs?.graph, range: rangeOk, route, progress, shortRoute, pois: shownPois, settings, fitKey, buildings: prepared?.buildings, svMode: !!route && !mode };

  const counts = useMemo(() => {
    const c = { in: 0, out: 0 };
    if (!rangeOk) return c;
    for (const t of POI_TYPES) {
      if (!settings.poi[t.key].enabled) continue;
      for (const p of shownPois[t.key] || []) (poiInside(rangeOk, p) ? c.in++ : c.out++);
    }
    return c;
  }, [shownPois, rangeOk, settings.poi]);

  return (
    <>
      <MapView scene={scene} onClick={onMapClick} apiRef={apiRef} onDragStart={() => navigating && setFollowUser(false)} onTrace={onTrace} onEditEnd={addViaAt} onGesture={setSvOn} onFinger={onFinger} />
      {/* 経路ができたら隠れた状態で用意しておき、以後は隠すだけにしてビューアを作り直さない(表示を速くする) */}
      {route && <StreetViewWindow ref={svWinRef} token={mlyToken} target={sv} show={svOn} finger={fingerRef} opt={settings.sv} />}
      {(cur || dest || vias.length > 0) && (
        <div className="stopcards">
          {[
            cur && { kind: 'cur', label: '現在地', text: `${cur.lat.toFixed(4)}, ${cur.lon.toFixed(4)}`, ...cur },
            ...vias.map((v, i) => ({
              kind: 'via', label: `経由地${i + 1}`, ...v, passed: !!(route && route.viaD[i] <= progress + 30),
              text: v.name || TYPES.find((t) => t.key === v.type)?.label || `${v.lat.toFixed(4)}, ${v.lon.toFixed(4)}`,
              onRemove: () => removeVia(i),
            })),
            dest && { kind: 'dest', label: '目的地', text: `${dest.lat.toFixed(4)}, ${dest.lon.toFixed(4)}`, ...dest, onRemove: () => setDest(null) },
          ].filter(Boolean).map((c, i) => (
            <div key={i} className={`card ${c.kind}${c.passed ? ' passed' : ''}`}
              onClick={() => { if (navigating) setFollowUser(false); apiRef.current?.panTo(c.lat, c.lon); }}>
              <div className="ct">{c.label}</div>
              <div className="cn">{c.text}</div>
              {c.onRemove && <button className="cx" onClick={(e) => { e.stopPropagation(); c.onRemove(); }}>✕</button>}
            </div>
          ))}
        </div>
      )}
      <div className="mapbtns">
        {voice.live && <button className="rec" onClick={voice.stop}>🎙 {voice.armed ? 'どうぞ' : voice.queue.length ? `${voice.left}秒後に送信` : '聞き取り中'}(停止)</button>}
        {vias.length > 0 && <button onClick={clearVias}>↩ 最短経路に戻す</button>}
        {navigating && !followUser && <button className="on" onClick={() => setFollowUser(true)}>📍 自車に追従</button>}
        {navigating && (
          <div className="zoombtns">
            <button aria-label="拡大" onClick={() => apiRef.current?.zoomBy(1)}>＋</button>
            <button aria-label="縮小" onClick={() => apiRef.current?.zoomBy(-1)}>－</button>
          </div>
        )}
        {navigating && <button onClick={() => setSettings((s) => ({ ...s, map: { ...s.map, headingUp: !s.map.headingUp } }))}>🧭 {settings.map.headingUp ? '進行方向が上' : '北が上'}</button>}
      </div>
      <Panel
        settings={settings} setSettings={setSettings}
        mode={mode} setMode={setMode}
        cur={cur} dest={dest} vias={vias}
        resetCur={() => { setCur(null); }} resetDest={() => { setDest(null); setVias([]); setProbe(null); }}
        resetVias={clearVias} removeVia={removeVia} removeDest={() => setDest(null)}
        gps={gps}
        route={route} progress={progress} range={range} counts={counts} gs={gs}
        probe={probe} probeRes={probeRes} clearProbe={() => setProbe(null)}
        running={running} setRunning={setRunning}
        resetSim={() => { setRunning(false); setProgress(0); }}
        status={status}
        area={area} clearArea={() => { setArea(null); setCorner(null); }} useView={useView} importOsm={importOsm} maps={maps} prepared={prepared} loadMap={loadMap} buildArea={() => buildArea()} building={building}
        poiAll={poiRaw.data} setHidden={setHidden}
        mlyToken={mlyToken} setMlyToken={setMlyToken} mapBox={() => apiRef.current?.getBox()} fitBox={(b) => { if (navigating) setFollowUser(false); apiRef.current?.fitBox(b); }}apiKey={apiKey} setApiKey={setApiKey} aiModel={aiModel} setAiModel={setAiModel} aiRules={aiRules} setAiRules={setAiRules} voice={voice} aiBusy={aiBusy} aiResult={aiResult} aiUndo={aiUndo} askAssistant={askAssistant} undoAssistant={undoAssistant} panTo={(la, lo) => { if (navigating) setFollowUser(false); apiRef.current?.panTo(la, lo); }}
      />
    </>
  );
}
