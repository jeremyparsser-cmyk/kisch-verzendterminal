# Kisch Verzendterminal

Scherm voor het pakstation. Je scant een levering, vult colli en gewicht in en drukt op **Verzenden**. De terminal:

1. haalt de goederenlevering op uit Exact Online;
2. boekt de zending bij nShift Transsmart (PostNL of Parts Express);
3. stuurt het label via SmartPrint naar de labelprinter van dat pakstation;
4. schrijft het trackingnummer terug naar de levering in Exact;
5. print de pakbon.

Exact blijft de bron: de terminal bewaart zelf alleen een verzendlog en de Exact-tokens.

## Direct proberen (testmodus)

```
npm install
npm run demo
```

Open http://localhost:3000. Er staan vier voorbeeldleveringen klaar (90001 t/m 90004). Levering 90004 heeft een foute postcode en laat het foutscherm zien. In testmodus gaat er niets naar Exact of nShift.

## Stand van zaken

| Onderdeel | Status |
|---|---|
| Scherm, colli, gewicht, foutafhandeling, log | Werkt, getest in testmodus |
| Pakbon (A4) | Werkt, opmaak is een eerste versie |
| nShift: inloggen, boeken, printen | Gebouwd volgens de documentatie, **nog niet tegen de echte API gedraaid** |
| Exact: leveringen lezen, tracking terugschrijven | Gebouwd volgens de REST-referentie, **nog niet tegen de echte administratie gedraaid** |

Draai daarom eerst `npm run test:nshift` (zie hieronder) en test Exact in de demo-administratie.

## In gebruik nemen

### 1. Instellingen
Kopieer `.env.example` naar `.env` en vul in. Zet `MOCK=0` zodra de koppelingen ingevuld zijn.

- **Pakstations**: per station een naam, een aanmeldcode en het nShift-account van dat station. De labelprinter hangt in MyTranssmart aan dat account (My Printers), dus de terminal hoeft geen printer te kiezen.
- **Afzender**: straat, huisnummer en postcode. Zonder huisnummer en postcode boekt de terminal niet.
- **Vervoerders**: staan in `lib/config.js` onder `profiles`. De codes zijn gelijk aan de boekingsprofielen in MyTranssmart (PNA0, PNA1, PNA2, PEX0).

### 2. nShift testen, los van de rest
```
NSHIFT_USER_1=... NSHIFT_PASS_1=... SENDER_HOUSENO=... SENDER_ZIP=... npm run test:nshift -- PNA0
```
Het script boekt één testzending in de acceptatieomgeving naar het eigen adres en toont het volledige antwoord. Staat er bij "Gevonden trackingnummers" niets, stuur dan het antwoord door: de veldnamen in `lib/nshift.js` (`pickAll`) moeten dan worden aangepast.

Het script weigert te draaien tegen productie.

### 3. Exact koppelen
1. Registreer in Exact een app (Import/Export → App-registraties) met redirect-URI `https://JOUW-DOMEIN/exact/callback`.
2. Vul `EXACT_CLIENT_ID`, `EXACT_CLIENT_SECRET`, `EXACT_REDIRECT_URI` en `EXACT_DIVISION` in.
3. Open de terminal en klik op **Koppel Exact**. Log één keer in bij Exact.

De tokens staan daarna in `data/exact-token.json`. Exact geeft bij elke verversing een nieuw token uit, dus **`DATA_DIR` moet op een schijf staan die een herstart overleeft** (op Railway: een volume).

### 4. Label vanzelf uit de printer
Met `NSHIFT_PRINT=1` stuurt de terminal na elke geslaagde boeking het label naar de labelprinter van het pakstation (SmartPrint). Dat is een aparte stap na het boeken: lukt het printen niet, dan blijft de boeking staan en meldt het scherm dat je op Herdruk label moet klikken.

### 5. Pakbon zonder printvenster
Start Chrome op het pakstation met `--kiosk-printing`. De pakbon gaat dan zonder dialoog naar de standaardprinter van die pc. Zonder die optie verschijnt het gewone printvenster.

## Hoe de terminal kiest

- **Welke leveringen staan open?** Goederenleveringen van de laatste `EXACT_OPEN_DAYS` dagen zonder trackingnummer.
- **Welke vervoerder?** De huisregel staat in `lib/config.js` onder `carrierRule`: precies één doos gaat met PostNL (naar België met het België-profiel). Twee of meer colli, pallets en bundels van 2, 4 en 6 meter gaan met Parts Express. Het voorstel past zich aan zodra de inpakker colli of verpakking wijzigt. Een leveringswijze in Exact met dezelfde code als een profiel gaat voor, en de inpakker kan altijd zelf kiezen.
- **Afhalen**: er wordt niets geboekt. De terminal zet `AFGEHAALD` in het trackingveld, zodat de levering uit de open lijst verdwijnt, en print de pakbon.
- **Referentie bij nShift**: `GL` + levernummer. Bij een nieuwe poging na een fout komt er `-2`, `-3` achter, omdat nShift elke referentie maar één keer accepteert.

## Verpakkingen en gewicht

- Verpakkingen staan in `lib/config.js` (`packageTypes`): dozen S, M en L, pallet, **halve pallet** (80 × 60), **buitenmaatse pallet** en bundels van 2, 4 en 6 meter. Bij een buitenmaatse pallet vult de inpakker lengte, breedte en hoogte in cm in; zonder maten wordt er niet geboekt.
- **Standaardgewicht per verpakking**: in te stellen onder Instellingen (`/instellingen.html`, opgeslagen in `verpakkingen.json`). De terminal vult het in bij een nieuwe doos en de inpakker kan het overtypen. Er zijn geen ingebouwde waarden: een leeg vak betekent dat het gewicht getypt moet worden. Echte gewichten per artikel kan de terminal niet uitrekenen zolang die in Exact niet zijn ingevuld.

## Directe link vanuit Exact

`/?levering=137654` opent de terminal direct op die levering. `/?order=301881` zoekt op verkoopordernummer en pakt de nieuwste levering van die order die nog niet verzonden is. De Flex-knop **Verzenden** op de verkooporder in Exact Online gebruikt de tweede vorm; zie `exact/README.md` voor het bestand en wat er getest is.

## Als er iets misgaat

- **nShift weigert de boeking**: er wordt niets geprint en niets naar Exact geschreven. Het scherm toont de melding en laat het adres corrigeren. De correctie geldt alleen voor die zending.
- **Geboekt, maar Exact weigert het trackingnummer**: het scherm meldt dit met het nummer erbij. De zending is dan wel geboekt.
- **Terminal of nShift ligt plat**: boek handmatig in MyTranssmart en vul het trackingnummer in bij de levering in Exact.

Alles staat in `data/verzendlog.jsonl`, ook mislukte pogingen.

### Een order is gepickt, maar er komt geen levering

De levering wordt in Exact aangemaakt door de Automation "pick naar levering". Mislukt die, dan meldt
Exact dat nergens: in het Automation-logboek staat alleen "Mislukt". De koppeling van Exact kent geen
pickstatus, dus de terminal kan dit niet uit zichzelf signaleren. Wat wel kan: scan of typ het
ordernummer. Bestaat de order en staat er nog iets open, dan zegt de terminal "Order N heeft nog geen
levering", met de open regels en wat je moet doen. De oorzaak was tot nu toe steeds een artikel of
set zonder opslaglocatie in het magazijn. In testmodus: probeer 80009.

## Terugzoeken en herdrukken

**Verzonden** rechtsboven (`/verzonden.html`) zoekt in het hele verzendlog op levernummer, ordernummer, referentie, trackingnummer of klantnaam. Zonder zoekterm staan de laatste 100 regels er, nieuwste eerst, ook mislukte pogingen. Per regel kun je het label en de pakbon herdrukken. Regels met het label `proef` zijn geboekt in een andere administratie of nShift-omgeving dan de terminal nu gebruikt; die kun je niet herdrukken.

## Deelleveringen

Pickt de picker een regel niet (aantal 0 in de app), dan maakt Exact een levering met alleen de gepickte regels. De niet-gepickte regel staat dan niet in de levering. De terminal vraagt daarom bij elke levering ook op wat er op de verkooporder nog openstaat (`backorder` in `lib/exact.js`) en toont dat als **Nog te leveren**: in het scherm van de levering, op de geprinte pakbon en op de pdf. De klantmail krijgt dan de regel voor een deellevering. In het overzicht "Te verzenden" is dit niet te zien; daar zou het een extra aanroep per regel kosten.

Bij een open regel staat **Verwacht** met een datum als de orderregel in Exact een leverdatum heeft die nog moet komen (`DeliveryDate` van de verkooporderregel). Een leverdatum van vandaag of eerder is de oorspronkelijke afspraak en wordt niet getoond: dat zou een belofte zijn die al niet gehaald is. De datum is dus zo goed als wat er in Exact op de orderregel wordt bijgehouden.

## Bundelen: meerdere leveringen in één zending

Kisch verstuurt vaak meerdere orders van één klant in één doos.

- **Samen verzenden**: vink in "Te verzenden" de leveringen aan en klik op **Samen verzenden**. Alleen leveringen van dezelfde klant naar hetzelfde adres gaan samen (maximaal 12). Er komt één boeking bij de vervoerder, één label per doos en één pakbon met de regels per order. In Exact blijven het losse goederenleveringen; ze krijgen allemaal hetzelfde trackingnummer.
- **Bijvoegen**: open je een levering van een klant waarvoor vandaag al een zending is geboekt, dan staat er **Bijvoegen bij deze zending**. De levering krijgt hetzelfde trackingnummer, er wordt niets opnieuw geboekt en er komt geen nieuw label. De pakbon wordt opnieuw geprint met alles erop.
- Wat bij elkaar hoort staat in het verzendlog: regels met dezelfde `group` (bij een vervoerder is dat de referentie, bijvoorbeeld `GL51`). `/pakbon/<levernummer>` zet alle leveringen van die groep op één pakbon. De teller "Vandaag verzonden" telt zendingen, geen leveringen.
- De pdf-pakbon (`/pakbon/<levernummer>.pdf`, `lib/pakbon-pdf.js`) volgt dezelfde groep en heeft dezelfde opmaak als de geprinte pakbon. De lettertypen staan daarvoor als ttf in `lib/fonts`.
- In de testmodus hebben 90001 en 90005 dezelfde klant en hetzelfde adres.

## Track & trace-mail naar de klant

BizBloqs verstuurt nu de track & trace-mail. Na de overstap doet de terminal dat zelf, via Brevo (`lib/brevo.js`).

**Versturen**
- Zet `BREVO_API_KEY` in Railway. Zonder sleutel wordt er niets verstuurd. `MAIL_SEND=0` zet het versturen na een boeking uit zonder de sleutel weg te halen.
- Na elke geslaagde boeking bij een vervoerder gaat er één mail uit, ook bij een bundel. Bij afhalen, eigen bezorging en bijvoegen gaat er geen mail. Een mislukte mail raakt de boeking niet; de uitkomst staat als stap op het scherm en in het verzendlog (`mail`).
- **Ontvanger**: het mailadres van "Leveren aan" in Exact: eerst de contactpersoon van de levering, anders de relatie (`mailAddress` in `lib/exact.js`).
- **Alleen in productie gaat de mail naar de klant**, en nooit vanuit de demo-administratie. In elke andere situatie gaat hij naar `MAIL_TEST_TO` (standaard jeremy@kisch.nl) met in het onderwerp waar hij in productie heen zou gaan.
- De afzender (`MAIL_FROM`, standaard sales@kisch.nl) moet in Brevo bevestigd zijn. Voor productie hoort het domein kisch.nl bij Brevo aangemeld te zijn met de DNS-regels die Brevo opgeeft (DNS via PQR).
- Het logo in de mail is tekst ("KISCH, sinds 1895", met daarnaast "VITIQ"; `brand`, `tagline` en `brand2` in het sjabloon), geen plaatje: Outlook blokkeert plaatjes van buiten tot de ontvanger erop klikt, en in de donkere modus viel het paarse logo weg. Wie toch een plaatje wil, vult bij het sjabloon een adres in. De artikelen staan standaard alleen in de pdf-bijlage.
- **Stuur testmail** op de pagina Mail naar de klant stuurt het opgeslagen sjabloon naar het testadres (`POST /api/mail-test`).

**Sjabloon**

- **Instellingen → Mail naar de klant** (`/klantmail.html`): onderwerp, tekst boven de knop, extra regel bij een deellevering, afsluiting, kleur en logo. Rechts staat een voorbeeld dat meeverandert, ook op telefoonbreedte en als platte tekst, en met een echte levering uit Exact.
- In de teksten kun je velden zetten zoals `{aanhef}`, `{ordernummer}` en `{vervoerder}`. De opmaak (kop, knop, tabel) staat in `lib/mail.js`; het sjabloon staat in `mail-sjabloon.json` op de schijf.
- **Huisstijl**: kleuren (donkerpaars `#261442`, gele knop `#FCDA63`) en het logo zijn overgenomen van kisch.nl. Het logo staat als vormen in `lib/logo.js` en als PNG in `public/mail/kisch-logo.png`.
- **Pakbon als pdf** (`lib/pakbon-pdf.js`, met `pdfkit`): gaat als bijlage mee zodat de klant hem kan afdrukken; aan en uit te zetten in het sjabloon. Te bekijken via `/pakbon/<levernummer>.pdf`. De geprinte pakbon aan de paktafel (`/pakbon/<levernummer>`, `lib/pakbon.js`) heeft dezelfde huisstijl: logo, paarse kopregel, gele markering bij een deellevering. Naast het Kisch-logo staat het logo van VITIQ (`public/vitiq-logo.png`). Bij Gegevens staan ook **Besteld door** en **Je referentie**; die komen van de verkooporder (`orderInfo` in `lib/exact.js`). De contactregel onderaan komt uit `PAKBON_EMAIL` (standaard info@kisch.nl) en `PAKBON_PHONE` (standaard 020-6629398) en noemt het ordernummer. Lettertypen staan in `public/fonts` (Montserrat en Jost, SIL Open Font License). De pagina heeft marge 0, zodat de browser er geen datum en webadres omheen print.
- Afzender en antwoordadres: `MAIL_FROM` en `MAIL_REPLY_TO` (standaard sales@kisch.nl). In de demo en in acceptatie gaat elke mail straks naar `MAIL_TEST_TO`, nooit naar de klant.
- Nog te bouwen: het mailadres van "Leveren aan" uit Exact halen, de koppeling met een maildienst, en het versturen na een geslaagde boeking.

## Beveiliging tegen dubbel boeken en raden van de code

- **Dubbel boeken**: de terminal weigert een levering die in Exact al een trackingnummer heeft, en ook een levering die volgens het eigen verzendlog al geboekt is. Dat tweede vangt de droogloop op (er wordt dan niets teruggeschreven) en de keren dat terugschrijven mislukt. Alleen boekingen in dezelfde Exact-administratie en dezelfde nShift-omgeving tellen, dus een proef in de demo of in acceptatie houdt later geen echte levering tegen. De inpakker kan bewust kiezen voor **Toch opnieuw boeken**.
- **Twee tegelijk**: loopt er al een boeking voor een levering, dan wordt een tweede geweigerd.
- **Aanmeldcode** (`lib/throttle.js`): na 5 foute codes vanaf één adres is dat adres 15 minuten geblokkeerd. Na 10 foute codes binnen een uur op één pakstation, vanaf welk adres ook, is aanmelden op dat pakstation een uur dicht. Wie al aangemeld is, werkt gewoon door. De tellers staan in het geheugen; een herstart wist ze. Kies toch een lange code: de rem vertraagt raden, een korte code blijft te raden.

## Nog niet gebouwd

- Barcode op de pakbon en batchnummers in de regels.
- Gewicht uitlezen van een weegschaal.
- PostNL-opties avond, vóór 10:00 en vóór 12:00.
- Adrescorrectie terugschrijven naar Exact.

## Bestanden

```
server.js            routes en de boekstroom
lib/config.js        instellingen, vervoerders, verpakkingen
lib/nshift.js        nShift Transsmart APIv2
lib/exact.js         Exact Online REST API
lib/pakbon.js        pakbon als printbare pagina
lib/address.js       straat en huisnummer splitsen
lib/mock.js          voorbeeldleveringen voor testmodus
public/index.html    het scherm
scripts/test-nshift.js   losse test van de nShift-koppeling
scripts/selftest.js      controle van de losse onderdelen (npm test)
```

## Droogloop

Met `EXACT_WRITEBACK=0` leest de terminal wel uit Exact maar schrijft niets terug. Het scherm toont dan een balk "Droogloop". Bedoeld voor de eerste keren op de echte administratie, zolang er nog tegen nShift acceptatie wordt geboekt.

## Locaties van BizBloqs naar Exact

`node scripts/bizbloqs-naar-exact.js export.csv [uitvoermap] [--variant=laatste|geen] [--magazijn=Karperweg]` zet de Stock List-export uit BizBloqs om naar drie importbestanden voor Exact (opslaglocaties, artikelen per locatie en een voorraadtelling per locatie) en een `controle.txt` met alles wat nog nagekeken moet worden. Exact staat maximaal 10 tekens toe voor een locatiecode; de magazijncodes zijn er 11. `laatste` maakt van `A03-05-30-C` de code `A03-05-30C`, `geen` maakt er `A030530C` van. De volledige code komt in de omschrijving.

## nShift-account per pakstation

De login van nShift vul je in de terminal zelf in: **Instellingen** rechtsboven (`/instellingen.html`). De terminal test de login meteen en bewaart het wachtwoord versleuteld op de schijf (`nshift-accounts.json`, sleutel afgeleid van `SESSION_SECRET`). `NSHIFT_USER_n` en `NSHIFT_PASS_n` in de omgeving werken nog als terugvaloptie, maar zijn niet meer nodig.

Getest in de demo-administratie op 1-12-2026:

- **Opslaglocaties** (Import/Export > CSV/Excel > Opslaglocaties): "Anders gescheiden waarden", scheidingsteken `;`, kopregel Ja. Exact koppelt de kolommen zelf en importeert per 1.000 regels; klik op "Doorgaan met het importeren van huidig bestand" tot alles binnen is.
- **Artikelen per opslaglocatie**: zelfde stappen. Een artikel mag op meer dan één locatie staan.
- **Voorraadtelling**: geen kopregel in het bestand; in de wizard "Ja", "Aan een veranderende waarde", kolom 1, en dan de kolommen koppelen zoals bovenin het script staat. De telling komt als concept binnen en moet daarna in Exact verwerkt worden. Verwerken boekt de verschillen op de tegenrekening voorraad (voorraadverschillen).
- De app vindt een locatie ook op de omschrijving. Daardoor werken de bestaande stellinglabels (met de volledige code in de barcode) zonder aanpassing.

## Adres in de opmerking

Voor klanten zonder vast afleveradres boekt kantoor de order met "Leveren aan" op de verzameldebiteur
"Adres in opmerking" (postcode 0000AA) en zet het adres in de opmerking van de order:

```
Naam
t.a.v. …
Straat 12
1234 AB Plaats
```

- De terminal leest de opmerking van de order en van de levering. Herkent hij er één Nederlands adres in,
  dan staat dat als voorstel op het scherm. De inpakker kiest "Naar dit adres" of past het eerst aan.
  Zonder keuze kan er niet verzonden worden.
- Geen adres herkend (twee postcodes, buitenland, vrije tekst) en ook geen adres in Exact: het formulier
  "Ander afleveradres" opent vanzelf.
- Bij elke levering staat de link "Ander afleveradres". Het adres geldt alleen voor die zending; in Exact
  verandert niets. Het staat in het verzendlog (`receiver`), zodat label, pakbon en de pdf bij de mail
  hetzelfde adres tonen.
- Leveringen van de verzameldebiteur gaan alleen samen in één zending als het adres in de opmerking gelijk is.
- De track & trace-mail gaat naar "Besteld door" als dat een andere relatie is dan "Leveren aan"
  (eerst de contactpersoon van de order, dan de relatie). Anders naar "Leveren aan", zoals voorheen.

## Los label

Voor een zending zonder order in Exact (monsters, kerstpakketten, een nazending): de link "Los label"
in de kopbalk. De inpakker vult het adres in, of plakt het en klikt op "Invullen", kiest de dienst en de
colli en geeft op waarvoor het label is. De terminal boekt bij nShift en print het label.

- Er wordt niets naar Exact geschreven, er komt geen pakbon en er gaat geen mail naar de ontvanger.
- Het label staat bij Verzonden als "Los label", met waarvoor het was; herdrukken kan daar.
- Referentie bij nShift: `LOS<jjmmdd>-<pakstation>-<volgnummer>`.
- Wie binnen drie minuten voor hetzelfde adres nog een label maakt, krijgt eerst een vraag. Zo kost
  twee keer klikken geen tweede label.
