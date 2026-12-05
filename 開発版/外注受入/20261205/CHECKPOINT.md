# 2026-12-05 返却統合候補の実行記録
対象 #12、直属 #4、#2/#3 横断寄与。基準 9720644d386fc34d62e854447d3a283cefee6961。main 1c3e9e43fa2aa760558b6a78c1420baf7cf564e0 を保全する。今回の変更は候補であり受入・マージではない。

## 返却採否
Grok 4差分の原版・SHA・JSONL/個別ファイル一致確認、部分採用。Mistral 静的監査 B1–B7/B9/B10 の実装修正と反証、B8 Python探索は部分改善（全Windows環境未確認）。Nemotron は入力版不明のため一般反証候補。Z.ai 独立外部報告のコードを基準・候補上で実行。F01 nested object と F02 単位欠測は VERIFIED→CONTRADICTED/PARTIALLY_VERIFIED。外部テストは文章の完全一致で判定するためこの2件も CONTRADICTS と表示される、観測値を採用する。F06/F09b の呼出し側ラベルは低層の信頼済み直接呼出しとMCP境界を区別し、実providerではモデル申告を model_claim に降格。F07 未測定経路は候補比較に残す、F08 の自己申告による reversible は助言に限定し実行時 host で認可。Kimi など権限・証拠監査を反映。DeepSeek の資源配分案とPerplexity/iAsk のモデル候補は測定計画の参考、外部数値未検証。Qwen の学習12/評価24は別ファイルに保存、モデルの実測評価未実施。Publer 一部、Buffer/MiniMax 今回未返却、恒久的禁止・再発注必須としない。以前のMiniMaxを保全し内部補完。外部原本はハッシュ記録のみ（署名付きURL等の不必要な再共有なし）。

## 実装
一般 capability Medium（既存 fixture 契約併存）、myai2_capabilities/myai2_run の2 MCP、実provider/registry/router/アダプタ結線、repo別workspace/スナップショット、元8＋旧追加2維持、実行と目標受入を分離、実行根拠をローカル永続化しGitHubには要約hashのみ。Node→Python→Git 同一artifact受渡しの独立集計。UTF16、厳密比較、権限・root、証拠失敗、成果衝突、学習保存/再読・依存、数値採点、モデル実体確認、F8、46正本カタログと旧キー互換、配備のrepo/拡張子/ツール数制約、machine-qa を更新。既存成功・3 Long-term・受入条件・Python本体・認証等保持。古いcacheでrepo未記録のものは削除せず、オンライン再取得で検証後新キャッシュを使用。低層検証関数は入力の独立性を認証するわけではない。

## 実行証拠
Linux Node v22.16.0 / Python 3.13.5: final-results.json 76コマンド exit0（構文、単体、模擬GitHub実MCPプロセス、通信self-test）。別途外部Z.ai再現、実アダプタ 46: PASS7/FAIL13/NOT_RUN26。Node/Python/Git shared artifact A=12/B=3 PASS、合成2,578,890文字被覆成功（意味理解未検証）。モデルinventory UNVERIFIED、実LLM NOT_RUN。machine-qa-linux.json を参照。既存46のGUI/SDK完全機能、実Windows、実モデル推論/選択/学習改善、融合と多AI継続は未達。ローカルモデルの重み・ライセンス・VRAM・実コンテキストを独立検証せずに完成扱いしない。配備コードはLinux構文・関連試験、実Windows設定切替・rollback は未検証。

## 次の実行
#12の3既存Mediumを再開対象とする。Capability contract を追加し既存の実行候補と併存。Windowsで旧登録を保全したupgrade→machine-qa→AnythingLLM Agent Skills Refresh→実LLM選択/実務/失敗記録/再開。新規Issueなし。実機で得られた失敗だけを必要な範囲で修正し、実46機能・複合実務・モデル融合/知的能力改善・多AI運用へ継続。Acceptance 48の文言および既存4チェックを維持。全PR/Issue完了は未認定。

三総本山の専門視点による事前査読：目的保全・既存互換・権限/証拠・実務品質・初回導線を照合。内部視点は同一ChatGPTで別モデル独立審査とはみなさない。返却原本を未検証のまま採用しない。公開・課金・権限変更なし。
