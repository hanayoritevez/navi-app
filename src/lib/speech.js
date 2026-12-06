// ブラウザの音声認識(Web Speech API)の薄いラッパ。Chrome / Edge / Safari で使える(Firefox は非対応)
const SR = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

export const speechSupported = () => !!SR;

/**
 * 聞き取りを開始し、停止用の関数を返す。
 * continuous: true なら停止するまで聞き続ける(ブラウザが無音などで止めても自動で再開)
 */
export function startRecognizer({ continuous = false, onInterim, onFinal, onError, onEnd }) {
  if (!SR) throw new Error('このブラウザは音声入力に対応していません(Chrome / Edge / Safari を使ってください)');
  let stopped = false, rec = null, fails = 0;
  const begin = () => {
    rec = new SR();
    rec.lang = 'ja-JP';
    rec.interimResults = true;
    rec.continuous = continuous;
    rec.onresult = (e) => {
      fails = 0;
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i], t = r[0].transcript;
        if (r.isFinal) onFinal?.(t.trim()); else interim += t;
      }
      onInterim?.(interim);
    };
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return; // 無音は再開で続ける
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { stopped = true; onError?.('マイクの使用が許可されていません(ブラウザの設定で許可し、HTTPSで開いてください)'); return; }
      fails++;
      if (fails > 3) { stopped = true; onError?.(`音声認識エラー: ${e.error}`); }
    };
    rec.onend = () => {
      onInterim?.('');
      if (continuous && !stopped) { try { begin(); } catch { stopped = true; onEnd?.(); } return; }
      onEnd?.();
    };
    rec.start();
  };
  begin();
  return () => { stopped = true; try { rec?.stop(); } catch { /* noop */ } };
}

// 句読点・空白・記号を除いて比べる
const norm = (s) => s.replace(/[\s、。,.!?！？「」・]/g, '');
// 呼びかけ語で始まるが呼びかけではない言葉
const NOT_WAKE = /^(ナビゲ|navig)/;

/**
 * 呼びかけ語で始まる発話なら、呼びかけ語を除いた命令を返す。
 * 呼びかけ語だけなら ''(次の発話を命令として待つ)、呼びかけ語で始まらなければ null。
 * wakeWords: 'ナビ,ねえナビ' のようなカンマ区切り
 */
export function extractCommand(text, wakeWords) {
  // ひらがな/カタカナ・英字の大小を区別せずに比べる(「なび」「ナビ」「NAVI」)
  const fold = (s) => s.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60)).toLowerCase();
  const words = String(wakeWords || '').split(/[,、]/).map((w) => fold(norm(w.trim()))).filter(Boolean).sort((a, b) => b.length - a.length);
  if (!words.length) return text.trim() || null; // 呼びかけ語なし = すべて命令
  const t = norm(text), ft = fold(t); // fold は文字数を変えないので、同じ位置で切り出せる
  if (NOT_WAKE.test(ft)) return null;
  for (const w of words) {
    if (ft.startsWith(w)) return t.slice(w.length);
  }
  return null;
}
