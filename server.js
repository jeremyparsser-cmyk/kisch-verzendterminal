const express = require('express');
const crypto = require('crypto');
const path = require('path');
const cfg = require('./lib/config');
const store = require('./lib/store');
const mock = require('./lib/mock');

const exact = cfg.mock ? mock.exact : require('./lib/exact');
const nshift = cfg.mock ? mock.nshift : require('./lib/nshift');
const { buildShipment } = require('./lib/nshift');
const accounts = require('./lib/accounts');
const pakbon = require('./lib/pakbon');
const mail = require('./lib/mail');
const pakbonPdf = require('./lib/pakbon-pdf');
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
  const senderComplete = Boolean(cfg.sender.houseNo && cfg.sender.zipCode);
  res.json({
    mock: cfg.mock,
    environment,
    loginNeeded,
    station: st ? { id: st.id, name: st.name } : null,
    stations: cfg.stations.map((s) => ({ id: s.id, name: s.name })),
    profiles: cfg.profiles.map(({ code, group, label, countries, carrier }) => ({ code, group, label, countries, carrier: Boolean(carrier) })),
    defaultProfile: cfg.defaultProfile,
    packageTypes: cfg.packageTypes.map(({ code, label, kind }) => ({ code, label, kind })),
    carrierRule: cfg.carrierRule,
    exactConnected: exact.isConnected(),
    dryRun: !cfg.mock && !cfg.exact.writeback,
    senderComplete: cfg.mock || senderComplete,
    shippedToday: store.todayLog().filter((e) => e.ok).length,
  });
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
    console.error(err);
    res.status(500).json({ error: err.message, source: err.name });
  });

app.get('/api/open', requireStation, wrap(async (req, res) => {
  res.json(await exact.openDeliveries());
}));

app.get('/api/find', requireStation, wrap(async (req, res) => {
  // Een getypt of gescand nummer kan een ordernummer of een levernummer zijn, en die reeksen
  // kunnen elkaar overlappen. De inpakker denkt in ordernummers: staat er voor dat ordernummer
  // een levering klaar die nog niet verzonden is, dan gaat die voor.
  const q = req.query.q;
  let found;
  if (req.query.type === 'order') found = await exact.findDeliveries(q, { orderOnly: true });
  else if (req.query.type === 'delivery') found = await exact.findDeliveries(q, { deliveryOnly: true });
  else {
    const [byDelivery, byOrder] = await Promise.all([
      exact.findDeliveries(q, { deliveryOnly: true }),
      exact.findDeliveries(q, { orderOnly: true }),
    ]);
    const first = byOrder.some((d) => !d.trackingNumber) ? byOrder : byDelivery;
    const rest = first === byOrder ? byDelivery : byOrder;
    found = [...first, ...rest.filter((d) => !first.some((x) => x.id === d.id))];
  }
  if (!found.length) return res.status(404).json({ error: `Geen levering gevonden voor "${req.query.q}".` });
  // Bij meerdere leveringen op één order: neem de nieuwste die nog niet verzonden is.
  const target = found.find((d) => !d.trackingNumber) || found[0];
  const detail = await exact.deliveryDetail(target);
  const before = store.bookedBefore(target.deliveryNumber, scope);
  res.json({
    delivery: detail,
    // Staat de boeking wel in het eigen log maar niet in Exact (droogloop, of terugschrijven
    // mislukt), dan weet het scherm het hierdoor toch.
    bookedBefore: before ? { at: before.at, text: alreadyText(before) } : null,
    suggestedProfile: suggestProfile(detail),
    others: found.filter((d) => d.id !== target.id).map((d) => d.deliveryNumber),
  });
}));

// Staat er in Exact een leveringswijze die gelijk is aan een profielcode, dan gaat
// die voor. Anders kiest het scherm op basis van de huisregel (aantal en soort colli).
function suggestProfile(delivery) {
  const method = String(delivery.shippingMethodCode || '').trim();
  const mapped = cfg.shippingMethodMap[method.toUpperCase()];
  const byCode = cfg.profiles.find((p) => p.code === method || p.code === mapped);
  return byCode ? { code: byCode.code } : null;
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
  const key = String((req.body || {}).deliveryNumber ?? '');
  if (inFlight.has(key)) return res.status(409).json({ error: 'Deze levering wordt op dit moment al geboekt. Wacht even en kijk dan opnieuw.' });
  inFlight.add(key);
  try {
    await ship(req, res);
  } finally {
    inFlight.delete(key);
  }
}));

async function ship(req, res) {
  const t0 = Date.now();
  const steps = [];
  const step = (text) => steps.push({ text, ms: Date.now() - t0 });
  const b = req.body || {};

  const found = await exact.findDeliveries(b.deliveryNumber);
  const head = found.find((d) => String(d.deliveryNumber) === String(b.deliveryNumber));
  if (!head) return res.status(404).json({ error: 'Deze levering bestaat niet meer in Exact.' });
  if (head.trackingNumber && !b.force) {
    return res.status(409).json({ error: `Deze levering is al verzonden (${head.trackingNumber}).`, alreadyShipped: true });
  }
  // Exact weet niet altijd dat er geboekt is: in een droogloop wordt niets teruggeschreven,
  // en terugschrijven kan mislukken. Daarom ook het eigen verzendlog nakijken.
  const before = store.bookedBefore(head.deliveryNumber, scope);
  if (before && !b.force) return res.status(409).json({ error: alreadyText(before), alreadyShipped: true });
  const delivery = await exact.deliveryDetail(head);

  const profile = cfg.profiles.find((p) => p.code === b.profile);
  if (!profile) return res.status(400).json({ error: 'Kies een vervoerder.' });

  // Afhalen of eigen bezorging: niets boeken, alleen afmelden en de pakbon printen.
  if (!profile.carrier) {
    step((await writeBack(delivery.id, profile.mark)) ? `Afgemeld in Exact (${profile.done})` : DRY);
    log({ ok: true, station: req.station.name, deliveryNumber: delivery.deliveryNumber, salesOrderNumber: delivery.salesOrderNumber, profile: profile.code, tracking: profile.mark, customer: delivery.customerName });
    return res.json({ ok: true, pickup: true, doneLabel: profile.done, steps, deliveryNumber: delivery.deliveryNumber, customer: delivery.customerName });
  }

  // Pakketten controleren
  const packages = (Array.isArray(b.packages) ? b.packages : []).map((p) => {
    const type = cfg.packageTypes.find((t) => t.code === p.type) || cfg.packageTypes[0];
    return { ...type, weight: Number(String(p.weight).replace(',', '.')) };
  });
  if (!packages.length || packages.length > 30) return res.status(400).json({ error: 'Geef minimaal één doos op.' });
  if (packages.some((p) => !(p.weight > 0) || p.weight > 1000)) {
    return res.status(400).json({ error: 'Vul bij elke doos een gewicht in.', field: 'weight' });
  }

  // Adres: eventuele correctie van de inpakker geldt alleen voor deze zending.
  const receiver = { ...delivery.receiver };
  for (const k of ['name', 'street', 'houseNo', 'zipCode', 'city', 'country', 'contact', 'phone', 'email']) {
    if (b.receiver && typeof b.receiver[k] === 'string' && b.receiver[k].trim()) receiver[k] = b.receiver[k].trim().slice(0, 80);
  }
  const missing = ['name', 'street', 'zipCode', 'city', 'country'].filter((k) => !receiver[k]);
  if (missing.length) {
    return res.status(400).json({ error: 'Het afleveradres is niet compleet.', addressProblem: true, receiver });
  }
  if (!cfg.mock && !(cfg.sender.houseNo && cfg.sender.zipCode)) {
    return res.status(500).json({ error: 'Het afzenderadres is nog niet ingesteld (SENDER_HOUSENO en SENDER_ZIP).' });
  }

  const totalWeight = Number(packages.reduce((sum, p) => sum + p.weight, 0).toFixed(2));

  // nShift wil een unieke referentie; bij een nieuwe poging komt er een volgnummer achter.
  const earlier = store.attempts(delivery.deliveryNumber);
  const reference = `GL${delivery.deliveryNumber}${earlier ? `-${earlier + 1}` : ''}`;
  const shipment = buildShipment({ reference, profile, receiver, packages, instruction: (b.instruction || '').slice(0, 250) });

  let booked;
  try {
    booked = await nshift.book(req.station, shipment);
  } catch (err) {
    // Het volledige antwoord van nShift bewaren: daar staat de echte oorzaak in.
    const detail = err.detail ? (typeof err.detail === 'string' ? err.detail : JSON.stringify(err.detail)).slice(0, 4000) : '';
    log({ ok: false, station: req.station.name, deliveryNumber: delivery.deliveryNumber, salesOrderNumber: delivery.salesOrderNumber, reference, profile: profile.code, customer: delivery.customerName, error: err.message, detail });
    return res.status(422).json({
      error: err.message,
      source: 'nshift',
      detail,
      addressProblem: /adres|address|postcode|zip|postal|city|plaats|street|straat/i.test(err.message),
      receiver,
      reference,
    });
  }
  step('Zending geboekt bij nShift');
  if (booked.printed) step(`${packages.length} ${packages.length === 1 ? 'label' : 'labels'} naar de labelprinter gestuurd`);

  const tracking = booked.trackingNumbers.join(', ');
  if (!tracking) store.writeJson(`antwoord-${reference}.json`, booked.raw);

  // Trackingnummer terugschrijven. Lukt dat niet, dan is de zending wel geboekt:
  // dat melden we duidelijk, zodat het nummer niet verloren gaat.
  let exactWarning = '';
  try {
    step((await writeBack(delivery.id, tracking || reference)) ? 'Trackingnummer teruggeschreven naar Exact' : DRY);
  } catch (err) {
    try {
      await writeBack(delivery.id, booked.trackingNumbers[0] || reference);
      step('Trackingnummer teruggeschreven naar Exact');
    } catch (err2) {
      exactWarning = `Geboekt, maar het trackingnummer kon niet naar Exact: ${err2.message}`;
    }
  }

  log({
    ok: true, station: req.station.name, deliveryNumber: delivery.deliveryNumber, salesOrderNumber: delivery.salesOrderNumber,
    reference, profile: profile.code, tracking, trackingUrl: booked.trackingUrl || '', packages: packages.length,
    weight: totalWeight, customer: delivery.customerName, exactWarning,
  });

  res.json({
    ok: true, steps, reference, tracking, trackingUrl: booked.trackingUrl,
    noTrackingInResponse: !tracking, exactWarning,
    deliveryNumber: delivery.deliveryNumber, salesOrderNumber: delivery.salesOrderNumber,
    customer: delivery.customerName, carrier: profile.group, service: profile.label,
    packages: packages.length, weight: totalWeight,
    shippedToday: store.todayLog().filter((e) => e.ok).length,
  });
}

app.post('/api/reprint', requireStation, wrap(async (req, res) => {
  await nshift.reprint(req.station, String(req.body.reference || ''));
  res.json({ ok: true });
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
    .filter((e) => !q || [e.deliveryNumber, e.salesOrderNumber, e.reference, e.tracking, e.customer].some((v) => String(v ?? '').toLowerCase().includes(q)))
    .reverse();
  res.json({
    total: rows.length,
    rows: rows.slice(0, 100).map((e) => ({
      at: e.at, ok: Boolean(e.ok), station: e.station || '', deliveryNumber: e.deliveryNumber, salesOrderNumber: e.salesOrderNumber || null,
      reference: e.reference || '', service: label(e.profile), pickup: Boolean(noCarrier(e.tracking)), tracking: e.tracking || '',
      trackingUrl: /^https:\/\//.test(e.trackingUrl || '') ? e.trackingUrl : '',
      packages: e.packages || null, weight: e.weight || null, customer: e.customer || '', error: e.ok ? '' : e.error || '',
      // Herdrukken kan alleen voor boekingen in de administratie en nShift-omgeving van nu.
      current: e.division !== undefined && String(e.division) === String(scope.division) && e.env === scope.env,
    })),
  });
});

// ---------- TIJDELIJK: onderzoek in de demo ----------
// "Definitief maken" in de Exact-app zet een order op gepickt, maar maakt geen goederenlevering.
// Proef: kan de terminal die levering zelf maken, en neemt Exact dan de gepickte aantallen en
// locaties over? Deze twee adressen werken alleen in de demo-administratie.
const DEMO_ONLY = () => environment !== 'productie' && String(cfg.exact.division) === '2045914';

app.get('/api/_exact', requireStation, wrap(async (req, res) => {
  if (!DEMO_ONLY()) return res.status(404).end();
  const p = String(req.query.p || '');
  if (!/^(salesorder|inventory|logistics)\/[A-Za-z]+$/.test(p)) return res.status(400).json({ error: 'Onbekend pad.' });
  const qs = new URLSearchParams();
  for (const [short, name] of [['f', '$filter'], ['s', '$select'], ['t', '$top'], ['o', '$orderby']]) {
    if (req.query[short]) qs.set(name, String(req.query[short]).slice(0, 400));
  }
  res.json(await exact.raw(`${p}?${qs}`));
}));

app.post('/api/_deliver', requireStation, wrap(async (req, res) => {
  if (!DEMO_ONLY()) return res.status(404).end();
  const b = req.body || {};
  const found = await exact.salesOrder(b.orderNumber);
  if (!found) return res.status(404).json({ error: 'Order niet gevonden.' });
  const lines = found.lines
    .map((l) => ({ SalesOrderLineID: l.ID, QuantityDelivered: Number(l.Quantity) - Number(l.QuantityDelivered || 0) }))
    .filter((l) => l.QuantityDelivered > 0);
  if (!lines.length) return res.status(409).json({ error: 'Er staat niets meer open op deze order.' });
  if (b.dryRun) return res.json({ dryRun: true, lines });
  try {
    const created = await exact.createDelivery(lines, { description: found.order.Description });
    console.log(`Proef: levering ${created.DeliveryNumber} aangemaakt voor order ${found.order.OrderNumber} door ${req.station.name}`);
    res.json({ ok: true, deliveryNumber: created.DeliveryNumber, entryId: created.EntryID });
  } catch (err) {
    res.status(422).json({ error: err.message, detail: String(err.detail || '').slice(0, 1500) });
  }
}));

// ---------- track & trace-mail: sjabloon en voorbeeld ----------
// Er wordt hier niets verstuurd. Deze adressen bewaren het sjabloon en maken een voorbeeld.
const mailInfo = () => ({
  from: `${cfg.sender.name} <${cfg.mail.from}>`,
  replyTo: cfg.mail.replyTo,
  // Alleen in productie gaat de mail naar de klant.
  testTo: environment === 'productie' ? '' : cfg.mail.testTo,
  environment,
  sending: false,
});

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
    const delivery = await exact.deliveryDetail(head);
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
    to = delivery.receiver.email || '';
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
  const found = await exact.findDeliveries(req.params.number);
  const head = found.find((d) => String(d.deliveryNumber) === String(req.params.number));
  if (!head) return res.status(404).send('Levering niet gevonden.');
  const delivery = await exact.deliveryDetail(head);
  const booked = store.bookedBefore(delivery.deliveryNumber, scope);
  const trackingNumbers = booked && booked.tracking && !noCarrier(booked.tracking) ? booked.tracking.split(', ') : [];
  sendPdf(res, `Pakbon ${delivery.deliveryNumber}.pdf`, await pakbonPdf.build(delivery, cfg.sender, { trackingNumbers }));
}));

// ---------- pakbon ----------
app.get('/pakbon/:number', requireStation, wrap(async (req, res) => {
  const found = await exact.findDeliveries(req.params.number);
  const head = found.find((d) => String(d.deliveryNumber) === String(req.params.number));
  if (!head) return res.status(404).send('Levering niet gevonden.');
  res.type('html').send(pakbon.render(await exact.deliveryDetail(head), cfg.sender));
}));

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

app.use(express.static(path.join(__dirname, 'public')));

app.listen(cfg.port, () => {
  console.log(`Verzendterminal draait op poort ${cfg.port}${cfg.mock ? ' (testmodus, geen echte koppelingen)' : ''}`);
});
