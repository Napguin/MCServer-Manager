# Minecraft server with dashboard

🇩🇪 [Deutsche Anleitung](README.md)

📖 **[Go to the wiki](https://github.com/Napguin/MCServer-Manager/wiki/EN-Home):** step by step with SSH, keys, installation and use

During installation you choose the language (German or English) and one of two modes:

| | **Single server** | **Network** |
|---|---|---|
| Meant for | a small community | several game modes on one address |
| Servers | exactly one (Paper) | as many as you like, added in the dashboard |
| Proxy | none | Velocity (the successor to BungeeCord) |
| Lobby, compass, NPCs, cosmetics … | no | yes |
| Dashboard, console, plugins, files | yes | yes |
| Roles, permissions, prefixes (LuckPerms) | yes | yes |
| Ban, mute, kick, vanish, `/admin` | yes | yes, network-wide |
| MOTD, server icon, maintenance mode | yes | yes |
| EssentialsX (`/home`, `/tpa` …) | yes | yes, except in the lobby |
| Memory of the machine | from 4 GB | from 4 GB, 8 GB is better |

The mode cannot be changed later. A **domain is optional in both cases**.

## Installing on a new server

**You need:**
- a server with **Ubuntu 22.04/24.04 or Debian 12/13**, at least **4 GB RAM** and root access
- optionally a **(sub)domain for the dashboard**, e.g. `panel.your-domain.com`, whose DNS A record already points to the server. Without a domain you reach the dashboard through an SSH tunnel or directly at `http://IP:8080`.

**1. Log in to the server and install:**

```bash
ssh root@YOUR-SERVER-IP
```

```bash
apt update && apt install -y git && git clone https://github.com/Napguin/MCServer-Manager.git mcnetwork && cd mcnetwork && bash install.sh
```

**2. The script asks for:**
1. the **language** (setup and dashboard; you can switch the dashboard at any time)
2. the **mode**: single server or network
3. whether you accept the **Minecraft EULA**
4. the **admin password** for the dashboard (empty = generated)
5. for a single server: **name** and **memory**
6. the **domain** for the dashboard (empty = no domain)
7. without a domain: access only through an **SSH tunnel** (secure, recommended on the internet) or directly at **http://IP:8080** (unencrypted, only meant for your home network)
8. with a domain: whether you accept the **Let's Encrypt terms**, and optionally an e-mail address

It then installs Docker, builds the plugins (a few minutes the first time), sets up nginx with HTTPS if you use a domain, and starts everything. The addresses are shown at the end.

Without questions, e.g. from a script:

```bash
ACCEPT_EULA=yes SETUP_LANG=en MODE=standalone SERVER_NAME="My Community" SERVER_MEMORY=4G DASHBOARD_ACCESS=direct bash install.sh
```

**3. First steps in the dashboard:**
1. **Permissions** → “Create default roles”, then find your Minecraft name under “Players” and give yourself the **Owner** role.
2. **MOTD** → text and icon for the server list.
3. **Name & tab** (network: **Lobby & tab**) → name and tab list.
4. Network only: **Server** → “+ Add server”, e.g. Survival.
5. Connect in Minecraft with the server's IP or domain.
6. Friends only? Enter `whitelist on` and `whitelist add <name>` in the console. Without a whitelist, anyone who knows the address can join.

**Ports:** only **25565** (Minecraft) and, with a domain, **80/443** (dashboard) need to be open. If `ufw` is active, the script opens them itself.

Everything is stored in `/opt/mcnetwork`, worlds in `/opt/mcnetwork/data/servers/<id>`, credentials in `/opt/mcnetwork/.env`.

## Using the dashboard

- **Language:** switch between German and English at the top right or on the login page. Your browser remembers the choice.
- **Server types:** Paper (recommended, plugins), Purpur (Paper with more settings), Folia (very many players, few plugins), Fabric (mods). A single server uses Paper.
- **Plugins / mods:** search Modrinth (only shows what fits the server), upload a `.jar`, update or remove. Restart the server afterwards.
- **Files:** browse the server's folders and edit config files in the browser (Ctrl+S saves).
- **Console:** shows the logs and sends commands, e.g. `op YourName`.
- **Edit:** change the name and memory; in a network also description, icon, menu slot, “protected” and “hide”.
- **In game:** `/admin server` shows all servers to start, stop, restart or put into maintenance mode (permission `network.servers`).

## Roles and permissions

- **“Create default roles”** creates Player → VIP → Moderator → Admin → Owner with suitable permissions: players can use `/home`, `/tpa` and `/msg`, moderators get `/admin`, kick, mute, bans up to 30 days and vanish. Admin and Owner can do everything.
- **Switches per role:** under “Edit” you turn each feature on or off. It takes effect immediately. Inherited permissions are marked and can still be turned off for a role; roles that inherit from it follow the change.
- **“Turn on recommended”** adds the suitable permissions to roles that already existed.
- **Individual permissions**, e.g. from other plugins, can be given to a role or a player: allowed or denied, everywhere or on one server, permanently or for a limited time.
- **Protected servers** (network): only players with `network.server.<id>` can join.

## Moderation

- `/admin` opens a menu with all players: teleport, kick, mute, ban. Changing game mode, opening inventories and setting ranks each need their own permission.
- `/kick`, `/ban <player> [7d|perm] [reason]`, `/unban`, `/mute <player> [1h|perm] [reason]`, `/unmute` and `/vanish` apply network-wide in a network.
- The **Players** page shows who is online, active bans and mutes, and the history.

## Lobby (network only)

- Ready-made lobby world with a compass menu, double jump, launch pads, scoreboard, hologram and tab list. All texts can be edited in German and English.
- Commands: `/build` (build mode), `/setspawn`, `/sethologram`, `/spawn`, `/servers`; `/hub` or `/lobby` returns from any server.
- **Lobby extras** are placed in game (permission `lobby.admin`) and edited in the dashboard:

| What | Commands |
|---|---|
| Hologram | `/holo create <name> <text>` (`\|` = new line) |
| NPC | `/npc create <name> <player name\|mob>`, then `/npc action <name> server <id>` (for security, commands can only be set in the dashboard) |
| Server sign | look at a sign, `/serversign <server-id>` |
| Parkour | `/parkour create <name>`, `/parkour checkpoint <name>`, `/parkour finish <name>`, `/parkour leaderboard <name>` |
| Cosmetics | chest in the inventory or `/cosmetics` |

**Languages in game:** players with a German Minecraft see German, everyone else sees English.

## Dashboard without a domain (SSH tunnel)

```bash
ssh -L 8080:localhost:8080 root@YOUR-SERVER-IP
```

While this window is open, the dashboard is at `http://localhost:8080`. You can add a domain later: `DOMAIN=panel.your-domain.com bash /opt/mcnetwork/install.sh`.

## Updating and changing things

- **Install a new version** (passwords, settings and worlds are kept):
  ```bash
  cd ~/mcnetwork && git pull && bash install.sh
  ```
- **Change the default language:** `SETUP_LANG=en bash install.sh`
- **Change the admin password:** edit `/opt/mcnetwork/.env`, then `cd /opt/mcnetwork && docker compose up -d dashboard`.
- **Move to another machine:** `sudo bash migrate.sh export` on the old one, copy the file, `sudo bash migrate.sh import <file>` on the new one, then install as usual. This script's messages are in German.

## Troubleshooting

| Problem | Solution |
|---|---|
| Server stays on “Setting up” | Open the console. It is usually still downloading or short of memory. |
| “Proxy offline” | Check the proxy logs, or run `docker logs mc-velocity` on the server. |
| “LuckPerms is not reachable” | Wait 1–2 minutes on first start. Otherwise check `docker logs mc-luckperms-api` and `docker logs mc-mariadb`. |
| Plugin build fails | Check the output of `install.sh`. |
| Show all containers | `docker ps -a --filter name=mc-` |

## Security

- After 5 wrong passwords the address is locked for 10 minutes.
- Never forward port 8080 in your router: without a domain the connection is not encrypted.
- Whoever takes over the dashboard controls the whole machine, because it controls Docker. Use a long password (at least 12 characters).
- Only install plugins from sources you trust. Every plugin knows the password of the shared permissions database.
- Staff with the same or a higher role weight cannot be kicked, muted, banned or demoted. In game you can only assign roles below your own; with all permissions (`*`), also your own. Server operators can no longer use `/lp`.
- The containers run with as few system privileges as possible, Minecraft servers also with a memory limit (configured RAM × 1.5 + 1.5 GB).
