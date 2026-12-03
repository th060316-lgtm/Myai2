# 判断改善とAnythingLLM強化候補
Parent-Long-term: #3（このファイルは目標階層の新規層ではない）
DeepSeek M3-A：3方式・12条件の設計を部分採用。根拠のないスコア、未知＝一律保留、自己申告による実測認定を採用しない。8軸の範囲比較、依存グラフによる部分再計算、判断記録の永続化を追加。学習はデータに限定し、コード自己改変なし。
Qwen M3-B：24ケースの構成を採用し、L02総和のみ検算、L07/EV11の一律承認、EV05の未確認個人情報禁止、EV06の原因断定を訂正。学習用12と評価用12を別ファイルに保持。評価キーをモデルのプロンプトに送らない。評価問題は公開された開発用ケースであり、真の未知事例は別途保持が必要。選択肢正答とJSON形式は機械測定、理由・具体的成果品質・独立実行は別評価。
Perplexity S3-A：7モデル候補。Ollama公式の現在表示 qwen3:8b 5.2GB / 40K、gpt-oss:20b 14GB / 128K。GPT-OSS-Swallow-20B-RL-v0.1は公式に32K超の訓練・評価なし。8GB VRAMでの収容・速度は実測依存。既存モデルを保持し、利用可能なローカルモデルを同一設定で比較する。クラウド版・追加課金は対象外。
出典: https://ollama.com/library/qwen3 , https://ollama.com/library/gpt-oss , https://huggingface.co/tokyotech-llm/GPT-OSS-Swallow-20B-RL-v0.1/blob/main/README.md , https://docs.anythingllm.com/setup/llm-configuration/local/ollama
Node実行: node decision.test.mjs。judgment-bench.mjs は標準入力JSON {"models":["実際に導入済みの名前"],"report":"新規ファイルのパス","context":8192,"output":2048}。ベースはループバックのみ。ダウンロードや既存モデル変更は行わない。12ケース×2条件を順次測定、1ケースごとに結果保存。実モデル実測は未実施。
既存#5の集計成功、既存MCP設定、#6の通信を保全する。今回の判断モジュールは推論補助候補であって、権限・上位Acceptanceの強制エンジン完成ではない。実モデル評価・回帰・新規未使用ケース、判断が実務へ結びついた証拠が必要。
