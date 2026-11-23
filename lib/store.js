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

module.exports = { readJson, writeJson, appendLog, readLog, todayLog, attempts };
