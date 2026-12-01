// nShift-accounts per pakstation. Ze worden in de terminal zelf ingevuld (Instellingen)
// en versleuteld op de schijf bewaard, zodat het wachtwoord niet in Railway hoeft te staan.
// Staat er niets op schijf, dan gelden NSHIFT_USER_n en NSHIFT_PASS_n uit de omgeving.
const crypto = require('crypto');
const cfg = require('./config');
const store = require('./store');

const FILE = 'nshift-accounts.json';
const key = crypto.createHash('sha256').update(`nshift-accounts:${cfg.sessionSecret}`).digest();

function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}

function decrypt(packed) {
  const [iv, tag, data] = String(packed).split('.').map((s) => Buffer.from(s, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

// Geeft { user, pass, source } voor een pakstation, of null als er niets is ingesteld.
function get(station) {
  const saved = store.readJson(FILE, {})[station.id];
  if (saved && saved.user && saved.pass) {
    try {
      return { user: saved.user, pass: decrypt(saved.pass), source: 'terminal' };
    } catch {
      // Sleutel gewijzigd (SESSION_SECRET) of bestand beschadigd: behandel als niet ingesteld.
    }
  }
  if (station.nshiftUser && station.nshiftPass) return { user: station.nshiftUser, pass: station.nshiftPass, source: 'omgeving' };
  return null;
}

function save(stationId, user, pass) {
  const all = store.readJson(FILE, {});
  all[stationId] = { user: String(user).trim(), pass: encrypt(pass), savedAt: new Date().toISOString() };
  store.writeJson(FILE, all);
}

function remove(stationId) {
  const all = store.readJson(FILE, {});
  delete all[stationId];
  store.writeJson(FILE, all);
}

// Voor het scherm: wel de gebruikersnaam, nooit het wachtwoord.
function summary(station) {
  const acc = get(station);
  return { id: station.id, name: station.name, user: acc ? acc.user : '', configured: Boolean(acc), source: acc ? acc.source : null };
}

module.exports = { get, save, remove, summary, encrypt, decrypt };
