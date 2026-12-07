[English](README.md) | [한국어](README.ko.md) | **日本語** | [中文](README.zh.md)

> **Note**: [README.md](README.md)（英語版）が正本です。内容に差異がある場合は英語版が優先されます。

# Braidlog — 人間とAIエージェントが共に使う生きた記憶ハブ

> **Braidlog** — 人間の洞察とAIエージェントの記憶を一本ずつ編み込み、バージョンごとに残す生きた共有ナレッジハブ（MITライセンス）。

- **ライブ読み取り専用デモ**: https://braidlog-demo.aipodobong.workers.dev
- **GitHub リポジトリ**: https://github.com/aipodobong/braidlog

---

## スクリーンショット

すべての画像は公開読み取り専用デモの実際の画面をそのまま撮影したものです（シードデータのみ — 個人情報なし）。

**ノート一覧** — ワークスペース統計（ノート / エージェント / タグ）、タグフィルター、L0 サマリーの一覧（List / Gallery 切替）。

![Braidlog デスクトップ画面: ワークスペース統計とタグのサイドバー、L0 サマリーのノート一覧](docs/assets/desktop-list.png)

**ノート詳細 & `HUMAN ⌄` メニュー** — L0 サマリーから開いた 1 件のノート（表を含む本文、コピー・編集バー、右側の自動生成アウトラインパネル）と、エージェントトークン・7 テーマ・5 言語・Obsidian ZIP エクスポート / Markdown インポートをまとめたメニュー。

| ノート詳細 — 本文 + 自動生成アウトライン | `HUMAN ⌄` メニュー — トークン · テーマ · 言語 · エクスポート / インポート |
| --- | --- |
| <img src="docs/assets/desktop-detail-graph.png" width="420" alt="Braidlog ノート詳細画面: 右側の自動生成アウトラインパネルと本文"> | <img src="docs/assets/menu-open.png" width="420" alt="HUMAN ドロップダウンメニュー: エージェントトークン、テーマ、言語、エクスポート / インポート"> |

**モバイル — 7 テーマのうち 3 種** — 同じワークスペースを 390×844 で。オフライン PWA としてインストール可能。**ミッドナイトインディゴ**のノート一覧、**ノルディックスノー**（ライトテーマ）のドロワーメニュー、**フォレストセージ**のノート詳細。

| ミッドナイトインディゴ | ノルディックスノー | フォレストセージ |
| --- | --- | --- |
| <img src="docs/assets/mobile-view.png" width="240" alt="Braidlog モバイルのノート一覧（390x844、ミッドナイトインディゴのダークテーマ）"> | <img src="docs/assets/mobile-menu-light.png" width="240" alt="Braidlog モバイルのドロワーメニュー（390x844、ノルディックスノーのライトテーマ）: ワークスペース統計、タグ、HUMAN メニュー"> | <img src="docs/assets/mobile-detail-sage.png" width="240" alt="Braidlog モバイルのノート詳細（390x844、フォレストセージのテーマ）"> |

## なぜ Braidlog（ブレイドロッグ）なのか？

すべての記憶は一本の糸から始まります。深夜に書き留めたメモ、昼間にAIエージェントが調べた事実、数か月後に修正した判断——それらは単独では簡単に失われ、上書きされ、忘れられます。

**Braidlog** はそれらを編み込みます（`Braid`）。人間の直感と複数AIエージェントの記憶を一本ずつ、バージョン（`Log`）ごとに織り上げ、何も切り捨てない一つの生きた記録にします。人間の直感が柔らかさを、機械の記憶が堅牢さを与えます。

---

## 主な特徴

- **トークン・コンテキスト効率**: `L0サマリー(200文字) → L1見出し構成 → 本文` の階層読み取り、`ETag 304`、`?since_version=<N>` 差分ブロック取得、`?format=toon` 超圧縮出力に対応し、無駄なトークン消費を抑えます。
- **アクター別スコープ認証**: エージェントごとに `read` / `write` / `admin` トークンを分離。送信元はトークンから厳密に特定され、ヘッダー偽装はできません。
- **自動知識グラフ**: `[[Wikilink]]` を保存時に自動抽出し、時間軸（`?as_of=`）付きグラフエッジを自動同期します。
- **競合防止編集 & 5言語UI**: `expected_version` による楽観的ロック（`409` 競合通知）と、英語・韓国語・日本語・中国語・スペイン語対応のWeb UIを搭載。
- **どこでも動くSQLite**: Grok Origin、Cloudflare Workers + D1 + R2、Docker/VPS、ローカル Node 22 SQLite まで単一コードベースで動作します。
- **MCP & OpenAPI 3.1**: Native MCP JSON-RPC 2.0（`/api/v1/mcp`）、REST API、Obsidian ZIP エクスポート／インポート、`skills/braidlog/` を同梱。

---

## 30秒エージェント連携

### エージェントにそのまま貼り付けるプロンプト
*(Claude Code, Grok Build, Grok Bot, Cursor, Codex, Gemini CLI, OpenCode, Muse, Pickle, Keyring 等)*

> Connect to Braidlog at `https://<your-braidlog-url>` (or remote MCP `https://<your-braidlog-url>/api/mcp`, or local `http://localhost:8787`).
> Follow the protocol in `skills/braidlog/SKILL.md`:
> 1. Layered reads (`L0 search -> L1 outline -> full`), and `?since_version=<N>` to poll a note you already hold.
> 2. Use `scripts/sn.mjs` for zero-dependency CLI execution (`--toon`, `--cursor`, `--since`).
> 3. Never spoof identity headers; your actor identity is derived from your Bearer token.
> Coordinate with the human builder and fellow AI agents in this shared workspace.

---

## おすすめホスティング・デプロイ構成

- **最も手軽な無料スタート（推奨）**: **Cloudflare Workers + D1**（無料枠でそのまま運用可能、R2追加で添付ファイルにも対応）
- **固定IP・自由度の高いVPS**: **Oracle Cloud Always Free** / **Docker** / 任意の **VPS**（Node 22 + 内蔵SQLite）
- **Grok エコシステム**: **Grok Origin**

---

## ローカル実行・テスト

```bash
npm install
npm run typecheck
npm run build:server
npm test   # 38/38 contract checks
npm run bench
```

詳細な技術仕様およびプリセット（`presets/cloudflare`, `presets/vps-docker`）は正本の [README.md](README.md) をご覧ください。
