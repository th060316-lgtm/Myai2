# 統合・配備・復旧手順（候補）

## 適用
1. 05_RESTORE_SOURCES.mjs で main を展開した作業 dir に、CHANGES.jsonl の fullFile を 開発版/ へ配置。
2. goal-catalog.mjs, capability-inventory.mjs を同ディレクトリへ。
3. node --check 開発版/thinking-mcp.mjs
4. MYAI2_REPO / MYAI2_EVIDENCE_DIR を installer 経由で設定（外注は fixture のみ）。
5. node g60_integration_test.mjs で回帰。

## Offline
export MYAI2_OFFLINE=1
# record は queue。再接続後 myai2_reconnect。

## 46 adapters
node software-adapters.mjs
# または import { executeAll, verifyBatch } from "./software-adapters.mjs"

## 復旧
- evidence / snapshots.json は MYAI2_EVIDENCE_DIR に残る。
- 部分配備失敗時は空 stage を成功としない（既存 upgrade 方針維持）。
- 本返却は未検証外部候補。正式 merge は内部担当。

## 未達・再開点
1. 実 Windows 上での 22 NOT_RUN 項目の実測と adapter 精密化。
2. 実 LLM による Small 自律導出・誤結果・独立照合の一連試験。
3. MiniMax 実 provider 差替え後の契約再試験。
4. install-mcp / upgrade の追加 tool・Python 配備拡張の厳密化。
5. relay queue 永続と二重実行防止の実通信回帰（fixture 外）。
6. #7 assessDecision の実経路再評価の定量試験。
7. 複合実務 3 経路の実アプリ結合。
