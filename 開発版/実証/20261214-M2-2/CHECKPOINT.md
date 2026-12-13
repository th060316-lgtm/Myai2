## Tactical Checkpoint — 2026-12-14
Strategic Issue: #16 (Project #14), Major #26.
Current Tactical Objective: 原文意図をplanner jobから分離し、公開前照合・修正/代替・再開と実ソフト成果を結ぶ。
Strategic Contribution: 正しく計算した誤目的やwrong999の公開を防ぎ、既存技能の検算と別に目的適合を扱える実経路を追加。

### Change Boundary
Preserve / Must Not Regress: 既存3領域、expectedForJob、host権限、pathBoundary、原本/既存出力、46ソフトカタログ、skill登録、checkpoint再開。
Change Scope / Rationale: work-executorの公開前/再開検証とshared process lease。trusted callbacksをOS sandboxとは称さない。
Regression Surface: 元16試験+前処理2、意図5、lease4、既存Node全体。

### Completed
- strict CSV/TSV前処理を既存経路へ採用（commit d928b6e）。
- independent task contract/host verifierとoriginalGoalの永続同一性、公開前の独立解/host受入、誤公開拒否と代替修正。
- immutable stale generation claimによる排他、空claim公開窓除去、旧破損claimの明示復旧エラー。
- 実46件catalogをNode→Python SQLite→Python HTML→Node全フィールド独立検証で処理する再現スクリプト。

### Verified
- work+lease 27/27 PASS、skip0（work-lease-tests.log）。
- 所有branchの全*.test.mjs 42/42 PASS、skip0（node-regression.log）。
- 実catalog 46行、4工程、2工程停止→新executor再開→ACCEPTED、再送で再実行0、介入0。HTML/RESULTS.json参照。
- wrong999は公開前に拒否され代替で正解へ修正。wrong planner numeric columnは実行前に拒否。

### Current Position
実装候補。元Major Gateの汎用未知目的実務は未達。#37はwork-executorとprocess-leaseおよび新契約を取り込む必要あり。

### Blocker / Unresolved
実LLMによる未知目的計画、host semantic callbackの一般正解率、Windows実機/46アプリ全体、長期Astra比較は未実証。
Windows process birth/NTFS hardlink経路は未実行。旧空/破損lockを安全に自動回収する根拠がないため全owner停止を確認する明示復旧が必要。

### Next Action
#37からoriginalGoalおよび独立verifierを接続し、同一統合SHAでcore HTTP再検証。実モデル/実機は許可済み資産が利用可能な場合のみ評価。

### Do Not Redo
外注156件/9候補の整理・前処理反証は再実施不要。今回検証を未知目的・Windows・46アプリ稼働済みへ読み替えない。main/安定版は未変更。
