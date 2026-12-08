// Exact Online: goederenleveringen lezen en het trackingnummer terugschrijven.
// Endpoints volgens de REST-referentie: salesorder/GoodsDeliveries (GET, PUT),
// salesorder/GoodsDeliveryLines (GET) en crm/Addresses (GET).
const cfg = require('./config');
const store = require('./store');
const { splitStreet, formatZip } = require('./address');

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

async function api(method, path, body) {
  const token = await accessToken();
  const res = await fetch(`${cfg.exact.baseUrl}/api/v1/${cfg.exact.division}/${path}`, {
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
    trackingNumber: d.TrackingNumber || '',
    addressId: d.DeliveryAddress,
  };
}

// Leveringen van de laatste dagen zonder trackingnummer: gepickt, nog niet verzonden.
async function openDeliveries() {
  const since = new Date(Date.now() - cfg.exact.openDays * 86400000).toISOString().slice(0, 10);
  const rows = await api(
    'GET',
    `salesorder/GoodsDeliveries?$filter=DeliveryDate ge datetime'${since}'&$select=${HEADER}&$orderby=DeliveryNumber desc&$top=60`
  );
  return rows.map(header).filter((d) => !d.trackingNumber);
}

// Zoek op levernummer; vind je niets, dan op verkoopordernummer.
async function findDeliveries(number, { orderOnly = false } = {}) {
  const n = Number(String(number).replace(/\D/g, ''));
  if (!n) return [];
  let rows = orderOnly ? [] : await api('GET', `salesorder/GoodsDeliveries?$filter=DeliveryNumber eq ${n}&$select=${HEADER}`);
  if (!rows.length) {
    const lines = await api('GET', `salesorder/GoodsDeliveryLines?$filter=SalesOrderNumber eq ${n}&$select=EntryID&$top=60`);
    const ids = [...new Set(lines.map((l) => l.EntryID))].slice(0, 10);
    rows = [];
    for (const id of ids) {
      rows.push(...(await api('GET', `salesorder/GoodsDeliveries?$filter=EntryID eq guid'${id}'&$select=${HEADER}`)));
    }
  }
  return rows.map(header).sort((a, b) => b.deliveryNumber - a.deliveryNumber);
}

async function deliveryDetail(d) {
  const [lines, addr] = await Promise.all([
    api(
      'GET',
      `salesorder/GoodsDeliveryLines?$filter=EntryID eq guid'${d.id}'` +
        `&$select=LineNumber,ItemCode,ItemDescription,QuantityDelivered,QuantityOrdered,SalesOrderNumber,StorageLocationCode,Unitcode,Notes`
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
  return {
    ...d,
    salesOrderNumber: lines[0]?.SalesOrderNumber || null,
    lines: lines
      .sort((x, y) => (x.LineNumber || 0) - (y.LineNumber || 0))
      .map((l) => ({
        itemCode: l.ItemCode,
        description: l.ItemDescription,
        ordered: l.QuantityOrdered,
        delivered: l.QuantityDelivered,
        unit: l.Unitcode || '',
        location: l.StorageLocationCode || '',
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

// Verkooporder met zijn regels, op ordernummer. Geeft null als de order niet bestaat.
async function salesOrder(number) {
  const n = Number(String(number).replace(/\D/g, ''));
  if (!n) return null;
  const orders = await api('GET', `salesorder/SalesOrders?$filter=OrderNumber eq ${n}&$top=1`);
  if (!orders.length) return null;
  const o = orders[0];
  const lines = await api('GET', `salesorder/SalesOrderLines?$filter=OrderID eq guid'${o.OrderID}'`);
  return { order: o, lines };
}

// Goederenlevering aanmaken voor wat er op de order nog open staat.
// lines: [{ SalesOrderLineID, QuantityDelivered, StorageLocation? }]
async function createDelivery(lines, { description } = {}) {
  return api('POST', 'salesorder/GoodsDeliveries', {
    DeliveryDate: new Date().toISOString().slice(0, 10),
    ...(description ? { Description: description } : {}),
    GoodsDeliveryLines: lines,
  });
}

// Alleen lezen, voor het onderzoek in de demo (zie /api/_exact in server.js).
const raw = (path) => api('GET', path);

async function writeTracking(entryId, trackingNumber) {
  await api('PUT', `salesorder/GoodsDeliveries(guid'${entryId}')`, { TrackingNumber: trackingNumber });
}

module.exports = {
  isConnected,
  authorizeUrl,
  exchangeCode,
  openDeliveries,
  findDeliveries,
  deliveryDetail,
  writeTracking,
  salesOrder,
  createDelivery,
  raw,
  ExactError,
};
