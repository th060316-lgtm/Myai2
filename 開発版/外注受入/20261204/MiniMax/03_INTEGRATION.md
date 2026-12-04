# Myai2 共通統合契約・接続手順 (MiniMax M40 返却)

案件ID: MYAI2-20261204-M40 / 03_SHARED_INTEGRATION.md v1 準拠
対象: 制作総本山・実設計総合担当AI (内部統合担当) および Grok 系列の並行実装担当

本書は MiniMax 側が実装した知的機能群と、既存 host 側との接続点を確定する
ための文書である。実行済みの試験結果ではなく、接続と適用手順と未達点を示す。

## 1. 適用順

1. 返却 ZIP の 05_APPLY_AND_RUN.mjs を実行すると、01_CHANGES.jsonl から
   変更後のソース一式が空のディレクトリに再構築され、hash 検証後に
   全テストが実行される。既存ファイルは上書きされない。
2. 再構築先 (既定 myai2-m40-applied/開発版) を main の作業ツリーへ
   反映する。反映対象は 01_CHANGES.jsonl の modify 10 件と add 13 件のみ。
3. #7 (work/judgment-improvement, 045e6f6) と #11
   (work/long-context-model-lab-20261203, c7fde14) の当該ファイルは
   すでに本返却の内容を含んでいる。枝ごと上書きする必要はない。
4. thinking-mcp.mjs の goals 枝の構文エラー (重複 const 宣言) は
   Grok 所有のため MiniMax は触っていない。統合時に Grok 側で解消する。
5. 統合後に 06_WINDOWS_REALMACHINE_QA.ps1 を対象機で実行する。

枝の全 tree を main に丸ごと上書きしないこと。特に relay は古い base である。

## 2. MiniMax から Grok への接続点

### 2.1 intelligence-provider (新規)

`開発版/intelligence-provider.mjs` が
`export function `createIntelligenceProvider`(host)` を提供する。
返り値は `{`listOperations`, `execute`}` のみである。

- 初期化時にネットワーク接続・モデルDL・本体書込みは一切行わない。
  構築は 0 IO である (intelligence-provider.test.mjs で確認)。
- `listOperations()` は 12 operation の静的な記述を返す。各 operation は
  `{id, description, `inputSchema`, mode, `requirements`}` を持つ。
  id は document.ingest / document.analyze / document.compare / document.edit /
  document.qa / model.inventory / model.chat / model.nativeContext / model.fuse /
  model.evaluate / learning.reassess / learning.evaluate である。
  これは今回の命名であり上限ではない。
- `execute({operationId, input, context, signal})` は
  `{status, result, evidence, `artifacts`, `unresolved`, `resume`}` を返す。
  status は `SUCCEEDED` / `PARTIAL` / `FAILED` / `BLOCKED` / `UNVERIFIED` のみ。
  エラーを成功に変換しない。
- host 側の準備が必要なもの:
  - `authorize({operationId, input, context})` -> `{allowed, reason, scope}`。
    未実装時、read / local_compute は「権限未確認」を記録して実行し、
    local_write / external_action は `BLOCKED` する。
  - `recordEvidence(entry)` -> 台帳 id。失敗してもローカル証拠は失わない。
  - `runModel(request)` -> 既存ローカル推論の実経路。
  - `runCapability({capabilityId, input, context, signal})` ->
    host.capabilities に operation id を含む場合のみ使用される。
    使用時 evidence に executionPath=host.`runCapability` が記録される。
  - `workspaceRoot` / `storageRoot`。provider が書く artifact は
    storageRoot の外へ出られない (外向きパスは `FAILED`)。
- `context` は host が検証した `{ids, snapshot, head, authority, requestId}`。
  provider は context の文字列を正本や権限として無条件に受け入れない。

### 2.2 `createLocalModelRouter`

`開発版/model-backend.mjs` が
`export function `createLocalModelRouter`(host)` を提供する。
`intelligence-provider.mjs` からも再輸出しているため、Grok は
どちらから取り込んでもよい。

- `listModels()` -> backend ごとの到達可否、model id、digest、family、
  parameter size、quantization、native context length とその出典、
  chat template hash、サイズ、ライセンス状態 (未読なら UNKNOWN)。
- `runModel(request)` -> request は host.`runModel` と同形。
  返り値に `{status, message, modelIdentity, settings, measurements, evidence, unresolved}` を含む。
  message はモデルの返答、evidence には model_output と host_verification が
  別々に記録される。
- router から provider を再帰呼出ししない (model-backend.test.mjs で確認)。
- ループバック以外の endpoint には要求を出さない。cloud 専用 id は
  `BLOCKED` される。既存 Ollama 経路はそのまま利用できる。

### 2.3 Grok 側で必要な結線 (推奨差分案。直接の競合差分には含めない)

```text
  host.capabilities に "model.chat" と "model.inventory" を含めると
  既存の能力ゲートを経由する。含めない場合は provider 内 transport を使う。
```

```js
  // provider の呼び出し例 (Grok 側コード)
  import { createIntelligenceProvider } from "./開発版/intelligence-provider.mjs";
  const provider = createIntelligenceProvider({
    workspaceRoot, storageRoot,
    authorize: ({operationId, input, context}) => ({allowed:true, reason:"authorized", scope:"fixture"}),
    recordEvidence: (entry) => ledger.append(entry),
    runModel: (request) => router.runModel(request),
    runCapability: ({capabilityId, input, context}) => gate.run(capabilityId, input, context),
    capabilities: ["model.chat"]
  });
  const ops = provider.listOperations();
  const res = await provider.execute({
    operationId: "document.analyze",
    input: {documentId, task: "all"},
    context: {ids, snapshot, head, authority, requestId}
  });
```

## 3. 変更境界

MiniMax が変更したファイルは 01_CHANGES.jsonl に全件が記録されている。
modify 10 件はすべて MiniMax 所有ファイルである。

| ファイル | 変更 | 元 blob SHA |
| --- | --- | --- |
| 開発版/decision-core.mjs | modify | 93bcacaac6b6972bbf7e26d78c062e02148be749 |
| 開発版/decision.test.mjs | modify | 30deb99c4eccc04c9a05134485d8e288a9d065c8 |
| 開発版/document-core.mjs | modify | 795773f993e3243ad94b0e2d07846ca708122c5e |
| 開発版/document-core.test.mjs | modify | fe7a9a49da3bcca9c1e06f154eaca042d629e7bf |
| 開発版/document-run.mjs | modify | b5ad144ae7f870688fed40bca374b05d19b26d99 |
| 開発版/fusion-core.mjs | modify | 37c892b22fe28dde03938516b393c06ac716afc6 |
| 開発版/fusion-core.test.mjs | modify | 7aa0ebcf8b19e59b9930481863e949403d0c9a62 |
| 開発版/fusion-lab.mjs | modify | ad80a32954057a7463b27d865c82e4040567c79f |
| 開発版/native-context-bench.mjs | modify | e4d6ac1cc64f890d7dee61f0800c9639e4ca200f |
| 開発版/tokenizer-measure.py | modify | c63d2b010252f9645ee73f349639976b6636d017 |

add 13 件: document-run.test.mjs / native-context.test.mjs /
tokenizer-measure.test.py / fixtures.mjs / model-backend.mjs /
model-backend.test.mjs / model-eval.mjs / learning-core.mjs /
learning-core.test.mjs / intelligence-provider.mjs /
intelligence-provider.test.mjs / 05_APPLY_AND_RUN.mjs /
06_WINDOWS_REALMACHINE_QA.ps1

Grok 所有ファイル (goal-catalog, thinking-core, thinking-mcp, core, reconcile,
capability-inventory, software-catalog, install-mcp, upgrade, relay/hotline/hq
系) には一切手を触れていない。

## 4. 既存成果の保全

- 既存 8 MCP tool の名称・意味は変更していない。新規 tool の追加のみである。
- PR #7 の `assessDecision` / `reviewPremises` / `compareRoutes` は原版のままだ。
  追加は別 export 関数として并列しており、同名 export の上書きはない。
- PR #11 の `splitText` / `coverage` / `verifyQuotes` / `compareModels` は原版のままだ。
- main の成果 (#5, #8 merged) および 6 枝の既存テスト 31 件は全て `PASS` である
  (02_TEST_EVIDENCE.jsonl の original: フェーズ)。
- Python 本体は導入・更新・置換していない。新規依存ゼロで動作する。

## 5. 依存

- Node.js (ESM, fetch, AbortController)。追加 npm 依存なし。
- Python 3 (標準ライブラリのみ)。tokenizers パッケージは任意。
  無ければ exact token 数は `NOT_RUN` となり、推定値は別項目で明示される。
- 外部ネットワークへの接続は行わない。ollama 等の loopback のみ。
- 追加課金・契約・外部公開・権限拡張・破壊的変更は行っていない。

## 6. 実機一括検証 (Windows)

対象機: Windows / i7-13620H / RTX 4060 Laptop VRAM 8GB / RAM 32GB / SSD 1TB。

```powershell
pwsh -File 06_WINDOWS_REALMACHINE_QA.ps1 -RepoRoot "<repo>" -OllamaModel "qwen3.5:4b"
```

- 管理者権限不要。PATH / レジストリ変更なし。インストールなし。
- 出力はタイムスタンプ付きディレクトリ (myai2-m40-qa/YYYYMMDD-HHMMSS/) のみ。
- qa-report.jsonl は UTF-8 JSONL。日本語パスを含む大きな JSON を
  PowerShell 側でパースしないため、1行1オブジェクトの形式にしている。
- 実行できない項目は NOT_RUN と理由を出力する。PASS は実行できた項目のみ。
- 任意環境変数:
  - MYAI2_FUSION_CKPT_A / MYAI2_FUSION_CKPT_B : 実 checkpoint 2 つのディレクトリ。
    未設定なら model.fuse-real-checkpoints は NOT_RUN になる。
  - MYAI2_MCP_CONFIG : 既存 MCP 設定ファイル。未設定なら mcp.discovery は NOT_RUN。

## 7. ロールバック

- 本返戻は既存ファイルを上書きしない。01_CHANGES.jsonl の各レコードに
  元相対 path・元 branch・元 commit・元 blob SHA が記録されている。
- 差し戻す場合は、各 modify ファイルの元 blob SHA に対応する内容を
  元 commit から取り戻すこと。add 13 件は削除すればよい。
- MiniMax 側の新ファイルは相互依存しているため、まとめて取り戻すこと。
- 05_APPLY_AND_RUN.mjs は空のディレクトリにのみ書き込む。再実行しても
  既存成果には触れない。
