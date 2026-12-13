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

## 2026-12-14: 原文意図・公開前受入・実ソフト工程

`run(job, {originalGoal, intent})` はplanner生成jobとは独立した信頼済み呼出元のtask契約を受け付ける。`intent` はbuilt-in taskと同じ形（goal/source/output/kind/group/value/count/reference/keyField/compareFields/edits/format）で、goalはoriginalGoalと一致する必要がある。plannerのjobを単にコピーしてintentへ渡しても独立検証の証拠にはならない。指定された対象・操作・列・編集等がjobと異なれば、技能を実行する前にBLOCKED。公開前にもintent原本から別計算し成果を照合する。intent・originalGoalはcheckpointへhashで結び、変更された原文で過去実行を再利用しない。

自然文からの汎用意味適合は呼出元が提供する `verifyIntent({originalGoal,job,intent,sources,context})` で検証できる。sourcesは権限/サイズ/境界を検査した実原本の `{role,path,sha256,format,data}`。`requireIndependentIntent:true` は契約またはverifierの欠落を拒否する。`verifyArtifact({originalGoal,job,intent,value,path,kind,sources,context})` は公開直前に実行され、falseならファイルを生成しない。両callbackは信頼済みホストの登録関数であり、モデル生成の真偽値をそのまま受入に使わない。`work.intent.verify` を既存ホスト権限へ登録する。

custom `accept` がある場合も公開前検査を省略しない。verifyArtifact指定時は同callback、それ以外は `accept({phase:'before-publication',job,results,artifacts:[],proposedArtifact:{path,kind,value},context})` のtrueを必要とする。最終acceptは従来どおり公開後のartifactsを受け取る。従来のファイル存在を検査するcustom acceptはphaseを分岐するかverifyArtifactを提供する。公開後にfalseを返してから取り消す方式ではない。host skills自体は信頼境界内であり、自由なJavaScript関数をOS sandbox化したという意味ではない。

`state.intentEvidence.mode` は独立task契約=`independent-task`、ホストverifier=`host-verifier`、jobのみ=`job-only`を区別する。これはどの検証経路を実行したかの記録であり、callbackの意味判定精度を証明する認証ではない。callbackの独立性/正解率は別途評価する。既存のjob-only集計・照合・編集は保全する。

`process-lease.cjs` は完成済みclaimのhardlinkによる原子的公開、owner process birthとPIDの照合、死んだclaimを削除しない世代交代を共通化する。生存ownerは年齢で奪わない。旧版の空/破損lockは `LEASE_RECOVERY_REQUIRED` とし、全owner停止をホスト側で確認後に復旧する。新規の空lock発生窓を除去した。Linuxの実process中断＋12競合で1owner/11busyを検証、WindowsのStartTime/hardlink経路は未実行。保存先filesystemはhardlink対応が必要で、非対応時に危険な旧方式へ黙って戻さない。

実ソフト工程の再現：

```text
node 開発版/work-software-demo.mjs <新規出力ディレクトリ> <探索済みPython実行ファイルの絶対パス>
```

実プロジェクトのsoftware-catalog.json（46件）をNodeで読み、Python SQLiteで独立に列選択/ID順序整列し、別Python技能でHTML化、Node側で全行・全フィールド・HTML escapingを照合してから公開する。2工程で停止後、新executorで再開し4工程で受入、再送時0工程再実行。保存証拠は `実証/20261214-M2-2/software/RESULTS.json` とHTML。合成原本ではないがホスト作成plannerであり、未知目的の実LLM計画、46アプリの実起動、Windows実機、Astra超越を実証したものではない。
