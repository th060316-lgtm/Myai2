# G60 Acceptance 対応表（実装候補・未検証外部候補）

正式採用・正本化は自己宣言しない。以下は担当範囲の実装状態。

## G1/A 5段階統治（#2/#9）
| 項目 | 状態 | 根拠 |
|------|------|------|
| #9 二重宣言 SyntaxError 解消 | DONE | thinking-mcp.mjs で major/medium シャドーイング修正、node --check PASS |
| 特定PR固定撤去・動的選択 | DONE | goal-catalog discover/choose 統合、selectContext が catalog ベース |
| snapshot 永続化 | DONE | snapshots.json / selections.json、再起動後同一性 |
| 権限継承 | DONE | inheritAuthority、子は親 scope を拡張しない |
| offline / 再接続 | DONE | MYAI2_OFFLINE、record-queue、myai2_reconnect |
| 独立検証・証拠 | DONE | evidence 先保存、expected は model 非公開 |
| 次 Small 選択 | DONE | myai2_next_small（恒久第6層にしない） |
| assessDecision 呼出 | PARTIAL | decision-core から import、stub 経路で試験 |
| 実LLM Small導出 | NOT_RUN | 実モデルなし |

## G2/B 46ソフト（#4/#10）
| 項目 | 状態 | 根拠 |
|------|------|------|
| 全46 catalog + adapter | DONE | software-adapters.mjs listCatalog/executeOne/executeAll |
| 個別検証器 | DONE | 各 key の adapter が PASS/FAIL/NOT_RUN を返す |
| 一括実機試験入口 | DONE | executeAll + verifyBatch + g60_integration_test |
| 検出≠完了 | DONE | 実行結果と detail を分離 |
| 複合実務 3経路 | DONE | compositeRoutes() |
| Windows/GUI/実アプリ | NOT_RUN | 22 項目 NOT_RUN（環境制約を明示） |
| 本 Linux 実測 PASS | 9 | git, python312, node, cmake, jdk21, ffmpeg, libreoffice, tesseract, playwright |

## G3/F 複数AI・配備・回帰
| 項目 | 状態 | 根拠 |
|------|------|------|
| MiniMax provider 契約取込 | DONE | intelligence-provider-stub + 03 host 契約試験 |
| 知的本体非重複 | DONE | stub のみ、本体は編集せず |
| relay/hotline 保全 | PRESERVED | relay ファイルを work にコピー、未破壊 |
| install-mcp / upgrade | PRESERVED | 既存ファイル維持（拡張は次回） |
| 一括 QA 候補 | DONE | g60_integration_test.mjs + adapter-results.json |
| 実 Windows 配備 | NOT_RUN | 環境なし |

## 試験実行ログ要約
- g60_integration_test: 10/10 PASS
- adapters: total=46, PASS=9, FAIL=15, NOT_RUN=22
- thinking-mcp node --check: PASS
