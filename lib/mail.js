// Track & trace-mail naar de klant: het sjabloon en het opmaken van de mail.
// Dit bestand verstuurt niets. Het maakt alleen onderwerp, HTML en platte tekst; versturen doet lib/brevo.js.
//
// De teksten zijn aan te passen in de terminal (Instellingen → Mail naar de klant) en
// staan in mail-sjabloon.json op de schijf. De opmaak zelf (kop, knop, tabel) staat hier.
const { httpsUrl } = require('./track');
const fs = require('fs');
const path = require('path');
const store = require('./store');

const FILE = 'mail-sjabloon.json';

// Kleuren uit de huisstijl van kisch.nl: donkerpaars, met geel voor de knop.
const DEFAULTS = {
  subject: 'Je bestelling {ordernummer} is onderweg',
  heading: 'Je bestelling is onderweg! 📦',
  intro:
    'Beste {aanhef},\n\n' +
    'Goed nieuws: je bestelling is ingepakt en meegegeven aan {vervoerder}. Met de knop hieronder volg je de zending.',
  partial: 'Let op: dit is een deellevering. De rest van je bestelling volgt zo snel mogelijk.',
  closing:
    'Vragen over deze levering? Beantwoord deze mail, we helpen je graag verder. Noem daarbij ordernummer {ordernummer}.\n\n' +
    'Groet uit Amsterdam,\nTeam Kisch',
  accent: '#261442',
  buttonColor: '#FCDA63',
  logoUrl: '',
  // Zonder eigen logo-adres staat de naam als tekst boven de mail. Een plaatje toont Outlook pas
  // nadat de ontvanger op "afbeeldingen downloaden" klikt; tekst is er altijd.
  brand: 'KISCH',
  tagline: 'SINDS 1895',
  // Het tweede merk, naast het eerste met een dun streepje ertussen, zoals op de pakbon. Leeg = weg.
  brand2: 'VITIQ',
  // Besluit van 9 december: de artikelen staan alleen in de pdf-bijlage, niet in de mail zelf.
  showLines: false,
  attachPakbon: true,
};

// Kleur mengen met wit (0 = de kleur zelf, 1 = wit), voor de lichte vlakken.
function tint(hex, amount) {
  const n = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return '#' + n.map((v) => Math.round(v + (255 - v) * amount).toString(16).padStart(2, '0')).join('').toUpperCase();
}
// Donkere of witte tekst, afhankelijk van hoe licht de achtergrond is.
function textOn(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#120624' : '#FFFFFF';
}

// Wat je in de teksten tussen accolades kunt zetten.
const PLACEHOLDERS = [
  ['aanhef', 'Contactpersoon van "Leveren aan"; is die er niet, dan de klantnaam'],
  ['klant', 'Naam van de klant'],
  ['ordernummer', 'Verkoopordernummer'],
  ['levernummer', 'Nummer van de levering'],
  ['referentie', 'Referentie van de klant (het veld "Uw ref." van de order)'],
  ['vervoerder', 'PostNL of Parts Express'],
  ['colli', 'Aantal pakketten'],
  ['trackingnummer', 'Track & trace-nummer(s)'],
  ['afzender', 'Jullie bedrijfsnaam'],
];

const LIMITS = { subject: 150, heading: 80, intro: 2000, partial: 600, closing: 2000, brand: 30, tagline: 40, brand2: 30 };

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => (Number.isInteger(Number(n)) ? String(Number(n)) : String(n ?? '').replace('.', ','));

// Maakt van ingevulde waarden een geldig sjabloon. Gooit een fout met een leesbare melding.
function clean(input) {
  const t = { ...DEFAULTS };
  const src = input && typeof input === 'object' ? input : {};
  for (const key of Object.keys(LIMITS)) {
    if (src[key] === undefined) continue;
    const v = String(src[key]).replace(/\r\n/g, '\n').trim();
    if (v.length > LIMITS[key]) throw new Error(`De tekst bij "${key}" is te lang (maximaal ${LIMITS[key]} tekens).`);
    t[key] = v;
  }
  if (!t.subject) throw new Error('Vul een onderwerp in.');
  t.subject = t.subject.replace(/\s+/g, ' ');
  t.heading = t.heading.replace(/\s+/g, ' ');
  t.brand = t.brand.replace(/\s+/g, ' ');
  t.tagline = t.tagline.replace(/\s+/g, ' ');
  t.brand2 = t.brand2.replace(/\s+/g, ' ');
  for (const key of ['accent', 'buttonColor']) {
    if (src[key] === undefined) continue;
    if (!/^#[0-9a-f]{6}$/i.test(String(src[key]))) throw new Error('Kies een geldige kleur.');
    t[key] = String(src[key]).toUpperCase();
  }
  if (src.logoUrl !== undefined) {
    const u = String(src.logoUrl).trim();
    if (u && !/^https:\/\/[^\s"'<>]+$/i.test(u)) throw new Error('Het adres van het logo moet met https:// beginnen.');
    t.logoUrl = u.slice(0, 300);
  }
  if (src.showLines !== undefined) t.showLines = Boolean(src.showLines);
  if (src.attachPakbon !== undefined) t.attachPakbon = Boolean(src.attachPakbon);
  return t;
}

function load() {
  try {
    return clean(store.readJson(FILE, {}));
  } catch {
    return { ...DEFAULTS };
  }
}

function save(input) {
  const t = clean(input);
  store.writeJson(FILE, t);
  return t;
}

// Vult {namen} in. Onbekende namen blijven staan, zodat een tikfout opvalt in het voorbeeld.
function fill(text, values, encode = (v) => v) {
  return String(text).replace(/\{([a-z]+)\}/gi, (whole, key) => (key.toLowerCase() in values ? encode(values[key.toLowerCase()]) : whole));
}

// Alinea's: een lege regel begint een nieuwe alinea, een enkele regelovergang blijft een regelovergang.
function paragraphs(text, values, style) {
  return String(text)
    .split(/\n{2,}/)
    .filter((p) => p.trim())
    .map((p) => `<p style="${style}">${fill(esc(p), values, esc).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

// data: { delivery, carrier, packages, trackingNumbers, trackingUrl, sender, replyTo }
// Het logo is tekst (brand, tagline en brand2 uit het sjabloon), tenzij in het sjabloon een eigen adres van een
// plaatje staat.
function render(template, data) {
  const t = clean(template);
  const d = data.delivery;
  const s = data.sender || {};
  const tracking = (data.trackingNumbers || []).filter(Boolean);
  // Oudere regels in het verzendlog hebben de link van PostNL nog als http://.
  const link = httpsUrl(data.trackingUrl);
  const url = /^https:\/\/[^\s"'<>]+$/i.test(link) ? link : '';
  // Deellevering: minder geleverd dan besteld, of regels van de order die nog openstaan.
  const partial = (d.backorder || []).length > 0 || d.lines.some((l) => Number(l.delivered) < Number(l.ordered));
  const orderedByOther = Boolean(d.orderedBy) && String(d.orderedBy).trim().toLowerCase() !== String(d.customerName || '').trim().toLowerCase();
  const values = {
    // Is "Besteld door" een andere relatie dan "Leveren aan" (bijvoorbeeld de verzameldebiteur "Adres in
    // opmerking"), dan gaat de mail naar wie besteld heeft en spreken we die aan.
    // Bij een aangepast afleveradres staat daar iemand anders: ook dan is de mail voor de klant, niet voor die persoon.
    aanhef: (orderedByOther ? d.orderedByContact || d.orderedBy : '') || (d.receiverChanged ? '' : d.receiver?.contact) || d.contact || d.customerName || '',
    klant: (orderedByOther ? d.orderedBy : '') || d.customerName || '',
    ordernummer: d.salesOrderNumber || '',
    levernummer: d.deliveryNumber || '',
    // De referentie van de klant zelf. De omschrijving van de order is intern en gaat niet naar de klant.
    referentie: d.yourRef || '',
    vervoerder: data.carrier || '',
    colli: String(data.packages || tracking.length || 1),
    trackingnummer: tracking.join(', '),
    afzender: s.name || '',
  };

  const subject = fill(t.subject, values).replace(/\s+/g, ' ').trim();
  const logoSrc = t.logoUrl;
  const brand = t.brand || s.name || '';
  const soft = tint(t.accent, 0.92);
  const pale = tint(t.accent, 0.72);
  const INK = '#120624';
  const font = "font-family:Montserrat,Arial,Helvetica,sans-serif";
  const display = "font-family:Futura,'Century Gothic','Trebuchet MS',Arial,sans-serif";
  const P = `margin:0 0 16px;${font};font-size:16px;line-height:25px;color:${INK}`;
  const LABEL = `${font};font-size:13px;line-height:18px;color:#5E5E5E;padding:5px 18px 5px 0;white-space:nowrap;vertical-align:top`;
  const VALUE = `${font};font-size:15px;line-height:20px;color:${INK};font-weight:bold;padding:5px 0;vertical-align:top`;
  const TH = `${font};font-size:11px;line-height:16px;letter-spacing:.06em;text-transform:uppercase;color:${t.accent};text-align:left;padding:8px 8px 8px 0;border-bottom:2px solid ${t.accent}`;
  const TD = `${font};font-size:14px;line-height:20px;color:${INK};padding:11px 8px 11px 0;border-bottom:1px solid ${tint(t.accent, 0.85)};vertical-align:top`;

  const facts = [
    ['Ordernummer', values.ordernummer],
    ['Jouw referentie', values.referentie],
    ['Vervoerder', values.vervoerder],
    ['Pakketten', values.colli],
    ['Track & trace', tracking.join('<br>'), true],
  ].filter(([, v]) => v);

  const rows = d.lines
    .filter((l) => Number(l.delivered) > 0)
    .map(
      (l) => `<tr>
        <td style="${TD};font-family:'Courier New',monospace;white-space:nowrap">${esc(l.itemCode)}</td>
        <td style="${TD}">${esc(l.description)}</td>
        <td style="${TD};text-align:right;padding-right:0;white-space:nowrap"><b>${esc(num(l.delivered))}</b>${Number(l.delivered) < Number(l.ordered) ? ` van ${esc(num(l.ordered))}` : ''}${l.unit ? ` ${esc(l.unit)}` : ''}</td>
      </tr>`
    )
    .join('');

  const html = `<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#F6F4F3">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F6F4F3"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#FFFFFF;border-radius:16px;overflow:hidden">
  <tr><td style="padding:24px 32px 18px;background:#FFFFFF">
    ${logoSrc ? `<img src="${esc(logoSrc)}" alt="${esc(brand)}" width="154" style="display:block;width:154px;height:auto;border:0">` : `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td valign="top"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td align="center" style="${display};font-size:34px;line-height:36px;font-weight:bold;letter-spacing:.12em;color:${t.accent};padding:0 0 0 4px">${esc(brand)}</td></tr>${t.tagline ? `<tr><td align="center" style="${display};font-size:10px;line-height:16px;letter-spacing:.24em;color:${t.accent};padding:0 0 0 4px">${esc(t.tagline)}</td></tr>` : ''}</table></td>${t.brand2 ? `<td valign="top" style="padding:2px 16px 0 14px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td width="1" height="32" bgcolor="${pale}" style="width:1px;height:32px;font-size:0;line-height:0;background:${pale}">&nbsp;</td></tr></table></td><td valign="top" style="font-family:'Arial Black',Montserrat,Arial,Helvetica,sans-serif;font-size:33px;line-height:36px;font-weight:900;letter-spacing:-.01em;color:${INK}">${esc(t.brand2)}</td>` : ''}</tr></table>`}
  </td></tr>
  <tr><td style="padding:30px 32px 32px;background:${t.accent}">
    ${values.ordernummer ? `<div style="${font};font-size:12px;line-height:18px;letter-spacing:.1em;text-transform:uppercase;font-weight:bold;color:${pale};padding-bottom:6px">Order ${esc(values.ordernummer)}</div>` : ''}
    <div style="${display};font-size:30px;line-height:36px;font-weight:bold;color:${textOn(t.accent)}">${fill(esc(t.heading), values, esc)}</div>
  </td></tr>
  <tr><td style="padding:28px 32px 0">
    ${paragraphs(t.intro, values, P)}
    ${partial && t.partial ? `<p style="${P};background:#FFF4D6;border-radius:10px;padding:12px 16px">${fill(esc(t.partial), values, esc).replace(/\n/g, '<br>')}</p>` : ''}
  </td></tr>
  ${url ? `<tr><td style="padding:6px 32px 26px">
    <table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="${t.buttonColor}" style="background:${t.buttonColor};border-radius:999px;padding:15px 30px">
      <a href="${esc(url)}" style="display:inline-block;${font};font-size:16px;line-height:20px;font-weight:bold;color:${textOn(t.buttonColor)};text-decoration:none">Volg je zending &rarr;</a>
    </td></tr></table>
  </td></tr>` : ''}
  <tr><td style="padding:0 32px 24px">
    <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:${soft};border-radius:12px"><tr><td style="padding:14px 20px">
      <table role="presentation" cellpadding="0" cellspacing="0">
        ${facts.map(([k, v, raw]) => `<tr><td style="${LABEL}">${esc(k)}</td><td style="${VALUE}${raw ? ";font-family:'Courier New',monospace" : ''}">${raw ? v.split('<br>').map(esc).join('<br>') : esc(v)}</td></tr>`).join('')}
      </table>
    </td></tr></table>
  </td></tr>
  ${t.showLines && rows ? `<tr><td style="padding:0 32px 24px">
    <div style="${display};font-size:19px;line-height:26px;font-weight:bold;color:${t.accent};padding-bottom:4px">In deze zending</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr><th style="${TH}">Artikel</th><th style="${TH}">Omschrijving</th><th style="${TH};text-align:right;padding-right:0">Aantal</th></tr>
      ${rows}
    </table>
  </td></tr>` : ''}
  ${t.attachPakbon ? `<tr><td style="padding:0 32px 8px"><p style="${P}">📎 De pakbon zit als pdf in de bijlage, handig om af te drukken.</p></td></tr>` : ''}
  <tr><td style="padding:0 32px 14px">${paragraphs(t.closing, values, P)}</td></tr>
  <tr><td style="padding:22px 32px 26px;background:${t.accent};${font};font-size:13px;line-height:20px;color:${tint(t.accent, 0.72)}">
    <b style="color:${textOn(t.accent)}">${esc(s.name)}</b><br>${esc([s.addressLine1, s.houseNo].filter(Boolean).join(' '))}, ${esc([s.zipCode, s.city].filter(Boolean).join(' '))}${s.phone ? `<br>${esc(s.phone)}` : ''}${data.replyTo ? `<br><a href="mailto:${esc(data.replyTo)}" style="color:${tint(t.accent, 0.72)}">${esc(data.replyTo)}</a>` : ''}
  </td></tr>
</table>
</td></tr></table>
</body></html>`;

  // Platte tekst voor mailprogramma's die geen opmaak tonen.
  const text = [
    fill(t.heading, values),
    fill(t.intro, values),
    partial && t.partial ? fill(t.partial, values) : '',
    url ? `Volg je zending: ${url}` : '',
    facts.map(([k, v]) => `${k}: ${String(v).replace(/<br>/g, ', ')}`).join('\n'),
    t.showLines
      ? ['In deze zending:', ...d.lines.filter((l) => Number(l.delivered) > 0).map((l) => `- ${num(l.delivered)}${l.unit ? ` ${l.unit}` : ''} × ${l.itemCode} ${l.description}`)].join('\n')
      : '',
    t.attachPakbon ? 'De pakbon zit als pdf in de bijlage.' : '',
    fill(t.closing, values),
  ]
    .filter(Boolean)
    .join('\n\n');

  return { subject, html, text, partial, attachPakbon: t.attachPakbon };
}

// Verzonnen levering voor het voorbeeld in de terminal.
function example({ partial = false, parcels = 1 } = {}) {
  return {
    delivery: {
      deliveryNumber: 137654,
      salesOrderNumber: 301881,
      customerName: 'Voorbeeld Interieurbouw B.V.',
      customerCode: '1001',
      contact: 'Mark Jansen',
      description: 'Intern: spoed, bellen voor levering',
      yourRef: 'Project Keuken Zuidas',
      deliveryDate: new Date().toISOString(),
      remarks: partial ? 'De overige 4 grepen volgen in week 51.' : '',
      receiver: { name: 'Voorbeeld Interieurbouw B.V.', contact: 'Mark Jansen', street: 'Voorbeeldweg', houseNo: '12', zipCode: '3542 AD', city: 'Utrecht', country: 'NL' },
      lines: [
        { itemCode: 'LD-60-450', description: 'Ladegeleider 450 mm, set', ordered: 4, delivered: 4, unit: 'set' },
        { itemCode: 'SCH-M8-25', description: 'Bevestigingsset M8 x 25', ordered: 2, delivered: 2, unit: 'st' },
        { itemCode: 'GR-128-RVS', description: 'Greep 128 mm rvs-look', ordered: 10, delivered: partial ? 6 : 10, unit: 'st' },
      ],
    },
    carrier: parcels > 1 ? 'Parts Express' : 'PostNL',
    packages: parcels,
    trackingNumbers: parcels > 1 ? ['EXP0000000001', 'EXP0000000002'] : ['3SVOORBEELD0001'],
    trackingUrl: 'https://example.com/track-en-trace',
  };
}

module.exports = { DEFAULTS, PLACEHOLDERS, LIMITS, clean, load, save, render, example };
