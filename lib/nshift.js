// nShift Transsmart APIv2: inloggen, boeken en printen.
// Bron: helpcenter "Basic Actions" (token via /login met basic auth, boeken via
// /v2/shipments/{account}/BOOK of /PRINT, printen via /v2/prints).
const { httpsUrl } = require('./track');
const cfg = require('./config');
const accounts = require('./accounts');

const tokens = new Map(); // per pakstation: { token, until }

class NshiftError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = 'NshiftError';
    this.detail = detail;
  }
}

async function login(station) {
  const cached = tokens.get(station.id);
  if (cached && cached.until > Date.now()) return cached.token;
  const account = accounts.get(station);
  if (!account) {
    throw new NshiftError(`Geen nShift-account ingesteld voor ${station.name}. Vul het in bij Instellingen.`);
  }
  const basic = Buffer.from(`${account.user}:${account.pass}`).toString('base64');
  let res;
  try {
    res = await fetch(`${cfg.nshift.baseUrl}/login`, { headers: { Authorization: `Basic ${basic}` } });
  } catch {
    throw new NshiftError('nShift is niet bereikbaar. Probeer het zo nog eens.');
  }
  if (res.status === 401 || res.status === 403) throw new NshiftError(`nShift weigert deze login (${res.status}). Controleer gebruikersnaam en wachtwoord van ${station.name}.`);
  if (!res.ok) throw new NshiftError(`Inloggen bij nShift mislukt (${res.status}). Controleer het account van ${station.name}.`);
  const { token } = await res.json();
  // Een token is 24 uur geldig; we verversen ruim op tijd.
  tokens.set(station.id, { token, until: Date.now() + 20 * 60 * 60 * 1000 });
  return token;
}

async function call(station, method, path, body) {
  const token = await login(station);
  const res = await fetch(`${cfg.nshift.baseUrl}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* geen JSON */
  }
  if (res.status === 401) tokens.delete(station.id);
  if (!res.ok) throw new NshiftError(readableError(json, text, res.status), json || text);
  return json;
}

// nShift geeft fouten in wisselende vormen terug; haal er de leesbare tekst uit.
function readableError(json, text, status) {
  const found = [];
  (function walk(v) {
    if (!v || found.length > 5) return;
    if (Array.isArray(v)) return v.forEach(walk);
    if (typeof v === 'object') {
      for (const [k, val] of Object.entries(v)) {
        if (typeof val === 'string' && val.trim() && /message|description|error|reason|detail|text/i.test(k)) found.push(val.trim());
      }
      Object.values(v).forEach((x) => typeof x === 'object' && walk(x));
    }
  })(json);
  if (found.length) return [...new Set(found)].join(' ');
  return (text || '').slice(0, 300) || `nShift gaf foutcode ${status}.`;
}

// Zoek in het antwoord naar het eerste veld met een van deze namen.
function pick(obj, names) {
  let hit;
  (function walk(v) {
    if (hit !== undefined || !v) return;
    if (Array.isArray(v)) return v.forEach(walk);
    if (typeof v === 'object') {
      for (const n of names) {
        if (typeof v[n] === 'string' && v[n].trim()) {
          hit = v[n].trim();
          return;
        }
      }
      Object.values(v).forEach(walk);
    }
  })(obj);
  return hit;
}

function pickAll(obj, names) {
  const out = [];
  (function walk(v) {
    if (!v) return;
    if (Array.isArray(v)) return v.forEach(walk);
    if (typeof v === 'object') {
      for (const n of names) if (typeof v[n] === 'string' && v[n].trim()) out.push(v[n].trim());
      Object.values(v).forEach(walk);
    }
  })(obj);
  return [...new Set(out)];
}

function buildShipment({ reference, profile, receiver, packages, instruction }) {
  const s = cfg.sender;
  const totalWeight = packages.reduce((sum, p) => sum + p.weight, 0);
  const first = packages[0];
  return {
    reference,
    carrier: profile.carrier,
    serviceLevelTime: profile.serviceLevelTime,
    serviceLevelOther: profile.serviceLevelOther || '',
    service: 'NON-DOCS',
    incoterms: 'DAP',
    pickupDate: new Date().toISOString().slice(0, 10),
    numberOfPackages: packages.length,
    instruction: instruction || undefined,
    measurements: {
      length: first.length,
      width: first.width,
      height: first.height,
      weight: Number(totalWeight.toFixed(2)),
      linearUom: 'CM',
      massUom: 'KG',
    },
    addresses: [
      {
        type: 'RECV',
        name: receiver.name,
        addressLine1: receiver.street,
        addressLine2: receiver.addressLine2 || undefined,
        houseNo: receiver.houseNo,
        zipCode: receiver.zipCode,
        city: receiver.city,
        country: receiver.country,
        contact: receiver.contact || undefined,
        email: receiver.email || undefined,
        telNo: receiver.phone || undefined,
      },
      {
        type: 'SEND',
        name: s.name,
        addressLine1: s.addressLine1,
        houseNo: s.houseNo,
        zipCode: s.zipCode,
        city: s.city,
        country: s.country,
        contact: s.contact || undefined,
        email: s.email || undefined,
        telNo: s.phone || undefined,
      },
    ],
    packages: packages.map((p, i) => ({
      lineNo: i + 1,
      // Parts Express heeft eigen verpakkingssoorten; de andere vervoerders krijgen BOX of PALLET.
      packageType: (profile.carrier === 'PEX' && p.pex) || p.nshiftType || 'BOX',
      description: p.label,
      shipmentLineId: `${reference}-${i + 1}`,
      quantity: 1,
      measurements: {
        length: p.length,
        width: p.width,
        height: p.height,
        weight: p.weight,
        linearUom: 'CM',
        massUom: 'KG',
      },
    })),
  };
}

// Parts Express: elke soort verpakking is een eigen zending. De regels bij nShift staan per soort
// verpakking ingesteld; een zending met twee soorten (doos en pallet, pallet en buitenmaatse pallet,
// lengtes van 2 en 4 meter) wordt geweigerd met TS222121 (opgave Lars Bergmans, nShift, 14 december
// 2026). Meer stuks van dezelfde soort blijven samen. Andere vervoerders: altijd één zending.
// Geeft de delen terug: { packages, suffix (achter de referentie), what (voor meldingen) }.
// Het eerste deel houdt de kale referentie; volgorde: dozen, pallets, lengtes.
const PEX_PARTS = [
  ['COLLI', 'C', 'dozen'],
  ['EUROPALLET', 'P', 'pallets'],
  ['HALVEPALLET', 'H', 'halve pallets'],
  ['XLPALLET', 'X', 'buitenmaatse pallets'],
  ['LENGTE T/M 2M', 'L2', 'lengtes tot 2 m'],
  ['LENGTE T/M 4M', 'L4', 'lengtes tot 4 m'],
  ['LENGTE T/M 6M', 'L6', 'lengtes tot 6 m'],
];
function splitForCarrier(profile, packages) {
  if (!profile || profile.carrier !== 'PEX') return [{ packages, suffix: '', what: '' }];
  const known = new Set(PEX_PARTS.map(([type]) => type));
  const typeOf = (p) => (known.has(p.pex) ? p.pex : 'COLLI');
  const parts = PEX_PARTS
    .map(([type, suffix, what]) => ({ packages: packages.filter((p) => typeOf(p) === type), suffix, what }))
    .filter((part) => part.packages.length);
  if (parts.length < 2) return [{ packages, suffix: '', what: '' }];
  parts[0].suffix = '';
  return parts;
}

// Boekt de zending. De terminal boekt altijd zonder printen en stuurt het label daarna apart naar de
// printer (reprint): die twee stappen zijn los van elkaar bewezen, en een printfout raakt de boeking niet.
// print=true (boeken en printen in één aanroep) gebruikt alleen scripts/test-nshift.js nog.
async function book(station, shipment, { print = cfg.nshift.print } = {}) {
  const action = print ? 'PRINT' : 'BOOK';
  const raw = await call(station, 'POST', `/v2/shipments/${cfg.nshift.account}/${action}`, [shipment]);
  return {
    raw,
    printed: print,
    trackingNumbers: pickAll(raw, ['awb', 'trackingNumber', 'airwayBill']),
    trackingUrl: httpsUrl(pick(raw, ['trackingUrl', 'trackAndTraceUrl'])),
    status: pick(raw, ['shipmentStatus', 'status']) || '',
  };
}

// Label opnieuw naar de printer van dit pakstation sturen.
async function reprint(station, reference) {
  return call(station, 'GET', `/v2/prints/${cfg.nshift.account}/${encodeURIComponent(reference)}?rawJob=false`);
}

// Na het wijzigen van een account moet er opnieuw worden ingelogd.
function forget(stationId) {
  tokens.delete(stationId);
}

module.exports = { login, book, reprint, buildShipment, splitForCarrier, forget, NshiftError };
