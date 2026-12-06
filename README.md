# Detour Navi

React + Leaflet(OSM) + OSRM(経路) + Overpass(道路/事物)。サーバ不要の静的Webアプリ。

    npm install
    npm run dev      # http://<PCのIP>:5173 (同一Wi-Fiのスマホから開ける)
    npm run build    # dist/ を静的ホスティングに置けばスマホ公開できる

## スマホからのアクセス
1. 開発中: `npm run dev` (--host 済み) → スマホで `http://PCのLAN-IP:5173`
2. 公開: `npm run build` の dist/ を Cloudflare Pages / Netlify / GitHub Pages に置く(HTTPS)
3. GPS(現在地取得)は HTTPS でのみ動作 → 2、または `tailscale serve` / `cloudflared tunnel` を使う

## AIアシスタント
- 開発設定に自分の Anthropic APIキーを入れて使う(Max/Team プランは毎月のAPIクレジットで使える。手順はアプリ内に表示)。
- 動作のルールは `src/ai-rules.md` に日本語で書く(「こう言われたら → こう変える」)。端末ごとに試すルールは開発設定の「AIへの追加ルール」へ(こちらが優先)。
- 入力方法: 文字 / 音声(話してから送信) / 常時(「ナビ、〜」と呼びかけた発話を一定間隔でまとめて送信。パネルを閉じても聞き続ける)。
- 音声入力は Chrome / Edge / Safari のみ。マイクは HTTPS か localhost でしか使えない(LAN の http 開発版では不可)。
- Android では音声認識中に他アプリの音楽が一時停止・小さくなる場合がある(実機で要確認)。

## 地図の表示
- 読み込んだ .osm に建物(`building` を持つ閉じた way)があれば描く。multipolygon の建物は対象外。ズーム14以上で表示。
- 開発設定の「地図を表示」で、背景の地図を OSM / 江戸切絵図(尾張屋版29枚、東京都心)から選べる。タイルは日本版Map Warper(`https://mapwarper.h-gis.jp/maps/tile/{ID}/{z}/{x}/{y}.png`)、一覧は `src/lib/edomaps.js`。
  出典: [江戸マップ](https://codh.rois.ac.jp/edo-maps/)(CODH, CC BY-SA 4.0)/ 原資料: 国立国会図書館デジタルコレクション / 位置合わせ: 日本版Map Warper
- 「進行方向が上」のときは、OSMタイル・古地図も道路と同じ角度で回る。
