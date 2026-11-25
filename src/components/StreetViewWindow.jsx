import { useEffect, useRef, useState } from 'react';
import { findImage } from '../lib/mapillary.js';

// 経路をなぞった地点の道路写真(Mapillary)を表示する小窓
export default function StreetViewWindow({ token, target, onClose }) {
  const elRef = useRef(null);
  const viewerRef = useRef(null);
  const [msg, setMsg] = useState('');

  useEffect(() => () => { viewerRef.current?.remove(); viewerRef.current = null; }, []);

  useEffect(() => {
    if (!token) { setMsg('開発設定でMapillaryトークンを入力してください'); return; }
    if (!target) { setMsg('経路Sをなぞってください'); return; }
    const ac = new AbortController();
    (async () => {
      try {
        const im = await findImage(token, target.lat, target.lon, target.heading, ac.signal);
        if (ac.signal.aborted) return;
        if (!im) { setMsg('この付近に画像がありません'); return; }
        const mly = await import('mapillary-js');
        await import('mapillary-js/dist/mapillary.css');
        if (ac.signal.aborted) return;
        if (!viewerRef.current) {
          viewerRef.current = new mly.Viewer({ accessToken: token, container: elRef.current, imageId: im.id, component: { cover: false } });
        } else await viewerRef.current.moveTo(im.id);
        setMsg('');
      } catch (e) {
        if (!ac.signal.aborted && e.name !== 'AbortError') setMsg(e.message || '画像を取得できません');
      }
    })();
    return () => ac.abort();
  }, [token, target?.lat, target?.lon, target?.heading]); // eslint-disable-line

  return (
    <div className="svwin">
      <div ref={elRef} className="svview" />
      {msg && <div className="svmsg">{msg}</div>}
      <button className="svx" aria-label="閉じる" onClick={onClose}>✕</button>
    </div>
  );
}
