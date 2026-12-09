'use strict';
// Standaardgewicht per verpakking. De inpakker ziet het vooringevuld en kan het overtypen.
// Leeg = geen standaard: dan moet het gewicht getypt worden. Staat in verpakkingen.json op het volume,
// in te stellen op het instellingenscherm. Er zijn bewust geen ingebouwde waarden: een verzonnen
// gewicht zou ongemerkt naar de vervoerder gaan.
const cfg = require('./config');
const store = require('./store');

const FILE = 'verpakkingen.json';

function weights() {
  const saved = store.readJson(FILE, {});
  const out = {};
  for (const t of cfg.packageTypes) {
    const w = Number(saved && saved[t.code]);
    out[t.code] = w > 0 && w <= 1000 ? w : null;
  }
  return out;
}

// input: { S: "2,5", M: "", ... }. Gooit een fout met een leesbare melding.
function save(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const t of cfg.packageTypes) {
    const raw = String(src[t.code] ?? '').trim().replace(',', '.');
    if (!raw) continue;
    const w = Number(raw);
    if (!(w > 0) || w > 1000) throw new Error(`Het gewicht bij "${t.label}" moet tussen 0 en 1000 kg liggen.`);
    out[t.code] = Math.round(w * 100) / 100;
  }
  store.writeJson(FILE, out);
  return weights();
}

// Maten van een buitenmaatse verpakking, in hele centimeters. null als ze niet kloppen.
function customSize(p) {
  const dims = ['length', 'width', 'height'].map((k) => Math.round(Number(String(p[k] ?? '').replace(',', '.'))));
  return dims.every((d) => d >= 1 && d <= 1000) ? { length: dims[0], width: dims[1], height: dims[2] } : null;
}

module.exports = { weights, save, customSize };
