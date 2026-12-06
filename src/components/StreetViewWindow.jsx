import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { findImage } from '../lib/mapillary.js';

const GAP = 48, MARGIN = 8; // 指との間隔 / 画面端との余白[px]
const SETTLE_MS = 300; // 指がこの時間止まったら高画質のビューアへ切り替える

// 経路を操作している地点の道路写真(Mapillary)を、指の近くに表示する小窓。操作していない間は隠す(show=false)
// 速くするため: 経路ができた時点でビューアを作っておき、なぞっている間はサムネイルを即表示、止まったらビューアを動かす
const StreetViewWindow = forwardRef(function StreetViewWindow({ token, target, show, finger, opt }, ref) {
  const boxRef = useRef(null);
  const elRef = useRef(null);
  const viewerRef = useRef(null);
  const mlyRef = useRef(null);
  const tokenRef = useRef('');
  const [msg, setMsg] = useState('');
  const [thumb, setThumb] = useState('');
  const optRef = useRef(opt);
  optRef.current = opt;

  // 窓の大きさと位置: 指の上(上が足りなければ下)、画面内に収める
  const size = () => {
    const w = Math.round(Math.min(optRef.current?.width || 280, window.innerWidth * 0.7));
    return [w, Math.round(w * 0.7)];
  };
  const place = (pt) => {
    const el = boxRef.current;
    if (!el || !pt) return;
    const [w, h] = size(), vw = window.innerWidth, vh = window.innerHeight;
    let y = pt.y - GAP - h;
    if (y < MARGIN) y = pt.y + GAP;
    y = Math.min(Math.max(y, MARGIN), vh - h - MARGIN);
    const x = Math.min(Math.max(pt.x - w / 2, MARGIN), vw - w - MARGIN);
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  };
  useImperativeHandle(ref, () => ({ place }), []); // eslint-disable-line
  useEffect(() => { if (show) place(finger?.current); }, [show]); // eslint-disable-line

  // ビューアの用意(画像なしで先に作っておく)
  const pendingRef = useRef(null);
  const ensureViewer = () => {
    if (viewerRef.current && tokenRef.current === token) return Promise.resolve(viewerRef.current);
    if (!pendingRef.current) pendingRef.current = createViewer().finally(() => { pendingRef.current = null; });
    return pendingRef.current;
  };
  const createViewer = async () => {
    if (!mlyRef.current) {
      try {
        mlyRef.current = await import('mapillary-js');
        await import('mapillary-js/dist/mapillary.css');
      } catch { throw new Error('ストリートビューの表示部品を読み込めません(npm install を実行してください)'); }
    }
    const mly = mlyRef.current;
    viewerRef.current?.remove();
    viewerRef.current = new mly.Viewer({
      accessToken: token, container: elRef.current,
      transitionMode: mly.TransitionMode.Instantaneous, // アニメーションせず即座に切り替え
      component: { cover: false, sequence: false, bearing: false, zoom: false, direction: false, attribution: true },
    });
    tokenRef.current = token;
    return viewerRef.current;
  };
  useEffect(() => { if (token) ensureViewer().catch(() => { /* 表示時にもう一度試す */ }); }, [token]); // eslint-disable-line
  useEffect(() => () => { viewerRef.current?.remove(); viewerRef.current = null; }, []);

  useEffect(() => {
    if (!token) { setMsg('開発設定でMapillaryトークンを入力してください'); return; }
    if (!target) { setMsg('経路Sをなぞってください'); return; }
    const ac = new AbortController();
    let timer = 0;
    (async () => {
      try {
        const im = await findImage(token, target.lat, target.lon, target.heading, ac.signal);
        if (ac.signal.aborted) return;
        if (!im) { setThumb(''); setMsg('この付近に画像がありません'); return; }
        setMsg('');
        if (im.thumb) setThumb(im.thumb); // まずサムネイルを即表示
        else if (!viewerRef.current) setMsg('読み込み中…');
        // 指が止まったらビューアをその画像へ
        timer = setTimeout(async () => {
          try {
            const v = await ensureViewer();
            if (ac.signal.aborted) return;
            await v.moveTo(im.id);
            if (!ac.signal.aborted) { setThumb(''); setMsg(''); }
          } catch (e) {
            if (ac.signal.aborted || /abort|cancel/i.test(`${e.name} ${e.message}`)) return;
            setMsg(e.message || '画像を取得できません');
          }
        }, SETTLE_MS);
      } catch (e) {
        // 次の地点へ移ったことによる取り消しは無視
        if (ac.signal.aborted || e.name === 'AbortError' || /cancel/i.test(e.name || '') || /abort|cancel/i.test(e.message || '')) return;
        setMsg(e.message || '画像を取得できません');
      }
    })();
    return () => { ac.abort(); clearTimeout(timer); };
  }, [token, target?.lat, target?.lon, target?.heading]); // eslint-disable-line

  const [w, h] = size();
  return (
    <div ref={boxRef} className={'svwin' + (show ? '' : ' hide')} style={{ width: w, height: h, '--feather': `${opt?.feather ?? 24}px` }}>
      <div ref={elRef} className="svview" />
      {thumb && <img className="svthumb" src={thumb} alt="" />}
      {msg && <div className="svmsg">{msg}</div>}
    </div>
  );
});

export default StreetViewWindow;
