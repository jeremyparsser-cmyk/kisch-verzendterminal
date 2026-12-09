// Pakbon als printbare A4-pagina in de huisstijl van Kisch. Print zichzelf zodra hij geladen is.
// De pdf-pakbon bij de klantmail (lib/pakbon-pdf.js) heeft dezelfde inhoud.
const cfg = require('./config');
const logo = require('./logo');
const { dayMonth } = require('./dates');

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const num = (n) => (Number.isInteger(Number(n)) ? String(Number(n)) : String(n ?? '').replace('.', ','));

const COUNTRIES = { BE: 'België', DE: 'Duitsland', FR: 'Frankrijk', LU: 'Luxemburg', GB: 'Verenigd Koninkrijk', AT: 'Oostenrijk', DK: 'Denemarken', ES: 'Spanje', IT: 'Italië', SE: 'Zweden', PL: 'Polen', CH: 'Zwitserland', IE: 'Ierland', PT: 'Portugal' };

// De lettertypen staan in public/fonts, zodat de pakbon niet op een ander adres hoeft te wachten.
const LATIN = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
const LATIN_EXT = 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF';
const face = (family, file, weight) =>
  [['latin', LATIN], ['latin-ext', LATIN_EXT]]
    .map(([set, range]) => `@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};font-display:block;src:url(/fonts/${file}-${set}-${weight}-normal.woff2) format("woff2");unicode-range:${range}}`)
    .join('\n');
const FONTS = [face('Montserrat', 'montserrat', 400), face('Montserrat', 'montserrat', 600), face('Montserrat', 'montserrat', 700), face('Jost', 'jost', 600)].join('\n');

function render(d, sender) {
  const r = d.receiver || {};
  const date = new Date(d.deliveryDate || Date.now()).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Amsterdam' });
  const open = Array.isArray(d.backorder) ? d.backorder : [];
  const partial = open.length > 0 || d.lines.some((l) => Number(l.delivered) < Number(l.ordered));
  // De kolom Verwacht staat er alleen als Exact voor minstens één open regel een datum heeft die nog moet komen.
  const dated = open.some((l) => l.expected);
  // "AFGEHAALD" en "EIGEN BEZORGING" staan in het trackingveld, maar zijn geen trackingnummer.
  const own = cfg.profiles.find((p) => p.mark && p.mark === d.trackingNumber);
  const contactMail = cfg.pakbon.email;
  const contactPhone = cfg.pakbon.phone;
  const website = sender.website || '';

  // Bundel: meerdere leveringen van dezelfde klant in één zending. De regels staan dan per order onder elkaar.
  const bundle = Array.isArray(d.bundle) && d.bundle.length > 1 ? d.bundle : null;
  const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} en ${xs[xs.length - 1]}` : String(xs[0] ?? ''));
  const row = (l) => {
    const short = Number(l.delivered) < Number(l.ordered);
    return `<tr${short ? ' class="short"' : ''}>
        <td class="code">${esc(l.itemCode)}</td>
        <td>${esc(l.description)}${l.notes ? `<div class="note">${esc(l.notes)}</div>` : ''}</td>
        <td class="qty">${esc(num(l.ordered))}</td>
        <td class="qty del"><span>${esc(num(l.delivered))}</span></td>
        <td class="unit">${esc(l.unit)}</td>
      </tr>`;
  };
  const rows = bundle
    ? bundle
        .map((b) => {
          const own = d.lines.filter((l) => String(l.deliveryNumber) === String(b.deliveryNumber));
          const head = [b.salesOrderNumber ? `Order ${b.salesOrderNumber}` : `Levering ${b.deliveryNumber}`, b.yourRef ? `je referentie ${b.yourRef}` : ''].filter(Boolean);
          return `<tr class="grp"><td colspan="5"><b>${esc(head[0])}</b>${head[1] ? ` &nbsp;·&nbsp; ${esc(head[1])}` : ''}<span>levering ${esc(b.deliveryNumber)}</span></td></tr>${own.map(row).join('')}`;
        })
        .join('')
    : d.lines.map(row).join('');
  const orders = bundle ? [...new Set(bundle.map((b) => b.salesOrderNumber).filter(Boolean))] : [];
  // De klant kent zijn ordernummer, niet ons levernummer.
  const orderRef = bundle
    ? (orders.length ? `ordernummer ${orders.length > 1 ? `${orders.slice(0, -1).join(', ')} of ${orders[orders.length - 1]}` : orders[0]}` : 'het ordernummer')
    : d.salesOrderNumber ? `ordernummer ${d.salesOrderNumber}` : `levernummer ${d.deliveryNumber}`;
  const title = bundle ? `Leveringen ${list(bundle.map((b) => b.deliveryNumber))}` : `Levering ${d.deliveryNumber}`;

  // Besteld door: de contactpersoon van de order, en de relatie als die een andere is dan het afleveradres.
  const same = (x, y) => String(x || '').trim().toLowerCase() === String(y || '').trim().toLowerCase();
  const orderedBy = [d.orderedByContact, !d.orderedByContact || !same(d.orderedBy, r.name) ? d.orderedBy : ''].filter(Boolean).join(', ');
  const data = [
    ['Datum', date],
    ['Besteld door', orderedBy],
    bundle ? ['Verkooporders', list(orders)] : ['Verkooporder', d.salesOrderNumber],
    ['Klantnummer', d.customerCode],
    // De omschrijving van de order is interne communicatie en komt niet op de pakbon.
    ['Je referentie', bundle ? '' : d.yourRef],
    own ? ['Verzending', own.label] : ['Track & trace', d.trackingNumber],
  ]
    .filter(([, v]) => v)
    .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`)
    .join('');

  const address = [
    r.contact ? `T.a.v. ${r.contact}` : '',
    [r.street, r.houseNo].filter(Boolean).join(' '),
    r.addressLine2,
    [r.zipCode, r.city].filter(Boolean).join(' '),
    r.country && r.country !== 'NL' ? COUNTRIES[r.country] || r.country : '',
  ]
    .filter(Boolean)
    .map(esc)
    .join('<br>');

  const senderLine = [sender.name, [sender.addressLine1, sender.houseNo].filter(Boolean).join(' '), [sender.zipCode, sender.city].filter(Boolean).join(' ')].filter(Boolean).map(esc).join(' &nbsp;·&nbsp; ');
  const contactLine = [contactPhone, contactMail, website].filter(Boolean).map(esc).join(' &nbsp;·&nbsp; ');

  return `<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><title>Pakbon ${esc(bundle ? bundle.map((b) => b.deliveryNumber).join('+') : d.deliveryNumber)}</title>
<style>
${FONTS}
  /* Marge 0: dan zet de browser er geen datum en webadres boven en onder. De witruimte komt uit de pagina zelf. */
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font: 400 9.5pt/1.45 Montserrat, "Segoe UI", Arial, sans-serif; color: #120624; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  /* De buitenste tabel herhaalt de witruimte boven en onder op elke pagina. */
  table.page { width: 100%; border-collapse: collapse; }
  table.page > thead > tr > td, table.page > tfoot > tr > td, table.page > tbody > tr > td { padding: 0; border: 0; }
  .sp-top { height: 13mm; } .sp-bot { height: 21mm; }
  .wrap { padding: 0 15mm; }

  .head { display: flex; justify-content: space-between; align-items: flex-end; }
  .logos { display: flex; align-items: flex-start; gap: 7mm; }
  .logo svg { display: block; width: 46mm; height: auto; }
  /* VITIQ even hoog als de letters KISCH, met een dunne lijn ertussen. */
  .vitiq { display: block; height: 11.4mm; width: auto; padding-left: 7mm; border-left: .3mm solid #C9C8E6; box-sizing: content-box; }
  .title { text-align: right; }
  h1 { font: 600 27pt/1 Jost, Montserrat, Arial, sans-serif; color: #261442; margin: 0 0 2.6mm; letter-spacing: .01em; }
  .pill { display: inline-block; background: #FCDA63; color: #261442; font-weight: 700; font-size: 10pt; border-radius: 99mm; padding: 1.3mm 4.4mm; }
  .bar { height: 1.1mm; background: #261442; border-radius: 1mm; margin: 5.5mm 0 6.5mm; position: relative; }
  .bar i { position: absolute; left: 0; top: 0; bottom: 0; width: 24mm; background: #FCDA63; border-radius: 1mm; }

  .cards { display: flex; gap: 6mm; }
  .card { flex: 1; background: #F6F4F3; border-radius: 3.5mm; padding: 4.5mm 5.5mm 5mm; }
  .label { font-size: 7pt; font-weight: 700; text-transform: uppercase; letter-spacing: .09em; color: #4F56A6; margin-bottom: 1.8mm; }
  .name { font-weight: 700; font-size: 11pt; }
  .addr { font-size: 10.5pt; line-height: 1.4; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: .9mm 5mm; margin: 0; }
  dt { color: #5E5A6B; } dd { margin: 0; font-weight: 600; overflow-wrap: anywhere; }

  /* Vaste kolombreedtes: dan loopt elke pagina van een lange pakbon gelijk. */
  table.lines { width: 100%; table-layout: fixed; border-collapse: separate; border-spacing: 0; margin-top: 7mm; }
  .lines col.c1 { width: 27mm; } .lines col.c3 { width: 18mm; } .lines col.c4 { width: 19.5mm; } .lines col.c5 { width: 21mm; }
  .lines th { color: #fff; font-size: 7pt; font-weight: 700; text-transform: uppercase; letter-spacing: .09em; text-align: left; padding: 2.7mm 3.2mm; }
  /* De paarse balk is één vlak achter de hele kopregel, zodat er geen naden tussen de kolommen komen. */
  table.lines { position: relative; z-index: 0; }
  .lines th:first-child { position: relative; }
  .lines th:first-child::before { content: ""; position: absolute; left: 0; top: 0; width: 180mm; height: 100%; background: #261442; border-radius: 2.5mm; z-index: -1; }
  .lines td { padding: 2.5mm 3.2mm; border-bottom: .25mm solid #DDDBEC; vertical-align: top; }
  .lines tr { break-inside: avoid; }
  .lines tr.grp td { background: #F6F4F3; border-bottom: 0; padding: 2.1mm 3.2mm; font-size: 9pt; break-after: avoid; }
  .lines tr.grp b { color: #261442; }
  .lines tr.grp span { float: right; color: #5E5A6B; font-size: 8pt; }
  .lines .qty, .lines th.qty { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .code { font-weight: 600; overflow-wrap: anywhere; }
  .del { font-weight: 700; }
  .short .del span { background: #FCDA63; border-radius: 99mm; padding: .4mm 2.2mm; margin-right: -2.2mm; }
  .unit { color: #5E5A6B; }
  .note { font-size: 8.5pt; color: #5E5A6B; margin-top: .6mm; }

  .box { margin-top: 5mm; border-radius: 3.5mm; padding: 3.6mm 5.5mm; break-inside: avoid; }
  .box.partial { background: #FFF4D0; font-weight: 600; }
  table.open { width: 100%; border-collapse: collapse; margin-top: 3mm; font-weight: 400; }
  .open th { text-align: left; font-size: 7pt; font-weight: 700; text-transform: uppercase; letter-spacing: .09em; color: #6B4A00; padding: 0 0 1.2mm; }
  .open td { padding: 1.3mm 0; border-top: .25mm solid #EBD9A0; vertical-align: top; }
  .open .code { width: 27mm; font-weight: 600; } .open .qty { text-align: right; white-space: nowrap; width: 26mm; font-weight: 600; }
  .open .ord { color: #5E5A6B; font-size: 8.5pt; }
  .open .exp { width: 34mm; white-space: nowrap; }
  .box.remarks { background: #F6F4F3; white-space: pre-line; }
  .thanks { margin-top: 8mm; break-inside: avoid; }
  .thanks b { display: block; font: 600 14pt/1.2 Jost, Montserrat, Arial, sans-serif; color: #261442; margin-bottom: 1.2mm; }
  .thanks span { color: #5E5A6B; }

  /* Staat onderaan op elke pagina. */
  .foot { position: fixed; left: 15mm; right: 15mm; bottom: 9mm; border-top: .25mm solid #C9C8E6; padding-top: 2.4mm; display: flex; justify-content: space-between; gap: 6mm; font-size: 7.5pt; color: #5E5A6B; }
  .foot b { color: #261442; font-weight: 600; }
  @media screen { body { background: #e9e7ee; } table.page { background: #fff; width: 210mm; min-height: 297mm; margin: 6mm auto; } .foot { position: static; margin: -17mm auto 0; width: 180mm; } }
</style></head>
<body>
<table class="page">
<thead><tr><td><div class="sp-top"></div></td></tr></thead>
<tfoot><tr><td><div class="sp-bot"></div></td></tr></tfoot>
<tbody><tr><td><div class="wrap">

<div class="head">
  <div class="logos"><div class="logo">${logo.svg('#261442')}</div><img class="vitiq" src="/vitiq-logo.png" alt="VITIQ"></div>
  <div class="title"><h1>Pakbon</h1><span class="pill">${esc(title)}</span></div>
</div>
<div class="bar"><i></i></div>

<div class="cards">
  <div class="card">
    <div class="label">Afleveradres</div>
    <div class="name">${esc(r.name)}</div>
    <div class="addr">${address}</div>
  </div>
  <div class="card">
    <div class="label">Gegevens</div>
    <dl>${data}</dl>
  </div>
</div>

<table class="lines">
  <colgroup><col class="c1"><col><col class="c3"><col class="c4"><col class="c5"></colgroup>
  <thead><tr><th>Artikel</th><th>Omschrijving</th><th class="qty">Besteld</th><th class="qty">Geleverd</th><th>Eenheid</th></tr></thead>
  <tbody>${rows}</tbody>
</table>

${partial ? `<div class="box partial">Let op: dit is een deellevering. Niet alles van je bestelling zit in deze zending.${open.length ? `
  <table class="open"><tr><th colspan="2">Nog te leveren</th>${dated ? '<th class="exp">Verwacht</th>' : ''}<th class="qty">Aantal</th></tr>${open.map((l) => `<tr><td class="code">${esc(l.itemCode)}</td><td>${esc(l.description)}${bundle && l.salesOrderNumber ? ` <span class="ord">order ${esc(l.salesOrderNumber)}</span>` : ''}</td>${dated ? `<td class="exp">${esc(dayMonth(l.expected))}</td>` : ''}<td class="qty">${esc(num(l.remaining))}${l.unit ? ` ${esc(l.unit)}` : ''}</td></tr>`).join('')}</table>` : ''}</div>` : ''}
${d.remarks ? `<div class="box remarks"><div class="label">Opmerking</div>${esc(d.remarks)}</div>` : ''}

<div class="thanks">
  <b>Bedankt voor je bestelling!</b>
  <span>Controleer alsjeblieft deze zending bij ontvangst. Klopt er iets niet? Vervelend, maar dan lossen wij het op! ${[contactMail ? `Mail naar ${esc(contactMail)} en noem ${esc(orderRef)}` : '', contactPhone ? `bel ${esc(contactPhone)}` : ''].filter(Boolean).join(', of ') || 'Neem contact met ons op'}.</span>
</div>

</div></td></tr></tbody>
</table>
<div class="foot"><div><b>${senderLine}</b></div><div>${contactLine}</div></div>
<script>
  // Eerst de lettertypen, dan printen. Lukt laden niet binnen 2 seconden, dan print hij met het reservelettertype.
  window.addEventListener('load', function () {
    var done = false;
    function go() { if (done) return; done = true; setTimeout(function () { window.print(); }, 100); }
    try {
      var f = document.fonts, want = ['400 10pt Montserrat', '600 10pt Montserrat', '700 10pt Montserrat', '600 10pt Jost'];
      Promise.all(want.map(function (w) { return f.load(w); })).then(function () { return f.ready; }).then(go, go);
    } catch (e) { go(); }
    setTimeout(go, 2000);
  });
</script>
</body></html>`;
}

module.exports = { render };
