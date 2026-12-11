// Alle instellingen komen uit omgevingsvariabelen (zie .env.example).
const env = process.env;

const bool = (v, d = false) => (v === undefined || v === '' ? d : /^(1|true|ja|yes)$/i.test(v));

// Pakstations: STATION_1_NAME, STATION_1_CODE, NSHIFT_USER_1, NSHIFT_PASS_1, enzovoort.
function readStations() {
  const out = [];
  for (let i = 1; i <= 9; i++) {
    const name = env[`STATION_${i}_NAME`];
    if (!name && i > 1) break;
    out.push({
      id: String(i),
      name: name || `Pakstation ${i}`,
      code: env[`STATION_${i}_CODE`] || '',
      nshiftUser: env[`NSHIFT_USER_${i}`] || '',
      nshiftPass: env[`NSHIFT_PASS_${i}`] || '',
    });
  }
  return out;
}

module.exports = {
  port: Number(env.PORT || 3000),
  mock: bool(env.MOCK, false),
  dataDir: env.DATA_DIR || require('path').join(__dirname, '..', 'data'),
  sessionSecret: env.SESSION_SECRET || 'verander-mij',
  stations: readStations(),

  nshift: {
    // Acceptatie: https://accept-api.transsmart.com   Productie: https://api.transsmart.com
    baseUrl: (env.NSHIFT_BASE_URL || 'https://accept-api.transsmart.com').replace(/\/$/, ''),
    account: env.NSHIFT_ACCOUNT || 'JKISCH',
    // true = boeken en direct via SmartPrint printen, false = alleen boeken
    print: bool(env.NSHIFT_PRINT, true),
  },

  exact: {
    baseUrl: (env.EXACT_BASE_URL || 'https://start.exactonline.nl').replace(/\/$/, ''),
    division: env.EXACT_DIVISION || '',
    clientId: env.EXACT_CLIENT_ID || '',
    clientSecret: env.EXACT_CLIENT_SECRET || '',
    redirectUri: env.EXACT_REDIRECT_URI || '',
    // Hoeveel dagen terugkijken voor "gepickt, nog niet verzonden"
    openDays: Number(env.EXACT_OPEN_DAYS || 5),
    // Eerste levernummer van de nieuwe werkwijze. Leveringen met een lager nummer zijn nog door BizBloqs
    // verzonden: die staan niet in het overzicht en worden niet zomaar opnieuw geboekt. 0 = geen grens.
    firstDelivery: Number(env.EXACT_FIRST_DELIVERY || 0),
    // 0 = droogloop: wel lezen uit Exact, niets terugschrijven. Bedoeld voor de eerste
    // keren op de echte administratie, zolang er nog tegen nShift acceptatie wordt geboekt.
    writeback: bool(env.EXACT_WRITEBACK, true),
  },

  sender: {
    name: env.SENDER_NAME || 'J. Kisch & Zonen B.V.',
    addressLine1: env.SENDER_STREET || 'Dukdalfweg',
    houseNo: env.SENDER_HOUSENO || '',
    zipCode: env.SENDER_ZIP || '',
    city: env.SENDER_CITY || 'Amsterdam',
    country: env.SENDER_COUNTRY || 'NL',
    contact: env.SENDER_CONTACT || 'Magazijn',
    email: env.SENDER_EMAIL || '',
    phone: env.SENDER_PHONE || '',
    website: env.SENDER_WEBSITE || 'kisch.nl',
  },

  // Contactgegevens onderaan de pakbon.
  pakbon: {
    email: env.PAKBON_EMAIL || 'info@kisch.nl',
    phone: env.PAKBON_PHONE || '020-6629398',
  },

  // Track & trace-mail naar de klant, verstuurd via Brevo zodra BREVO_API_KEY is ingevuld.
  // MAIL_SEND=0 zet het versturen na een boeking uit zonder de sleutel weg te halen.
  mail: {
    brevoKey: env.BREVO_API_KEY || '',
    sendOnBooking: env.MAIL_SEND !== '0',
    from: env.MAIL_FROM || 'sales@kisch.nl',
    replyTo: env.MAIL_REPLY_TO || env.MAIL_FROM || 'sales@kisch.nl',
    // In de demo en in acceptatie gaat elke mail naar dit adres, nooit naar de klant.
    testTo: env.MAIL_TEST_TO || 'jeremy@kisch.nl',
  },

  // Vervoerders en diensten. "code" is gelijk aan het boekingsprofiel in MyTranssmart.
  // Staat dezelfde code als leveringswijze in Exact, dan kiest de terminal die vanzelf.
  profiles: [
    // Zakelijke klanten gaan met 3096, particuliere met 3085. Zo boekt BizBloqs het ook.
    { code: 'PNA3', group: 'PostNL', label: 'Zakelijk (3096)', carrier: 'PNA', serviceLevelTime: '3096', serviceLevelOther: '', countries: ['NL'] },
    { code: 'PNA0', group: 'PostNL', label: 'Particulier (3085)', carrier: 'PNA', serviceLevelTime: '3085', serviceLevelOther: '', countries: ['NL'] },
    { code: 'PNA1', group: 'PostNL', label: 'Handtekening', carrier: 'PNA', serviceLevelTime: '3089', serviceLevelOther: '', countries: ['NL'] },
    { code: 'PNA2', group: 'PostNL', label: 'België, handtekening', carrier: 'PNA', serviceLevelTime: '4912', serviceLevelOther: '', countries: ['BE'] },
    { code: 'PEX0', group: 'Parts Express', label: 'Volgende werkdag', carrier: 'PEX', serviceLevelTime: 'STANDARD', serviceLevelOther: '', countries: ['NL'] },
    // Zonder vervoerder: er wordt niets geboekt. De levering wordt in Exact afgemeld met "mark"
    // in het trackingveld, en de pakbon wordt geprint.
    { code: 'BEZORGEN', group: 'Bezorgen', label: 'Eigen bezorging', carrier: null, mark: 'EIGEN BEZORGING', done: 'eigen bezorging' },
    // Montage door Kisch: de monteurs nemen de order mee. Zelfde knop als bezorgen, eigen dienst en eigen afmelding.
    { code: 'MONTAGE', group: 'Bezorgen', label: 'Mee met montage', carrier: null, mark: 'MONTAGE', done: 'mee met montage', handover: 'Montage' },
    { code: 'AFHALEN', group: 'Afhalen', label: 'Klant haalt af', carrier: null, mark: 'AFGEHAALD', done: 'afgehaald' },
  ],

  // Leveringswijzen uit Exact die al zeggen hoe de order de deur uit gaat. Hoofdletters maken niet uit.
  // Leveringswijze in Exact -> profiel. AFHAAL is de code in de demo; in de echte administratie zijn het
  // BEZORG, Gehaald, PIN en MONTAGE (nagekeken op 11 december 2026). DAP is gewoon verzenden.
  shippingMethodMap: { BEZORG: 'BEZORGEN', GEHAALD: 'AFHALEN', PIN: 'AFHALEN', AFHAAL: 'AFHALEN', MONTAGE: 'MONTAGE' },
  // "Afhalen", "Bezorgen" of "Montage" als de leveringswijze zegt dat er geen vervoerder aan te pas komt, anders ''.
  handover(code) {
    const p = this.profiles.find((x) => x.code === this.shippingMethodMap[String(code || '').trim().toUpperCase()]);
    return p && !p.carrier ? p.handover || p.group : '';
  },
  defaultProfile: env.DEFAULT_PROFILE || 'PNA3',

  // Verpakkingen: maten in cm, worden meegestuurd naar de vervoerder.
  // "kind" bepaalt mee welke vervoerder wordt voorgesteld (zie carrierRule).
  // "pex" is de verpakkingssoort die Parts Express bij nShift kent. Met een andere soort weigert nShift de
  // boeking met TS222121 "No rules found" (opgave Lars Bergmans, nShift, 11 december 2026). Beschikbaar:
  // COLLI, HALVEPALLET, EUROPALLET, LENGTE T/M 2M, LENGTE T/M 4M, LENGTE T/M 6M, XLPALLET.
  packageTypes: [
    { code: 'S', label: 'Doos S', kind: 'doos', nshiftType: 'BOX', pex: 'COLLI', length: 30, width: 20, height: 15 },
    { code: 'M', label: 'Doos M', kind: 'doos', nshiftType: 'BOX', pex: 'COLLI', length: 40, width: 30, height: 20 },
    { code: 'L', label: 'Doos L', kind: 'doos', nshiftType: 'BOX', pex: 'COLLI', length: 60, width: 40, height: 30 },
    { code: 'PAL', label: 'Pallet', kind: 'pallet', nshiftType: 'PALLET', pex: 'EUROPALLET', length: 120, width: 80, height: 100 },
    { code: 'HPAL', label: 'Halve pallet', kind: 'pallet', nshiftType: 'PALLET', pex: 'HALVEPALLET', length: 80, width: 60, height: 100 },
    // Buitenmaats: de inpakker vult lengte, breedte en hoogte zelf in (custom).
    { code: 'XPAL', label: 'Buitenmaatse pallet', kind: 'pallet', nshiftType: 'PALLET', pex: 'XLPALLET', length: 120, width: 80, height: 100, custom: true },
    { code: 'B2', label: 'Bundel 2 m', kind: 'bundel', nshiftType: 'BOX', pex: 'LENGTE T/M 2M', length: 200, width: 20, height: 20 },
    { code: 'B4', label: 'Bundel 4 m', kind: 'bundel', nshiftType: 'BOX', pex: 'LENGTE T/M 4M', length: 400, width: 20, height: 20 },
    { code: 'B6', label: 'Bundel 6 m', kind: 'bundel', nshiftType: 'BOX', pex: 'LENGTE T/M 6M', length: 600, width: 20, height: 20 },
  ],

  // Huisregel: precies één doos gaat met PostNL, zakelijk (3096) of particulier (3085).
  // Particulier zijn alleen de klantnummers in B2C_CUSTOMERS; alle andere klanten zijn zakelijk.
  // Twee of meer colli, pallets en bundels gaan met Parts Express.
  // De inpakker kan het voorstel altijd overrulen.
  carrierRule: {
    single: env.DEFAULT_PROFILE || 'PNA3',
    singleConsumer: env.CONSUMER_PROFILE || 'PNA0',
    consumerCustomers: (env.B2C_CUSTOMERS || '9294').split(',').map((s) => s.trim()).filter(Boolean),
    singleAbroad: { BE: 'PNA2' },
    other: 'PEX0',
  },
};
