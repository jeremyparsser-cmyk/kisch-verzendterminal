// Pakbon als printbare A4-pagina. Print zichzelf zodra hij geladen is.
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const num = (n) => (Number.isInteger(n) ? String(n) : String(n ?? '').replace('.', ','));

function render(d, sender) {
  const r = d.receiver || {};
  const date = new Date(d.deliveryDate || Date.now()).toLocaleDateString('nl-NL', { day: '2-digit', month: 'long', year: 'numeric' });
  const rows = d.lines
    .map(
      (l) => `<tr>
        <td class="mono">${esc(l.itemCode)}</td>
        <td>${esc(l.description)}${l.notes ? `<div class="note">${esc(l.notes)}</div>` : ''}</td>
        <td class="r">${esc(num(l.ordered))}</td>
        <td class="r b">${esc(num(l.delivered))}</td>
        <td>${esc(l.unit)}</td>
      </tr>`
    )
    .join('');

  return `<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><title>Pakbon ${esc(d.deliveryNumber)}</title>
<style>
  @page { size: A4; margin: 16mm 15mm; }
  * { box-sizing: border-box; }
  body { font: 11pt/1.4 Arial, Helvetica, sans-serif; color: #111; margin: 0; }
  header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #111; padding-bottom: 10px; }
  h1 { font-size: 22pt; margin: 0; }
  .sender { text-align: right; font-size: 9.5pt; color: #333; }
  .sender b { font-size: 11pt; color: #111; }
  .blocks { display: flex; gap: 30px; margin: 18px 0 14px; }
  .blocks > div { flex: 1; }
  .label { font-size: 8.5pt; text-transform: uppercase; letter-spacing: .06em; color: #555; margin-bottom: 3px; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 2px 14px; margin: 0; }
  dt { color: #555; } dd { margin: 0; font-weight: bold; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th { text-align: left; font-size: 8.5pt; text-transform: uppercase; letter-spacing: .05em; color: #555; border-bottom: 1px solid #111; padding: 6px 6px; }
  td { padding: 7px 6px; border-bottom: 1px solid #ccc; vertical-align: top; }
  .r { text-align: right; } .b { font-weight: bold; }
  .mono { font-family: "Courier New", monospace; white-space: nowrap; }
  .note { font-size: 9pt; color: #555; }
  .remarks { margin-top: 14px; padding: 8px 10px; border: 1px solid #999; }
  footer { margin-top: 22px; font-size: 9pt; color: #555; }
</style></head>
<body>
<header>
  <div><h1>Pakbon</h1><div>Levering ${esc(d.deliveryNumber)}</div></div>
  <div class="sender"><b>${esc(sender.name)}</b><br>${esc(sender.addressLine1)} ${esc(sender.houseNo)}<br>${esc(sender.zipCode)} ${esc(sender.city)}${sender.phone ? `<br>${esc(sender.phone)}` : ''}${sender.email ? `<br>${esc(sender.email)}` : ''}</div>
</header>
<div class="blocks">
  <div>
    <div class="label">Afleveradres</div>
    <b>${esc(r.name)}</b><br>
    ${r.contact ? `T.a.v. ${esc(r.contact)}<br>` : ''}
    ${esc(r.street)} ${esc(r.houseNo)}<br>
    ${r.addressLine2 ? `${esc(r.addressLine2)}<br>` : ''}
    ${esc(r.zipCode)} ${esc(r.city)}${r.country && r.country !== 'NL' ? `<br>${esc(r.country)}` : ''}
  </div>
  <div>
    <div class="label">Gegevens</div>
    <dl>
      <dt>Datum</dt><dd>${esc(date)}</dd>
      ${d.salesOrderNumber ? `<dt>Verkooporder</dt><dd>${esc(d.salesOrderNumber)}</dd>` : ''}
      ${d.customerCode ? `<dt>Klantnummer</dt><dd>${esc(d.customerCode)}</dd>` : ''}
      ${d.description ? `<dt>Uw referentie</dt><dd>${esc(d.description)}</dd>` : ''}
      ${d.trackingNumber ? `<dt>Track &amp; trace</dt><dd>${esc(d.trackingNumber)}</dd>` : ''}
    </dl>
  </div>
</div>
<table>
  <thead><tr><th>Artikel</th><th>Omschrijving</th><th class="r">Besteld</th><th class="r">Geleverd</th><th>Eenheid</th></tr></thead>
  <tbody>${rows}</tbody>
</table>
${d.remarks ? `<div class="remarks"><div class="label">Opmerking</div>${esc(d.remarks)}</div>` : ''}
<footer>Controleer de zending bij ontvangst. Klopt er iets niet? Neem contact met ons op en noem dit levernummer.</footer>
<script>window.addEventListener('load', function () { setTimeout(function () { window.print(); }, 150); });</script>
</body></html>`;
}

module.exports = { render };
