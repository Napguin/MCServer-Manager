#!/usr/bin/env bash
# Umzug des ganzen Netzwerks auf einen anderen Server (z. B. eine VM auf Proxmox).
#
# 1. Alter Server:  sudo bash migrate.sh export
#    → stoppt alle Minecraft-Server und Dienste sauber und packt /opt/mcnetwork in eine Datei
# 2. Datei auf den neuen Server kopieren, z. B.:  scp /root/mcnetwork-umzug-*.tar.gz root@NEU:/root/
# 3. Neuer Server:  sudo bash migrate.sh import /root/mcnetwork-umzug-....tar.gz
#    → packt alles nach /opt/mcnetwork aus
# 4. Neuer Server:  git clone https://github.com/Napguin/MCServer-Manager.git mcnetwork && cd mcnetwork && sudo bash install.sh
#    → installiert Docker, baut die Plugins und startet alles mit den alten Daten
#
# Mitgenommen wird alles: Welten, Plugins und deren Configs, Dashboard-Einstellungen, MOTD, Lobby-Extras,
# Rechte (LuckPerms-Datenbank), Banns sowie die Passwörter aus .env.
set -euo pipefail

INSTALL_DIR=/opt/mcnetwork
INFRA='^mc-(velocity|dashboard|mariadb|luckperms-api)$'

green() { printf '\033[32m%s\033[0m\n' "$*"; }
yellow() { printf '\033[33m%s\033[0m\n' "$*"; }
red() { printf '\033[31m%s\033[0m\n' "$*"; }

if [[ $EUID -ne 0 ]]; then
  red "Bitte als root ausführen (sudo bash migrate.sh ...)."
  exit 1
fi

export_data() {
  [[ -f "$INSTALL_DIR/.env" ]] || { red "$INSTALL_DIR/.env fehlt – ist das hier wirklich der alte Server?"; exit 1; }
  local servers
  servers="$(docker ps --format '{{.Names}}' | grep '^mc-' | grep -Ev "$INFRA" || true)"

  echo "Das stoppt alle Minecraft-Server, den Proxy und das Dashboard (Spieler fliegen raus)."
  echo "Laufende Server: ${servers//$'\n'/, }"
  if [[ "${YES:-}" != "1" ]]; then
    read -rp "Jetzt stoppen und einpacken? (ja/nein): " answer
    [[ "$answer" =~ ^(j|ja|y|yes)$ ]] || { echo "Abgebrochen."; exit 1; }
  fi

  for c in $servers; do
    green "Speichere und stoppe $c ..."
    docker exec "$c" rcon-cli save-all flush >/dev/null 2>&1 || true
    docker stop -t 60 "$c" >/dev/null
  done
  green "Stoppe Proxy, Dashboard und Datenbank ..."
  (cd "$INSTALL_DIR" && docker compose stop)

  local file
  file="/root/mcnetwork-umzug-$(date +%Y-%m-%d-%H%M).tar.gz"
  green "Packe $INSTALL_DIR nach $file ..."
  # Build-Ergebnisse und Caches werden auf dem neuen Server ohnehin neu gebaut
  tar --numeric-owner -czf "$file" -C "$(dirname "$INSTALL_DIR")" \
    --exclude='mcnetwork/plugins/*/build' --exclude='mcnetwork/plugins/*/.gradle' \
    --exclude='mcnetwork/dashboard/node_modules' --exclude='mcnetwork/build' \
    --exclude='mcnetwork/data/servers/*/logs' --exclude='mcnetwork/data/servers/*/cache' \
    "$(basename "$INSTALL_DIR")"
  (cd "$(dirname "$file")" && sha256sum "$(basename "$file")" > "$(basename "$file").sha256")

  echo
  green "Fertig: $file ($(du -h "$file" | cut -f1))"
  echo "Prüfsumme: $file.sha256"
  echo
  echo "Die Datei jetzt auf den neuen Server kopieren, z. B.:"
  echo "  scp $file $file.sha256 root@NEUER-SERVER:/root/"
  echo
  yellow "Alles ist gestoppt. Soll der alte Server doch weiterlaufen:"
  yellow "  cd $INSTALL_DIR && docker compose start   (Lobby bzw. Einzelserver startet dann von selbst, andere Server im Dashboard)"
}

import_data() {
  local file="${1:-}"
  [[ -f "$file" ]] || { red "Datei nicht gefunden: ${file:-(keine angegeben)}"; exit 1; }
  if [[ -f "$file.sha256" ]]; then
    green "Prüfe die Datei ..."
    (cd "$(dirname "$file")" && sha256sum -c "$(basename "$file").sha256") || { red "Prüfsumme stimmt nicht – Datei neu kopieren."; exit 1; }
  fi
  if [[ -f "$INSTALL_DIR/.env" && "${FORCE:-}" != "1" ]]; then
    red "$INSTALL_DIR ist schon eingerichtet. Zum Überschreiben: FORCE=1 bash migrate.sh import $file"
    exit 1
  fi
  if docker ps --format '{{.Names}}' 2>/dev/null | grep -q '^mc-'; then
    red "Hier laufen schon Netzwerk-Container – bitte erst stoppen (cd $INSTALL_DIR && docker compose down)."
    exit 1
  fi

  green "Packe nach $INSTALL_DIR aus ..."
  mkdir -p "$(dirname "$INSTALL_DIR")"
  tar --numeric-owner -xzf "$file" -C "$(dirname "$INSTALL_DIR")"

  # HTTPS gibt es hier erst, wenn install.sh das Zertifikat neu geholt hat
  sed -i 's/^COOKIE_SECURE=.*/COOKIE_SECURE=false/' "$INSTALL_DIR/.env"
  chown -R 1000:1000 "$INSTALL_DIR/data/servers"
  if [[ -d "$INSTALL_DIR/data/velocity" ]]; then chown -R 1000:1000 "$INSTALL_DIR/data/velocity"; fi

  local domain
  domain="$(grep '^DASHBOARD_DOMAIN=' "$INSTALL_DIR/.env" | cut -d= -f2-)"
  echo
  green "Daten sind da. Jetzt das Netzwerk installieren und starten:"
  echo "  git clone https://github.com/Napguin/MCServer-Manager.git mcnetwork && cd mcnetwork && sudo bash install.sh"
  echo
  if [[ -n "$domain" ]]; then
    echo "Dashboard-Domain aus dem alten Server: $domain"
    echo "  – Für HTTPS muss $domain per DNS auf diesen Anschluss zeigen und Port 80/443 hierher weitergeleitet sein."
    echo "  – Nur im Heimnetz nutzen? Dann vorher: sed -i 's/^DASHBOARD_DOMAIN=.*/DASHBOARD_DOMAIN=/' $INSTALL_DIR/.env"
    echo "    und in $INSTALL_DIR/.env DASHBOARD_BIND=0.0.0.0 setzen (Dashboard dann unter http://IP:8080)."
  fi
  echo "Die Lobby bzw. der Einzelserver startet von selbst, alle anderen Server startest du danach im Dashboard."
}

case "${1:-}" in
  export) export_data ;;
  import) import_data "${2:-}" ;;
  *)
    echo "Benutzung:"
    echo "  bash migrate.sh export                 (auf dem alten Server)"
    echo "  bash migrate.sh import <datei.tar.gz>  (auf dem neuen Server, danach install.sh)"
    exit 1
    ;;
esac
