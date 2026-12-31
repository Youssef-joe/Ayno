// Makes text safe to send: removes secrets we recognise and keeps it within the server's limits.
// It can't recognise everything. See section 8 of docs/protocol.md.

const REMOVED = '[removed]';
const MAX_BYTES = 15_000; // the server takes 16 KB per event
const LONGEST = 40_000; // characters worth looking at, far more than fits in an event

const WHOLE = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk)[-_][\w-]{16,}/g, // Anthropic, OpenAI, Stripe
  /\b(?:gh[pousr]_|github_pat_|glpat-|npm_|hf_|xox[a-z]-|whsec_)[\w-]{10,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bAIza[\w-]{30,}/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, // JWT
];
// The first group stays, the rest goes
const AFTER = [
  /(\b(?:Bearer|Basic)\s+)[\w.~+/=-]{8,}/gi,
  /(:\/\/[^\s:/@]{0,100}:)[^\s@/]{1,200}(?=@)/g, // https://user:password@host
  /(\s(?:-u|--user)[ =]["']?[^\s:"']{1,100}:)[^\s"']+/g,
  /(--?(?:password|passwd|token|secret|api-?key)[ =]["']?)[^\s"'$][^\s"']*/gi,
  /((?:secret|token|passw(?:or)?d|passphrase|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)\w{0,40}\\?["']?\s{0,5}[:=]\s{0,5})(?:"[^"\n]{4,}"|'[^'\n]{4,}'|\\"[^"\\\n]{4,}|(?!\w+\()[^\s"'`,;&()$<>{}[\]\\]{6,})/gi,
];
const SECRET_NAME = /secret|token|passw|passphrase|api_?key|access_?key|private_?key|credential/i;

// Secrets this machine holds, matched exactly wherever they turn up
const own = Object.entries(process.env)
  .filter(([name, value]) => SECRET_NAME.test(name) && value.length >= 8 && !/^[\d/~]/.test(value))
  .map(([, value]) => value);

export function redact(text) {
  // Half a character pair is not valid JSON for the server
  let out = text.slice(0, LONGEST).toWellFormed();
  for (const value of own) out = out.replaceAll(value, REMOVED);
  for (const pattern of WHOLE) out = out.replace(pattern, REMOVED);
  for (const pattern of AFTER) out = out.replace(pattern, `$1${REMOVED}`);
  return out;
}

export const bytes = (value) => Buffer.byteLength(JSON.stringify(value));

/** Redacts and shortens every text in an event's data. Sets `truncated` if something was cut. */
export function clean(data) {
  let cut = false;
  const walk = (value) => {
    if (typeof value === 'string') {
      cut ||= value.length > LONGEST;
      return redact(value);
    }
    if (Array.isArray(value)) return value.map(walk);
    return value;
  };
  const out = Object.fromEntries(Object.entries(data).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, walk(v)]));
  while (bytes(out) > MAX_BYTES) {
    const [key, text] = Object.entries(out).filter(([, v]) => typeof v === 'string').sort((a, b) => b[1].length - a[1].length)[0];
    out[key] = `${text.slice(0, Math.floor(text.length * 0.9) - 1)}…`.toWellFormed();
    cut = true;
  }
  return cut ? { ...out, truncated: true } : out;
}

/** One short line. */
export function brief(text, max = 120) {
  const line = redact(String(text)).replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…`.toWellFormed() : line;
}
