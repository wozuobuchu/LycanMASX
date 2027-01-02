<h1 align="center">
  <img src="images/lycanmasx.svg" alt="狼人殺 | LycanMASX" width="100%">
</h1>

<p align="center">
  <a href="../README.md">LycanMASX</a> &nbsp; / &nbsp; <a href="README.en.md">English</a> &nbsp; · &nbsp; <a href="README.zh-Hans.md">简体中文</a> &nbsp; · &nbsp; <strong>繁體中文</strong> &nbsp; · &nbsp; <a href="README.ja.md">日本語</a>
</p>

<p align="center">
  <strong>LycanMASX｜開源網頁版狼人殺</strong>
</p>

<p align="center">
  <strong>自己架設伺服器</strong>，朋友用電腦或手機就能加入。<strong>真人與 AI 混合連線</strong>，支援多模型同桌。
  <br>
  每桌 4–16 席，可選 <a href="../src_backend/src/GAME_LOGIC/RULES.md#配牌">35 套預設</a>，也能從 <a href="../src_backend/src/GAME_LOGIC/RULES.md#全牌表">55 種身分</a>中<strong>自由配牌，自定房規</strong>。
</p>

<p align="center">
  <a href="#join">入房</a>&ensp; <a href="#first-game">開局</a>&ensp; <a href="#decks">配牌</a>&ensp; <a href="#ai">AI 入座</a>&ensp; <a href="#setup">架設伺服器</a>&ensp; <a href="#development">開發</a>
</p>

<p align="center">
  <a href="images/play.png"><img src="images/play.png" width="100%" alt="十二人「覺醒孤獨少女」第一夜，10 號預言家選中 9 號，等待確認查驗"></a>
  <br>
  <a href="images/cover.png"><img src="images/cover.png" width="23%" alt="遊戲封面"></a>
  <a href="images/waiting.png"><img src="images/waiting.png" width="23%" alt="十二人入座，等待房主準備"></a>
  <a href="images/sheriffspeech.png"><img src="images/sheriffspeech.png" width="23%" alt="第一天警長競選，輪到 10 號預言家發言"></a>
  <a href="images/spec.png"><img src="images/spec.png" width="23%" alt="第三天，10 號出局後繼續觀戰，席位上保留著個人標記"></a>
  <br><sub>十二人「覺醒孤獨少女」實機對局（點選放大）</sub>
</p>

<a name="about"></a>

## 遊戲特色

### 假如你是預言家，大肥魚會相信你嗎

**入夜**，你查出身旁的 9 號是狼肥魚。你在她的座位上標了「狼人」，只有你自己看得見。

**天亮**，你和 9 號都上了警。她搶先開口。

> 「我是預言家，昨晚驗了大肥魚，是好人。大肥魚，警徽票投我啊！」

輪到你發言了。**你能讓大肥魚相信，剛給她發金水的 9 號就是狼嗎？**

<p align="center">
  <img src="images/day-night.svg" width="620" alt="日月鏡的兩個階段，左側為夜間行動，右側為白天發言">
</p>

### 同一桌，真人和 AI 各憑本事

可以約齊朋友開一桌，也可以獨自挑戰五名 AI。想玩十二人標準場，只有三個人在線？剩下九席可以分別交給不同的模型。

同桌可以混用 **OpenAI、DeepSeek、Qwen 和小米 MiMo**。每名 AI 只能看到自己那一席的資訊，會發言、投票、用技能。互認的狼隊友還能在夜裡私聊，商量今晚刀誰。

<p align="center">
  <a href="images/ai-room.png"><img src="images/ai-room.png" width="52%" alt="房間調度面板中，五名 AI 已入座並準備"></a>
  <a href="images/chat.png"><img src="images/chat.png" width="36%" alt="白天公開發言，11 號和 7 號先後追問 1 號為什麼投了 10 號"></a>
</p>

使用 AI 需自備 API Key，呼叫費用由相應廠商收取。[給 AI 安排座位 →](#ai)

### 抽到沒玩過的牌，隨時翻圖鑑

女巫手裡有一瓶解藥和一瓶毒藥。今晚救了人，就不能再用自己的毒藥。要是被刀的是自己，能不能自救還得看這局的房規。

開啟「工具」→「圖鑑」，不用登入就能查每個角色的陣營、技能和參考玩法。

![女巫的角色詳細資料，左側為立繪與徽章，右側為技能說明、切換箭頭和頭像列](images/guide.png)

### 挑一套預設，或自己配一桌

想試試不同模板的身分同時在場？房主可以從任意預設開始，逐張增減角色。同一種身分可以放多張，勝負條件、警長競選、出局亮牌和女巫自救等規則也能單獨調整。[自訂配牌與房規 →](#decks)

<p align="center">
  <a href="images/deck.png"><img src="images/deck.png" width="47%" alt="鏡隱迷蹤的十二張角色牌和本局房規"></a>
  <a href="images/rules.png"><img src="images/rules.png" width="49%" alt="房主的「配牌與房規」面板，可切換板型、調整房規和編輯角色張數"></a>
  <br><sub>左圖為十二人「鏡隱迷蹤」的配牌面板，點任意一張牌即可檢視角色技能。右圖是房主的「配牌與房規」面板。</sub>
</p>

<a name="play"></a>

## 開始遊戲

初次開啟時，頁面會按瀏覽器的語言偏好選擇介面語言。展開左側「工具」，點「LANG」可選擇簡體中文（CHS）、繁體中文（CHT）、英文（EN）或日文（JA）。本機會記住手動選擇，選「AUTO」可恢復跟隨瀏覽器。切換介面語言會保留聊天原文和 AI 的語言設定。

拿到網址和房間號後，展開[加入房間與恢復登入](#join)。第一次當房主，跟著[開局步驟](#first-game)建房、選座、發牌。初次入座的玩家可以先看[晝夜流程](#rules)和[牌桌操作](#interface)。

<a name="join"></a>

<details>
<summary><strong>加入房間與恢復登入</strong></summary>

點選封面上的「進入游戲」開啟登入面板。若本分頁的身分有效，重新整理後會直接恢復大廳或牌桌。只想查角色時，在左側選擇「工具」→「圖鑑」，無需登入。系統開啟「減少動態效果」後，封面會停用視差與漂浮，牌桌保留文字播報。

![狼人殺碎鏡封面，點選「進入游戲」開啟登入面板](images/cover.png)

1. 向房主要**網址和房間號**。在瀏覽器開啟網頁，點選「進入游戲」，在「游戲伺服器」選「預設伺服器」。如果房主單獨提供了遊戲伺服器位址，選「自定義伺服器」，在「伺服器地址」只填網域名稱或 IP，連接埠和協定分別選擇。公開網路範例為 `game.example.com`、`443`、`WSS`。
2. 填暱稱，點「選擇頭像」挑選頭像，也可以保留「自動」。一般玩家把「高級注冊選項」裡的兩項都留空，直接點「注冊並進入大廳」。
3. 在「房間目錄」找到相應房間號，點「進入房間」。房間剛建立時可點「刷新房間」。大廳和房間號都屬於目前遊戲伺服器。
4. 在原分頁重新連線可點「恢復登入」。換裝置時，可在大廳的「查看本服登入憑據」取出使用者 ID 和身分權杖，在新裝置的「使用已有身份憑據」中登入。**邀請朋友時只要傳送網址和房間號，身分權杖請自己保管。**

<p align="center">
  <img src="images/login.png" width="43%" alt="登入面板已展開高級註冊選項，管理員和 Bot 均未勾選">
  <img src="images/avatars.png" width="37%" alt="選擇頭像面板中的普通頭像和 AI 預留頭像">
  <br><sub>左圖為一般玩家的註冊設定。右圖展示勾選「注冊為 Bot」後額外可選的 AI 預留頭像。</sub>
</p>

同一區域網路內也可以把靜態網頁放到其他裝置能存取的 Web 伺服器上。用 HTTP 網頁直連時，選擇主機的區域網路 IP、連接埠 `28471` 和 `WS`，並在主機防火牆允許區域網路存取。`127.0.0.1` 始終指向目前玩家自己的裝置。HTTPS 頁面使用 `WSS`。

</details>

<a name="first-game"></a>

<details>
<summary><strong>從大廳到第一次行動</strong></summary>

1. **房主建房。** 在大廳點「創建房間」，進入牌桌後開啟右上角齒輪「配牌與房規」。初次試玩可選「六人明牌場」，點「應用配牌與房規」。
2. **玩家入座。** 新進房的成員預設在觀戰席。想參賽就點一個空席「入座」，再點「準備」。房主可以參賽，也可以留在觀戰席發牌。需要 AI 補位時，按[AI 入房步驟](#ai)給每個空位分配一席。
3. **核對後發牌。** 任何成員都能點頂端的卡牌圖示「配牌」，核對角色和房規。點日月鏡下方的「開局條件」可檢視空席或未準備的成員。所有參賽席都坐滿、在線且已準備後，房主點「開始發牌」。房主重新套用配牌後，全員需要再次準備。
4. **看自己的牌。** 桌面寬螢幕左下方顯示底牌與技能，右下方是行動區。手機上點「我的底牌」檢視角色。點「私有知識」可以回看查驗結果等僅自己可見的記錄。
5. **完成第一次行動。** 出現「輪到你行動」時，按提示選擇技能和目標，核對席號後確認。比如預言家要查驗 2 號，就點 2 號席，確認行動區顯示「目標 2 號」，再點「確認使用」。

<p align="center">
  <img src="images/mobile.png" width="290" alt="手機直向下的六人明牌場，預言家選中 2 號，席位列表下方是查驗行動區">
  <br><sub>手機的六人明牌場裡，2 號席的勾表示查驗目標，3 號席的問號是自己的「存疑」標記。<a href="images/play.png">檢視桌機版的十二人牌桌</a></sub>
</p>

點席位右上角的「…」可以把其他玩家標為「平民」「神職」「狼人」或「存疑」。標記僅自己可見，不影響選人或投票。要修改推測，重新開啟選單換一個標記，或點「清除標記」。

</details>

<a name="rules"></a>

<details>
<summary><strong>晝夜流程與勝負條件</strong></summary>

每位玩家只能看到自己有權知道的資訊。伺服器擔任法官，負責發牌、推進晝夜、結算技能和判定勝負。

| 階段 | 在牌桌上做什麼 |
| --- | --- |
| 夜晚 | 有行動的席位按各自時段操作。例如狼人提交襲擊目標，預言家查驗陣營，女巫決定用藥。查驗結果等個人資訊在「私有知識」檢視。互認且存活的狼隊友在符合條件的夜間時段可以私聊。 |
| 警長競選 | 點「上警」或「不上警」，四角亮起和勾號標明已確認的選擇。收齊報名答覆前可直接點另一項改選。曾經上警的玩家沒有本次警選票。警上發言或警選 PK 期間正式退水後不能再參選。警長可選擇發言方向，放逐時的一票相當於一般玩家的 1.5 票。 |
| 白天發言 | 根據法官播報確認出局情況。輪到自己時在公共聊天輸入發言，講完點「結束發言」，交給下一席。推理可以從昨夜結果、其他玩家的身分聲明和前一輪票型入手。 |
| 放逐與回應 | 在成員區選擇候選人，再點「確認投票」。最高票並列會進入 PK；放逐 PK 再平票則無人被放逐。獵人開槍、交接警徽、遺言等只在本人有資格時出現，按提示完成即可。 |
| 結算與再開 | 達成勝利條件後公布結果、獲勝者和底牌。現存成員可以留在原房，重新準備後再發牌。單局最多 16 回合，第 16 回合結束仍無勝方時判平。 |

**好人**通常以消滅全部狼人取勝。**狼人**在屠邊對局中需要讓開局存在的神職或平民其中一組全部出局，在屠城對局中則需要消滅全部好人。咒狐有獨立勝利條件，一般孤獨少女跟隨崇拜對象判定個人勝負。覺醒孤獨少女的偶像被放逐時，她會變為狼人；其他出局方式按繼承規則處理。複雜技能的結算順序以專案規則表為準。[全角色、技能與判勝細則](../src_backend/src/GAME_LOGIC/RULES.md)

</details>

<a name="interface"></a>

<details>
<summary><strong>牌桌、聊天、角色圖鑑與結算</strong></summary>

桌心的日月鏡在開局前顯示準備情況，開局後顯示目前階段和倒數計時。發言時鏡中顯示玩家頭像，公開亮牌後才展示角色。開啟「公開票型」時，鏡緣連線展示投票去向，聊天中保留逐票記錄。

法官播報期間仍可選人和提交。聊天、私有知識、觀戰名單和結算面板浮在牌桌上，展開或收起時席位保持原位。

| 入口 | 什麼時候用 |
| --- | --- |
| 大廳 | 選服註冊後創建房間、重新整理同服目錄、進入房間或檢視自己的登入憑據。 |
| 牌桌 | 點席位選人，在行動區核對目標並確認。可點底牌上的技能或行動區的分頁標籤切換操作，重複點選會保留選擇。提交後，原位顯示下一項操作或已確認的結果。點「本窗已提交」可核對目前階段的選擇。窄螢幕可獨立捲動席位清單，用「我的底牌」和「聊天」開啟抽屜。手機橫向時，若上下空間不足，倒數計時和行動區會移到席位左側。 |
| 觀戰席 | 游標移到「觀戰席」可預覽名單，點選可保持展開。觸控螢幕直接點開。名單中的「…」提供目前可用的管理操作。 |
| 配牌、配牌與房規 | 點卡牌圖示檢視本局設定，點單張牌看角色圖鑑詳細資料和副本序號。房主點齒輪選擇板型，按勝負與公開資訊、警長與警徽、夜間規則分組調整。展開「編輯角色張數」修改配牌，在固定底列核對總數並套用。 |
| 左側工具 | 點左側「工具」展開工具列，再選說明、圖鑑或 AI 管理。手機入口在左上角。點工具列頂端的箭頭收起，也可按 Esc 返回。 |
| 聊天浮窗 | 右側「聊天」顯示未讀數。收到其他玩家的即時訊息會自動展開，輪到自己決策時自動收起一次。有待辦時新訊息只提示未讀，仍可手動展開。決策完成後若還有未讀的玩家新訊息會自動展開。點浮窗外可收起，點圖釘可保持展開。 |
| 發言 | 點輸入欄會增加書寫空間。按 <kbd>Enter</kbd> 傳送，按 <kbd>Shift</kbd> + <kbd>Enter</kbd> 換行。在左下角切換頻道，頻道較多時可用滾輪或左右滑動。收起浮窗、從復盤回桌或自動重新連線到同一局時，各頻道保留未傳送的草稿和已讀位置。結算後切回全房聊天，局內草稿會清除。 |
| 聊天頻道 | 空閒房間可自由交談。對局中公開發言按順序進行。觀戰者、完成遺言等出局流程的玩家使用觀戰頻道。狼隊與協作技能的私聊只向有資格的席位開放。 |
| 圖鑑與說明 | 「角色圖鑑」查身分與技能，「模板圖鑑」按板型看配牌與房規。「幫助」裡可檢視入桌、調度 AI 和工具列操作。 |
| AI 管理 | 建立模型設定，測試連線，批次拉 AI 進房，再分配座位、準備或移到觀戰席。 |
| 復盤 | 連線時瀏覽器自動記錄目前身分可見的對局資訊。目前版本的復盤頁為入口，對局紀錄瀏覽與匯出仍待開放。 |

<p align="center">
  <img src="images/tools.png" width="420" alt="從左側工具開啟角色圖鑑，查看各角色的簡介">
  <br><sub>左側工具可隨時查角色。<a href="images/chat.png">發言前，在輸入欄左下角確認目前頻道。</a></sub>
</p>

**切換角色。** 從「工具」→「圖鑑」→「角色圖鑑」檢視每個角色的初始陣營和簡述。點開角色可讀完整介紹、原生技能效果和參考玩法。點左右箭頭、按左右方向鍵或在立繪上左右滑動可以逐個切換。要直接跳到某個角色，捲動底部頭像列並點選頭像。點右上角的「×」或按 <kbd>Esc</kbd> 返回原來的清單位置。 [檢視女巫的角色詳細資料範例](images/guide.png)

**檢視結算。** 點結算面板右上角的「收起」回到牌桌。要再次核對勝負和底牌，點「觀戰席」右側的「查看上局結果」。

<p align="center">
  <img src="images/result.png" width="780" alt="上局結果顯示勝利陣營、參賽玩家和已公開的底牌，右上角可收起">
</p>

</details>

<a name="decks"></a>

<details>
<summary><strong>預設配牌與自訂房規</strong></summary>

1. **選擇預設。** 發牌前，房主點牌桌右上角的齒輪，開啟「配牌與房規」，在「板型」下拉式選單中選擇預設。介面會載入所選模板的角色和預設房規。
2. **調整房規。** 在同一面板勾選或取消「警長」「出局亮牌」「公開票型」等選項，用下拉式選單調整「勝利條件」「女巫自救」「同守同救」。勾選「警長」後，還可以在「自爆吞警徽」中選擇「固定單爆」或「固定雙爆」。切換板型會重新載入預設值，建議先選板，再改房規。
3. **增減角色。** 展開「編輯角色張數」，調整每種角色的數量，在面板底部核對總張數。
4. **套用設定。** 點「應用配牌與房規」儲存。所有成員都可以點牌桌頂端的「配牌」卡牌圖示核對生效的設定。套用後，已入座的玩家需要重新準備。

[檢視房主的設定面板](images/rules.png)　[檢視玩家的配牌面板](images/deck.png)

**開局條件與等待發牌的牌桌**

點桌心下方的「開局條件」可以檢視空座、離線和未準備的席號。圖中 12 席已經坐滿，11 人已準備，只等 10 號房主點「準備」就能開始發牌。

![「覺醒孤獨少女」等待開局，桌心下方顯示已準備 11/12，10 號房主的底牌尚未發放](images/waiting.png)

</details>

<a name="ai"></a>

<details>
<summary><strong>AI 管理與入房</strong></summary>

支援 **OpenAI、DeepSeek、Qwen 和小米 MiMo**。瀏覽器直接向廠商發起請求，費用依所選模型計算。每份設定可託管一席。例如獨自試玩六人明牌場時，給自己留一席，再為五名 AI 分別建立設定，取不同暱稱方便辨認。

1. **建立設定。** 開啟「AI 設定」→「新增 AI」，填寫暱稱、廠商、支援工具呼叫的模型和 API Key，選擇思考強度。新 AI 預設使用目前介面語言，可在「思考強度」下方的「AI 語言」中單獨改選，儲存後用於這名 AI 的提示詞、角色與技能說明、公開發言、遺言、狼聊和協作私聊。複製設定會沿用原來的語言。Qwen 使用中國大陸的千問 AI 平台的按量付費金鑰，小米 MiMo 使用小米 MiMo 開放平台的按量付費金鑰。切換廠商需重新填寫 Key。
2. **測試模型。** 選中設定，點「測試聯通」，瀏覽器會按所選強度發起一次工具呼叫。公開網路開桌時建議從實際使用的遊戲網域測試。
3. **拉進目前房間。** 真人先創建或進入目標房間，再開啟「房間調度」。逐行勾選需要的 AI，或點「全選」選中整份名單。「全選」框中的橫線表示只選中了部分 AI。核對底部的已選人數，點「拉入當前房間」。此時 AI 在觀戰席，尚未佔用參賽席。
4. **入座並準備。** 底部兩個按鈕的數字顯示各自可操作的 AI 數量。點「入座並準備」，AI 會依次佔用空席並準備。已經入座的 AI 會在原位準備。若要指定座號，展開相應行的「席位操作」。確認每個參賽席都顯示已準備，由房主點「開始發牌」。
5. **保持託管。** 收起 AI 側欄後可以正常玩自己的席位，託管分頁須保持開啟。發牌後，已參局 AI 的設定鎖定到本局結束，出局、斷線或模型停用期間也一樣。遇到驗證、餘額或模型故障時，「重試模型連接」只會重試原設定。需要修改 Key、模型或語言時，請等結算後再編輯。如果重新託管時找不到原版本，該席會暫停模型請求，繼續按預設規則行動。對局中主動讓 AI 離房會按離場出局處理。

**金鑰儲存在託管裝置上。** 預設的「本機保存」會把 Key 明文寫入目前瀏覽器的 IndexedDB，共用裝置可選「僅當前頁面」。從 v1、v2 或 v3 升級到 AI 設定庫 v4 時，舊設定和金鑰全部刪除，包括已設定語言的 v3 設定。開啟 v4 設定庫時也會刪除殘留的舊格式設定。被清除的設定需要重新新增。有效的 v4 設定、登入身分和對局紀錄保留。

設定庫升級不會清除對局筆記。本次託管重構另行更換了筆記的儲存格式，新版 AI 不再讀取舊格式筆記，也不會接續舊版待寫工作和託管回饋。

AI 每次決策都能看到本局角色的初始陣營、角色簡述和原生技能簡述。各席另有自己的目前角色介紹、參考玩法和所持技能的完整效果。受贈或模仿獲得的技能不會改變公開圖鑑。

開啟警長規則後，每個託管 AI 都可在行動時預選自己的發言方向，預設為順時針。偏好隨託管席保留，直到該 AI 主動修改。輪到警長選擇發言方向時，前端直接提交預選值，不單獨請求模型。

AI 可以按日期、發言人、頻道和關鍵字組合回查自己能看到的對局記錄。工具使用不再限制為每類兩批。每席每個行動時段內，連續失敗 3 次或模型請求達到 10 次時，前端會按目前權限自動處理。只剩交棒、放棄可選技能這類操作時，前端也會直接提交。

遊戲伺服器斷線或持續繁忙時，受影響的 AI 席位暫停發起新的模型請求。已發出的請求仍按原時限等待回覆。連線恢復後，執行器會核對原操作，確認尚未執行且仍有效時自動重發。恢復期間無需為同一個決定再次呼叫模型，通訊故障也不改變連續失敗次數。過期的遊戲操作不會帶到下一個時段，已收到的筆記仍會儲存。具體限制見[託管與重試規則](../src_frontend/DEVELOPMENT.md#为什么这一席没有再请求模型)。

[檢視五名 AI 入座並準備的房間調度範例](images/ai-room.png)

</details>

<a name="hosting"></a>

## 部署與開發

**本機試玩**　[下載相依套件](#setup) → [編譯 Release](#build) → [啟動服務](#local)

**公開網路連線**　[準備伺服器](#deploy) → [建置並發布](#deploy-build) → [邀請玩家](#join)

**日常維護**　[管理服務](#deploy-service) ｜ [更新版本](#deploy-update) ｜ [註冊管理員](#admin)

### 本機建置

<a name="setup"></a>

<details>
<summary><strong>準備工具與下載相依套件</strong></summary>

在 GitHub 上選好要部署的分支或標籤，點 <kbd>Code</kbd> → <kbd>Download ZIP</kbd> 並解壓，或用 Git 複製相應版本。以下指令都從包含 `src_backend/` 和 `src_frontend/` 的**儲存庫根目錄**執行。加入現成房間的玩家只需瀏覽器。

| 平台 | 後端工具鏈 |
| --- | --- |
| Windows | Git、CMake 3.21+、Ninja、Visual Studio 或 Build Tools，勾選「使用 C++ 的桌面開發」並安裝 Windows SDK |
| Linux | Git、CMake 3.21+、Ninja、支援 C++20 的 GCC 或 Clang，以及 vcpkg 所需的系統建置工具 |
| macOS | Xcode Command Line Tools、Git、CMake 3.21+、Ninja，以及 vcpkg 所需的系統建置工具 |

三個平台都可使用 Node.js 26 LTS 或 24 LTS，搭配 npm 準備前端環境。前端下載指令碼會重複使用符合 [package.json](../src_frontend/package.json) 中 `packageManager` 版本的 pnpm。找不到相符版本時，指令碼會用 npm 把它安裝到 `src_frontend/build/dependencies/tools/`，無需全域安裝。Linux 和 macOS 的環境還需要 Perl、pkg-config、autoconf 等工具，完整清單見[後端環境需求](../src_backend/DEVELOPMENT.md#环境依赖)。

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

初次下載會用 vcpkg 建置 Drogon、Boost 等後端相依套件。前端下載指令碼每次預設檢查全部直接相依套件的最新穩定版，可能跨主版本並更新 `package.json` 和 `pnpm-lock.yaml`。重現已驗證環境時使用 `./src_frontend/scripts/download-env.ps1 -Locked` 或 `bash ./src_frontend/scripts/download-env.sh --locked`。相依套件儲存在各專案的 `build/dependencies/`，只改原始碼可直接編譯。

</details>

<a name="build"></a>

<details>
<summary><strong>編譯 Release</strong></summary>

本機試玩可以直接執行下列指令。**準備發布公開網路版本時，先確定瀏覽器要連線的 WSS 位址**，再按[對外部署](#deploy)中的範例編譯前端。`VITE_GAME_WS_URL` 會寫入生成的網頁，部署後修改伺服器上的環境變數，需要重新建置並發布前端才會生效。

| 操作 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| 編譯遊戲伺服器 | `./src_backend/scripts/build-release.ps1` | `bash ./src_backend/scripts/build-release.sh` |
| 型別檢查並編譯前端 | `./src_frontend/scripts/build-release.ps1` | `bash ./src_frontend/scripts/build-release.sh` |

後端可執行檔在 `src_backend/build/release/bin/`，Windows 下名為 `LycanMASX.exe`，Linux 和 macOS 下名為 `LycanMASX`。前端發布目錄是 **`src_frontend/build/dist/`**，其中包含 `index.html` 和它引用的全部資源。

</details>

<a name="local"></a>

<details>
<summary><strong>本機啟動與停止服務</strong></summary>

| 操作 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| 啟動遊戲伺服器 | `./src_backend/scripts/run.ps1` | `bash ./src_backend/scripts/run.sh` |
| 啟動前端開發服務 | `./src_frontend/scripts/run.ps1` | `bash ./src_frontend/scripts/run.sh` |
| 停止前端 | `./src_frontend/scripts/stop.ps1` | `bash ./src_frontend/scripts/stop.sh` |
| 停止後端 | `./src_backend/scripts/stop.ps1` | `bash ./src_backend/scripts/stop.sh` |

依次啟動兩端，瀏覽器開啟 **`http://127.0.0.1:5173/`**。點選「進入游戲」，登入表單的伺服器下方應顯示 `ws://127.0.0.1:28471/ws/game`。前者是網頁，後者是遊戲連線。服務就緒後指令碼返回終端機，開發頁面支援熱更新。重複啟動會顯示已有服務的 PID。

Windows 前端使用本機 Node.js 的副本 `src_frontend/build/run/windows/LycanMASX.Frontend.exe`，避免其他軟體結束時按 `node.exe` 行程名批次清理，誤關開發服務。更新 Node.js 後，停止並重新啟動前端即可更新副本。

#### 清除本機試玩紀錄

在儲存庫根目錄執行以下指令。指令碼顯示前端位址、Edge 設定檔目錄和對局紀錄庫名稱，輸入 `y` 確認一次後，Edge 會開啟一次性頁面清除 `lycan-game-recordings`。直接按即可取消。AI 設定和目前遊戲分頁的登入身分會保留。

| Edge 設定檔目錄 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| `Default` | `./src_frontend/scripts/clear-recordings.ps1` | `bash ./src_frontend/scripts/clear-recordings.sh` |
| `Profile 1` | `./src_frontend/scripts/clear-recordings.ps1 -ProfileDirectory 'Profile 1'` | `bash ./src_frontend/scripts/clear-recordings.sh --profile-directory 'Profile 1'` |

設定檔目錄名稱見 `edge://version` 的「設定檔路徑」。預設使用 `http://127.0.0.1:5173`，服務未啟動時指令碼會啟動本機前端。使用其他本機前端位址時，先啟動該工作區的開發服務，再用 `-Origin`（Bash 為 `--origin`）指定實際試玩位址。若終端機提示對局紀錄庫被佔用，請保持清理頁開啟，關閉持有對局紀錄連線的遊戲分頁。指令會等到 Edge 返回清理結果。

#### Windows 執行原則與指令碼返回值

執行原則攔截本機指令碼時，可在這一次呼叫中指定策略，例如 `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_backend/scripts/download-env.ps1`。其他入口同理。已有指令碼可以用 `$result = & ./src_frontend/scripts/run.ps1` 接收啟動網址和 PID，隨後繼續使用同一終端機。

</details>

<a name="deploy"></a>

### 對外部署

<details>
<summary><strong>準備網域名稱、連接埠和伺服器環境</strong></summary>

下面以**一台使用 systemd 的 Linux 伺服器、一個網域名稱和 Caddy 2** 為例。Caddy 提供 HTTPS 網頁，並把同網域名稱的 `/ws/game` 連線轉給本機遊戲伺服器。登入伺服器後，用有 `sudo` 權限的一般使用者取得和編譯專案。

#### ① 準備網域名稱和連接埠

把下面所有 `game.example.com` 換成自己的網域名稱，將 DNS A 記錄指向伺服器的公用 IPv4 位址。如果設定了 AAAA 記錄，IPv6 也須能到達該伺服器。在雲端安全群組與主機防火牆開放 TCP 80、443。自家路由器後面還需把這兩個連接埠轉送到伺服器。後端預設監聽 `0.0.0.0:28471`，請保持該連接埠對公開網路關閉。安裝 Caddy 的系統服務套件，確保能從外部連到 Caddy 完成憑證驗證。[安裝 Caddy](https://caddyserver.com/docs/install) ｜ [自動 HTTPS](https://caddyserver.com/docs/automatic-https)

#### ② 初次取得儲存庫和下載相依套件

按[準備工具與下載相依套件](#setup)安裝 Linux 工具鏈、Node.js 和 npm。以下指令將預設分支複製到登入使用者的主目錄。已有 Git 工作副本的伺服器可以直接進入現有儲存庫，後續指令中的路徑也要相應替換。

```bash
git clone https://github.com/wozuobuchu/LycanMASX.git "$HOME/LycanMASX" &&
cd "$HOME/LycanMASX" &&
bash ./src_backend/scripts/download-env.sh &&
bash ./src_frontend/scripts/download-env.sh --locked
```

</details>

<a name="deploy-build"></a>

<details>
<summary><strong>建置並發布前後端、設定遊戲服務與 Caddy</strong></summary>

#### ③ 建置並發布前後端

在儲存庫根目錄執行下面的指令。前後端建置都成功後才安裝後端程式和網頁。WSS 位址會寫入網頁，初次部署和每次更新都要使用自己的公開網路位址。

```bash
bash ./src_backend/scripts/build-release.sh &&
VITE_GAME_WS_URL=wss://game.example.com/ws/game bash ./src_frontend/scripts/build-release.sh &&
sudo install -D -m 0755 src_backend/build/release/bin/LycanMASX /usr/local/bin/lycanmasx &&
sudo install -d -m 0755 /srv/lycanmasx &&
sudo cp -R src_frontend/build/dist/. /srv/lycanmasx/
```

Windows 上建置同一份公開網路靜態網頁時，在 PowerShell 中先執行 `$env:VITE_GAME_WS_URL = 'wss://game.example.com/ws/game'`，再執行前端 `build-release.ps1`，將整個 `dist/` 的內容上傳到網站根目錄。使用自訂公開網路連接埠時，在 WSS 位址中明確寫出連接埠，例如 `wss://game.example.com:8443/ws/game`，並相應設定代理和防火牆。

#### ④ 安裝遊戲服務並設定開機自動啟動

如果之前用 `run.sh` 啟動過後端，等目前對局結束後，在**啟動它的那份儲存庫**執行 `bash ./src_backend/scripts/stop.sh`，釋放連接埠 `28471`。隨後創建服務檔案，讓 systemd 用獨立帳號直接執行已發布的後端程式。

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

#### ⑤ 設定 Caddy 並從外網驗收

把以下網站設定區塊加入 `/etc/caddy/Caddyfile`，保留已有的其他網站。`/srv/lycanmasx/index.html` 應可由 Caddy 服務使用者讀取。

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

Caddy 會代理 WebSocket 升級並新增 `X-Forwarded-For` 等轉送標頭。使用其他同機代理時也要為每次上游請求設定轉送標記，後端據此區分公開網路連線與本機管理員註冊。[Caddy 反向代理](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) ｜ [專案身分與連線協定](../src_backend/BACKEND_PROTOCOL.md)

用手機切到行動網路，開啟 `https://game.example.com/`，註冊後進入大廳。再用另一台裝置註冊獨立身分，由一人建房，另一人在「房間目錄」加入同一房間。若網頁能開啟卻進不了大廳，先看登入表單下方的 WSS 網域名稱與連接埠，再看瀏覽器開發者工具中 `/ws/game` 是否完成 `101 Switching Protocols` 握手，以及後端是否正在執行。

</details>

<a name="deploy-service"></a>

<details>
<summary><strong>日常啟停與開機自動啟動</strong></summary>

Caddy 提供靜態網頁和反向代理。同一台 Caddy 上有其他網站時，維護遊戲伺服器只需操作 `lycanmasx`。**停止或重新啟動遊戲伺服器會清除房間和玩家身分**，請等對局結束再操作。[systemctl 指令手冊](https://www.freedesktop.org/software/systemd/man/latest/systemctl.html)

| 操作 | 在伺服器上執行 |
| --- | --- |
| 啟動 / 停止 / 重新啟動遊戲伺服器 | `sudo systemctl start lycanmasx` / `sudo systemctl stop lycanmasx` / `sudo systemctl restart lycanmasx` |
| 啟動 / 停止網站代理 | `sudo systemctl start caddy` / `sudo systemctl stop caddy` |
| 檢視兩項服務的執行狀態 | `systemctl status lycanmasx caddy --no-pager`，兩項都應顯示 `active (running)` |
| 確認兩項服務已開機自動啟動 | `systemctl is-enabled lycanmasx caddy`，兩行都應為 `enabled` |
| 取消遊戲伺服器自動啟動 / 恢復自動啟動並立即啟動 | `sudo systemctl disable lycanmasx` / `sudo systemctl enable --now lycanmasx` |
| 檢視最近的服務日誌 | `sudo journalctl -u lycanmasx -u caddy -n 50 --no-pager` |

</details>

<a name="deploy-update"></a>

<details>
<summary><strong>更新已部署的版本</strong></summary>

用初次部署的帳號進入儲存庫，取得目前分支的更新。若 Git 提示分支已分叉或本機修改會被覆寫，先處理提示再繼續。

```bash
cd "$HOME/LycanMASX" && git pull --ff-only
```

1. 如果新版修改了後端的 `src_backend/vcpkg.json`，重新執行 `bash ./src_backend/scripts/download-env.sh`。如果前端相依套件或 `src_frontend/pnpm-lock.yaml` 有變，重新執行 `bash ./src_frontend/scripts/download-env.sh --locked`。
2. 等目前對局結束，重新執行[建置並發布前後端](#deploy-build)的指令，使用與初次部署相同的 WSS 位址。
3. 發布成功後，執行 `sudo systemctl restart lycanmasx`，再用 `systemctl status lycanmasx --no-pager` 確認服務已啟動。讓玩家重新整理網頁、重新註冊並進入大廳。Caddy 會直接提供更新後的靜態檔案，只有改動 Caddyfile 時才需驗證並重新載入設定。

</details>

<a name="admin"></a>

<details>
<summary><strong>註冊管理員（可選）</strong></summary>

如果在遊戲伺服器本機操作，開啟本機前端，連線 `ws://127.0.0.1:28471/ws/game`，在「高級注冊選項」勾選「注冊為管理員」即可註冊。從自己的電腦管理遠端遊戲伺服器時，可以通過 SSH 本機轉送完成初次註冊。

1. 在自己的電腦上按[本機啟動](#local)中的前端步驟啟動網頁，開啟 `http://127.0.0.1:5173/`。遊戲後端執行在遠端伺服器上。
2. 在自己電腦的終端機執行下面的指令，把 `user@game-server` 換成有連接埠轉送權限的 SSH 帳號和伺服器位址。保持這個終端機開啟，本機的 `38471` 連接埠就會轉送到遠端遊戲伺服器的 `127.0.0.1:28471`。

   ```sh
   ssh -N -L 127.0.0.1:38471:127.0.0.1:28471 user@game-server
   ```

3. 回到本機網頁，選擇「自定義伺服器」，位址填 `127.0.0.1`，連接埠填 `38471`，協定選 `WS`。輸入暱稱，展開「高級注冊選項」，勾選「注冊為管理員」，點「注冊並進入大廳」。
4. 在大廳展開「查看本服登入憑據」，妥善儲存使用者 ID 和身分權杖。隨後可開啟公開網路遊戲網頁，連線同一台遊戲伺服器，在「使用已有身份憑據」中用這兩項憑據登入。確認已通過公開網路登入後，即可在 SSH 終端機按 <kbd>Ctrl</kbd> + <kbd>C</kbd> 關閉隧道。

</details>

<a name="development"></a>

### 參與開發

[配牌與裁定](../src_backend/src/GAME_LOGIC/RULES.md) ｜ [對局引擎](../src_backend/src/GAME_LOGIC/ENGINE.md) ｜ [通訊協定](../src_backend/BACKEND_PROTOCOL.md)

[前端開發](../src_frontend/DEVELOPMENT.md) ｜ [後端開發](../src_backend/DEVELOPMENT.md) ｜ [開源授權](#license)

<details>
<summary><strong>測試、圖鑑更新與日誌排查</strong></summary>

先[編譯 Release](#build)，再從儲存庫根目錄執行測試。後端使用 CTest，前端瀏覽器測試需要 Microsoft Edge。一般測試使用本機模擬回應，不讀取真實模型金鑰。

| 操作 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| 後端一般測試 | `./src_backend/scripts/test-release.ps1` | `bash ./src_backend/scripts/test-release.sh` |
| 後端完整測試 | `./src_backend/scripts/test-release.ps1 release-full` | `bash ./src_backend/scripts/test-release.sh release-full` |
| 前端一般測試 | `./src_frontend/scripts/test-release.ps1` | `bash ./src_frontend/scripts/test-release.sh` |

**完整對局整合測試**需要前後端 Release 產物。在 `src_frontend/` 執行 `node --run test:game`，預設按可用處理器數量調度，最多並行執行 8 項本機測試。資源緊張時可用 `LYCAN_TEST_CONCURRENCY` 調低並行，選板和單項入口見[整合測試並行與選板](../src_frontend/DEVELOPMENT.md#联调并发与选板)。

**擴展驗證**見[後端測試與效能量測](../src_backend/DEVELOPMENT.md#测试)、[前端整合測試和圖鑑驗證](../src_frontend/DEVELOPMENT.md#测试)。[廠商實連測試](../src_frontend/DEVELOPMENT.md#可选的厂商实连)需單獨執行，會產生付費請求。

**新增角色、技能或預設**時，先建置後端，再到 `src_frontend/` 執行 `node --run catalog:update`，最後建置前端。修改規則文件引用的圖鑑文案時用 `node --run catalog:docs`。僅改簡述時無需重新整理文件。詳見[更新圖鑑和協定表](../src_backend/src/GAME_LOGIC/ENGINE.md#更新图鉴和协议表)。

**本機啟動失敗**時檢視相應工程 `build/run/windows/` 或 `build/run/unix/` 下的 `stdout.log`、`stderr.log`。對外部署檢視[服務狀態和日誌](#deploy-service)。

**玩家斷線**時，伺服器從初次發現斷線起預設保留身分和席位 60 秒，倒數計時繼續。主動登出會撤銷身分，重新啟動遊戲伺服器會清除記憶體中的房間與暫時身分。

</details>

<a name="license"></a>

## 著作權與開源授權

Copyright © LycanMASX 專案貢獻者。

LycanMASX 是獨立開發、以非商業目的維護的開源專案。專案實現了經典狼人殺、熱門 Godlie 玩法以及網易《狼人殺》部分玩法規則，具體角色互動以本儲存庫的規則文件為準。本專案未使用其他狼人殺作品的任何程式碼、音效或美術資源。文中提及的作品名稱及商標歸各自權利人所有，名稱僅用於說明玩法來源。

本專案按 **GNU General Public License 第 3 版**（SPDX 識別碼 `GPL-3.0-only`）授權。專案自身的非商業定位不限制使用者依 GPLv3 進行商業使用或散布。散布本專案或修改版時，須遵守 GPLv3 關於保留授權條款及著作權聲明、提供對應的原始碼等條件。第三方相依套件遵循各自的授權條款。[儲存庫授權條款全文](../LICENSE) ｜ [GNU 關於商業散布的說明](https://www.gnu.org/licenses/gpl-faq.html#DoesTheGPLAllowMoney)
