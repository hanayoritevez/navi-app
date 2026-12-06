// ナビ画面のプロンプトを Claude に解釈させ、開発設定(P1/Uターン/探索方法/事物の表示)を調整する
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import * as z from 'zod/v4';
import { POI_TYPES, poiKey } from './poitypes.js';
// AIの動作ルール(方針)。src/ai-rules.md を文章で編集して振る舞いを決める
import DEFAULT_RULES from '../ai-rules.md?raw';
export { DEFAULT_RULES };

const KEY_STORE = 'navi-anthropic-key'; // 「設定を初期化」で消えないよう設定とは別に保存
const MODEL_STORE = 'navi-anthropic-model';

export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5(高精度)' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5(標準)' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5(速い・安い)' },
];
const DEFAULT_MODEL = MODELS[0].id;

// APIキーの取得手順(Max/Team プランには毎月のAPIクレジットが含まれる)
export const KEY_LINKS = {
  credits: 'https://claude.ai/settings/billing',
  creditsDoc: 'https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers',
  keys: 'https://platform.claude.com/settings/keys',
  billing: 'https://platform.claude.com/spending/billing',
};

export function loadModel() {
  try { const m = localStorage.getItem(MODEL_STORE); return MODELS.some((x) => x.id === m) ? m : DEFAULT_MODEL; } catch { return DEFAULT_MODEL; }
}
export function saveModel(m) {
  try { localStorage.setItem(MODEL_STORE, m); } catch { /* noop */ }
}

export function loadApiKey() {
  try { return localStorage.getItem(KEY_STORE) || ''; } catch { return ''; }
}
export function saveApiKey(k) {
  try { if (k) localStorage.setItem(KEY_STORE, k); else localStorage.removeItem(KEY_STORE); } catch { /* noop */ }
}

const ALGO_LABEL = { osrm: '標準(OSRM)', keepLeft: '対向車線をまたがない' };
const typeEnum = z.enum(POI_TYPES.map((t) => t.key));

const Schema = z.object({
  reply: z.string().describe('ユーザーへの日本語の短い返答(1〜2文)'),
  p1: z.number().nullable().describe('Bまでの距離[m]。変えない場合は null'),
  uturn: z.number().nullable().describe('Uターンのペナルティ[秒]。変えない場合は null'),
  algo: z.enum(['osrm', 'keepLeft']).nullable().describe('探索方法。変えない場合は null'),
  types: z.array(z.object({ key: typeEnum, enabled: z.boolean() })).describe('表示のON/OFFを変える種類だけ'),
  filters: z.array(z.object({
    key: typeEnum,
    mode: z.enum(['all', 'only']).describe('only: show の番号の候補だけ表示 / all: その種類を全件表示'),
    show: z.array(z.number().int()).describe('mode=only のとき表示する候補グループの番号'),
  })).describe('種類の中で個別に表示を絞る/解除する場合だけ'),
});

const SYSTEM = `あなたはカーナビアプリのアシスタントです。運転者の発話を解釈し、地図に表示する候補(事物)と探索の設定を調整します。

# アプリの仕組み
- 範囲R: 現在地A → 経路上の点B → 事物C → 目的地D の所要時間が T+P2 以内になる事物を「範囲R内」として強調表示する(T は A→D の所要時間、P2 は許容追加時間)。
- p1: Bまでの距離[m](0〜3000)。B は経路上で現在地から p1 先の点。小さいほど直近の候補、大きいほど少し先の候補が範囲Rに入る。
- algo(探索方法):
  - osrm: 標準。道路の右側の事物にも対向車線をまたいで寄れる扱い。
  - keepLeft: 対向車線をまたがない。2車線以上の道路では交差点以外で右折しないため、進行方向の左側の事物には直接寄れ、右側の事物は回り込みが必要になる。
- uturn: Uターン1回あたりのペナルティ[秒](0〜300)。algo=keepLeft のときだけ効く。大きいほど、回り込み・引き返しが必要な事物が範囲Rから外れ、「道沿い(左側)でそのまま寄れる」候補だけが残る。
- 事物の種類(types の key): ${POI_TYPES.map((t) => `${t.key}=${t.label}`).join(', ')}
- filters: 種類の中で候補を個別に絞る。下の「事物カタログ」の番号で選ぶ。

${DEFAULT_RULES}`;

// 開発設定の「AIへの追加ルール」(端末ごと。「設定を初期化」では消えない)
const RULES_STORE = 'navi-ai-rules';
export function loadRules() {
  try { return localStorage.getItem(RULES_STORE) || ''; } catch { return ''; }
}
export function saveRules(r) {
  try { if (r.trim()) localStorage.setItem(RULES_STORE, r); else localStorage.removeItem(RULES_STORE); } catch { /* noop */ }
}
const extraRules = (r) => `# 追加ルール(上の方針より優先する)\n${r.trim()}`;

// 現在の地図の事物を「名前+cuisine」でまとめて番号を振る。groups[key][i] = { label, keys: [poiKey...] }
export function buildCatalog(poiData) {
  const groups = {};
  const lines = [];
  let total = 0;
  for (const t of POI_TYPES) {
    const list = poiData?.[t.key] || [];
    if (!list.length) continue;
    const m = new Map();
    for (const p of list) {
      const id = `${p.name || ''}\u0000${p.cuisine || ''}`;
      if (!m.has(id)) m.set(id, { name: p.name, cuisine: p.cuisine, keys: [] });
      m.get(id).keys.push(poiKey(t.key, p));
    }
    const g = [...m.values()];
    groups[t.key] = g;
    total += g.length;
    lines.push(`## ${t.label}(${t.key}) 全${list.length}件`);
    g.forEach((x, i) => lines.push(`[${i}] ${x.name || '(名前なし)'}${x.cuisine ? ` cuisine=${x.cuisine}` : ''}${x.keys.length > 1 ? ` ×${x.keys.length}` : ''}`));
  }
  const text = lines.length ? `# 事物カタログ(現在の地図)\n${lines.join('\n')}` : '# 事物カタログ(現在の地図)\n(まだ地図の事物が読み込まれていません。filters は使えません)';
  return { groups, text, total };
}

function describeSettings(s) {
  const r = s.routing;
  const on = POI_TYPES.filter((t) => s.poi[t.key].enabled).map((t) => t.key);
  return `# 現在の設定\n- p1: ${s.p1}\n- uturn: ${r.uturn}\n- algo: ${r.algo}\n- 表示中の種類: ${on.join(', ') || '(なし)'}`;
}

/** Claude に問い合わせて、構造化された調整案を返す */
export async function askClaude({ apiKey, model, rules }, text, settings, catalog) {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  // 変わりにくい順に並べてキャッシュを効かせる: 説明+既定ルール → 追加ルール → 地図のカタログ
  const system = [{ type: 'text', text: SYSTEM }];
  if (rules?.trim()) system.push({ type: 'text', text: extraRules(rules) });
  system[system.length - 1].cache_control = { type: 'ephemeral' };
  system.push({ type: 'text', text: catalog.text, cache_control: { type: 'ephemeral' } });
  const res = await client.beta.messages.parse({
    model: model || DEFAULT_MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: betaZodOutputFormat(Schema) },
    system,
    messages: [{ role: 'user', content: `${describeSettings(settings)}\n\n# 発話\n${text}` }],
  });
  if (res.stop_reason === 'refusal') throw new Error('この内容には応答できませんでした');
  if (res.stop_reason === 'max_tokens' || !res.parsed_output) throw new Error('応答を解釈できませんでした。言い方を変えてもう一度お試しください');
  return res.parsed_output;
}

/** APIキーと残高の確認(ごく短い応答を1回だけ受け取る) */
export async function testApiKey(apiKey, model) {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  await client.messages.create({
    model: model || DEFAULT_MODEL,
    max_tokens: 16,
    output_config: { effort: 'low' },
    messages: [{ role: 'user', content: 'OKとだけ返してください' }],
  });
}

const NO_CREDIT = 'APIクレジットの残高がありません。Max/Teamプランの方は claude.ai の「設定 → 請求」で毎月のAPIクレジットを受け取れます';

// API エラーを日本語の説明に
export function errorText(e) {
  if (e instanceof Anthropic.AuthenticationError) return 'APIキーが無効です(開発設定で確認してください)';
  if (e instanceof Anthropic.PermissionDeniedError) return 'このAPIキーでは利用できません';
  if (e instanceof Anthropic.APIError && /credit balance/i.test(e.message || '')) return NO_CREDIT;
  if (e instanceof Anthropic.NotFoundError) return 'このAPIキーでは選んだモデルを使えません(開発設定で別のモデルを選んでください)';
  if (e instanceof Anthropic.RateLimitError) return '混み合っています。少し待ってからお試しください';
  if (e instanceof Anthropic.APIConnectionError) return 'Claude API に接続できません(ネットワークを確認してください)';
  if (e instanceof Anthropic.APIError) return `Claude API エラー(${e.status ?? '-'}): ${e.message}`;
  return e?.message || String(e);
}

const clamp = (v, [lo, hi]) => Math.min(Math.max(v, lo), hi);

/** 調整案を設定に反映(純粋関数)。{ settings, changes: [文字列] } */
export function applyAssistant(s, out, catalog) {
  const changes = [];
  const n = { ...s, routing: { ...s.routing }, poi: { ...s.poi }, poiHidden: { ...s.poiHidden } };
  if (out.p1 != null && isFinite(out.p1)) {
    const v = Math.round(clamp(out.p1, s.limits.p1));
    if (v !== s.p1) { n.p1 = v; changes.push(`Bまでの距離 ${s.p1}→${v}m`); }
  }
  if (out.uturn != null && isFinite(out.uturn)) {
    const v = Math.round(clamp(out.uturn, s.limits.uturn));
    if (v !== s.routing.uturn) { n.routing.uturn = v; changes.push(`Uターンのペナルティ ${s.routing.uturn}→${v}秒`); }
  }
  if (out.algo && out.algo !== s.routing.algo) {
    n.routing.algo = out.algo;
    changes.push(`探索方法 ${ALGO_LABEL[s.routing.algo]}→${ALGO_LABEL[out.algo]}`);
  }
  const label = (k) => POI_TYPES.find((t) => t.key === k)?.label || k;
  for (const { key, enabled } of out.types || []) {
    if (!n.poi[key] || n.poi[key].enabled === enabled) continue;
    n.poi[key] = { ...n.poi[key], enabled };
    changes.push(`${label(key)}を${enabled ? '表示' : '非表示'}`);
  }
  for (const f of out.filters || []) {
    const g = catalog.groups[f.key];
    if (!g) continue;
    const show = new Set(f.mode === 'only' ? f.show.filter((i) => i >= 0 && i < g.length) : g.map((_, i) => i));
    let shown = 0, hidden = 0;
    g.forEach((grp, i) => {
      for (const k of grp.keys) {
        if (show.has(i)) { delete n.poiHidden[k]; shown++; } else { n.poiHidden[k] = 1; hidden++; }
      }
    });
    if (f.mode === 'only' && !n.poi[f.key].enabled) n.poi[f.key] = { ...n.poi[f.key], enabled: true };
    changes.push(f.mode === 'all' ? `${label(f.key)}: 全${shown}件を表示` : `${label(f.key)}: ${shown}件を表示 / ${hidden}件を非表示`);
  }
  return { settings: n, changes };
}
