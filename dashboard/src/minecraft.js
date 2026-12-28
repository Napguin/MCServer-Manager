import fs from 'node:fs/promises';
import path from 'node:path';
import Docker from 'dockerode';
import YAML from 'yaml';
import { ensurePlugin } from './modrinth.js';
import * as safefs from './safefs.js';
import { STANDALONE } from './mode.js';

const IMAGE = 'itzg/minecraft-server:latest';
export const MC_UID = 1000; // Benutzer, unter dem das itzg-Image Minecraft ausführt

/**
 * Unterstützte Servertypen. "loaders" sind die Modrinth-Kategorien, die auf dem Typ laufen.
 * Paper, Purpur und Folia nutzen die Velocity-Weiterleitung über paper-global.yml,
 * Fabric über die Mod FabricProxy-Lite.
 */
export const SERVER_TYPES = {
  PAPER: { label: 'Paper', contentDir: 'plugins', projectType: 'plugin', loaders: ['paper', 'spigot', 'bukkit'] },
  PURPUR: { label: 'Purpur', contentDir: 'plugins', projectType: 'plugin', loaders: ['purpur', 'paper', 'spigot', 'bukkit'] },
  FOLIA: { label: 'Folia', contentDir: 'plugins', projectType: 'plugin', loaders: ['folia'] },
  FABRIC: { label: 'Fabric', contentDir: 'mods', projectType: 'mod', loaders: ['fabric'] },
};

export function serverType(server) {
  return SERVER_TYPES[server.type] ?? SERVER_TYPES.PAPER;
}

/**
 * Version der Container-Einstellungen. Wird sie erhöht, erstellt das Dashboard
 * ältere Container beim nächsten Start neu (die Daten im Serverordner bleiben).
 */
export function containerRev(server) {
  // Lobby: 3 = Lobby-System (friedlich, kein Nether, Abenteuermodus)
  // 4 bzw. 3 = Dashboard-Zugang für alle Server (Vanish, Mutes, Admin-GUI)
  // 5 bzw. 4 = eigener Port für die Plugins, weniger Systemrechte, Speichergrenze, OPs ohne /lp
  return server.id === 'lobby' ? 5 : 4;
}

/** EssentialsX gibt es nur für Paper/Purpur (nicht Folia/Fabric) und nicht in der Lobby. */
export function wantsEssentials(server) {
  return server.id !== 'lobby' && ['PAPER', 'PURPUR', undefined].includes(server.type);
}

/** LuckPerms erlaubt in Server-Namen (Kontexten) nur a-z und 0-9. */
export function luckpermsServerName(id) {
  return id.replace(/[^a-z0-9]/g, '');
}

/**
 * Erstellt, startet und stoppt die Minecraft-Server als Docker-Container.
 * Jeder Server bekommt einen Container "mc-<id>" im gemeinsamen Netzwerk,
 * damit Velocity ihn unter mc-<id>:25565 erreicht. Nach außen ist nur Velocity offen.
 * Als Einzelserver (mode.js) gibt es kein Velocity, dann ist der Server selbst auf 25565 offen.
 */
export class Minecraft {
  constructor({ dataDir, network, forwardingSecret, pluginDir, dashboardUrl, apiKey, dbPassword, store }) {
    this.docker = new Docker({ socketPath: '/var/run/docker.sock' });
    this.dbPassword = dbPassword;
    this.dataDir = dataDir;
    this.network = network;
    this.forwardingSecret = forwardingSecret;
    this.pluginDir = pluginDir;
    this.dashboardUrl = dashboardUrl;
    this.apiKey = apiKey;
    this.store = store;
    this.provisioning = new Set();
  }

  containerName(id) {
    return `mc-${id}`;
  }

  serverDir(id) {
    return path.join(this.dataDir, 'servers', id);
  }

  container(id) {
    return this.docker.getContainer(this.containerName(id));
  }

  async state(id) {
    try {
      const info = await this.container(id).inspect();
      return info.State.Running ? 'running' : 'stopped';
    } catch (err) {
      if (err.statusCode === 404) return 'missing';
      throw err;
    }
  }

  async ensureImage() {
    try {
      await this.docker.getImage(IMAGE).inspect();
    } catch {
      console.log(`Lade Docker-Image ${IMAGE} ...`);
      const stream = await this.docker.pull(IMAGE);
      await new Promise((resolve, reject) =>
        this.docker.modem.followProgress(stream, (err) => (err ? reject(err) : resolve())),
      );
    }
  }

  async create(server) {
    await this.ensureImage();
    const dir = this.serverDir(server.id);
    const type = server.type in SERVER_TYPES ? server.type : 'PAPER';
    await safefs.withDir(dir, serverType(server).contentDir, () => {}, { create: MC_UID });

    if (STANDALONE) await this.disableForwarding(dir);
    if (type === 'FABRIC') {
      // FabricProxy-Lite liest das Secret beim ersten Start aus dieser Datei
      const configFile = 'config/FabricProxy-Lite.toml';
      if (!(await safefs.isFile(dir, configFile))) {
        await safefs.writeFile(dir, configFile, [
          'hackOnlineMode = true',
          'hackEarlySend = false',
          'hackMessageChain = true',
          'disconnectMessage = "Bitte verbinde dich über den Proxy."',
          `secret = "${this.forwardingSecret}"`,
          '',
        ].join('\n'), { owner: MC_UID });
      }
    }
    await safefs.chownTree(dir, MC_UID);

    const env = [
      'EULA=TRUE',
      `TYPE=${type}`,
      `VERSION=${server.version || 'LATEST'}`,
      `MEMORY=${server.memory || '2G'}`,
      // Netzwerk: Login prüft Velocity, der Server vertraut der Weiterleitung.
      // Einzelserver: der Server prüft den Login selbst bei Mojang.
      `ONLINE_MODE=${STANDALONE ? 'TRUE' : 'FALSE'}`,
      `SETUP_MODE=${STANDALONE ? 'standalone' : 'network'}`,
      `MOTD=${server.name}`,
      'ENABLE_RCON=TRUE',
      'TZ=Europe/Berlin',
      // LuckPerms: gemeinsame Datenbank, Änderungen werden über die Datenbank verteilt
      'LUCKPERMS_STORAGE_METHOD=mariadb',
      'LUCKPERMS_DATA_ADDRESS=mariadb:3306',
      'LUCKPERMS_DATA_DATABASE=luckperms',
      'LUCKPERMS_DATA_USERNAME=luckperms',
      `LUCKPERMS_DATA_PASSWORD=${this.dbPassword}`,
      'LUCKPERMS_MESSAGING_SERVICE=sql',
      `LUCKPERMS_SERVER=${luckpermsServerName(server.id)}`,
      // OPs eines Servers sollen sich nicht mit /lp netzwerkweite Rollen geben können
      'LUCKPERMS_COMMANDS_ALLOW_OP=false',
      // Für die Netzwerk-Plugins: Spielerliste, Mutes, Admin-GUI
      `DASHBOARD_URL=${this.dashboardUrl}`,
      `DASHBOARD_API_KEY=${this.apiKey}`,
      `NETWORK_SERVER_ID=${server.id}`,
    ];
    if (server.id === 'lobby') {
      env.push(
        // Reine Lobby: friedlich, keine Mobs, kein Nether/End, Abenteuermodus.
        // ALLOW_FLIGHT verhindert Kicks durch Doppelsprung und Launchpads.
        'DIFFICULTY=peaceful',
        'MODE=adventure',
        'FORCE_GAMEMODE=TRUE',
        'ALLOW_NETHER=FALSE',
        'ALLOW_FLIGHT=TRUE',
        'SPAWN_PROTECTION=0',
        'SPAWN_MONSTERS=FALSE',
        'SPAWN_ANIMALS=FALSE',
        'SPAWN_NPCS=FALSE',
        'GENERATE_STRUCTURES=FALSE',
        'PVP=FALSE',
        'VIEW_DISTANCE=6',
      );
    }
    if (type === 'FABRIC') {
      // Fabric API, die Proxy-Mod und LuckPerms werden bei jedem Start passend zur Version installiert
      env.push('MODRINTH_PROJECTS=fabric-api,fabricproxy-lite,luckperms', `FABRIC_PROXY_SECRET=${this.forwardingSecret}`);
    } else {
      env.push('MODRINTH_PROJECTS=luckperms');
    }

    await this.docker.createContainer({
      name: this.containerName(server.id),
      Hostname: this.containerName(server.id),
      Image: IMAGE,
      Env: env,
      Tty: true,
      OpenStdin: true,
      Labels: { 'mcnetwork.managed': 'true', 'mcnetwork.server': server.id },
      ...(STANDALONE && { ExposedPorts: { '25565/tcp': {} } }),
      HostConfig: {
        ...(STANDALONE && { PortBindings: { '25565/tcp': [{ HostPort: '25565' }] } }),
        Binds: [`${dir}:/data`],
        NetworkMode: this.network,
        RestartPolicy: { Name: 'unless-stopped' },
        ...hardening(server.memory || '2G'),
      },
    });
    await this.store.update(server.id, { containerRev: containerRev(server) });
  }

  /** Übernommener Serverordner aus einem Netzwerk: ohne Proxy darf die Weiterleitung nicht an sein. */
  async disableForwarding(dir) {
    const file = 'config/paper-global.yml';
    if (!(await safefs.isFile(dir, file))) return;
    const doc = YAML.parseDocument(await safefs.readText(dir, file));
    if (!doc.getIn(['proxies', 'velocity', 'enabled'])) return;
    doc.setIn(['proxies', 'velocity', 'enabled'], false);
    await safefs.writeFile(dir, file, doc.toString(), { mustExist: true });
  }

  async start(server) {
    const state = await this.state(server.id);
    if (state === 'stopped' && server.containerRev !== containerRev(server)) {
      // Veralteter Container: neu erstellen, damit neue Einstellungen greifen
      await this.container(server.id).remove({ force: true });
      await this.create(server);
    } else if (state === 'missing') {
      await this.create(server);
    }
    const container = this.container(server.id);
    const info = await container.inspect();
    if (!info.State.Running) {
      // Plugins nur bei gestopptem Server austauschen, sonst stürzt Paper ab
      await this.installSystemPlugins(server);
      await container.start();
    }
    if (!server.provisioned) this.provision(server.id);
  }

  /** Erstellt einen laufenden Container mit veralteten Einstellungen neu. Gestoppte bleiben aus und ziehen beim nächsten Start nach. */
  async upgrade(server) {
    if (server.containerRev === containerRev(server)) return false;
    const state = await this.state(server.id);
    if (state !== 'running') return false;
    console.log(`Aktualisiere Container von ${server.id} ...`);
    await this.stop(server.id);
    await this.start(server);
    return true;
  }

  async stop(id) {
    const container = this.container(id);
    const info = await container.inspect();
    if (info.State.Running) await container.stop({ t: 30 });
  }

  async restart(server) {
    if ((await this.state(server.id)) === 'running') await this.stop(server.id);
    await this.start(server);
  }

  async remove(id, deleteFiles) {
    if ((await this.state(id)) !== 'missing') {
      await this.container(id).remove({ force: true });
    }
    if (deleteFiles) {
      await fs.rm(this.serverDir(id), { recursive: true, force: true });
    }
  }

  /**
   * Eigene Plugins des Netzwerks: Kompass-Menü auf der Lobby,
   * Chat/Tab-Prefixe auf allen Plugin-Servern.
   */
  async installSystemPlugins(server) {
    const jars = [];
    if (server.id === 'lobby') jars.push('lobby-selector.jar');
    if (serverType(server).contentDir === 'plugins') jars.push('network-chat.jar');

    // EssentialsX direkt von Modrinth (das Docker-Image lehnt es ab, solange die
    // Minecraft-Version offiziell noch nicht freigegeben ist)
    if (wantsEssentials(server)) {
      try {
        const installed = await ensurePlugin(this.serverDir(server.id), 'hXiIvTyT', ['paper'], 'EssentialsX');
        if (installed) console.log(`EssentialsX auf ${server.id} installiert.`);
      } catch (err) {
        console.error(`EssentialsX konnte auf ${server.id} nicht installiert werden:`, err.message);
      }
    }
    // LuckPerms installiert jetzt das Docker-Image. Eine früher von Hand
    // installierte Kopie entfernen, sonst wäre das Plugin doppelt vorhanden.
    const manual = server.modrinth?.Vebnzrzj;
    if (manual) {
      await safefs.removeFile(this.serverDir(server.id), `${serverType(server).contentDir}/${path.basename(manual.file)}`);
      const { Vebnzrzj, ...rest } = server.modrinth;
      await this.store.update(server.id, { modrinth: rest });
    }

    for (const jar of jars) {
      try {
        const data = await fs.readFile(path.join(this.pluginDir, jar));
        await safefs.writeFile(this.serverDir(server.id), `plugins/${jar}`, data, { owner: MC_UID });
      } catch (err) {
        console.error(`${jar} konnte nicht nach ${server.id} kopiert werden:`, err.message);
      }
    }
  }

  /**
   * Paper legt seine Konfiguration erst beim ersten Start an. Wir warten darauf,
   * schalten dann die Velocity-Weiterleitung ein und starten den Server neu.
   */
  async provision(id) {
    if (this.provisioning.has(id)) return;
    if (STANDALONE || this.store.get(id)?.type === 'FABRIC') {
      // Einzelserver brauchen keine Weiterleitung, Fabric ist schon beim Erstellen eingerichtet (FabricProxy-Lite)
      await this.store.update(id, { provisioned: true });
      return;
    }
    this.provisioning.add(id);
    const dir = this.serverDir(id);
    const file = 'config/paper-global.yml';
    try {
      const deadline = Date.now() + 15 * 60 * 1000;
      while (!(await safefs.isFile(dir, file))) {
        if (Date.now() > deadline) throw new Error('paper-global.yml wurde nicht erstellt');
        if (!this.store.get(id)) return; // inzwischen gelöscht
        await sleep(3000);
      }
      await sleep(5000); // Paper fertig schreiben lassen

      const doc = YAML.parseDocument(await safefs.readText(dir, file));
      doc.setIn(['proxies', 'velocity', 'enabled'], true);
      doc.setIn(['proxies', 'velocity', 'online-mode'], true);
      doc.setIn(['proxies', 'velocity', 'secret'], this.forwardingSecret);
      await safefs.writeFile(dir, file, doc.toString(), { mustExist: true });

      await this.store.update(id, { provisioned: true });
      const server = this.store.get(id);
      if (server) await this.restart(server);
      console.log(`Server ${id} ist eingerichtet (Velocity-Weiterleitung aktiv).`);
    } catch (err) {
      console.error(`Einrichtung von ${id} fehlgeschlagen:`, err.message);
    } finally {
      this.provisioning.delete(id);
    }
  }

  /** Liest die tatsächlich laufende Minecraft-Version aus dem Server-Log (wichtig bei "LATEST"). */
  async detectVersion(id) {
    try {
      // Die Zeile steht ganz am Anfang des Logs
      const log = await safefs.readText(this.serverDir(id), 'logs/latest.log', { limit: 1024 * 1024 });
      return log.match(/Starting minecraft server version (\S+)/)?.[1] ?? null;
    } catch {
      return null;
    }
  }

  async logs(id, tail = 300) {
    const buffer = await this.container(id).logs({ stdout: true, stderr: true, tail, follow: false });
    return stripAnsi(buffer.toString('utf8'));
  }

  async command(id, command) {
    const exec = await this.container(id).exec({
      Cmd: ['rcon-cli', command],
      AttachStdout: true,
      AttachStderr: true,
      Tty: true,
    });
    const stream = await exec.start({ hijack: true, stdin: false, Tty: true });
    const chunks = [];
    await new Promise((resolve, reject) => {
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', resolve);
      stream.on('error', reject);
    });
    return stripAnsi(Buffer.concat(chunks).toString('utf8'));
  }

  // ----- Velocity-Proxy (läuft per docker compose, wir lesen nur Logs / starten neu) -----

  async proxyLogs(tail = 300) {
    const buffer = await this.docker.getContainer('mc-velocity').logs({ stdout: true, stderr: true, tail });
    return stripAnsi(buffer.toString('utf8'));
  }

  async proxyRestart() {
    await this.docker.getContainer('mc-velocity').restart({ t: 10 });
  }
}

/**
 * Grenzen für die Server-Container, falls ein Plugin bösartig oder fehlerhaft ist:
 * nur die Systemrechte, die das Image zum Start braucht (Dateien übernehmen, auf den
 * Benutzer "minecraft" wechseln), keine neuen dazu, und eine Obergrenze für Speicher und Prozesse.
 */
export function hardening(memory) {
  const heap = Number.parseInt(memory, 10) * (memory.toUpperCase().endsWith('G') ? 1024 : 1);
  return {
    CapDrop: ['ALL'],
    CapAdd: ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETGID', 'SETUID'],
    SecurityOpt: ['no-new-privileges'],
    PidsLimit: 4096,
    // Java braucht neben dem Heap weiteren Speicher; großzügig, damit kein Server im Normalbetrieb abbricht
    Memory: Math.round(heap * 1.5 + 1536) * 1024 * 1024,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
}
