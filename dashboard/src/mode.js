// Betriebsart, gewählt bei der Installation (SETUP_MODE in .env):
//   network    – Velocity-Proxy + Lobby + beliebig viele Server
//   standalone – ein einzelner Server direkt auf Port 25565, ohne Proxy und ohne Lobby
export const STANDALONE = (process.env.SETUP_MODE || 'network').trim().toLowerCase() === 'standalone';
export const MODE = STANDALONE ? 'standalone' : 'network';

/** Bei der Installation gewählte Sprache (SETUP_LANG in .env): 'de', 'en' oder '' = Sprache des Browsers. */
export const SETUP_LANG = ['de', 'en'].find((l) => l === (process.env.SETUP_LANG || '').trim().toLowerCase()) ?? '';

/** Der Server, den es immer gibt: im Netzwerk die Lobby, sonst der einzelne Server. */
export const PRIMARY_ID = STANDALONE ? 'server' : 'lobby';
