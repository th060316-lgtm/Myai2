# 言語・会話・長文処理の強化候補
- myai2_language: 29件のオリジナル日本語用語・読み・定義・用例の検索。モデル重みや tokenizer の変更ではない。
- myai2_context: fullを既定として保持。compactは目次と実務データのみ。myai2_sourceで同一snapshotの正本を部分取得（Mediumの検証期待値のみ従来どおり非提示）。トークン上限自体は変更しない。
- myai2_execute: 実行時の列候補と引数の意味を提示、誤りに診断と候補を付ける。自動で正解に置換しない。
- language-bench.mjs: ローカルOllamaの導入済みモデルを指定して3種類の同一課題を計測。語彙・会話は人間または独立評価が必要。JSON課題は厳密比較。出力トークン・時間・実行中モデル情報を保存可能。
- 強化モデル候補: qwen3:8b, qwen3.5:4b, qwen3.5:9b。モデルが実際に稼働できるか・日本語品質・Tool能力は実測で判断。モデルをダウンロード済みとは扱わない。
- AnythingLLMの現在の内蔵モデルは残し、Ollamaプロバイダーの別workspace等で比較する。モデルのコンテキスト窓・実行時のnum_ctx・出力上限は別概念。8Kから16K/32Kへ測定しながら増やす候補であり固定必須条件ではない。VRAM不足ならコンテキスト、量子化、モデル、CPUオフロードを比較する。
例: node language-bench.mjs --model qwen3:8b --context 8192 --output 2048 --report baseline.json
実機で確認すべきもの: 6 MCPツール、実モデルの再試行・実記録、語彙・対話品質、トークン計測。既存の実動目標は維持する。
公式資料: https://docs.anythingllm.com/import-custom-models / https://docs.anythingllm.com/mcp-compatibility/desktop / https://docs.ollama.com/context-length / https://ollama.com/library/qwen3 / https://ollama.com/library/qwen3.5
