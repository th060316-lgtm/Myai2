# 初回実動候補

この実装は一つの実務パターンの検証用であり、製品全体の完成条件ではない。GitHub正本を読み取り、ローカルLLMの提案を制限付き実行器で実行し、Mediumに定義した期待結果と実測結果を別処理で比較する。自己申告を合格根拠にしない。

## 実行
Node.js（fetch・ES modules対応）、認証済みGitHub CLI、ローカルのOllama互換HTTP APIと使用可能なモデルがこの候補の依存。具体バージョン・配置・モデルは固定しない。GitHub接続が必要な実動とオフラインの単体検証は別である。

```
node core.test.mjs
node run.mjs --repo OWNER/REPO --major PR_NUMBER --register-subissues 2,3,4
```

登録オプションの番号はMyai2の今回作成した子Issueの例。指定された既存IssueのParent-Projectを確認してからネイティブSub-issue登録を試みる。登録済みなら省略する。モデルを明示する場合は --model、URLを変更する場合は --ollama-url。PRコメント書込をしない試験は --no-record。スクリプトはMajorを起点に親を取得し、一つのACTIVE Mediumを参照する。Smallは実行時にモデルが決める。成功でもIssueやPRを自動閉鎖しない。

## 確認範囲
初期ケースは数値の集計。使用可能な操作はgroup_sum/group_count。任意のOSコマンドをモデルに実行させない。別ケース、複数AI、自己学習、完全オフライン、Windows実機は未検証。失敗時は未達、試行、次の判断を記録する。接続失敗など実行前の失敗は標準エラーへ出力される。
