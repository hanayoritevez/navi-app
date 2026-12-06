// 常時モード: 聞き続けて、呼びかけ語で始まる発話を一定時間ごとにまとめて AI へ送る。
// パネルを閉じても止まらないよう App で使う
import { useEffect, useRef, useState } from 'react';
import { startRecognizer, extractCommand } from './speech.js';

const ARM_MS = 6000; // 呼びかけ語だけ言ったあと、次の発話を命令として待つ時間

export function useVoiceLoop({ settings, askAssistant, aiBusy, apiKey }) {
  const [live, setLive] = useState(false);
  const [heard, setHeard] = useState(''); // 最後に聞こえた文(途中結果を含む)
  const [queue, setQueue] = useState([]); // 送信待ちの命令
  const [left, setLeft] = useState(0); // 次の送信までの秒数
  const [error, setError] = useState('');
  const [armed, setArmed] = useState(false); // 呼びかけ語を聞いて、次の発話を待っている
  const stopRef = useRef(null), wakeRef = useRef(null), queueRef = useRef([]), armRef = useRef(0);
  const ctx = useRef({});
  ctx.current = { settings, askAssistant, aiBusy, apiKey };

  const push = (q) => { queueRef.current = q; setQueue(q); };

  const onFinal = (t) => {
    setHeard(t);
    let cmd = extractCommand(t, ctx.current.settings.voice.wake);
    if (cmd === null && Date.now() < armRef.current) cmd = t.trim(); // 呼びかけ語の直後の発話
    if (cmd === null) return;
    try { navigator.vibrate?.(20); } catch { /* noop */ }
    if (!cmd) { armRef.current = Date.now() + ARM_MS; setArmed(true); return; }
    armRef.current = 0; setArmed(false);
    push([...queueRef.current, cmd]);
  };

  const stop = () => {
    stopRef.current?.(); stopRef.current = null;
    try { wakeRef.current?.release(); } catch { /* noop */ }
    wakeRef.current = null;
    push([]); setLive(false); setArmed(false); armRef.current = 0;
  };

  const start = async () => {
    setError(''); setHeard('');
    try {
      stopRef.current = startRecognizer({
        continuous: true,
        onInterim: (t) => { if (t) setHeard(t); },
        onFinal,
        onError: (m) => { setError(m); stop(); },
      });
    } catch (e) { setError(e.message); return; }
    setLive(true);
    // 運転中に画面が消えて聞き取りが止まらないようにする
    try { wakeRef.current = await navigator.wakeLock?.request('screen'); } catch { /* 非対応でも続ける */ }
  };

  // 一定時間ごとに、たまった命令をまとめて送る
  useEffect(() => {
    if (!live) return;
    const sec = () => Math.max(1, ctx.current.settings.voice.intervalSec || 20) * 1000;
    let next = Date.now() + sec();
    const id = setInterval(() => {
      const now = Date.now(), c = ctx.current;
      if (armRef.current && now > armRef.current) { armRef.current = 0; setArmed(false); }
      if (now >= next) {
        next = now + sec();
        const q = queueRef.current;
        if (q.length && !c.aiBusy && c.apiKey) { push([]); c.askAssistant(q.join('。')); }
      }
      setLeft(Math.max(0, Math.ceil((next - now) / 1000)));
    }, 500);
    return () => clearInterval(id);
  }, [live]);

  useEffect(() => () => stopRef.current?.(), []);

  return { live, start, stop, heard, queue, left, error, armed };
}
