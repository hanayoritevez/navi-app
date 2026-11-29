import { useEffect, useRef, useState } from 'react';
import { findImage } from '../lib/mapillary.js';

// 経路を操作している地点の道路写真(Mapillary)を表示する小窓。操作していない間は隠す(show=false)
export default function StreetViewWindow({ token, target, show }) {
  const elRef = useRef(null);
  const viewerRef = useRef(null);
  const tokenRef = useRef('');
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
        if (!viewerRef.current) setMsg('読み込み中…');
        let mly;
        try {
          mly = await import('mapillary-js');
          await import('mapillary-js/dist/mapillary.css');
        } catch { throw new Error('ストリートビューの表示部品を読み込めません(npm install を実行してください)'); }
        if (ac.signal.aborted) return;
        if (!viewerRef.current || tokenRef.current !== token) {
          viewerRef.current?.remove();
          viewerRef.current = new mly.Viewer({ accessToken: token, container: elRef.current, imageId: im.id, component: { cover: false } });
          tokenRef.current = token;
          setMsg('');
        } else {
          setMsg('');
          await viewerRef.current.moveTo(im.id);
        }
      } catch (e) {
        // 次の地点へ移ったことによる取り消しは無視
        if (ac.signal.aborted || e.name === 'AbortError' || /cancel/i.test(e.name || '') || /abort|cancel/i.test(e.message || '')) return;
        setMsg(e.message || '画像を取得できません');
      }
    })();
    return () => ac.abort();
  }, [token, target?.lat, target?.lon, target?.heading]); // eslint-disable-line

  return (
    <div className={'svwin' + (show ? '' : ' hide')}>
      <div ref={elRef} className="svview" />
      {msg && <div className="svmsg">{msg}</div>}
    </div>
  );
}
