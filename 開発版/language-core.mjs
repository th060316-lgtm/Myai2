const TERMS=[
  [
    "語彙",
    "ごい",
    "言語で使用する単語や表現の集合。",
    "語彙の知識と文脈に応じた言葉の選択は別の能力。",
    "言語 単語 表現"
  ],
  [
    "文脈",
    "ぶんみゃく",
    "発言や文章の意味を決める前後関係・背景。",
    "前の発言の条件を維持して答える。",
    "会話 コンテキスト"
  ],
  [
    "含意",
    "がんい",
    "明示されていなくても発言や論理から導ける内容。",
    "含意を検討しても未確認の意図を事実扱いしない。",
    "意図 推論"
  ],
  [
    "語用論",
    "ごようろん",
    "言葉が実際の使用場面でどのような意味を持つかを扱う分野。",
    "質問と命令、例示と確定条件を区別する。",
    "会話 意図"
  ],
  [
    "多義語",
    "たぎご",
    "文脈によって複数の意味を持つ語。",
    "「モデル」はAI、模型、理論などを指し得る。",
    "語彙 意味"
  ],
  [
    "照応",
    "しょうおう",
    "代名詞や指示語が別の表現を指す関係。",
    "「それ」が何を指すか前の発言から判断する。",
    "会話 指示語"
  ],
  [
    "因果関係",
    "いんがかんけい",
    "ある事象が別の事象を生じさせる関係。",
    "相関だけでは原因を確定できない。",
    "分析 原因 結果"
  ],
  [
    "反証",
    "はんしょう",
    "命題が成り立たないことを示す証拠や論証。",
    "実際の主張を対象とし、別の主張を作らない。",
    "検証 反論"
  ],
  [
    "仮説",
    "かせつ",
    "証拠によって検討される暫定的な説明や予測。",
    "観測前に確定事実としない。",
    "分析 未確認"
  ],
  [
    "補助仮定",
    "ほじょかてい",
    "分析を進めるために暫定的に置く条件。",
    "結論が依存する仮定を明示する。",
    "分析 条件"
  ],
  [
    "境界条件",
    "きょうかいじょうけん",
    "ある結論や仕組みが成立する範囲を決める条件。",
    "一つの環境の成功を全環境へ一般化しない。",
    "検証 条件"
  ],
  [
    "機会費用",
    "きかいひよう",
    "ある選択によって諦めた次善の選択肢の価値。",
    "修正に使う時間は別経路に使えなくなる。",
    "経済 時間 資源"
  ],
  [
    "局所最適化",
    "きょくしょさいてきか",
    "一部分の改善を優先した結果、全体目標を損なうことがある状態。",
    "バグ修正の価値を上位目標への寄与で測る。",
    "判断 目標"
  ],
  [
    "制度",
    "せいど",
    "行動や権利義務を規定する社会的な仕組み。",
    "規則と実際の執行結果を区別する。",
    "社会 政治 法律"
  ],
  [
    "誘因",
    "ゆういん",
    "主体が特定の行動を選びやすくなる理由や条件。",
    "報酬だけでなく費用や代替手段も分析する。",
    "経済 行動"
  ],
  [
    "外部性",
    "がいぶせい",
    "行動の効果が取引当事者以外にも及ぶこと。",
    "第三者への便益や損失を含めて評価する。",
    "経済 社会"
  ],
  [
    "主体性",
    "しゅたいせい",
    "本人が判断し選択し行動する性質。",
    "属性だけで意思決定能力を否定しない。",
    "社会 権利"
  ],
  [
    "整合性",
    "せいごうせい",
    "複数の記述や条件が矛盾せず対応する性質。",
    "最終目標と実装の整合性を確認する。",
    "仕様 検証"
  ],
  [
    "回帰試験",
    "かいきしけん",
    "変更によって既存の正常な動作が損なわれていないか調べる試験。",
    "新機能と既存機能の両方を確認する。",
    "QA テスト"
  ],
  [
    "再現性",
    "さいげんせい",
    "同じ条件や手順で結果を再び得られる性質。",
    "モデル、入力、設定、結果を記録する。",
    "証拠 検証"
  ],
  [
    "コンテキスト窓",
    "こんてきすとまど",
    "モデルが一度の処理で参照できるトークンの範囲。",
    "入力、履歴、ツール応答、出力に使う枠を区別する。",
    "トークン 長文 記憶"
  ],
  [
    "トークン",
    "とーくん",
    "モデルがテキストを処理する単位。",
    "一文字や一単語が常に一トークンとは限らない。",
    "語彙 コンテキスト"
  ],
  [
    "量子化",
    "りょうしか",
    "モデルの数値表現の精度を下げて保存・実行資源を削減する手法。",
    "メモリ消費と精度の変化を実測する。",
    "LLM GPU モデル"
  ],
  [
    "検索拡張生成",
    "けんさくかくちょうせいせい",
    "検索で取得した外部資料を参照して文章を生成する方法。",
    "RAGは資料を補うがモデルの重み自体を更新しない。",
    "RAG 語彙 知識"
  ],
  [
    "引数",
    "ひきすう",
    "関数やツールの呼び出し時に渡す値。",
    "列名を求める引数には計算式でなく実在する列名を渡す。",
    "Tool MCP 関数"
  ],
  [
    "スキーマ",
    "すきーま",
    "データの構造、型、項目の定義。",
    "候補の値がスキーマと実データに適合するか検証する。",
    "Tool JSON 型"
  ],
  [
    "上位目標",
    "じょういもくひょう",
    "下位の作業が貢献すべき目的。",
    "作業完了と上位目標達成を区別する。",
    "Project Medium Small"
  ],
  [
    "証拠",
    "しょうこ",
    "命題や結果を支持・反証する観測や記録。",
    "実行ログとAIの自己申告を区別する。",
    "検証 実測"
  ],
  [
    "条件分岐",
    "じょうけんぶんき",
    "条件の違いによって異なる処理や結論を選ぶこと。",
    "未知条件の違いで結論が変わる場合は分けて考える。",
    "分析 判断"
  ]
];

export function columnGuide(rows){
 const keys=rows.length?Object.keys(rows[0]).filter(k=>rows.every(r=>r&&Object.hasOwn(r,k))):[];
 return {groupFields:keys.filter(k=>rows.every(r=>typeof r[k]==="string")),numericFields:keys.filter(k=>rows.every(r=>Number.isFinite(r[k]))),meaning:{group:"既存の文字列列名",value:"group_sumで合計する既存の数値列名。計算式・答え・数値そのものではない",reason:"選択理由",goalContribution:"上位目標への寄与"}};
}

export function diagnosePlan(rows,plan){
 const c=columnGuide(rows);
 if(!plan||!["group_sum","group_count"].includes(plan.action))return {valid:false,field:"action",allowed:["group_sum","group_count"]};
 if(!c.groupFields.includes(plan.group))return {valid:false,field:"group",received:plan.group??null,allowed:c.groupFields};
 if(plan.action==="group_sum"&&!c.numericFields.includes(plan.value))return {valid:false,field:"value",received:plan.value??null,allowed:c.numericFields,explanation:c.meaning.value};
 return {valid:true};
}

export function lookupTerms(query,limit=6){
 if(typeof query!=="string"||!query.trim())throw Error("検索語を指定してください");
 const q=query.normalize("NFKC").toLowerCase().trim();
 const parts=q.split(/[\s、。・,，/]+/).filter(Boolean);
 const entries=TERMS.map(([term,reading,definition,example,tags])=>{
 const n=term.toLowerCase(), t=(term+" "+reading+" "+tags).toLowerCase();
 const score=(q.includes(n)?20:0)+(n.includes(q)?10:0)+parts.reduce((s,p)=>s+(t.includes(p)?3:0),0);
 return {term,reading,definition,example,score};
 }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score);
 return {source:"Myai2 original glossary (reference, not model training)",total:entries.length,entries:entries.slice(0,Math.max(1,Math.min(20,Number.isInteger(limit)?limit:6))).map(({score,...e})=>e)};
}

export function sourcePage(text,offset=0,characters=3000){
 if(typeof text!=="string"||!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(characters)||characters<1)throw Error("Invalid source page");
 const points=Array.from(text), size=Math.min(characters,16000);
 if(offset>points.length)throw Error("Offset beyond source");
 const end=Math.min(points.length,offset+size);
 return {text:points.slice(offset,end).join(""),offset,end,totalCharacters:points.length,nextOffset:end<points.length?end:null,unit:"Unicode code point; not token count"};
}
