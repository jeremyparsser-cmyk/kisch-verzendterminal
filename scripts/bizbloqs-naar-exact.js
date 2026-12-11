#!/usr/bin/env node
// Zet de Stock List-export uit BizBloqs om naar importbestanden voor Exact Online.
//
//   node scripts/bizbloqs-naar-exact.js export.csv [uitvoermap] [--variant=laatste|geen] [--magazijn=Karperweg]
//        [--overslaan=codes.txt] [--sets=sets.txt] [--setlocatie=SET] [--per-telling=1000] [--schrijfwijze=codes.txt]
//        [--standaardlocatie=1] [--bestaat=1,N,A]
//
// --standaardlocatie: de locatie in Exact waar de voorraad nu op staat en die de telling leegmaakt
//   (demo: 1; echte administratie: N, gebleken op 11 december 2026).
// --bestaat: locatiecodes die al in Exact bestaan en dus niet in het locatiebestand komen.
// --overslaan: artikelcodes (één per regel) die niet mee gaan, bijvoorbeeld omdat Exact ze niet kent.
// --schrijfwijze: per regel "code in BizBloqs<TAB>code in Exact", voor artikelen die alleen in hoofdletters
//   of spaties verschillen. De importbestanden krijgen de schrijfwijze van Exact.
// --sets: codes van samengestelde artikelen; die krijgen de vaste locatie uit --setlocatie.
//
// Exact staat voor een opslaglocatie maximaal 10 tekens toe; de codes in het magazijn
// (A03-05-30-C) zijn er 11. Twee varianten om dat passend te maken:
//   laatste  A03-05-30-C -> A03-05-30C  (alleen het laatste streepje weg, standaard)
//   geen     A03-05-30-C -> A030530C    (alle streepjes weg)
// De volledige code komt in de omschrijving van de locatie.
//
// Uitvoer (puntkomma-gescheiden, met BOM zodat Excel de tekens goed leest):
//   1-opslaglocaties.csv          Code;Omschrijving;Pickvolgnummer
//   2-artikelen-per-locatie.csv   Artikel;Opslaglocatie
//   3-voorraadtelling.csv         voorraad per locatie als voorraadtelling (zie hieronder)
//   controle.txt                  alles wat een mens nog moet nakijken

const fs = require('fs');
const path = require('path');

const MAX_CODE = 10;

// De import van voorraadtellingen in Exact werkt anders dan de andere twee (getest in de demo, 1-12-2026):
// - het bestand heeft GEEN kopregel met kolomnamen;
// - elke regel begint met de omschrijving en het magazijn van de telling;
// - de eerste regel van een telling is alleen de kop van die telling, de regels daarna zijn de telregels.
// In de wizard: "Ja" (elke telling is te herkennen), "Aan een veranderende waarde", kolom 1.
// Daarna koppelen: kolom 1 = Omschrijving: Kopregel, kolom 2 = Magazijncode,
// kolom 3 = Artikelcode, kolom 4 = Opslaglocatie, kolom 5 = Nieuw.
// De telling komt als concept binnen en moet in Exact nog verwerkt worden.
const DEFAULT_LOCATION = '1'; // de standaardlocatie die Exact zelf aanmaakt

// perCount > 0 splitst de telling in delen van hooguit zoveel regels (kopregel meegeteld), elk een eigen telling in Exact
// ("deel 01", "deel 02", ...). Alle regels van één artikel blijven in hetzelfde deel, zodat elk deel
// op zichzelf klopt: wat van locatie 1 af gaat, komt er in dat deel op de echte locaties bij.
// Exact-support raadde bij grote verplaatsingen aan om per 1.000 te werken en meteen te verwerken.
function countRows(stock, warehouse, description, perCount = 0, standard = DEFAULT_LOCATION) {
  // Wat op een echte locatie wordt geteld, moet van de standaardlocatie af: daar staat in Exact de
  // voorraad zolang er geen locaties zijn. "standard" is de code van die locatie in Exact (in de demo 1,
  // in de echte administratie N). Ligt een artikel in BizBloqs zelf op die code, dan houdt het daar zijn aantal.
  const perItem = new Map();
  for (const s of stock) {
    if (!perItem.has(s.item)) perItem.set(s.item, { lines: [], onDefault: 0 });
    if (s.code === standard) perItem.get(s.item).onDefault = s.quantity;
    else perItem.get(s.item).lines.push([s.item, s.code, s.quantity]);
  }
  const chunks = [[]];
  for (const [item, x] of perItem) {
    const lines = [...x.lines, [item, standard, x.onDefault]];
    // perCount telt de kopregel van de telling mee: Exact leest per bestand hooguit 1.000 regels in.
    if (perCount > 0 && chunks.at(-1).length && chunks.at(-1).length + lines.length > perCount - 1) chunks.push([]);
    chunks.at(-1).push(...lines);
  }
  const rows = [];
  chunks.forEach((lines, n) => {
    const head = [chunks.length > 1 ? `${description} deel ${String(n + 1).padStart(2, '0')}` : description, warehouse];
    rows.push([...head, '', '', ''], ...lines.map((l) => [...head, ...l]));
  });
  return rows;
}

// ---------- inlezen ----------

// Kleine CSV-lezer: herkent ; , of tab als scheidingsteken en velden tussen aanhalingstekens.
function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/, 1)[0];
  const delim = ['\t', ';', ','].map((d) => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

// Zoekt een kolom op naam; BizBloqs kan Engelse of Nederlandse koppen geven.
function findColumn(header, names) {
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z]/g, '');
  const idx = header.findIndex((h) => names.includes(norm(h)));
  return idx;
}

// "1.250" en "1,250" zijn niet te onderscheiden van duizendtallen zonder de bron te kennen.
// Zulke waarden worden als duizendtal gelezen en in het controlebestand gemeld.
function parseQuantity(raw) {
  const s = String(raw).trim().replace(/\s/g, '');
  if (s === '') return { value: 0, note: 'leeg' };
  if (/^-?\d+$/.test(s)) return { value: Number(s) };
  if (/^-?\d{1,3}([.,]\d{3})+$/.test(s)) return { value: Number(s.replace(/[.,]/g, '')), note: 'duizendtal of decimaal?' };
  if (/^-?\d+[.,]\d+$/.test(s)) return { value: Number(s.replace(',', '.')) };
  if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(s)) return { value: Number(s.replace(/\./g, '').replace(',', '.')) };
  if (/^-?\d{1,3}(,\d{3})+\.\d+$/.test(s)) return { value: Number(s.replace(/,/g, '')) };
  return { value: NaN, note: 'geen getal' };
}

// ---------- omzetten ----------

function exactCode(location, variant) {
  const loc = location.trim();
  if (loc.length <= MAX_CODE) return loc;
  if (variant === 'geen') return loc.replace(/-/g, '');
  const last = loc.lastIndexOf('-');
  return last < 0 ? loc : loc.slice(0, last) + loc.slice(last + 1);
}

function convert(rows, variant = 'laatste') {
  const header = rows[0];
  const col = {
    item: findColumn(header, ['item', 'artikel', 'itemcode', 'artikelcode']),
    location: findColumn(header, ['location', 'locatie', 'locationcode']),
    quantity: findColumn(header, ['quantity', 'aantal', 'stockquantity', 'voorraad']),
    unit: findColumn(header, ['unit', 'eenheid']),
  };
  const missing = Object.entries(col).filter(([k, v]) => v < 0 && k !== 'unit').map(([k]) => k);
  if (missing.length) throw new Error(`Kolom niet gevonden: ${missing.join(', ')}. Koppen in het bestand: ${header.join(' | ')}`);

  const locations = new Map(); // originele code -> { code, items:Set }
  const stock = new Map(); // artikel + locatie -> regel
  const notes = { tooLong: [], odd: [], quantity: [], skipped: [] };

  rows.slice(1).forEach((r, i) => {
    const item = (r[col.item] || '').trim();
    const location = (r[col.location] || '').trim();
    if (!item || !location) { notes.skipped.push(`regel ${i + 2}: artikel of locatie ontbreekt`); return; }
    const q = parseQuantity(r[col.quantity]);
    if (q.note) notes.quantity.push(`regel ${i + 2}: ${item} op ${location}: "${r[col.quantity]}" (${q.note})`);
    if (!locations.has(location)) {
      const code = exactCode(location, variant);
      locations.set(location, { code, items: new Set() });
      if (code.length > MAX_CODE) notes.tooLong.push(`${location} -> ${code} (${code.length} tekens)`);
      if (!/^[A-Z]\d{2}-\d{2}-\d{2}-[A-Z]$/.test(location)) notes.odd.push(location);
    }
    locations.get(location).items.add(item);
    const key = `${item}\u0001${location}`;
    const prev = stock.get(key);
    // Dezelfde combinatie kan vaker voorkomen (serienummers, batches): aantallen optellen.
    if (prev) prev.quantity += q.value;
    else stock.set(key, { item, location, quantity: q.value, unit: col.unit >= 0 ? (r[col.unit] || '').trim() : '' });
  });

  // Twee magazijncodes mogen niet op dezelfde Exact-code uitkomen.
  const byCode = new Map();
  for (const [orig, l] of locations) byCode.set(l.code, [...(byCode.get(l.code) || []), orig]);
  const clashes = [...byCode].filter(([, origs]) => origs.length > 1).map(([code, origs]) => `${code} <- ${origs.join(', ')}`);

  const sorted = [...locations].sort(([a], [b]) => a.localeCompare(b, 'nl', { numeric: true }));
  const itemsPerLocation = {};
  for (const s of stock.values()) (itemsPerLocation[s.item] = itemsPerLocation[s.item] || new Set()).add(s.location);

  return {
    locations: sorted.map(([orig, l], i) => ({ code: l.code, description: orig, pickSequence: (i + 1) * 10, items: l.items.size })),
    stock: [...stock.values()].map((s) => ({ ...s, code: locations.get(s.location).code })),
    notes: { ...notes, clashes },
    multi: Object.entries(itemsPerLocation).filter(([, set]) => set.size > 1).map(([item, set]) => `${item}: ${[...set].join(', ')}`),
  };
}

// ---------- wegschrijven ----------

const cell = (v) => (/[;"\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const toCsv = (header, rows) => '\uFEFF' + [...(header ? [header] : []), ...rows].map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';

function report(result, variant, source) {
  const n = result.notes;
  const block = (title, list, max = 50) => (list.length
    ? `\n${title} (${list.length})\n${list.slice(0, max).map((x) => `  ${x}`).join('\n')}${list.length > max ? `\n  ... en nog ${list.length - max}` : ''}\n`
    : '');
  return [
    `Bron: ${source}`,
    `Variant: ${variant === 'geen' ? 'alle streepjes weg' : 'laatste streepje weg'}`,
    '',
    `Locaties:              ${result.locations.length}`,
    `Regels artikel/locatie: ${result.stock.length}`,
    `Artikelen:             ${new Set(result.stock.map((s) => s.item)).size}`,
    `Op meerdere locaties:  ${result.multi.length}`,
    block('NIET IMPORTEREN: twee magazijncodes geven dezelfde Exact-code', n.clashes),
    block('NIET IMPORTEREN: code blijft langer dan 10 tekens', n.tooLong),
    block('Afwijkende locatiecodes (niet in het formaat A00-00-00-A)', n.odd),
    block('Aantallen om na te kijken', n.quantity),
    block('Overgeslagen regels', n.skipped),
    block('Artikelen op meerdere locaties', result.multi, 20),
  ].filter((line, i) => i < 7 || line !== '').join('\n');
}

function main() {
  const args = process.argv.slice(2);
  const variantArg = (args.find((a) => a.startsWith('--variant=')) || '').split('=')[1] || 'laatste';
  if (!['laatste', 'geen'].includes(variantArg)) throw new Error('Kies --variant=laatste of --variant=geen');
  const warehouse = (args.find((a) => a.startsWith('--magazijn=')) || '').split('=')[1] || 'Karperweg';
  const [input, outDir = 'exact-import'] = args.filter((a) => !a.startsWith('--'));
  if (!input) {
    console.error('Gebruik: node scripts/bizbloqs-naar-exact.js export.csv [uitvoermap] [--variant=laatste|geen] [--magazijn=Karperweg]');
    process.exit(1);
  }
  const opt = (name) => (args.find((a) => a.startsWith(`--${name}=`)) || '').split('=').slice(1).join('=');
  // Eén code per regel. Spaties binnen een code tellen mee: Exact heeft codes met dubbele spaties.
  const codeList = (file) => (file ? fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : []);
  const skip = new Set(codeList(opt('overslaan')));
  const sets = codeList(opt('sets'));
  const standard = opt('standaardlocatie') || DEFAULT_LOCATION;
  // Exact maakt geen verschil tussen hoofd- en kleine letters in een locatiecode.
  const existing = new Set([standard, ...(opt('bestaat') || DEFAULT_LOCATION).split(',')].map((c) => c.trim().toUpperCase()).filter(Boolean));
  const setLocation = opt('setlocatie') || 'SET';

  const all = parseCsv(fs.readFileSync(input, 'utf8'));
  const itemCol = findColumn(all[0], ['item', 'artikel', 'itemcode', 'artikelcode']);
  const skippedRows = all.slice(1).filter((r) => skip.has((r[itemCol] || '').trim()));
  // Locaties komen uit de hele export, ook als er alleen overgeslagen artikelen op liggen: de plek bestaat.
  const result = convert(all, variantArg);
  result.stock = result.stock.filter((s) => !skip.has(s.item));
  // Schrijfwijze van Exact overnemen. Geen trim binnen de code: dubbele spaties horen erbij.
  const spellFile = opt('schrijfwijze');
  const spelling = new Map(
    (spellFile ? fs.readFileSync(spellFile, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/) : [])
      .map((l) => l.split('\t'))
      .filter((p) => p.length === 2 && p[0] && p[1])
  );
  const respelled = new Set();
  for (const s of result.stock) {
    if (spelling.has(s.item)) { respelled.add(s.item); s.item = spelling.get(s.item); }
  }
  const notFound = [...skip].filter((c) => !skippedRows.some((r) => (r[itemCol] || '').trim() === c));
  // Sets hebben zelf geen voorraad, maar wel een opslaglocatie nodig: zonder krijgt een gepickte set geen levering.
  if (sets.length) result.locations.push({ code: setLocation, description: 'Sets (samengestelde artikelen)', pickSequence: (result.locations.length + 1) * 10, items: sets.length });
  fs.mkdirSync(outDir, { recursive: true });
  const write = (name, content) => fs.writeFileSync(path.join(outDir, name), content);
  const perCount = Number(opt('per-telling')) || 0;
  // Met --per-telling worden ook de twee andere bestanden in stukken van hooguit zoveel regels geschreven
  // (kopregel meegeteld), elk met zijn eigen kopregel: de wizard van Exact leest per bestand hooguit 1.000 regels.
  const parts = [];
  const writeSplit = (base, header, rows) => {
    const size = perCount > 0 ? perCount - 1 : rows.length || 1;
    const n = Math.max(1, Math.ceil(rows.length / size));
    for (let i = 0; i < n; i++) {
      const name = n > 1 ? `${base}-${String(i + 1).padStart(2, '0')}.csv` : `${base}.csv`;
      const chunk = rows.slice(i * size, (i + 1) * size);
      write(name, toCsv(header, chunk));
      parts.push(`${name}: ${chunk.length + 1} regels met de kopregel`);
    }
  };
  // Locatie 1 bestaat al als standaardlocatie in Exact en hoeft niet mee.
  writeSplit('1-opslaglocaties', ['Code', 'Omschrijving', 'Pickvolgnummer'], result.locations.filter((l) => !existing.has(l.code.toUpperCase())).map((l) => [l.code, l.description, l.pickSequence]));
  const withStock = new Set(result.stock.map((s) => s.item));
  const setRows = sets.filter((c) => !withStock.has(c)).map((c) => [c, setLocation]);
  writeSplit('2-artikelen-per-locatie', ['Artikel', 'Opslaglocatie'], [...result.stock.filter((s) => s.code !== standard).map((s) => [s.item, s.code]), ...setRows]);
  const counts = countRows(result.stock, warehouse, `Locaties uit BizBloqs ${new Date().toISOString().slice(0, 10)}`, perCount, standard);
  const skippedExisting = result.locations.filter((l) => existing.has(l.code.toUpperCase())).map((l) => l.code);
  // Gesplitst: één bestand per telling. De importwizard van Exact leest per bestand hooguit 1.000 regels
  // en laat de rest zonder duidelijke melding vallen (gebleken in de demo op 9 december 2026): een tweede
  // telling in hetzelfde bestand komt dan niet binnen.
  const countFiles = [];
  if (perCount > 0) {
    const groups = new Map();
    for (const r of counts) groups.set(r[0], [...(groups.get(r[0]) || []), r]);
    [...groups.values()].forEach((rows, n) => {
      const name = `3-voorraadtelling-${String(n + 1).padStart(2, '0')}.csv`;
      write(name, toCsv(null, rows));
      countFiles.push(`${name}: ${rows.length} regels met de kopregel`);
    });
  } else write('3-voorraadtelling.csv', toCsv(null, counts));
  const extra = [
    skip.size ? `\nBewust overgeslagen artikelen (${skip.size}), samen ${skippedRows.length} regels: deze voorraad staat na het inlezen NIET in Exact\n${[...skip].map((c) => `  ${c}`).join('\n')}\n` : '',
    `\nStandaardlocatie in Exact: ${standard} (de telling zet deze op nul voor elk artikel uit BizBloqs)\nBestaande locaties, niet in het locatiebestand: ${skippedExisting.join(', ') || 'geen'}\n`,
    spelling.size ? `\nSchrijfwijze van Exact overgenomen (${respelled.size} van ${spelling.size} in de lijst)\n${[...spelling].map(([b, e]) => `  ${b} -> ${e}${respelled.has(b) ? '' : '  (niet in de export)'}`).join('\n')}\n` : '',
    notFound.length ? `\nOvergeslagen maar niet in de export gevonden (${notFound.length})\n${notFound.map((c) => `  ${c}`).join('\n')}\n` : '',
    perCount > 0 ? `\nBestanden, in deze volgorde inlezen\n${parts.map((f) => `  ${f}`).join('\n')}\n` : '',
    `\nVoorraadtelling: ${counts.filter((r) => r[2] === '').length} telling(en), ${counts.filter((r) => r[2] !== '').length} regels\n${countFiles.map((f) => `  ${f}`).join('\n')}${countFiles.length ? '\n' : ''}`,
    sets.length ? `\nSets op locatie ${setLocation}: ${setRows.length} (van ${sets.length} in de lijst; ${sets.length - setRows.length} hebben zelf voorraad op een locatie en houden die)\n` : '',
  ].join('');
  const text = report(result, variantArg, path.basename(input)) + extra;
  write('controle.txt', text);
  console.log(text);
  if (result.notes.clashes.length || result.notes.tooLong.length) process.exitCode = 2;
}

if (require.main === module) {
  try { main(); } catch (err) { console.error(err.message); process.exit(1); }
}

module.exports = { parseCsv, parseQuantity, exactCode, convert, countRows };
