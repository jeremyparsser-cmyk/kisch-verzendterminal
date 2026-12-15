// Snelle controle van de losse onderdelen. Draai met: npm test
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'vt-test-'));
const assert = require('assert');
const { splitStreet, formatZip } = require('../lib/address');
const { buildShipment } = require('../lib/nshift');
const cfg = require('../lib/config');

const cases = [
  ['Karperweg 41', 'Karperweg', '41'],
  ['Industrieweg 12 A', 'Industrieweg', '12 A'],
  ['Plein 1945 12-B', 'Plein 1945', '12-B'],
  ['Laan van Nieuw Oost-Indië 133F', 'Laan van Nieuw Oost-Indië', '133F'],
  ['12 Rue de la Paix', 'Rue de la Paix', '12'],
  ['Postbus 123', 'Postbus', '123'],
  ['Dorpsstraat', 'Dorpsstraat', ''],
  ['', '', ''],
];
for (const [input, street, houseNo] of cases) {
  assert.deepStrictEqual(splitStreet(input), { street, houseNo }, `adres: "${input}"`);
}

assert.strictEqual(formatZip('4561pg', 'NL'), '4561 PG');
assert.strictEqual(formatZip('1041 BC', 'NL'), '1041 BC');
assert.strictEqual(formatZip('3740', 'BE'), '3740');
assert.strictEqual(formatZip('', 'NL'), '');

const s = buildShipment({
  reference: 'GL1',
  profile: cfg.profiles.find((p) => p.code === 'PNA0'),
  receiver: { name: 'Test', street: 'Straat', houseNo: '1', zipCode: '1000 AA', city: 'Amsterdam', country: 'NL' },
  packages: [{ ...cfg.packageTypes[0], weight: 1.2 }, { ...cfg.packageTypes[1], weight: 2.3 }],
});
assert.strictEqual(s.carrier, 'PNA');
assert.strictEqual(s.serviceLevelTime, '3085');
assert.strictEqual(s.numberOfPackages, 2);
assert.strictEqual(s.measurements.weight, 3.5);
assert.deepStrictEqual(s.packages.map((p) => p.lineNo), [1, 2]);
assert.strictEqual(s.addresses.find((a) => a.type === 'RECV').houseNo, '1');
assert.strictEqual(cfg.profiles.find((p) => p.code === 'PNA3').serviceLevelTime, '3096');
assert.strictEqual(cfg.exact.writeback, true, 'terugschrijven staat standaard aan');
assert.strictEqual(cfg.carrierRule.single, cfg.defaultProfile);
assert.strictEqual(cfg.profiles.find((p) => p.code === cfg.carrierRule.single).serviceLevelTime, '3096', 'zakelijk gaat met 3096');
assert.strictEqual(cfg.profiles.find((p) => p.code === cfg.carrierRule.singleConsumer).serviceLevelTime, '3085', 'particulier gaat met 3085');
assert.deepStrictEqual(cfg.carrierRule.consumerCustomers, ['9294']);
// Omzetten van de BizBloqs-export naar Exact
const bb = require('./bizbloqs-naar-exact');
assert.strictEqual(bb.exactCode('A03-05-30-C', 'laatste'), 'A03-05-30C');
assert.strictEqual(bb.exactCode('A03-05-30-C', 'geen'), 'A030530C');
assert.strictEqual(bb.exactCode('ONTVANGST1', 'geen'), 'ONTVANGST1', 'codes die al passen blijven gelijk');
assert.strictEqual(bb.parseQuantity('12').value, 12);
assert.strictEqual(bb.parseQuantity('2,5').value, 2.5);
assert.ok(bb.parseQuantity('1.250').note, 'twijfelgeval wordt gemeld');
const sample = 'Item;Item Description;Location;Serial Number;Quantity;Unit\r\n'
  + 'ABC-1;"Lade; links";A03-05-30-C;;4;S\r\nABC-1;Lade;P01-02-20-B;;6;S\r\nXYZ;Knop;1;;3;S\r\nXYZ;Knop;1;;2;S\r\n';
const conv = bb.convert(bb.parseCsv(sample));
assert.deepStrictEqual(conv.locations.map((l) => l.code), ['1', 'A03-05-30C', 'P01-02-20B']);
assert.strictEqual(conv.stock.find((x) => x.item === 'XYZ').quantity, 5, 'dubbele regels worden opgeteld');
assert.strictEqual(conv.multi.length, 1);
assert.deepStrictEqual(conv.notes.odd, ['1']);
assert.strictEqual(conv.notes.clashes.length, 0);
const telling = bb.countRows(conv.stock, 'Karperweg', 'Test');
assert.deepStrictEqual(telling[0], ['Test', 'Karperweg', '', '', ''], 'eerste regel is alleen de kop van de telling');
assert.ok(telling.some((r) => r[2] === 'ABC-1' && r[3] === 'A03-05-30C' && r[4] === 4));
assert.ok(telling.some((r) => r[2] === 'ABC-1' && r[3] === '1' && r[4] === 0), 'standaardlocatie wordt leeggeteld');
assert.ok(telling.some((r) => r[2] === 'XYZ' && r[3] === '1' && r[4] === 5), 'wat in BizBloqs op locatie 1 ligt blijft daar');
assert.strictEqual(telling.filter((r) => r[2] === 'XYZ').length, 1);
// nShift-accounts: versleuteld bewaren, terminal gaat voor op de omgeving
const accounts = require('../lib/accounts');
const lastig = 'P@$$w0rd#1 "x" ${{y}} é';
assert.strictEqual(accounts.decrypt(accounts.encrypt(lastig)), lastig);
const stationX = { id: '9', name: 'Test', nshiftUser: 'env@x.nl', nshiftPass: 'env' };
assert.strictEqual(accounts.get(stationX).source, 'omgeving');
accounts.save('9', ' a@b.nl ', lastig);
assert.deepStrictEqual(accounts.get(stationX), { user: 'a@b.nl', pass: lastig, source: 'terminal' });
assert.ok(!require('fs').readFileSync(require('path').join(process.env.DATA_DIR, 'nshift-accounts.json'), 'utf8').includes('w0rd'), 'wachtwoord staat niet leesbaar op schijf');
assert.deepStrictEqual(accounts.summary(stationX), { id: '9', name: 'Test', user: 'a@b.nl', configured: true, source: 'terminal' });
accounts.remove('9');
assert.strictEqual(accounts.get({ id: '9', name: 'Test' }), null);
// Rem op de aanmeldcode: per adres en per pakstation
{
  let t = 0;
  const MIN = 60 * 1000;
  const th = require('../lib/throttle').create(undefined, () => t);
  for (let i = 0; i < 4; i++) assert.strictEqual(th.fail('1.1.1.1', '1'), '');
  assert.strictEqual(th.waitMs('1.1.1.1', '1'), 0, 'vier foute codes: nog niet op slot');
  assert.strictEqual(th.fail('1.1.1.1', '1'), 'ip', 'vijfde foute code zet het adres op slot');
  assert.strictEqual(th.waitMs('1.1.1.1', '1'), 15 * MIN);
  assert.strictEqual(th.waitMs('1.1.1.1', '2'), 15 * MIN, 'het adres staat op slot voor elk pakstation');
  assert.strictEqual(th.waitMs('2.2.2.2', '1'), 0, 'een ander adres mag nog');
  // Steeds een ander adres: na 10 foute codes gaat het pakstation zelf op slot.
  for (let i = 0; i < 4; i++) assert.strictEqual(th.fail(`9.9.9.${i}`, '1'), '');
  assert.strictEqual(th.fail('9.9.9.99', '1'), 'station', 'tiende foute code zet het pakstation op slot');
  assert.strictEqual(th.waitMs('3.3.3.3', '1'), 60 * MIN);
  assert.strictEqual(th.waitMs('3.3.3.3', '2'), 0, 'het andere pakstation blijft open');
  t += 61 * MIN;
  assert.strictEqual(th.waitMs('1.1.1.1', '1'), 0, 'na de wachttijd mag het weer');
  // Een goede code wist de teller van het adres, niet die van het pakstation.
  for (let i = 0; i < 4; i++) th.fail('4.4.4.4', '2');
  th.success('4.4.4.4');
  for (let i = 0; i < 4; i++) assert.strictEqual(th.fail('4.4.4.4', '2'), '');
  assert.strictEqual(th.waitMs('4.4.4.4', '2'), 0);
  assert.strictEqual(th.fail('5.5.5.5', '2'), '');
  assert.strictEqual(th.fail('6.6.6.6', '2'), 'station', 'de teller van het pakstation liep door');
  t += 3 * 60 * MIN;
  th.sweep();
  assert.strictEqual(th.size(), 0, 'oude tellers worden opgeruimd');
}
// Dubbel boeken: het eigen log telt, maar alleen binnen dezelfde administratie en omgeving
{
  const store = require('../lib/store');
  const demo = { division: '2045914', env: 'acceptatie' };
  store.appendLog({ ok: true, deliveryNumber: 34, tracking: '3SOUD' }); // regel van vóór de controle
  assert.strictEqual(store.bookedBefore(34, demo), null, 'oude regels zonder administratie tellen niet');
  store.appendLog({ ...demo, ok: false, deliveryNumber: 35, reference: 'GL35', error: 'fout' });
  assert.strictEqual(store.bookedBefore(35, demo), null, 'een mislukte poging telt niet');
  store.appendLog({ ...demo, ok: true, deliveryNumber: 35, reference: 'GL35-2', tracking: '3STEST1' });
  assert.strictEqual(store.bookedBefore('35', demo).tracking, '3STEST1');
  assert.strictEqual(store.bookedBefore(35, { division: '2168304', env: 'acceptatie' }), null, 'andere administratie');
  assert.strictEqual(store.bookedBefore(35, { division: '2045914', env: 'productie' }), null, 'andere nShift-omgeving');
  assert.strictEqual(store.attempts(35), 2, 'de referentie telt alle pogingen');
}
// Track & trace-mail: sjabloon invullen, deellevering, en geen HTML uit Exact of uit het sjabloon doorlaten
{
  const mail = require('../lib/mail');
  const sender = { name: 'J. Kisch & Zonen B.V.', addressLine1: 'Dukdalfweg', houseNo: '27', zipCode: '1041 BC', city: 'Amsterdam' };
  const vol = mail.render(mail.DEFAULTS, { ...mail.example(), sender });
  assert.strictEqual(vol.subject, 'Je bestelling 301881 is onderweg');
  assert.ok(vol.html.includes('Beste Mark Jansen,') && vol.html.includes('Volg je zending') && vol.html.includes('3SVOORBEELD0001'));
  assert.ok(vol.html.includes('>KISCH</td>') && vol.html.includes('SINDS 1895') && !vol.html.includes('<img'), 'het logo is tekst: plaatjes blokkeert Outlook');
  assert.ok(vol.html.includes('>VITIQ</td>'), 'VITIQ staat naast Kisch in de kop van de mail');
  assert.ok(!mail.render({ ...mail.DEFAULTS, brand2: '' }, { ...mail.example(), sender }).html.includes('VITIQ'), 'zonder tweede merk alleen Kisch');
  assert.ok(vol.html.includes('#261442') && vol.html.includes('#FCDA63'), 'kleuren van Kisch');
  assert.ok(mail.render({ ...mail.DEFAULTS, logoUrl: 'https://kisch.nl/logo.png' }, { ...mail.example(), sender }).html.includes('<img src="https://kisch.nl/logo.png"'), 'met een eigen adres wel een plaatje');
  assert.ok(vol.attachPakbon && vol.html.includes('pakbon zit als pdf'));
  assert.ok(!mail.render({ ...mail.DEFAULTS, attachPakbon: false }, { ...mail.example(), sender }).html.includes('pakbon zit als pdf'));
  assert.ok(!vol.html.includes('deellevering') && !vol.partial);
  assert.ok(!vol.html.includes('Ladegeleider') && !vol.text.includes('LD-60-450'), 'standaard staan de artikelen alleen in de pdf');
  const deel = mail.render({ ...mail.DEFAULTS, showLines: true }, { ...mail.example({ partial: true }), sender });
  assert.ok(deel.partial && deel.html.includes('deellevering') && deel.html.includes('<b>6</b> van 10 st'));
  assert.ok(deel.text.includes('- 6 st × GR-128-RVS'));
  assert.ok(mail.render(mail.DEFAULTS, { ...mail.example({ partial: true }), sender }).html.includes('deellevering'), 'de melding over een deellevering blijft, ook zonder artikelregels');
  const vies = mail.example();
  vies.delivery.customerName = 'A & B <script>x</script>';
  vies.delivery.receiver.contact = '';
  vies.delivery.contact = '';
  vies.trackingUrl = 'javascript:alert(1)';
  const v = mail.render({ ...mail.DEFAULTS, intro: 'Dag {aanhef} <b>vet</b> {bestaatniet}', showLines: false }, { ...vies, sender });
  assert.ok(v.html.includes('Dag A &amp; B &lt;script&gt;x&lt;/script&gt; &lt;b&gt;vet&lt;/b&gt; {bestaatniet}'), 'tekst wordt nooit als HTML gelezen');
  assert.ok(!v.html.includes('javascript:') && !v.html.includes('Volg je zending'), 'alleen een https-link krijgt een knop');
  assert.ok(!v.html.includes('In deze zending'));
  assert.throws(() => mail.clean({ subject: '' }), /onderwerp/);
  assert.throws(() => mail.clean({ accent: 'rood' }), /kleur/);
  assert.throws(() => mail.clean({ buttonColor: '#12' }), /kleur/);
  assert.throws(() => mail.clean({ logoUrl: 'http://x.nl/logo.png' }), /https/);
  assert.strictEqual(mail.save({ subject: 'Onderweg:  {ordernummer}', accent: '#aa0000' }).subject, 'Onderweg: {ordernummer}');
  assert.strictEqual(mail.load().accent, '#AA0000');
  mail.save(mail.DEFAULTS);
}
// Geprinte pakbon: huisstijl, deellevering gemarkeerd, eigen bezorging is geen trackingnummer
{
  const pakbon = require('../lib/pakbon');
  const sender = { name: 'J. Kisch & Zonen B.V.', addressLine1: 'Dukdalfweg', houseNo: '27', zipCode: '1041 BC', city: 'Amsterdam', website: 'kisch.nl' };
  const d = {
    deliveryNumber: 51, deliveryDate: '2026-12-08T11:09:00Z', salesOrderNumber: 94, customerCode: '9294', description: 'PO <1>', trackingNumber: '3SDEVC9031004',
    receiver: { name: 'Eccholine', street: 'Offerandestraat', houseNo: '1 bus 3', zipCode: '2060', city: 'ANTWERPEN', country: 'BE' },
    lines: [{ itemCode: '310086', description: 'Plintplaatje', ordered: 2, delivered: 2, unit: 'S' }],
  };
  const html = pakbon.render(d, sender);
  assert.ok(html.includes('<svg') && html.includes('Levering 51') && html.includes('België'));
  assert.ok(!html.includes('PO &lt;1&gt;') && !html.includes('Omschrijving</dt>'), 'de omschrijving van de order is intern en staat niet op de pakbon');
  assert.ok(html.includes('Track &amp; trace') && html.includes('3SDEVC9031004'));
  assert.ok(!html.includes('deellevering'), 'volledige levering krijgt geen melding');
  const deel = pakbon.render({ ...d, lines: [{ ...d.lines[0], delivered: 1 }] }, sender);
  assert.ok(deel.includes('deellevering') && deel.includes('class="short"'));
  // Een regel die helemaal niet gepickt is staat niet in de levering, maar wel als "nog te leveren" op de bon
  const open = pakbon.render({ ...d, backorder: [{ itemCode: '310086X', description: 'Niet gepickt', ordered: 5, remaining: 5, unit: 'S', salesOrderNumber: 94 }] }, sender);
  assert.ok(open.includes('deellevering') && open.includes('Nog te leveren') && open.includes('310086X') && open.includes('>5 S<'));
  assert.ok(!open.includes('Verwacht'), 'zonder datum in Exact geen kolom Verwacht');
  const dates = require('../lib/dates');
  const soon = new Date(Date.now() + 9 * 86400000).toISOString().slice(0, 10);
  assert.strictEqual(dates.upcoming(`${soon}T00:00:00.000Z`), soon, 'een leverdatum die nog komt is een verwachting');
  assert.strictEqual(dates.upcoming(dates.today()), '', 'vandaag is geen verwachting meer');
  assert.strictEqual(dates.upcoming('2026-01-05T00:00:00.000Z'), '', 'een verstreken leverdatum ook niet');
  assert.strictEqual(dates.upcoming(null), '');
  assert.strictEqual(dates.dayMonth(`${dates.today().slice(0, 4)}-12-15`), '15 december');
  const exp = pakbon.render({ ...d, backorder: [{ itemCode: 'A1', description: 'Met datum', remaining: 2, unit: 'st', expected: soon }, { itemCode: 'B2', description: 'Zonder datum', remaining: 1, unit: 'st', expected: '' }] }, sender);
  assert.ok(exp.includes('Verwacht') && exp.includes(dates.dayMonth(soon)), 'verwachte datum staat op de pakbon');
  assert.ok(require('../lib/mail').render(require('../lib/mail').DEFAULTS, { ...require('../lib/mail').example(), delivery: { ...require('../lib/mail').example().delivery, backorder: [{ itemCode: 'X', remaining: 1 }] } }).partial, 'ook de mail meldt dan een deellevering');
  const eigen = pakbon.render({ ...d, trackingNumber: 'EIGEN BEZORGING' }, sender);
  assert.ok(eigen.includes('Eigen bezorging') && !eigen.includes('Track &amp; trace'));
  // Bundel: meerdere leveringen op één pakbon, regels per order
  const bundel = pakbon.render({
    ...d,
    bundle: [{ deliveryNumber: 51, salesOrderNumber: 94, description: 'INTERN-A', yourRef: 'PO 1' }, { deliveryNumber: 52, salesOrderNumber: 95, description: 'INTERN-B' }],
    lines: [{ ...d.lines[0], deliveryNumber: 51 }, { ...d.lines[0], itemCode: 'TWEEDE', deliveryNumber: 52 }],
  }, sender);
  assert.ok(bundel.includes('Leveringen 51 en 52') && bundel.includes('Order 94') && bundel.includes('Order 95') && bundel.includes('94 en 95'));
  assert.ok(bundel.indexOf('Order 95') < bundel.indexOf('TWEEDE'), 'regels staan onder hun eigen order');
  assert.ok(!bundel.includes('INTERN-') && bundel.includes('je referentie PO 1'), 'bij een bundel staat per order de referentie van de klant, niet de interne omschrijving');
  assert.ok(bundel.includes('noem ordernummer 94 of 95'));
  // Besteld door, referentie van de klant en de contactregel
  const met = pakbon.render({ ...d, orderedBy: 'Eccholine', orderedByContact: 'An Peeters', yourRef: 'PO-77' }, sender);
  assert.ok(met.includes('<dt>Besteld door</dt><dd>An Peeters</dd>') && met.includes('<dt>Je referentie</dt><dd>PO-77</dd>'));
  assert.ok(pakbon.render({ ...d, orderedBy: 'Inkoopcombinatie Zuid', orderedByContact: 'An Peeters' }, sender).includes('An Peeters, Inkoopcombinatie Zuid'));
  assert.ok(!html.includes('Besteld door'), 'zonder gegevens van de order geen lege regel');
  assert.ok(html.includes('info@kisch.nl') && html.includes('020-6629398') && html.includes('noem ordernummer 94') && html.includes('vitiq-logo.png'));
}
// Brevo: het bericht klopt met wat hun koppeling verwacht, en een fout adres gaat de deur niet uit
{
  const brevo = require('../lib/brevo');
  const p = brevo.payload({ from: { name: 'Kisch', email: 'sales@kisch.nl' }, to: { email: 'a@b.nl', name: 'An' }, replyTo: 'sales@kisch.nl', subject: 'S', html: '<p>h</p>', text: 't', attachments: [{ name: 'Pakbon 1.pdf', content: Buffer.from('pdf') }] });
  assert.deepStrictEqual(p.sender, { name: 'Kisch', email: 'sales@kisch.nl' });
  assert.deepStrictEqual(p.to, [{ email: 'a@b.nl', name: 'An' }]);
  assert.strictEqual(p.replyTo.email, 'sales@kisch.nl');
  assert.strictEqual(p.htmlContent, '<p>h</p>');
  assert.strictEqual(p.textContent, 't');
  assert.deepStrictEqual(p.attachment, [{ name: 'Pakbon 1.pdf', content: Buffer.from('pdf').toString('base64') }]);
  assert.ok(!('attachment' in brevo.payload({ from: {}, to: { email: 'a@b.nl' }, subject: '', html: '', text: '' })));
  assert.ok(brevo.validEmail('inkoop@klant.nl') && !brevo.validEmail('geen adres') && !brevo.validEmail('a@b') && !brevo.validEmail('a@b.nl, c@d.nl'));
  assert.strictEqual(require('../lib/mail').DEFAULTS.showLines, false, 'artikelen staan alleen in de pdf-bijlage');
}

// Pakbon als pdf: geldig bestand, ook met veel regels en vreemde tekens
{
  const mail = require('../lib/mail');
  const pdf = require('../lib/pakbon-pdf');
  const sender = { name: 'J. Kisch & Zonen B.V.', addressLine1: 'Dukdalfweg', houseNo: '27', zipCode: '1041 BC', city: 'Amsterdam' };
  assert.strictEqual(pdf.safe('Ø35 × 2 → “hé” €5 ≥ 3'), 'Ø35 × 2 ? “hé” €5 ? 3');
  const lang = mail.example({ partial: true });
  for (let i = 0; i < 80; i++) lang.delivery.lines.push({ itemCode: `ART-${i}`, description: 'Scharnier 35 mm clip-on, vernikkeld, met demping en montageplaat', ordered: 10, delivered: 10, unit: 'st' });
  module.exports = Promise.all([pdf.build(mail.example().delivery, sender), pdf.build(lang.delivery, sender, { trackingNumbers: ['3STEST1'] })]).then(([kort, groot]) => {
    assert.strictEqual(kort.subarray(0, 5).toString(), '%PDF-');
    const pages = (b) => (b.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
    assert.strictEqual(pages(kort), 1, 'een korte pakbon past op één pagina');
    assert.ok(pages(groot) >= 3, 'een lange pakbon loopt door op volgende pagina\'s');
  });
}
// Belgisch busnummer hoort bij het huisnummer, niet bij de straat
{
  const { splitStreet } = require('../lib/address');
  assert.deepStrictEqual(splitStreet('Offerandestraat 1 Bus 3'), { street: 'Offerandestraat', houseNo: '1 bus 3' });
  assert.deepStrictEqual(splitStreet('Busweg 3'), { street: 'Busweg', houseNo: '3' });
  assert.deepStrictEqual(splitStreet('Plein 1945 12-B'), { street: 'Plein 1945', houseNo: '12-B' });
}
// Leveringswijze uit Exact: afhalen en bezorgen herkennen
assert.strictEqual(cfg.handover('GEHAALD'), 'Afhalen');
assert.strictEqual(cfg.handover('afhaal'), 'Afhalen');
assert.strictEqual(cfg.handover('BEZORG'), 'Bezorgen');
assert.strictEqual(cfg.handover('GLS'), '');
assert.strictEqual(cfg.handover('MONTAGE'), 'Montage');
assert.strictEqual(cfg.handover('Gehaald'), 'Afhalen');
assert.strictEqual(cfg.handover('DAP'), '', 'DAP is gewoon verzenden');
assert.strictEqual(cfg.handover(''), '');
// Verpakkingen: halve en buitenmaatse pallet
{
  const pk = require('../lib/packages');
  assert.deepStrictEqual(pk.customSize({ length: '240', width: '120,4', height: 90 }), { length: 240, width: 120, height: 90 }, 'maten van een buitenmaatse pallet');
  assert.strictEqual(pk.customSize({ length: '240', width: '', height: 90 }), null, 'een ontbrekende maat wordt geweigerd');
  assert.strictEqual(pk.customSize({ length: 0, width: 10, height: 10 }), null);
  assert.ok(cfg.packageTypes.find((t) => t.code === 'HPAL' && t.kind === 'pallet'), 'halve pallet bestaat');
  assert.ok(cfg.packageTypes.find((t) => t.code === 'XPAL' && t.custom), 'buitenmaatse pallet vraagt om maten');
}
// Adres in de opmerking van de order: een voorstel, alleen als het zonder gokken kan.
{
  const { parseRemarkAddress, sameAddress } = require('../lib/address');
  const a = parseRemarkAddress('Afleveradres: Jan de Vries, Dorpsstraat 12a, 1234 AB Utrecht');
  assert.deepStrictEqual(a, { name: 'Jan de Vries', contact: '', street: 'Dorpsstraat', houseNo: '12a', zipCode: '1234 AB', city: 'Utrecht', country: 'NL', phone: '' });
  const b = parseRemarkAddress('Leveren aan:\nBouwbedrijf Pietersen\nt.a.v. Kees\nIndustrieweg 4\n1505hk Zaandam\ntel 06-12345678');
  assert.strictEqual(b.name, 'Bouwbedrijf Pietersen');
  assert.strictEqual(b.contact, 'Kees');
  assert.strictEqual(`${b.street} ${b.houseNo} ${b.zipCode} ${b.city}`, 'Industrieweg 4 1505 HK Zaandam');
  assert.strictEqual(b.phone, '0612345678');
  const c = parseRemarkAddress('Graag voor 12 uur leveren. Adres: Plein 1945 12-B, 1071 AA Amsterdam Nederland');
  assert.strictEqual(`${c.street}|${c.houseNo}|${c.city}`, 'Plein 1945|12-B|Amsterdam', 'zin voor het adres telt niet mee');
  assert.strictEqual(parseRemarkAddress('T. Tester - Lange Nieuwstraat 101 bis - 3512 PN Utrecht. Bellen voor levering').city, 'Utrecht');
  assert.strictEqual(parseRemarkAddress('Levering vóór 12:00. Bel bij afwijkende levertijd.'), null, 'geen adres, geen voorstel');
  assert.strictEqual(parseRemarkAddress('Molenweg 3 9999 XX Stitswerd, retour naar 1041 BC Amsterdam'), null, 'twee postcodes: niet gokken');
  assert.strictEqual(parseRemarkAddress('Mevr. Jansen\nKerkstraat 5\n2000 Antwerpen'), null, 'buitenland: met de hand');
  assert.strictEqual(parseRemarkAddress('order 2025 AB123 spoed'), null);
  assert.strictEqual(parseRemarkAddress('1234 AB Utrecht'), null, 'zonder straat geen voorstel');
  assert.strictEqual(parseRemarkAddress(''), null);
  assert.ok(sameAddress({ zipCode: '1234 ab', houseNo: '12 A' }, { zipCode: '1234AB', houseNo: '12a' }));
  assert.ok(!sameAddress({ zipCode: '1234 AB', houseNo: '12' }, { zipCode: '1234 AB', houseNo: '14' }));
}
// Parts Express: eigen verpakkingssoorten, anders weigert nShift met TS222121.
{
  const { buildShipment } = require('../lib/nshift');
  const pex = cfg.profiles.find((p) => p.code === 'PEX0');
  const pna = cfg.profiles.find((p) => p.code === 'PNA3');
  const rc = { name: 'Test', street: 'Straat', houseNo: '1', zipCode: '1234 AB', city: 'Plaats', country: 'NL' };
  const pk = (codes) => codes.map((c) => ({ ...cfg.packageTypes.find((t) => t.code === c), weight: 2 }));
  const types = (profile, codes) => buildShipment({ reference: 'T1', profile, receiver: rc, packages: pk(codes) }).packages.map((p) => p.packageType);
  assert.deepStrictEqual(types(pex, ['S', 'M', 'L', 'PAL', 'HPAL', 'XPAL', 'B2', 'B4', 'B6']),
    ['COLLI', 'COLLI', 'COLLI', 'EUROPALLET', 'HALVEPALLET', 'XLPALLET', 'LENGTE T/M 2M', 'LENGTE T/M 4M', 'LENGTE T/M 6M']);
  assert.deepStrictEqual(types(pna, ['M', 'PAL']), ['BOX', 'PALLET'], 'PostNL blijft BOX en PALLET');
  assert.ok(cfg.packageTypes.every((t) => t.pex), 'elke verpakking heeft een soort voor Parts Express');
}
// Parts Express: elke soort verpakking een eigen zending; andere vervoerders en één soort blijven één zending.
{
  const { splitForCarrier } = require('../lib/nshift');
  const pex = cfg.profiles.find((p) => p.code === 'PEX0');
  const pna = cfg.profiles.find((p) => p.code === 'PNA3');
  const pk = (codes) => codes.map((c) => ({ ...cfg.packageTypes.find((t) => t.code === c), weight: 2 }));
  const shape = (profile, codes) => splitForCarrier(profile, pk(codes)).map((x) => `${x.suffix}:${x.packages.map((p) => p.code).join('+')}`);
  assert.deepStrictEqual(shape(pex, ['M', 'B4']), [':M', 'L4:B4']);
  assert.deepStrictEqual(shape(pex, ['B2', 'M', 'PAL', 'B6', 'S']), [':M+S', 'P:PAL', 'L2:B2', 'L6:B6'], 'dozen samen, de rest per soort');
  assert.deepStrictEqual(shape(pex, ['PAL', 'XPAL']), [':PAL', 'X:XPAL'], 'pallet en buitenmaatse pallet: twee zendingen (AtmR, 14 december)');
  assert.deepStrictEqual(shape(pex, ['M', 'PAL']), [':M', 'P:PAL'], 'doos en pallet: twee zendingen');
  assert.deepStrictEqual(shape(pex, ['B4', 'B6']), [':B4', 'L6:B6'], 'twee lengtematen: twee zendingen');
  assert.deepStrictEqual(shape(pex, ['PAL', 'PAL', 'PAL']), [':PAL+PAL+PAL'], 'meer van dezelfde soort: één zending');
  assert.deepStrictEqual(shape(pex, ['S', 'M', 'L']), [':S+M+L'], 'dozen van elke maat zijn dezelfde soort');
  assert.deepStrictEqual(shape(pna, ['M', 'B4', 'PAL']), [':M+B4+PAL'], 'PostNL splitst niet');
  const refs = splitForCarrier(pex, pk(['S', 'PAL', 'HPAL', 'XPAL', 'B2', 'B4', 'B6'])).map((x) => x.suffix);
  assert.strictEqual(new Set(refs).size, 7, 'elke deelzending een eigen referentie');
}
// Regeltekst: de aangepaste omschrijving van de orderregel gaat voor op die van het artikel.
{
  const { lineText } = require('../lib/exact');
  assert.strictEqual(lineText('Referentie:', 'Project 1: Comm. v.Deventer'), 'Referentie: Project 1: Comm. v.Deventer');
  assert.strictEqual(lineText('Referentie:', 'Referentie:'), 'Referentie:');
  assert.strictEqual(lineText('Referentie:', 'Referentie: keuken'), 'Referentie: keuken');
  assert.strictEqual(lineText('Greep 128 mm', 'Greep 128 mm'), 'Greep 128 mm');
  assert.strictEqual(lineText('Greep 128 mm', 'Greep 128 mm, mat zwart gespoten'), 'Greep 128 mm, mat zwart gespoten');
  assert.strictEqual(lineText('Greep 128 mm', ''), 'Greep 128 mm');
  assert.strictEqual(lineText('Greep 128 mm', null), 'Greep 128 mm');
  assert.strictEqual(lineText('', 'Alleen een regeltekst'), 'Alleen een regeltekst');
}
// Limieten van Exact: wachten bij een volle minuut, duidelijke melding bij een volle dag, en het
// overzicht dat Exact zo weinig mogelijk bevraagt. Exact zelf is hier nagebootst.
const exactLimits = (async () => {
  require('../lib/store').writeJson('exact-token.json', { access_token: 'x', refresh_token: 'y', expires_at: Date.now() + 3600000 });
  const exact = require('../lib/exact');
  const realFetch = global.fetch, realNow = Date.now, realWarn = console.warn;
  let skew = 0; Date.now = () => realNow() + skew;
  console.warn = () => {};
  const calls = [];
  let queue = [];
  let deliveries = [];
  const reply = (status, body, headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: { get: (n) => (n in headers ? String(headers[n]) : null) }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  const ok = (rows, left = 50) => reply(200, { d: { results: rows } }, { 'X-RateLimit-Minutely-Remaining': left, 'X-RateLimit-Minutely-Reset': Date.now() + 30000, 'X-RateLimit-Remaining': 4000, 'X-RateLimit-Limit': 5000, 'X-RateLimit-Reset': Date.now() + 3600000 });
  global.fetch = async (url) => {
    calls.push(decodeURIComponent(String(url)));
    if (queue.length) return queue.shift();
    if (/GoodsDeliveryLines/.test(url)) return ok(deliveries.filter((d) => decodeURIComponent(url).includes(d.EntryID)).map((d) => ({ EntryID: d.EntryID, SalesOrderNumber: d.DeliveryNumber + 1000, QuantityDelivered: 2, QuantityOrdered: 2 })), global.left ?? 50);
    return ok(deliveries, global.left ?? 50);
  };
  try {
    const busy = () => reply(429, 'te veel', { 'X-RateLimit-Minutely-Remaining': 0, 'X-RateLimit-Minutely-Reset': Date.now() + 100 });
    // Volle minuut: wachten en opnieuw, de aanvraag komt alsnog goed.
    deliveries = [{ EntryID: 'aaa', DeliveryNumber: 1 }];
    queue = [busy()];
    assert.strictEqual((await exact.findDeliveries(1, { deliveryOnly: true })).length, 1, 'na een weigering alsnog gelukt');
    assert.strictEqual(calls.length, 2, 'één herhaling');
    assert.strictEqual(exact.usageInfo().refused, 1);
    assert.strictEqual(exact.usageInfo().dayLeft, 4000);
    // Blijft Exact weigeren: na twee herhalingen een nette melding.
    calls.length = 0; queue = [busy(), busy(), busy()];
    await assert.rejects(() => exact.findDeliveries(1, { deliveryOnly: true }), /even te druk/);
    assert.strictEqual(calls.length, 3);
    // Volle dag: niet wachten, direct een melding.
    calls.length = 0; queue = [reply(429, 'op', { 'X-RateLimit-Remaining': 0, 'X-RateLimit-Limit': 5000, 'X-RateLimit-Reset': Date.now() + 3600000 })];
    await assert.rejects(() => exact.findDeliveries(1, { deliveryOnly: true }), /voor vandaag is op/);
    assert.strictEqual(calls.length, 1, 'bij een volle dag geen herhaling');
    await exact.findDeliveries(1, { deliveryOnly: true }); // de stand weer normaal
    // Overzicht: eerste keer de lijst en de regels, daarna 25 seconden niets.
    calls.length = 0;
    let rows = await exact.openDeliveries();
    assert.deepStrictEqual([rows.length, rows[0].lineCount, rows[0].salesOrderNumbers[0]], [1, 1, 1001]);
    assert.strictEqual(calls.length, 2);
    skew += 20000; await exact.openDeliveries();
    assert.strictEqual(calls.length, 2, 'binnen 25 seconden uit het geheugen');
    // De knop Verversen wacht niet op die 25 seconden; de regels van een bekende levering komen niet opnieuw.
    await exact.openDeliveries({ force: true });
    assert.strictEqual(calls.length, 3, 'verversen: alleen de lijst');
    // Een nieuwe levering: alleen daarvan de regels erbij.
    deliveries = [{ EntryID: 'bbb', DeliveryNumber: 2 }, { EntryID: 'aaa', DeliveryNumber: 1 }];
    skew += 26000; rows = await exact.openDeliveries();
    assert.strictEqual(calls.length, 5);
    assert.ok(calls[4].includes('bbb') && !calls[4].includes('aaa'), 'alleen de regels van de nieuwe levering');
    assert.deepStrictEqual(rows.map((r) => r.lineCount), [1, 1]);
    // Minuut bijna vol: het overzicht wacht, de knop Verversen niet.
    global.left = 5; await exact.findDeliveries(1, { deliveryOnly: true });
    calls.length = 0; skew += 26000; await exact.openDeliveries();
    assert.strictEqual(calls.length, 0, 'bijna volle minuut: overzicht uit het geheugen');
    await exact.openDeliveries({ force: true });
    assert.strictEqual(calls.length, 1);
    // Na het terugschrijven van een trackingnummer is de lijst direct vers.
    global.left = 50; skew += 31000; await exact.findDeliveries(1, { deliveryOnly: true });
    await exact.writeTracking('aaa', 'T1');
    calls.length = 0; await exact.openDeliveries();
    assert.strictEqual(calls.length, 1, 'na een boeking direct een verse lijst');
  } finally {
    global.fetch = realFetch; Date.now = realNow; console.warn = realWarn; delete global.left;
  }
})();
// Volgpagina voor kantoor (/tt)
{
  const track = require('../lib/track');
  const profiles = [{ code: 'PNA3', group: 'PostNL', carrier: 'PNA' }, { code: 'PEX0', group: 'Parts Express', carrier: 'PEX' }, { code: 'AFHALEN', group: 'Afhalen', carrier: null, mark: 'AFGEHAALD', done: 'afgehaald' }];
  const sc = { division: '1', env: 'productie' };
  const base = { ok: true, division: '1', env: 'productie' };
  const log = [
    { ...base, at: '2026-12-14T09:00:00Z', salesOrderNumber: 100, deliveryNumber: 1, group: 'GL1', profile: 'PNA3', tracking: '3SAAA1', trackingUrl: 'http://postnl.nl/tracktrace/?L=NL&B=3SAAA1&P=1234AB&D=NL&T=C', packages: 1 },
    { ...base, at: '2026-12-14T10:00:00Z', salesOrderNumber: 200, deliveryNumber: 2, group: 'GL2', profile: 'PNA3', tracking: '3SBBB1, 3SBBB2', trackingUrl: 'http://postnl.nl/tracktrace/?L=NL&B=3SBBB1&P=1234AB&D=NL&T=C', packages: 2 },
    { ...base, at: '2026-12-14T11:00:00Z', salesOrderNumber: 300, deliveryNumber: 3, group: 'GL3', profile: 'PEX0', tracking: 'EXP1, EXP2', trackingUrl: 'https://tnt.partsexpress.nl/#/orderdetail/EXP1/1234AB', packages: 3 },
    { ...base, at: '2026-12-14T12:00:00Z', salesOrderNumber: 400, deliveryNumber: 4, group: 'Z4-1', profile: 'AFHALEN', tracking: 'AFGEHAALD' },
    { ...base, at: '2026-12-14T12:30:00Z', salesOrderNumber: 500, deliveryNumber: 5, group: 'GL5', profile: 'PNA3', tracking: '3SCCC1', trackingUrl: 'https://kwaad.example/x?B=3SCCC1', packages: 1 },
    { ...base, at: '2026-12-14T13:00:00Z', salesOrderNumber: 100, deliveryNumber: 6, group: 'GL1', profile: 'PNA3', tracking: '3SAAA1', trackingUrl: '', packages: 0, added: true },
    { ...base, ok: false, at: '2026-12-14T13:30:00Z', salesOrderNumber: 600, deliveryNumber: 7, reference: 'GL7', profile: 'PEX0', error: 'x' },
    { ...base, division: '999', at: '2026-12-09T13:30:00Z', salesOrderNumber: 100, deliveryNumber: 8, group: 'GL8', profile: 'PNA3', tracking: '3SDEV', trackingUrl: 'https://postnl.nl/x/3SDEV', packages: 1 },
  ];
  const one = track.shipments(log, 100, profiles, sc);
  assert.strictEqual(one.length, 1, 'bijgevoegde levering en andere administratie tellen niet als extra zending');
  assert.deepStrictEqual(one[0].deliveries, [1, 6]);
  assert.strictEqual(track.direct(one), 'https://postnl.nl/tracktrace/?L=NL&B=3SAAA1&P=1234AB&D=NL&T=C', 'een zending, een nummer: direct door, altijd https');
  const two = track.shipments(log, '200', profiles, sc);
  assert.strictEqual(track.direct(two), '', 'meer colli: eerst het lijstje');
  assert.deepStrictEqual(two[0].links.map((l) => l.url), ['https://postnl.nl/tracktrace/?L=NL&B=3SBBB1&P=1234AB&D=NL&T=C', 'https://postnl.nl/tracktrace/?L=NL&B=3SBBB2&P=1234AB&D=NL&T=C']);
  assert.deepStrictEqual(track.shipments(log, 300, profiles, sc)[0].links.map((l) => l.url), ['https://tnt.partsexpress.nl/#/orderdetail/EXP1/1234AB', 'https://tnt.partsexpress.nl/#/orderdetail/EXP2/1234AB']);
  const pickup = track.shipments(log, 400, profiles, sc);
  assert.strictEqual(pickup[0].handover, 'afgehaald');
  assert.strictEqual(track.direct(pickup), '');
  assert.strictEqual(track.direct(track.shipments(log, 500, profiles, sc)), '', 'nooit doorsturen naar een ander adres dan de vervoerder');
  assert.strictEqual(track.shipments(log, 600, profiles, sc).length, 0, 'mislukte boeking is geen zending');
  const html = track.page('200', two);
  assert.ok(html.includes('Volgen (2 van 2)') && html.includes('3SBBB2') && !html.includes('undefined'));
  assert.ok(track.page('999', []).includes('nog geen zending'));
  let t = 0; const allowed = track.limiter(3, 1000, () => t);
  assert.deepStrictEqual([allowed('a'), allowed('a'), allowed('a'), allowed('a'), allowed('b')], [true, true, true, false, true]);
  t = 2000; assert.strictEqual(allowed('a'), true, 'na een minuut weer open');
}

// De volglink van PostNL komt als http:// van nShift; de knop in de klantmail moet er dan toch zijn.
{
  const mail = require('../lib/mail');
  const { httpsUrl } = require('../lib/track');
  assert.strictEqual(httpsUrl('http://postnl.nl/tracktrace/?B=3S1&P=1234%20AB'), 'https://postnl.nl/tracktrace/?B=3S1&P=1234%20AB');
  assert.strictEqual(httpsUrl('https://tnt.partsexpress.nl/#/orderdetail/EXP1/1234AB'), 'https://tnt.partsexpress.nl/#/orderdetail/EXP1/1234AB');
  assert.strictEqual(httpsUrl(undefined), '');
  const ex = mail.example({});
  const render = (trackingUrl) => mail.render(mail.load(), { ...ex, trackingUrl, sender: {}, replyTo: 'x@y.nl' });
  const postnl = render('http://postnl.nl/tracktrace/?L=NL&B=3SAGMC1&P=1234%20AB&D=NL&T=C');
  assert.ok(/<a href="https:\/\/postnl\.nl\/tracktrace[^"]*"[^>]*>Volg je zending/.test(postnl.html), 'knop bij een http-link van PostNL');
  assert.ok(postnl.text.includes('Volg je zending: https://postnl.nl/tracktrace/'));
  assert.ok(!/Volg je zending/.test(render('javascript:alert(1)').html), 'geen knop bij een link die geen webadres is');
}

Promise.all([module.exports, exactLimits]).then(() => console.log('Alles in orde.'), (err) => { console.error(err); process.exit(1); });
