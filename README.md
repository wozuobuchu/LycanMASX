# LycanMASX

![狼人杀 · 碎镜封面](docs/images/cover.png)

LycanMASX 是一个可以自己架服的网页版狼人杀。玩家打开同一个网址，就能和朋友坐上同一张牌桌，也可以让 OpenAI、DeepSeek、Qwen 或小米 MiMo 扮演其中几席。每位玩家只能看到自己有权知道的信息，游戏服务端担任法官，负责发牌、推进昼夜、结算技能和判定胜负。

图鉴收录[全部角色](src_backend/src/GAME_LOGIC/RULES.md#全牌表)和[预设板型](src_backend/src/GAME_LOGIC/RULES.md#配牌)，从六人明牌场到十二人觉醒板，也支持房主自配 **4–16 人**的牌组。已经收到朋友的游戏网址，可以直接从目录里的「其他玩家连接」开始。

点击封面上的「进入游戏」打开登录面板。若本标签页的身份有效，刷新后会直接恢复大厅或牌桌。只想查角色时，在左侧点「工具」→「图鉴」，无需登录。

## 目录

| 我想做什么 | 从这里开始 |
| --- | --- |
| 在自己的电脑上开一桌 | [准备工具与下载依赖](#setup) → [编译 Release](#build) → [本机启动](#local) |
| 邀请其他人联机 | [公网部署](#deploy) → [其他玩家连接](#join) |
| 学会玩第一局 | [建房、选座与发牌](#first-game) → [昼夜流程与胜负](#rules) → [界面各模块](#interface) |
| 当房主或给 AI 安排座位 | [预设配牌与自定义房规](#decks) → [AI 管理与入房](#ai) |
| 维护服务器 | [启停与开机自启](#deploy-service) · [更新版本](#deploy-update) · [注册管理员](#admin) |
| 查规则或读代码 | [配牌与裁定](src_backend/src/GAME_LOGIC/RULES.md) · [对局引擎](src_backend/src/GAME_LOGIC/ENGINE.md) · [通信协议](src_backend/BACKEND_PROTOCOL.md) |
| 参与开发 | [测试与日志](#development) · [后端开发](src_backend/DEVELOPMENT.md) · [前端开发](src_frontend/DEVELOPMENT.md) · [开源许可](#license) |

## 部署教程

<a name="setup"></a>

### 1. 准备工具与下载依赖

在 GitHub 上选好要部署的分支或标签，点 <kbd>Code</kbd> → <kbd>Download ZIP</kbd> 并解压，或用 Git 克隆对应版本。以下命令都从包含 `src_backend/` 和 `src_frontend/` 的**仓库根目录**运行。加入现成房间的玩家只需浏览器。

| 平台 | 后端工具链 |
| --- | --- |
| Windows | Git、CMake 3.21+、Ninja、Visual Studio 或 Build Tools，勾选「使用 C++ 的桌面开发」并安装 Windows SDK |
| Linux | Git、CMake 3.21+、Ninja、支持 C++20 的 GCC 或 Clang，以及 vcpkg 所需的系统构建工具 |
| macOS | Xcode Command Line Tools、Git、CMake 3.21+、Ninja，以及 vcpkg 所需的系统构建工具 |

三个平台都可使用 Node.js 24 构建前端。仓库的 `packageManager` 当前指定 `pnpm@11.25.0`，安装好 Node.js 后可运行 `npm install --global pnpm@11.25.0`。Linux 和 macOS 的依赖还涉及 Perl、pkg-config、autoconf 等工具，完整清单见[后端环境依赖](src_backend/DEVELOPMENT.md#环境依赖)。[前端版本要求](src_frontend/package.json)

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

首次下载会用 vcpkg 构建 Drogon、Boost 等后端依赖。前端下载脚本每次默认检查全部直接依赖的最新稳定版，可能跨主版本并更新 `package.json` 和 `pnpm-lock.yaml`。复现已验证环境时使用 `./src_frontend/scripts/download-env.ps1 -Locked` 或 `bash ./src_frontend/scripts/download-env.sh --locked`。依赖保存在各工程的 `build/dependencies/`，只改源码可直接编译。

<a name="build"></a>

### 2. 编译 Release

本机试玩可以直接执行下列命令。**准备发布公网版本时，先确定浏览器要连接的 WSS 地址**，再按[公网部署](#deploy)中的示例编译前端。`VITE_GAME_WS_URL` 会写入生成的网页，部署后修改服务器上的环境变量，需要重新构建并发布前端才会生效。

| 操作 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| 编译游戏服务端 | `./src_backend/scripts/build-release.ps1` | `bash ./src_backend/scripts/build-release.sh` |
| 类型检查并编译前端 | `./src_frontend/scripts/build-release.ps1` | `bash ./src_frontend/scripts/build-release.sh` |

后端可执行文件在 `src_backend/build/release/bin/`，Windows 下名为 `LycanMASX.exe`，Linux 和 macOS 下名为 `LycanMASX`。前端发布目录是 **`src_frontend/build/dist/`**，其中包含 `index.html` 和它引用的全部资源。

<a name="local"></a>

### 3. 本机启动

| 操作 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| 启动游戏服务端 | `./src_backend/scripts/run.ps1` | `bash ./src_backend/scripts/run.sh` |
| 启动前端开发服务 | `./src_frontend/scripts/run.ps1` | `bash ./src_frontend/scripts/run.sh` |
| 停止前端 | `./src_frontend/scripts/stop.ps1` | `bash ./src_frontend/scripts/stop.sh` |
| 停止后端 | `./src_backend/scripts/stop.ps1` | `bash ./src_backend/scripts/stop.sh` |

依次启动两端，浏览器打开 **`http://127.0.0.1:5173/`**。点击「进入游戏」，登录表单的服务器下方应显示 `ws://127.0.0.1:28471/ws/game`。前者是网页，后者是游戏连接。服务就绪后脚本返回终端，开发页面支持热更新。重复启动会显示已有服务的 PID。

#### 清空本机试玩录像

在仓库根目录运行以下命令。脚本显示前端地址、Edge 配置目录和录像库名称，输入 `y` 确认一次后，Edge 会打开一次性页面清空 `lycan-game-recordings`。直接回车即可取消。AI 配置和当前游戏标签页的登录身份会保留。

| Edge 配置目录 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| `Default` | `./src_frontend/scripts/clear-recordings.ps1` | `bash ./src_frontend/scripts/clear-recordings.sh` |
| `Profile 1` | `./src_frontend/scripts/clear-recordings.ps1 -ProfileDirectory 'Profile 1'` | `bash ./src_frontend/scripts/clear-recordings.sh --profile-directory 'Profile 1'` |

配置目录名见 `edge://version` 的“配置文件路径”。默认使用 `http://127.0.0.1:5173`，服务未启动时脚本会启动本地前端。使用其他本地前端地址时，先启动该工作区的开发服务，再用 `-Origin`（Bash 为 `--origin`）指定实际试玩地址。若终端提示录像库被占用，请保持清理页打开，关闭持有录像连接的游戏标签页。命令会等到 Edge 返回清理结果。

<details>
<summary>Windows 执行策略与脚本返回值</summary>

执行策略拦截本地脚本时，可在这一次调用中指定策略，例如 `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_backend/scripts/download-env.ps1`。其他入口同理。已有脚本可以用 `$result = & ./src_frontend/scripts/run.ps1` 接收启动地址和 PID，随后继续使用同一终端。

</details>

<a name="deploy"></a>

### 4. 公网部署

下面以**一台使用 systemd 的 Linux 服务器、一个域名和 Caddy 2** 为例。Caddy 提供 HTTPS 网页，并把同域名的 `/ws/game` 连接转给本机游戏服。登录服务器后，用有 `sudo` 权限的普通用户拉取和编译项目。

#### ① 准备域名和端口

把下面所有 `game.example.com` 换成自己的域名，将 DNS A 记录指向服务器公网 IPv4。如果配置了 AAAA 记录，IPv6 也须能到达该服务器。在云安全组和机器防火墙放行 TCP 80、443。自家路由器后面还需把这两个端口转发到服务器。后端默认监听 `0.0.0.0:28471`，请保持该端口对公网关闭。安装 Caddy 的系统服务包，确保证书申请能从公网到达 Caddy。[安装 Caddy](https://caddyserver.com/docs/install) ｜ [自动 HTTPS](https://caddyserver.com/docs/automatic-https)

#### ② 首次拉取仓库和下载依赖

按[准备工具与下载依赖](#setup)安装 Linux 工具链、Node.js 和 pnpm。以下命令将默认分支克隆到登录用户的主目录。已有 Git 工作副本的服务器可以直接进入现有仓库，后续命令中的路径也要相应替换。

```bash
git clone https://github.com/wozuobuchu/LycanMASX.git "$HOME/LycanMASX" &&
cd "$HOME/LycanMASX" &&
bash ./src_backend/scripts/download-env.sh &&
bash ./src_frontend/scripts/download-env.sh --locked
```

<a name="deploy-build"></a>

#### ③ 构建并发布前后端

在仓库根目录运行下面的命令。两端都构建成功后才安装后端程序和网页。WSS 地址会写入网页，首次部署和每次更新都要使用自己的公网地址。

```bash
bash ./src_backend/scripts/build-release.sh &&
VITE_GAME_WS_URL=wss://game.example.com/ws/game bash ./src_frontend/scripts/build-release.sh &&
sudo install -D -m 0755 src_backend/build/release/bin/LycanMASX /usr/local/bin/lycanmasx &&
sudo install -d -m 0755 /srv/lycanmasx &&
sudo cp -R src_frontend/build/dist/. /srv/lycanmasx/
```

Windows 上构建同一份公网静态网页时，在 PowerShell 中先执行 `$env:VITE_GAME_WS_URL = 'wss://game.example.com/ws/game'`，再运行前端 `build-release.ps1`，将整个 `dist/` 的内容上传到站点根目录。使用自定义公网端口时，在 WSS 地址中显式写出端口，例如 `wss://game.example.com:8443/ws/game`，并相应配置代理和防火墙。

#### ④ 安装游戏服务并设置开机自启

如果之前用 `run.sh` 启动过后端，等当前对局结束后，在**启动它的那份仓库**执行 `bash ./src_backend/scripts/stop.sh`，释放端口 `28471`。随后创建服务文件，让 systemd 用独立账号直接运行已发布的后端程序。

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

#### ⑤ 配置 Caddy 并从外网验收

把此站点块加入 `/etc/caddy/Caddyfile`，保留已有的其他站点。`/srv/lycanmasx/index.html` 应可由 Caddy 服务用户读取。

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

Caddy 会代理 WebSocket 升级并添加 `X-Forwarded-For` 等转发头。使用其他同机代理时也要为每次上游请求设置转发标记，后端据此区分公网连接与本机管理员注册。[Caddy 反向代理](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) ｜ [项目身份与连接协议](src_backend/BACKEND_PROTOCOL.md)

用手机切到移动网络，打开 `https://game.example.com/`，注册后进入大厅。再用另一台设备注册独立身份，由一人建房，另一人在「房间目录」加入同一房间。若网页能打开却进不了大厅，先看登录表单下方的 WSS 域名与端口，再看浏览器开发者工具中 `/ws/game` 是否完成 `101 Switching Protocols` 握手，以及后端是否正在运行。

<a name="deploy-service"></a>

#### ⑥ 日常启停与开机自启

Caddy 提供静态网页和反向代理。同一台 Caddy 上有其他站点时，维护游戏服只需操作 `lycanmasx`。**停止或重启游戏服会清空房间和玩家身份**，请等对局结束再操作。[systemctl 命令手册](https://www.freedesktop.org/software/systemd/man/latest/systemctl.html)

| 操作 | 在服务器上执行 |
| --- | --- |
| 启动 / 停止 / 重启游戏服 | `sudo systemctl start lycanmasx` / `sudo systemctl stop lycanmasx` / `sudo systemctl restart lycanmasx` |
| 启动 / 停止网站代理 | `sudo systemctl start caddy` / `sudo systemctl stop caddy` |
| 查看两项服务的运行状态 | `systemctl status lycanmasx caddy --no-pager`，两项都应显示 `active (running)` |
| 确认两项服务已开机自启 | `systemctl is-enabled lycanmasx caddy`，两行都应为 `enabled` |
| 取消游戏服自启 / 恢复自启并立即启动 | `sudo systemctl disable lycanmasx` / `sudo systemctl enable --now lycanmasx` |
| 查看最近的服务日志 | `sudo journalctl -u lycanmasx -u caddy -n 50 --no-pager` |

<a name="deploy-update"></a>

#### ⑦ 更新已部署的版本

用首次部署的账号进入仓库，拉取当前分支的更新。若 Git 提示分支已分叉或本地修改会被覆盖，先处理提示再继续。

```bash
cd "$HOME/LycanMASX" && git pull --ff-only
```

1. 如果新版修改了后端的 `src_backend/vcpkg.json`，重新运行 `bash ./src_backend/scripts/download-env.sh`。如果前端依赖或 `src_frontend/pnpm-lock.yaml` 有变，重新运行 `bash ./src_frontend/scripts/download-env.sh --locked`。
2. 等当前对局结束，重新执行[构建并发布前后端](#deploy-build)的命令，使用与首次部署相同的 WSS 地址。
3. 发布成功后，执行 `sudo systemctl restart lycanmasx`，再用 `systemctl status lycanmasx --no-pager` 确认服务已启动。让玩家刷新网页、重新注册并进入大厅。Caddy 会直接提供更新后的静态文件，只有改动 Caddyfile 时才需校验并重载配置。

<a name="join"></a>

### 5. 其他玩家连接

![六人明牌场的第一夜，预言家选中 2 号席，准备查验身份](docs/images/play.png)

*本文截图来自本机 Edge 中的 Release 页面。房间成员、聊天、结算和 AI 调度均使用模拟数据。*

1. 向房主要**网页地址和房间号**。在浏览器打开网页，点击「进入游戏」，在「游戏服务器」选「默认服务器」。如果房主单独提供了游戏服地址，选「自定义服务器」，在「服务器地址」只填域名或 IP，端口和协议分别选择。公网示例为 `game.example.com`、`443`、`WSS`。
2. 填昵称，点「注册并进入大厅」。在「房间目录」找到对应房间号，点「进入房间」。房间刚建立时可点「刷新房间」。大厅和房间号都属于当前游戏服。
3. 在原标签页重连可点「恢复登录」。换设备时，可在大厅的「查看本服登录凭据」取出用户 ID 和身份令牌，在新设备的「使用已有身份凭据」中登录。**邀请朋友只需发网页地址和房间号，身份令牌请自己保管。**

提示可以关闭。点结算面板右上角的「收起」回到牌桌，之后可从「观战席」右侧的「查看上局结果」重新打开。收放面板时，座位保持原位。

桌心圆镜映出山谷，昼夜共用一套风景。法官播报悬在席位上方，播报期间仍可选人和提交。公开票型沿镜缘连线，聊天中保留逐票记录。发言时镜中显示玩家头像，公开亮牌后才展示角色。查验结果只在本人的个人区域提示。

图鉴详情支持左右方向键、底部头像带和滑动立绘。按 Esc 返回原目录，配牌时点开一张牌只查看这一张。系统开启「减少动态效果」后，封面停用视差与漂浮，牌桌保留文字播报。

<p align="center">
  <img src="docs/images/guide.png" width="74%" alt="角色图鉴中的魔镜少女">
  <img src="docs/images/mobile.png" width="19%" alt="手机竖屏的六人牌桌">
</p>

同一局域网内也可以把静态网页放到其他设备能访问的 Web 服务器上。用 HTTP 网页直连时，选择主机的局域网 IP、端口 `28471` 和 `WS`，并在主机防火墙允许局域网访问。`127.0.0.1` 始终指向当前玩家自己的设备。HTTPS 页面使用 `WSS`。

<a name="admin"></a>

### 6. 注册管理员（可选）

如果在游戏服务器本机操作，打开本机前端，连接 `ws://127.0.0.1:28471/ws/game`，在「高级注册选项」勾选「注册为管理员」即可注册。从自己的电脑管理远端游戏服时，可以通过 SSH 本地转发完成首次注册。

1. 在自己的电脑上按[本机启动](#local)中的前端步骤启动网页，打开 `http://127.0.0.1:5173/`。游戏后端运行在远端服务器上。
2. 在自己电脑的终端运行下面的命令，把 `user@game-server` 换成有端口转发权限的 SSH 账号和服务器地址。保持这个终端打开，本机的 `38471` 端口就会转发到远端游戏服的 `127.0.0.1:28471`。

   ```sh
   ssh -N -L 127.0.0.1:38471:127.0.0.1:28471 user@game-server
   ```

3. 回到本机网页，选择「自定义服务器」，地址填 `127.0.0.1`，端口填 `38471`，协议选 `WS`。输入昵称，展开「高级注册选项」，勾选「注册为管理员」，点「注册并进入大厅」。
4. 在大厅展开「查看本服登录凭据」，妥善保存用户 ID 和身份令牌。随后可打开公网游戏网页，连接同一台游戏服，在「使用已有身份凭据」中用这两项凭据登录。确认已通过公网登录后，即可在 SSH 终端按 <kbd>Ctrl</kbd> + <kbd>C</kbd> 关闭隧道。

## 游戏教程

<a name="first-game"></a>

### 1. 从大厅到第一次发牌

1. **房主建房。** 在大厅点「创建房间」，进入牌桌后打开右上角齿轮「配牌与房规」。初次试玩可选「六人明牌场」，点「应用配牌与房规」。
2. **玩家入座。** 新进房的成员默认在观战席。想参赛就点一个空席「入座」，再点「准备」。房主可以参赛，也可以留在观战席发牌。需要 AI 补位时，按[AI 入房步骤](#ai)给每个空位分配一席。
3. **核对后发牌。** 任何成员都能点顶部的卡牌图标「配牌」，核对角色和房规。点日月镜下方的「开局条件」可查看空席或未准备的成员。所有游玩席都坐满、在线且已准备后，房主点「开始发牌」。房主重新应用配牌后，全员需要再次准备。
4. **看自己的牌。** 发牌后看「我的底牌」和「私有知识」。出现「轮到你行动」时，按卡片提示选择技能、点成员区的目标并确认。轮到别人时，可以阅读公共聊天与法官播报。

<a name="rules"></a>

### 2. 一局如何进行，怎样获胜

| 阶段 | 在牌桌上做什么 |
| --- | --- |
| 夜晚 | 有行动的席位按各自窗口操作。例如狼人提交袭击目标，预言家查验阵营，女巫决定用药。查验结果等个人信息在「私有知识」查看。互认且存活的狼队友在符合条件的夜间窗口可以私聊。 |
| 警长竞选 | 启用警长时，按提示决定是否上警。候选人依次发言，可在允许时退水。有票权的警下玩家投票。警长可选择发言方向，放逐时的一票相当于普通玩家的 1.5 票。 |
| 白天发言 | 根据法官播报确认出局情况。轮到自己时在公共聊天输入发言，讲完点「结束发言」，交给下一席。推理可以从昨夜结果、其他玩家的身份声明和前一轮票型入手。 |
| 放逐与响应 | 在成员区选择候选人，再点「确认投票」。最高票并列会进入 PK；放逐 PK 再平票则无人被放逐。猎人开枪、交接警徽、遗言等只在本人有资格时出现，按提示完成即可。 |
| 结算与再开 | 达成胜利条件后公布结果、获胜者和底牌。现存成员可以留在原房，重新准备后再发牌。单局最多 16 回合，第 16 回合结束仍无胜方时判平。 |

**好人**通常以消灭全部狼人取胜。**狼人**在屠边局中需要让开局存在的神职或平民其中一组全部出局，在屠城局中则需要消灭全部好人。咒狐有独立胜利条件，普通孤独少女跟随崇拜对象判定个人胜负。觉醒孤独少女的偶像被放逐时，她会变为狼人；其他出局方式按继承规则处理。复杂技能的结算顺序以项目规则表为准。[全角色、技能与判胜细则](src_backend/src/GAME_LOGIC/RULES.md)

<a name="interface"></a>

### 3. 界面各模块

| 入口 | 什么时候用 |
| --- | --- |
| 大厅 | 选服注册后创建房间、刷新同服目录、进入房间或查看自己的登录凭据。 |
| 牌桌 | 点席位选人，在底部浮卡核对目标并确认。右侧显示提交状态，收起行动卡会隐藏上次回执。点「本窗已提交」查看本轮的选择。点「私有知识」在按钮上方展开个人记录。窄屏可独立滚动席位列表，用「我的底牌」和「聊天」打开抽屉。 |
| 观战席 | 指针移到「观战席」可预览名单，点击可保持展开。触屏直接点开。名单中的「…」提供当前可用的管理操作。 |
| 配牌、配牌与房规 | 点卡牌图标查看本局配置，点单张牌看角色图鉴详情和副本序号。房主点齿轮选择板型，按胜负与公开信息、警长与警徽、夜间规则分组调整。展开「编辑角色张数」修改配牌，在固定底栏核对总数并应用。 |
| 左侧工具 | 点左侧「工具」展开工具条，再选帮助、图鉴或 AI 管理。手机入口在左上角。点工具条顶部的箭头收起，也可按 Esc 返回。 |
| 聊天浮窗 | 右侧「聊天」显示未读数。收到其他玩家的实时消息会自动展开，轮到自己决策时自动收起一次。有待办时新消息只提示未读，仍可手动展开。决策完成后若还有未读的玩家新消息会自动展开。发言和遗言可继续输入，聚焦时输入框放大。点浮窗外可收起，点图钉可保持展开。右上角箭头收起后仍保留各频道草稿。 |
| 聊天 | 在输入框上方靠左切换频道，窄屏可左右滑动。空闲房间可自由交谈。局中公开发言按顺序进行。观战者、完成遗言等出局流程的玩家使用观战频道。狼队与协作技能的私聊只向有资格的席位开放。 |
| 图鉴与帮助 | 「角色图鉴」查身份与技能，「模板图鉴」按板型看配牌与房规。「帮助」里可查看入桌、调度 AI 和工具栏操作。 |
| AI 管理 | 建立模型配置，测试连接，批量拉 AI 进房，再分配座位、准备或移到观战席。 |
| 复盘 | 联机时浏览器自动记录当前身份可见的对局信息。当前版本的复盘页为入口，录像浏览与导出仍待开放。 |

<p align="center">
  <img src="docs/images/avatars.png" width="35%" alt="头像选择器中的玩家头像和 Bot 注册可选的 AI 头像">
  <img src="docs/images/tools.png" width="28%" alt="左侧工具条展开，正在浏览角色图鉴">
  <img src="docs/images/chat.png" width="33%" alt="交谈浮窗中，公共聊天频道位于消息与输入框之间">
  <br><sub>选择头像 · 展开工具查角色 · 在输入框上方确认发言频道</sub>
</p>

<p align="center">
  <img src="docs/images/result.png" width="780" alt="上局结果显示胜利阵营、参赛玩家和已公开的底牌，右上角可收起">
</p>

<a name="decks"></a>

### 4. 预设配牌与自定义房规

1. **选择预设。** 发牌前，房主点牌桌右上角的齿轮，打开「配牌与房规」，在「板型」下拉菜单中选择预设。界面会载入所选模板的角色和默认房规。
2. **调整房规。** 在同一面板勾选或取消「警长」「出局亮牌」「公开票型」等选项，用下拉菜单调整「胜利条件」「女巫自救」「同守同救」。勾选「警长」后，还可以在「自爆吞警徽」中选择「固定单爆」或「固定双爆」。切换板型会重新载入默认值，建议先选板，再改房规。
3. **应用设置。** 点「应用配牌与房规」保存。所有成员都可以点牌桌顶部的「配牌」卡牌图标核对生效的设置。应用后，已入座的玩家需要重新准备。

<details>
<summary>查看开局条件与等待发牌的牌桌</summary>

点桌心下方的「开局条件」可以查看空座、离线和未准备的席号。图中 4、5 号席仍是空座，0 号席尚未准备。

![等待发牌时展开开局条件，底部个人区显示狼形卡背](docs/images/waiting.png)

</details>

<a name="ai"></a>

### 5. AI 管理与入房

支持 **OpenAI、DeepSeek、Qwen 和小米 MiMo**。浏览器直接向厂商发起请求，费用按所选模型计取。每份配置可托管一席。例如独自试玩六人明牌场时，给自己留一席，再为五名 AI 分别建立配置，取不同昵称方便辨认。

1. **建立配置。** 打开「AI 配置」→「新增 AI」，填写昵称、厂商、支持工具调用的模型和 API Key，选择思考强度。Qwen 使用国内千问 AI 平台的按量付费 Key，小米 MiMo 使用小米 MiMo 开放平台的按量付费 Key。切换厂商需重新填写 Key。
2. **测试模型。** 选中配置，点「测试联通」，浏览器会按所选强度发起一次工具调用。公网开桌时建议从实际游戏域名测试。
3. **拉进当前房间。** 真人先创建或进入目标房间，再打开「房间调度」，勾选需要的 AI 或「全选」，点「拉入当前房间」。此时 AI 在观战席，尚未占用游玩席。
4. **入座并准备。** 底部两个按钮的数字显示各自可操作的 AI 数量。点「入座并准备」，AI 会依次占用空席并准备。已经入座的 AI 会在原位准备。若要指定座号，展开对应行的「席位操作」。确认每个游玩席都显示已准备，由房主点「开始发牌」。
5. **保持托管。** 收起 AI 侧栏后可以正常玩自己的席位，托管标签页须保持打开。遇到认证、余额或模型名称错误时，查看对应行的提示，点该行的「编辑配置」修正，再回到「房间调度」点「重试模型连接」。托管中使用启动时的配置。局中主动让 AI 离房会按离场出局处理。

**密钥保存在托管设备上。** 默认的「本机保存」会把 Key 明文写入当前浏览器的 IndexedDB，共用设备可选「仅当前页面」。从 AI 配置库 v1 或 v2 升级到 v3 时会清空旧配置和密钥，需要重新添加。游戏录像和登录身份分开保存。

AI 达到连续失败或调用次数上限时，前端会按当前权限自动处理。只剩交棒、放弃可选技能这类操作时，前端也会直接提交。具体限制见[托管与重试规则](src_frontend/DEVELOPMENT.md#为什么这一席没有再请求模型)。

<p align="center">
  <img src="docs/images/ai-room.png" width="680" alt="房间调度面板中，五名 AI 均已入座准备。">
  <br><sub>房间调度示例。五名 AI 已在六人明牌场入座并准备。</sub>
</p>

<a name="development"></a>

## 测试与日志

先[编译 Release](#build)，再从仓库根目录运行测试。后端使用 CTest，前端浏览器测试需要 Microsoft Edge。普通测试使用本地模拟响应，不读取真实模型密钥。

| 操作 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| 后端普通测试 | `./src_backend/scripts/test-release.ps1` | `bash ./src_backend/scripts/test-release.sh` |
| 后端完整测试 | `./src_backend/scripts/test-release.ps1 release-full` | `bash ./src_backend/scripts/test-release.sh release-full` |
| 前端普通测试 | `./src_frontend/scripts/test-release.ps1` | `bash ./src_frontend/scripts/test-release.sh` |

- **扩展验证**见[后端测试与性能测量](src_backend/DEVELOPMENT.md#测试)、[前端联调和图鉴校验](src_frontend/DEVELOPMENT.md#测试)。[厂商实连测试](src_frontend/DEVELOPMENT.md#可选的厂商实连)需单独运行，会产生付费请求。
- **新增角色、技能或预设**时，先构建后端，再到 `src_frontend/` 运行 `node --run catalog:update`，最后构建前端。只改图鉴文案时用 `node --run catalog:docs`。详见[更新图鉴和协议表](src_backend/src/GAME_LOGIC/ENGINE.md#更新图鉴和协议表)。
- **本机启动失败**时查看对应工程 `build/run/windows/` 或 `build/run/unix/` 下的 `stdout.log`、`stderr.log`。公网部署查看[服务状态和日志](#deploy-service)。
- **玩家掉线**后，服务端从首次发现断线起默认保留身份和席位 60 秒，倒计时继续。主动注销会撤销身份，重启游戏服会清空内存中的房间与临时身份。

<a name="license"></a>

## 版权与开源许可

Copyright © LycanMASX 项目贡献者。

LycanMASX 是独立开发、以非商业目的维护的开源项目。项目实现了经典狼人杀、热门 Godlie 玩法以及网易《狼人杀》部分玩法规则，具体角色交互以本仓库的规则文档为准。本项目未使用其他狼人杀作品的任何代码、音效或美术资源。文中提及的作品名称及商标归各自权利人所有，名称仅用于说明玩法来源。

本项目按 **GNU General Public License 第 3 版**（SPDX 标识 `GPL-3.0-only`）授权。项目自身的非商业定位不限制使用者依 GPLv3 进行商业使用或分发。分发本项目或修改版时，须遵守 GPLv3 关于保留许可和版权声明、提供相应源代码等条件。第三方依赖遵循各自的许可证。[仓库许可证全文](LICENSE) ｜ [GNU 关于商业分发的说明](https://www.gnu.org/licenses/gpl-faq.html#DoesTheGPLAllowMoney)
