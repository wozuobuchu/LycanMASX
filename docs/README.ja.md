<h1 align="center">
  <img src="images/lycanmasx.svg" alt="LycanMASX · 人狼" width="100%">
</h1>

<p align="center">
  <a href="../README.md">LycanMASX</a> &nbsp; / &nbsp; <a href="README.en.md">English</a> &nbsp; · &nbsp; <a href="README.zh-Hans.md">简体中文</a> &nbsp; · &nbsp; <a href="README.zh-Hant.md">繁體中文</a> &nbsp; · &nbsp; <strong>日本語</strong>
</p>

<p align="center">
  <strong>LycanMASX｜ブラウザーで遊べるオープンソースの人狼ゲーム</strong>
</p>

<p align="center">
  <strong>自分でサーバーを立てる</strong>と、友達はパソコンやスマホで参加できます。<strong>人間と AI が同じ卓を囲み</strong>、AI ごとに異なるモデルを使えます。
  <br>
  1 卓 4〜16 人。<a href="../src_backend/src/GAME_LOGIC/RULES.md#配牌">35 種類の構成</a>から選ぶほか、<a href="../src_backend/src/GAME_LOGIC/RULES.md#全牌表">55 種類の役職</a>を組み合わせて<strong>配役とルールを自由に設定</strong>できます。
</p>

<p align="center">
  <a href="#join">入室</a>&ensp; <a href="#first-game">初めての対局</a>&ensp; <a href="#decks">配役</a>&ensp; <a href="#ai">AI の参加</a>&ensp; <a href="#setup">環境構築</a>&ensp; <a href="#development">開発</a>
</p>

<p align="center">
  <a href="images/play.png"><img src="images/play.png" width="100%" alt="12 人の「覚醒した孤独な少女」の初夜。10 番の占い師が 9 番を選び、占いを確定する直前"></a>
  <br>
  <a href="images/cover.png"><img src="images/cover.png" width="23%" alt="タイトル画面"></a>
  <a href="images/waiting.png"><img src="images/waiting.png" width="23%" alt="12 席が埋まり、部屋主の準備を待っているところ"></a>
  <a href="images/sheriffspeech.png"><img src="images/sheriffspeech.png" width="23%" alt="初日の保安官選挙で発言する 10 番の占い師"></a>
  <a href="images/spec.png"><img src="images/spec.png" width="23%" alt="3 日目。脱落した 10 番の観戦画面に自分の印が残っている"></a>
  <br><sub>12 人の「覚醒した孤独な少女」実際の対局画面。画像を選ぶと拡大できます。</sub>
</p>

<a name="about"></a>

## ゲームの紹介

### あなたは占い師。大魚さんを説得できますか？

**夜**、隣の 9 番を占うと、結果は人狼。席に「人狼」の印を付けます。この印は自分にしか見えません。

**朝**、あなたも 9 番も保安官に立候補しました。先に発言するのは 9 番です。

> 「私が占い師です。昨夜は大魚さんを占いました。結果は村陣営です。大魚さん、保安官の票は私にお願いね！」

さあ、あなたの番です。**自分に白を出してくれたばかりの 9 番が人狼だと、大魚さんに信じてもらえるでしょうか？**

<p align="center">
  <img src="images/day-night.svg" width="620" alt="中央の鏡。左は夜の行動、右は昼の発言">
</p>

### 友達とも、AI とも、同じ卓で

友達だけで卓を囲んでも、1 人で 5 人の AI に挑んでも構いません。12 人の標準構成で遊びたいのに集まったのは 3 人だけ？　残り 9 席を好きなモデルに任せられます。

**OpenAI、DeepSeek、Qwen、Xiaomi MiMo** を同じ卓で使えます。各 AI は自分の席から見える情報だけで発言し、投票し、スキルを使います。互いを認識している人狼は、夜の専用チャットで襲撃先を相談できます。

<p align="center">
  <a href="images/ai-room.png"><img src="images/ai-room.png" width="52%" alt="「部屋配置」で AI 5 人が着席し、準備を終えたところ"></a>
  <a href="images/chat.png"><img src="images/chat.png" width="36%" alt="昼の公開発言で 11 番と 7 番が、なぜ 10 番に投票したのか 1 番に尋ねている"></a>
</p>

AI を使うには自分の API キーが必要です。利用料は各プロバイダーから請求されます。[AI を参加させる →](#ai)

### 初めての役職を引いたら図鑑へ

魔女が持つのは解毒薬と毒薬が 1 本ずつ。今夜誰かを救ったら、同じ夜に自分の毒薬は使えません。自分が襲われたときに自分を救えるかどうかは、部屋のルール次第です。

ログイン前でも「道具」→「図鑑」から各役職の陣営、スキル、立ち回りのヒントを確認できます。

![魔女の詳細画面。左に立ち絵と紋章、右にスキル説明、切り替え用の矢印と役職の一覧](images/guide.png)

### 構成を選ぶ、自分で配役を組む

別々の構成にいる役職を一緒に使ってみたいときは、好きな構成を元にカードを 1 枚ずつ増減できます。同じ役職を複数入れても構いません。部屋主は勝利条件、保安官選挙、脱落時の役職公開、魔女の自己救済などを個別に設定できます。[配役とルールの変更 →](#decks)

<p align="center">
  <a href="images/deck.png"><img src="images/deck.png" width="47%" alt="「鏡の迷宮」のカード 12 枚と部屋のルール"></a>
  <a href="images/rules.png"><img src="images/rules.png" width="49%" alt="部屋主が構成、ルール、役職の枚数を変更する画面"></a>
  <br><sub>左は 12 人の「鏡の迷宮」の配役。カードを選ぶとスキルを確認できます。右は部屋主の「配役と規則」です。</sub>
</p>

<a name="play"></a>

## 遊び方

初回はブラウザーの優先言語に合わせて表示します。左の「道具」→「LANG」で簡体字中国語（CHS）、繁体字中国語（CHT）、英語（EN）、日本語（JA）を選べます。選択は端末に保存され、「AUTO」でブラウザー設定に戻ります。表示を切り替えてもチャットの原文や AI ごとの言語は変わりません。

URL と部屋番号を受け取った方は[入室方法](#join)へ。部屋主は[初めての対局](#first-game)を参照してください。初参加の方は[昼夜の流れ](#rules)と[卓の操作](#interface)も確認しておくと安心です。

<a name="join"></a>

<details>
<summary><strong>部屋への参加と再ログイン</strong></summary>

タイトル画面で「プレイ」を選びます。このタブの認証が有効なら、再読み込みでロビーや卓に戻れます。「道具」→「図鑑」はログイン不要です。端末で視差効果や動きを減らす設定にすると、表紙の視差や浮遊演出が止まり、卓の文字によるアナウンスは残ります。

![タイトル画面の「プレイ」でログイン画面を開く](images/cover.png)

1. 部屋主に**ページの URL と部屋番号**を聞きます。URL を開き、「プレイ」→「サーバー」→「標準サーバー」を選びます。別途接続先を指定された場合は「指定サーバー」に切り替え、「接続先」にはドメインか IP だけを入力します。ポートとプロトコルは別々に指定します。公開サーバーの例は `game.example.com`、`443`、`WSS` です。
2. ニックネームを入力し、「画像選択」で画像を選ぶか「自動」のままにします。一般のプレイヤーは「詳細設定」の 2 項目をオフのまま「登録して入室」を押します。
3. 「部屋一覧」で部屋番号を探し、「入室」を押します。作成直後は「一覧更新」を試してください。ロビーと部屋番号はサーバーごとに別です。
4. 元のタブでは「再ログイン」を使えます。端末を替える場合はロビーの「認証情報を表示」でユーザー ID と認証トークンを確認し、新しい端末の「認証情報で入る」に入力します。**友達に送るのは URL と部屋番号だけです。トークンは自分で保管してください。**

<p align="center">
  <img src="images/login.png" width="43%" alt="「詳細設定」で管理者登録と Bot 登録を両方オフにした状態">
  <img src="images/avatars.png" width="37%" alt="通常の画像と AI 専用の画像">
  <br><sub>左は通常の登録設定。右は「Bot登録」を選ぶと追加される AI 専用の画像です。</sub>
</p>

同じ LAN 内なら、ほかの端末からアクセスできる Web サーバーに静的ページを置けます。HTTP ページから直接接続する場合はホストの LAN 内 IP、ポート `28471`、`WS` を選び、ホストのファイアウォールで LAN からの接続を許可します。`127.0.0.1` は各自の端末を指します。HTTPS ページでは `WSS` を使います。

</details>

<a name="first-game"></a>

<details>
<summary><strong>ロビーから最初の行動まで</strong></summary>

1. **部屋を作る。** ロビーで「部屋作成」を選び、卓の右上の歯車から「配役と規則」を開きます。初めてなら「六人公開戦」を選び、「配役と規則を適用」を押してみましょう。
2. **席に着く。** 入室直後は全員が観戦席にいます。空席で「着席」を選び、「準備」を押します。部屋主は参加しても、観戦席から配っても構いません。空席は [AI を招いて](#ai)埋められます。
3. **確認して配る。** 上部のカードアイコン「配役」で誰でも役職とルールを確認できます。中央の鏡の下にある「開始条件」で空席や準備待ちの席を確認します。全席が埋まり、全員がオンラインで準備を終えたら、部屋主が「配る」を押します。配役を再適用すると全員の準備が解除されます。
4. **手札を見る。** 横幅の広い画面では左下に役職とスキル、右下に行動欄があります。スマホでは「手札」を押します。占い結果など自分にだけ見える記録は「個人情報」で確認できます。
5. **行動する。** 「行動の番」と表示されたらスキルと対象を選び、席番号を確認して確定します。占い師が 2 番を占う場合は 2 番の席を選び、行動欄の対象が 2 番になっていることを確認して「使用確定」を押します。

<p align="center">
  <img src="images/mobile.png" width="290" alt="スマホ縦画面の六人公開戦。占い師が 2 番を選択し、席一覧の下に行動欄が表示されている">
  <br><sub>六人公開戦のスマホ画面。2 番のチェックは占いの対象、3 番の疑問符は自分で付けた「不明」の印です。<a href="images/play.png">パソコンの 12 人卓を見る</a></sub>
</p>

各席の右上にある「…」から、ほかの人に「村人」「役職」「人狼」「不明」の印を付けられます。印は自分にしか見えず、対象の選択や投票には影響しません。推理が変わったら別の印に替えるか「印を消す」を選びます。

</details>

<a name="rules"></a>

<details>
<summary><strong>昼夜の流れと勝利条件</strong></summary>

各プレイヤーには自分の席で知ることができる情報だけが届きます。サーバーが進行役となり、配札、昼夜の進行、スキルの処理、勝敗判定を行います。

| 段階 | 卓での操作 |
| --- | --- |
| 夜 | 自分の行動時間に、人狼は襲撃先を選び、占い師は陣営を占い、魔女は薬を使うか決めます。結果は「個人情報」に届きます。互いを認識している生存中の人狼は、許可された夜の時間帯に密談できます。 |
| 保安官選挙 | 「出馬」か「不出馬」を選びます。確定した選択には四隅の強調とチェックが付き、全員が回答するまでは変更できます。一度でも出馬した人には今回の選挙の投票権がありません。選挙演説や決選中の正式な辞退は撤回できません。保安官は発言の順回りを決め、追放投票の 1 票は 1.5 票分になります。 |
| 昼の議論 | 進行役のアナウンスで脱落者を確認します。自分の番に公開チャットで発言し、「発言終了」で次の人へ回します。前夜の結果、役職の名乗り、前回の投票先を照らし合わせてみましょう。 |
| 追放とその後 | 候補者を選び「投票確定」を押します。最多票が同数なら決選投票を行い、再び同数なら追放者は出ません。狩人の発砲、バッジの譲渡、遺言は対象者にだけ案内が出ます。 |
| 決着と再戦 | 勝利陣営、勝者、役職が発表されます。同じ部屋で再び準備すれば次の対局を始められます。最長 16 ラウンドで、第 16 ラウンドが終わっても勝者がいなければ引き分けです。 |

**村陣営**の基本目標は人狼の全滅です。**人狼陣営**は「区分全滅」なら、開始時に存在した役職持ちか村人のどちらか一方を全滅させます。「全滅」なら村陣営全員の脱落が必要です。呪狐には独自の勝利条件があります。「孤独な少女」の個人勝敗は崇拝相手に従います。「覚醒した孤独な少女」は崇拝相手が追放されると人狼になり、ほかの脱落理由では継承規則に従います。複雑な処理順は[役職・スキル・勝敗の詳細](../src_backend/src/GAME_LOGIC/RULES.md)を参照してください。

</details>

<a name="interface"></a>

<details>
<summary><strong>卓の操作、チャット、図鑑、対局結果</strong></summary>

中央の鏡には開始前は準備状況、開始後は進行段階と残り時間が表示されます。発言時は顔画像が映り、役職は公開後にだけ表示されます。「公開投票」が有効なら鏡の縁に投票先を示す線が付き、チャットにも各票が残ります。

アナウンス中でも対象を選んで行動を確定できます。チャット、個人情報、観戦者一覧、結果画面を開閉しても席の位置は変わりません。

| 場所 | 使い方 |
| --- | --- |
| ロビー | 登録後に部屋の作成、同じサーバーの一覧更新、入室、認証情報の確認ができます。 |
| 卓 | 席で対象を選び、行動欄で確認して確定します。手札のスキルや行動欄のタブで操作を切り替えられ、同じ項目を押しても選択は残ります。送信後は次の操作か確定結果が同じ場所に表示されます。「送信済み」で今の選択を確認できます。狭い画面では席一覧を単独でスクロールでき、「手札」「会話」は引き出し式です。横画面で高さが足りないときはタイマーと行動欄が席の左に移ります。 |
| 観戦席 | マウスを重ねて一覧を確認し、クリックすると開いたままにできます。タッチ画面ではタップで開きます。「…」に現在使える管理操作が並びます。 |
| 配役、配役と規則 | カードアイコンで設定を見て、各カードから役職の詳細や何枚目かを確認します。部屋主は歯車から構成、勝利条件と公開情報、保安官とバッジ、夜のルールを調整します。「枚数編集」を開き、下部で合計を確認して適用します。 |
| 道具 | 左側の「道具」からヘルプ、図鑑、AI 管理を開けます。スマホでは左上にあります。上の矢印か <kbd>Esc</kbd> で閉じます。 |
| 会話パネル | 右の「会話」に未読数が出ます。新着で自動的に開き、判断の番になると一度閉じます。行動待ちの間は未読通知だけが増え、手動で開けます。行動後に未読の発言があれば再び開きます。外側を押して閉じるか、ピンで固定します。 |
| 発言 | 入力欄を選ぶと広がります。<kbd>Enter</kbd> で送信、<kbd>Shift</kbd> + <kbd>Enter</kbd> で改行します。左下でチャンネルを選び、多い場合はホイールや横スワイプで切り替えます。パネルを閉じたとき、リプレイから戻ったとき、同じ対局に再接続したときも各チャンネルの下書きと既読位置が残ります。決着時に対局中の下書きは消え、全体チャットに戻ります。 |
| チャンネル | 待機中は全員で話せます。対局中の公開発言は順番制です。観戦者と遺言などを終えた脱落者は観戦チャットを使います。人狼や協力スキルの密談には資格のある人だけが参加できます。 |
| 図鑑とヘルプ | 「役職図鑑」で役職とスキル、「構成図鑑」で配役とルールを調べられます。「ヘルプ」では入室、AI の配置、道具の操作を確認できます。 |
| AI 管理 | 設定の作成、接続確認、一括招待、着席、準備、観戦席への移動ができます。 |
| リプレイ | 対局中は現在のユーザーに見える情報をブラウザーが自動記録します。現バージョンのリプレイ画面は入口のみで、録画の閲覧と書き出しは開発中です。 |

<p align="center">
  <img src="images/tools.png" width="420" alt="「道具」から図鑑を開き、役職の概要を見る">
  <br><sub>役職はいつでも調べられます。<a href="images/chat.png">送信前に入力欄の左下でチャンネルを確認しましょう。</a></sub>
</p>

**役職の切り替え。** 「道具」→「図鑑」→「役職図鑑」で初期陣営と概要を確認できます。選ぶと詳細、固有スキルの効果、立ち回りが表示されます。左右の矢印、方向キー、立ち絵の横スワイプで順に切り替えられます。下の画像一覧から直接選ぶこともできます。右上の「×」か <kbd>Esc</kbd> で元の一覧位置に戻ります。[魔女の表示例](images/guide.png)

**結果を見る。** 結果画面の右上の「閉じる」で卓に戻ります。「観戦席」の右の「前局結果を表示」で勝敗と役職を再確認できます。

<p align="center">
  <img src="images/result.png" width="780" alt="前局の結果画面に勝利陣営、参加者、公開された役職が並ぶ">
</p>

</details>

<a name="decks"></a>

<details>
<summary><strong>構成の選択とルールの変更</strong></summary>

1. **構成を選ぶ。** 配る前に部屋主が右上の歯車から「配役と規則」を開き、「構成」を選択します。その構成の役職と標準ルールが読み込まれます。
2. **ルールを調整する。** 「保安官」「脱落時公開」「公開投票」を切り替え、「勝利条件」「自己救済」「護衛と救助」を選びます。保安官が有効なら「自爆とバッジ」で「一回」か「二回」を指定できます。構成を変えると標準設定に戻るので、先に構成を選びましょう。
3. **枚数を変える。** 「枚数編集」を開き、役職ごとに枚数を調整して下部の合計を確認します。
4. **適用する。** 「配役と規則を適用」で保存します。反映後の設定は全員が上部の「配役」から確認できます。着席済みの人はもう一度準備してください。

[部屋主の設定画面](images/rules.png) ・ [プレイヤーの配役画面](images/deck.png)

**開始条件と配札待ちの卓**

鏡の下の「開始条件」で空席、オフライン、準備待ちの席を確認します。下の例では 12 席が埋まり、11 人が準備済みです。10 番の部屋主が「準備」を押せば配れます。

![「覚醒した孤独な少女」の配札前。10 番の部屋主の画面には準備済み 11/12 と表示されている](images/waiting.png)

</details>

<a name="ai"></a>

<details>
<summary><strong>AI を設定して部屋に招く</strong></summary>

ブラウザーから **OpenAI、DeepSeek、Qwen、Xiaomi MiMo** に直接リクエストを送ります。料金は選択したモデルに応じて各社から請求されます。1 つの設定で 1 席を担当します。六人公開戦に 1 人で挑むなら、自分の席を残して別々の名前で 5 人の AI を設定します。

1. **設定を作る。** 「AI設定」→「AI追加」でニックネーム、プロバイダー、ツール呼び出し対応モデル、API キーを入力し、「思考強度」を選びます。下の「AIの言語」の初期値は現在の表示言語です。保存すると、その席のプロンプト、役職とスキルの説明、公開発言、遺言、人狼や協力者との密談に使われます。複製時は元の言語を引き継ぎます。Qwen には中国本土の千問 AI プラットフォーム、MiMo には Xiaomi MiMo オープンプラットフォームの従量課金キーを使います。プロバイダーを変えたらキーを再入力します。
2. **接続を確認する。** 設定を選び「接続確認」を押します。指定した思考強度でブラウザーが 1 回ツール呼び出しを要求します。公開時は実際に遊ぶドメインから試してください。
3. **部屋に招く。** 先に自分で部屋を作るか入室してから「部屋配置」を開きます。行ごとに選ぶか「全選択」を使います。チェック欄の横線は一部だけ選んだ状態です。下部の人数を確認して「この部屋に招く」を押すと、AI は観戦席に入ります。
4. **着席して準備する。** 下の 2 つのボタンにはそれぞれ操作できる人数が表示されます。「着席・準備」で順に空席を埋め、着席済みの AI はその席で準備します。席を指定するには各行の「席操作」を開きます。全員の準備が済んだら部屋主が「配る」を押します。
5. **管理中のタブを開いておく。** サイドバーを閉じて自分の席で遊べます。配札から決着までは脱落、切断、モデル停止中も参加中の AI 設定は固定されます。認証、残高、モデルのエラー後も「接続再試行」では元の設定を使います。キー、モデル、言語の変更は対局後に行ってください。再開時に元の設定が見つからない席はモデルへの問い合わせを止め、既定の自動処理を続けます。対局中に AI を退室させると脱落扱いになります。

**キーは管理する端末に保存されます。** 標準の「端末保存」はブラウザーの IndexedDB にキーを平文で保存します。共有端末では「このタブ」を選べます。AI 設定データベースを v1、v2、v3 から v4 に更新すると、言語設定済みの v3 を含む旧設定とキーが削除されます。v4 を開いたときも古い形式の残存データが削除されるため、消えた設定は作り直してください。有効な v4 設定、ログイン情報、対局記録は残ります。

設定データベースの更新では対局メモは消えません。ただし AI 管理の変更でメモの形式が変わり、旧形式のメモ、書き込み待ちの処理、以前のフィードバックは引き継がれません。

毎回の判断時に、その卓に登場する役職の初期陣営、概要、固有スキルの要約が届きます。さらに各 AI には現在の自分の役職の説明、立ち回り、所持スキルの詳しい効果が届きます。贈られたスキルや模倣したスキルで公開図鑑が変わることはありません。

保安官制では、各 AI が行動時に発言の順回りをあらかじめ選べます。初期値は時計回りで、その AI が変えるまで保持されます。保安官が順番を指定する場面では、フロントエンドが追加のモデル呼び出しなしで設定値を送信します。

AI は自分に見える記録を日付、発言者、チャンネル、キーワードの組み合わせで検索できます。ツールの種類ごとに 2 バッチまでという制限はありません。1 席が同じ行動時間内に 3 回連続で失敗するかモデルへの要求が 10 回に達すると、現在の権限に従って自動処理します。発言終了や任意スキルの見送りしか残っていない場合も直接送信します。

ゲームサーバーとの切断や混雑が続くと、該当する席はモデルへの新規要求を止めます。送信済みの要求は元の期限まで待ちます。復旧後は元の操作を確認し、未実行でまだ有効な場合だけ再送します。同じ判断のためにモデルを再度呼び出す必要はなく、通信障害で連続失敗回数も変わりません。期限切れの操作は次の時間帯に持ち越さず、受信済みのメモは保存します。[再試行の詳細](../src_frontend/DEVELOPMENT.md#为什么这一席没有再请求模型)

[AI 5 人の準備が終わった部屋配置の例](images/ai-room.png)

</details>

<a name="hosting"></a>

## サーバーの公開と開発

**ローカルで試す**　[依存関係](#setup) → [ビルド](#build) → [起動](#local)

**インターネットで遊ぶ**　[サーバーの準備](#deploy) → [公開](#deploy-build) → [プレイヤーを招待](#join)

**運用**　[サービス管理](#deploy-service) ・ [更新](#deploy-update) ・ [管理者登録](#admin)

### ローカル環境の構築

<a name="setup"></a>

<details>
<summary><strong>ツールの準備と依存関係のダウンロード</strong></summary>

GitHub でブランチまたはタグを選び、<kbd>Code</kbd> → <kbd>Download ZIP</kbd> から取得して展開するか、Git で対象の版をクローンします。特に指定がない限り、コマンドは `src_backend/` と `src_frontend/` がある**リポジトリのルート**で実行してください。既存のサーバーに参加するだけならブラウザーだけで遊べます。

| 環境 | バックエンドのツール |
| --- | --- |
| Windows | Git、CMake 3.21 以降、Ninja、Visual Studio または Build Tools。「C++ によるデスクトップ開発」と Windows SDK をインストール |
| Linux | Git、CMake 3.21 以降、Ninja、C++20 対応の GCC または Clang、vcpkg が必要とするビルドツール |
| macOS | Xcode Command Line Tools、Git、CMake 3.21 以降、Ninja、vcpkg が必要とするビルドツール |

フロントエンドはどの環境でも Node.js 26 LTS または 24 LTS と npm を使えます。セットアップは [package.json](../src_frontend/package.json) の `packageManager` と一致する pnpm を再利用します。見つからない場合は npm が `src_frontend/build/dependencies/tools/` にインストールするため、グローバルインストールは不要です。Linux と macOS では Perl、pkg-config、autoconf なども必要です。[バックエンドの必要環境](../src_backend/DEVELOPMENT.md#环境依赖)を確認してください。

**Windows（PowerShell）**

```powershell
./src_backend/scripts/download-env.ps1
./src_frontend/scripts/download-env.ps1
```

**Linux / macOS（Bash）**

```bash
bash ./src_backend/scripts/download-env.sh
bash ./src_frontend/scripts/download-env.sh
```

初回は vcpkg が Drogon や Boost などをビルドします。フロントエンドのスクリプトは既定で毎回すべての直接依存の最新安定版を確認し、メジャー版をまたいで `package.json` と `pnpm-lock.yaml` を更新することがあります。検証済みの版を再現する場合は `./src_frontend/scripts/download-env.ps1 -Locked` または `bash ./src_frontend/scripts/download-env.sh --locked` を使います。依存関係は各プロジェクトの `build/dependencies/` に保存されるため、ソースだけを変更した場合はそのままビルドできます。

</details>

<a name="build"></a>

<details>
<summary><strong>リリースビルド</strong></summary>

ローカルでは次のコマンドを実行します。**一般公開する場合は、先にブラウザーが接続する WSS アドレスを決めてください。** [インターネットへの公開](#deploy)の手順でビルドします。`VITE_GAME_WS_URL` はページに埋め込まれるため、サーバー上の環境変数を変えたらフロントエンドを再ビルドし、再公開する必要があります。

| 操作 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| ゲームサーバーをビルド | `./src_backend/scripts/build-release.ps1` | `bash ./src_backend/scripts/build-release.sh` |
| フロントエンドの型検査とビルド | `./src_frontend/scripts/build-release.ps1` | `bash ./src_frontend/scripts/build-release.sh` |

実行ファイルは `src_backend/build/release/bin/` にあります。Windows では `LycanMASX.exe`、Linux と macOS では `LycanMASX` です。フロントエンドの公開ディレクトリは **`src_frontend/build/dist/`** で、`index.html` と参照先の全リソースが含まれます。

</details>

<a name="local"></a>

<details>
<summary><strong>ローカルサービスの起動と停止</strong></summary>

| 操作 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| ゲームサーバーを起動 | `./src_backend/scripts/run.ps1` | `bash ./src_backend/scripts/run.sh` |
| フロントエンド開発サーバーを起動 | `./src_frontend/scripts/run.ps1` | `bash ./src_frontend/scripts/run.sh` |
| フロントエンドを停止 | `./src_frontend/scripts/stop.ps1` | `bash ./src_frontend/scripts/stop.sh` |
| バックエンドを停止 | `./src_backend/scripts/stop.ps1` | `bash ./src_backend/scripts/stop.sh` |

バックエンド、フロントエンドの順に起動し、ブラウザーで **`http://127.0.0.1:5173/`** を開きます。「プレイ」を押すとサーバー選択欄の下に `ws://127.0.0.1:28471/ws/game` と表示されます。前者はページの URL、後者はゲームの接続先です。起動が済むと端末に制御が戻ります。開発ページはホットリロードに対応し、再度起動すると既存の PID を表示します。

Windows ではローカルの Node.js を `src_frontend/build/run/windows/LycanMASX.Frontend.exe` にコピーして使います。ほかのアプリが終了時に `node.exe` を一括停止しても開発サーバーが巻き込まれないようにするためです。Node.js 更新後はフロントエンドを停止し、再起動するとコピーが更新されます。

#### ローカルのテスト対局記録を消去する

リポジトリのルートで該当のコマンドを実行します。フロントエンドの URL、Edge のプロファイルディレクトリ、データベース名を確認し、`y` を入力すると Edge で一度だけ使えるページが開き、`lycan-game-recordings` が消去されます。何も入力せず Enter でキャンセルできます。AI 設定と現在のタブのログイン情報は残ります。

| Edge のプロファイル | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| `Default` | `./src_frontend/scripts/clear-recordings.ps1` | `bash ./src_frontend/scripts/clear-recordings.sh` |
| `Profile 1` | `./src_frontend/scripts/clear-recordings.ps1 -ProfileDirectory 'Profile 1'` | `bash ./src_frontend/scripts/clear-recordings.sh --profile-directory 'Profile 1'` |

ディレクトリ名は `edge://version` の「プロファイル パス」で確認できます。既定の URL は `http://127.0.0.1:5173` で、未起動ならスクリプトが開発サーバーを起動します。別のローカル URL を使う場合は先にその作業場所で起動し、`-Origin`（Bash は `--origin`）で指定します。データベースが使用中と表示されたら、消去ページは開いたまま、接続しているゲームのタブを閉じてください。コマンドは Edge が結果を返すまで待ちます。

#### PowerShell の実行ポリシーと戻り値

実行ポリシーでローカルスクリプトが止まる場合は、`powershell -NoProfile -ExecutionPolicy Bypass -File ./src_backend/scripts/download-env.ps1` のように今回の呼び出しだけポリシーを指定できます。ほかのスクリプトも同様です。呼び出し側で `$result = & ./src_frontend/scripts/run.ps1` とすると起動先 URL と PID を受け取り、同じ端末で処理を続けられます。

</details>

<a name="deploy"></a>

### インターネットへの公開

<details>
<summary><strong>ドメイン、ポート、サーバーの準備</strong></summary>

ここでは **systemd を使う Linux サーバー 1 台、ドメイン 1 つ、Caddy 2** を使います。Caddy で HTTPS ページを配信し、同じマシンのゲームサーバーへ `/ws/game` を転送します。`sudo` 権限のある一般ユーザーでログインして取得とビルドを行います。

#### ① ドメインとポートの設定

以下の `game.example.com` はすべて自分のドメインに置き換えます。DNS の A レコードを公開 IPv4 に向け、AAAA レコードもある場合は IPv6 でも到達できるようにします。クラウドのセキュリティグループとホストのファイアウォールで TCP 80、443 を許可します。自宅のルーターを使う場合は両ポートを転送します。バックエンドは既定で `0.0.0.0:28471` を待ち受けますが、このポートは外部に公開しません。Caddy をサービスとしてインストールし、外部から証明書の検証が届くようにします。[Caddy のインストール](https://caddyserver.com/docs/install) ・ [自動 HTTPS](https://caddyserver.com/docs/automatic-https)

#### ② 初回のクローンと依存関係の取得

[準備手順](#setup)に従って Linux のツール、Node.js、npm をインストールします。次のコマンドはホームディレクトリに既定ブランチをクローンします。既存の作業コピーを使う場合はそのディレクトリに移動し、以降のパスも合わせてください。

```bash
git clone https://github.com/wozuobuchu/LycanMASX.git "$HOME/LycanMASX" &&
cd "$HOME/LycanMASX" &&
bash ./src_backend/scripts/download-env.sh &&
bash ./src_frontend/scripts/download-env.sh --locked
```

</details>

<a name="deploy-build"></a>

<details>
<summary><strong>ビルドと公開、ゲームサービスと Caddy の設定</strong></summary>

#### ③ フロントエンドとバックエンドのビルドと公開

リポジトリのルートで実行します。両方のビルドに成功してからゲームサーバーとページを配置します。WSS 接続先はページに埋め込まれるため、初回も更新時も自分の公開アドレスを指定してください。

```bash
bash ./src_backend/scripts/build-release.sh &&
VITE_GAME_WS_URL=wss://game.example.com/ws/game bash ./src_frontend/scripts/build-release.sh &&
sudo install -D -m 0755 src_backend/build/release/bin/LycanMASX /usr/local/bin/lycanmasx &&
sudo install -d -m 0755 /srv/lycanmasx &&
sudo cp -R src_frontend/build/dist/. /srv/lycanmasx/
```

Windows で公開用ページをビルドする場合は、PowerShell で `$env:VITE_GAME_WS_URL = 'wss://game.example.com/ws/game'` を実行してからフロントエンドの `build-release.ps1` を実行し、`dist/` の中身をすべてサイトのルートにアップロードします。独自ポートを使うなら `wss://game.example.com:8443/ws/game` のように明記し、プロキシとファイアウォールも合わせます。

#### ④ ゲームサービスの登録と自動起動

`run.sh` でバックエンドを起動している場合は、対局終了後に**起動に使った作業コピー**で `bash ./src_backend/scripts/stop.sh` を実行し、ポート `28471` を空けます。次のサービスファイルを作成すると、systemd が専用アカウントで公開済みの実行ファイルを起動します。

```bash
sudo tee /etc/systemd/system/lycanmasx.service >/dev/null <<'EOF'
[Unit]
Description=LycanMASX game server
After=network.target

[Service]
Type=simple
DynamicUser=yes
StateDirectory=lycanmasx
WorkingDirectory=/var/lib/lycanmasx
ExecStart=/usr/local/bin/lycanmasx
Restart=on-failure
RestartSec=3s

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now lycanmasx
```

#### ⑤ Caddy を設定して外部から確認する

次のサイト設定を `/etc/caddy/Caddyfile` に追加します。既存のほかのサイト設定は残します。Caddy のサービスユーザーが `/srv/lycanmasx/index.html` を読み取れるようにしてください。

```caddyfile
game.example.com {
    root * /srv/lycanmasx
    reverse_proxy /ws/game 127.0.0.1:28471
    file_server
}
```

```bash
sudo caddy validate --config /etc/caddy/Caddyfile &&
sudo systemctl enable --now caddy &&
sudo systemctl reload caddy
```

Caddy が WebSocket へのアップグレードを中継し、`X-Forwarded-For` などの転送ヘッダーを付けます。別の同一ホスト上のプロキシを使う場合も上流への全リクエストに転送情報を付けてください。バックエンドはこれで外部接続とローカルの管理者登録を区別します。[Caddy リバースプロキシ](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) ・ [認証と接続の仕様](../src_backend/BACKEND_PROTOCOL.md)

スマホをモバイル回線に切り替え、`https://game.example.com/` を開いて登録し、ロビーに入ります。別の端末でも独立したユーザーを登録し、片方が部屋を作り、もう片方が「部屋一覧」から同じ部屋に入ります。ページが表示されてもロビーに入れない場合は、ログイン画面の WSS ドメインとポート、開発者ツールで `/ws/game` が `101 Switching Protocols` を返しているか、バックエンドが動作しているかを確認します。

</details>

<a name="deploy-service"></a>

<details>
<summary><strong>サービスの起動、停止、状態確認</strong></summary>

Caddy は静的ファイルの配信と接続の転送を担当します。ほかのサイトも運用中なら、ゲームの保守は `lycanmasx` だけを操作します。**ゲームサーバーを停止または再起動すると、部屋とプレイヤーの認証情報が消えます。** 対局終了を待ってください。[systemctl リファレンス](https://www.freedesktop.org/software/systemd/man/latest/systemctl.html)

| 操作 | サーバーで実行するコマンド |
| --- | --- |
| ゲームの起動 / 停止 / 再起動 | `sudo systemctl start lycanmasx` / `sudo systemctl stop lycanmasx` / `sudo systemctl restart lycanmasx` |
| プロキシの起動 / 停止 | `sudo systemctl start caddy` / `sudo systemctl stop caddy` |
| 両サービスの状態を確認 | `systemctl status lycanmasx caddy --no-pager` で両方が `active (running)` なら正常です。 |
| 自動起動を確認 | `systemctl is-enabled lycanmasx caddy` で両方が `enabled` になっていることを確認します。 |
| ゲームの自動起動を無効化 / 有効化してすぐ起動 | `sudo systemctl disable lycanmasx` / `sudo systemctl enable --now lycanmasx` |
| 直近のログを確認 | `sudo journalctl -u lycanmasx -u caddy -n 50 --no-pager` |

</details>

<a name="deploy-update"></a>

<details>
<summary><strong>公開済みのゲームを更新する</strong></summary>

初回と同じアカウントで作業コピーに入り、現在のブランチを更新します。分岐やローカル変更の上書きに関する Git の警告が出たら、先に解決します。

```bash
cd "$HOME/LycanMASX" && git pull --ff-only
```

1. `src_backend/vcpkg.json` が変わったら `bash ./src_backend/scripts/download-env.sh` を再実行します。フロントエンドの依存関係または `src_frontend/pnpm-lock.yaml` が変わったら `bash ./src_frontend/scripts/download-env.sh --locked` を実行します。
2. 対局終了を待ち、初回と同じ WSS アドレスで[ビルドと公開](#deploy-build)をもう一度行います。
3. 公開後に `sudo systemctl restart lycanmasx` を実行し、`systemctl status lycanmasx --no-pager` で起動を確認します。プレイヤーはページを再読み込みし、再登録してロビーに入ります。Caddy は新しい静的ファイルをそのまま配信するため、検証と再読み込みが必要なのは Caddyfile を変えたときだけです。

</details>

<a name="admin"></a>

<details>
<summary><strong>管理者の登録（任意）</strong></summary>

ゲームサーバーと同じマシンで作業する場合はローカルのページを開き、`ws://127.0.0.1:28471/ws/game` に接続して「詳細設定」から「管理者登録」を選びます。手元のパソコンからリモートサーバーに初回登録する場合は SSH のローカル転送を使えます。

1. 手元のパソコンで[ローカル起動](#local)のフロントエンドの手順を実行し、`http://127.0.0.1:5173/` を開きます。ゲームサーバーはリモート側で稼働させます。
2. 手元の端末で次のコマンドを実行します。`user@game-server` はポート転送が許可された SSH ユーザーとサーバー名に置き換えます。端末を開いている間、手元の `38471` 番ポートがリモート側の `127.0.0.1:28471` に転送されます。

   ```sh
   ssh -N -L 127.0.0.1:38471:127.0.0.1:28471 user@game-server
   ```

3. ローカルのページで「指定サーバー」を選び、`127.0.0.1`、`38471`、`WS` を指定します。ニックネームを入力し、「詳細設定」で「管理者登録」を有効にして「登録して入室」を押します。
4. ロビーで「認証情報を表示」を開き、ユーザー ID と認証トークンを安全に保管します。公開サイトから同じゲームサーバーに接続し、「認証情報で入る」でログインできることを確認します。確認後は SSH の端末で <kbd>Ctrl</kbd> + <kbd>C</kbd> を押してトンネルを閉じます。

</details>

<a name="development"></a>

### 開発に参加する

[配役と裁定](../src_backend/src/GAME_LOGIC/RULES.md) ・ [ゲームエンジン](../src_backend/src/GAME_LOGIC/ENGINE.md) ・ [通信仕様](../src_backend/BACKEND_PROTOCOL.md)

[フロントエンド開発](../src_frontend/DEVELOPMENT.md) ・ [バックエンド開発](../src_backend/DEVELOPMENT.md) ・ [ライセンス](#license)

<details>
<summary><strong>テスト、図鑑の更新、トラブルシューティング</strong></summary>

先に[リリースビルド](#build)を実行し、リポジトリのルートでテストします。バックエンドは CTest、フロントエンドのブラウザーテストは Microsoft Edge を使います。通常のテストはローカルで応答を模擬し、実際の API キーを読みません。

| 操作 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| バックエンドの通常テスト | `./src_backend/scripts/test-release.ps1` | `bash ./src_backend/scripts/test-release.sh` |
| バックエンドの全テスト | `./src_backend/scripts/test-release.ps1 release-full` | `bash ./src_backend/scripts/test-release.sh release-full` |
| フロントエンドの通常テスト | `./src_frontend/scripts/test-release.ps1` | `bash ./src_frontend/scripts/test-release.sh` |

**対局全体の結合テスト**には両方のリリースビルドが必要です。`src_frontend/` で `node --run test:game` を実行します。既定では使用可能な並列度の半分、最大 8 件を同時実行します。負荷が高ければ `LYCAN_TEST_CONCURRENCY` を下げます。個別テストは[並列度と構成の選択](../src_frontend/DEVELOPMENT.md#联调并发与选板)を参照してください。

**追加検証**は[バックエンドのテストと性能測定](../src_backend/DEVELOPMENT.md#测试)、[フロントエンドの結合テストと図鑑の検証](../src_frontend/DEVELOPMENT.md#测试)を参照してください。[プロバイダーへの実接続テスト](../src_frontend/DEVELOPMENT.md#可选的厂商实连)は別途実行し、利用料が発生します。

**役職、スキル、構成の追加。** バックエンドをビルドし、`src_frontend/` で `node --run catalog:update` を実行してからフロントエンドをビルドします。ルール文書に引用された図鑑の文言は `node --run catalog:docs` で更新します。短い概要だけの変更なら文書の更新は不要です。[図鑑と通信仕様の表を更新する](../src_backend/src/GAME_LOGIC/ENGINE.md#更新图鉴和协议表)

**ローカルで起動できないとき**は、該当プロジェクトの `build/run/windows/` または `build/run/unix/` にある `stdout.log`、`stderr.log` を確認します。公開環境は[サービスの状態とログ](#deploy-service)を参照してください。

**回線が切れた場合**、サーバーは切断を最初に検知してから既定で 60 秒間、ユーザー情報と席を保持します。残り時間のカウントは続きます。ログアウトするとその認証は失効します。ゲームサーバーの再起動でメモリ内の部屋と一時的な認証情報が消えます。

</details>

<a name="license"></a>

## 著作権とライセンス

Copyright © LycanMASX プロジェクトの貢献者。

LycanMASX は独立して開発され、非営利で運営されているオープンソースプロジェクトです。伝統的な人狼ゲーム、Godlie で親しまれている遊び方、NetEase の『狼人殺』の一部のルールを実装しています。役職間の処理はこのリポジトリのルール文書に従います。ほかの人狼作品のコード、効果音、美術素材は使用していません。作品名と商標は各権利者に帰属し、ルールの出典を示すためにのみ記載しています。

本プロジェクトのライセンスは **GNU General Public License 第 3 版のみ**（`GPL-3.0-only`）です。プロジェクトの非営利方針は GPLv3 に基づく商用利用や配布を制限しません。本プロジェクトや改変版を配布するときは、ライセンスと著作権表示の保持、対応するソースコードの提供など、GPLv3 の条件に従ってください。第三者の依存関係には各自のライセンスが適用されます。[ライセンス全文](../LICENSE) ・ [GNU の商用配布に関する説明](https://www.gnu.org/licenses/gpl-faq.html#DoesTheGPLAllowMoney)
