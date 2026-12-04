# 外注返却統合候補（2026-12-04）

状態: 検証中候補。main・安定版へ未統合。

## Tactical Checkpoint
Strategic Issue: #4（直属）; #2・#3への寄与は横断参照。
Current Tactical Objective: Grok 60% / MiniMax 40% の返却ソースを一つの再現可能な候補へ統合し、次の実機・実務検証を可能にする。
Strategic Contribution: 目標統制、46ソフト実務、判断改善、モデル融合・長文処理の実装候補を実際の共通開発基盤として評価する。

### Change Boundary
Preserve: 既存3 Long-term、5層、46ソフト、8既存MCP、実行・通信証拠、元モデル・Python・設定・認証、費用権限。
Change Scope: mainから5既存候補枝の意図差分を合成し、MiniMaxの23変更（2返却補助ファイルは受入資料下へ保存）、Grok返却MCP/アダプタ/fixture、依存ソース、証拠を収録。GrokのMCPはキャッシュの鮮度・メタデータ除外・失敗後証拠保持・queue失敗保持・assessDecision引数・理由/schema互換を限定修正。Grok原本を別途保存。
Regression Surface: 既存集計・照合・言語・判断・通信・MCPプロトコル、snapshot・失敗時記録、候補ライブラリ、配備。

### Completed / Verified
- 両返却ZIP破損なし。MiniMax 23件の変更後SHA256一致。MiniMax manifest記載8ファイルのSHA256一致、Grok MCP記載SHA256一致。MiniMax decision-core/testのsourceBlobShaはmainを指すがsourceCommitは#7最新。実内容に最新assessDecisionと既存テストを保持していることを確認。
- 元6版の56 blobを元Git SHAで確認。GitHub branch HEADは取得時点で変更なし。
- INTERNAL_TEST_RESULTS.json に内部実行結果。Linux上で構文検査、既存/new unit、通信self-test、模擬GitHubのMCP JSON-RPC試験。実モデルやWindowsの代替証明ではない。
- MiniMaxのfixture: 2,578,890コードポイント原文被覆、DOCX・離隔参照・矛盾/編集・再開、数値テンソル融合、学習データ漏出・汚染依存再評価の候補。

### Current Position / Blocker
- Grokの46 catalogは揃うが、機能実行でなくversion/import/detectionをPASSにする箇所、常時NOT_RUNのアダプタ、複合ルートは記述のみ、npxが暗黙取得する可能性あり。全46の実務完成ではない。Grok batchは内部再実行せず。
- MiniMax実providerは単体試験成立。Grok MCPから実provider、実モデルrouter、能力実行gateを本番接続する処理は未実装。providerの権限・パス実体境界、書込・出力衝突、融合元ライセンス/資源、証拠失敗時statusを統合前に確認する。
- install/upgradeが旧PR・対象ファイル・8ツール厳密数に依存し、本候補の追加ツール/Pythonを配備できない。旧通信の固定hash等も現行版に適合するよう確認。
- 実Windows・実モデル・実入力・実重み・実46アプリ・複合実務・長時間運用は未検証。学習の持続・実際の自己学習効果も未実測。

### Next Action（順序は依存と上位目標への寄与による）
1. 統合実行gate: provider/router/registryをMCPに接続。権限・実パス・入出力・型・証拠をhostが確認。モデル生成コマンドの無制限実行・課金・設定書換を許さず、可逆な実務は目的に従い自動選択する。stubを本番の成功証拠にしない。
2. Windows一括配備・検証: 既存config/認証/証拠/モデル/Pythonを保全し検出・stage・rollback、8既存と新規操作の実JSON-RPCを確認。全46の実体・版・実機能・成果独立照合を行い、未検出・未導入・利用不能・不合格を分離。
3. #2: 実LLMで複数Medium→Small自律選択→実務→独立照合→証拠→失敗復帰→次実務。#4: 実ソフトの複合実務（開発、文書、素材）、実複数AI委任・回収・検証・継続運用。
4. #3: 4B基準から実ローカルモデル比較・実ネイティブcontext拡張・2,578,890文字一括入力/全文意味課題・実互換チェックポイント融合/adapter/蒸留/量子化、実測資源と未使用課題による採否。学習台帳の永続化、独立証拠に基づく改善前後と回帰。
5. 上記を一括実機QAで記録し、全3 Long-termの既存Acceptanceを満たしたものだけ受入。能力追加はこれ以降も可能。上位目的と既存禁止条件は変更しない。

### Do Not Redo
元6版の取得・変更hash・今回のfixture試験は同じ版なら再取得不要。変更箇所と依存回帰は再検証する。未達の動的統合・実機・意味理解・実務受入を優先する。
