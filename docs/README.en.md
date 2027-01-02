<h1 align="center">
  <img src="images/lycanmasx.svg" alt="LycanMASX · Werewolf" width="100%">
</h1>

<p align="center">
  <a href="../README.md">LycanMASX</a> &nbsp; / &nbsp; <strong>English</strong> &nbsp; · &nbsp; <a href="README.zh-Hans.md">简体中文</a> &nbsp; · &nbsp; <a href="README.zh-Hant.md">繁體中文</a> &nbsp; · &nbsp; <a href="README.ja.md">日本語</a>
</p>

<p align="center">
  <strong>LycanMASX · Open-source Werewolf in your browser</strong>
</p>

<p align="center">
  <strong>Host your own game.</strong> Friends can join from a computer or phone. <strong>Humans and AI share the table</strong>, and each AI can use a different model.
  <br>
  Seat 4–16 players. Pick one of <a href="../src_backend/src/GAME_LOGIC/RULES.md#配牌">35 presets</a> or <strong>set your own rules and build a deck</strong> from <a href="../src_backend/src/GAME_LOGIC/RULES.md#全牌表">55 roles</a>.
</p>

<p align="center">
  <a href="#join">Join</a>&ensp; <a href="#first-game">First game</a>&ensp; <a href="#decks">Decks</a>&ensp; <a href="#ai">Seat AI</a>&ensp; <a href="#setup">Set up</a>&ensp; <a href="#development">Develop</a>
</p>

<p align="center">
  <a href="images/play.png"><img src="images/play.png" width="100%" alt="Night one of Awakened Loner. The Seer in seat 10 selects seat 9 for inspection."></a>
  <br>
  <a href="images/cover.png"><img src="images/cover.png" width="23%" alt="Title screen"></a>
  <a href="images/waiting.png"><img src="images/waiting.png" width="23%" alt="All twelve seats are occupied. The host is the last to get ready."></a>
  <a href="images/sheriffspeech.png"><img src="images/sheriffspeech.png" width="23%" alt="Day one. The Seer in seat 10 speaks during the Sheriff election."></a>
  <a href="images/spec.png"><img src="images/spec.png" width="23%" alt="Day three. Seat 10 is out and spectating, with personal marks still on the seats."></a>
  <br><sub>Awakened Loner · 12 players · Select a screenshot to enlarge it</sub>
</p>

<a name="about"></a>

## About the game

### You're the Seer. Can you win Big Fish's vote?

**At night**, you check your neighbor in seat 9. She's a wolf. You mark her seat accordingly. Only you can see that mark.

**At dawn**, both of you run for Sheriff. She speaks first.

> “I'm the Seer. I checked Big Fish last night. She's with the village. Big Fish, you've got my back for Sheriff, right?”

Now it's your turn. **Can you convince Big Fish that the player who just vouched for her is a wolf?**

<p align="center">
  <img src="images/day-night.svg" width="620" alt="The central mirror shows night actions on the left and daytime speeches on the right.">
</p>

### Play with friends, AI, or both

Bring a full group of friends or face five AI opponents on your own. Only three of you online for a standard twelve-player game? Give the other nine seats to models of your choice.

Mix **OpenAI, DeepSeek, Qwen and Xiaomi MiMo** at one table. Each AI sees only what its seat is entitled to see. It speaks, votes and uses skills. Wolves who know each other can discuss their target in private at night.

<p align="center">
  <a href="images/ai-room.png"><img src="images/ai-room.png" width="52%" alt="Five AI players seated and ready in Dispatch"></a>
  <a href="images/chat.png"><img src="images/chat.png" width="36%" alt="Seats 11 and 7 ask why seat 1 voted for seat 10."></a>
</p>

Bring your own API keys. Each provider bills you for its model calls. [Set up AI seats →](#ai)

### Drew an unfamiliar role? Open the guide

The Witch has one antidote and one poison. If she saves someone tonight, she can't use her own poison the same night. Whether she can save herself depends on the room rules.

Open **Tools → Guide** to look up a role's faction, skills and playing tips, even before you sign in.

![The Witch's portrait and badge, with skill descriptions, navigation arrows and a strip of role portraits.](images/guide.png)

### Start with a preset or build your own deck

Curious how roles from different presets interact? Start from any preset, then add or remove cards, including duplicate roles. The host can change victory conditions, the Sheriff election, role reveals and the Witch's self-save rule independently. [Customize a game →](#decks)

<p align="center">
  <a href="images/deck.png"><img src="images/deck.png" width="47%" alt="Twelve cards and the room rules for Mirror Mystery"></a>
  <a href="images/rules.png"><img src="images/rules.png" width="49%" alt="The host's controls for presets, rules and role counts"></a>
  <br><sub>Left, the 12-player Mirror Mystery deck. Select a card to read its skills. Right, the host's Deck &amp; rules panel.</sub>
</p>

<a name="play"></a>

## How to play

The interface initially follows your browser's language preferences. Open **Tools → LANG** to choose Simplified Chinese (CHS), Traditional Chinese (CHT), English (EN) or Japanese (JA). Your device remembers the choice. Select **AUTO** to follow the browser again. Switching languages preserves chat messages and each AI's language.

Have a URL and room number? Start with [joining a room](#join). Hosts can follow [your first game](#first-game). New players may want to read about [day and night](#rules) and [table controls](#interface).

<a name="join"></a>

<details>
<summary><strong>Join a room or resume a session</strong></summary>

Select **Play** on the title screen. Refreshing a tab with a valid identity takes you back to the lobby or table. **Tools → Guide** is available without signing in. The system's reduced motion setting turns off parallax and floating effects on the cover. Text announcements remain visible at the table.

![Select Play on the title screen to open the sign-in panel.](images/cover.png)

1. Ask the host for the **web address and room number**. Open the page, select **Play**, then **Game server → Default server**. If the host supplied a separate game endpoint, choose **Custom server**. Enter only the domain or IP in **Host**, then set the port and protocol separately, for example `game.example.com`, `443`, `WSS`.
2. Enter a nickname. Use **Choose avatar** or leave it on **Auto**. For a regular player, leave both boxes under **Advanced** unchecked and select **Join lobby**.
3. In **Rooms**, find your room number and choose **Join**. Try **Refresh rooms** if the host just created it. Each game server has its own lobby and room numbers.
4. In the original tab, choose **Resume**. To switch devices, open **View server credentials** in the lobby. Enter the user ID and identity token under **Use saved credentials** on the new device. **Keep your token private. Friends only need the web address and room number.**

<p align="center">
  <img src="images/login.png" width="43%" alt="Advanced registration with Admin and Bot unchecked">
  <img src="images/avatars.png" width="37%" alt="Standard avatars and the reserved AI avatars">
  <br><sub>Left, registration for a human player. Right, the extra avatars available when Bot is checked.</sub>
</p>

On a LAN, serve the static site from a web server the other devices can reach. For a direct connection from an HTTP page, select the host's LAN IP, port `28471` and `WS`. Allow LAN traffic through the host firewall. `127.0.0.1` always refers to the player's own device. Use `WSS` from HTTPS pages.

</details>

<a name="first-game"></a>

<details>
<summary><strong>From the lobby to your first move</strong></summary>

1. **Create a room.** In the lobby, choose **Create**. Open the gear in the upper right of the table for **Deck & rules**. For a first game, try **Open Six** and select **Apply deck & rules**.
2. **Take a seat.** Everyone starts as a spectator. Choose **Sit** at an empty seat, then **Ready**. The host can play or deal from the spectator area. [Invite AI players](#ai) to fill any gaps.
3. **Check the table and deal.** Anyone can use the **Deck** icon at the top to inspect the cards and rules. **Requirements** beneath the central mirror lists empty seats and players who aren't ready. When every playing seat is occupied, online and ready, the host selects **Deal**. Applying the deck again resets everyone's ready status.
4. **Check your hand.** On a wide display, your role and skills are at bottom left and your actions at bottom right. On a phone, open **Hand**. **Private intel** keeps results such as your inspections visible only to you.
5. **Make a move.** When you see **Your turn**, select a skill and target, then check the seat number before confirming. As the Seer, for instance, select seat 2, verify the target in the action area and press **Use**.

<p align="center">
  <img src="images/mobile.png" width="290" alt="Open Six on a phone. The Seer has selected seat 2, with actions below the seat list.">
  <br><sub>In Open Six, the tick on seat 2 marks the target. The question mark on seat 3 is your own Unsure mark. <a href="images/play.png">See the twelve-player desktop layout</a></sub>
</p>

Use **…** on a seat to mark a player as Villager, Power, Wolf or Unsure. Only you can see your marks. They have no effect on targets or votes. Reopen the menu to change a mark or select **Clear**.

</details>

<a name="rules"></a>

<details>
<summary><strong>Day, night and victory conditions</strong></summary>

You see only the information available to your seat. The server acts as judge, deals the cards, advances the phases, resolves skills and determines the winners.

| Phase | What to do |
| --- | --- |
| Night | Act when prompted. Wolves choose an attack, the Seer checks a faction and the Witch decides whether to use a potion. Look for results in **Private intel**. Living wolves who know each other can chat privately during eligible night phases. |
| Sheriff election | Choose **Run** or **Decline**. A check and highlighted corners show your confirmed choice. You can change it until everyone answers. Anyone who ran loses their vote in this election. Withdrawing during campaign speeches or a runoff is final. The Sheriff sets the speaking direction and has 1.5 votes in an exile ballot. |
| Daytime discussion | Listen to the judge for eliminations. On your turn, speak in public chat and select **End talk** to pass the floor. Try comparing last night's results with role claims and earlier votes. |
| Exile and responses | Select a candidate, then **Vote**. A tie for first goes to a runoff. Another tie means no exile. Follow the prompts if you can fire as the Hunter, pass the badge or leave last words. |
| Results and next game | The result shows the winning side, winners and roles. Stay in the room and ready up to play again. If no one has won after round 16, the game is a draw. |

The **village** usually wins by eliminating all wolves. Under **Group**, the wolves win by eliminating either all power roles or all villagers from a group present at the start. Under **Faction**, they must eliminate the entire village side. The Cursed Fox has a separate win condition. The Loner shares the outcome of the player she idolizes. The Awakened Loner becomes a wolf if her idol is exiled. Other exits follow the inheritance rules. See the [full role, resolution and victory rules](../src_backend/src/GAME_LOGIC/RULES.md) for interactions.

</details>

<a name="interface"></a>

<details>
<summary><strong>Table controls, chat, the guide and results</strong></summary>

The mirror at the center shows readiness before the deal, then the phase and countdown. It shows the speaker's avatar and reveals a role only after a public reveal. With **Show votes** on, lines around the rim trace the votes and the chat logs each ballot.

You can select targets and submit actions while the judge speaks. Chat, private intel, the spectator list and results open over the table without moving the seats.

| Control | When to use it |
| --- | --- |
| Lobby | Create or enter a room, refresh the directory for this server or view your credentials. |
| Table | Select a seat, check the target and confirm. Switch actions using a skill on your card or a tab in the action area. Selecting it again keeps your choice. After submission, the same area shows the next action or the result. Check **Sent this turn** for confirmed choices. On narrow screens the seat list scrolls independently. **Hand** and **Chat** open drawers. In landscape the timer and controls move to the left if needed. |
| Viewer | Hover for a preview or click to pin the spectator list. Tap to open on touchscreens. The **…** menu shows the management actions you can currently take. |
| Deck and Deck & rules | Open the card icon to see this game's setup. Select a card for its guide entry and copy number. The host uses the gear to change presets, victory and reveal rules, Sheriff and badge options, and night rules. Expand **Role counts**, check the total at the bottom and apply. |
| Tools | Open **Tools** on the left for help, the guide and AI controls. On phones, look at the top left. Use the arrow or <kbd>Esc</kbd> to close. |
| Chat panel | **Chat** shows the unread count. Incoming player messages open the panel. It folds once when you need to decide. While you have an action pending, new messages only update the count and you can still open chat manually. After you act, unread player messages reopen it. Click outside to close or use the pin to keep it open. |
| Speaking | Focus the input for more room. Press <kbd>Enter</kbd> to send and <kbd>Shift</kbd> + <kbd>Enter</kbd> for a new line. Switch channels at bottom left, scrolling or swiping if needed. Each channel keeps drafts and read positions when folded, on return from replay or when reconnecting to the same game. Results clear game drafts and restore whole-room chat. |
| Channels | Between games, everyone can chat. During play, public speakers take turns. Spectators and eliminated players who have finished their exit actions use spectator chat. Only eligible players see pack and collaboration channels. |
| Guide and Help | **Roles** covers identities and skills. **Presets** lists cards and rules. **Help** explains joining, seating AI and using the toolbar. |
| AI controls | Create profiles, test connections and invite a group. Assign seats, ready the players or move them to the spectator area. |
| Replay | Your browser automatically records what your identity can see during online play. The replay page is a placeholder. Browsing and export are still in development. |

<p align="center">
  <img src="images/tools.png" width="420" alt="Open Tools and the guide to read role summaries.">
  <br><sub>Look up roles at any time. <a href="images/chat.png">Check the channel at the bottom left before sending.</a></sub>
</p>

**Browse roles.** Open **Tools → Guide → Roles** to see each starting faction and summary. Select a role for its story, native skills and tips. Use the arrows, the left and right keys or a swipe on the portrait to browse. Select a portrait along the bottom to jump directly to it. Press **×** or <kbd>Esc</kbd> to return to your place in the list. [See the Witch entry](images/guide.png)

**Review the result.** Choose **Hide** at the top right to return to the table. Next to **Viewer**, choose **View last result** to check the outcome and roles again.

<p align="center">
  <img src="images/result.png" width="780" alt="The previous game's result shows the winning side, participants and revealed roles.">
</p>

</details>

<a name="decks"></a>

<details>
<summary><strong>Presets and custom rules</strong></summary>

1. **Pick a preset.** Before the deal, open the gear at the top right and choose a **Preset** in **Deck & rules**. This loads the roles and default rules for that setup.
2. **Adjust the rules.** Toggle **Sheriff**, **Reveal on exit** and **Show votes**. Set **Win rule**, **Self-save** and **Guard + save**. If the Sheriff is enabled, **Badge loss** allows **One blast** or **Two blasts**. Choose the preset first, since switching it resets the defaults.
3. **Change the deck.** Expand **Role counts** and adjust each quantity. Check the total at the bottom.
4. **Save.** Select **Apply deck & rules**. Everyone can review the active settings under **Deck**. Seated players must ready up again.

[Host settings](images/rules.png) · [Player deck view](images/deck.png)

**Who is the table waiting for?**

**Requirements** below the mirror lists vacant, offline and unready seats. All 12 seats in this example are filled, but only 11 players are ready. The host in seat 10 needs to select **Ready** before dealing.

![Awakened Loner before the deal. The host in seat 10 sees 11 of 12 players ready.](images/waiting.png)

</details>

<a name="ai"></a>

<details>
<summary><strong>Set up AI players and bring them into a room</strong></summary>

The browser calls **OpenAI, DeepSeek, Qwen or Xiaomi MiMo** directly. The provider charges you for the model you choose. Each profile controls one seat. To try Open Six alone, leave yourself a seat and create five AI profiles with distinct nicknames.

1. **Create a profile.** In **Profiles → Add AI**, enter a nickname, provider, model with tool calling and API key. Choose **Reasoning**. **AI language** below it defaults to the interface language. It controls prompts, role and skill descriptions, speeches, last words, pack chat and collaboration chat for this seat. Duplicates inherit the original language. Qwen requires a pay-as-you-go key from the mainland China Qwen AI platform. MiMo requires a pay-as-you-go key from the Xiaomi MiMo platform. Enter a new key when switching providers.
2. **Check the connection.** Select the profile and press **Test**. The browser requests one tool call at the chosen reasoning level. For a public game, test from the domain players will use.
3. **Invite the players.** Create or join the room yourself, then open **Dispatch**. Check individual rows or use **All**. A dash in the checkbox indicates a partial selection. Check the count at the bottom and select **Invite to room**. The AI players join as spectators.
4. **Seat them.** Each bottom button shows how many selected players it can act on. **Seat & ready** fills vacant seats in order and readies players already seated. To pick a particular seat, open that row's **Seat tools**. Once every playing seat is ready, the host can **Deal**.
5. **Keep the hosting tab open.** You can close the sidebar and play your own seat. From the deal until settlement, profiles stay locked even if the AI is out, disconnected or disabled. After authentication, credit or model errors, **Retry model** uses the original profile. Wait until the game ends to edit the key, model or language. If the original profile is missing on recovery, the seat pauses model calls and follows automatic defaults. Making an AI leave mid-game eliminates it.

**Keys stay on the hosting device.** The default **Device** option stores them in plain text in the browser's IndexedDB. Choose **This tab** on shared devices. Upgrading the AI profile database from v1, v2 or v3 to v4 deletes old profiles and keys, even v3 profiles with a language set. Opening v4 also removes leftover profiles in old formats. Recreate deleted profiles. Valid v4 profiles, login identities and game recordings are retained.

The database upgrade leaves game notes intact. The new AI controller uses a different format, so it no longer reads older notes or resumes old queued writes and feedback.

Each decision includes the starting factions, short role descriptions and native skill summaries for the roles in play. Each AI also receives its current role, playing tips and full effects of its own skills. Gifts and copied skills leave the public guide unchanged.

With a Sheriff in play, each AI can set its preferred speaking direction during its turn. It defaults to clockwise and persists until changed. When the Sheriff must choose, the client submits the preference without another model call.

AI players can search their own visible history by day, speaker, channel and keyword together. There is no two-batch limit per tool type. After three consecutive failures or ten model requests for a seat in one action window, the client handles the turn using its current permissions. If all that remains is ending a speech or passing on optional skills, the client submits directly.

If the game server disconnects or stays busy, affected seats pause new calls. Existing calls keep their deadlines. On reconnection the client checks each command and resends it only if it remains valid and hasn't run. Recovery reuses the decision and leaves the failure count unchanged. Expired actions stay in their original window. Notes already received are saved. See [hosting and retries](../src_frontend/DEVELOPMENT.md#为什么这一席没有再请求模型).

[Five AI players seated and ready in Dispatch](images/ai-room.png)

</details>

<a name="hosting"></a>

## Hosting and development

**Run locally**　[Dependencies](#setup) → [Build](#build) → [Start services](#local)

**Play online**　[Prepare a server](#deploy) → [Publish the game](#deploy-build) → [Invite players](#join)

**Maintenance**　[Manage services](#deploy-service) · [Update](#deploy-update) · [Register an admin](#admin)

### Local setup

<a name="setup"></a>

<details>
<summary><strong>Install tools and download dependencies</strong></summary>

Choose a branch or tag on GitHub and use <kbd>Code</kbd> → <kbd>Download ZIP</kbd>, then extract it. Alternatively, clone that revision with Git. Run commands from the **repository root**, which contains `src_backend/` and `src_frontend/`, unless indicated otherwise. Players joining an existing server only need a browser.

| Platform | Backend tools |
| --- | --- |
| Windows | Git, CMake 3.21+, Ninja, Visual Studio or Build Tools with the Desktop development with C++ workload and the Windows SDK |
| Linux | Git, CMake 3.21+, Ninja, GCC or Clang with C++20 support and the system build tools required by vcpkg |
| macOS | Xcode Command Line Tools, Git, CMake 3.21+, Ninja and the system build tools required by vcpkg |

Use Node.js 26 LTS or 24 LTS with npm for the frontend on all three platforms. The setup script reuses pnpm if it matches `packageManager` in [package.json](../src_frontend/package.json). Otherwise npm installs the required version under `src_frontend/build/dependencies/tools/`. No global installation is needed. On Linux and macOS, check the [backend prerequisites](../src_backend/DEVELOPMENT.md#环境依赖) for Perl, pkg-config, autoconf and other tools.

**Windows (PowerShell)**

```powershell
./src_backend/scripts/download-env.ps1
./src_frontend/scripts/download-env.ps1
```

**Linux / macOS (Bash)**

```bash
bash ./src_backend/scripts/download-env.sh
bash ./src_frontend/scripts/download-env.sh
```

On the first run, vcpkg builds backend dependencies such as Drogon and Boost. By default the frontend script checks all direct dependencies for the latest stable release on every run. It may cross major versions and update `package.json` and `pnpm-lock.yaml`. To reproduce the tested versions, run `./src_frontend/scripts/download-env.ps1 -Locked` or `bash ./src_frontend/scripts/download-env.sh --locked`. Dependencies stay in each project's `build/dependencies/`. After source-only changes you can go straight to the build.

</details>

<a name="build"></a>

<details>
<summary><strong>Build the release</strong></summary>

For local play, run the commands below. **For a public site, choose the WSS endpoint before building the frontend.** Follow [public deployment](#deploy). The build embeds `VITE_GAME_WS_URL` in the site. If you change the variable on the server, rebuild and republish the frontend for the change to take effect.

| Task | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| Build the game server | `./src_backend/scripts/build-release.ps1` | `bash ./src_backend/scripts/build-release.sh` |
| Type-check and build the frontend | `./src_frontend/scripts/build-release.ps1` | `bash ./src_frontend/scripts/build-release.sh` |

Find the server in `src_backend/build/release/bin/`. The executable is `LycanMASX.exe` on Windows and `LycanMASX` on Linux and macOS. Publish the entire **`src_frontend/build/dist/`** directory, including `index.html` and all referenced assets.

</details>

<a name="local"></a>

<details>
<summary><strong>Start and stop local services</strong></summary>

| Task | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| Start the game server | `./src_backend/scripts/run.ps1` | `bash ./src_backend/scripts/run.sh` |
| Start the frontend dev server | `./src_frontend/scripts/run.ps1` | `bash ./src_frontend/scripts/run.sh` |
| Stop the frontend | `./src_frontend/scripts/stop.ps1` | `bash ./src_frontend/scripts/stop.sh` |
| Stop the backend | `./src_backend/scripts/stop.ps1` | `bash ./src_backend/scripts/stop.sh` |

Start the backend, then the frontend. Open **`http://127.0.0.1:5173/`** and select **Play**. The login form should show `ws://127.0.0.1:28471/ws/game` below the server selector. The first address serves the page, the second connects to the game. The scripts return when the services are ready. Development pages support hot reload. Running a start script again prints the existing PID.

On Windows the dev server runs a copy of the local Node.js executable at `src_frontend/build/run/windows/LycanMASX.Frontend.exe`. This keeps other apps from stopping it when they clean up processes named `node.exe`. Stop and restart the frontend to refresh the copy after updating Node.js.

#### Clear local playtest recordings

Run the command for your Edge profile from the repository root. Check the displayed frontend URL, profile directory and database name. Enter `y` to open a one-time Edge page that clears `lycan-game-recordings`. Press Enter without typing to cancel. AI profiles and your current tab's login are preserved.

| Edge profile directory | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| `Default` | `./src_frontend/scripts/clear-recordings.ps1` | `bash ./src_frontend/scripts/clear-recordings.sh` |
| `Profile 1` | `./src_frontend/scripts/clear-recordings.ps1 -ProfileDirectory 'Profile 1'` | `bash ./src_frontend/scripts/clear-recordings.sh --profile-directory 'Profile 1'` |

Find the directory name under **Profile path** at `edge://version`. The script defaults to `http://127.0.0.1:5173` and starts the local frontend if needed. For another local origin, first start that workspace's dev server and pass its address with `-Origin` or `--origin` in Bash. If the database is busy, keep the cleanup page open and close game tabs that use it. The command waits for Edge to report the result.

#### PowerShell execution policy and return values

If the execution policy blocks a local script, specify a policy for that invocation, for example `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_backend/scripts/download-env.ps1`. The same pattern works for the other scripts. A calling script can use `$result = & ./src_frontend/scripts/run.ps1` to capture the URL and PID and continue in the same terminal.

</details>

<a name="deploy"></a>

### Public deployment

<details>
<summary><strong>Prepare the domain, ports and server</strong></summary>

This example uses **one Linux server running systemd, one domain and Caddy 2**. Caddy serves the site over HTTPS and forwards `/ws/game` to the game server on the same machine. Sign in as a regular user with `sudo` access to fetch and build the project.

#### ① Configure DNS and ports

Replace `game.example.com` throughout with your domain. Point the DNS A record at the public IPv4 address. If you publish an AAAA record, IPv6 must also reach this server. Allow TCP 80 and 443 in the cloud security group and host firewall. Behind a home router, forward both ports to the server. Keep the backend's `0.0.0.0:28471` listener closed to the public. Install Caddy as a system service and make sure certificate validation can reach it. [Install Caddy](https://caddyserver.com/docs/install) · [Automatic HTTPS](https://caddyserver.com/docs/automatic-https)

#### ② Clone the repository and install dependencies

Install the Linux toolchain, Node.js and npm as described under [setup](#setup). The commands below clone the default branch into your home directory. If you have a checkout, enter that directory and adjust later paths to match.

```bash
git clone https://github.com/wozuobuchu/LycanMASX.git "$HOME/LycanMASX" &&
cd "$HOME/LycanMASX" &&
bash ./src_backend/scripts/download-env.sh &&
bash ./src_frontend/scripts/download-env.sh --locked
```

</details>

<a name="deploy-build"></a>

<details>
<summary><strong>Publish the game and configure systemd and Caddy</strong></summary>

#### ③ Build and publish both components

Run this from the repository root. The server and site install only after both builds succeed. The WSS endpoint is embedded in the site, so use your public address on every build, including updates.

```bash
bash ./src_backend/scripts/build-release.sh &&
VITE_GAME_WS_URL=wss://game.example.com/ws/game bash ./src_frontend/scripts/build-release.sh &&
sudo install -D -m 0755 src_backend/build/release/bin/LycanMASX /usr/local/bin/lycanmasx &&
sudo install -d -m 0755 /srv/lycanmasx &&
sudo cp -R src_frontend/build/dist/. /srv/lycanmasx/
```

To build the same public site on Windows, first run `$env:VITE_GAME_WS_URL = 'wss://game.example.com/ws/game'` in PowerShell. Run the frontend `build-release.ps1` and upload the contents of `dist/` to the site root. Include a custom port in the URL, for example `wss://game.example.com:8443/ws/game`, and configure the proxy and firewall accordingly.

#### ④ Install the service and enable it at boot

If the backend is already running via `run.sh`, wait for the game to end. In **the checkout you started it from**, run `bash ./src_backend/scripts/stop.sh` to free port `28471`. Create the service file below so systemd runs the published executable under a dedicated account.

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

#### ⑤ Configure Caddy and test from outside your network

Add this site block to `/etc/caddy/Caddyfile`. Keep any other sites already configured. The Caddy service user must be able to read `/srv/lycanmasx/index.html`.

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

Caddy handles the WebSocket upgrade and adds forwarding headers such as `X-Forwarded-For`. If you use another local proxy, set forwarding headers on every upstream request. The backend uses them to distinguish public connections from local admin registration. [Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) · [Identity and connection protocol](../src_backend/BACKEND_PROTOCOL.md)

Turn off Wi-Fi on a phone and open `https://game.example.com/` over mobile data. Register and enter the lobby. Register a second identity on another device. Have one player create a room and the other join it from **Rooms**. If the site loads but the lobby doesn't, check the WSS domain and port on the login form. In browser developer tools, check for `101 Switching Protocols` on `/ws/game` and verify that the backend is running.

</details>

<a name="deploy-service"></a>

<details>
<summary><strong>Start, stop and monitor services</strong></summary>

Caddy serves static files and proxies the game connection. If it hosts other sites, manage just `lycanmasx` for game maintenance. **Stopping or restarting the game server clears rooms and player identities.** Wait for active games to finish. [systemctl reference](https://www.freedesktop.org/software/systemd/man/latest/systemctl.html)

| Task | Run on the server |
| --- | --- |
| Start / stop / restart the game server | `sudo systemctl start lycanmasx` / `sudo systemctl stop lycanmasx` / `sudo systemctl restart lycanmasx` |
| Start / stop the web proxy | `sudo systemctl start caddy` / `sudo systemctl stop caddy` |
| Check both services | `systemctl status lycanmasx caddy --no-pager` should show `active (running)` for both. |
| Check startup at boot | `systemctl is-enabled lycanmasx caddy` should print `enabled` twice. |
| Disable game autostart / enable and start now | `sudo systemctl disable lycanmasx` / `sudo systemctl enable --now lycanmasx` |
| Read recent logs | `sudo journalctl -u lycanmasx -u caddy -n 50 --no-pager` |

</details>

<a name="deploy-update"></a>

<details>
<summary><strong>Update a deployed game</strong></summary>

Sign in with the account you used to deploy. Pull the current branch from inside the checkout. Resolve any divergence or local changes that would be overwritten before continuing.

```bash
cd "$HOME/LycanMASX" && git pull --ff-only
```

1. If `src_backend/vcpkg.json` changed, rerun `bash ./src_backend/scripts/download-env.sh`. If frontend dependencies or `src_frontend/pnpm-lock.yaml` changed, run `bash ./src_frontend/scripts/download-env.sh --locked`.
2. Wait for games to finish, then repeat the [build and publish steps](#deploy-build) using the same WSS endpoint.
3. Run `sudo systemctl restart lycanmasx` and confirm with `systemctl status lycanmasx --no-pager`. Ask players to refresh, register again and enter the lobby. Caddy serves the new files immediately. Validate and reload Caddy only after changing the Caddyfile.

</details>

<a name="admin"></a>

<details>
<summary><strong>Register an administrator (optional)</strong></summary>

On the game server machine, open the local frontend, connect to `ws://127.0.0.1:28471/ws/game` and check **Admin** under **Advanced** when registering. To register on a remote server from your own computer, use SSH local forwarding.

1. Start the frontend on your computer using the [local instructions](#local) and open `http://127.0.0.1:5173/`. The game server runs on the remote host.
2. Run the command below on your computer. Replace `user@game-server` with the remote address and an SSH user allowed to forward ports. Leave the terminal open. Local port `38471` forwards to `127.0.0.1:28471` on the remote server.

   ```sh
   ssh -N -L 127.0.0.1:38471:127.0.0.1:28471 user@game-server
   ```

3. In the local page, select **Custom server** and use `127.0.0.1`, `38471` and `WS`. Enter a nickname, expand **Advanced**, check **Admin** and choose **Join lobby**.
4. In the lobby, open **View server credentials**. Save the user ID and token securely. Open the public site, connect to the same server and sign in using **Use saved credentials**. Once that works, press <kbd>Ctrl</kbd> + <kbd>C</kbd> in the SSH terminal to close the tunnel.

</details>

<a name="development"></a>

### Contributing

[Decks and rulings](../src_backend/src/GAME_LOGIC/RULES.md) · [Game engine](../src_backend/src/GAME_LOGIC/ENGINE.md) · [Protocol](../src_backend/BACKEND_PROTOCOL.md)

[Frontend development](../src_frontend/DEVELOPMENT.md) · [Backend development](../src_backend/DEVELOPMENT.md) · [License](#license)

<details>
<summary><strong>Tests, catalog updates and troubleshooting</strong></summary>

[Build the release](#build) first, then run tests from the repository root. Backend tests use CTest. Frontend browser tests need Microsoft Edge. Standard tests simulate responses locally and do not read real model keys.

| Task | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| Standard backend tests | `./src_backend/scripts/test-release.ps1` | `bash ./src_backend/scripts/test-release.sh` |
| Full backend suite | `./src_backend/scripts/test-release.ps1 release-full` | `bash ./src_backend/scripts/test-release.sh release-full` |
| Standard frontend tests | `./src_frontend/scripts/test-release.ps1` | `bash ./src_frontend/scripts/test-release.sh` |

**Full game integration** requires both release builds. Run `node --run test:game` in `src_frontend/`. It uses half the available CPU parallelism by default, up to eight concurrent local tests. Set `LYCAN_TEST_CONCURRENCY` to reduce it. See [concurrency and preset selection](../src_frontend/DEVELOPMENT.md#联调并发与选板) for individual suites.

**Further checks** include [backend tests and benchmarks](../src_backend/DEVELOPMENT.md#测试) and [frontend integration and catalog checks](../src_frontend/DEVELOPMENT.md#测试). Run [live provider tests](../src_frontend/DEVELOPMENT.md#可选的厂商实连) separately. These calls incur charges.

**Adding roles, skills or presets.** Build the backend, run `node --run catalog:update` in `src_frontend/` and build the frontend. Use `node --run catalog:docs` to refresh guide text quoted in the rules. Changes to short descriptions alone need no documentation refresh. See [updating the catalog and protocol tables](../src_backend/src/GAME_LOGIC/ENGINE.md#更新图鉴和协议表).

**Local startup issues.** Check `stdout.log` and `stderr.log` in the relevant project's `build/run/windows/` or `build/run/unix/`. For deployed games, check [service status and logs](#deploy-service).

**Disconnections.** By default the server keeps the player's identity and seat for 60 seconds after it first detects a disconnect. The timer keeps running. Signing out revokes that identity. Restarting the game server clears all rooms and temporary identities held in memory.

</details>

<a name="license"></a>

## Copyright and license

Copyright © LycanMASX contributors.

LycanMASX is an independently developed open-source project maintained on a noncommercial basis. It implements classic Werewolf, popular Godlie variants and selected rules from NetEase's 狼人杀. The rules in this repository define how roles interact. The project uses no code, sound effects or artwork from other Werewolf titles. Names and trademarks belong to their respective owners and are mentioned only to identify the sources of the rules.

This project is licensed under the **GNU General Public License, version 3 only** (`GPL-3.0-only`). The maintainers' noncommercial goals do not restrict commercial use or distribution allowed under GPLv3. When distributing the project or a modified version, comply with GPLv3, including its requirements to preserve license and copyright notices and provide corresponding source code. Third-party dependencies retain their own licenses. [Full license](../LICENSE) · [GNU on commercial distribution](https://www.gnu.org/licenses/gpl-faq.html#DoesTheGPLAllowMoney)
