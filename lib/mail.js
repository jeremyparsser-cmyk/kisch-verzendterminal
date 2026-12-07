// Track & trace-mail naar de klant: het sjabloon en het opmaken van de mail.
// Dit bestand verstuurt niets. Het maakt alleen onderwerp, HTML en platte tekst.
//
// De teksten zijn aan te passen in de terminal (Instellingen → Mail naar de klant) en
// staan in mail-sjabloon.json op de schijf. De opmaak zelf (kop, knop, tabel) staat hier.
const store = require('./store');

const FILE = 'mail-sjabloon.json';

const DEFAULTS = {
  subject: 'Je bestelling {ordernummer} is onderweg',
  intro:
    'Beste {aanhef},\n\n' +
    'Je bestelling is ingepakt en meegegeven aan {vervoerder}. Met de knop hieronder volg je de zending.',
  partial: 'Let op: dit is een deellevering. De rest van je bestelling volgt zo snel mogelijk.',
  closing:
    'Heb je een vraag over deze levering? Beantwoord deze mail en noem ordernummer {ordernummer}.\n\n' +
    'Met vriendelijke groet,\n{afzender}',
  accent: '#1D4ED8',
  logoUrl: '',
  showLines: true,
};

// Wat je in de teksten tussen accolades kunt zetten.
const PLACEHOLDERS = [
  ['aanhef', 'Contactpersoon van "Leveren aan"; is die er niet, dan de klantnaam'],
  ['klant', 'Naam van de klant'],
  ['ordernummer', 'Verkoopordernummer'],
  ['levernummer', 'Nummer van de levering'],
  ['referentie', 'Referentie van de klant (omschrijving van de order)'],
  ['vervoerder', 'PostNL of Parts Express'],
  ['colli', 'Aantal pakketten'],
  ['trackingnummer', 'Track & trace-nummer(s)'],
  ['afzender', 'Jullie bedrijfsnaam'],
];

const LIMITS = { subject: 150, intro: 2000, partial: 600, closing: 2000 };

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
  if (src.accent !== undefined) {
    if (!/^#[0-9a-f]{6}$/i.test(String(src.accent))) throw new Error('Kies een geldige kleur.');
    t.accent = String(src.accent).toUpperCase();
  }
  if (src.logoUrl !== undefined) {
    const u = String(src.logoUrl).trim();
    if (u && !/^https:\/\/[^\s"'<>]+$/i.test(u)) throw new Error('Het adres van het logo moet met https:// beginnen.');
    t.logoUrl = u.slice(0, 300);
  }
  if (src.showLines !== undefined) t.showLines = Boolean(src.showLines);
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

// data: { delivery, carrier, packages, trackingNumbers, trackingUrl, sender }
function render(template, data) {
  const t = clean(template);
  const d = data.delivery;
  const s = data.sender || {};
  const tracking = (data.trackingNumbers || []).filter(Boolean);
  const url = /^https:\/\/[^\s"'<>]+$/i.test(data.trackingUrl || '') ? data.trackingUrl : '';
  const partial = d.lines.some((l) => Number(l.delivered) < Number(l.ordered));
  const values = {
    aanhef: d.receiver?.contact || d.contact || d.customerName || '',
    klant: d.customerName || '',
    ordernummer: d.salesOrderNumber || '',
    levernummer: d.deliveryNumber || '',
    referentie: d.description || '',
    vervoerder: data.carrier || '',
    colli: String(data.packages || tracking.length || 1),
    trackingnummer: tracking.join(', '),
    afzender: s.name || '',
  };

  const subject = fill(t.subject, values).replace(/\s+/g, ' ').trim();
  const font = "font-family:Arial,Helvetica,sans-serif";
  const P = `margin:0 0 16px;${font};font-size:16px;line-height:24px;color:#15171A`;
  const LABEL = `${font};font-size:13px;line-height:18px;color:#5A5F66;padding:4px 16px 4px 0;white-space:nowrap;vertical-align:top`;
  const VALUE = `${font};font-size:15px;line-height:20px;color:#15171A;font-weight:bold;padding:4px 0;vertical-align:top`;
  const TH = `${font};font-size:12px;line-height:16px;color:#5A5F66;text-align:left;padding:8px 8px 8px 0;border-bottom:1px solid #15171A`;
  const TD = `${font};font-size:14px;line-height:20px;color:#15171A;padding:10px 8px 10px 0;border-bottom:1px solid #E3E4DE;vertical-align:top`;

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
<html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#F3F3EF">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F3F3EF"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#FFFFFF;border:1px solid #D9DAD4">
  <tr><td style="background:${t.accent};height:6px;line-height:6px;font-size:0">&nbsp;</td></tr>
  <tr><td style="padding:24px 32px 8px">
    ${t.logoUrl ? `<img src="${esc(t.logoUrl)}" alt="${esc(s.name)}" height="40" style="display:block;height:40px;border:0">` : `<div style="${font};font-size:20px;line-height:26px;font-weight:bold;color:#15171A">${esc(s.name)}</div>`}
  </td></tr>
  <tr><td style="padding:16px 32px 0">
    ${paragraphs(t.intro, values, P)}
    ${partial && t.partial ? `<p style="${P};background:#FFF4E5;padding:12px 14px;color:#5C3300">${fill(esc(t.partial), values, esc).replace(/\n/g, '<br>')}</p>` : ''}
  </td></tr>
  ${url ? `<tr><td style="padding:4px 32px 20px">
    <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:${t.accent};border-radius:6px">
      <a href="${esc(url)}" style="display:inline-block;padding:14px 26px;${font};font-size:16px;line-height:20px;font-weight:bold;color:#FFFFFF;text-decoration:none">Volg je zending</a>
    </td></tr></table>
  </td></tr>` : ''}
  <tr><td style="padding:0 32px 20px">
    <table role="presentation" cellpadding="0" cellspacing="0" style="border-top:1px solid #E3E4DE;border-bottom:1px solid #E3E4DE;width:100%"><tr><td style="padding:12px 0">
      <table role="presentation" cellpadding="0" cellspacing="0">
        ${facts.map(([k, v, raw]) => `<tr><td style="${LABEL}">${esc(k)}</td><td style="${VALUE}${raw ? ";font-family:'Courier New',monospace" : ''}">${raw ? v.split('<br>').map(esc).join('<br>') : esc(v)}</td></tr>`).join('')}
      </table>
    </td></tr></table>
  </td></tr>
  ${t.showLines && rows ? `<tr><td style="padding:0 32px 20px">
    <div style="${font};font-size:15px;line-height:20px;font-weight:bold;color:#15171A;padding-bottom:4px">In deze zending</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr><th style="${TH}">Artikel</th><th style="${TH}">Omschrijving</th><th style="${TH};text-align:right;padding-right:0">Aantal</th></tr>
      ${rows}
    </table>
  </td></tr>` : ''}
  <tr><td style="padding:4px 32px 12px">${paragraphs(t.closing, values, P)}</td></tr>
  <tr><td style="padding:16px 32px 24px;border-top:1px solid #E3E4DE;${font};font-size:13px;line-height:19px;color:#5A5F66">
    ${esc(s.name)}<br>${esc([s.addressLine1, s.houseNo].filter(Boolean).join(' '))}, ${esc([s.zipCode, s.city].filter(Boolean).join(' '))}${s.phone ? `<br>${esc(s.phone)}` : ''}${data.replyTo ? `<br>${esc(data.replyTo)}` : ''}
  </td></tr>
</table>
</td></tr></table>
</body></html>`;

  // Platte tekst voor mailprogramma's die geen opmaak tonen.
  const text = [
    fill(t.intro, values),
    partial && t.partial ? fill(t.partial, values) : '',
    url ? `Volg je zending: ${url}` : '',
    facts.map(([k, v]) => `${k}: ${String(v).replace(/<br>/g, ', ')}`).join('\n'),
    t.showLines
      ? ['In deze zending:', ...d.lines.filter((l) => Number(l.delivered) > 0).map((l) => `- ${num(l.delivered)}${l.unit ? ` ${l.unit}` : ''} × ${l.itemCode} ${l.description}`)].join('\n')
      : '',
    fill(t.closing, values),
  ]
    .filter(Boolean)
    .join('\n\n');

  return { subject, html, text, partial };
}

// Verzonnen levering voor het voorbeeld in de terminal.
function example({ partial = false, parcels = 1 } = {}) {
  return {
    delivery: {
      deliveryNumber: 137654,
      salesOrderNumber: 301881,
      customerName: 'Voorbeeld Interieurbouw B.V.',
      contact: 'Mark Jansen',
      description: 'Project Keuken Zuidas',
      receiver: { contact: 'Mark Jansen' },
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
