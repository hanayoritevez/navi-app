import { useEffect, useState } from 'react';

import { POI_TYPES } from './poitypes.js';
export { POI_TYPES };

export const DEFAULTS = {
  p1: 500, // B = 経路S上 現在地からP1[m]先
  p2: 300, // 許容追加時間[s]
  // algo: 'osrm' | 'keepLeft'(対向車線をまたがない: 2車線以上の道路で交差点以外の右折をしない)
  // 以下 keepLeft 時: uturn: Uターン1回の追加時間[s]。リンク1→リンク2→リンク3 で、リンク2が uturnLink[m] 以下かつ
  // リンク1→リンク3 の向きの差が uturnAngMin~uturnAngMax[度] の場合もUターンとみなす
  routing: { algo: 'osrm', uturn: 30, uturnLink: 50, uturnAngMin: 150, uturnAngMax: 210 },
  road: { routeColor: '#2f7bff', routeWidth: 5, shortColor: '#22d3ee', shortWidth: 3, inColor: '#ffffff', inWidth: 2, outColor: '#808080', outWidth: 1.5 },
  map: { bg: '#000000', tiles: false, tileOpacity: 0.35, headingUp: true, showB: true, buildings: true, buildingColor: '#2b2b31', tileKind: 'osm', oldmapOpacity: 0.6 },
  // showB: 開発用のB点を表示するか / tiles: 地図を表示 / tileKind: 地図の種類 'osm' | 'edo'(江戸切絵図) / buildings: 読み込んだOSMの建物を描く
  voice: { wake: 'ナビ,ねえナビ', intervalSec: 20 }, // 常時モード: 呼びかけ語(カンマ区切り) / AIへ送る間隔[秒]
  sv: { width: 280, feather: 24 }, // ストリートビューの窓: 幅[px] / 輪郭をぼかす幅[px]
  poi: Object.fromEntries(POI_TYPES.map((t) => [t.key, {
    enabled: t.key === 'convenience' || t.key === 'fuel',
    color: t.color, // 種類ごとは色(範囲内)のみ
  }])),
  // 大きさ・ブラーは全種類共通。範囲内/範囲外を個別に設定
  poiStyle: { in: { size: 12, blur: 8 }, out: { size: 6, blur: 4 } },
  poiLabel: { show: true, size: 12, color: '#ffffff' }, // 範囲R内の事物の名前表示
  poiDim: 60, // 範囲外の事物は、範囲内の色から輝度をこの%だけ下げる
  poiHidden: {}, // 1件ずつ非表示にした事物 { [poiKey]: 1 }(未設定は表示)
  graph: { auto: false, marginKm: 2, level: 'noservice' }, // グラフ化範囲: 経路からの余白[km] / 道路種別
  sim: { mult: 2 }, // 実速度に対する倍率
  // 経路の操作: なぞり(ストリートビュー) / 引き直し(経由地追加) の判定
  gesture: {
    hitTouch: 44, hitMouse: 24, // 経路を掴める距離[px]
    longMs: 500, // 動かさずこの時間[ms]押すと引き直し(0=長押し無効)
    movePx: 12, // 向き判定までに動かす距離[px](マウスはこの半分)
    sideDeg: 60, // 経路の向きに対しこの角度[°]を超えて動かしたら引き直し
    pullEdit: true, // 横に引いて引き直しを使う(false=長押しのみ)
    traceKeep: 80, // なぞり中に経路から外れても追従する距離[px]
    carPx: 48, // 追従中、自車の周りで経路を掴まない半径[px]
    undoPx: 30, // 引き直し中に経路からこの距離[px]以内へ戻して離すと取り消し
    edgePx: 48, // 操作中、画面の端からこの距離[px]以内に指が来たら地図を自動スクロール(0=しない)
    edgeSpeed: 12, // 自動スクロールの最大速さ[px/フレーム]
    lassoPx: 40, // 引き直し中、指の軌跡がこの距離[px]以内まで戻ったら輪が閉じたとみなし、中の事物を経由地にする(0=使わない)
    lassoRoad: false, // 事物の無い場所を囲んだとき、輪の中心に最も近い道路上の点を経由地にする
  },
  // スライダーの [下限, 上限] (開発設定で変更可)
  limits: {
    p1: [0, 3000], p2: [0, 1800], uturn: [0, 300], uturnLink: [0, 200], uturnAng: [90, 270], marginKm: [0.3, 10], routeWidth: [1, 20], roadWidth: [0.5, 10],
    tileOpacity: [0, 1], poiSize: [0, 40], poiBlur: [0, 40], poiDim: [0, 100], labelSize: [6, 30], simMult: [0.1, 20],
    hitPx: [0, 100], longMs: [0, 2000], movePx: [3, 40], sideDeg: [10, 89], keepPx: [20, 200], carPx: [0, 150], edgePx: [0, 150], edgeSpeed: [1, 40],
    svWidth: [160, 600], svFeather: [0, 80], voiceInterval: [5, 120], oldmapOpacity: [0, 1],
  },
};

function merge(base, over) {
  if (typeof base !== 'object' || base === null) return over ?? base;
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const k of Object.keys(base)) if (over && k in over) out[k] = merge(base[k], over[k]);
  return out;
}

export function useSettings() {
  const [s, setS] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('navi-settings') || '{}');
      return { ...merge(DEFAULTS, saved), poiHidden: saved.poiHidden || {} }; // poiHidden はキーが可変なので merge せずそのまま
    } catch { return DEFAULTS; }
  });
  useEffect(() => { try { localStorage.setItem('navi-settings', JSON.stringify(s)); } catch { /* noop */ } }, [s]);
  return [s, setS];
}

// パス指定の不変更新: set(['road','inColor'], '#fff')
export function setPath(obj, path, value) {
  if (!path.length) return value;
  const [h, ...rest] = path;
  return { ...obj, [h]: setPath(obj[h], rest, value) };
}

// '#rrggbb' の輝度を pct% 下げる
export function dimColor(hex, pct) {
  const k = 1 - Math.min(Math.max(pct, 0), 100) / 100;
  const h = (i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0');
  return '#' + h(1) + h(3) + h(5);
}
