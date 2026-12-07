// Kleine opslag op schijf: het verzendlog en de Exact-tokens.
const fs = require('fs');
const path = require('path');
const { dataDir } = require('./config');

fs.mkdirSync(dataDir, { recursive: true });
const logFile = path.join(dataDir, 'verzendlog.jsonl');

function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(name, value) {
  const file = path.join(dataDir, name);
  fs.writeFileSync(file + '.tmp', JSON.stringify(value, null, 2));
  fs.renameSync(file + '.tmp', file);
}

function appendLog(entry) {
  fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
}

function readLog() {
  try {
    return fs
      .readFileSync(logFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

function todayLog() {
  // Dag volgens Nederlandse tijd, ook als de server op UTC draait.
  const day = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
  const today = day(Date.now());
  return readLog().filter((e) => day(e.at) === today);
}

// Hoe vaak is deze levering al aangeboden? Nodig voor een unieke referentie bij nShift.
function attempts(deliveryNumber) {
  return readLog().filter((e) => String(e.deliveryNumber) === String(deliveryNumber)).length;
}

// Is deze levering al eens met succes geboekt of afgemeld? Geeft de laatste keer terug, of null.
// "scope" is { division, env }: alleen boekingen in dezelfde Exact-administratie en dezelfde
// nShift-omgeving tellen. Zo houdt een proefboeking in de demo of in acceptatie later geen
// echte levering tegen. Regels van vóór deze controle hebben geen scope en tellen niet mee.
function bookedBefore(deliveryNumber, scope) {
  const hits = readLog().filter(
    (e) =>
      e.ok &&
      String(e.deliveryNumber) === String(deliveryNumber) &&
      e.division !== undefined &&
      String(e.division) === String(scope.division) &&
      e.env === scope.env
  );
  return hits.length ? hits[hits.length - 1] : null;
}

module.exports = { readJson, writeJson, appendLog, readLog, todayLog, attempts, bookedBefore };
