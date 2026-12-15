# Tactical Checkpoint — M2-2.1 / 2026-12-06

Strategic Issue: #16 / Project #14
Current Tactical Objective: PR #26 / Medium M2-2.1（コメント7450849551）
Strategic Contribution: 単発実行器を再利用し、目的→複数技能→実成果→別実装検算→代替→永続再開の一貫経路をAnythingLLM内部から直接呼べるようにする。

## Change Boundary
Preserve / Must Not Regress: 旧core/thinking/decision/provider/document/software-adapters、46カタログ、MCP、既存データ、目標・権限。
Change Scope / Rationale: 新しいwork-executor.mjsと試験/demo/実証/利用契約を追加。旧実装は改変しない。標準領域を固定検証可能な3種類から開始し、共通DAG・複数経路・登録技能契約で拡張可能にする。
Regression Surface: 集計・照合・文書編集・安全書込・親目標認識・provider契約・既存ソフトカタログ。

## Completed
- 自然文目的から表集計・記録照合・文書編集の領域を選択し、読込/変換/公開の複数工程を自律導出。明瞭な列を自動選択。
- 信頼済みホストの技能登録・計画生成・受入拡張。モデル提案は登録外の操作も権限も取得しない。
- 別実装の数値/差分/編集検算、公開前の原本基準受入、公開後の実ファイル別読込。
- 誤結果拒否→代替実行、段階停止、新インスタンス再開、原本/成果/権限漂流の拒否、実プロセス終了後の冪等技能再開、非冪等技能の無断再実行防止。
- 独立QAで発見した明示列選択時のnull/bool/空文字等の誤数値化を修正し、9異常値と正常指数表記を回帰化。大規模一意group/IDの独立検算を二乗走査からsort/reduce・sort/mergeへ改善。

## Verified
- Node v24.22.3 / Linux x64。新規専用テスト16/16 PASS。実プロセス中断・故意の誤実行・代替・権限拒否・原本保全を含む。
- 関連既存6ファイル回帰：core 8、thinking 16、expanded 20、decision 53、document 41、provider 144の内部チェックPASS（各スクリプト自己表示）。node:test上は専用16＋既存6＝22単位PASS。
- 実ファイルdemo3仕事、10工程、介入0、誤合格0（固定独立解との照合）、出力SHA256・原本hashをRESULTS.jsonに保存。3出力はincome-report.json、edited-policy.txt、reconciliation.json。
- 入力資料は合成。ランタイムは実ファイル実行でありmock実行ではない。モデル推論は利用していない。

## Current Position
M2-2.1のコード候補・局所実証成立。PR #26全Acceptance Gateは未達。部分成果は条件付き候補。#37へ直接import可能。

## Blocker / Unresolved
Windows実機・46アプリの実仕事・ローカルLLMによる未知目的の自由計画/修正・長時間の現実課題・#37製品全体統合は未検証。ホスト未登録の未知技能は自動実行しない。カスタム技能は独立verify/acceptと実際の権限をホストが提供する。

## Next Action
#37の信頼済みworkspace/thread/目標contextとauthorizeを接続し、自然文からjob提案→同ランタイム→成果物/証拠返却を統合検証する。実機/実モデルを使える既存権限が成立する部分は能力試験へ進む。

## Do Not Redo
既存core等の二重実装、カタログ列挙だけを実アプリ完遂とみなすこと、同じ合成結果だけで未知課題やProject完成を認定すること。

## Reproduce
`node --test 開発版/work-executor.test.mjs 開発版/core.test.mjs 開発版/thinking.test.mjs 開発版/core.expanded.test.mjs 開発版/decision.test.mjs 開発版/document-core.test.mjs 開発版/intelligence-provider.test.mjs`

`node 開発版/work-executor-demo.mjs <新規空ディレクトリ>`

WORK_TESTS.log / REGRESSION.log / RESULTS.json参照。state/はその実行地点の再開証拠。移動先での再実行時は新規空ディレクトリを使い、過去の絶対パス・scope hashを手編集して再利用しない。
