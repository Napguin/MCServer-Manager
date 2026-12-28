/** Schutz des Dashboards: Anmelde-Sperre, Sicherheits-Header und Herkunftsprüfung. */

const WINDOW = 10 * 60 * 1000;
const MAX_FAILURES = 5;
const MAX_ENTRIES = 10_000;

/** Nach 5 falschen Passwörtern ist die Adresse 10 Minuten gesperrt. */
export class LoginLimit {
  constructor() {
    this.entries = new Map(); // Adresse -> { count, until }
  }

  /** IPv6: Ein Anschluss bekommt meist ein ganzes /64-Netz, deshalb zählt das Netz statt der Adresse. */
  static key(ip) {
    const address = String(ip ?? '').replace(/^::ffff:(?=\d+\.)/i, '').split('%')[0];
    if (!address.includes(':')) return address;
    const [head, tail] = address.toLowerCase().split('::');
    const left = head ? head.split(':') : [];
    const right = tail ? tail.split(':') : [];
    const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
    return [...left, ...Array(zeros).fill('0'), ...right].slice(0, 4).map((part) => part.replace(/^0+(?=.)/, '')).join(':');
  }

  blocked(ip) {
    const entry = this.entries.get(LoginLimit.key(ip));
    return !!entry && entry.count >= MAX_FAILURES && entry.until > Date.now();
  }

  fail(ip) {
    const key = LoginLimit.key(ip);
    const now = Date.now();
    const entry = this.entries.get(key);
    this.entries.delete(key); // ans Ende der Map, damit vorne immer die ältesten stehen
    this.entries.set(key, { count: (entry && entry.until > now ? entry.count : 0) + 1, until: now + WINDOW });
    for (const [oldKey, old] of this.entries) {
      if (old.until > now && this.entries.size <= MAX_ENTRIES) break;
      this.entries.delete(oldKey);
    }
  }

  reset(ip) {
    this.entries.delete(LoginLimit.key(ip));
  }
}

// Fremde Bilder: Plugin-Icons von Modrinth und Spielerköpfe
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://cdn.modrinth.com https://mc-heads.net",
  "connect-src 'self'",
  "font-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

export function securityHeaders(https) {
  return (req, res, next) => {
    res.set({
      'Content-Security-Policy': CSP,
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), geolocation=(), microphone=()',
    });
    if (https) res.set('Strict-Transport-Security', 'max-age=15552000');
    next();
  };
}

/** Ändernde Anfragen nur vom Dashboard selbst, nicht von anderen Webseiten im selben Browser. */
export function sameOriginOnly(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || fromHere(req)) return next();
  res.status(403).json({ error: 'Anfrage von einer fremden Seite abgelehnt' });
}

function fromHere(req) {
  // Browser schicken Sec-Fetch-Site nur über HTTPS und localhost, sonst entscheidet Origin
  const site = req.get('Sec-Fetch-Site');
  if (site) return site === 'same-origin' || site === 'none';
  const origin = req.get('Origin');
  if (!origin) return true; // kein Browser
  try {
    return new URL(origin).host === req.get('Host');
  } catch {
    return false;
  }
}
