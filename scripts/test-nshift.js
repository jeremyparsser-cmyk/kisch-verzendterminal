// Losse test van de nShift-koppeling, zonder Exact en zonder het scherm.
//
// Gebruik (acceptatie):
//   NSHIFT_USER_1=... NSHIFT_PASS_1=... SENDER_HOUSENO=... SENDER_ZIP=... node scripts/test-nshift.js PNA0
//
// Het script logt in, boekt één testzending naar het eigen afzenderadres en
// laat het volledige antwoord van nShift zien. Standaard wordt er NIET geprint;
// zet NSHIFT_PRINT=1 om ook de labelprinter te testen.
const cfg = require('../lib/config');
const nshift = require('../lib/nshift');

(async () => {
  const code = process.argv[2] || 'PNA0';
  const profile = cfg.profiles.find((p) => p.code === code && p.carrier);
  if (!profile) throw new Error(`Onbekend profiel "${code}". Kies uit: ${cfg.profiles.filter((p) => p.carrier).map((p) => p.code).join(', ')}`);
  if (!/accept/.test(cfg.nshift.baseUrl) && process.env.IK_WEET_DAT_DIT_PRODUCTIE_IS !== 'ja') {
    throw new Error('NSHIFT_BASE_URL wijst naar productie. Dit testscript boekt een echte zending. Stop.');
  }
  const station = cfg.stations[0];
  const s = cfg.sender;

  console.log(`Omgeving : ${cfg.nshift.baseUrl}`);
  console.log(`Account  : ${cfg.nshift.account}`);
  console.log(`Profiel  : ${profile.code} (${profile.group} ${profile.label})`);

  console.log('\n1. Inloggen…');
  await nshift.login(station);
  console.log('   gelukt, token ontvangen');

  const reference = `TEST-${profile.code}-${Date.now().toString().slice(-6)}`;
  const shipment = nshift.buildShipment({
    reference,
    profile,
    receiver: { name: 'TEST ' + s.name, street: s.addressLine1, houseNo: s.houseNo, zipCode: s.zipCode, city: s.city, country: s.country, contact: 'Test' },
    packages: [{ ...cfg.packageTypes[1], weight: 1.5 }],
  });
  console.log(`\n2. Boeken met referentie ${reference}…`);
  console.log(JSON.stringify(shipment, null, 2));

  const print = /^(1|true|ja)$/i.test(process.env.NSHIFT_PRINT || '0');
  const result = await nshift.book(station, shipment, { print });
  console.log('\n3. Antwoord van nShift:');
  console.log(JSON.stringify(result.raw, null, 2));
  console.log('\nGevonden trackingnummers:', result.trackingNumbers.length ? result.trackingNumbers.join(', ') : '(geen: stuur dit antwoord door, dan pas ik de uitlezing aan)');
  console.log('Tracking-URL            :', result.trackingUrl || '(geen)');
  console.log('Status                  :', result.status || '(onbekend)');
  console.log(print ? '\nHet label is naar SmartPrint gestuurd.' : '\nNiet geprint (NSHIFT_PRINT staat uit).');
})().catch((err) => {
  console.error('\nMISLUKT:', err.message);
  if (err.detail) console.error(typeof err.detail === 'string' ? err.detail : JSON.stringify(err.detail, null, 2));
  process.exit(1);
});
