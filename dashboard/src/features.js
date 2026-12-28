import { STANDALONE } from './mode.js';

/**
 * Rechte als verständliche Schalter („/home benutzen“ statt essentials.home, essentials.sethome …).
 * Jedes Recht gehört zu genau einem Schalter, damit sich Schalter nicht gegenseitig beeinflussen.
 * only: 'network' | 'standalone' – Schalter gibt es nur in dieser Betriebsart.
 */
const FEATURES = [
  // Befehle für alle
  { id: 'home', group: 'Spieler', label: 'Homes (bis zu 3)', hint: '/home, /sethome, /delhome', keys: ['essentials.home', 'essentials.sethome', 'essentials.delhome', 'essentials.renamehome', 'essentials.sethome.multiple'] },
  { id: 'tpa', group: 'Spieler', label: 'Teleport-Anfragen', hint: '/tpa, /tpahere, /tpaccept', keys: ['essentials.tpa', 'essentials.tpahere', 'essentials.tpaccept', 'essentials.tpdeny', 'essentials.tpacancel'] },
  { id: 'spawn', group: 'Spieler', label: 'Zum Spawn', hint: '/spawn', keys: ['network.spawn'], only: 'standalone' },
  { id: 'msg', group: 'Spieler', label: 'Private Nachrichten', hint: '/msg, /r, /ignore', keys: ['essentials.msg', 'essentials.r', 'essentials.ignore'] },
  { id: 'warp', group: 'Spieler', label: 'Warps benutzen', hint: '/warp', keys: ['essentials.warp', 'essentials.warp.list'] },
  { id: 'back', group: 'Spieler', label: 'Zurück nach Teleport', hint: '/back', keys: ['essentials.back'] },
  { id: 'backdeath', group: 'Spieler', label: 'Zurück zum Todesort', hint: '/back nach dem Tod, braucht „Zurück nach Teleport“', keys: ['essentials.back.ondeath'] },
  { id: 'kit', group: 'Spieler', label: 'Kits abholen', hint: '/kit', keys: ['essentials.kit', 'essentials.kits.*'] },
  { id: 'afk', group: 'Spieler', label: 'AFK melden', hint: '/afk', keys: ['essentials.afk'] },

  // Extras, typisch für VIPs
  { id: 'home5', group: 'Extras', label: 'Bis zu 5 Homes', hint: 'braucht „Homes“', keys: ['essentials.sethome.multiple.vip'] },
  { id: 'home10', group: 'Extras', label: 'Bis zu 10 Homes', hint: 'braucht „Homes“', keys: ['essentials.sethome.multiple.staff'] },
  { id: 'hat', group: 'Extras', label: 'Block als Hut', hint: '/hat', keys: ['essentials.hat'] },
  { id: 'workbench', group: 'Extras', label: 'Werkbank überall', hint: '/workbench', keys: ['essentials.workbench'] },
  { id: 'enderchest', group: 'Extras', label: 'Enderkiste überall', hint: '/enderchest', keys: ['essentials.enderchest'] },
  { id: 'nick', group: 'Extras', label: 'Spitzname', hint: '/nick', keys: ['essentials.nick'] },
  { id: 'fly', group: 'Extras', label: 'Fliegen', hint: '/fly', keys: ['essentials.fly'] },
  { id: 'cosmetics', group: 'Extras', label: 'Premium-Cosmetics', hint: 'in der Lobby', keys: ['lobby.cosmetics.premium'], only: 'network' },

  // Team
  { id: 'admin', group: 'Moderation', label: 'Admin-Menü', hint: '/admin: Spielerliste und Hinspringen', keys: ['network.admin'] },
  { id: 'kick', group: 'Moderation', label: 'Kicken', hint: '/kick', keys: ['network.kick'] },
  { id: 'mute', group: 'Moderation', label: 'Muten', hint: '/mute, /unmute', keys: ['network.mute'] },
  { id: 'tempban', group: 'Moderation', label: 'Zeitweise bannen', hint: '/ban, höchstens 30 Tage', keys: ['network.tempban'] },
  { id: 'ban', group: 'Moderation', label: 'Dauerhaft bannen und entbannen', hint: '/ban, /unban ohne Grenze', keys: ['network.ban'] },
  { id: 'vanish', group: 'Moderation', label: 'Unsichtbar werden', hint: '/vanish', keys: ['network.vanish'] },
  { id: 'vanishsee', group: 'Moderation', label: 'Unsichtbare sehen', hint: '', keys: ['network.vanish.see'] },
  { id: 'seen', group: 'Moderation', label: 'Zuletzt online', hint: '/seen', keys: ['essentials.seen'] },
  { id: 'tp', group: 'Moderation', label: 'Frei teleportieren', hint: '/tp, /tphere', keys: ['essentials.tp', 'essentials.tphere'] },

  // Verwaltung
  { id: 'gamemode', group: 'Verwaltung', label: 'Spielmodus ändern', hint: '/gamemode und im Admin-Menü, auch bei anderen', keys: ['network.gamemode', 'essentials.gamemode', 'essentials.gamemode.all', 'essentials.gamemode.others'] },
  { id: 'inventory', group: 'Verwaltung', label: 'Fremde Inventare', hint: '/invsee und im Admin-Menü, ansehen und bearbeiten', keys: ['network.inventory', 'essentials.invsee', 'essentials.invsee.modify'] },
  { id: 'setwarp', group: 'Verwaltung', label: 'Warps anlegen', hint: '/setwarp, /delwarp', keys: ['essentials.setwarp', 'essentials.delwarp'] },
  { id: 'maintenance', group: 'Verwaltung', label: 'Im Wartungsmodus beitreten', hint: '', keys: ['network.maintenance.bypass'] },
  { id: 'servers', group: 'Verwaltung', label: 'Server steuern', hint: '/admin server: starten, stoppen, Wartung', keys: ['network.servers'] },
  { id: 'lobbybuild', group: 'Verwaltung', label: 'Lobby umbauen', hint: '/build', keys: ['lobby.build'], only: 'network' },
  { id: 'lobbyadmin', group: 'Verwaltung', label: 'Lobby einrichten', hint: 'NPCs, Hologramme, Schilder, Jump & Run', keys: ['lobby.admin'], only: 'network' },
  { id: 'rank', group: 'Verwaltung', label: 'Rollen vergeben', hint: 'im Admin-Menü, nur Rollen unter der eigenen', keys: ['network.rank'], danger: true },
  { id: 'all', group: 'Verwaltung', label: 'Alle Rechte', hint: 'nur für Leute, denen du voll vertraust', keys: ['*'], danger: true },
];

/** Was die Standard-Rollen von Haus aus dürfen (Rollen erben von der jeweils niedrigeren). */
export const RECOMMENDED = {
  default: ['home', 'tpa', 'spawn', 'msg'],
  vip: ['home5', 'hat'],
  mod: ['admin', 'kick', 'mute', 'tempban', 'vanish', 'vanishsee'],
  admin: ['all'],
  owner: ['all'],
};

/** Alle Schalter dieser Betriebsart; geschützte Server bekommen je einen eigenen. */
export function catalog(restrictedServers = []) {
  return [
    ...FEATURES.filter((f) => !f.only || (f.only === 'standalone') === STANDALONE),
    ...(STANDALONE ? [] : restrictedServers.map((s) => ({
      id: `server-${s.id}`, group: 'Geschützte Server', label: s.name, hint: 'darf den Server betreten', keys: [`network.server.${s.id}`],
    }))),
  ];
}

const own = (group) => (group.nodes ?? []).filter((n) => !n.context?.length && !n.expiry);

/** Die Rolle selbst und alles, wovon sie erbt – in der Reihenfolge, in der LuckPerms sucht. */
function lineage(name, groups, seen = new Set()) {
  const group = groups.get(name);
  if (!group || seen.has(name)) return [];
  seen.add(name);
  const weight = (g) => Number(own(groups.get(g) ?? {}).find((n) => n.type === 'weight')?.key.split('.')[1]) || 0;
  const parents = own(group)
    .filter((n) => n.type === 'inheritance' && n.value !== false)
    .map((n) => n.key.slice('group.'.length))
    .sort((a, b) => weight(b) - weight(a));
  return [name, ...parents.flatMap((p) => lineage(p, groups, seen))];
}

/** "a.b.c" → ["a.b.c", "a.b.*", "a.*", "*"]: das genaueste Recht gewinnt, auch gegenüber der eigenen Rolle. */
function candidates(key) {
  const parts = key.split('.');
  const wild = parts.slice(0, -1).map((_, i) => `${parts.slice(0, parts.length - 1 - i).join('.')}.*`);
  return [...new Set([key, ...wild, '*'])];
}

/** Gilt das Recht überall und dauerhaft? Liefert { value, from } mit der Rolle, aus der es kommt. */
function resolve(name, key, groups, ignoreOwnExact = false) {
  const line = lineage(name, groups);
  for (const candidate of candidates(key)) {
    for (const groupName of line) {
      if (ignoreOwnExact && groupName === name && candidate === key) continue;
      const node = own(groups.get(groupName)).find((n) => n.key.toLowerCase() === candidate);
      if (node) return { value: node.value !== false, from: groupName };
    }
  }
  return { value: false, from: null };
}

/** Zustand aller Schalter einer Rolle. from = Rolle, von der geerbt wird (null = selbst gesetzt oder aus). */
export function featureStates(name, groups, features) {
  return Object.fromEntries(features.map((f) => {
    const results = f.keys.map((key) => resolve(name, key, groups));
    const on = results.every((r) => r.value);
    const inherited = results.find((r) => r.from !== name)?.from ?? null;
    return [f.id, { on, partial: !on && results.some((r) => r.value), from: on ? inherited : null }];
  }));
}

/**
 * Welche Einträge müssen weg und welche dazu, damit der Schalter an bzw. aus ist?
 * Eigene Einträge nur, wenn nötig: Geerbtes bleibt geerbt, „aus“ trotz Vererbung wird zu „verboten“.
 */
export function featureChange(name, feature, on, groups) {
  const remove = own(groups.get(name)).filter((n) => feature.keys.includes(n.key.toLowerCase()));
  const add = feature.keys
    .filter((key) => resolve(name, key, groups, true).value !== on)
    .map((key) => ({ key, value: on, context: [] }));
  return { remove, add };
}
