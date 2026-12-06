# 自律実務ランタイム候補（PR #26）

`work-executor.mjs` は旧 `core.mjs` の集計・照合・安全な書込、`document-core.mjs` の編集・文字デコード、`software-adapters.mjs` の46技能カタログを再利用する。同一Nodeプロセスから直接呼べる。MCP・ネットワーク・追加パッケージ・shellは不要。

## 直接API

```js
import { createWorkExecutor } from './work-executor.mjs';
const executor = createWorkExecutor({
  storageRoot: '/host-owned/state', allowedRoots: ['/host-owned/work'],
  context: { ids: {project:14,longTerm:16,major:26,medium:'M2-2.1'}, snapshot:'trusted-goal-hash' },
  authorize: async ({operationId,input,context}) => trustedHostPolicy(operationId,input,context)
});
const result = await executor.run({
  goal:'部門別に金額を集計し報告する',
  source:'/host-owned/work/input.csv', output:'/host-owned/work/report.json'
}, {id:'job-001',maxSteps:2}); // PAUSED after two verified stages
const resumed = await executor.run(sameJob, {id:'job-001'});
```

`authorize` は明示 `{allowed:true}` のみ許容。storageRoot・allowedRoots・contextは信頼済みホスト設定であり、モデルや文書から生成しない。`work.run`、`work.source.read`、`work.aggregate.transform` / `work.reconcile.transform` / `work.edit.transform`、`work.artifact.publish`、`work.artifact.verify` を実ホストポリシーへ登録する。生成物は原本と別パス。既存の異なる出力は上書きしない。出力親ディレクトリは予めホストが用意する。

`run()` はACCEPTED / PAUSED / BLOCKEDと完了段階・検証試行・SHA256付き成果物・未解決理由・介入/拒否/代替数を返す。新規実行前の入力・権限・計画エラーはthrowし、開始済みの失敗はBLOCKEDとして再開記録を残す。`inspect(id)` は記録を読む。

## 目的からの工程発見と検証

標準の自然文ディスパッチは表集計・記録照合・文書編集の3領域に対応する。kind省略時に目的から領域を選択し、読込→変換→成果公開を自律導出する。照合は2原本を読む。明瞭な1文字列列・1数値列の場合、集計列も自律選択する。曖昧な列を恣意的に決めない。

| job入力 | 追加条件 |
| --- | --- |
| 共通 | goal, source, output, format任意（json/csv/text、自動判定） |
| aggregate | group/value任意、count:trueで件数集計。列が曖昧な場合は指定が必要 |
| reconcile | reference, keyField, compareFields、referenceFormat任意 |
| edit | edits: [{find,replacement,all?}] または [{start,end,replacement}]、spanはUnicodeコードポイント |

実行器と別実装の検算で技能出力を確認する。公開直前にも原本から独立解を再計算し、モデル計画の自己整合だけで誤成果を公開させない。ファイルを別読込して内容とSHA256を確認し、最終受入も原本基準で再検証する。

## 共通拡張契約

ホストの `planner(job,{skills,softwareCatalog})` は `{steps:[{id,routes:[{skill,input}]}]}` を提案する。`{$step:'previous-id'}` で前工程結果を参照する。各工程は最大12候補を順に実行・独立検証し、失敗した経路から別経路へ移る。planは操作権限を持たず、未登録技能は実行できない。

`skills:[{id,execute(input,{job,context,signal}),verify({input,result,job,context}),idempotent?}]` は信頼済みホストが登録する。verifyはtrueのみ合格で、モデルは検証コードを提出できない。追加ソフト・分野の技能を同じ契約へ接続可能。46項目の検出/スモークテストを実仕事の達成と取り違えないため、カタログの列挙と実作業技能の登録は分けている。既存アダプタは保全し、新規ソフトの任意shell実行を自動許可しない。

未知領域の自由計画はホストplannerと独立した `accept({job,results,artifacts,context})` が必要。acceptを指定した場合、受入責任はその信頼済みホストへ移る。真偽を実証できないモデル出力だけでaccept:trueを返さない。この拡張性は全46アプリや未知課題の実能力を実証したという意味ではない。

## 記録・停止・再開

各技能の直前と試行終了後に、排他ロックとatomic renameで記録する。明示停止はmaxStepsまたはAbortSignalで段階境界に停止する。AbortSignalは長時間技能へも渡すが、技能側が対応しなければ実行途中の強制終了は保証しない。

新インスタンスでも同じjob・context・rootsのときに再開し、既完了段階の原本/成果を再検証する。入力・出力・権限contextの変化はBLOCKED。実際のプロセス中断後は終了PIDのロックを回収し、idempotent:trueの技能だけ再試行する。非冪等な外部副作用は勝手に再実行せず、ホストによる実際の副作用照合・復旧を要する。保存先は同一ホストの私有領域を前提とし、敵対的な同時ファイル改変に対するOS隔離サンドボックスの代替ではない。

## 実証と残条件

`node --test 開発版/work-executor.test.mjs`、`node 開発版/work-executor-demo.mjs <新規保存ディレクトリ>`。保存済み3成果物・独立解・原本hash・実行ログは `実証/20261206-M2-2/`。

隔離Linux Node v24で実ファイル操作を実行した。標準3領域の目的→工程→成果物、誤実行拒否と代替、停止/再開、実プロセス中断復旧、権限拒否を確認した。入力内容は合成資料であり、実モデルの自由計画能力・Windows実機・46アプリ実仕事・未知課題の完遂・GPT-4o/Astra超越は未検証。Major全体のAcceptance Gateは引き下げない。
