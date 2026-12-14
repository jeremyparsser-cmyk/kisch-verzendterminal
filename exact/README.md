# Knop "Verzenden" in Exact Online (Flex)

`Extension.JKZBV_Verzenden_v1_0_3.xml` zet een knop **Verzenden** op de verkooporder
(`SlsSalesOrderEntry.aspx`). De knop opent de verzendterminal in een nieuw tabblad met
`/?order=<verkoopordernummer>`; de terminal zoekt daar zelf de levering bij.

Getest in de demo-administratie (999) op 23-11-2026:

| Pagina | Knop zichtbaar | Nummer in de link |
| --- | --- | --- |
| Verkooporder (`SlsSalesOrderEntry.aspx`) | ja | ja, `{SalesOrderNumber}` |
| Goederenlevering aanmaken (`SlsShipmentEntry.aspx`) | ja | nee, alle velden blijven leeg |
| Bestaande levering (`SlsShipmentHistory.aspx`) | nee, Exact staat uitbreiden van deze pagina niet toe | n.v.t. |

Let op: het veld heet `{SalesOrderNumber}` (component `SalesOrderHeader`), niet `{OrderNumber}`.

Installeren in een administratie: Stamgegevens > Flex > Ontwikkelaar: Extensions onderhouden >
JKZBV_Verzenden > administratie toevoegen bij "Voor administraties" > versie openen > Installeren.
Dat laatste moet vanuit de administratie zelf.

# Knop "Track & trace" in Exact Online (Flex)

`Extension.JKZBV_TrackTrace_v1_0_0.xml` zet een knop **Track & trace** op de verkooporder. De knop
opent `/tt?order=<verkoopordernummer>` op de terminal (zie `lib/track.js`): bij één zending met één
nummer sta je direct op de pagina van PostNL of Parts Express, anders komt er een kort lijstje.
De pagina werkt zonder aanmelden, zodat kantoor geen pakstationcode nodig heeft.
