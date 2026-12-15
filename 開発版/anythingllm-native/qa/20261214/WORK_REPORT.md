# Myai2 4 Major統合結果 — 2026-12-14

既存4 PRへ実装・試験・証拠を保存した。#37には#26/#33の所有ブランチを履歴付きで統合し、#22も加えた隔離候補を検証した。元Acceptance Gateは変更せず、**全4本とも元Major能力の完成は未達・draft維持**とする。実装部分の条件付き受入と、元Gate達成・mainマージを分離する。

## 成果と判定

| PR / 唯一の親 | 今回の実装・実証 | 未実証 / 元Gate |
|---|---|---|
| #22 / #15 | 既設local runtimeとdigestに束縛した全親比較、空oracle拒否、別採点、創造性と客観点の分離、能力軸・保持退行・比較条件・資源unknown、独立codec検算、shard出力/Windows用発行経路改善 | 許可済み実モデル不在。実load/inference、能力融合・知識移転の向上、実干渉忘却・利用条件・Windowsは未達 |
| #26 / #16 | 元目的とplanner jobを分離し、実source/列/操作/出力を公開前に別照合。wrong:999拒否と代替修正、意図付きresume、process lease。実46件カタログのNode→Python SQLite→HTML→Node全項目照合、停止・再開・再送 | 実LLMによる未知目的計画、Windows46アプリ稼働、Astra比較は未達。46レコード処理を46ソフト稼働としない |
| #33 / #18 | 原文全文SHA付きモデル読解resume、空結果/原文span/被覆検査、別verifierを通す構造化意味索引を既存条件・例外・訂正・関係追跡・横断編集へ接続。部分結果/unknown。実tokenizer大容量再実証 | fixture読解と別の手動正解による経路検証。実LLMの一般文書理解・因果品質・Windowsは未達 |
| #37 / #19 | AnythingLLM同一server内の目的検査・local reader/verifier・記憶・証拠・再開、要求ID再送、planner診断と通常chat復帰。共有lease、完全性検査/旧版保全付きrelease更新・rollback、実core HTTP/SQLite接続 | Windows/NTFS・Desktop実配備/更新/復旧、実モデル判断、実RAG回答・agent実務完遂、描画UIは未達 |

Projectは#14。横断依存を複数親にしていない。#22は独立、#26/#33は順不同で先行、#37は両者に依存する。これは実装部分を受け入れる場合の候補順で、元Gateの完成宣言ではない。mainマージ・安定版昇格は行っていない。

## 検証結果

| 実行対象 | 結果 | 証拠の範囲 |
|---|---|---|
| 4 PR隔離統合Node回帰 | 136/136、fail0、skip0 | 既存と新規のrunner/test単位。実能力全体の完成判定ではない |
| Python whole-model融合 | 17/17 | 合成重み、公式Safetensors読込 |
| Python shard融合・独立codec | 10/10 | 有限FP16 63,488表現をNumPyと照合、有限BF16 65,280表現と独立丸めベクトル |
| tokenizer回帰 | 28チェック成功 | 実tokenizer取得成功の代用ではない |
| 既存公式Qwen tokenizerで大容量再実測 | 4,158,164実raw tokens | 5,078,970 code points。全文規則処理の対象5,715件、合計2,852,607、訂正769件と独立期待値一致。一般意味理解やnative有効長の証拠ではない |
| #37最新版 実core HTTP + SQLite | 9/9 | 実chat/DB/include/再起動/日本語引用/scope/reset、通常provider故障経路、agent DB/handshake。agent完遂ではない |
| #37最新版 fixture planner/意味経路 + 実core | 12/12 | 実ファイル生成、DB、再起動resume、planner故障/復帰、誤列の公開前拒否/訂正、local readerと別verifier、読解再利用、原文変更時のstale拒否 |
| 4 PR隔離統合 実core HTTP / fixture経路 | 9/9 + 12/12 | #22のbackend変更を含む別overlayでも再確認 |
| SQLite初期化 | 41 migrations成功 | 今回の新規隔離DB |
| Frontend build | 成功、28.06秒 | 描画UIではない。Chromium wrapperのみ存在し実バイナリ欠如でlaunch失敗 |
| 実ソフト連携 | 46レコード・4工程、pause/resume/再送検証 | host計画。観測ユーザー介入0はこの実証だけ。未知目的へのLLM判断ではない |

HTTPのモデルinventory・planner・reader・verifier応答はfixtureである。実サーバー/実DB/実ファイルを使った事実と、実モデル理解を使っていない事実を両方保持する。訂正計画への切替もfixture制御であり、実モデルの自律再計画とは報告しない。要求ID再送はhost APIが同じIDを供給した範囲の契約であり、全HTTP clientのnetwork retry同定を保証しない。

`RESULTS.json`、両overlay manifest、`tested-source-hashes.json`、各log/HTTP JSONが検証対象を結ぶ。`pr37-*`は#26/#33統合済み#37、`four-major-*`はさらに#22を加えた隔離候補。GitHub通常push認証がなかったため、接続済みGitHubコネクタでcommitを再作成し、**各tree SHAが検証済みlocal treeと完全一致**することを反映前に検査した。作者・時刻等のcommit header差によりlocal SHAとGitHub SHAは異なる。正本の参照はRESULTSのgithubCodeCommitsを使用する。証拠保存用の後続commitはruntimeコードを変更しない。

## 外注成果の採否と独立反証

添付Manifest42件は全一致。156原本の整理・欠落コード復元・既済み反証は承継し、無意味に再実施しなかった。Gemini/Grok候補9ファイルをそのまま貼り付けず、能力軸・比較・意図照合・技能連携・関係根拠・配備の有用部分を既存実経路へ統合した。Mistral本文のみ受領、未受領の別6成果物を受領/実行済みとしない。

独立QAは所有コードを編集せず反例を再現し、所有担当が修正した。

- 意味索引が自己申告emptyChunksを信頼すると空の読解範囲を検証済みにできた。実claimsから判定するよう修正し回帰追加。
- release health check後にコードを変更すると壊れた版へcurrentが切り替わった。health後に全byteを再検証。
- 同様のmanifest変更も再現。installed manifestそのものの完全性を再検証。
- 統合時、共有leaseを明示依存とimport closureが二重収録しoverlay生成がEEXIST。byte一致なら一度だけ収録、差異なら拒否し、完成overlay生成・hash・importを検証する回帰を追加。
- root側の拡張HTTP試験が正しい`BLOCKED`を`FAILED`と誤期待した初回失敗は保存。runtimeの状態契約に合わせ試験を訂正し、公開前拒否理由とファイル未生成を検証、最終12/12。
- #22で既存PID一時領域衝突を再現し、#26の既済み隔離試験修正を再利用。初回失敗logと最終成功logを保持。

制作では既存実装への接続と原本保全、管理では元Gate/権限/証拠境界、営業では日本語の実目的・成果物・手戻り/介入を評価した。外注・内部担当・実在ユーザーの評価を混同しない。実ユーザー試験は未実施。

## 再現・再開

公開core基準は`758d816c9805a206d82df1b050a06020caad651b`。取得済みcore/依存を隔離コピーし、実データ/実インストールを対象にしない。`prepare-overlay.cjs`の実物検査とmanifestを使う。実行した回帰コマンドは次の範囲。

```sh
MYAI2_UPSTREAM=PINNED_CORE node --test 開発版/*.test.mjs 開発版/*.test.cjs 開発版/anythingllm-native/*.test.cjs
python fusion-model-test.py
python fusion-stream-test.py
python tokenizer-measure.test.py
```

Pythonは開発版内で実行し、実際に利用できるnumpy/safetensors/tokenizersを探索して利用する。今回のPython3.12.16、Node24.24.0、Linuxは試験条件であり製品の唯一の条件ではない。Windows PowerShellでは環境変数とtest path列挙をその環境の構文に置換する。未指定の配置や版を固定しない。

実core用にはqa/README.mdの隔離手順と、`MYAI2_QA_DISPOSABLE=1`、`MYAI2_QA_CORE`、`MYAI2_QA_OUTPUT`を使う。起動は隔離環境内部に限定し、offline-guardでnon-loopback通信を拒否、telemetryを無効化した。生成overlayは16ファイル、全hashを記録した。

次の能力実証は、許可済み実モデルのある環境で実parent/candidate評価・未知目的の完遂・一般文書理解を実行し、Windows実行可能環境で実core/UI/配備更新復旧を確認する。モデル取得・学習・ユーザー実機変更は今回禁止なので実行していない。利用不能部分だけを未達として切り分け、実装と可能な検証は進めた。

新規Issue/PR、main merge、Stable昇格、追加課金、モデル取得/学習、ユーザー実機変更はなし。mainは`6e35f426a294d4127baf352ad9f79b3c0a92e993`を維持。マージ候補の実装差分・残余は上表と各PRの最新Tactical Checkpointから判断できる。
