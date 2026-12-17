# Demo und Pilotprüfung

## Synthetischer Durchlauf

1. Im privaten Codespace oder mit der lokalen Startanleitung zwei Browserkontexte öffnen. In beiden das Demo-Dashboard öffnen. Auf dem ersten Gerät **Profil A**, auf dem zweiten **Profil B** wählen.
2. Unter **Heute** die Makrobilanz prüfen. **Ziele bearbeiten** öffnet das fortsetzbare Zielgespräch. Eine geänderte Vorschau prüfen und bestätigen. Die Vergleichsansicht zeigt beide Zielversionen samt Tagesgrenzen. **Tagesdetails** ändern die aktive Person oben nicht.
3. **Essen** öffnen, eine Mahlzeit speichern und bei Bedarf korrigieren. Unter **Rezepte** die vier Demo-Rezepte prüfen und importieren. Für beide eine Portion vorschlagen. Profil B kann die geteilte Portion unter **Essen** bestätigen oder ablehnen. Der Tagesstand zählt tatsächlich übernommene Portionen.
4. Über **Mehr** unter **Datenquellen verbinden** je Profil einen Apple-Zugang mit eigener Kennung erstellen. Der Token wird einmalig angezeigt. Die Dateien unter `tests/fixtures/imports` enthalten synthetische Payloads für die lokale API. Der Endpunkt liefert die Batch-ID. Der Worker verarbeitet den gespeicherten Batch und zeigt den letzten Import in der App. Waagenwerte ohne Messzeit sind als Beobachtungen sichtbar. Für den Verlauf können passende Beobachtungen gemeinsam für ihren Messtag bestätigt werden.
5. Unter **Training** ein Gerät hinzufügen, eine Trainingswoche anlegen und einen Termin vorschlagen. Beide Profile müssen dem gemeinsamen Termin zustimmen. **Testkalender abgleichen** verarbeitet den Auftrag in der synthetischen Test-Collection. Eine einmalige UID ist über die Trainings-API prüfbar.
6. Unter **Tagescheck und Erinnerungen** den **Testabend starten**. Die feste Testuhr wird auf 20:31 Uhr am Demo-Tag gestellt. Je Profil entsteht genau ein Tagescheck. Beide Geräte können den jeweils passenden Check öffnen, eine Frage beantworten und Nachträge ausdrücklich bestätigen.

`npm run worker` bearbeitet Aufträge fortlaufend. Ein einzelner Durchlauf ist mit `npm run worker -- --once` möglich. Die Demo-Schaltflächen verarbeiten dieselben Aufträge über den lokalen Worker-Code.

### Lokale Importbeispiele

Token und Zugangsdaten ausschließlich lokal setzen. Den Apple-Test in zwei Profilen mit getrennten Tokens wiederholen.

```bash
read -r FHC_TEST_TOKEN
curl --fail-with-body --json @tests/fixtures/imports/apple.json \
  -H "Authorization: Bearer ${FHC_TEST_TOKEN}" -H 'X-Health-Automation: daily' \
  http://127.0.0.1:3000/api/v1/imports/apple
unset FHC_TEST_TOKEN
```

Der Waagenadapter akzeptiert `POST /api/v1/imports/withings-ha` mit der Waagen-Fixture und einem separat ausgestellten Token. Ein identischer Batch hat dieselbe ID. Bei Apple-Tagesaggregaten ohne verifizierbare Export-Reihenfolge bleiben vorhandene Werte bei einem Konflikt erhalten. `exportedAt` ist ein optionaler Zeitstempel im Coach-Vertrag. Den echten iPhone-Export daraufhin prüfen, welche Zeitinformation er bereitstellt. Für die Beispiele sind Apple Health Auto Export JSON v2, Tagesaggregation, deaktivierte Einheitlokalisierung und deaktivierte Routen vorgesehen. [Metriken](https://help.healthyapps.dev/en/health-auto-export/export-format/health-metrics/) · [Workouts](https://help.healthyapps.dev/en/health-auto-export/export-format/workouts/)

## Synthetische Abnahme

| Arbeitspaket | Prüfbarkeit |
| --- | --- |
| Haushalt | Lokaler PostgreSQL-Start mit Demo-Daten, Guard mit Rollback, private Antworten, getrennte Sitzungen und Schreibrevisionen |
| Ziele | Makrorechnungen, Zielwechsel, Herausforderung, Kalendergrenzen, Doppelklick und getrennte Buchungskontexte |
| Mahlzeiten | Erfassung, Korrektur, Storno, bestätigungspflichtige Schätzung, wiederholbarer Rezeptimport und individuelle geteilte Portionen |
| Coach | Gemeinsamer Hermes-Adapter mit zwei simulierten Anbietern, typisierten Entwürfen und gebundenen Auftragsdaten |
| Datenquellen | Zwei Apple-Verbindungen mit gleicher Workout-ID, Wiederholung, Korrektur, unberechtigter Import und Waagenbeobachtung |
| Kalender | Getrennte Zustimmungen, parallele Worker, Kalender-UID, Wiederabgleich nach simuliertem Timeout, externe Änderung, Absage und Laststufenlogik |
| Tagescheck | Testabend zweimal parallel, zwei getrennte Tageschecks, lokale Antworten, Tagesabschluss und In-App-Kanal |

## Hermes und Kalender im Pilot

Der HTTP-Adapter adressiert das Hermes-Gateway über eine private HTTPS-URL. `HERMES_GATEWAY_URL` bezeichnet den Basispfad des Coach-Profils. `HERMES_GATEWAY_KEY` und `HERMES_ROUTING_KEY` bleiben im Backend. Die API verwendet bei unterstützter Version den Hermes-Sitzungsheader. Eine vorgeschaltete Integration muss die signierten Auftragsdaten `X-Coach-Job` vor dem Modellaufruf prüfen, ein konfiguriertes Modell für die authentifizierte Person auswählen und `X-Coach-Routing: verified` für die geprüfte Antwort setzen. Setze `HERMES_ACTOR_ROUTING=verified` erst nach zwei isolierten Modelltests. Für den Werkzeugzugriff muss das Gateway die kurzlebige Referenz auf `/api/integrations/hermes/mcp` weiterreichen. Die angebotenen Werkzeuge lesen gebundene Daten oder prüfen Entwürfe. Der Backend-Bestätigungspfad schreibt die Fachdaten. [Hermes API Server](https://hermesagent.com/docs/user-guide/features/api-server) · [Hermes MCP](https://hermesagent.com/docs/user-guide/features/mcp)

Der Kalenderadapter benötigt im Pilot eine eingeschränkte MCP-Brücke für `family` mit Schreiboperationen und verifizierbarem Lesepfad für Frei/Belegt, feste Request-ID, UID und Revision. Die tatsächlichen Namen und Transport-Details der zusätzlichen Lesewerkzeuge sind mit der installierten Brücke abzugleichen. Die Demo benutzt eine eigene synthetische Kalender-Collection in PostgreSQL.

## Offene Prüfungen vor echten Daten

- Einen frischen privaten Codespace prüfen. Danach jede Home-Screen-PWA über WLAN und Mobilfunk testen, einschließlich Push-Berechtigung, Zustellung und Link zum richtigen Profil.
- Das echte Ausgangsschema von `health_data` erfassen und gegen die synthetische Ausgangsmigration vergleichen. Verschlüsseltes Backup in separatem Speicher und Wiederherstellung in eine leere Testdatenbank prüfen. Health-API, Worker, Journal-Ausgabe und Monitoring gemeinsam umstellen. Den alten ungebundenen Import und Journal-Export erst beim koordinierten Übergang abschalten. Bei Abweichung die Migration stoppen und den Rückweg anhand des Bauplans prüfen.
- Pro iPhone einen manuellen Export mit den Health-Werten vergleichen. Pro Withings-Konto die externe Identität und Messzeit mit einer Testwiegung belegen. Falls der Home-Assistant-Pfad keine belastbare Ereigniszeit hat, bleibt der letzte beobachtete Stand mit manueller Bestätigung der Demo-Pfad.
- Je Person Hermes-Anbieterzuordnung, Bildfreigabe und Fallback mit dem realen Gateway testen. Fotos mit bekannten Mengen und echte BLS- bzw. Produktwerte gegen die Ausgaben prüfen. Die Demo enthält synthetische Nährwerte und vier Rezept-Fixtures. Freigegebener Vault-Import, BLS-Datenbestand und direkte Withings-Historie brauchen die vorgesehenen Datenquellen.
- Die Schreibprüfung der Kalenderbrücke in einer isolierten Collection durchführen, einschließlich unbekanntem Ausgang, paralleler Änderung und Absage. Einen echten Einzeltermin erst nach beiderseitiger Zustimmung prüfen.
- Web Push mit VAPID auf beiden iPhones verifizieren. Home Assistant Companion ist als alternativer Pilotkanal vorgesehen. Die einwöchige Pilotphase und Wiederherstellungsübung separat abnehmen.
