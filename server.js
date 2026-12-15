const express = require('express');
const crypto = require('crypto');
const path = require('path');
const cfg = require('./lib/config');
const store = require('./lib/store');
const mock = require('./lib/mock');

const exact = cfg.mock ? mock.exact : require('./lib/exact');
const nshift = cfg.mock ? mock.nshift : require('./lib/nshift');
const { buildShipment, splitForCarrier } = require('./lib/nshift');
const { formatZip, parseRemarkAddress, sameAddress } = require('./lib/address');
const accounts = require('./lib/accounts');
const packageDefaults = require('./lib/packages');
const pakbon = require('./lib/pakbon');
const mail = require('./lib/mail');
const pakbonPdf = require('./lib/pakbon-pdf');
const brevo = require('./lib/brevo');
const throttle = require('./lib/throttle').create();
setInterval(() => throttle.sweep(), 10 * 60 * 1000).unref();

// Waar boekt deze terminal? Samen met de Exact-administratie bepaalt dit welke eerdere
// boekingen meetellen bij de controle op dubbel boeken.
const environment = cfg.mock ? 'test' : /accept/.test(cfg.nshift.baseUrl) ? 'acceptatie' : 'productie';
const scope = { division: cfg.exact.division, env: environment };
const log = (entry) => store.appendLog({ ...scope, ...entry });
const when = (iso) =>
  new Date(iso).toLocaleString('nl-NL', { timeZone: 'Europe/Amsterdam', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

const app = express();
app.use(express.json({ limit: '200kb' }));
app.set('trust proxy', 1);

// ---------- aanmelden per pakstation ----------
const loginNeeded = cfg.stations.some((s) => s.code);
// Met echte koppelingen mag de terminal nooit zonder aanmeldcode online staan.
if (!cfg.mock && cfg.stations.some((s) => !s.code)) {
  console.error('Stel voor elk pakstation een STATION_n_CODE in voordat je MOCK uitzet.');
  process.exit(1);
}
const sign = (v) => crypto.createHmac('sha256', cfg.sessionSecret).update(v).digest('hex').slice(0, 32);

function stationFromCookie(req) {
  const m = /(?:^|;\s*)st=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const [id, sig] = decodeURIComponent(m[1]).split('.');
  if (!id || sig !== sign(id)) return null;
  return cfg.stations.find((s) => s.id === id) || null;
}

function currentStation(req) {
  if (!loginNeeded) return cfg.stations[0];
  return stationFromCookie(req);
}

function requireStation(req, res, next) {
  const st = currentStation(req);
  if (!st) return res.status(401).json({ error: 'Meld je eerst aan op dit pakstation.' });
  req.station = st;
  next();
}

app.post('/api/login', (req, res) => {
  const body = req.body || {};
  const st = cfg.stations.find((s) => s.id === String(body.station));
  const stationId = st ? st.id : '';
  // Eerst de rem: wie op slot staat krijgt geen antwoord op de vraag of de code klopt.
  const wait = throttle.waitMs(req.ip, stationId);
  if (wait) {
    const min = Math.ceil(wait / 60000);
    return res.status(429).json({ error: `Te veel foute codes. Probeer het over ${min} ${min === 1 ? 'minuut' : 'minuten'} opnieuw.` });
  }
  const code = Buffer.from(String(body.code || ''));
  const want = Buffer.from(st ? st.code : '');
  const ok = Boolean(st && st.code) && code.length === want.length && crypto.timingSafeEqual(code, want);
  if (!ok) {
    const locked = throttle.fail(req.ip, stationId);
    if (locked) console.warn(`Aanmelden op slot (${locked === 'ip' ? 'adres' : 'pakstation'}) na foute codes: pakstation ${stationId || 'onbekend'}, adres ${req.ip}`);
    return res.status(401).json({ error: 'Code klopt niet.' });
  }
  throttle.success(req.ip);
  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `st=${st.id}.${sign(st.id)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'st=; HttpOnly; Path=/; Max-Age=0');
  res.json({ ok: true });
});

// ---------- algemene gegevens voor het scherm ----------
app.get('/api/state', (req, res) => {
  const st = currentStation(req);
  const packageWeights = packageDefaults.weights();
  const senderComplete = Boolean(cfg.sender.houseNo && cfg.sender.zipCode);
  res.json({
    mock: cfg.mock,
    environment,
    loginNeeded,
    station: st ? { id: st.id, name: st.name } : null,
    stations: cfg.stations.map((s) => ({ id: s.id, name: s.name })),
    // splitTypes: bij deze vervoerder is elke soort verpakking een eigen zending (zie splitForCarrier);
    // splitKey op de verpakking zegt welke soorten bij elkaar horen.
    profiles: cfg.profiles.map(({ code, group, label, countries, carrier }) => ({ code, group, label, countries, carrier: Boolean(carrier), splitTypes: carrier === 'PEX' })),
    defaultProfile: cfg.defaultProfile,
    packageTypes: cfg.packageTypes.map(({ code, label, kind, custom, pex }) => ({ code, label, kind, custom: Boolean(custom), splitKey: pex || 'COLLI', defaultWeight: packageWeights[code] })),
    carrierRule: cfg.carrierRule,
    exactConnected: exact.isConnected(),
    dryRun: !cfg.mock && !cfg.exact.writeback,
    senderComplete: cfg.mock || senderComplete,
    shippedToday: shippedToday(),
  });
});

// Wat er op de zending stond, voor het logboek: "2x Pallet (150 + 100 kg)". Zo is achteraf te zien
// welke verpakking of combinatie een vervoerder weigerde.
function contents(packages) {
  const by = new Map();
  for (const p of packages) by.set(p.label, [...(by.get(p.label) || []), p.weight]);
  return [...by].map(([label, w]) => `${w.length}x ${label} (${w.join(' + ')} kg)`).join(', ');
}
// "dozen, pallets en lengtes tot 4 m"
const andWords = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} en ${list[list.length - 1]}`);
// TS222121: nShift vindt bij deze vervoerder geen regel voor deze soort verpakking. Het adres aanpassen
// helpt dan niet; de inpakker moet weten dat het aan de verpakking ligt. (Twee soorten door elkaar
// kan het niet meer zijn: die boekt de terminal zelf als aparte zendingen, zie splitForCarrier.)
function bookingHint(message, profile) {
  if (!/TS222121|No rules found/i.test(message || '')) return '';
  return `Dit ligt niet aan het adres. ${profile.group} heeft bij nShift geen regel voor deze soort verpakking. Ga terug, kies een andere verpakking, en geef door aan Jeremy wat je had gekozen.`;
}

// Standaardgewicht per verpakking (instellingenscherm).
app.get('/api/package-defaults', requireStation, (req, res) => {
  const w = packageDefaults.weights();
  res.json({ types: cfg.packageTypes.map((t) => ({ code: t.code, label: t.label, defaultWeight: w[t.code] })) });
});
app.post('/api/package-defaults', requireStation, (req, res) => {
  try {
    const w = packageDefaults.save((req.body || {}).weights);
    res.json({ ok: true, types: cfg.packageTypes.map((t) => ({ code: t.code, label: t.label, defaultWeight: w[t.code] })) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Controle van de instellingen: alleen namen en ja/nee, nooit waarden.
app.get('/api/setup', requireStation, (req, res) => {
  const names = Object.keys(process.env).filter((k) => /^(NSHIFT|STATION|EXACT|SENDER|MOCK|DEFAULT_PROFILE)/.test(k)).sort();
  res.json({
    stations: cfg.stations.map((s) => ({ id: s.id, name: s.name, code: Boolean(s.code), nshift: accounts.summary(s).source })),
    exact: { clientId: Boolean(cfg.exact.clientId), clientSecret: Boolean(cfg.exact.clientSecret), division: cfg.exact.division, connected: exact.isConnected(), writeback: cfg.exact.writeback },
    nshift: { baseUrl: cfg.nshift.baseUrl, account: cfg.nshift.account, print: cfg.nshift.print },
    variableNames: names,
  });
});

// ---------- nShift-account per pakstation ----------
app.get('/api/nshift-accounts', requireStation, (req, res) => {
  res.json({ environment: /accept/.test(cfg.nshift.baseUrl) ? 'acceptatie' : 'productie', stations: cfg.stations.map(accounts.summary) });
});

// Slaat het account op en probeert er meteen mee in te loggen bij nShift.
app.post('/api/nshift-accounts', requireStation, async (req, res) => {
  const b = req.body || {};
  const station = cfg.stations.find((s) => s.id === String(b.station));
  if (!station) return res.status(400).json({ error: 'Onbekend pakstation.' });
  const user = String(b.user || '').trim();
  const pass = String(b.pass || '');
  if (!user || !pass) return res.status(400).json({ error: 'Vul gebruikersnaam en wachtwoord in.' });
  if (cfg.mock) return res.json({ ok: true, tested: false, message: 'Testmodus: niets opgeslagen.' });
  const before = accounts.get(station);
  accounts.save(station.id, user, pass);
  require('./lib/nshift').forget(station.id);
  try {
    await require('./lib/nshift').login(station);
    res.json({ ok: true, tested: true, message: `Opgeslagen. Inloggen bij nShift (${/accept/.test(cfg.nshift.baseUrl) ? 'acceptatie' : 'productie'}) is gelukt.` });
  } catch (err) {
    // Niet bewaren wat niet werkt: zet het vorige account terug als dat uit de terminal kwam.
    if (before && before.source === 'terminal') accounts.save(station.id, before.user, before.pass);
    else accounts.remove(station.id);
    require('./lib/nshift').forget(station.id);
    res.status(422).json({ error: `Niet opgeslagen. ${err.message}` });
  }
});

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    if (err instanceof BundleError) return res.status(409).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: err.message, source: err.name });
  });

app.get('/api/open', requireStation, wrap(async (req, res) => {
  // vers=1: de knop Verversen, die wil niet op de onthouden lijst wachten.
  res.json(await exact.openDeliveries({ force: req.query.vers === '1' }));
}));

// Verbruik van de limieten van Exact (aanvragen per minuut en per dag), sinds de laatste herstart.
app.get('/api/exact-usage', requireStation, (req, res) => {
  res.json(exact.usageInfo ? exact.usageInfo() : {});
});

// Afhalen en eigen bezorging die nog gepickt moeten worden (zie exact.pickupOrders).
app.get('/api/pickup-orders', requireStation, wrap(async (req, res) => {
  res.json(await exact.pickupOrders());
}));

app.get('/api/find', requireStation, wrap(async (req, res) => {
  // Een getypt of gescand nummer kan een ordernummer of een levernummer zijn, en die reeksen
  // kunnen elkaar overlappen. De inpakker denkt in ordernummers: staat er voor dat ordernummer
  // een levering klaar die nog niet verzonden is, dan gaat die voor.
  // Meerdere leveringen aangevinkt in het overzicht: één zending voor dezelfde klant en hetzelfde adres.
  const numbers = numbersOf(req.query.numbers);
  if (numbers.length > 1) {
    const details = await loadDeliveries(numbers);
    const before = details.map((d) => store.bookedBefore(d.deliveryNumber, scope)).find(Boolean);
    return res.json({
      delivery: withSuggestion(merge(details)),
      bookedBefore: before ? { at: before.at, text: alreadyText(before) } : null,
      suggestedProfile: suggestProfile(details[0]),
      others: [],
      joinable: [],
    });
  }
  const q = numbers.length === 1 ? numbers[0] : req.query.q;
  let found;
  if (req.query.type === 'order') found = await exact.findDeliveries(q, { orderOnly: true });
  else if (req.query.type === 'delivery' || numbers.length === 1) found = await exact.findDeliveries(q, { deliveryOnly: true });
  else {
    const [byDelivery, byOrder] = await Promise.all([
      exact.findDeliveries(q, { deliveryOnly: true }),
      exact.findDeliveries(q, { orderOnly: true }),
    ]);
    const first = byOrder.some((d) => !d.trackingNumber) ? byOrder : byDelivery;
    const rest = first === byOrder ? byDelivery : byOrder;
    found = [...first, ...rest.filter((d) => !first.some((x) => x.id === d.id))];
  }
  if (!found.length) {
    // Is het wel een verkooporder waar nog iets van openstaat? Dan zeggen we dat erbij: een gepickte
    // order zonder levering is anders alleen te zien in het Automation-logboek van Exact.
    const order = req.query.type === 'delivery' || numbers.length === 1 ? null : await exact.openOrder(q);
    if (order && order.cancelled) return res.status(404).json({ error: `Order ${order.orderNumber} is geannuleerd in Exact.` });
    if (order && order.lines.length) return res.status(404).json({ error: `Order ${order.orderNumber} heeft nog geen levering.`, order });
    return res.status(404).json({ error: `Geen levering gevonden voor "${q}".` });
  }
  // Bij meerdere leveringen op één order: neem de nieuwste die nog niet verzonden is.
  const target = found.find((d) => !d.trackingNumber) || found[0];
  const detail = withSuggestion(await exact.deliveryDetail(target));
  const before = store.bookedBefore(target.deliveryNumber, scope);
  res.json({
    delivery: detail,
    // Staat de boeking wel in het eigen log maar niet in Exact (droogloop, of terugschrijven
    // mislukt), dan weet het scherm het hierdoor toch.
    bookedBefore: before ? { at: before.at, text: alreadyText(before) } : null,
    suggestedProfile: suggestProfile(detail),
    others: found.filter((d) => d.id !== target.id).map((d) => d.deliveryNumber),
    // Zendingen van vandaag naar hetzelfde adres: daar kan deze levering nog bij.
    joinable: detail.trackingNumber || before ? [] : joinableFor(detail),
  });
}));

// Kantoor zet bij klanten zonder vast afleveradres het adres in de opmerking van de order; "Leveren aan"
// is dan de verzameldebiteur "Adres in opmerking" met postcode 0000AA. Herkent de terminal in de
// opmerking een adres dat afwijkt van het adres uit Exact, dan gaat het als voorstel mee naar het
// scherm. De inpakker kiest; er wordt nooit vanzelf naar het voorstel geboekt.
function remarkAddress(d) {
  const text = [...new Set([d.remarks, d.orderRemarks].map((x) => String(x || '').trim()).filter(Boolean))].join('\n');
  const found = parseRemarkAddress(text);
  return found && !sameAddress(found, d.receiver) ? found : null;
}
// Staat er in Exact geen bruikbaar afleveradres (geen straat, of de nep-postcode 0000AA)?
const addressMissing = (d) => !String((d.receiver || {}).street || '').trim() || /^0{4}/.test(String((d.receiver || {}).zipCode || '').trim());
function withSuggestion(delivery) {
  const found = remarkAddress(delivery);
  const out = { ...delivery, addressMissing: addressMissing(delivery) };
  if (found) out.suggestedReceiver = { ...found, name: found.name || delivery.orderedBy || (delivery.receiver || {}).name || delivery.customerName || '' };
  return out;
}

// Het adres waar een zending echt heen is gegaan, als de inpakker het voor die zending heeft aangepast.
// Staat in het verzendlog, zodat de pakbon en de pdf bij de mail hetzelfde adres tonen als het label.
const ADDRESS_FIELDS = ['name', 'street', 'houseNo', 'zipCode', 'city', 'country'];
function withShippedAddress(delivery, deliveryNumber) {
  const booked = store.bookedBefore(deliveryNumber, scope);
  if (!booked || !booked.receiver) return delivery;
  return { ...delivery, receiver: { ...delivery.receiver, addressLine2: '', rawStreet: '', ...booked.receiver }, receiverChanged: true };
}

// Staat er in Exact een leveringswijze die gelijk is aan een profielcode, dan gaat
// die voor. Anders kiest het scherm op basis van de huisregel (aantal en soort colli).
function suggestProfile(delivery) {
  const method = String(delivery.shippingMethodCode || '').trim();
  const mapped = cfg.shippingMethodMap[method.toUpperCase()];
  const byCode = cfg.profiles.find((p) => p.code === method || p.code === mapped);
  return byCode ? { code: byCode.code } : null;
}

// ---------- bundelen: meerdere leveringen in één zending ----------
// Kisch verstuurt vaak meerdere orders van één klant in één doos. In Exact blijven het losse
// goederenleveringen; de terminal boekt er één zending voor en zet op elke levering hetzelfde
// trackingnummer. Wat bij elkaar hoort staat in het verzendlog: regels met dezelfde "group".
const MAX_BUNDLE = 12;
const numbersOf = (v) =>
  [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[^0-9]+/)).map((x) => String(x).replace(/\D/g, '')).filter(Boolean))];

class BundleError extends Error {}

// Zelfde klant en zelfde afleveradres? Spaties, punten en hoofdletters tellen niet mee.
function addressKey(d) {
  const r = d.receiver || {};
  const flat = (x) => String(x || '').toLowerCase().replace(/[\s.,]/g, '');
  const base = [d.customerCode, r.rawStreet || `${r.street || ''} ${r.houseNo || ''}`, r.zipCode, r.city, r.country].map(flat).join('|');
  // Adres in de opmerking: dat adres telt mee, anders zouden alle orders van de verzameldebiteur
  // "Adres in opmerking" bij elkaar in één zending kunnen. Geen adres te vinden: dan staat de levering op zichzelf.
  const found = remarkAddress(d);
  if (found) return `${base}|opm:${flat(found.zipCode)}${flat(found.houseNo)}`;
  return addressMissing(d) ? `${base}|lev:${d.deliveryNumber}` : base;
}

async function loadDeliveries(numbers) {
  if (numbers.length > MAX_BUNDLE) throw new BundleError(`Er kunnen maximaal ${MAX_BUNDLE} leveringen in één zending.`);
  const details = [];
  for (const n of numbers) {
    const found = await exact.findDeliveries(n, { deliveryOnly: true });
    const head = found.find((d) => String(d.deliveryNumber) === String(n));
    if (!head) throw new BundleError(`Levering ${n} bestaat niet meer in Exact.`);
    details.push(await exact.deliveryDetail(head));
  }
  const other = details.find((d) => addressKey(d) !== addressKey(details[0]));
  if (other) {
    throw new BundleError(`Levering ${details[0].deliveryNumber} en ${other.deliveryNumber} gaan niet naar dezelfde klant op hetzelfde adres. Die kunnen niet in één zending.`);
  }
  return details;
}

// Eén levering van meerdere: kop van de eerste, regels van allemaal (met order- en levernummer erbij).
function merge(details) {
  if (details.length === 1) return details[0];
  const first = details[0];
  return {
    ...first,
    bundle: details.map((d) => ({
      id: d.id, deliveryNumber: d.deliveryNumber, salesOrderNumber: d.salesOrderNumber, description: d.description, yourRef: d.yourRef || '',
      trackingNumber: d.trackingNumber, lineCount: d.lines.length,
    })),
    lines: details.flatMap((d) => d.lines.map((l) => ({ ...l, deliveryNumber: d.deliveryNumber, salesOrderNumber: l.salesOrderNumber || d.salesOrderNumber }))),
    remarks: [...new Set(details.map((d) => (d.remarks || '').trim()).filter(Boolean))].join('\n'),
    orderRemarks: [...new Set(details.map((d) => (d.orderRemarks || '').trim()).filter(Boolean))].join('\n'),
    backorder: details.flatMap((d) => d.backorder || []),
    trackingNumber: (details.find((d) => d.trackingNumber) || {}).trackingNumber || '',
  };
}

const inScope = (e) => e.division !== undefined && String(e.division) === String(scope.division) && e.env === scope.env;

// Zendingen tellen, niet leveringen: een bundel is één zending.
function shippedToday() {
  const ok = store.todayLog().filter((e) => e.ok);
  return new Set(ok.map((e, i) => e.group || `los-${i}`)).size;
}

// Alle leveringen die in het verzendlog bij dezelfde zending horen als deze levering.
function groupOf(deliveryNumber) {
  const all = store.readLog().filter((e) => e.ok && inScope(e));
  const mine = all.filter((e) => String(e.deliveryNumber) === String(deliveryNumber) && e.group).pop();
  if (!mine) return [String(deliveryNumber)];
  return [...new Set(all.filter((e) => e.group === mine.group).map((e) => String(e.deliveryNumber)))];
}

// Zendingen van vandaag naar hetzelfde adres waar deze levering nog niet in zit.
function joinableFor(detail) {
  const key = addressKey(detail);
  const groups = new Map();
  for (const e of store.todayLog()) {
    if (!e.ok || !inScope(e) || !e.group || e.addressKey !== key) continue;
    if (!groups.has(e.group)) groups.set(e.group, []);
    groups.get(e.group).push(e);
  }
  return [...groups.entries()]
    .filter(([, list]) => !list.some((e) => String(e.deliveryNumber) === String(detail.deliveryNumber)))
    .map(([group, list]) => {
      const profile = cfg.profiles.find((p) => p.code === list[0].profile) || {};
      return {
        group, at: list[0].at, tracking: noCarrier(list[0].tracking) ? '' : list[0].tracking || '',
        carrier: profile.group || '', service: profile.label || '', pickup: !profile.carrier,
        deliveryNumbers: [...new Set(list.map((e) => e.deliveryNumber))],
      };
    })
    .reverse();
}

// ---------- boeken en printen ----------

// Afhalen en eigen bezorging gaan zonder vervoerder. In het trackingveld staat dan een vaste tekst.
const noCarrier = (tracking) => cfg.profiles.find((p) => !p.carrier && p.mark === tracking) || null;

function alreadyText(e) {
  const nc = noCarrier(e.tracking);
  if (nc) return `Deze levering is op ${when(e.at)} al afgemeld (${nc.done}).`;
  return `Deze levering is op ${when(e.at)} al geboekt (${e.tracking || e.reference}).`;
}

// Leveringen waarvoor op dit moment een boeking loopt. Voorkomt dat twee pakstations,
// of een dubbele druk op de knop, dezelfde levering tegelijk boeken.
const inFlight = new Set();

// Schrijft het trackingnummer naar de levering in Exact. In een droogloop
// (EXACT_WRITEBACK=0) gebeurt er niets en geeft de functie false terug.
async function writeBack(deliveryId, value) {
  if (!cfg.exact.writeback) return false;
  await exact.writeTracking(deliveryId, value);
  return true;
}
const DRY = 'Droogloop: niets teruggeschreven naar Exact';

app.post('/api/ship', requireStation, wrap(async (req, res) => {
  const b = req.body || {};
  const keys = numbersOf(Array.isArray(b.deliveryNumbers) && b.deliveryNumbers.length ? b.deliveryNumbers : [b.deliveryNumber]);
  if (!keys.length) return res.status(400).json({ error: 'Geen levering opgegeven.' });
  if (keys.some((k) => inFlight.has(k))) return res.status(409).json({ error: 'Deze levering wordt op dit moment al geboekt. Wacht even en kijk dan opnieuw.' });
  keys.forEach((k) => inFlight.add(k));
  try {
    await ship(req, res, keys);
  } finally {
    keys.forEach((k) => inFlight.delete(k));
  }
}));

async function ship(req, res, numbers) {
  const t0 = Date.now();
  const steps = [];
  const step = (text) => steps.push({ text, ms: Date.now() - t0 });
  const b = req.body || {};
  const many = numbers.length > 1;

  const details = await loadDeliveries(numbers);
  for (const d of details) {
    if (d.trackingNumber && !b.force) {
      return res.status(409).json({ error: `${many ? `Levering ${d.deliveryNumber}` : 'Deze levering'} is al verzonden (${d.trackingNumber}).`, alreadyShipped: true });
    }
    if (d.legacy && !b.force) {
      return res.status(409).json({ error: `${many ? `Levering ${d.deliveryNumber}` : 'Deze levering'} is van vóór de overstap en is door BizBloqs verzonden.`, alreadyShipped: true });
    }
    // Exact weet niet altijd dat er geboekt is: in een droogloop wordt niets teruggeschreven,
    // en terugschrijven kan mislukken. Daarom ook het eigen verzendlog nakijken.
    const before = store.bookedBefore(d.deliveryNumber, scope);
    if (before && !b.force) return res.status(409).json({ error: (many ? `Levering ${d.deliveryNumber}: ` : '') + alreadyText(before), alreadyShipped: true });
  }
  let delivery = merge(details);
  // Adres: een correctie of een ander afleveradres van de inpakker geldt alleen voor deze zending.
  const receiver = { ...delivery.receiver };
  for (const k of ['name', 'street', 'houseNo', 'zipCode', 'city', 'country', 'contact', 'phone', 'email']) {
    if (b.receiver && typeof b.receiver[k] === 'string' && b.receiver[k].trim()) receiver[k] = b.receiver[k].trim().slice(0, 80);
  }
  // Gaat de zending naar iemand anders, dan hoort de contactpersoon van de klant daar niet bij.
  const norm = (x) => String(x || '').toLowerCase().replace(/[\s.,]/g, '');
  if (norm(receiver.name) !== norm((delivery.receiver || {}).name) && !(b.receiver && String(b.receiver.contact || '').trim())) receiver.contact = '';
  receiver.country = String(receiver.country || 'NL').toUpperCase().slice(0, 2);
  receiver.zipCode = formatZip(receiver.zipCode, receiver.country);
  const changed = ADDRESS_FIELDS.some((k) => norm(receiver[k]) !== norm((delivery.receiver || {})[k]));
  const shippedTo = changed ? Object.fromEntries([...ADDRESS_FIELDS, 'contact', 'phone'].map((k) => [k, receiver[k] || ''])) : undefined;
  if (changed) { receiver.addressLine2 = ''; receiver.rawStreet = ''; delivery = { ...delivery, receiver, receiverChanged: true }; }
  // Met een aangepast adres mag een latere levering van dezelfde klant er niet vanzelf bij: die gaat
  // misschien naar het adres uit Exact. Daarom telt het aangepaste adres mee in de sleutel.
  // Is het aangepaste adres precies het adres uit de opmerking, dan is de sleutel al goed.
  const key = addressKey(details[0]) + (changed && !sameAddress(receiver, remarkAddress(details[0])) ? `|naar:${norm(receiver.zipCode)}${norm(receiver.houseNo)}` : '');
  const bundle = many ? numbers : undefined;
  const base = (d) => ({ station: req.station.name, deliveryNumber: d.deliveryNumber, salesOrderNumber: d.salesOrderNumber, customer: d.customerName, customerCode: d.customerCode, addressKey: key, bundle, receiver: shippedTo });

  const profile = cfg.profiles.find((p) => p.code === b.profile);
  if (!profile) return res.status(400).json({ error: 'Kies een vervoerder.' });

  // Afhalen of eigen bezorging: niets boeken, alleen afmelden en de pakbon printen.
  if (!profile.carrier) {
    const group = `Z${delivery.deliveryNumber}-${store.attempts(delivery.deliveryNumber) + 1}`;
    let wrote = false;
    for (const d of details) wrote = (await writeBack(d.id, profile.mark)) || wrote;
    step(wrote ? `Afgemeld in Exact (${profile.done})` : DRY);
    for (const d of details) log({ ok: true, ...base(d), group, profile: profile.code, tracking: profile.mark });
    return res.json({ ok: true, pickup: true, doneLabel: profile.done, steps, deliveryNumber: delivery.deliveryNumber, deliveryNumbers: numbers, customer: delivery.customerName, shippedToday: shippedToday() });
  }

  // Pakketten controleren
  const packages = (Array.isArray(b.packages) ? b.packages : []).map((p) => {
    const type = cfg.packageTypes.find((t) => t.code === p.type) || cfg.packageTypes[0];
    // Buitenmaats: de maten komen van de inpakker, niet uit de lijst.
    const size = type.custom ? packageDefaults.customSize(p) : {};
    return { ...type, ...(size || {}), badSize: type.custom && !size, weight: Number(String(p.weight).replace(',', '.')) };
  });
  if (!packages.length || packages.length > 30) return res.status(400).json({ error: 'Geef minimaal één doos op.' });
  if (packages.some((p) => p.badSize)) {
    return res.status(400).json({ error: 'Vul bij een buitenmaatse pallet de lengte, breedte en hoogte in (in cm).', field: 'size' });
  }
  if (packages.some((p) => !(p.weight > 0) || p.weight > 1000)) {
    return res.status(400).json({ error: 'Vul bij elke doos een gewicht in.', field: 'weight' });
  }

  const missing = ['name', 'street', 'zipCode', 'city', 'country'].filter((k) => !receiver[k]);
  if (missing.length) {
    return res.status(400).json({ error: 'Het afleveradres is niet compleet.', addressProblem: true, receiver });
  }
  if (!cfg.mock && !(cfg.sender.houseNo && cfg.sender.zipCode)) {
    return res.status(500).json({ error: 'Het afzenderadres is nog niet ingesteld (SENDER_HOUSENO en SENDER_ZIP).' });
  }

  // nShift wil een unieke referentie; bij een nieuwe poging komt er een volgnummer achter.
  const earlier = store.attempts(delivery.deliveryNumber);
  const reference = `GL${delivery.deliveryNumber}${earlier ? `-${earlier + 1}` : ''}`;
  // Meestal één zending. Parts Express met meer soorten verpakking: één zending per soort (zie splitForCarrier).
  const parts = splitForCarrier(profile, packages);
  const done = []; // geboekte delen: { reference, part, booked }
  const refused = []; // geweigerde delen nadat er al iets geboekt was: { part, message }
  for (const part of parts) {
    const ref = reference + part.suffix;
    const shipment = buildShipment({ reference: ref, profile, receiver, packages: part.packages, instruction: (b.instruction || '').slice(0, 250) });
    try {
      done.push({ reference: ref, part, booked: await nshift.book(req.station, shipment, { print: false }) });
    } catch (err) {
      // Het volledige antwoord van nShift bewaren: daar staat de echte oorzaak in.
      const detail = err.detail ? (typeof err.detail === 'string' ? err.detail : JSON.stringify(err.detail)).slice(0, 4000) : '';
      log({ ok: false, ...base(details[0]), reference: ref, profile: profile.code, contents: contents(part.packages), error: err.message, detail });
      if (!done.length) {
        return res.status(422).json({
          error: err.message,
          hint: bookingHint(err.message, profile),
          source: 'nshift',
          detail,
          addressProblem: /adres|address|postcode|zip|postal|city|plaats|street|straat/i.test(err.message),
          receiver,
          reference: ref,
        });
      }
      // Er staat al een deel bij de vervoerder. Dat mag niet nog eens geboekt worden: de levering wordt
      // gewoon afgemeld met wat er wel geboekt is, en de inpakker maakt voor de rest een los label.
      // De volgende delen proberen we nog wel: een weigering van de ene soort zegt niets over de andere.
      refused.push({ part, message: err.message });
      console.error(`Deelzending ${ref} niet geboekt: ${err.message}`);
    }
  }
  const refusedText = andWords(refused.map((x) => x.part.what));
  const partWarning = refused.length
    ? `De ${refusedText} zijn NIET geboekt (${refused[0].message}). De ${andWords(done.map((x) => x.part.what))} zijn wel geboekt: boek deze levering niet opnieuw, maar maak voor de ${refusedText} een los label${refused.length > 1 ? ' per soort' : ''}.`
    : '';
  const split = parts.length > 1;
  const sent = done.flatMap((x) => x.part.packages);
  const sentWeight = Number(sent.reduce((sum, p) => sum + p.weight, 0).toFixed(2));
  step(done.length > 1 ? `${done.length} zendingen geboekt bij nShift: ${andWords(done.map((x) => x.part.what))} apart (${profile.group})` : 'Zending geboekt bij nShift');
  // Het label gaat in een aparte stap naar de printer (NSHIFT_PRINT=1). Zo ziet een printfout er nooit
  // uit als een mislukte boeking: de zending staat dan al bij de vervoerder en mag niet nog eens geboekt.
  let labelWarning = '';
  if (cfg.nshift.print) {
    for (const x of done) {
      try {
        await nshift.reprint(req.station, x.reference);
        const n = x.part.packages.length;
        step(`${n} ${n === 1 ? 'label' : 'labels'}${split ? ` (${x.part.what})` : ''} naar de labelprinter gestuurd`);
      } catch (err) {
        labelWarning = `Het label is niet geprint (${err.message}). De zending is wel geboekt: klik op Herdruk label, boek niet opnieuw.`;
        console.error(`Label ${x.reference} niet geprint: ${err.message}`);
      }
    }
  }

  const references = done.map((x) => x.reference);
  // Eén antwoord voor het vervolg: alle trackingnummers achter elkaar, de volglink van het eerste deel.
  const booked = { trackingNumbers: done.flatMap((x) => x.booked.trackingNumbers), trackingUrl: (done.find((x) => x.booked.trackingUrl) || { booked: {} }).booked.trackingUrl || '' };
  const tracking = booked.trackingNumbers.join(', ');
  for (const x of done) if (!x.booked.trackingNumbers.length) store.writeJson(`antwoord-${x.reference}.json`, x.booked.raw);

  // Trackingnummer terugschrijven, bij een bundel op elke levering. Lukt dat niet, dan is de
  // zending wel geboekt: dat melden we duidelijk, zodat het nummer niet verloren gaat.
  let exactWarning = '';
  let wrote = 0;
  const failed = [];
  for (const d of details) {
    try {
      if (await writeBack(d.id, tracking || reference)) wrote += 1;
    } catch (err) {
      try {
        if (await writeBack(d.id, booked.trackingNumbers[0] || reference)) wrote += 1;
      } catch (err2) {
        failed.push(`levering ${d.deliveryNumber}: ${err2.message}`);
      }
    }
  }
  if (failed.length) exactWarning = `Geboekt, maar het trackingnummer kon niet naar Exact (${failed.join('; ')}).`;
  if (wrote) step(many ? `Trackingnummer teruggeschreven naar ${wrote} leveringen in Exact` : 'Trackingnummer teruggeschreven naar Exact');
  else if (!failed.length) step(DRY);

  // Track & trace-mail: één mail per zending, ook bij een bundel. Wacht hooguit 9 seconden.
  let mailResult = null;
  if (mailReady && cfg.mail.sendOnBooking && tracking) {
    mailResult = await Promise.race([
      sendTrackingMail({ delivery, first: details[0], carrier: profile.group, packages: sent.length, trackingNumbers: booked.trackingNumbers, trackingUrl: booked.trackingUrl || '' }),
      new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: 'de maildienst reageerde niet op tijd' }), 9000)),
    ]);
    step(mailStep(mailResult));
  }

  // Eén logregel per levering, zodat de controle op dubbel boeken per levering blijft werken.
  // Colli en gewicht staan alleen op de eerste.
  details.forEach((d, i) =>
    log({
      ok: true, ...base(d), reference, group: reference, profile: profile.code, tracking, trackingUrl: booked.trackingUrl || '',
      // Meer zendingen voor één levering: alle referenties bewaren, voor het herdrukken van de labels.
      references: references.length > 1 ? references : undefined, partWarning: i === 0 && partWarning ? partWarning : undefined,
      packages: i === 0 ? sent.length : 0, weight: i === 0 ? sentWeight : 0, contents: i === 0 ? contents(sent) : undefined, exactWarning: i === 0 ? exactWarning : '',
      mail: i === 0 && mailResult ? { ok: mailResult.ok, to: mailResult.to || '', test: Boolean(mailResult.test), error: mailResult.error || mailResult.skipped || '' } : undefined,
    })
  );

  res.json({
    ok: true, steps, reference, references, shipments: done.length, tracking, trackingUrl: booked.trackingUrl, labelWarning, partWarning,
    noTrackingInResponse: !tracking, exactWarning,
    deliveryNumber: delivery.deliveryNumber, deliveryNumbers: numbers, salesOrderNumber: delivery.salesOrderNumber,
    customer: delivery.customerName, carrier: profile.group, service: profile.label,
    packages: sent.length, weight: sentWeight,
    shippedToday: shippedToday(),
  });
}

// Een levering bijvoegen bij een zending die vandaag al geboekt is: zelfde trackingnummer,
// geen nieuwe boeking en geen nieuw label. De pakbon wordt daarna opnieuw geprint met alles erop.
app.post('/api/join', requireStation, wrap(async (req, res) => {
  const b = req.body || {};
  const [number] = numbersOf([b.deliveryNumber]);
  if (!number) return res.status(400).json({ error: 'Geen levering opgegeven.' });
  if (inFlight.has(number)) return res.status(409).json({ error: 'Deze levering wordt op dit moment al geboekt. Wacht even en kijk dan opnieuw.' });
  inFlight.add(number);
  try {
    const t0 = Date.now();
    const [detail] = await loadDeliveries([number]);
    if (detail.trackingNumber) return res.status(409).json({ error: `Deze levering is al verzonden (${detail.trackingNumber}).` });
    const before = store.bookedBefore(detail.deliveryNumber, scope);
    if (before) return res.status(409).json({ error: alreadyText(before) });
    const list = store.todayLog().filter((e) => e.ok && inScope(e) && e.group && e.group === String(b.group || ''));
    if (!list.length) return res.status(404).json({ error: 'Die zending is niet van vandaag. Boek deze levering als nieuwe zending.' });
    const first = list[0];
    if (first.addressKey !== addressKey(detail)) return res.status(409).json({ error: 'Die zending gaat naar een andere klant of een ander adres.' });
    const profile = cfg.profiles.find((p) => p.code === first.profile) || {};
    const value = first.tracking || first.reference;
    const wrote = await writeBack(detail.id, value);
    log({
      ok: true, added: true, station: req.station.name, deliveryNumber: detail.deliveryNumber, salesOrderNumber: detail.salesOrderNumber,
      customer: detail.customerName, customerCode: detail.customerCode, addressKey: first.addressKey, receiver: first.receiver,
      reference: first.reference, group: first.group, profile: first.profile, tracking: first.tracking, trackingUrl: first.trackingUrl || '',
      packages: 0, weight: 0,
    });
    res.json({
      ok: true, joined: true, pickup: !profile.carrier, doneLabel: profile.done,
      steps: [{ text: wrote ? 'Trackingnummer van de zending op deze levering gezet in Exact' : DRY, ms: Date.now() - t0 }],
      reference: first.reference, tracking: noCarrier(first.tracking) ? '' : first.tracking,
      deliveryNumber: detail.deliveryNumber, deliveryNumbers: groupOf(detail.deliveryNumber), joinedAt: first.at,
      customer: detail.customerName, carrier: profile.group, service: profile.label,
      shippedToday: shippedToday(),
    });
  } finally {
    inFlight.delete(number);
  }
}));

app.post('/api/reprint', requireStation, wrap(async (req, res) => {
  // Hoort de referentie bij een levering die als meer zendingen is geboekt (Parts Express, elke soort
  // verpakking apart), dan gaan de labels van alle zendingen opnieuw naar de printer.
  const reference = String((req.body || {}).reference || '');
  const entry = store.readLog().reverse().find((e) => e.ok && e.reference === reference && Array.isArray(e.references));
  const references = entry ? entry.references : [reference];
  for (const r of references) await nshift.reprint(req.station, r);
  res.json({ ok: true, labels: references.length });
}));

// ---------- los label ----------
// Een zending zonder levering in Exact: monsters, kerstpakketten, een nazending. De inpakker vult het
// adres zelf in. Er wordt niets naar Exact geschreven, er komt geen pakbon en er gaat geen mail uit.
// De zending staat wel in het verzendlog (kind "los"), met waarvoor hij was.
const looseBusy = new Set();
const looseKey = (r, count, profile) => [r.name, r.zipCode, r.houseNo, count, profile].map((x) => String(x || '').toLowerCase().replace(/[\s.,]/g, '')).join('|');

// Een geplakt adres in velden zetten. Zelfde herkenning als bij het adres in de opmerking van een order.
app.post('/api/parse-address', requireStation, (req, res) => {
  res.json({ address: parseRemarkAddress(String((req.body || {}).text || '').slice(0, 1000)) });
});

app.post('/api/loose-label', requireStation, wrap(async (req, res) => {
  const t0 = Date.now();
  const steps = [];
  const step = (text) => steps.push({ text, ms: Date.now() - t0 });
  const b = req.body || {};

  const note = String(b.note || '').trim().slice(0, 40);
  if (!note) return res.status(400).json({ error: 'Vul in waarvoor dit label is, bijvoorbeeld "Monsters".', field: 'note' });

  const profile = cfg.profiles.find((p) => p.code === b.profile && p.carrier);
  if (!profile) return res.status(400).json({ error: 'Kies een vervoerder.', field: 'profile' });

  const receiver = {};
  for (const k of ['name', 'contact', 'street', 'houseNo', 'zipCode', 'city', 'country', 'phone']) {
    receiver[k] = typeof (b.receiver || {})[k] === 'string' ? b.receiver[k].trim().slice(0, 80) : '';
  }
  receiver.country = (receiver.country || 'NL').toUpperCase().slice(0, 2);
  receiver.zipCode = formatZip(receiver.zipCode, receiver.country);
  const labels = { name: 'de naam', street: 'de straat', houseNo: 'het huisnummer', zipCode: 'de postcode', city: 'de plaats' };
  const missing = Object.keys(labels).find((k) => !receiver[k]);
  if (missing) return res.status(400).json({ error: `Vul ${labels[missing]} in.`, field: missing });
  if (profile.countries && !profile.countries.includes(receiver.country)) {
    return res.status(400).json({ error: `${profile.group} ${profile.label} kan niet naar ${receiver.country}. Kies een andere dienst.`, field: 'profile' });
  }

  const packages = (Array.isArray(b.packages) ? b.packages : []).map((p) => {
    const type = cfg.packageTypes.find((t) => t.code === p.type) || cfg.packageTypes[0];
    const size = type.custom ? packageDefaults.customSize(p) : {};
    return { ...type, ...(size || {}), badSize: type.custom && !size, weight: Number(String(p.weight).replace(',', '.')) };
  });
  if (!packages.length || packages.length > 30) return res.status(400).json({ error: 'Geef minimaal één doos op.' });
  if (packages.some((p) => p.badSize)) return res.status(400).json({ error: 'Vul bij een buitenmaatse pallet de lengte, breedte en hoogte in (in cm).', field: 'size' });
  if (packages.some((p) => !(p.weight > 0) || p.weight > 1000)) return res.status(400).json({ error: 'Vul bij elke doos een gewicht in.', field: 'weight' });
  if (!cfg.mock && !(cfg.sender.houseNo && cfg.sender.zipCode)) {
    return res.status(500).json({ error: 'Het afzenderadres is nog niet ingesteld (SENDER_HOUSENO en SENDER_ZIP).' });
  }

  if (splitForCarrier(profile, packages).length > 1) {
    return res.status(400).json({ error: `${profile.group} neemt maar één soort verpakking per zending mee. Maak per soort een los label (${andWords(splitForCarrier(profile, packages).map((x) => x.what))}).`, field: 'packages' });
  }

  // Twee keer klikken of een trage verbinding mag geen tweede label kosten.
  const key = looseKey(receiver, packages.length, profile.code);
  const today = store.todayLog().filter((e) => e.kind === 'los');
  const twin = today.find((e) => e.ok && inScope(e) && e.looseKey === key && Date.now() - new Date(e.at).getTime() < 3 * 60000);
  if (twin && !b.force) {
    return res.status(409).json({ error: `Voor dit adres is zojuist al een label gemaakt (${twin.tracking || twin.reference}).`, duplicate: true });
  }
  if (looseBusy.has(key)) return res.status(409).json({ error: 'Dit label wordt op dit moment al gemaakt. Wacht even.' });
  looseBusy.add(key);
  try {
    const totalWeight = Number(packages.reduce((sum, p) => sum + p.weight, 0).toFixed(2));
    // nShift wil een unieke referentie: de dag en een volgnummer, mislukte pogingen tellen mee.
    // Het pakstation zit erin, zodat twee pakstations nooit tegelijk hetzelfde nummer nemen.
    const mine = today.filter((e) => e.station === req.station.name).length;
    const reference = `LOS${require('./lib/dates').today().slice(2).replace(/-/g, '')}-${req.station.id}-${mine + 1}`;
    const base = { station: req.station.name, kind: 'los', note, customer: receiver.name, looseKey: key, receiver, reference, profile: profile.code };
    const shipment = buildShipment({ reference, profile, receiver, packages, instruction: '' });

    let booked;
    try {
      booked = await nshift.book(req.station, shipment, { print: false });
    } catch (err) {
      const detail = err.detail ? (typeof err.detail === 'string' ? err.detail : JSON.stringify(err.detail)).slice(0, 4000) : '';
      log({ ok: false, ...base, contents: contents(packages), error: err.message, detail });
      return res.status(422).json({ error: [err.message, bookingHint(err.message, profile)].filter(Boolean).join(' '), source: 'nshift', reference });
    }
    step('Zending geboekt bij nShift');
    let labelWarning = '';
    if (cfg.nshift.print) {
      try {
        await nshift.reprint(req.station, reference);
        step(`${packages.length} ${packages.length === 1 ? 'label' : 'labels'} naar de labelprinter gestuurd`);
      } catch (err) {
        labelWarning = `Het label is niet geprint (${err.message}). De zending is wel geboekt: klik op Herdruk label, maak geen nieuw label.`;
        console.error(`Label ${reference} niet geprint: ${err.message}`);
      }
    }
    const tracking = booked.trackingNumbers.join(', ');
    if (!tracking) store.writeJson(`antwoord-${reference}.json`, booked.raw);
    log({ ok: true, ...base, group: reference, tracking, trackingUrl: booked.trackingUrl || '', packages: packages.length, weight: totalWeight, contents: contents(packages) });
    res.json({
      ok: true, steps, reference, tracking, trackingUrl: booked.trackingUrl || '', labelWarning, noTrackingInResponse: !tracking,
      name: receiver.name, carrier: profile.group, service: profile.label, packages: packages.length, weight: totalWeight, shippedToday: shippedToday(),
    });
  } finally {
    looseBusy.delete(key);
  }
}));

app.get('/api/log', requireStation, (req, res) => res.json(store.todayLog().reverse()));

// Zoeken in het hele verzendlog: op levernummer, ordernummer, referentie, trackingnummer of klantnaam.
// Zonder zoekterm: de laatste regels. Nieuwste eerst, ook mislukte pogingen.
app.get('/api/history', requireStation, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 60);
  const label = (code) => {
    const p = cfg.profiles.find((x) => x.code === code);
    return p ? (p.carrier ? `${p.group} ${p.label}` : p.group) : code || '';
  };
  const rows = store
    .readLog()
    .filter((e) => !q || [e.deliveryNumber, e.salesOrderNumber, e.reference, e.tracking, e.customer, e.note].some((v) => String(v ?? '').toLowerCase().includes(q)))
    .reverse();
  res.json({
    total: rows.length,
    rows: rows.slice(0, 100).map((e) => ({
      at: e.at, ok: Boolean(e.ok), station: e.station || '', deliveryNumber: e.deliveryNumber, salesOrderNumber: e.salesOrderNumber || null,
      // Los label: geen levering in Exact, dus ook geen pakbon.
      loose: e.kind === 'los', note: e.note || '',
      reference: e.reference || '', service: label(e.profile), pickup: Boolean(noCarrier(e.tracking)), tracking: e.tracking || '',
      trackingUrl: /^https:\/\//.test(track.httpsUrl(e.trackingUrl)) ? track.httpsUrl(e.trackingUrl) : '',
      packages: e.packages || null, weight: e.weight || null, customer: e.customer || '', error: e.ok ? '' : e.error || '',
      // Herdrukken kan alleen voor boekingen in de administratie en nShift-omgeving van nu.
      current: e.division !== undefined && String(e.division) === String(scope.division) && e.env === scope.env,
    })),
  });
});

// ---------- track & trace-mail: sjabloon, voorbeeld en versturen ----------
// Naar de klant gaat de mail alleen in productie, en nooit vanuit de demo-administratie: daar staan
// echte klantnamen en mailadressen in. In elke andere situatie gaat hij naar het testadres.
const DEMO_DIVISION = '2045914';
const toCustomer = environment === 'productie' && String(cfg.exact.division) !== DEMO_DIVISION;
const mailReady = Boolean(cfg.mail.brevoKey);
const mailInfo = () => ({
  from: `${cfg.sender.name} <${cfg.mail.from}>`,
  replyTo: cfg.mail.replyTo,
  testTo: toCustomer ? '' : cfg.mail.testTo,
  environment,
  sending: mailReady,
  sendOnBooking: mailReady && cfg.mail.sendOnBooking,
});

// Stuurt de track & trace-mail voor één zending. Geeft altijd een uitkomst terug en gooit nooit:
// een mislukte mail mag een geslaagde boeking niet raken.
async function sendTrackingMail({ delivery, first, carrier, packages, trackingNumbers, trackingUrl, forceTest = false }) {
  try {
    if (cfg.mock) return { ok: false, skipped: 'Testmodus: er wordt geen mail verstuurd.' };
    if (!mailReady) return { ok: false, skipped: 'Er is nog geen maildienst gekoppeld.' };
    const found = first ? await exact.mailAddress(first) : { email: '', name: '' };
    const real = brevo.validEmail(found.email) ? found.email : '';
    const test = forceTest || !toCustomer;
    const to = test ? cfg.mail.testTo : real;
    if (!to) return { ok: false, skipped: 'Geen mailadres bij de klant in Exact: er is geen mail verstuurd.', real };
    const out = mail.render(mail.load(), { delivery, carrier, packages, trackingNumbers, trackingUrl, sender: cfg.sender, replyTo: cfg.mail.replyTo });
    const attachments = [];
    if (out.attachPakbon) {
      const pdf = await pakbonPdf.build(delivery, cfg.sender, { trackingNumbers });
      attachments.push({ name: `Pakbon ${delivery.salesOrderNumber || delivery.deliveryNumber}.pdf`, content: pdf });
    }
    const subject = test ? `[TEST${real ? `, zou naar ${real} gaan` : ', geen mailadres bij de klant'}] ${out.subject}` : out.subject;
    const sent = await brevo.send(cfg.mail.brevoKey, {
      from: { name: cfg.sender.name, email: cfg.mail.from },
      to: { email: to, name: test ? '' : found.name },
      replyTo: cfg.mail.replyTo, subject, html: out.html, text: out.text, attachments,
    });
    return { ok: true, to, test, real, messageId: sent.messageId };
  } catch (err) {
    console.error(`Track & trace-mail: ${err.message}`);
    return { ok: false, error: err.message };
  }
}
const mailStep = (m) =>
  m.ok ? (m.test ? `Testmail verstuurd naar ${m.to}${m.real ? ` (in productie gaat hij naar ${m.real})` : ' (de klant heeft geen mailadres)'}` : `Track & trace-mail verstuurd naar ${m.to}`)
    : m.skipped || `Track & trace-mail niet verstuurd: ${m.error}`;

// Een testmail naar het testadres: het voorbeeld uit het sjabloon, of een echte levering.
app.post('/api/mail-test', requireStation, wrap(async (req, res) => {
  if (!mailReady) return res.status(409).json({ error: 'Er is nog geen maildienst gekoppeld. Zet BREVO_API_KEY in Railway.' });
  const b = req.body || {};
  let args;
  if (b.deliveryNumber) {
    const details = await loadDeliveries(groupOf(numbersOf([b.deliveryNumber])[0] || '').slice(0, MAX_BUNDLE));
    const booked = store.bookedBefore(details[0].deliveryNumber, scope);
    const profile = cfg.profiles.find((p) => p.code === (booked && booked.profile));
    const tracking = booked && booked.tracking && !noCarrier(booked.tracking) ? booked.tracking.split(', ') : [];
    args = { delivery: withShippedAddress(merge(details), details[0].deliveryNumber), first: details[0], carrier: profile ? profile.group : '', packages: (booked && booked.packages) || tracking.length || 1, trackingNumbers: tracking, trackingUrl: (booked && booked.trackingUrl) || '' };
  } else {
    const ex = mail.example({ partial: Boolean(b.partial), parcels: b.parcels === 2 ? 2 : 1 });
    args = { ...ex, first: null };
  }
  const result = await sendTrackingMail({ ...args, forceTest: true });
  if (!result.ok) return res.status(502).json({ error: result.error || result.skipped });
  res.json({ ok: true, to: result.to, real: result.real, messageId: result.messageId });
}));

app.get('/api/mail-template', requireStation, (req, res) => {
  res.json({ template: mail.load(), defaults: mail.DEFAULTS, limits: mail.LIMITS, placeholders: mail.PLACEHOLDERS, ...mailInfo() });
});

app.post('/api/mail-template', requireStation, (req, res) => {
  try {
    res.json({ ok: true, template: mail.save(req.body || {}) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Voorbeeld van de mail met het sjabloon uit het formulier (nog niet opgeslagen) of het bewaarde sjabloon.
// Met een levernummer: de echte levering uit Exact en de laatste boeking uit het verzendlog.
app.post('/api/mail-preview', requireStation, wrap(async (req, res) => {
  const b = req.body || {};
  let template;
  try {
    template = b.template ? mail.clean(b.template) : mail.load();
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  let data = mail.example({ partial: Boolean(b.partial), parcels: b.parcels === 2 ? 2 : 1 });
  let to = 'mark.jansen@voorbeeld.nl';
  let pdfUrl = `/api/mail-preview/pakbon.pdf?partial=${b.partial ? 1 : 0}&parcels=${b.parcels === 2 ? 2 : 1}`;
  if (b.deliveryNumber) {
    const found = await exact.findDeliveries(b.deliveryNumber);
    const head = found.find((d) => String(d.deliveryNumber) === String(b.deliveryNumber).replace(/\D/g, ''));
    if (!head) return res.status(404).json({ error: `Levering ${String(b.deliveryNumber).slice(0, 20)} is niet gevonden in Exact.` });
    const delivery = withShippedAddress(await exact.deliveryDetail(head), head.deliveryNumber);
    const booked = store.bookedBefore(delivery.deliveryNumber, scope);
    const profile = cfg.profiles.find((p) => p.code === (booked && booked.profile));
    const real = (t) => (t && !noCarrier(t) ? t.split(', ') : null);
    const tracking = real(booked && booked.tracking) || real(delivery.trackingNumber) || [];
    data = {
      delivery,
      carrier: profile ? profile.group : '',
      packages: (booked && booked.packages) || tracking.length || 1,
      trackingNumbers: tracking,
      trackingUrl: (booked && booked.trackingUrl) || '',
    };
    to = (await exact.mailAddress(delivery)).email || '';
    pdfUrl = `/pakbon/${encodeURIComponent(delivery.deliveryNumber)}.pdf`;
  }
  const out = mail.render(template, { ...data, sender: cfg.sender, replyTo: cfg.mail.replyTo });
  const attachment = out.attachPakbon ? { name: `Pakbon ${data.delivery.deliveryNumber}.pdf`, url: pdfUrl } : null;
  res.json({ subject: out.subject, html: out.html, text: out.text, to, attachment, ...mailInfo() });
}));

// De pakbon als pdf: de bijlage bij de mail. Eerst het voorbeeld, daarna die van een echte levering.
const sendPdf = (res, name, pdf) => res.type('pdf').set('Content-Disposition', `inline; filename="${name}"`).send(pdf);

app.get('/api/mail-preview/pakbon.pdf', requireStation, wrap(async (req, res) => {
  const data = mail.example({ partial: req.query.partial === '1', parcels: req.query.parcels === '2' ? 2 : 1 });
  sendPdf(res, `Pakbon ${data.delivery.deliveryNumber}.pdf`, await pakbonPdf.build(data.delivery, cfg.sender, { trackingNumbers: data.trackingNumbers }));
}));

app.get('/pakbon/:number(\\d+).pdf', requireStation, wrap(async (req, res) => {
  // Net als de geprinte pakbon: hoort de levering bij een bundel, dan staat alles op één pdf.
  const number = req.params.number;
  let details;
  try {
    details = await loadDeliveries(groupOf(number).slice(0, MAX_BUNDLE));
  } catch (err) {
    if (!(err instanceof BundleError)) throw err;
    try { details = await loadDeliveries([number]); } catch (err2) { return res.status(404).send('Levering niet gevonden.'); }
  }
  const delivery = withShippedAddress(merge(details), number);
  const booked = store.bookedBefore(number, scope);
  const trackingNumbers = booked && booked.tracking && !noCarrier(booked.tracking) ? booked.tracking.split(', ') : [];
  sendPdf(res, `Pakbon ${details.map((d) => d.deliveryNumber).join('+')}.pdf`, await pakbonPdf.build(delivery, cfg.sender, { trackingNumbers }));
}));

// ---------- pakbon ----------
app.get('/pakbon/:number', requireStation, wrap(async (req, res) => {
  // Hoort deze levering volgens het verzendlog bij een bundel, dan komt alles op één pakbon.
  const [number] = numbersOf([req.params.number]);
  if (!number) return res.status(404).send('Levering niet gevonden.');
  const numbers = groupOf(number);
  let details;
  try {
    details = await loadDeliveries(numbers.slice(0, MAX_BUNDLE));
  } catch (err) {
    if (!(err instanceof BundleError)) throw err;
    // Bundel niet meer compleet op te halen: dan in elk geval de pakbon van deze levering.
    try { details = await loadDeliveries([number]); } catch (err2) { return res.status(404).send('Levering niet gevonden.'); }
  }
  res.type('html').send(pakbon.render(withShippedAddress(merge(details), number), cfg.sender));
}));

// ---------- volgpagina voor kantoor (knop "Track & trace" op de verkooporder in Exact) ----------
// Open zonder aanmelden: kantoor heeft geen pakstationcode. Daarom geen klantgegevens op de pagina,
// alleen doorsturen naar de vervoerders zelf, en een rem per adres.
const track = require('./lib/track');
const trackAllowed = track.limiter();
app.get('/tt', (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' });
  if (!trackAllowed(req.ip)) return res.status(429).type('html').send(track.page('', [], { message: 'Te veel aanvragen achter elkaar. Probeer het over een minuut opnieuw.' }));
  const order = String(req.query.order || '').trim();
  if (!/^\d{1,9}$/.test(order)) return res.status(400).type('html').send(track.page('', [], { message: 'Open deze pagina met de knop Track & trace op een verkooporder in Exact.' }));
  const list = track.shipments(store.readLog(), order, cfg.profiles, scope);
  const url = track.direct(list);
  if (url) return res.redirect(302, url);
  res.type('html').send(track.page(order, list));
});

// Voor pagina's die je in de adresbalk opent: wie niet is aangemeld gaat naar het aanmeldscherm.
function requireStationPage(req, res, next) {
  if (!currentStation(req)) return res.redirect('/');
  return requireStation(req, res, next);
}

// ---------- Exact eenmalig koppelen ----------
if (!cfg.mock) {
  const realExact = require('./lib/exact');
  app.get('/exact/koppelen', requireStationPage, (req, res) => res.redirect(realExact.authorizeUrl()));
  app.get('/exact/callback', requireStationPage, wrap(async (req, res) => {
    if (!req.query.code) return res.status(400).send('Geen code ontvangen van Exact.');
    await realExact.exchangeCode(String(req.query.code));
    res.redirect('/');
  }));
}

// ---------- tijdelijk: proef met een eigen pickscherm ----------
// Stuurt een aanroep door naar de API van Exact, alleen voor de demo-administratie (staat vast in
// lib/exact.js). Weghalen zodra de proef klaar is.
app.post('/api/_lab', requireStation, wrap(async (req, res) => {
  const { method = 'GET', path: p = '', body } = req.body || {};
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method)) return res.status(400).json({ error: 'Onbekende methode.' });
  if (typeof p !== 'string' || !/^[a-z]+\/[A-Za-z]/.test(p) || p.includes('..') || p.includes('//')) return res.status(400).json({ error: 'Ongeldig pad.' });
  res.json(await exact.lab(method, p, body));
}));

app.use(express.static(path.join(__dirname, 'public')));

app.listen(cfg.port, () => {
  console.log(`Verzendterminal draait op poort ${cfg.port}${cfg.mock ? ' (testmodus, geen echte koppelingen)' : ''}`);
});
