import path from 'node:path';
import { MC_UID, serverType } from './minecraft.js';
import * as safefs from './safefs.js';

const EDITABLE = new Set(['.yml', '.yaml', '.json', '.json5', '.toml', '.properties', '.txt', '.conf', '.cfg', '.ini', '.md', '.mcmeta', '.secret']);
const MAX_EDIT_SIZE = 1024 * 1024;

export class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/** Dateizugriff auf die Ordner der Server: Plugins/Mods und Config-Editor. */
export class ServerFiles {
  constructor(mc, store) {
    this.mc = mc;
    this.store = store;
  }

  /** Pfad innerhalb des Serverordners. Verknüpfungen (Symlinks) folgt safefs.js nie. */
  root(id) {
    return path.resolve(this.mc.serverDir(id));
  }

  // ---------- Plugins / Mods ----------

  async listContent(server) {
    const entries = await safe(() => safefs.list(this.root(server.id), serverType(server).contentDir, { create: MC_UID }));
    const sources = Object.entries(server.modrinth ?? {});
    const files = [];
    for (const entry of entries) {
      if (entry.dir || !entry.name.endsWith('.jar')) continue;
      const source = sources.find(([, info]) => info.file === entry.name);
      files.push({
        name: entry.name,
        size: entry.size,
        modified: entry.mtime.toISOString(),
        modrinth: source ? { projectId: source[0], ...source[1] } : null,
        // Vom System verwaltet: wird beim Start automatisch installiert, Löschen wäre sinnlos
        managed: /^(luckperms|essentialsx|fabric-api|fabricproxy-lite|network-chat\.jar|lobby-selector\.jar)/i.test(entry.name),
      });
    }
    return files.sort((a, b) => a.name.localeCompare(b.name));
  }

  checkJarName(filename) {
    const name = path.basename(String(filename ?? ''));
    if (!/^[\w.\-+ ()[\]]{1,120}\.jar$/i.test(name)) throw new UserError('Nur .jar-Dateien mit normalem Dateinamen erlaubt');
    return name;
  }

  async saveContent(server, filename, buffer) {
    const name = this.checkJarName(filename);
    if (buffer.length < 4 || buffer.readUInt32BE(0) !== 0x504b0304) throw new UserError('Das ist keine gültige .jar-Datei');
    await safe(() => safefs.writeFile(this.root(server.id), `${serverType(server).contentDir}/${name}`, buffer, { owner: MC_UID }));
    return name;
  }

  async removeJar(server, filename) {
    await safe(() => safefs.removeFile(this.root(server.id), `${serverType(server).contentDir}/${path.basename(filename)}`));
  }

  async deleteContent(server, filename) {
    const name = this.checkJarName(filename);
    await this.removeJar(server, name);
    const modrinth = { ...(server.modrinth ?? {}) };
    for (const [projectId, info] of Object.entries(modrinth)) {
      if (info.file === name) delete modrinth[projectId];
    }
    await this.store.update(server.id, { modrinth });
  }

  // ---------- Datei-Editor ----------

  async listDir(id, rel) {
    const entries = await safe(() => safefs.list(this.root(id), rel), 'Ordner nicht gefunden');
    return entries
      .map((entry) => ({
        name: entry.name,
        type: entry.dir ? 'dir' : 'file',
        size: entry.size,
        editable: !entry.dir && isEditable(entry.name) && entry.size <= MAX_EDIT_SIZE,
      }))
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
  }

  async readText(id, rel) {
    if (!isEditable(String(rel ?? ''))) throw new UserError('Dieser Dateityp kann nicht bearbeitet werden');
    return safe(() => safefs.readText(this.root(id), rel, { max: MAX_EDIT_SIZE }));
  }

  async writeText(id, rel, content) {
    if (!isEditable(String(rel ?? ''))) throw new UserError('Dieser Dateityp kann nicht bearbeitet werden');
    if (typeof content !== 'string' || Buffer.byteLength(content) > MAX_EDIT_SIZE) throw new UserError('Inhalt zu groß');
    await safe(() => safefs.writeFile(this.root(id), rel, content, { mustExist: true }));
  }
}

/** Übersetzt Dateisystem-Fehler in verständliche Meldungen. */
async function safe(task, notFound = 'Datei nicht gefunden') {
  try {
    return await task();
  } catch (err) {
    if (err instanceof safefs.UnsafePathError) throw new UserError(err.message);
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(err.code)) throw new UserError(notFound, 404);
    if (err.code === 'EFBIG') throw new UserError('Datei ist zu groß für den Editor');
    throw err;
  }
}

function isEditable(name) {
  return EDITABLE.has(path.extname(name).toLowerCase());
}
