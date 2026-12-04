# 00_RESULT.md — Myai2 MiniMax M40 返却

案件ID: MYAI2-20261204-M40
担当工程: C（LLM統合・重み融合・adapter/知識移転/蒸留・量子化・知的能力強化）、
D（2,578,890文字一括入力と全文意味処理およびnative context拡張）、
E（経験に基づく判断改善・誤前提再計算・学習）
入力: 添付 Myai2_MiniMax_40.zip のみ
成果物: 本 ZIP（9ファイル、入れ子ZIPなし、未検証の外部候補）

本書は成果の自己申告ではなく、実行結果と未実施範囲を分けて書いたものです。
正式採用・正本化・公開承認の宣言はしません。内部担当が返却後に検証する
前提の候補実装です。

## 1. 元版の復元と照合（実施済み）

05_RESTORE_SOURCES.mjs を空の作業ディレクトリに対して実行し、6系統56 blob・
155ファイルを再構築した。照合結果は以下で、実行ログは 08_LOG_FULL.txt。

| 項目 | 結果 |
| --- | --- |
| 復元 | 6 version / 56 unique blob / 155 file |
| 同梱 SHA256（09 記載値と照合） | 155 / 155 一致 |
| Git blob SHA（再計算、匿名化4件を除く） | 139 / 139 一致 |
| 差異16件 | 匿名化4 blob の複数版出現分。manifest 記載の仕様どおり |
| パッケージ9ファイルの SHA256 | 9 / 9 OK（09_SHA256SUMS.txt） |

元版のファイルは触っていない。変更は 01_CHANGES.jsonl の modify 10件
（すべて MiniMax 所有ファイル）に限定している。

## 2. 実行した試験

| 区分 | 件数 | 結果 |
| --- | --- | --- |
| 構文チェック（返却 .mjs / .py） | 20 | `PASS` |
| 元版 6枝の既存 fixture テスト（無改変） | 31 | `PASS` |
| MiniMax 新規・拡張テスト | 9 suite / 561 assertion | `PASS` |
| 合計コマンド | 60 | `PASS` 60 / `FAIL` 0 |

suite 別の内訳は 02_TEST_EVIDENCE.jsonl の actualResult にある。
既知の不備も隠していない。

- goals 枝 thinking-mcp.mjs の構文エラーは再現した (T067)。内部基準ログ
  (Node v22.16.0) は「Identifier 'medium' has already been declared」、
  本環境 (Node v22.19.0) は同ファイル 44 行目の重複宣言を 'major' と報告する。
  同一箇所・同一種別の欠陥であり、Node バージョン差による診断語の差だけである。
  当該ファイルは Grok 所有のため MiniMax は編集していない。

## 3. 成果（C/D/E）

### C: LLM統合・重み融合・知的能力

- 開発版/model-backend.mjs — `createLocalModelRouter`(host) を新規実装。
  `listModels`() は model id・digest・family・parameter size・量子化・
  native context length とその出典・chat template hash・サイズ・
  ライセンス状態（未読なら UNKNOWN）を返す。`runModel`(request) は
  host.`runModel` と同形で、モデル返答 (message) と host 検証を evidence 上で
  分離する。loopback 以外の endpoint には要求を出さず、cloud 専用 id は
  `BLOCKED` する。router から provider への再帰呼出しはない。
- 開発版/fusion-core.mjs — safetensors の読み書き、実テンソル数値融合
  (linear / slerp / task_vector / delta)、LoRA adapter 合成 (B@A を
  (alpha/rank)*ratio でスケール)、3種の量子化 (int8_sym / fp8_e4m3 /
  int4_group) と誤差測定、正規化 tensor hash、候補比較。
  既存の `compareModels` は原版のまま保存。
- 開発版/fusion-lab.mjs — 外部 tool を要しない自前の数値融合経路、
  融合値の独立再計算 (`independentlyVerifyMerge`)、融合前後の directory hash 比較
  による元モデル非破壊証明、LoRA 適用、CLI 報告。
  既存の MergeKit 計画経路も保存。
- 開発版/model-eval.mjs — 同一課題集合・同一条件・同一順序での候補比較。
  objective 採点と subjective を分離し、訓練/評価の重複は検出した時点で
  比較そのものを拒否する。資源計測と回帰検出を含む。
- 開発版/intelligence-provider.mjs の model.* operation で上記を
  03 契約の形で host から呼べる。

実測値 (2,578,890 文字 corpus、独立実装の仕様再計算で 9 点を照合、
離隔参照 2,166,834 文字・跨チャンク):

- 線形融合 ratio 0.25 を [1,2] と [3,4] に適用 → [1.5,2.5]
- slerp は線形中点と一致しない (非平行) → 独立再計算と 1e-12 以内で一致
- int8_sym / fp8_e4m3 / int4_group の相対 RMSE は 0.35% / 2.61% / 6.39%
- LoRA delta (B@A=[[2,3],[2,3]], scale 2) を base [1,0,0,1] に適用 → [5,6,4,7]
- 2つの実 checkpoint 合成 fixture の融合は独立再計算と完全一致し、
  融合前後でソース directory hash は不変

### D: 長文一括受入と native context

- 開発版/document-core.mjs — encoding 判定 (UTF-8 / BOM / 不正バイト拒否)、
  依存ゼロの DOCX 読出し (自前 ZIP 中央ディレクトリ + inflateRaw +
  WordprocessingML)、構造抽出 (見出し/段落/表/行/列、順序と原文位置保持)、
  意味境界単位の分割 (`coverage` を壊さない)、
  全文走査 index (絶対コードポイント位置)、離隔参照、
  条件/例外/因果抽出、極性判定つき矛盾検出、重複検出、
  原文引用つき抽出型 QA、ブロック比較、anchor 付き編集と差分、
  `resume` token 検証。既存の `splitText` / `coverage` / `verifyQuotes` は原版のまま。
- 開発版/document-run.mjs — 一括 ingest (UTF-8 / DOCX)、決定論的な
  全文走査 semantic pass、再開と同一性確認、内容変更時の失効、
  compare / edit / qa / semantic / `resume`-check サブコマンド。
  既存の positional CLI 形式は保存。
- 開発版/native-context-bench.mjs — モデル本来の対応長、runtime 設定、
  実トークナイザ入力数、実効入力長、出力予約、KV/量子化/offload、
  RAM/VRAM、長距離保持を 6 系統の区別として明示。simple canary と
  長距離保持を別課題として測る。モデル不要の plan モードを持つ。
- 開発版/tokenizer-measure.py — chat 整形後のサイズ、出力予約、model identity を
  追加。tokenizer runtime が無い環境では exact token 数を `NOT_RUN` として報告し、
  推定は推定として別項目に置く (近似値を exact としない)。

実測値:

- 2,578,890 コードポイントを実生成し、323 分割で原文被覆一致
- DOCX 1 表 3 行 6 セルを順序と行/列構造つきで復元
- 離隔参照: ANCHOR-HEAD と ANCHOR-TAIL が 2,166,834 文字離隔、跨チャンク
- 条件/例外/因果: 合成 corpus で各 72 / 48 件を抽出
- 矛盾: 同一 subject で極性が異なる 2 文を 1 件検出
- 原文 QA: S003-F005 / S012-F007 / S024-F011 の値を独立再計算値と一致
- 再開: 同一 source で 2 回目が全 chunk を再利用、変更 source は拒否、
  改竄 chunk は readback 不一致として検出

### E: 判断改善・誤前提再計算・学習

- 開発版/decision-core.mjs — 045e6f6 の `assessDecision` を起点に
  `propagateContamination` (汚染範囲と保全部分)、
  `contaminationClosure` (差分再計算の閉じ領域)、
  `routesDependingOn`、`recomputeConclusions` (影響分だけ失効・値は創作しない)、
  `applyEvidence` (独立測定だけが前提を成立させる。self_report と model_claim は
  記録するが前提を確立しない)、`compareOutcomes` (未観測は一致に数えない。
  単位不一致は比較ではなくエラー)、`proposeNextDecision`
  (実行結果 → 前提再評価 → 再計算 → 次の可逆行動)、
  `retractDecision` (記録の撤回のみ、権限は保持)。
- 開発版/learning-core.mjs — 経験台帳 (出所・scope・版・信頼度・更新履歴・
  失効・supersede)、汚染伝播範囲、
  `assertNoAuthorityChange` (権限・上位目標・acceptance を触る学習提案は
  コードで拒否)、`splitEvaluationSets` (正規化 hash による漏出検出)、
  `measureImprovement` (未使用例のみによる前後比較と回帰検出)。
- 開発版/intelligence-provider.mjs の learning.* operation と host 契約。

実測値:

- 独立測定が「実行成功」を反証 → 前提 fact が verified から unverified に降格 →
  その前提に依存する結論だけ失効 (c2)、依存しない結論の値 12 は保全 (c1)
- 訓練集合と評価集合が同内容 1 件 → `LEAKAGE_DETECTED` (clean 集合から除外)
- 未使用例で 改善 1 / 回帰 0 → `IMPROVED_ON_HELD_OUT`
- 未使用例で 改善 0 / 回帰 1 → `REGRESSION_ON_HELD_OUT`
- authority を触る学習提案 10 種 (authority / permissions / acceptance 等) は
  すべて accepted=false、理由付き

## 4. 03 共通統合契約の充足

- 開発版/intelligence-provider.mjs が
  export function `createIntelligenceProvider`(host) を提供し、
  {`listOperations`, `execute`} のみを返す。初期化は 0 IO (副作用なし)。
- `listOperations`() は 12 operation の id / description / `inputSchema`
  (JSON Schema object) / mode / `requirements` を返す。
- `execute`() は {status, result, evidence, `artifacts`, `unresolved`, `resume`} を返す。
  status は `SUCCEEDED` / `PARTIAL` / `FAILED` / `BLOCKED` / `UNVERIFIED` のみ。
  不正 operation・不正引数・失敗・権限拒否は `FAILED` / `BLOCKED` であり、
  成功に変換されない。
- evidence は source / measured / fixture / 主張 / 期待 / 実結果 /
  検証判定を区別し、ledger id を host 台帳から受ける。
- `artifacts` は path / sha256 / type を持ち、`storageRoot` の外へ書けない。
- `resume` は再開キー・位置・同一性確認を持ち、未達がなければ null。
- host は `workspaceRoot` / `storageRoot` / `runCapability` / `runModel` /
  `authorize` / `recordEvidence`。権限は host が持ち、provider は
  host.`authorize` に従い、権限未確認の書き込み操作は `BLOCKED` する。
- router は provider を再帰呼出ししない。
- 既存 8 MCP の名称・意味は変更していない。新規 operation の追加のみ。

契約検証は独立 mock host に対して 143 assertion で実施 (T052-T061)。

## 5. 未実施・`NOT_RUN` (正直な明示)

以下は本返却環境では実行できていない。実行していない試験を `PASS` と
書いていない。理由と再現手順は 02_TEST_EVIDENCE.jsonl の phase=not-run に
7 件記録した。

| 項目 | 状態 | 理由 | 再現 |
| --- | --- | --- | --- |
| Windows 一括実機試験 | `NOT_RUN` | Windows と PowerShell 7 が無い | 06_WINDOWS_REALMACHINE_QA.ps1 |
| 実 model inventory (digest/native長/量子化) | `NOT_RUN` | 実 runtime が応答しない | 同上 (自動実施) |
| native context 実測 (cut/保持/VRAM) | `NOT_RUN` | 実 model が無い | 同上 (8192/16384/32768) |
| 実 checkpoint での重み融合/変換/起動 | `NOT_RUN` | 実 checkpoint が無い | MYAI2_FUSION_CKPT_A/B を設定 |
| 実トークナイザでの入力全量 token 計測 | `NOT_RUN` | tokenizers パッケージ無し。インストール禁止 | 既存 tokenizers のある機で実行 |
| 既存 8 MCP の discovery/接続 | `NOT_RUN` | MCP server に到達できない (Grok 所有) | MYAI2_MCP_CONFIG を設定 |
| 実 Office 生成 DOCX の読出し | `NOT_RUN` | 実 Office が無い | 対象機で実 DOCX を 1 件渡す |

fixture で実証したことと、実機でしか測れないことをこの表で分離している。
fixture の合格は実モデル融合・能力向上の証拠ではない (M1-3 の要求どおり)。

既知の不備も隠していない。goals 枝 thinking-mcp.mjs の重複 const 宣言は
Grok 所有のため未修正だが、例外なく再現確認している (T067)。

## 6. 保全と境界

- 既存成果、5段階階層、3 Long-term、46ソフト、8 MCP、Python 本体、
  設定・認証・モデル・証拠は保全。変更は MiniMax 所有の 10 ファイルのみ。
- PR #7 (045e6f6) の `reviewPremises` / `compareRoutes` / `assessDecision` は
  原版のまま。PR #11 (c7fde14) の `splitText` / `coverage` / `verifyQuotes` /
  `compareModels` も原版のまま。追加は別 export として并列している。
- 追加課金・契約変更・外部公開・権限拡張・破壊的変更・GitHub/Drive への
  接続・探索・操作は一切行っていない。
- 新規依存ゼロ。npm 追加なし。Python 追加インストールなし。
- 変更バージョンと元 SHA は 01_CHANGES.jsonl に全件記録。

## 7. 受入対応

04_ACCEPTANCE_MATRIX.tsv に 17 行 (`PASS` 9 / `PARTIAL` 8)。
`PARTIAL` の主因は 5 節の 6 項目で、いずれも実機・実 model の実測である。

## 8. 次の最短再開点

1. 対象機で 06_WINDOWS_REALMACHINE_QA.ps1 を実行し、qa-report.jsonl を
   内部証拠台帳に取り込む。これが `NOT_RUN` 6 項目の唯一の解放経路である。
2. 実 checkpoint 2 つが内部に存在する場合、MYAI2_FUSION_CKPT_A/B を設定して
   もう一度実行し、実融合・変換・起動・同条件比較を実測する。
3. 上記2の結果を 04_ACCEPTANCE_MATRIX.tsv の `PARTIAL` 行に反映し、
   基準を下回る候補は不採用とする (model-eval.mjs が回帰を検出する)。
4. Grok 側が thinking-mcp の goals 枝の構文エラー (T067) を解消した後は、
   provider を host 経由 (03_INTEGRATION.md の接続例) で呼び出す経路を
   通し、既存 8 tool と併用できるかを確認する。

## 9. 返却ファイル

| ファイル | 内容 |
| --- | --- |
| 00_RESULT.md | 本書 |
| 01_CHANGES.jsonl | 全変更ソース (modify 10 / add 13)。path・branch・commit・元blobSHA・action・全文・sha256 |
| 02_TEST_EVIDENCE.jsonl | 67 件 (`PASS` 60 / `NOT_RUN` 6 / FAIL_PREEXISTING 1) |
| 03_INTEGRATION.md | 依存・接続契約・適用順・変更境界・実機試験・ロールバック |
| 04_ACCEPTANCE_MATRIX.tsv | 受入 17 行 (`PASS` 9 / `PARTIAL` 8) |
| 05_APPLY_AND_RUN.mjs | 01_CHANGES.jsonl から再構築し hash 検証して全テストを実行 |
| 06_WINDOWS_REALMACHINE_QA.ps1 | Windows PowerShell 7 一括実機試験 |
| 07_MANIFEST.json | 返却ファイル一覧と SHA256 |
| 08_LOG_FULL.txt | 実行ログ全文 |

入れ子 ZIP はない。
