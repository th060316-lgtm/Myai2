# M3-2.1 / 個人製作者の制作手法転用 — 台本・音声・字幕工程

## 獲得した手法
YMM4の公式FAQに記載された話者名とセリフのCSV、TSV、TXT台本方式を独立実装し、既存の音声クリップをFFmpegで統一したPCMに変換する。音声の実フレーム数に基づくタイミングからSRT/VTTを生成し、話者・セリフ・個別クリップ・時刻と元データの証拠を保持する。単に起動や登録をするのでなく編集可能な成果を作る。YMM4固有の音源、キャラ素材、プロジェクト形式を取得・再配布しない。Shotcutなどの字幕インポートと組合せる経路であり、GUI実動は未確認。
参考（確認日2026-12-15）:
- 饅頭遣いのおもちゃ箱、台本ファイルをもとにボイスアイテムを追加する: https://manjubox.net/ymm4/faq/editing/台本ファイルをもとにボイスアイテムを追加する/
- Shotcut features: https://www.shotcut.org/features/
- FFmpeg documentation: https://www.ffmpeg.org/ffmpeg-all.html

## 実行
既存Pythonを選択し、既存FFmpegの場所を探索。ユーザーが認めた台本と対応順のローカル音声のみを対象にする。追加ソフト導入、PATH/レジストリ変更なし。例（名前・配置・設定値は例）:
    python creator-dialogue.py 台本.csv 新しい出力フォルダ --clips 1.wav 2.wav 3.wav --preview
    python creator-dialogue.py --help
    python creator-dialogue-test.py -v
--ffmpeg で実際の実行ファイルを明示可能。--format/--encoding/--sample-rate/--channels/--gap-ms/--timeout は可変。UTF-8 BOMありなし、ヘッダーなしCSV/TSV、話者「セリフ」形式TXTを扱う。入力音声を自動生成・取得する機能ではない。複数行セリフの原文は台本とtimelineに保持、字幕の改行は空白へ変換する。
出力: script.csv, clips/*.wav, narration.wav, subtitles.srt/.vtt, timeline.json（入出力SHA、タイミングとフレーム数）、任意preview.mkv（音声+字幕、映像なし）。新規フォルダへ生成する。再編集は台本・個別素材を使用して別の出力へ再実行可能。Shotcutでは音声を配置して字幕ファイルを読み込む。読み込める形式は公式資料に基づくが今回GUI未検証。

## Evidence
Linux Python 3.13.5 / FFmpeg 7.1.5 / FFprobe。実コマンドで3/3 tests PASS、py_compile PASS。日本語CSVの引用・コンマ・複数行、TSV/TXT、異なる8/16/48kHzの音声、125msの無音、字幕の実抽出、元データ不変、既存出力拒否、破損入力時の未公開を確認。3音声の出力54000 frames、48kHz、1125ms。字幕区間0–250、375–875、1000–1125ms。FFprobeで音声と字幕ストリーム確認。合成波形の試験は言語音声品質の証拠ではない。
追加実制作: 既存eSpeakでオリジナル英語台本3行をローカル音声合成。
Narrator,A short script can become a reusable audio project.
Editor,Each line keeps its own clip and subtitle timing.
Narrator,Change the script and render again without losing the sources.
各行を espeak -v en -w FILE.wav TEXT で生成、--preview で処理。505700 frames / 48kHz、字幕0–3189、3309–6716、6836–10535ms、FFprobe duration 10.535s, pcm_s16le, subrip。実音声・字幕成果をローカルに生成し読み戻した。生成メディアはリポジトリに同梱せず再現手順を記録。eSpeakは例の音声素材作成にのみ使用し製品依存にはしない。
試験済みblob: c4717df9f91ab0728af476d07ebd74e3c099bc8b, 636a2ccfceacca03dc2c530b989e8f764acbf079。

## 未達
これは個別技術を実成果に転用した初期実装であり、個人製作者の技術全般の獲得、Myai2による自律的資料読解・手法選定・実行、未使用の別分野への転用、Windows実機、YMM4/Shotcut実機、46能力回帰、自然な日本語合成音声の品質を証明しない。元M3-2 Gateは変更しない。次は実制作工程の自律選択・実行への接続、実際の別分野（例：図版・文書／制作テンプレートの移植）で独立検証、権利・環境探索・品質評価をLT4/LT5と連携。旧4 Majorや#21を再構築しない。
