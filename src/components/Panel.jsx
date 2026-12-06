import { useEffect, useRef, useState } from 'react';
import { POI_TYPES, DEFAULTS, setPath } from '../lib/settings.js';
import { poiKey } from '../lib/poitypes.js';
import { testToken } from '../lib/mapillary.js';
import { MODELS, KEY_LINKS, DEFAULT_RULES, testApiKey, errorText } from '../lib/assistant.js';
import { speechSupported, startRecognizer, extractCommand } from '../lib/speech.js';
import { EDO_MAPS } from '../lib/edomaps.js';

function KeyTest({ apiKey, model }) {
  const [res, setRes] = useState('');
  const run = async () => {
    setRes('確認中…');
    try { await testApiKey(apiKey, model); setRes('使えます'); } catch (e) { setRes(errorText(e)); }
  };
  return (
    <div className="row">
      <button disabled={!apiKey} onClick={run} style={{ flexShrink: 0 }}>接続テスト</button>
      {res && <span className="muted" style={{ marginLeft: 8 }}>{res}</span>}
    </div>
  );
}

function MlyTest({ token, mapBox }) {
  const [res, setRes] = useState('');
  const run = async () => {
    const b = mapBox?.();
    const lat = b ? (b[0] + b[2]) / 2 : 36.5551, lon = b ? (b[1] + b[3]) / 2 : 139.8828;
    setRes('確認中…');
    setRes(await testToken(token, lat, lon));
  };
  return (
    <div className="row">
      <button onClick={run}>接続テスト</button>
      {res && <span className="muted" style={{ marginLeft: 8 }}>{res}</span>}
    </div>
  );
}

const fmtT =(s) => (s == null || !isFinite(s) ? '-' : `${Math.floor(s / 60)}分${String(Math.round(s % 60)).padStart(2, '0')}秒`);
const fmtD = (m) => (m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m) + ' m');

function Num({ label, value, onChange, step = 1, min = 0, max }) {
  return (
    <label className="row">
      <span>{label}</span>
      <input type="number" value={value} step={step} min={min} max={max} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

// スライダー + 数値入力。⚙で下限/上限を変更できる
function Slide({ label, value, onChange, limId, st, setLim, step = 1 }) {
  const [edit, setEdit] = useState(false);
  const lim = st.limits[limId] || DEFAULTS.limits[limId];
  return (
    <div className="slide">
      <div className="row">
        <span>{label}</span>
        <span>
          <input type="number" value={value} step={step} onChange={(e) => onChange(Number(e.target.value))} />
          <button className="gear" onClick={() => setEdit(!edit)}>⚙</button>
        </span>
      </div>
      <input type="range" min={lim[0]} max={lim[1]} step={step} value={Math.min(Math.max(value, lim[0]), lim[1])} onChange={(e) => onChange(Number(e.target.value))} />
      {edit && (
        <div className="row lim">
          <span>下限</span><input type="number" value={lim[0]} step={step} onChange={(e) => setLim(limId, [Number(e.target.value), lim[1]])} />
          <span>上限</span><input type="number" value={lim[1]} step={step} onChange={(e) => setLim(limId, [lim[0], Number(e.target.value)])} />
        </div>
      )}
    </div>
  );
}

function Col({ label, value, onChange }) {
  return (
    <label className="row"><span>{label}</span><input type="color" value={value} onChange={(e) => onChange(e.target.value)} /></label>
  );
}

// 現在の地図にある、ある種類の事物を1件ずつ表示/非表示
const LIST_MAX = 300;
function PoiList({ k, list, hidden, setHidden, panTo }) {
  const [q, setQ] = useState('');
  const items = list.map((x) => ({ ...x, key: poiKey(k, x) }))
    .filter((x) => !q || x.name.includes(q))
    .sort((a, b) => (a.name || '\uffff').localeCompare(b.name || '\uffff', 'ja'));
  const keys = items.map((x) => x.key);
  return (
    <div className="poilist">
      <div className="row">
        <input type="search" placeholder="名前で絞り込み" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="btns">
        <button onClick={() => setHidden(keys, false)}>全て表示{q ? '(絞込)' : ''}</button>
        <button onClick={() => setHidden(keys, true)}>全て非表示{q ? '(絞込)' : ''}</button>
      </div>
      {items.slice(0, LIST_MAX).map((x) => (
        <label key={x.key} className="row">
          <span><input type="checkbox" checked={!hidden[x.key]} onChange={(e) => setHidden([x.key], !e.target.checked)} /> {x.name || `(名前なし) ${x.lat.toFixed(4)},${x.lon.toFixed(4)}`}</span>
          <button className="gear" onClick={(e) => { e.preventDefault(); panTo(x.lat, x.lon); }}>📍</button>
        </label>
      ))}
      {items.length > LIST_MAX && <p className="muted">{items.length}件中{LIST_MAX}件を表示中。名前で絞り込んでください。</p>}
      {!items.length && <p className="muted">該当する事物がありません</p>}
    </div>
  );
}

// ナビ画面のプロンプトで開発設定を調整する
// 入力方法: 文字(キーボード) / 音声(話してからボタンで送信) / 常時(呼びかけ語の発話を一定時間ごとに自動送信)
const INPUT_STORE = 'navi-ask-input';
const INPUTS = [['text', '⌨ 文字'], ['voice', '🎤 音声'], ['live', '🎙 常時']];

function AskBox(p) {
  const [text, setText] = useState('');
  const [input, setInputState] = useState(() => { try { return localStorage.getItem(INPUT_STORE) || 'text'; } catch { return 'text'; } });
  const canVoice = speechSupported();
  const mode = canVoice ? input : 'text';
  // 音声(1回): 話した内容をテキスト欄に入れ、確認してから送信
  const [rec, setRec] = useState(false);
  const [interim, setInterim] = useState('');
  const [vErr, setVErr] = useState('');
  const stopRef = useRef(null);
  useEffect(() => () => stopRef.current?.(), []);
  const stopDictation = () => { stopRef.current?.(); stopRef.current = null; };
  const startDictation = () => {
    setVErr('');
    try {
      stopRef.current = startRecognizer({
        continuous: false,
        onInterim: setInterim,
        onFinal: (t) => setText((x) => (x ? x + ' ' : '') + t),
        onError: setVErr,
        onEnd: () => { setRec(false); setInterim(''); stopRef.current = null; },
      });
      setRec(true);
    } catch (e) { setVErr(e.message); }
  };
  const setInput = (m) => {
    stopDictation();
    if (m !== 'live' && p.voice.live) p.voice.stop();
    setInputState(m);
    try { localStorage.setItem(INPUT_STORE, m); } catch { /* noop */ }
  };
  const send = () => { if (text.trim() && !p.aiBusy) { stopDictation(); p.askAssistant(text.trim()); } };
  const v = p.voice;
  return (
    <div className="askbox">
      <div className="voice-modes">
        {INPUTS.map(([k, l]) => (
          <button key={k} className={mode === k ? 'on' : ''} disabled={k !== 'text' && !canVoice} onClick={() => setInput(k)}>{l}</button>
        ))}
      </div>
      {!canVoice && <p className="muted">このブラウザは音声入力に対応していません(Chrome / Edge / Safari で使えます)。</p>}
      {mode !== 'live' && (
        <>
          <textarea rows={2} placeholder="例: 腹減った、和食が食べたい / 道沿いのコンビニないかな" value={text + (interim ? (text ? ' ' : '') + interim : '')}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
          <div className="btns">
            {mode === 'voice' && <button className={rec ? 'rec' : ''} onClick={rec ? stopDictation : startDictation}>{rec ? '■ 聞き取り停止' : '🎤 話す'}</button>}
            <button className="on" disabled={!p.apiKey || p.aiBusy || !text.trim()} onClick={send}>{p.aiBusy ? '考え中…' : '送信'}</button>
            <button disabled={!p.aiUndo || p.aiBusy} onClick={p.undoAssistant}>元に戻す</button>
          </div>
          {mode === 'voice' && <p className="muted">「話す」を押して話すと、聞き取った文がここに入ります。直してから「送信」してください。</p>}
        </>
      )}
      {mode === 'live' && (
        <>
          <div className="btns">
            <button className={v.live ? 'rec' : 'on'} disabled={!p.apiKey} onClick={v.live ? v.stop : v.start}>{v.live ? '■ 常時モードを止める' : '🎙 常時モードを始める'}</button>
            <button disabled={!p.aiUndo || p.aiBusy} onClick={p.undoAssistant}>元に戻す</button>
          </div>
          {v.live ? (
            <div className="voice-live">
              <div>聞こえた文: {v.heard || '…'}</div>
              <div>{v.armed ? '呼びかけを聞きました。続けてどうぞ' : `「${p.settings.voice.wake.split(',')[0] || 'ナビ'}、〜」と話しかけてください`}</div>
              {v.queue.length > 0 && <div className="q">送信待ち: {v.queue.join(' / ')}(あと{v.left}秒)</div>}
              {p.aiBusy && <div>考え中…</div>}
            </div>
          ) : <p className="muted">音楽を聞きながらでも使えます。「{p.settings.voice.wake.split(',')[0] || 'ナビ'}、コンビニ寄りたい」のように呼びかけ語で始めた発話だけを、{p.settings.voice.intervalSec}秒ごとにまとめてAIへ送ります(開発設定で変更可)。パネルを閉じても聞き続けます。</p>}
          {v.error && <p className="err">{v.error}</p>}
        </>
      )}
      {vErr && <p className="err">{vErr}</p>}
      {!p.apiKey && <p className="muted">開発設定の「AIアシスタント」で、自分のClaudeアカウントのAPIキーを設定してください(Max/Teamプランは毎月のAPIクレジットで使えます)。</p>}
      {p.aiResult?.error && <p className="err">{p.aiResult.error}</p>}
      {p.aiResult?.reply && (
        <div className="answer">
          <p>{p.aiResult.reply}</p>
          {p.aiResult.changes.length ? <ul className="info">{p.aiResult.changes.map((c, i) => <li key={i}>{c}</li>)}</ul> : <p className="muted">設定の変更はありません</p>}
        </div>
      )}
    </div>
  );
}

export default function Panel(p) {
  const { settings: st, setSettings } = p;
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState('navi');
  const set = (path, v) => setSettings((s) => setPath(s, path, v));
  const setLim = (id, v) => set(['limits', id], v);
  const SL = (label, value, path, limId, step) => <Slide key={path.join('.')} label={label} value={value} onChange={(v) => set(path, v)} limId={limId} st={st} setLim={setLim} step={step} />;
  const modeBtn = (m, label) => (
    <button className={p.mode === m ? 'on' : ''} onClick={() => p.setMode(p.mode === m ? null : m)}>{label}</button>
  );

  return (
    <div className={'panel' + (open ? '' : ' closed')}>
      <div className="head">
        <button className="toggle" onClick={() => setOpen(!open)}>{open ? '▼ 閉じる' : '▲ メニュー'}</button>
        {p.mode && <span className="hint">地図をタップして{{ box: 'グラフ範囲の角(2点)', cur: '現在地', dest: '目的地', probe: '点C' }[p.mode]}を指定</span>}
        {p.status && <span className="status">{p.status}</span>}
      </div>
      {open && (
        <>
          <div className="tabs">
            {[['navi', 'ナビ'], ['dev', '開発設定'], ['sim', 'シミュレーション']].map(([k, l]) => (
              <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
            ))}
          </div>
          <div className="body">
            {tab === 'navi' && (
              <>
                <h4>AIに相談</h4>
                <AskBox {...p} />
                <h4>設定</h4>
                <div className="btns">
                  {modeBtn('cur', '現在地を設定')}
                  <button onClick={p.gps}>GPSで取得</button>
                  <button onClick={p.resetCur} disabled={!p.cur}>現在地リセット</button>
                </div>
                <div className="btns">
                  {modeBtn('dest', '目的地を設定')}
                  <button onClick={p.resetVias} disabled={!p.vias.length}>経由地リセット(最短経路に戻す)</button>
                  <button onClick={p.resetDest} disabled={!p.dest}>目的地リセット</button>
                </div>
                <p className="muted">地図上の事物(plot)をタップすると、経由地に追加します(走行中も可)。取り消しは右上のカードの✕。</p>
                <h4>許容範囲 P2</h4>
                {SL('P2: 許容追加時間 [秒]', st.p2, ['p2'], 'p2', 5)}
                {p.range && !p.range.error && <p className="muted">許容 T+P2 = {fmtT(p.range.budget)}(走行中に変更すると範囲Rへ即反映)</p>}
                <h4>計算結果</h4>
                {p.route ? (
                  <ul className="info">
                    <li>経路S: {fmtD(p.route.distance)} / T = {fmtT(p.route.duration * (1 - p.progress / p.route.distance))} ({p.route.arcPath ? 'グラフ上で探索' : 'OSRM'})</li>
                    {p.range?.error && <li className="err">{p.range.error}</li>}
                    {p.range && !p.range.error && (
                      <>
                        <li>グラフ上の基準 T = {fmtT(p.range.T)}、許容 T+P2 = {fmtT(p.range.budget)}</li>
                        <li>A→B 所要 {fmtT(p.range.tAB)}</li>
                        <li>事物: 範囲R内 {p.counts.in} / 範囲外 {p.counts.out}</li>
                      </>
                    )}
                  </ul>
                ) : <p className="muted">現在地と目的地を設定すると経路を探索します。</p>}
                <h4>任意の点C の確認</h4>
                <div className="btns">
                  {modeBtn('probe', '点Cを指定')}
                  <button onClick={p.clearProbe} disabled={!p.probe}>クリア</button>
                </div>
                {p.probeRes && (
                  <p>A→B→C→D = {fmtT(p.probeRes.t)}(基準比 {p.probeRes.extra >= 0 ? '+' : ''}{fmtT(Math.abs(p.probeRes.extra))}) → <b>{p.probeRes.inside ? '範囲R内' : '範囲R外'}</b></p>
                )}
              </>
            )}
            {tab === 'dev' && (
              <>
                <h4>パラメータ</h4>
                {SL('P1: Bまでの距離 [m]', st.p1, ['p1'], 'p1', 10)}
                <h4>経路探索</h4>
                <label className="row"><span>探索方法</span>
                  <select value={st.routing.algo} onChange={(e) => set(['routing', 'algo'], e.target.value)}>
                    <option value="osrm">標準(OSRM)</option>
                    <option value="keepLeft">対向車線をまたがない</option>
                  </select></label>
                {st.routing.algo === 'keepLeft' && <p className="muted">2車線以上の道路では交差点以外で右折(右側への出入り・転回)をしません。経路S・各事物までの時間ともこのルールで計算します(グラフ計算が必要)。</p>}
                <h4>Uターン(対向車線をまたがないモード)</h4>
                {SL('Uターンのペナルティ [秒]', st.routing.uturn, ['routing', 'uturn'], 'uturn', 1)}
                {SL('間のリンクの長さ上限 [m](0で無効)', st.routing.uturnLink, ['routing', 'uturnLink'], 'uturnLink', 1)}
                {SL('向きの差 下限 [度]', st.routing.uturnAngMin, ['routing', 'uturnAngMin'], 'uturnAng', 1)}
                {SL('向きの差 上限 [度]', st.routing.uturnAngMax, ['routing', 'uturnAngMax'], 'uturnAng', 1)}
                <p className="muted">同じ弧を引き返す場合に加え、リンク1→リンク2→リンク3 でリンク2(交差点間)が上限以下、かつリンク1→リンク3 の向きの差(時計回り)が下限~上限の場合もUターンとみなします。</p>
                <label className="row"><span>B点を表示する</span>
                  <input type="checkbox" checked={st.map.showB} onChange={(e) => set(['map', 'showB'], e.target.checked)} /></label>
                <h4>AIアシスタント</h4>
                <p className="muted">自分のClaudeアカウントのAPIクレジットで動きます。初回だけ次の手順でキーを用意してください。</p>
                <ol className="muted steps">
                  <li>Max/Teamプランの方: <a href={KEY_LINKS.credits} target="_blank" rel="noreferrer">claude.ai の設定 → 請求</a>の「API credits」でConsoleの組織を紐づけ、毎月のAPIクレジットを受け取る(カード登録不要。<a href={KEY_LINKS.creditsDoc} target="_blank" rel="noreferrer">説明</a>)。それ以外の方は <a href={KEY_LINKS.billing} target="_blank" rel="noreferrer">Console の Billing</a> でクレジットを購入</li>
                  <li><a href={KEY_LINKS.keys} target="_blank" rel="noreferrer">Console の API Keys</a> で「Create Key」を押し、表示されたキー(sk-ant-...)をコピー</li>
                  <li>下に貼り付けて「接続テスト」</li>
                </ol>
                <label className="row"><span>APIキー</span>
                  <input type="password" autoComplete="off" placeholder="sk-ant-..." value={p.apiKey} onChange={(e) => p.setApiKey(e.target.value.trim())} /></label>
                <label className="row"><span>モデル</span>
                  <select value={p.aiModel} onChange={(e) => p.setAiModel(e.target.value)}>
                    {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </select></label>
                <KeyTest apiKey={p.apiKey} model={p.aiModel} />
                <h4>AIへの追加ルール(この端末だけ)</h4>
                <textarea className="rulesbox" rows={4} placeholder={'例:\n- 「眠い」と言われたら → コンビニと駐車場を表示ONにする\n- 「急いでいる」と言われたら → p1 を 0 にする'}
                  value={p.aiRules} onChange={(e) => p.setAiRules(e.target.value)} />
                <p className="muted">「こう言われたら → こう変える」の形で書くと、既定のルールより優先されます。チーム共通のルールは src/ai-rules.md を編集してください。</p>
                <details><summary className="muted">既定のルール(src/ai-rules.md)を見る</summary><div className="rules">{DEFAULT_RULES}</div></details>
                <h4>音声入力(常時モード)</h4>
                <label className="row"><span>呼びかけ語(カンマ区切り)</span>
                  <input type="text" value={st.voice.wake} onChange={(e) => set(['voice', 'wake'], e.target.value)} /></label>
                {SL('AIへ送る間隔 [秒]', st.voice.intervalSec, ['voice', 'intervalSec'], 'voiceInterval', 1)}
                <p className="muted">常時モードでは「{st.voice.wake.split(',')[0] || 'ナビ'}、コンビニ寄りたい」のように呼びかけ語で始めた発話だけを、この間隔でまとめてAIへ送ります。呼びかけ語を空にすると、聞き取った発話をすべて送ります。</p>
                <p className="muted">キーはこの端末のブラウザにだけ保存されます(「設定を初期化」では消えません)。共用の端末では入力しないでください。使った分は <a href={KEY_LINKS.billing} target="_blank" rel="noreferrer">Console の Billing</a> で確認できます。</p>
                <h4>ストリートビュー(Mapillary)</h4>
                <label className="row"><span>Mapillaryトークン</span>
                  <input type="password" autoComplete="off" placeholder="MLY|..." value={p.mlyToken} onChange={(e) => p.setMlyToken(e.target.value.trim())} /></label>
                <p className="muted">mapillary.com/dashboard/developers でアプリを登録し、クライアントトークンを入力します(無料)。この端末のブラウザにだけ保存されます。</p>
                <MlyTest token={p.mlyToken} mapBox={p.mapBox} />
                {SL('写真の窓の幅 [px]', st.sv.width, ['sv', 'width'], 'svWidth', 10)}
                {SL('窓の輪郭のぼかし [px]', st.sv.feather, ['sv', 'feather'], 'svFeather', 1)}
                <p className="muted">窓は経路を操作している指の近く(上、上が狭いときは下)に出ます。経路ができると、経路沿いの写真の一覧を裏で先読みします。</p>
                <h4>経路の操作(なぞり / 引き直し)</h4>
                <p className="muted">経路の近くに指を置くと操作開始。動かさず「長押し」の時間が経つか、「判定距離」動かした向きが経路に対し「横向き角度」を超えると引き直し、それ以外はなぞり(ストリートビュー)になります。</p>
                {SL('掴める距離(指) [px]', st.gesture.hitTouch, ['gesture', 'hitTouch'], 'hitPx', 1)}
                {SL('掴める距離(マウス) [px]', st.gesture.hitMouse, ['gesture', 'hitMouse'], 'hitPx', 1)}
                {SL('長押し [ms](0=無効)', st.gesture.longMs, ['gesture', 'longMs'], 'longMs', 50)}
                {SL('判定距離 [px](マウスは半分)', st.gesture.movePx, ['gesture', 'movePx'], 'movePx', 1)}
                <label className="row"><span>横に引いて引き直し</span>
                  <input type="checkbox" checked={st.gesture.pullEdit} onChange={(e) => set(['gesture', 'pullEdit'], e.target.checked)} /></label>
                {SL('横向き角度 [°]', st.gesture.sideDeg, ['gesture', 'sideDeg'], 'sideDeg', 1)}
                {SL('なぞり中の追従距離 [px]', st.gesture.traceKeep, ['gesture', 'traceKeep'], 'keepPx', 5)}
                {SL('自車の周りで掴まない半径 [px]', st.gesture.carPx, ['gesture', 'carPx'], 'carPx', 1)}
                {SL('引き直しの取り消し距離 [px](経路に戻して離すと取り消し)', st.gesture.undoPx ?? 30, ['gesture', 'undoPx'], 'hitPx', 1)}
                {SL('事物を囲んで経由地に: 輪が閉じたとみなす距離 [px](0=使わない)', st.gesture.lassoPx ?? 40, ['gesture', 'lassoPx'], 'hitPx', 1)}
                <label className="row"><span>事物の無い場所を囲んだら、中心に最も近い道路上の点を経由地に</span>
                  <input type="checkbox" checked={!!st.gesture.lassoRoad} onChange={(e) => set(['gesture', 'lassoRoad'], e.target.checked)} /></label>
                {SL('端での自動スクロール 範囲 [px](0=しない)', st.gesture.edgePx ?? 48, ['gesture', 'edgePx'], 'edgePx', 1)}
                {SL('端での自動スクロール 速さ [px/フレーム]', st.gesture.edgeSpeed ?? 12, ['gesture', 'edgeSpeed'], 'edgeSpeed', 1)}
                <h4>事前取得した地図</h4>
                <label className="row"><span>地図ファイル</span>
                  <select value={p.prepared?.name || ''} onChange={(e) => { const m = p.maps.find((x) => x.name === e.target.value); p.loadMap(m || null); }}>
                    <option value="">(選択してください)</option>
                    {p.maps.map((m) => <option key={m.kind + m.name} value={m.name}>{m.kind === 'osm' ? `${m.name}.osm (${(m.size / 1e6).toFixed(1)}MB)` : `${m.name} (${m.ways}道路/${m.pois}事物)`}</option>)}
                  </select></label>
                <label className="row"><span>.osmファイルを取り込む</span>
                  <input type="file" accept=".osm,.xml,text/xml" disabled={p.building}
                    onChange={(e) => { p.importOsm(e.target.files[0]); e.target.value = ''; }} /></label>
                {!p.maps.length && <p className="muted">sample/maps/ に .osm ファイルを置いてページを再読込すると、ここに出ます。</p>}
                {p.prepared && <p className="muted">読み込み済み。この範囲内なら「グラフ計算」は通信なしで即時です。</p>}
                <h4>グラフ化範囲(手動指定)</h4>
                <div className="btns">
                  {modeBtn('box', '地図を2点タップで指定')}
                  <button onClick={p.useView}>表示中の範囲を使う</button>
                  <button onClick={p.clearArea} disabled={!p.area}>範囲クリア</button>
                </div>
                <div className="btns">
                  <button className="on" disabled={!p.area || p.building} onClick={p.buildArea}>{p.building ? '計算中…' : 'グラフ計算(取得+構築)'}</button>
                </div>
                {p.area && <p className="muted">範囲: 約{((p.area[2] - p.area[0]) * 110.54).toFixed(1)}km × {((p.area[3] - p.area[1]) * 111.32 * Math.cos(p.area[0] * Math.PI / 180)).toFixed(1)}km</p>}
                <label className="row"><span>経路から自動で範囲決定</span>
                  <input type="checkbox" checked={st.graph.auto} onChange={(e) => set(['graph', 'auto'], e.target.checked)} /></label>
                {st.graph.auto && SL('自動時の余白 [km]', st.graph.marginKm, ['graph', 'marginKm'], 'marginKm', 0.1)}
                <label className="row"><span>道路の種類</span>
                  <select value={st.graph.level} onChange={(e) => set(['graph', 'level'], e.target.value)}>
                    <option value="major">幹線のみ(tertiary以上)</option>
                    <option value="noservice">生活道路まで(標準)</option>
                    <option value="all">全て(私道/サービス道路含む)</option>
                  </select></label>
                {p.gs && <p className="muted">ノード数 {p.gs.graph.n.toLocaleString()} / {p.gs.fetchMs != null ? `取得 ${Math.round(p.gs.fetchMs)}ms / ` : ''}構築 {Math.round(p.gs.buildMs)}ms{p.range?.ms != null ? ` / 範囲計算 ${Math.round(p.range.ms)}ms` : ''}</p>}
                <h4>道路</h4>
                <Col label="経路S 色" value={st.road.routeColor} onChange={(v) => set(['road', 'routeColor'], v)} />
                {SL('経路S 太さ', st.road.routeWidth, ['road', 'routeWidth'], 'routeWidth', 0.5)}
                <Col label="最短経路 色" value={st.road.shortColor} onChange={(v) => set(['road', 'shortColor'], v)} />
                {SL('最短経路 太さ', st.road.shortWidth, ['road', 'shortWidth'], 'routeWidth', 0.5)}
                <Col label="範囲R内 色" value={st.road.inColor} onChange={(v) => set(['road', 'inColor'], v)} />
                {SL('範囲R内 太さ', st.road.inWidth, ['road', 'inWidth'], 'roadWidth', 0.1)}
                <Col label="範囲R外 色" value={st.road.outColor} onChange={(v) => set(['road', 'outColor'], v)} />
                {SL('範囲R外 太さ', st.road.outWidth, ['road', 'outWidth'], 'roadWidth', 0.1)}
                <h4>地図</h4>
                <Col label="背景色" value={st.map.bg} onChange={(v) => set(['map', 'bg'], v)} />
                <label className="row"><span>ナビ中は進行方向を上にする</span>
                  <input type="checkbox" checked={st.map.headingUp} onChange={(e) => set(['map', 'headingUp'], e.target.checked)} /></label>
                <label className="row"><span>地図を表示</span>
                  <input type="checkbox" checked={st.map.tiles} onChange={(e) => set(['map', 'tiles'], e.target.checked)} /></label>
                {st.map.tiles && (
                  <div className="sub">
                    <label className="row"><span>地図の種類</span>
                      <select value={st.map.tileKind} onChange={(e) => set(['map', 'tileKind'], e.target.value)}>
                        <option value="osm">OSM(現代の地図)</option>
                        <option value="edo">江戸切絵図(尾張屋版)</option>
                      </select></label>
                    {st.map.tileKind === 'edo'
                      ? SL('不透明度', st.map.oldmapOpacity, ['map', 'oldmapOpacity'], 'oldmapOpacity', 0.05)
                      : SL('不透明度', st.map.tileOpacity, ['map', 'tileOpacity'], 'tileOpacity', 0.05)}
                    {st.map.tileKind === 'edo' && <p className="muted">幕末の江戸切絵図{EDO_MAPS.length}枚を、現代の地図に位置合わせして重ねます(東京都心のみ。古地図の歪みが大きい所はずれます)。出典: <a href="https://codh.rois.ac.jp/edo-maps/" target="_blank" rel="noreferrer">江戸マップ</a>(CODH, CC BY-SA 4.0)/ 国立国会図書館デジタルコレクション / 日本版Map Warper</p>}
                  </div>
                )}
                <label className="row"><span>建物を表示(読み込んだOSMにある場合)</span>
                  <input type="checkbox" checked={st.map.buildings} onChange={(e) => set(['map', 'buildings'], e.target.checked)} /></label>
                {st.map.buildings && <div className="sub"><Col label="建物の色" value={st.map.buildingColor} onChange={(v) => set(['map', 'buildingColor'], v)} /></div>}
                {st.map.buildings && <p className="muted">{p.prepared?.buildings?.length ? `建物 ${p.prepared.buildings.length.toLocaleString()} 棟(ズーム14以上で表示)` : '今の地図データには建物がありません(.osm ファイルを読み込むと表示されます)'}</p>}
                <h4>表示する事物</h4>
                {SL('範囲外は輝度を下げる [%]', st.poiDim, ['poiDim'], 'poiDim', 1)}
                <label className="row"><span>範囲R内の事物名を表示</span>
                  <input type="checkbox" checked={st.poiLabel.show} onChange={(e) => set(['poiLabel', 'show'], e.target.checked)} /></label>
                {st.poiLabel.show && SL('名前の文字サイズ[px]', st.poiLabel.size, ['poiLabel', 'size'], 'labelSize', 1)}
                {st.poiLabel.show && <Col label="名前の色" value={st.poiLabel.color} onChange={(v) => set(['poiLabel', 'color'], v)} />}
                <p className="muted">色は種類ごとに範囲内のみ指定し、範囲外は上の%だけ暗くなります。大きさ・ブラーは全種類共通です。</p>
                <h4>plotの大きさ・ブラー(全種類共通)</h4>
                {SL('範囲内 サイズ[px]', st.poiStyle.in.size, ['poiStyle', 'in', 'size'], 'poiSize', 1)}
                {SL('範囲内 ブラー(背面の半径)[px]', st.poiStyle.in.blur, ['poiStyle', 'in', 'blur'], 'poiBlur', 1)}
                {SL('範囲外 サイズ[px]', st.poiStyle.out.size, ['poiStyle', 'out', 'size'], 'poiSize', 1)}
                {SL('範囲外 ブラー(背面の半径)[px]', st.poiStyle.out.blur, ['poiStyle', 'out', 'blur'], 'poiBlur', 1)}
                <h4>種類ごとの色</h4>
                {POI_TYPES.map((t) => {
                  const c = st.poi[t.key];
                  return (
                    <details key={t.key} open={c.enabled}>
                      <summary>
                        <input type="checkbox" checked={c.enabled} onChange={(e) => set(['poi', t.key, 'enabled'], e.target.checked)} /> {t.label}
                      </summary>
                      <Col label="色(範囲内)" value={c.color} onChange={(v) => set(['poi', t.key, 'color'], v)} />
                      {(() => {
                        const list = p.poiAll?.[t.key] || [];
                        if (!list.length) return <p className="muted">現在の地図にこの種類の事物はありません(地図の読み込み/グラフ計算後に一覧が出ます)</p>;
                        const nh = list.filter((x) => st.poiHidden[poiKey(t.key, x)]).length;
                        return (
                          <details>
                            <summary>個別の表示(全{list.length}件 / 非表示{nh}件)</summary>
                            <PoiList k={t.key} list={list} hidden={st.poiHidden} setHidden={p.setHidden} panTo={p.panTo} />
                          </details>
                        );
                      })()}
                    </details>
                  );
                })}
                <div className="btns"><button onClick={() => setSettings(DEFAULTS)}>設定を初期化</button></div>
              </>
            )}
            {tab === 'sim' && (
              <>
                <h4>仮想走行</h4>
                <p className="muted">現在地から経路Sに沿って車両を動かし、位置に応じて範囲Rを再計算します。</p>
                {SL(`速度 ×${st.sim.mult}(実速度比)`, st.sim.mult, ['sim', 'mult'], 'simMult', 0.1)}
                <div className="btns">{[0.5, 1, 2, 5, 10].map((m) => <button key={m} className={st.sim.mult === m ? 'on' : ''} onClick={() => set(['sim', 'mult'], m)}>×{m}</button>)}</div>
                <div className="btns">
                  <button disabled={!p.route} onClick={() => p.setRunning(!p.running)}>{p.running ? '一時停止' : '開始 / 再開'}</button>
                  <button disabled={!p.route} onClick={p.resetSim}>最初に戻す</button>
                </div>
                {p.route && <p>進行: {fmtD(p.progress)} / {fmtD(p.route.distance)}</p>}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
