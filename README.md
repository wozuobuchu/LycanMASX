# LycanMASX

![LycanMASX 游戏界面截图](docs/images/play.png)

LycanMASX 是一个可以自己架服的网页版狼人杀。玩家打开同一个网址，就能和朋友坐上同一张牌桌，也可以让 OpenAI、DeepSeek、Qwen 或小米 MiMo 扮演其中几席。每位玩家只能看到自己有权知道的信息，游戏服务端担任法官，负责发牌、推进昼夜、结算技能和判定胜负。

图鉴收录 **50 种角色和 32 个预设板型**，从六人明牌场到十二人觉醒板，也支持房主自配 **4–16 人**的牌组。已经收到朋友的游戏网址，可以直接从目录里的「其他玩家连接」开始。

## 目录

| 我想做什么 | 从这里开始 |
| --- | --- |
| 在自己的电脑上开一桌 | [准备工具与下载依赖](#setup) → [编译 Release](#build) → [本机启动](#local) |
| 邀请其他人联机 | [公网部署](#deploy) → [其他玩家连接](#join) |
| 学会玩第一局 | [建房、选座与发牌](#first-game) → [昼夜流程与胜负](#rules) → [界面各模块](#interface) |
| 当房主或给 AI 安排座位 | [预设配牌与自定义房规](#decks) → [AI 管理与入房](#ai) |
| 维护服务器或了解授权 | [启停服务与开机自启](#deploy-service) · [更新已部署的版本](#deploy-update) · [注册管理员](#admin) · [测试、日志与项目文档](#development) · [版权与开源许可](#license) |

## 部署教程

<a name="setup"></a>
<a name="后端开发环境"></a>
<a name="前端开发环境"></a>

### 1. 准备工具与下载依赖

在 GitHub 上选好要部署的分支或标签，点 <kbd>Code</kbd> → <kbd>Download ZIP</kbd> 并解压，或用 Git 克隆对应版本。以下命令都从包含 `src_backend/` 和 `src_frontend/` 的**仓库根目录**运行。加入现成房间的玩家只需浏览器。

| 平台 | 后端工具链 |
| --- | --- |
| Windows | Git、CMake 3.21+、Ninja、Visual Studio 或 Build Tools，勾选「使用 C++ 的桌面开发」并安装 Windows SDK |
| Linux | Git、CMake 3.21+、Ninja、支持 C++20 的 GCC 或 Clang，以及 vcpkg 所需的系统构建工具 |
| macOS | Xcode Command Line Tools、Git、CMake 3.21+、Ninja，以及 vcpkg 所需的系统构建工具 |

三个平台都可使用 Node.js 24 构建前端。仓库的 `packageManager` 当前指定 `pnpm@11.25.0`，安装好 Node.js 后可运行 `npm install --global pnpm@11.25.0`。Linux 和 macOS 的依赖还涉及 Perl、pkg-config、autoconf 等工具，完整清单见[后端环境依赖](src_backend/README.md#环境依赖)。[前端版本要求](src_frontend/package.json)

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

首次下载会用 vcpkg 构建 Drogon、Boost 等后端依赖，并按锁文件安装前端依赖。各自产物保存在对应工程的 `build/dependencies/`。同一套环境后续改源码时可直接编译。更新依赖或切换工具链时再运行相应的下载脚本。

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

依次启动两端，浏览器打开 **`http://127.0.0.1:5173/`**。登录表单下方应显示 `ws://127.0.0.1:28471/ws/game`。前者是网页，后者是游戏连接。服务就绪后脚本返回终端，开发页面支持热更新。重复启动会显示已有服务的 PID。

#### 清空本机试玩录像

在仓库根目录运行以下命令。脚本显示前端地址、Edge 配置目录和录像库名称，输入 `y` 确认一次后，Edge 会打开一次性页面清空 `lycan-game-recordings`。直接回车即可取消。AI 配置和当前游戏标签页的登录身份会保留。

| Edge 配置目录 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| `Default` | `./src_frontend/scripts/clear-recordings.ps1` | `bash ./src_frontend/scripts/clear-recordings.sh` |
| `Profile 1` | `./src_frontend/scripts/clear-recordings.ps1 -ProfileDirectory 'Profile 1'` | `bash ./src_frontend/scripts/clear-recordings.sh --profile-directory 'Profile 1'` |

配置目录名见 `edge://version` 的“配置文件路径”。默认使用 `http://127.0.0.1:5173`，服务未启动时脚本会启动本地前端。使用其他本地前端地址时，先启动该工作区的开发服务，再用 `-Origin`（Bash 为 `--origin`）指定实际试玩地址。若终端提示录像库被占用，请保持清理页打开，关闭持有录像连接的游戏标签页。命令会等到 Edge 返回清理结果。

验证清理命令时，可在有桌面环境的机器上进入 `src_frontend/`，运行 `node --run test:recordings`。测试使用隔离的 Edge 配置和虚构录像，其中一项会持续占用录像库 91 秒。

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
bash ./src_frontend/scripts/download-env.sh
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

1. 如果新版修改了后端的 `src_backend/vcpkg.json`，重新运行 `bash ./src_backend/scripts/download-env.sh`。如果前端依赖或 `src_frontend/pnpm-lock.yaml` 有变，重新运行 `bash ./src_frontend/scripts/download-env.sh`。
2. 等当前对局结束，重新执行[构建并发布前后端](#deploy-build)的命令，使用与首次部署相同的 WSS 地址。
3. 发布成功后，执行 `sudo systemctl restart lycanmasx`，再用 `systemctl status lycanmasx --no-pager` 确认服务已启动。让玩家刷新网页、重新注册并进入大厅。Caddy 会直接提供更新后的静态文件，只有改动 Caddyfile 时才需校验并重载配置。

<a name="join"></a>

### 5. 其他玩家连接

1. 向房主要**网页地址和房间号**。在浏览器打开网页，在「游戏服务器」选「默认服务器」。如果房主单独提供了游戏服地址，选「自定义服务器」，在「服务器地址」只填域名或 IP，端口和协议分别选择。公网示例为 `game.example.com`、`443`、`WSS`。
2. 填昵称，点「注册并进入大厅」。在「房间目录」找到对应房间号，点「进入房间」。房间刚建立时可点「刷新房间」。大厅和房间号都属于当前游戏服。
3. 在原标签页重连可点「恢复登录」。换设备时，可在大厅的「查看本服登录凭据」取出用户 ID 和身份令牌，在新设备的「使用已有身份凭据」中登录。**邀请朋友只需发网页地址和房间号，身份令牌请自己保管。**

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

1. **房主建房。** 在大厅点「创建房间」，进入牌桌后打开右上角齿轮「配牌与房规」。初次试玩可选六人明牌场（板型选择器中显示为「6人明牌场」），点「应用配牌与房规」。
2. **玩家入座。** 新进房的成员默认在观战席。想参赛就点一个空席「入座」，再点「准备」。房主可以参赛，也可以留在观战席发牌。需要 AI 补位时，按[AI 入房步骤](#ai)给每个空位分配一席。
3. **核对后发牌。** 任何成员都能点顶部的卡牌图标「配牌」，核对这局的角色和房规。所有游玩席都坐满、在线且已准备后，房主点「开始发牌」。房主重新应用配牌后，全员需要再次准备。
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
| 牌桌 | 看当前阶段、倒计时、座次与法官播报。左侧查看底牌和个人知识，中间处理当前行动，右侧收发聊天。窄屏用「我的底牌」和「聊天」按钮打开对应面板。 |
| 配牌、配牌与房规 | 卡牌图标供全房查看本局配置，齿轮供有权限的成员在开局前选板、改角色张数和房规。 |
| 聊天 | 空闲房间可自由交谈。局中公开发言按顺序进行。观战者、完成遗言等出局流程的玩家使用观战频道。狼队与协作技能的私聊只向有资格的席位开放。 |
| 图鉴与帮助 | 「角色图鉴」查身份与技能，「模板图鉴」按板型看配牌与房规。「帮助」里可查看入桌、调度 AI 和工具栏操作。 |
| AI 管理 | 建立模型配置，测试连接，批量拉 AI 进房，再分配座位、准备或移到观战席。 |
| 复盘 | 联机时浏览器自动记录当前身份可见的对局信息。当前版本的复盘页为入口，录像浏览与导出仍待开放。 |

<a name="decks"></a>

### 4. 预设配牌与自定义房规

1. **选择预设。** 发牌前，房主点牌桌右上角的齿轮，打开「配牌与房规」，在「板型」下拉菜单中选择预设。界面会载入所选模板的角色和默认房规。
2. **调整房规。** 在同一面板勾选或取消「警长」「出局亮牌」「公开票型」等选项，用下拉菜单调整「胜利条件」「女巫自救」「同守同救」。勾选「警长」后，还可以在「自爆吞警徽」中选择「固定单爆」或「固定双爆」。切换板型会重新载入默认值，建议先选板，再改房规。
3. **应用设置。** 点「应用配牌与房规」保存。所有成员都可以点牌桌顶部的「配牌」卡牌图标核对生效的设置。应用后，已入座的玩家需要重新准备。

<a name="ai"></a>

### 5. AI 管理与入房

当前支持 **OpenAI、DeepSeek、Qwen 和小米 MiMo**。每份配置代表一名可调度的 AI 玩家。模型请求由托管席位的浏览器直接发往对应厂商，使用该配置的 API Key，费用按所用厂商和模型计取。纯真人房间可以直接开局。

例如你想独自试玩六人明牌场，可以自己坐一席，再为另外五席各建一份配置。为每席取不同的昵称，开局后就能区分谁在发言。OpenAI 使用 Responses API，DeepSeek、Qwen 和小米 MiMo 使用 Chat Completions API，选择的模型须支持工具调用。Qwen 使用国内千问 AI 平台的按量付费 Key，小米 MiMo 使用小米 MiMo 开放平台的按量付费 Key。

新版首次打开 AI 管理时会清空当前站点的旧 AI 配置及密钥，升级后请重新添加。游戏录像和登录身份保存在各自的存储中。

1. **建立配置。** 打开「AI 配置」→「新增 AI」，填写昵称、厂商、模型和 Key，选择思考强度。Qwen 默认模型为 `qwen3.8-flash`，小米 MiMo 默认模型为 `mimo-v2.6-flash`。两者均可修改模型名，思考默认「关」，可选「开」。DeepSeek 默认「关」，也可选 `low`。OpenAI 默认 `low`，也可选 `medium`。默认的「本机保存」会把配置和 Key 明文存进当前浏览器的 IndexedDB。共用设备可选「仅当前页面」。复制配置会沿用模型与强度，切换厂商后须重新填写 Key。
2. **测试模型。** 在配置名单中点选 AI，点击「测试联通」，浏览器会按所选强度发起一次工具调用。公网开桌时可从实际游戏域名测试。四家厂商的对局推理都可以一次返回多个行动。前端逐项确认，交棒排在最后。工具会忽略额外参数，缺少必填参数时反馈具体字段。失败时在下一次决策说明已完成和未执行的行动。每席每窗最多请求 10 次。最后 8 秒内，本窗首个请求仍可行动。成功回查、单独记笔记，或仍有游戏行动待办时成功私聊、等待队友，可预留一次后续请求。剩余时间 ≤ 8 秒时，排队中的纠错或替换请求会撤销，已发出的请求仍按当前窗口和权限处理。刷新后重新托管同一席位会恢复本窗次数、未使用的预留和最近一次回查的分页位置，后续请求仍计入 10 次上限。最后一次机会只提供游戏行动，旁听席仍可选择等待。第 10 次请求若仍需投刀或答复邀请，工具列表会省去私聊。在 `src_frontend/` 显式运行 `node --run test:live -- --parallel` 可用四家真实 API 各验证一次同回复发言与交棒。

   **`wait`、`end_speak` 和 `pass` 不限批数，其余工具每席每窗每类各有 2 批。** 同一次模型回复中，一个受限类别无论包含多少次合法调用，都只占 1 批。回查、笔记写入、公开发言、阵营聊天、协作聊天分别计批。追加和更新笔记共用笔记额度，多个协作频道共用协作聊天额度。各技能实例共用技能额度，各邀请共用答复额度，其他受限行动按工具分别计批。例如一条回复查 3 次、写 3 条笔记、发 3 条公开消息，各用 1 批，仍可同批交棒。每轮显示受限类别的剩余批数，用完的类别从下轮菜单移除。投票、报名、技能等仍按当前游戏权限逐项确认，交棒最后执行。有效回查即使没有命中也计批，笔记在首条成功写入时计批。笔记本最多 16 条，每条最多 200 个 Unicode 码点，满时仍可更新。同窗刷新或重新托管会恢复剩余额度，换窗后各受限类别重新获得 2 批。
   托管席按当前权限和剩余批数判断可用的游戏行动。如果只剩 `end_speak`（交棒）或 `pass`（放弃剩余技能），前端会直接提交，录像记为自动行动。回查、笔记和等待都不会延迟这一步，也无需再请求模型。
   旁听席调用 `wait` 后会等到出现新情况再决策，同一窗可以多次等待。每次实际请求模型都计入该席每窗 10 次的总上限。
3. **拉进当前房间。** 真人先创建或进入目标房间，再打开「房间调度」，勾选需要的 AI 或「全选」，点「拉入当前房间」。此时 AI 在观战席，尚未占用游玩席。
4. **入座并准备。** 底部两个按钮的数字显示各自可操作的 AI 数量。点「入座并准备」，AI 会依次占用空席并准备。已经入座的 AI 会在原位准备。若要指定座号，展开对应行的「席位操作」。确认每个游玩席都显示已准备，由房主点「开始发牌」。
5. **保持托管。** 收起 AI 侧栏后可以正常玩自己的席位，托管标签页须保持打开。遇到认证、余额或模型名称错误时，查看对应行的提示，点该行的「编辑配置」修正，再回到「房间调度」点「重试模型连接」。托管中使用启动时的配置。局中主动让 AI 离房会按离场出局处理。

<p align="center">
  <img src="docs/images/ai-room.png" width="680" alt="房间调度面板中，三名 AI 已进房，两名已入座准备，另一名仍在观战席。">
  <br><sub>房间调度示例。前两名 AI 已准备，第三名仍在观战，可以单独为它安排席位。</sub>
</p>

<a name="development"></a>
<a name="前端复测"></a>
<a name="阶段-1-复测"></a>

## 测试、日志与项目文档

先显式编译 Release，再运行普通测试。后端使用 CTest 检验已有产物，前端普通测试需要本机安装 Microsoft Edge。普通测试使用本地模拟的模型响应。需要验证真实厂商账户时，单独运行 AI 实连测试，该入口会发送付费请求。

| 操作 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| 后端普通测试 | `./src_backend/scripts/test-release.ps1` | `bash ./src_backend/scripts/test-release.sh` |
| 前端普通测试 | `./src_frontend/scripts/test-release.ps1` | `bash ./src_frontend/scripts/test-release.sh` |
| AI 真实 API 测试（可选） | `./src_frontend/scripts/test-ai-live.ps1` | `bash ./src_frontend/scripts/test-ai-live.sh` |
| 仅测 Qwen，分别验证思考关和开 | `./src_frontend/scripts/test-ai-live.ps1 --provider qwen` | `bash ./src_frontend/scripts/test-ai-live.sh --provider qwen` |
| 仅测小米 MiMo，分别验证思考关和开 | `./src_frontend/scripts/test-ai-live.ps1 --provider xiaomi` | `bash ./src_frontend/scripts/test-ai-live.sh --provider xiaomi` |

<details>
<summary>展开查看日志、连接恢复与联调入口</summary>

| 需要排查的事情 | 查看位置或操作 |
| --- | --- |
| 启动失败或端口占用 | 本机脚本启动的实例查看对应工程 `build/run/windows/` 或 `build/run/unix/` 下的 `stdout.log`、`stderr.log`。公网 systemd 服务的状态与日志见[日常启停与开机自启](#deploy-service)。 |
| 玩家掉线 | 游戏服首次发现断线后默认保留身份及席位 60 秒，局内倒计时继续。主动注销会撤销身份，服务重启会清空内存中的房间和临时身份。 |
| 整局联调 | 构建前后端 Release 后，在 `src_frontend/` 下运行 `node --run test:game`。只跑板型整局可用 `node --run test:matches`，只跑恢复用例可用 `node --run test:recovery`。 |
| 真实 AI 连通测试 | 默认实测 DeepSeek 和 OpenAI，在 `src_frontend/apikey/` 下各放一个文件，文件名含对应厂商名，每个文件只放一行 Key。单测 Qwen 使用 `testkey_qwen.txt`，单测小米 MiMo 使用 `testkey_xiaomi.txt`。也可在 `src_frontend/` 下运行 `node --run test:live -- --provider xiaomi`，将 `xiaomi` 换为 `qwen` 即测千问。两档思考模式各验证一次工具回显和一次模拟投票。 |

</details>

| 深入阅读 | 内容 |
| --- | --- |
| [游戏规则](src_backend/src/GAME_LOGIC/RULES.md) | 完整牌表、技能表、行动窗口、出局连锁和特殊判胜 |
| [后端工程手册](src_backend/README.md) | 平台工具链、vcpkg、编译与 CTest |
| [后端通信协议](src_backend/BACKEND_PROTOCOL.md) | 客户端接入、身份恢复、房间命令与事件 |
| [前端实现与验证记录](src_frontend/FRONTEND_PLAN.md) | Svelte 客户端、牌桌交互、浏览器测试和已实现范围 |
| [前端环境变量示例](src_frontend/.env.example) | 默认游戏服务器、请求超时和重试次数 |

<a name="license"></a>

## 版权与开源许可

Copyright © LycanMASX 项目贡献者。

LycanMASX 是独立开发、以非商业目的维护的开源项目。项目实现了经典狼人杀、热门 Godlie 玩法以及网易《狼人杀》部分玩法规则，具体角色交互以本仓库的规则文档为准。本项目未使用其他狼人杀作品的任何代码、音效或美术资源。文中提及的作品名称及商标归各自权利人所有，名称仅用于说明玩法来源。

本项目按 **GNU General Public License 第 3 版**（SPDX 标识 `GPL-3.0-only`）授权。项目自身的非商业定位不限制使用者依 GPLv3 进行商业使用或分发。分发本项目或修改版时，须遵守 GPLv3 关于保留许可和版权声明、提供相应源代码等条件。第三方依赖遵循各自的许可证。[仓库许可证全文](LICENSE) ｜ [GNU 关于商业分发的说明](https://www.gnu.org/licenses/gpl-faq.html#DoesTheGPLAllowMoney)
