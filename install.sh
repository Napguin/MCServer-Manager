#!/usr/bin/env bash
# Installiert bzw. aktualisiert Minecraft mit Web-Dashboard, wahlweise als
#   network    – Netzwerk: Velocity-Proxy (BungeeCord-Nachfolger) + Lobby + beliebig viele Server
#   standalone – ein einzelner Server für eine kleine Community, ohne Proxy und Lobby
# Kann jederzeit erneut ausgeführt werden: vorhandene Passwörter, Einstellungen und Welten bleiben erhalten.
#
# Ohne Rückfragen (z. B. per Skript):
#   ACCEPT_EULA=yes [MODE=standalone SERVER_NAME="Mein Server" SERVER_MEMORY=4G]
#   [DOMAIN=panel.example.de ACCEPT_LE=yes LE_EMAIL=du@example.de | DASHBOARD_ACCESS=direct] sudo -E bash install.sh
set -euo pipefail

INSTALL_DIR=/opt/mcnetwork
DATA_DIR=$INSTALL_DIR/data
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

green() { printf '\033[32m%s\033[0m\n' "$*"; }
yellow() { printf '\033[33m%s\033[0m\n' "$*"; }
red() { printf '\033[31m%s\033[0m\n' "$*"; }
yes_answer() { [[ "${1,,}" =~ ^(ja|j|yes|y)$ ]]; }

if [[ $EUID -ne 0 ]]; then
  red "Bitte als root ausführen:  sudo bash install.sh"
  exit 1
fi

INTERACTIVE=true
[[ -t 0 ]] || INTERACTIVE=false
FIRST_INSTALL=true
[[ -f "$INSTALL_DIR/.env" ]] && FIRST_INSTALL=false

# ---------- Betriebsart ----------
MODE="${MODE:-}"
MODE="${MODE,,}"
if [[ -n "$MODE" && "$MODE" != network && "$MODE" != standalone ]]; then
  red "MODE muss network oder standalone sein."
  exit 1
fi
if $FIRST_INSTALL; then
  if [[ -z "$MODE" ]] && $INTERACTIVE; then
    echo
    echo "Was möchtest du installieren?"
    echo "  1) Einzelner Server – einfach, für eine kleine Community (ohne Lobby)"
    echo "  2) Netzwerk – mehrere Server mit Lobby und Proxy (Velocity, der Nachfolger von BungeeCord)"
    while [[ -z "$MODE" ]]; do
      read -rp "Auswahl (1/2): " choice
      case "$choice" in
        1) MODE=standalone ;;
        2) MODE=network ;;
      esac
    done
  fi
  MODE="${MODE:-network}"
else
  # Installationen von vor dieser Auswahl sind immer Netzwerke
  installed="$(grep '^SETUP_MODE=' "$INSTALL_DIR/.env" | cut -d= -f2 || true)"
  installed="${installed:-network}"
  if [[ -n "$MODE" && "$MODE" != "$installed" ]]; then
    red "Hier ist schon die Betriebsart '$installed' installiert. Ein Wechsel ist nicht möglich,"
    red "installiere '$MODE' bitte auf einer anderen Maschine."
    exit 1
  fi
  MODE="$installed"
fi
STANDALONE=false
[[ "$MODE" == standalone ]] && STANDALONE=true
PRIMARY=mc-lobby
$STANDALONE && PRIMARY=mc-server

# ---------- Grundpakete & Docker ----------
if command -v apt-get >/dev/null 2>&1; then
  missing=()
  for pkg in curl ca-certificates; do dpkg -s "$pkg" >/dev/null 2>&1 || missing+=("$pkg"); done
  if (( ${#missing[@]} )); then
    DEBIAN_FRONTEND=noninteractive apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${missing[@]}" >/dev/null
  fi
fi
if ! command -v docker >/dev/null 2>&1; then
  green "Docker wird installiert ..."
  curl -fsSL https://get.docker.com | sh
fi
if ! docker compose version >/dev/null 2>&1; then
  red "docker compose fehlt. Bitte das Paket docker-compose-plugin installieren."
  exit 1
fi
systemctl enable --now docker >/dev/null 2>&1 || true

# Port 25565 muss frei sein (z. B. kein alter Minecraft-Server)
if $FIRST_INSTALL && command -v ss >/dev/null 2>&1; then
  if ss -tlnp 2>/dev/null | grep -E ':25565\b' | grep -vq docker-proxy; then
    red "Port 25565 ist schon belegt:"
    ss -tlnp | grep -E ':25565\b' || true
    red "Bitte den alten Minecraft-Server zuerst stoppen, dann install.sh erneut starten."
    exit 1
  fi
fi

# ---------- Dateien nach /opt/mcnetwork ----------
mkdir -p "$INSTALL_DIR"
if [[ "$SRC_DIR" != "$INSTALL_DIR" ]]; then
  green "Kopiere Dateien nach $INSTALL_DIR ..."
  cp -r "$SRC_DIR"/dashboard "$SRC_DIR"/plugins "$SRC_DIR"/velocity "$SRC_DIR"/docker-compose.yml "$INSTALL_DIR"/
  cp "$SRC_DIR"/install.sh "$INSTALL_DIR"/
  [[ -f "$SRC_DIR/README.md" ]] && cp "$SRC_DIR/README.md" "$INSTALL_DIR"/
fi
cd "$INSTALL_DIR"

# ---------- Konfiguration (.env) ----------
rand() { local s; s="$(head -c 128 /dev/urandom | base64 -w0 | tr -dc 'A-Za-z0-9')"; printf '%s' "${s:0:$1}"; }

if [[ ! -f .env ]]; then
  echo
  echo "Minecraft-Server dürfen nur betrieben werden, wenn du die Minecraft-EULA akzeptierst:"
  echo "  https://aka.ms/MinecraftEULA"
  eula="${ACCEPT_EULA:-}"
  if [[ -z "$eula" ]] && $INTERACTIVE; then
    read -rp "Akzeptierst du die EULA? (ja/nein): " eula
  fi
  if ! yes_answer "$eula"; then
    red "Ohne EULA geht es leider nicht. Abbruch."
    exit 1
  fi

  admin_pw=""
  if $INTERACTIVE; then
    echo
    read -rsp "Admin-Passwort fürs Dashboard (leer = zufällig erzeugen): " admin_pw; echo
  fi
  if [[ -z "$admin_pw" ]]; then
    admin_pw="$(rand 20)"
    GENERATED_PW="$admin_pw"
  fi

  if $STANDALONE; then
    # Vorschlag: Arbeitsspeicher minus 2 GB für System, Datenbank und Dashboard (1 bis 8 GB)
    total_gb=$(( ($(awk '/^MemTotal/ {print $2}' /proc/meminfo) + 524288) / 1048576 ))
    suggested=$(( total_gb - 2 ))
    (( suggested >= 1 )) || suggested=1
    (( suggested <= 8 )) || suggested=8
    name="${SERVER_NAME:-}"
    memory="${SERVER_MEMORY:-}"
    if $INTERACTIVE; then
      echo
      [[ -n "$name" ]] || read -rp "Name des Servers (leer = Mein Server): " name
      [[ -n "$memory" ]] || read -rp "Arbeitsspeicher für Minecraft (leer = ${suggested}G): " memory
    fi
    # Zeichen entfernen, die in der .env eine Bedeutung haben
    name="$(printf '%s' "${name:-Mein Server}" | tr -d '"$`\\')"
    memory="${memory^^}"
    [[ ! "$memory" =~ ^[0-9]{1,2}$ ]] || memory="${memory}G"
    if [[ ! "$memory" =~ ^([1-9][0-9]?G|[0-9]{3,5}M)$ ]]; then
      [[ -z "$memory" ]] || yellow "'$memory' ist keine gültige Angabe (z. B. 4G) – nehme ${suggested}G."
      memory="${suggested}G"
    fi
  fi

  cat > .env <<EOF
# Wird von install.sh erzeugt. Diese Datei geheim halten!
DATA_DIR=$DATA_DIR
DASHBOARD_PORT=8080
ADMIN_PASSWORD=$admin_pw
SESSION_SECRET=$(rand 48)
DASHBOARD_API_KEY=$(rand 40)
FORWARDING_SECRET=$(rand 32)
# Wird automatisch auf true gesetzt, wenn das Dashboard per HTTPS läuft
COOKIE_SECURE=false
EOF
  chmod 600 .env
  if $STANDALONE; then
    cat >> .env <<EOF
# Nur für den ersten Start, danach änderst du beides im Dashboard
SERVER_NAME="$name"
SERVER_MEMORY=$memory
EOF
  else
    cat >> .env <<EOF
LOBBY_VERSION=LATEST
LOBBY_MEMORY=1G
EOF
  fi
fi

# Neue Einstellungen ergänzen, falls die .env von einer älteren Version stammt
add_secret() {
  grep -q "^$1=" .env || echo "$1=$(rand "$2")" >> .env
}
add_secret DB_PASSWORD 32
add_secret DB_ROOT_PASSWORD 32
add_secret LP_API_KEY 40
grep -q "^DASHBOARD_DOMAIN=" .env || echo "DASHBOARD_DOMAIN=" >> .env
if ! grep -q "^SETUP_MODE=" .env; then
  profile=network
  if $STANDALONE; then profile=; fi
  {
    echo "# Betriebsart (network oder standalone) – nachträglich nicht ändern"
    echo "SETUP_MODE=$MODE"
    echo "COMPOSE_PROFILES=$profile"
  } >> .env
fi

# ---------- Domain für das Dashboard (optional, mit HTTPS) ----------
# shellcheck disable=SC1091
source .env
DOMAIN="${DOMAIN:-$DASHBOARD_DOMAIN}"
if [[ -z "$DOMAIN" ]] && $FIRST_INSTALL && $INTERACTIVE; then
  echo
  echo "Soll das Dashboard über eine eigene (Sub-)Domain mit HTTPS erreichbar sein? (optional)"
  echo "Die Domain muss schon per DNS (A-Eintrag) auf diesen Server zeigen, z. B. panel.deine-domain.de"
  read -rp "Domain (leer = ohne Domain): " DOMAIN
fi
sed -i "s|^DASHBOARD_DOMAIN=.*|DASHBOARD_DOMAIN=$DOMAIN|" .env

# Ohne Domain: nur per SSH-Tunnel oder direkt über http://IP:8080
if $FIRST_INSTALL && [[ -z "$DOMAIN" ]]; then
  access="${DASHBOARD_ACCESS:-}"
  if [[ -z "$access" ]] && $INTERACTIVE; then
    echo
    echo "Wie willst du das Dashboard ohne Domain öffnen?"
    echo "  1) Per SSH-Tunnel – sicher, empfohlen für Server im Internet"
    echo "  2) Direkt über http://IP:8080 – einfach, aber unverschlüsselt: nur fürs Heimnetz empfohlen"
    read -rp "Auswahl (leer = 1): " choice
    if [[ "$choice" == 2 ]]; then access=direct; fi
  fi
  if [[ "$access" == direct ]]; then
    sed -i '/^DASHBOARD_BIND=/d' .env
    echo "DASHBOARD_BIND=0.0.0.0" >> .env
  fi
fi
DASHBOARD_BIND="$(grep '^DASHBOARD_BIND=' .env | tail -1 | cut -d= -f2 || true)"

# ---------- Ordner und Velocity vorbereiten ----------
mkdir -p "$DATA_DIR/servers" "$DATA_DIR/dashboard" build
if ! $STANDALONE; then
  mkdir -p "$DATA_DIR/velocity/plugins"
  [[ -f "$DATA_DIR/velocity/velocity.toml" ]] || cp velocity/velocity.toml "$DATA_DIR/velocity/velocity.toml"
  printf '%s' "$FORWARDING_SECRET" > "$DATA_DIR/velocity/forwarding.secret"
fi

# ---------- Plugins bauen (in Docker, kein Java auf dem Server nötig) ----------
green "Baue Plugins (beim ersten Mal dauert das ein paar Minuten) ..."
plugins=(network-chat)
$STANDALONE || plugins+=(velocity-sync lobby-selector)
for plugin in "${plugins[@]}"; do
  docker run --rm \
    -v "$INSTALL_DIR/plugins/$plugin":/src \
    -v mcnetwork-gradle-cache:/home/gradle/.gradle \
    -w /src gradle:9-jdk25 \
    gradle build --no-daemon -q
  cp "$INSTALL_DIR/plugins/$plugin/build/libs/$plugin.jar" build/
done
if ! $STANDALONE; then
  cp build/velocity-sync.jar "$DATA_DIR/velocity/plugins/"
  chown -R 1000:1000 "$DATA_DIR/velocity"
fi
chown -R 1000:1000 "$DATA_DIR/servers"

# ---------- HTTPS mit nginx + Let's Encrypt ----------
HTTPS=false
if [[ -n "$DOMAIN" ]]; then
  if [[ -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]]; then
    HTTPS=true
  elif ! command -v apt-get >/dev/null 2>&1; then
    yellow "HTTPS wird automatisch nur auf Debian/Ubuntu eingerichtet – überspringe."
  else
    server_ip="$(curl -s -4 -m 5 https://ifconfig.me || true)"
    domain_ip="$(getent ahostsv4 "$DOMAIN" | awk '{print $1; exit}' || true)"
    if [[ -n "$server_ip" && "$domain_ip" != "$server_ip" ]]; then
      yellow "Achtung: $DOMAIN zeigt auf '${domain_ip:-nichts}', dieser Server hat $server_ip."
      yellow "Das Zertifikat klappt erst, wenn der DNS-Eintrag stimmt."
    fi
    echo
    echo "Für das HTTPS-Zertifikat muss man den Bedingungen von Let's Encrypt zustimmen:"
    echo "  https://letsencrypt.org/repository/"
    le="${ACCEPT_LE:-}"
    if [[ -z "$le" ]] && $INTERACTIVE; then read -rp "Akzeptierst du die Let's-Encrypt-Bedingungen? (ja/nein): " le; fi
    if yes_answer "$le"; then
      email="${LE_EMAIL:-}"
      if [[ -z "$email" ]] && $INTERACTIVE; then read -rp "E-Mail für Ablauf-Warnungen (optional, leer = keine): " email; fi
      green "Richte nginx und HTTPS für $DOMAIN ein ..."
      DEBIAN_FRONTEND=noninteractive apt-get update -qq
      DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nginx certbot python3-certbot-nginx >/dev/null
      cat > /etc/nginx/sites-available/mcnetwork-dashboard <<NGINX
# Dashboard des Minecraft-Netzwerks (HTTPS ergänzt certbot automatisch)
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN;
    client_max_body_size 110m;  # Plugin-Uploads bis 100 MB

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
    }
}
NGINX
      ln -sf /etc/nginx/sites-available/mcnetwork-dashboard /etc/nginx/sites-enabled/mcnetwork-dashboard
      nginx -t && systemctl reload nginx
      if [[ -n "$email" ]]; then mail_arg=(--email "$email"); else mail_arg=(--register-unsafely-without-email); fi
      if certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos "${mail_arg[@]}" --redirect; then
        HTTPS=true
      else
        yellow "Zertifikat fehlgeschlagen – prüfe den DNS-Eintrag und starte install.sh danach erneut."
      fi
    else
      yellow "Ohne Zustimmung kein Zertifikat – das Dashboard ist vorerst nur ohne Domain erreichbar."
    fi
  fi
fi
if $HTTPS; then
  sed -i "s/^COOKIE_SECURE=.*/COOKIE_SECURE=true/" .env
fi

# Firewall (falls ufw aktiv ist): Minecraft und Web freigeben
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
  ufw allow 25565/tcp >/dev/null
  if $HTTPS; then ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; fi
  if [[ "$DASHBOARD_BIND" == 0.0.0.0 ]]; then ufw allow 8080/tcp >/dev/null; fi
fi

# ---------- Starten ----------
is_running() { docker ps --format '{{.Names}}' | grep -qx "$1"; }
PROXY_WAS_RUNNING=false
if is_running mc-velocity; then PROXY_WAS_RUNNING=true; fi
PRIMARY_WAS_RUNNING=false
if is_running "$PRIMARY"; then PRIMARY_WAS_RUNNING=true; fi

green "Starte alle Dienste ..."
docker compose up -d --build

# Docker hinterlässt beim Neuerstellen manchmal einen Namen wie "abc123_mc-dashboard"
fix_name() {
  docker ps --format '{{.Names}}' | grep -qx "$1" && return
  local old
  old="$(docker ps --format '{{.Names}}' | grep -E "^[0-9a-f]+_$1$" | head -1 || true)"
  [[ -n "$old" ]] && docker rename "$old" "$1"
  return 0
}
fix_name mc-dashboard

# Bei einem Update: Proxy und Lobby (bzw. den Einzelserver) neu starten, damit die neuen Plugins geladen werden
if $PROXY_WAS_RUNNING; then
  docker restart mc-velocity >/dev/null
fi
if $PRIMARY_WAS_RUNNING && is_running "$PRIMARY"; then
  docker stop -t 60 "$PRIMARY" >/dev/null
  docker restart mc-dashboard >/dev/null
fi

LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
IP="$(curl -s -4 -m 5 https://ifconfig.me 2>/dev/null || echo "$LAN_IP")"
echo
green "Fertig!"
echo "  Minecraft:   ${IP:-DEINE-IP}  (Port 25565)"
if $HTTPS; then
  echo "  Dashboard:   https://$DOMAIN"
elif [[ "$DASHBOARD_BIND" == 0.0.0.0 ]]; then
  echo "  Dashboard:   http://${LAN_IP:-DEINE-IP}:8080"
  if [[ -n "$IP" && "$IP" != "$LAN_IP" ]]; then echo "               (öffentliche IP: $IP)"; fi
else
  echo "  Dashboard:   per SSH-Tunnel – auf deinem PC:"
  echo "                 ssh -L 8080:localhost:8080 root@${IP:-DEINE-IP}"
  echo "               dann im Browser http://localhost:8080 öffnen"
fi
if [[ -n "${GENERATED_PW:-}" ]] && ! $INTERACTIVE; then
  echo "  Passwort:    steht in $INSTALL_DIR/.env (ADMIN_PASSWORD)"
elif [[ -n "${GENERATED_PW:-}" ]]; then
  echo "  Passwort:    $GENERATED_PW   (steht auch in $INSTALL_DIR/.env)"
fi
echo
if $STANDALONE; then
  echo "Der Minecraft-Server wird jetzt im Hintergrund heruntergeladen und gestartet (1-3 Minuten)."
  echo "Den Fortschritt siehst du im Dashboard unter Server -> Konsole."
else
  echo "Die Lobby wird jetzt im Hintergrund heruntergeladen und eingerichtet (1-3 Minuten)."
  echo "Den Fortschritt siehst du im Dashboard unter Server -> Lobby -> Konsole."
fi
