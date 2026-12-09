// Pakbon als pdf: de bijlage bij de track & trace-mail, zodat de klant hem kan afdrukken.
// Zelfde inhoud en opmaak als de geprinte pakbon (lib/pakbon.js), in de huisstijl van Kisch.
const path = require('path');
const logo = require('./logo');
const cfg = require('./config');
const { dayMonth } = require('./dates');

const PURPLE = '#261442';
const YELLOW = '#FCDA63';
const BLUE = '#4F56A6';
const CARD = '#F6F4F3';
const WARN = '#FFF4D0';
const INK = '#120624';
const MUTED = '#5E5A6B';
const LINE = '#DDDBEC';
const LILAC = '#C9C8E6';

const MM = 72 / 25.4;
// Dezelfde lettertypen als de geprinte pakbon, hier als ttf: de pdf-bibliotheek kan woff2 niet inbedden.
const FONTS = path.join(__dirname, 'fonts');
const VITIQ = path.join(__dirname, '..', 'public', 'vitiq-logo.png');
const COUNTRIES = { BE: 'België', DE: 'Duitsland', FR: 'Frankrijk', LU: 'Luxemburg', GB: 'Verenigd Koninkrijk', AT: 'Oostenrijk', DK: 'Denemarken', ES: 'Spanje', IT: 'Italië', SE: 'Zweden', PL: 'Polen', CH: 'Zwitserland', IE: 'Ierland', PT: 'Portugal' };

// De lettertypen in de pdf kennen alleen West-Europese tekens. Al het andere wordt een vraagteken,
// anders komt er onleesbare tekst in de pdf.
const EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
const safe = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, (c) => (EXTRA.includes(c) ? c : '?'));
const num = (n) => (Number.isInteger(Number(n)) ? String(Number(n)) : String(n ?? '').replace('.', ','));
const list = (xs, last = 'en') => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} ${last} ${xs[xs.length - 1]}` : String(xs[0] ?? ''));

function drawLogo(doc, x, y, width) {
  const k = width / logo.width;
  doc.save().translate(x, y).scale(k);
  for (const d of logo.paths) doc.path(d).fill(PURPLE);
  for (const p of logo.polygons) {
    const pts = [];
    for (let i = 0; i < p.length; i += 2) pts.push([p[i], p[i + 1]]);
    doc.polygon(...pts).fill(PURPLE);
  }
  doc.restore();
  return (logo.height * width) / logo.width;
}

// Montserrat en Jost uit public/fonts. Lukt laden niet, dan de ingebouwde lettertypen: de pdf moet er altijd komen.
function fonts(doc) {
  try {
    doc.registerFont('regular', path.join(FONTS, 'montserrat-latin-400-normal.ttf'));
    doc.registerFont('semi', path.join(FONTS, 'montserrat-latin-600-normal.ttf'));
    doc.registerFont('bold', path.join(FONTS, 'montserrat-latin-700-normal.ttf'));
    doc.registerFont('head', path.join(FONTS, 'jost-latin-600-normal.ttf'));
    doc.font('regular');
    return { regular: 'regular', semi: 'semi', bold: 'bold', head: 'head' };
  } catch (err) {
    return { regular: 'Helvetica', semi: 'Helvetica-Bold', bold: 'Helvetica-Bold', head: 'Helvetica-Bold' };
  }
}

// Geeft een Buffer met de pdf terug.
function build(d, sender, { trackingNumbers = [] } = {}) {
  return new Promise((resolve, reject) => {
    // Pas hier laden: als de pdf-bibliotheek niet start, mag dat de terminal zelf niet tegenhouden.
    const PDFDocument = require('pdfkit');
    const M = 15 * MM;
    const TOP = 13 * MM;
    const bundle = Array.isArray(d.bundle) && d.bundle.length > 1 ? d.bundle : null;
    const title = bundle ? `Leveringen ${list(bundle.map((b) => b.deliveryNumber))}` : `Levering ${d.deliveryNumber}`;
    const doc = new PDFDocument({ size: 'A4', margins: { top: TOP, bottom: 21 * MM, left: M, right: M }, bufferPages: true, info: { Title: `Pakbon ${bundle ? bundle.map((b) => b.deliveryNumber).join('+') : d.deliveryNumber}`, Author: safe(sender.name) } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const F = fonts(doc);

    const W = doc.page.width - 2 * M;
    const bottom = () => doc.page.height - doc.page.margins.bottom;
    const r = d.receiver || {};
    const label = (text, x, y) => doc.font(F.bold).fontSize(7).fillColor(BLUE).text(text.toUpperCase(), x, y, { characterSpacing: 0.6, lineBreak: false });

    // Kop: logo's links, titel met het levernummer rechts
    const logoW = 46 * MM;
    const logoH = drawLogo(doc, M, TOP, logoW);
    const lettersH = 11.4 * MM; // de letters KISCH, zonder "sinds 1895"
    const vx = M + logoW + 7 * MM;
    doc.moveTo(vx, TOP).lineTo(vx, TOP + lettersH).lineWidth(0.85).strokeColor(LILAC).stroke();
    try {
      doc.image(VITIQ, vx + 7 * MM, TOP, { height: lettersH });
    } catch (err) {
      /* zonder VITIQ-logo is de pakbon ook goed */
    }
    doc.font(F.head).fontSize(27).fillColor(PURPLE).text('Pakbon', M, TOP - 6, { width: W, align: 'right', lineBreak: false });
    doc.font(F.bold).fontSize(10);
    const pillW = Math.min(doc.widthOfString(safe(title)) + 8.8 * MM, W * 0.55);
    const pillY = TOP + 9.5 * MM;
    doc.roundedRect(M + W - pillW, pillY, pillW, 6.6 * MM, 3.3 * MM).fill(YELLOW);
    doc.fillColor(PURPLE).text(safe(title), M + W - pillW, pillY + 1.75 * MM, { width: pillW, align: 'center', lineBreak: false, ellipsis: true });

    let y = TOP + Math.max(logoH, 16.5 * MM) + 5.5 * MM;
    doc.roundedRect(M, y, W, 1.1 * MM, 0.55 * MM).fill(PURPLE);
    doc.roundedRect(M, y, 24 * MM, 1.1 * MM, 0.55 * MM).fill(YELLOW);
    y += 1.1 * MM + 6.5 * MM;

    // Twee vlakken: afleveradres en gegevens
    const gap = 6 * MM;
    const half = (W - gap) / 2;
    const pad = 5.5 * MM;
    const address = [
      r.contact ? `T.a.v. ${r.contact}` : '',
      [r.street, r.houseNo].filter(Boolean).join(' '),
      r.addressLine2,
      [r.zipCode, r.city].filter(Boolean).join(' '),
      r.country && r.country !== 'NL' ? COUNTRIES[r.country] || r.country : '',
    ].filter(Boolean);
    const date = new Date(d.deliveryDate || Date.now()).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Amsterdam' });
    const own = cfg.profiles.find((p) => p.mark && p.mark === d.trackingNumber);
    const tracking = trackingNumbers.length ? trackingNumbers.join(', ') : own ? '' : d.trackingNumber || '';
    const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
    const orderedBy = [d.orderedByContact, !d.orderedByContact || !same(d.orderedBy, r.name) ? d.orderedBy : ''].filter(Boolean).join(', ');
    const orders = bundle ? [...new Set(bundle.map((b) => b.salesOrderNumber).filter(Boolean))] : [];
    // De omschrijving van de order is interne communicatie en komt niet op de pakbon.
    const data = [
      ['Datum', date],
      ['Besteld door', orderedBy],
      bundle ? ['Verkooporders', list(orders)] : ['Verkooporder', d.salesOrderNumber],
      ['Klantnummer', d.customerCode],
      ['Je referentie', bundle ? '' : d.yourRef],
      own ? ['Verzending', own.label] : ['Track & trace', tracking],
    ].filter(([, v]) => v);

    const keyW = 26 * MM;
    const valW = half - 2 * pad - keyW - 3 * MM;
    doc.font(F.semi).fontSize(9.5);
    const dataH = data.reduce((h, [, v]) => h + doc.heightOfString(safe(v), { width: valW }) + 2.6, 0);
    doc.font(F.bold).fontSize(11);
    const nameH = doc.heightOfString(safe(r.name), { width: half - 2 * pad });
    doc.font(F.regular).fontSize(10.5);
    const addrH = address.reduce((h, a) => h + doc.heightOfString(safe(a), { width: half - 2 * pad }), 0);
    const cardH = 4.5 * MM + 12 + Math.max(nameH + addrH, dataH) + 5 * MM;
    doc.roundedRect(M, y, half, cardH, 3.5 * MM).fill(CARD);
    doc.roundedRect(M + half + gap, y, half, cardH, 3.5 * MM).fill(CARD);

    label('Afleveradres', M + pad, y + 4.5 * MM);
    doc.font(F.bold).fontSize(11).fillColor(INK).text(safe(r.name), M + pad, y + 4.5 * MM + 12, { width: half - 2 * pad });
    doc.font(F.regular).fontSize(10.5);
    for (const a of address) doc.text(safe(a), { width: half - 2 * pad });

    const x2 = M + half + gap + pad;
    label('Gegevens', x2, y + 4.5 * MM);
    let yy = y + 4.5 * MM + 12;
    for (const [k, v] of data) {
      doc.font(F.regular).fontSize(9.5).fillColor(MUTED).text(k, x2, yy, { width: keyW, lineBreak: false });
      doc.font(F.semi).fontSize(9.5).fillColor(INK).text(safe(v), x2 + keyW + 3 * MM, yy, { width: valW });
      yy = doc.y + 2.6;
    }
    y += cardH + 7 * MM;

    // Regels
    const cols = [
      { key: 'itemCode', title: 'Artikel', w: 27 * MM },
      { key: 'description', title: 'Omschrijving', w: W - (27 + 18 + 19.5 + 21) * MM },
      { key: 'ordered', title: 'Besteld', w: 18 * MM, align: 'right' },
      { key: 'delivered', title: 'Geleverd', w: 19.5 * MM, align: 'right' },
      { key: 'unit', title: 'Eenheid', w: 21 * MM },
    ];
    const cp = 3.2 * MM;
    const head = () => {
      const h = 8.2 * MM;
      doc.roundedRect(M, y, W, h, 2.5 * MM).fill(PURPLE);
      let x = M;
      doc.font(F.bold).fontSize(7).fillColor('#FFFFFF');
      for (const c of cols) {
        // Rechts uitgelijnde koppen mogen naar links uitlopen; anders breekt "GELEVERD" af.
        const over = c.align === 'right' ? 12 * MM : 0;
        doc.text(c.title.toUpperCase(), x + cp - over, y + h / 2 - 3.3, { width: c.w - 2 * cp + over, align: c.align || 'left', characterSpacing: 0.6, lineBreak: false });
        x += c.w;
      }
      y += h;
    };
    const room = (h) => {
      if (y + h <= bottom()) return;
      doc.addPage();
      y = TOP;
      head();
    };
    const groupRow = (b) => {
      const h = 7.2 * MM;
      room(h + 10 * MM); // een orderkop niet los onderaan de pagina
      doc.rect(M, y, W, h).fill(CARD);
      const name = b.salesOrderNumber ? `Order ${b.salesOrderNumber}` : `Levering ${b.deliveryNumber}`;
      doc.font(F.bold).fontSize(9).fillColor(PURPLE).text(safe(name), M + cp, y + h / 2 - 4.6, { lineBreak: false, continued: Boolean(b.yourRef) });
      if (b.yourRef) doc.font(F.regular).fillColor(INK).text(`   ·   je referentie ${safe(b.yourRef)}`, { lineBreak: false });
      doc.font(F.regular).fontSize(8).fillColor(MUTED).text(`levering ${safe(b.deliveryNumber)}`, M, y + h / 2 - 4, { width: W - cp, align: 'right', lineBreak: false });
      y += h;
    };
    const lineRow = (l) => {
      const cells = { itemCode: safe(l.itemCode), description: safe(l.description), ordered: num(l.ordered), delivered: num(l.delivered), unit: safe(l.unit) };
      const notes = l.notes ? safe(l.notes) : '';
      doc.font(F.semi).fontSize(9.5);
      const codeH = doc.heightOfString(cells.itemCode, { width: cols[0].w - 2 * cp });
      doc.font(F.regular).fontSize(9.5);
      let descH = doc.heightOfString(cells.description, { width: cols[1].w - 2 * cp });
      if (notes) descH += doc.fontSize(8.5).heightOfString(notes, { width: cols[1].w - 2 * cp }) + 1.5;
      const vpad = 2.5 * MM;
      const h = Math.max(codeH, descH) + 2 * vpad;
      room(h);
      const short = Number(l.delivered) < Number(l.ordered);
      let x = M;
      for (const c of cols) {
        const tx = x + cp;
        const tw = c.w - 2 * cp;
        if (c.key === 'itemCode') doc.font(F.semi).fontSize(9.5).fillColor(INK).text(cells.itemCode, tx, y + vpad, { width: tw });
        else if (c.key === 'description') {
          doc.font(F.regular).fontSize(9.5).fillColor(INK).text(cells.description, tx, y + vpad, { width: tw });
          if (notes) doc.fontSize(8.5).fillColor(MUTED).text(notes, tx, doc.y + 1.5, { width: tw });
        } else if (c.key === 'delivered') {
          doc.font(F.bold).fontSize(9.5);
          if (short) {
            // Minder geleverd dan besteld: gele markering om het aantal.
            const w = doc.widthOfString(cells.delivered) + 4.4 * MM;
            doc.roundedRect(tx + tw - w + 2.2 * MM, y + vpad - 1.6, w, 13.4, 6.7).fill(YELLOW);
          }
          doc.fillColor(INK).text(cells.delivered, tx, y + vpad, { width: tw, align: 'right', lineBreak: false });
        } else doc.font(F.regular).fontSize(9.5).fillColor(c.key === 'unit' ? MUTED : INK).text(cells[c.key], tx, y + vpad, { width: tw, align: c.align || 'left', lineBreak: false });
        x += c.w;
      }
      y += h;
      doc.moveTo(M, y).lineTo(M + W, y).lineWidth(0.7).strokeColor(LINE).stroke();
    };

    head();
    if (bundle) {
      for (const b of bundle) {
        groupRow(b);
        d.lines.filter((l) => String(l.deliveryNumber) === String(b.deliveryNumber)).forEach(lineRow);
      }
    } else d.lines.forEach(lineRow);

    const box = (text, color, heading) => {
      doc.font(heading ? F.regular : F.semi).fontSize(9.5);
      const h = doc.heightOfString(text, { width: W - 2 * pad }) + 7.2 * MM + (heading ? 11 : 0);
      if (y + 5 * MM + h > bottom()) { doc.addPage(); y = TOP - 5 * MM; }
      y += 5 * MM;
      doc.roundedRect(M, y, W, h, 3.5 * MM).fill(color);
      if (heading) label(heading, M + pad, y + 3.6 * MM);
      doc.font(heading ? F.regular : F.semi).fontSize(9.5).fillColor(INK).text(text, M + pad, y + 3.6 * MM + (heading ? 11 : 0), { width: W - 2 * pad });
      y += h;
    };
    const open = Array.isArray(d.backorder) ? d.backorder : [];
    if (open.length || d.lines.some((l) => Number(l.delivered) < Number(l.ordered))) {
      const rows = open.map((l) => `${safe(l.itemCode)}   ${safe(l.description)}${bundle && l.salesOrderNumber ? ` (order ${l.salesOrderNumber})` : ''}:  ${num(l.remaining)}${l.unit ? ` ${safe(l.unit)}` : ''}${l.expected ? `, verwacht ${dayMonth(l.expected)}` : ''}`);
      box(['Let op: dit is een deellevering. Niet alles van je bestelling zit in deze zending.', ...(rows.length ? ['', 'Nog te leveren:', ...rows] : [])].join('\n'), WARN);
    }
    if (d.remarks) box(String(d.remarks).split('\n').map(safe).filter(Boolean).join('\n'), CARD, 'Opmerking');

    // Bedankje met de contactgegevens. De klant kent zijn ordernummer, niet ons levernummer.
    const orderRef = bundle
      ? (orders.length ? `ordernummer ${list(orders, 'of')}` : 'het ordernummer')
      : d.salesOrderNumber ? `ordernummer ${d.salesOrderNumber}` : `levernummer ${d.deliveryNumber}`;
    const contact = [cfg.pakbon.email ? `Mail naar ${cfg.pakbon.email} en noem ${orderRef}` : '', cfg.pakbon.phone ? `bel ${cfg.pakbon.phone}` : ''].filter(Boolean).join(', of ') || 'Neem contact met ons op';
    const thanks = safe(`Controleer alsjeblieft deze zending bij ontvangst. Klopt er iets niet? Vervelend, maar dan lossen wij het op! ${contact}.`);
    doc.font(F.regular).fontSize(9.5);
    const th = 22 + doc.heightOfString(thanks, { width: W });
    if (y + 8 * MM + th > bottom()) { doc.addPage(); y = TOP - 8 * MM; }
    y += 8 * MM;
    doc.font(F.head).fontSize(14).fillColor(PURPLE).text('Bedankt voor je bestelling!', M, y, { lineBreak: false });
    doc.font(F.regular).fontSize(9.5).fillColor(MUTED).text(thanks, M, y + 22, { width: W });

    // Voettekst en paginanummers op elke pagina
    const senderLine = [sender.name, [sender.addressLine1, sender.houseNo].filter(Boolean).join(' '), [sender.zipCode, sender.city].filter(Boolean).join(' ')].filter(Boolean).map(safe).join('  ·  ');
    const contactLine = [cfg.pakbon.phone, cfg.pakbon.email, sender.website].filter(Boolean).map(safe).join('  ·  ');
    const pages = doc.bufferedPageRange();
    for (let i = 0; i < pages.count; i++) {
      doc.switchToPage(pages.start + i);
      doc.page.margins.bottom = 0; // anders begint pdfkit een nieuwe pagina bij tekst onder de marge
      const fy = doc.page.height - 9 * MM - 9;
      doc.moveTo(M, fy - 2.4 * MM).lineTo(M + W, fy - 2.4 * MM).lineWidth(0.7).strokeColor(LILAC).stroke();
      doc.font(F.semi).fontSize(7.5).fillColor(PURPLE).text(senderLine, M, fy, { width: W * 0.6, lineBreak: false });
      const right = pages.count > 1 ? `${contactLine}  ·  pagina ${i + 1} van ${pages.count}` : contactLine;
      doc.font(F.regular).fontSize(7.5).fillColor(MUTED).text(right, M, fy, { width: W, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

module.exports = { build, safe };
