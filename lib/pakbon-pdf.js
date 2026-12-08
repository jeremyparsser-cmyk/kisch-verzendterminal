// Pakbon als pdf: de bijlage bij de track & trace-mail, zodat de klant hem kan afdrukken.
// Zelfde inhoud als de geprinte pakbon (lib/pakbon.js), in de huisstijl van Kisch.
const logo = require('./logo');
const cfg = require('./config');

const PURPLE = '#261442';
const BLUE = '#4F56A6';
const TINT = '#EEEDF8';
const INK = '#120624';
const MUTED = '#5E5E5E';
const LINE = '#D8D6E8';

// De ingebouwde lettertypen kennen alleen West-Europese tekens. Al het andere wordt een vraagteken,
// anders komt er onleesbare tekst in de pdf.
const EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
const safe = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, (c) => (EXTRA.includes(c) ? c : '?'));
const num = (n) => (Number.isInteger(Number(n)) ? String(Number(n)) : String(n ?? '').replace('.', ','));

function drawLogo(doc, x, y, width) {
  const k = width / logo.width;
  doc.save().translate(x, y).scale(k);
  for (const d of logo.paths) doc.path(d).fill(logo.color);
  for (const p of logo.polygons) {
    const pts = [];
    for (let i = 0; i < p.length; i += 2) pts.push([p[i], p[i + 1]]);
    doc.polygon(...pts).fill(logo.color);
  }
  doc.restore();
  return (logo.height * width) / logo.width;
}

// Geeft een Buffer met de pdf terug.
function build(d, sender, { trackingNumbers = [] } = {}) {
  return new Promise((resolve, reject) => {
    // Pas hier laden: als de pdf-bibliotheek niet start, mag dat de terminal zelf niet tegenhouden.
    const PDFDocument = require('pdfkit');
    const M = 42;
    const doc = new PDFDocument({ size: 'A4', margins: { top: M, bottom: 60, left: M, right: M }, bufferPages: true, info: { Title: `Pakbon ${d.deliveryNumber}`, Author: safe(sender.name) } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width - 2 * M;
    const bottom = () => doc.page.height - doc.page.margins.bottom;
    const r = d.receiver || {};

    // Kop: logo links, afzender rechts
    const logoH = drawLogo(doc, M, M, 120);
    doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(safe(sender.name), M, M, { width: W, align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor(MUTED);
    for (const line of [[sender.addressLine1, sender.houseNo].filter(Boolean).join(' '), [sender.zipCode, sender.city].filter(Boolean).join(' '), sender.phone, sender.email]) {
      if (line) doc.text(safe(line), { width: W, align: 'right' });
    }
    let y = Math.max(M + logoH, doc.y) + 14;
    doc.rect(M, y, W, 3).fill(PURPLE);
    y += 22;

    doc.font('Helvetica-Bold').fontSize(24).fillColor(PURPLE).text('Pakbon', M, y);
    doc.font('Helvetica').fontSize(11).fillColor(MUTED).text(`Levering ${safe(d.deliveryNumber)}`, M, doc.y + 2);
    y = doc.y + 18;

    // Twee blokken: afleveradres en gegevens
    const half = (W - 24) / 2;
    const label = (text, x, yy) => doc.font('Helvetica-Bold').fontSize(8).fillColor(BLUE).text(text.toUpperCase(), x, yy, { characterSpacing: 0.6 });
    label('Afleveradres', M, y);
    doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text(safe(r.name), M, doc.y + 4, { width: half });
    doc.font('Helvetica').fontSize(11);
    for (const line of [r.contact ? `T.a.v. ${r.contact}` : '', [r.street, r.houseNo].filter(Boolean).join(' '), r.addressLine2, [r.zipCode, r.city].filter(Boolean).join(' '), r.country && r.country !== 'NL' ? r.country : '']) {
      if (line) doc.text(safe(line), { width: half });
    }
    const leftEnd = doc.y;

    const x2 = M + half + 24;
    label('Gegevens', x2, y);
    let yy = doc.y + 4;
    const date = new Date(d.deliveryDate || Date.now()).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Amsterdam' });
    const tracking = trackingNumbers.length ? trackingNumbers.join(', ') : d.trackingNumber && !cfg.profiles.some((p) => p.mark === d.trackingNumber) ? d.trackingNumber : '';
    for (const [k, v] of [['Datum', date], ['Verkooporder', d.salesOrderNumber], ['Klantnummer', d.customerCode], ['Referentie', d.description], ['Track & trace', tracking]]) {
      if (!v) continue;
      doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(k, x2, yy, { width: 78 });
      doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(safe(v), x2 + 82, yy, { width: half - 82 });
      yy = doc.y + 3;
    }
    y = Math.max(leftEnd, yy) + 22;

    // Regels
    const cols = [
      { key: 'itemCode', title: 'Artikel', w: 100 },
      { key: 'description', title: 'Omschrijving', w: W - 100 - 62 - 68 - 70 },
      { key: 'ordered', title: 'Besteld', w: 62, align: 'right' },
      { key: 'delivered', title: 'Geleverd', w: 68, align: 'right' },
      { key: 'unit', title: 'Eenheid', w: 70, pad: 10 },
    ];
    const head = () => {
      doc.rect(M, y, W, 22).fill(TINT);
      let x = M;
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor(PURPLE);
      for (const c of cols) {
        doc.text(c.title.toUpperCase(), x + 6 + (c.pad || 0), y + 7, { width: c.w - 12 - (c.pad || 0), align: c.align || 'left', characterSpacing: 0.4, lineBreak: false });
        x += c.w;
      }
      y += 22;
    };
    head();
    for (const l of d.lines) {
      const cells = {
        itemCode: safe(l.itemCode),
        description: safe(l.description) + (l.notes ? `\n${safe(l.notes)}` : ''),
        ordered: num(l.ordered),
        delivered: num(l.delivered),
        unit: safe(l.unit),
      };
      doc.font('Helvetica').fontSize(10);
      const h = Math.max(doc.heightOfString(cells.itemCode, { width: cols[0].w - 12 }), doc.heightOfString(cells.description, { width: cols[1].w - 12 })) + 12;
      if (y + h > bottom()) {
        doc.addPage();
        y = M;
        head();
      }
      let x = M;
      for (const c of cols) {
        const short = c.key === 'delivered' && Number(l.delivered) < Number(l.ordered);
        doc.font(c.key === 'delivered' ? 'Helvetica-Bold' : 'Helvetica').fontSize(10).fillColor(short ? '#8A4B00' : INK);
        doc.text(cells[c.key], x + 6 + (c.pad || 0), y + 6, { width: c.w - 12 - (c.pad || 0), align: c.align || 'left' });
        x += c.w;
      }
      y += h;
      doc.moveTo(M, y).lineTo(M + W, y).lineWidth(0.5).strokeColor(LINE).stroke();
    }

    if (d.remarks) {
      const text = safe(d.remarks);
      doc.font('Helvetica').fontSize(10);
      const h = doc.heightOfString(text, { width: W - 24 }) + 34;
      if (y + 16 + h > bottom()) { doc.addPage(); y = M - 16; }
      y += 16;
      doc.roundedRect(M, y, W, h, 6).fill(TINT);
      label('Opmerking', M + 12, y + 10);
      doc.font('Helvetica').fontSize(10).fillColor(INK).text(text, M + 12, y + 23, { width: W - 24 });
    }

    // Voettekst en paginanummers op elke pagina
    const pages = doc.bufferedPageRange();
    for (let i = 0; i < pages.count; i++) {
      doc.switchToPage(pages.start + i);
      const fy = doc.page.height - 44;
      doc.page.margins.bottom = 0; // anders begint pdfkit een nieuwe pagina bij tekst onder de marge
      doc.moveTo(M, fy - 8).lineTo(M + W, fy - 8).lineWidth(0.5).strokeColor(LINE).stroke();
      doc.font('Helvetica').fontSize(8.5).fillColor(MUTED);
      doc.text(`Controleer de zending bij ontvangst. Klopt er iets niet? Neem contact met ons op en noem levernummer ${safe(d.deliveryNumber)}.`, M, fy, { width: W - 70, lineBreak: false });
      doc.text(`Pagina ${i + 1} van ${pages.count}`, M, fy, { width: W, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

module.exports = { build, safe };
