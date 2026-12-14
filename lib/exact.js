// Exact Online: goederenleveringen lezen en het trackingnummer terugschrijven.
// Endpoints volgens de REST-referentie: salesorder/GoodsDeliveries (GET, PUT),
// salesorder/GoodsDeliveryLines (GET) en crm/Addresses (GET).
const cfg = require('./config');
const store = require('./store');
const { splitStreet, formatZip } = require('./address');
const { upcoming } = require('./dates');

const TOKEN_FILE = 'exact-token.json';
let refreshing = null;

class ExactError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = 'ExactError';
    this.detail = detail;
  }
}

function isConnected() {
  return Boolean(store.readJson(TOKEN_FILE, null)?.refresh_token);
}

function authorizeUrl() {
  const q = new URLSearchParams({
    client_id: cfg.exact.clientId,
    redirect_uri: cfg.exact.redirectUri,
    response_type: 'code',
    force_login: '0',
  });
  return `${cfg.exact.baseUrl}/api/oauth2/auth?${q}`;
}

async function tokenRequest(params) {
  const res = await fetch(`${cfg.exact.baseUrl}/api/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cfg.exact.clientId, client_secret: cfg.exact.clientSecret, ...params }),
  });
  const text = await res.text();
  if (!res.ok) throw new ExactError(`Exact weigert de aanmelding (${res.status}). Koppel Exact opnieuw.`, text);
  const t = JSON.parse(text);
  const saved = {
    access_token: t.access_token,
    refresh_token: t.refresh_token,
    // Een access token is 10 minuten geldig.
    expires_at: Date.now() + (Number(t.expires_in) || 600) * 1000,
  };
  store.writeJson(TOKEN_FILE, saved);
  return saved;
}

function exchangeCode(code) {
  return tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: cfg.exact.redirectUri });
}

// Exact geeft bij elke verversing een nieuw refresh token uit en staat verversen
// pas toe vlak voor het verlopen. Daarom één verversing tegelijk, en altijd opslaan.
async function accessToken() {
  const t = store.readJson(TOKEN_FILE, null);
  if (!t?.refresh_token) throw new ExactError('Exact is nog niet gekoppeld. Open /exact/koppelen.');
  if (t.expires_at - Date.now() > 30 * 1000) return t.access_token;
  if (!refreshing) {
    refreshing = tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token }).finally(() => {
      refreshing = null;
    });
  }
  return (await refreshing).access_token;
}

// ---------- limieten van Exact ----------
// Exact telt de aanvragen per app per administratie: een aantal per minuut en een aantal per dag.
// Is een van beide op, dan weigert Exact met 429 en is de aanvraag niet uitgevoerd. Bij elke
// aanvraag staat in het antwoord hoeveel er nog over is; dat houden we hier bij.
const usage = { minuteLeft: null, minuteReset: 0, dayLimit: null, dayLeft: null, dayReset: 0, calls: 0, refused: 0, since: new Date().toISOString(), warnedAt: null };
const WARN_AT = [1000, 500, 200, 50];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const num = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
// Een tijdstip van Exact, in milliseconden; staat het er in seconden, dan omrekenen.
const stamp = (v) => { const n = num(v) || 0; return n && n < 1e12 ? n * 1000 : n; };

function noteLimits(res) {
  const h = (name) => num(res.headers.get(name));
  usage.calls += 1;
  const minuteLeft = h('X-RateLimit-Minutely-Remaining');
  if (minuteLeft !== null) { usage.minuteLeft = minuteLeft; usage.minuteReset = stamp(res.headers.get('X-RateLimit-Minutely-Reset')); }
  const dayLeft = h('X-RateLimit-Remaining');
  if (dayLeft !== null) {
    usage.dayLeft = dayLeft;
    usage.dayLimit = h('X-RateLimit-Limit') ?? usage.dayLimit;
    usage.dayReset = stamp(res.headers.get('X-RateLimit-Reset'));
    // Eén melding per grens per dag, zodat het in het logboek van Railway terug te vinden is.
    const mark = WARN_AT.filter((n) => dayLeft <= n).pop();
    const key = mark ? `${usage.dayReset}:${mark}` : null;
    if (key && usage.warnedAt !== key) {
      usage.warnedAt = key;
      console.warn(`Exact-limiet: vandaag nog ${dayLeft} van ${usage.dayLimit ?? '?'} aanvragen over.`);
    }
  }
}

// Zit de minuut bijna vol, dan wachten het overzicht en de afhaallijst even: wat er nog over is,
// is voor zoeken, boeken en de pakbon. Is de dag bijna op, dan verversen ze veel minder vaak.
const MINUTE_RESERVE = 15;
const DAY_LOW = 400;
const minuteTight = () => usage.minuteLeft !== null && usage.minuteLeft < MINUTE_RESERVE && Date.now() < usage.minuteReset;
const dayLow = () => usage.dayLeft !== null && usage.dayLeft < DAY_LOW && Date.now() < usage.dayReset;

function usageInfo() {
  return {
    calls: usage.calls, refused: usage.refused, since: usage.since,
    minuteLeft: usage.minuteLeft, dayLeft: usage.dayLeft, dayLimit: usage.dayLimit,
    dayReset: usage.dayReset ? new Date(usage.dayReset).toISOString() : null,
  };
}

// Eén aanvraag naar Exact. Weigert Exact omdat de minuut vol is, dan wachten tot de minuut om is
// en opnieuw proberen (hooguit twee keer, samen hooguit 40 seconden). Een geweigerde aanvraag is
// niet uitgevoerd, dus opnieuw proberen kan ook bij schrijven geen kwaad. Is de dag op, dan heeft
// wachten geen zin en volgt een duidelijke melding.
const RETRY_MAX_WAIT = 20000;
async function request(url, options) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, options);
    noteLimits(res);
    if (res.status !== 429) return res;
    usage.refused += 1;
    const minutely = res.headers.get('X-RateLimit-Minutely-Remaining') !== null;
    if (!minutely && num(res.headers.get('X-RateLimit-Remaining')) === 0) {
      const at = usage.dayReset ? new Date(usage.dayReset).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' }) : '';
      throw new ExactError(`Exact: het aantal aanvragen voor vandaag is op${at ? `; vanaf ${at} uur kan het weer` : ''}. Meld dit aan Jeremy.`, await res.text());
    }
    if (attempt >= 2) return res;
    await res.text().catch(() => {}); // antwoord afronden, zodat de verbinding vrijkomt
    const wait = usage.minuteReset > Date.now() ? usage.minuteReset - Date.now() + 300 : 5000;
    console.warn(`Exact weigert even (te veel aanvragen in een minuut); nieuwe poging over ${Math.round(Math.min(wait, RETRY_MAX_WAIT) / 1000)} s.`);
    await sleep(Math.min(wait, RETRY_MAX_WAIT));
  }
}

async function api(method, path, body) {
  const token = await accessToken();
  const res = await request(`${cfg.exact.baseUrl}/api/v1/${cfg.exact.division}/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 429) throw new ExactError('Exact is even te druk bevraagd. Probeer het over een halve minuut opnieuw.', text);
    let msg = text.slice(0, 300);
    try {
      msg = JSON.parse(text).error?.message?.value || msg;
    } catch {
      /* geen JSON */
    }
    throw new ExactError(`Exact: ${msg || res.status}`, text);
  }
  if (!text) return null;
  const json = JSON.parse(text);
  return json.d?.results ?? json.d ?? json;
}

// Tijdelijk, voor de proef met een eigen pickscherm: een aanroep naar de DEMO-administratie.
// De administratie staat hier vast, zodat dit adres de echte administratie nooit kan raken.
const LAB_DIVISION = '2045914';
async function lab(method, path, body) {
  const token = await accessToken();
  const res = await fetch(`${cfg.exact.baseUrl}/api/v1/${LAB_DIVISION}/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* geen JSON */ }
  return { status: res.status, data: json ? json.d?.results ?? json.d ?? json : null, text: json ? '' : text.slice(0, 500) };
}

const HEADER =
  'EntryID,DeliveryNumber,DeliveryDate,DeliveryAccountCode,DeliveryAccountName,DeliveryAddress,' +
  'DeliveryContactPersonFullName,Description,Remarks,ShippingMethodCode,ShippingMethodDescription,' +
  'TrackingNumber,WarehouseCode,CreatorFullName,Created';

// "/Date(1795392000000)/" -> ISO-datum
function odataDate(v) {
  const m = /Date\((\d+)\)/.exec(v || '');
  return m ? new Date(Number(m[1])).toISOString() : null;
}

function header(d) {
  return {
    id: d.EntryID,
    deliveryNumber: d.DeliveryNumber,
    deliveryDate: odataDate(d.DeliveryDate),
    created: odataDate(d.Created),
    pickedBy: d.CreatorFullName || '',
    customerCode: (d.DeliveryAccountCode || '').trim(),
    customerName: d.DeliveryAccountName || '',
    contact: d.DeliveryContactPersonFullName || '',
    description: d.Description || '',
    remarks: d.Remarks || '',
    shippingMethodCode: (d.ShippingMethodCode || '').trim(),
    shippingMethod: d.ShippingMethodDescription || '',
    handover: cfg.handover(d.ShippingMethodCode),
    trackingNumber: d.TrackingNumber || '',
    addressId: d.DeliveryAddress,
    // Van vóór de overstap: door BizBloqs verzonden, ook als er in Exact geen trackingnummer staat.
    legacy: Boolean(cfg.exact.firstDelivery) && Number(d.DeliveryNumber) < cfg.exact.firstDelivery,
  };
}

// Alle pagina's van een lijst ophalen. Exact geeft er 60 per keer en een verwijzing naar de volgende.
async function apiAll(path, maxPages = 5) {
  const token = await accessToken();
  let url = `${cfg.exact.baseUrl}/api/v1/${cfg.exact.division}/${path}`;
  const out = [];
  for (let page = 0; url && page < maxPages; page++) {
    const res = await request(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    const text = await res.text();
    if (res.status === 429) throw new ExactError('Exact is even te druk bevraagd. Probeer het over een halve minuut opnieuw.', text);
    if (!res.ok) throw new ExactError(`Exact: ${text.slice(0, 200) || res.status}`, text);
    const d = JSON.parse(text).d || {};
    out.push(...(d.results || []));
    url = d.__next || '';
  }
  return out;
}

// Leveringen van de laatste dagen zonder trackingnummer: gepickt, nog niet verzonden.
// Nieuwste eerst, met per levering het ordernummer en het aantal regels, voor het overzicht.
// Onthouden, zodat twee pakstations die elk om de 20 seconden verversen Exact niet overvragen:
// samen kost het overzicht zo ongeveer anderhalve aanvraag per minuut. Na een boeking en met de
// knop Verversen komt er direct een verse lijst (die knop hooguit eens per 5 seconden).
const OPEN_TTL = 25000;
const OPEN_TTL_FORCED = 5000;
const OPEN_TTL_DAY_LOW = 120000;
const OPEN_MAX = 40;
let openCache = { at: 0, rows: null };
// De regels van een levering veranderen niet meer: per levering één keer ophalen is genoeg.
const lineInfo = new Map();

async function openDeliveries({ force = false } = {}) {
  if (openCache.rows) {
    const age = Date.now() - openCache.at;
    const ttl = dayLow() ? OPEN_TTL_DAY_LOW : force ? OPEN_TTL_FORCED : OPEN_TTL;
    if (age < ttl || (minuteTight() && !force)) return openCache.rows;
  }
  const since = new Date(Date.now() - cfg.exact.openDays * 86400000).toISOString().slice(0, 10);
  const all = await api(
    'GET',
    `salesorder/GoodsDeliveries?$filter=DeliveryDate ge datetime'${since}'${cfg.exact.firstDelivery ? ` and DeliveryNumber ge ${cfg.exact.firstDelivery}` : ''}&$select=${HEADER}&$orderby=DeliveryNumber desc&$top=60`
  );
  const rows = all.map(header).filter((d) => !d.trackingNumber).slice(0, OPEN_MAX);

  // Regels erbij voor ordernummer, aantal regels en of alles geleverd is. Lukt dat niet,
  // dan toont het overzicht de leveringen zonder die kolommen; openen werkt gewoon.
  // Alleen voor leveringen die we nog niet kennen; wat niet meer open staat, vergeten we.
  const openIds = new Set(rows.map((d) => d.id));
  for (const id of lineInfo.keys()) if (!openIds.has(id)) lineInfo.delete(id);
  const unknown = rows.filter((d) => !lineInfo.has(d.id));
  try {
    for (let i = 0; i < unknown.length; i += 12) {
      const batch = unknown.slice(i, i + 12);
      const filter = batch.map((d) => `EntryID eq guid'${d.id}'`).join(' or ');
      const lines = await apiAll(`salesorder/GoodsDeliveryLines?$filter=${encodeURIComponent(filter)}&$select=EntryID,SalesOrderNumber,QuantityDelivered,QuantityOrdered`);
      const found = new Map();
      for (const l of lines) {
        const x = found.get(l.EntryID) || { orders: new Set(), lines: 0, units: 0, partial: false };
        if (l.SalesOrderNumber) x.orders.add(l.SalesOrderNumber);
        x.lines += 1;
        x.units += Number(l.QuantityDelivered) || 0;
        if (Number(l.QuantityDelivered) < Number(l.QuantityOrdered)) x.partial = true;
        found.set(l.EntryID, x);
      }
      // Pas onthouden als de hele groep binnen is: een levering zonder regels in het antwoord
      // vragen we de volgende keer opnieuw.
      for (const [id, x] of found) lineInfo.set(id, x);
    }
  } catch (err) {
    console.warn('Overzicht: regels ophalen mislukt:', err.message);
  }
  const result = rows.map((d) => {
    const x = lineInfo.get(d.id);
    return {
      deliveryNumber: d.deliveryNumber,
      salesOrderNumbers: x ? [...x.orders] : [],
      customerCode: d.customerCode,
      customerName: d.customerName,
      description: d.description,
      created: d.created,
      pickedBy: d.pickedBy,
      lineCount: x ? x.lines : null,
      units: x ? x.units : null,
      partial: x ? x.partial : false,
      shippingMethod: d.shippingMethod,
      // Afhalen of eigen bezorging: de inpakker hoeft dan niet voor een vervoerder in te pakken.
      handover: cfg.handover(d.shippingMethodCode),
    };
  });
  openCache = { at: Date.now(), rows: result };
  return result;
}

// Zoek op levernummer; vind je niets, dan op verkoopordernummer.
async function findDeliveries(number, { orderOnly = false, deliveryOnly = false } = {}) {
  const n = Number(String(number).replace(/\D/g, ''));
  if (!n) return [];
  let rows = orderOnly ? [] : await api('GET', `salesorder/GoodsDeliveries?$filter=DeliveryNumber eq ${n}&$select=${HEADER}`);
  if (!rows.length && !deliveryOnly) {
    const lines = await api('GET', `salesorder/GoodsDeliveryLines?$filter=SalesOrderNumber eq ${n}&$select=EntryID&$top=60`);
    const ids = [...new Set(lines.map((l) => l.EntryID))].slice(0, 10);
    rows = [];
    for (const id of ids) {
      rows.push(...(await api('GET', `salesorder/GoodsDeliveries?$filter=EntryID eq guid'${id}'&$select=${HEADER}`)));
    }
  }
  return rows.map(header).sort((a, b) => b.deliveryNumber - a.deliveryNumber);
}

// Wie heeft besteld, en onder welke referentie van de klant? Dat staat op de verkooporder, niet op
// de levering. Tien minuten onthouden: het verandert zelden en het scheelt een aanroep per pakbon.
// Lukt opvragen niet, dan gaat de levering gewoon door zonder deze gegevens.
const orderCache = new Map();
async function orderInfo(number) {
  if (!number) return null;
  const hit = orderCache.get(number);
  if (hit && Date.now() - hit.at < 600000) return hit.value;
  let value = null;
  // De opmerking en "Besteld door" zijn er later bij gekomen. Weigert Exact die velden, dan
  // vragen we de order op zoals voorheen: de pakbon mag er niet onder lijden.
  const base = 'OrderNumber,OrderedByName,OrderedByContactPersonFullName,YourRef';
  const get = (fields) => api('GET', `salesorder/SalesOrders?$filter=OrderNumber eq ${Number(number)}&$select=${fields}&$top=1`);
  try {
    let rows;
    try {
      rows = await get(`${base},OrderedBy,OrderedByContactPerson,Remarks`);
    } catch (err) {
      console.error(`Verkooporder ${number}: uitgebreide velden geweigerd (${err.message}), zonder opgevraagd.`);
      rows = await get(base);
    }
    const o = rows[0];
    if (o) {
      value = {
        orderedBy: o.OrderedByName || '', orderedByContact: o.OrderedByContactPersonFullName || '', yourRef: o.YourRef || '',
        orderedById: o.OrderedBy || '', orderedByContactId: o.OrderedByContactPerson || '', remarks: o.Remarks || '',
      };
    }
  } catch (err) {
    console.error(`Verkooporder ${number} niet op te vragen: ${err.message}`);
    return null;
  }
  orderCache.set(number, { at: Date.now(), value });
  if (orderCache.size > 500) orderCache.delete(orderCache.keys().next().value);
  return value;
}

// Wat van de order nog niet geleverd is, na deze levering. Pickt de picker een regel niet (aantal 0),
// dan staat die regel niet in de goederenlevering; alleen op de order is te zien dat er nog iets openstaat.
// Niet onthouden: dit verandert met elke levering. Lukt opvragen niet, dan een lege lijst.
// "expected" is de leverdatum van de orderregel in Exact, alleen als die nog moet komen.
async function backorder(number) {
  if (!number) return [];
  try {
    const rows = await apiAll(`salesorder/SalesOrderLines?$filter=OrderNumber eq ${Number(number)}&$select=LineNumber,ItemCode,ItemDescription,Description,Quantity,QuantityDelivered,UnitCode,DeliveryDate`, 3);
    return rows
      .map((l) => ({ line: l.LineNumber || 0, itemCode: l.ItemCode || '', description: lineText(l.ItemDescription, l.Description), ordered: Number(l.Quantity) || 0, remaining: (Number(l.Quantity) || 0) - (Number(l.QuantityDelivered) || 0), unit: l.UnitCode || '', expected: upcoming(odataDate(l.DeliveryDate)), salesOrderNumber: Number(number) }))
      .filter((l) => l.itemCode && l.remaining > 0)
      .sort((x, y) => x.line - y.line);
  } catch (err) {
    console.error(`Openstaande regels order ${number}: ${err.message}`);
    return [];
  }
}

// Orders die afgehaald of zelf bezorgd worden en nog niet (helemaal) geleverd zijn. De app van Exact
// laat de picker de leveringswijze niet zien; met dit lijstje weet hij vooraf welke orders hij niet
// voor een vervoerder hoeft in te pakken. De verkooporder kent alleen de sleutel van de leveringswijze,
// daarom eerst de leveringswijzen zelf ophalen (een uur onthouden). Lukt iets niet: een lege lijst.
let methodCache = { at: 0, rows: [] };
let pickupCache = { at: 0, rows: [] };
async function pickupOrders() {
  // Twee minuten onthouden; zit de minuut of de dag bijna vol, dan blijft de oude lijst staan.
  const age = Date.now() - pickupCache.at;
  if (age < 120000 || (pickupCache.at && (minuteTight() || (dayLow() && age < 900000)))) return pickupCache.rows;
  try {
    if (Date.now() - methodCache.at > 3600000 || !methodCache.rows.length) {
      const methods = await api('GET', 'sales/ShippingMethods?$select=ID,Code,Description');
      methodCache = { at: Date.now(), rows: methods.map((m) => ({ id: m.ID, code: (m.Code || '').trim(), handover: cfg.handover(m.Code) })).filter((m) => m.handover) };
    }
    let rows = [];
    if (methodCache.rows.length) {
      const methodFilter = methodCache.rows.map((m) => `ShippingMethod eq guid'${m.id}'`).join(' or ');
      // Alleen orders van de laatste 60 dagen: oude orders die nooit zijn afgerond horen hier niet.
      const since = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10);
      const found = await apiAll(`salesorder/SalesOrders?$filter=(${methodFilter}) and (DeliveryStatus eq 12 or DeliveryStatus eq 20) and OrderDate ge datetime'${since}'&$select=OrderNumber,DeliverToName,OrderedByName,OrderDate,DeliveryStatus,ShippingMethod&$orderby=OrderNumber`, 3);
      rows = found.map((o) => ({
        orderNumber: o.OrderNumber,
        customerName: o.DeliverToName || o.OrderedByName || '',
        orderDate: odataDate(o.OrderDate),
        partlyDelivered: Number(o.DeliveryStatus) === 20,
        handover: (methodCache.rows.find((m) => m.id === o.ShippingMethod) || {}).handover || '',
      }));
    }
    pickupCache = { at: Date.now(), rows };
    return rows;
  } catch (err) {
    console.error(`Afhaalorders ophalen mislukt: ${err.message}`);
    pickupCache = { at: Date.now() - 90000, rows: pickupCache.rows }; // over een halve minuut opnieuw
    return pickupCache.rows;
  }
}

// Een nummer zonder levering kan wel een verkooporder zijn. Dat onderscheid telt op de werkvloer:
// is de order gepickt en komt er toch geen levering, dan is die in Exact niet aangemaakt (de Automation
// meldt dat nergens). De koppeling kent geen pickstatus, dus meer dan "de order bestaat en dit staat
// nog open" valt hier niet te zeggen. Lukt opvragen niet, dan null en blijft de gewone melding staan.
async function openOrder(number) {
  const n = Number(String(number).replace(/\D/g, ''));
  if (!n) return null;
  try {
    const rows = await api('GET', `salesorder/SalesOrders?$filter=OrderNumber eq ${n}&$select=OrderNumber,OrderedByName,DeliverToName,Status&$top=1`);
    const o = rows[0];
    if (!o) return null;
    return {
      orderNumber: o.OrderNumber,
      customerName: o.DeliverToName || o.OrderedByName || '',
      cancelled: Number(o.Status) === 45,
      lines: await backorder(n),
    };
  } catch (err) {
    console.error(`Verkooporder ${n} zonder levering: ${err.message}`);
    return null;
  }
}

// Het mailadres voor de track & trace-mail. Is "Besteld door" een andere relatie dan "Leveren aan",
// dan gaat de mail naar wie besteld heeft: eerst de contactpersoon van de order, anders de relatie.
// In alle andere gevallen, of als daar geen adres staat: de contactpersoon van de levering, anders de relatie.
// Alleen opgevraagd als er een mail uit moet, en zo gebouwd dat een fout hier nooit het boeken raakt:
// lukt het niet, dan is er geen adres en staat de reden in het logboek van de server.
async function mailAddress(d) {
  const clean = (s) => String(s || '').trim();
  const contactMail = async (id, source) => {
    if (!id) return null;
    try {
      const c = await api('GET', `crm/Contacts?$filter=ID eq guid'${id}'&$select=Email,FullName`);
      if (c[0] && clean(c[0].Email)) return { email: clean(c[0].Email), name: clean(c[0].FullName), source };
    } catch (err) {
      console.error(`Mailadres contactpersoon levering ${d.deliveryNumber}: ${err.message}`);
    }
    return null;
  };
  const accountMail = async (id, source) => {
    if (!id) return null;
    const acc = await api('GET', `crm/Accounts?$filter=ID eq guid'${id}'&$select=Email,Name`);
    return acc[0] && clean(acc[0].Email) ? { email: clean(acc[0].Email), name: clean(acc[0].Name), source } : null;
  };
  try {
    const rows = await api('GET', `salesorder/GoodsDeliveries?$filter=EntryID eq guid'${d.id}'&$select=DeliveryAccount,DeliveryContact`);
    const head = rows[0] || {};
    const order = d.salesOrderNumber ? await orderInfo(d.salesOrderNumber) : null;
    if (order && order.orderedById && head.DeliveryAccount && order.orderedById !== head.DeliveryAccount) {
      try {
        const hit = (await contactMail(order.orderedByContactId, 'besteld door, contactpersoon')) || (await accountMail(order.orderedById, 'besteld door'));
        if (hit) return hit;
      } catch (err) {
        console.error(`Mailadres "Besteld door" levering ${d.deliveryNumber}: ${err.message}`);
      }
    }
    const hit = (await contactMail(head.DeliveryContact, 'contactpersoon')) || (await accountMail(head.DeliveryAccount, 'relatie'));
    if (hit) return hit;
  } catch (err) {
    console.error(`Mailadres levering ${d.deliveryNumber}: ${err.message}`);
    return { email: '', name: '', source: '', error: err.message };
  }
  return { email: '', name: '', source: '' };
}

// De tekst van een regel. Kantoor kan de omschrijving op de orderregel aanpassen, bijvoorbeeld bij
// artikel REF ("Referentie:") de naam van het project. Die tekst staat in Description; ItemDescription
// is altijd de omschrijving van het artikel zelf. Eindigt de artikelomschrijving op een dubbele punt,
// dan hoort de aangepaste tekst erachter ("Referentie: Project 1: keuken").
function lineText(itemDescription, lineDescription) {
  const item = String(itemDescription || '').trim();
  const line = String(lineDescription || '').trim();
  if (!line || line.toLowerCase() === item.toLowerCase()) return item;
  if (item.endsWith(':') && !line.toLowerCase().startsWith(item.toLowerCase())) return `${item} ${line}`;
  return line;
}

async function deliveryDetail(d) {
  const [lines, addr] = await Promise.all([
    api(
      'GET',
      `salesorder/GoodsDeliveryLines?$filter=EntryID eq guid'${d.id}'` +
        `&$select=LineNumber,ItemCode,ItemDescription,Description,QuantityDelivered,QuantityOrdered,SalesOrderNumber,StorageLocationCode,Unitcode,Notes`
    ),
    d.addressId
      ? api(
          'GET',
          `crm/Addresses?$filter=ID eq guid'${d.addressId}'&$select=AddressLine1,AddressLine2,Postcode,City,Country,AccountName,ContactName,Phone`
        )
      : [],
  ]);
  const a = addr[0] || {};
  const { street, houseNo } = splitStreet(a.AddressLine1);
  const [info, open] = await Promise.all([orderInfo(lines[0]?.SalesOrderNumber), backorder(lines[0]?.SalesOrderNumber)]);
  const order = info || {};
  return {
    ...d,
    salesOrderNumber: lines[0]?.SalesOrderNumber || null,
    orderedBy: order.orderedBy || '',
    orderedByContact: order.orderedByContact || '',
    yourRef: order.yourRef || '',
    // De opmerking van de order: daar zet kantoor een afwijkend afleveradres in.
    orderRemarks: order.remarks || '',
    // Regels van de order die na deze levering nog openstaan.
    backorder: open,
    lines: lines
      .sort((x, y) => (x.LineNumber || 0) - (y.LineNumber || 0))
      .map((l) => ({
        itemCode: l.ItemCode,
        description: lineText(l.ItemDescription, l.Description),
        ordered: l.QuantityOrdered,
        delivered: l.QuantityDelivered,
        unit: l.Unitcode || '',
        location: l.StorageLocationCode || '',
        salesOrderNumber: l.SalesOrderNumber || null,
        notes: l.Notes || '',
      })),
    receiver: {
      name: d.customerName || a.AccountName || '',
      street,
      houseNo,
      rawStreet: a.AddressLine1 || '',
      addressLine2: a.AddressLine2 || '',
      zipCode: formatZip(a.Postcode, a.Country),
      city: a.City || '',
      country: (a.Country || 'NL').trim(),
      contact: d.contact || a.ContactName || '',
      phone: a.Phone || '',
      email: '',
    },
  };
}

async function writeTracking(entryId, trackingNumber) {
  await api('PUT', `salesorder/GoodsDeliveries(guid'${entryId}')`, { TrackingNumber: trackingNumber });
  openCache = { at: 0, rows: null }; // het overzicht moet deze levering direct kwijt zijn
}

module.exports = {
  isConnected,
  authorizeUrl,
  exchangeCode,
  openDeliveries,
  findDeliveries,
  deliveryDetail,
  openOrder,
  pickupOrders,
  mailAddress,
  writeTracking,
  usageInfo,
  lineText,
  lab,
  ExactError,
};
