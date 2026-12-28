import fs from 'node:fs/promises';
import { constants as C } from 'node:fs';
import path from 'node:path';

/**
 * Dateizugriff in Ordnern, in die auch die Minecraft-Server schreiben dürfen.
 *
 * Ein bösartiges Plugin könnte dort Verknüpfungen (Symlinks) anlegen, die auf Dateien des
 * Dashboards zeigen. Deshalb wird jeder Pfad Ordner für Ordner geöffnet, ohne Verknüpfungen
 * zu folgen. Unter Linux geht der nächste Schritt immer vom schon geöffneten Ordner aus
 * (/proc/self/fd/<n>), so hilft auch schnelles Austauschen zwischen Prüfung und Zugriff nicht.
 */

export class UnsafePathError extends Error {
  constructor(message = 'Verknüpfungen (Symlinks) werden hier nicht unterstützt') {
    super(message);
  }
}

const LINUX = process.platform === 'linux';
const NOFOLLOW = C.O_NOFOLLOW ?? 0;
const DIR_FLAGS = C.O_RDONLY | (C.O_DIRECTORY ?? 0) | NOFOLLOW;
// O_NONBLOCK: eine Pipe (FIFO) mit dem Namen einer Datei soll das Dashboard nicht anhalten
const NONBLOCK = C.O_NONBLOCK ?? 0;

function split(rel) {
  const parts = String(rel ?? '').split(/[\\/]+/).filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..' || p.includes('\0'))) throw new UnsafePathError('Ungültiger Pfad');
  return parts;
}

async function openDir(dir) {
  try {
    if (!LINUX) { // nur für Tests auf anderen Systemen
      const stat = await fs.lstat(dir);
      if (stat.isSymbolicLink()) throw new UnsafePathError();
      if (!stat.isDirectory()) throw Object.assign(new Error('kein Ordner'), { code: 'ENOTDIR' });
      return { base: dir, chown: async () => {}, close: async () => {} };
    }
    const handle = await fs.open(dir, DIR_FLAGS);
    return { base: `/proc/self/fd/${handle.fd}`, chown: (uid) => handle.chown(uid, uid), close: () => handle.close() };
  } catch (err) {
    // Linux meldet bei O_DIRECTORY|O_NOFOLLOW auf eine Verknüpfung ENOTDIR oder ELOOP
    if (err.code === 'ELOOP' || (err.code === 'ENOTDIR' && (await fs.lstat(dir).catch(() => null))?.isSymbolicLink())) {
      throw new UnsafePathError();
    }
    throw err;
  }
}

/**
 * Öffnet den Ordner root/rel und ruft fn mit einem Pfad auf, der sicher in diesem Ordner liegt.
 * create = Benutzer-ID: fehlende Ordner anlegen und diesem Benutzer geben.
 */
export async function withDir(root, rel, fn, { create } = {}) {
  if (create !== undefined) await fs.mkdir(root, { recursive: true });
  let dir = await openDir(root);
  try {
    for (const part of split(rel)) {
      const next = `${dir.base}/${part}`;
      let opened;
      try {
        opened = await openDir(next);
      } catch (err) {
        if (err.code !== 'ENOENT' || create === undefined) throw err;
        await fs.mkdir(next).catch((e) => { if (e.code !== 'EEXIST') throw e; });
        opened = await openDir(next);
        await opened.chown(create);
      }
      const previous = dir;
      dir = opened;
      await previous.close();
    }
    return await fn(dir.base);
  } finally {
    await dir.close();
  }
}

const parentOf = (rel) => split(rel).slice(0, -1).join('/');
function nameOf(rel) {
  const name = split(rel).at(-1);
  if (!name) throw new UnsafePathError('Ungültiger Pfad');
  return name;
}

async function openFile(file, flags, mode) {
  if (!NOFOLLOW && (await fs.lstat(file).catch(() => null))?.isSymbolicLink()) throw new UnsafePathError();
  let handle;
  try {
    handle = await fs.open(file, flags | NOFOLLOW | NONBLOCK, mode);
  } catch (err) {
    if (err.code === 'ELOOP') throw new UnsafePathError();
    throw err;
  }
  if (!(await handle.stat()).isFile()) {
    await handle.close();
    throw Object.assign(new Error('keine normale Datei'), { code: 'ENOENT' });
  }
  return handle;
}

/** Liest eine Datei als Text. limit: höchstens so viele Bytes vom Anfang; max: größere Dateien ablehnen. */
export function readText(root, rel, { limit, max } = {}) {
  return withDir(root, parentOf(rel), async (dir) => {
    const handle = await openFile(`${dir}/${nameOf(rel)}`, C.O_RDONLY);
    try {
      const { size } = await handle.stat();
      if (max !== undefined && size > max) throw Object.assign(new Error('zu groß'), { code: 'EFBIG' });
      const buffer = Buffer.alloc(Math.min(size, limit ?? size));
      let read = 0;
      while (read < buffer.length) {
        const { bytesRead } = await handle.read(buffer, read, buffer.length - read, read);
        if (!bytesRead) break;
        read += bytesRead;
      }
      return buffer.toString('utf8', 0, read);
    } finally {
      await handle.close();
    }
  });
}

/** Schreibt eine Datei. owner: Besitzer setzen und fehlende Ordner anlegen; mustExist: nur vorhandene Dateien ändern. */
export function writeFile(root, rel, data, { owner, mustExist = false } = {}) {
  return withDir(root, parentOf(rel), async (dir) => {
    const handle = await openFile(`${dir}/${nameOf(rel)}`, C.O_WRONLY | (mustExist ? 0 : C.O_CREAT), 0o644);
    try {
      await handle.truncate(0);
      await handle.writeFile(data);
      if (owner !== undefined) await handle.chown(owner, owner).catch(() => {});
    } finally {
      await handle.close();
    }
  }, { create: owner });
}

/** Gibt es dort eine normale Datei? Fehlende Ordner und Verknüpfungen zählen als nein. */
export async function isFile(root, rel) {
  try {
    return await withDir(root, parentOf(rel), async (dir) => (await fs.lstat(`${dir}/${nameOf(rel)}`)).isFile());
  } catch (err) {
    if (err instanceof UnsafePathError || ['ENOENT', 'ENOTDIR'].includes(err.code)) return false;
    throw err;
  }
}

/** Löscht eine einzelne Datei (bei einer Verknüpfung nur die Verknüpfung). */
export async function removeFile(root, rel) {
  try {
    await withDir(root, parentOf(rel), (dir) => fs.rm(`${dir}/${nameOf(rel)}`, { force: true }));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

/** Inhalt eines Ordners: [{ name, dir, size, mtime }], ohne Verknüpfungen und Sonderdateien. */
export function list(root, rel = '', options) {
  return withDir(root, rel, async (dir) => {
    const entries = [];
    for (const name of await fs.readdir(dir)) {
      const stat = await fs.lstat(`${dir}/${name}`).catch(() => null);
      if (!stat || !(stat.isFile() || stat.isDirectory())) continue;
      entries.push({ name, dir: stat.isDirectory(), size: stat.size, mtime: stat.mtime });
    }
    return entries;
  }, options);
}

/** Besitzer eines ganzen Ordners setzen. Bei Verknüpfungen ändert sich die Verknüpfung, nie ihr Ziel. */
export function chownTree(root, uid) {
  const walk = async (dir) => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = `${dir}/${entry.name}`;
      if (!entry.isDirectory()) {
        await fs.lchown(full, uid, uid);
        continue;
      }
      let child;
      try {
        child = await openDir(full);
      } catch (err) {
        if (err instanceof UnsafePathError || ['ENOENT', 'ENOTDIR'].includes(err.code)) continue; // gerade ausgetauscht
        throw err;
      }
      try {
        await child.chown(uid);
        await walk(child.base);
      } finally {
        await child.close();
      }
    }
  };
  return withDir(root, '', async (dir) => {
    if (LINUX) await fs.chown(dir, uid, uid); // zeigt auf den geöffneten Ordner selbst
    await walk(dir);
  });
}
