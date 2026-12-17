# Entwurf der ersten Iteration

Die folgenden Anforderungen dokumentieren den ursprünglichen Funktionsumfang und die Abnahmekriterien. Den startbaren Stand beschreiben der [Demo-Leitfaden](demo-und-pilot.md) und die [Hinweise zum Eigenbetrieb](self-hosting.md).

**Ziel** — Profil A und Profil B verwenden eine gemeinsame deutschsprachige Web-App mit einem Haushaltszugang, zwei auswählbaren Personen und einem gemeinsamen Hermes-Coaching-Profil. Beide können alle Coach-Daten einsehen. Die aktive Person bestimmt, wessen Ziele, Mahlzeiten, Messungen und Training gebucht werden. Beide sehen den täglichen Vergleich und erhalten jeden Abend ein eigenes kurzes Gespräch. Vereinbarte Trainings landen im Familienkalender.

**Erster lieferbarer Stand** — Im Browser zwei simulierte Geräte demselben Haushalt zuordnen. Auf beiden ein Zielgespräch führen, bestätigte Makros speichern, ein Essen buchen, beide Tagesbilanzen vergleichen und die Testuhr auf den Abend stellen. Je Gerät genau ein passendes Gespräch öffnen. Einen Trainingstermin im simulierten Familienkalender prüfen. Der Quellcode muss in einem frischen GitHub Codespace mit Testdaten startbar sein.

### Architekturentscheidung

Eine Anwendung mit einem gemeinsamen TypeScript-Domänenmodell, einer PostgreSQL-Datenbank und einem separaten Worker aus derselben Codebasis. Die PWA zeigt Daten und Bestätigungen. Das Backend kontrolliert Zugriffe, rechnet, versioniert und schreibt. Der Worker übernimmt Importe, Kalenderaufträge und Erinnerungen. Hermes führt die Gespräche und liefert typisierte Entwürfe. Der Betrieb des Tagebuchs bleibt bei KI-Ausfall möglich.

```mermaid
flowchart TD
  Phone[Zwei iPhones mit aktiver Person] -->|Privates HTTPS| App[Gemeinsame Coach PWA und Backend]
  Apple[Apple Watch je Person] --> Health[Apple Health je iPhone]
  Health -->|Health Auto Export JSON| Ingest[Import mit Gerätekennung]
  Scale[Withings Body Scan] --> HA[Home Assistant je Withings-Konto]
  HA -->|Freigegebene Sensoren| Ingest
  Ingest --> App
  Vault[Ausgewählte Obsidian-Notizen] -->|Lesender Import| App
  App <-->|Person und Gespräch pro Aufruf| Agent[Hermes-Gateway]
  Agent -->|Profil A| ModelA[Konfigurierter Hermes-Zugang A]
  Agent -->|Profil B| ModelB[Konfigurierter Hermes-Zugang B]
  App --> DB[(Bestehende PostgreSQL health_data)]
  Worker[Worker] <--> DB
  Worker -->|Vereinbarte Termine| Calendar[Familienkalender]
  Worker -->|Abendgespräch und Reminder je Gerät| Phone
  Worker -->|Gespräch über denselben Adapter| App
```

**Technik**: Next.js App Router, TypeScript strict, PostgreSQL, Drizzle mit SQL-Migrationen, Zod für Eingaben, Vitest und Playwright. Nutze eine gepflegte Auth-Bibliothek mit serverseitigen Sitzungen, z. B. Better Auth. Versionsstände beim Start kompatibel festlegen und im Lockfile fixieren. In Produktion private HTTPS-Adresse über Tailscale Serve auf Proxmox, bestehende Datenbank `health_data` mit minimal berechtigter Anwendungsrolle. In der Entwicklung lokale PostgreSQL im Dev Container. GitHub enthält Code, Anleitungen und synthetische Fixtures. Die eigentlichen Daten, der Vault und Zugangsdaten bleiben im Heimnetz. Zugriffe von beiden iPhones und von Home Assistant zum privaten Endpunkt getrennt testen. Falls HA das Tailnet nicht erreicht, internen HTTPS-Eingang nur für den HA-Adapter bereitstellen.

**Bestehende Datenbank weiterverwenden**

1. Produktion verwendet ausschließlich `health_data` für den Coach. Beide Personen teilen sich Tabellen und Haushaltsansicht. Die Personenzuordnung verhindert falsche Summen und Überschreiben. Entwicklung und CI simulieren das bestehende Schema in kurzlebigem PostgreSQL. Keine zweite produktive Health-Datenbank oder parallele Apple-Importstrecke anlegen.
2. Vor dem Umstieg die bestehende Health-API, den Worker, die Journal-Ausgabe und Monitoring erfassen. Schema und Daten sichern, Wiederherstellung testen. Importzugang während des Wechsels sperren, laufende Aufträge fertigstellen, Worker pausieren. Tabellen, Indizes, Schlüssel und Zeilenzahlen unter Sperre erneut prüfen. Unerwartete Daten oder Abweichungen stoppen die Migration. Vorhandene Datensätze nur nach eindeutiger Zuordnung übernehmen. Den leeren Initialstatus erkennt man an `singleton=true` und vier NULL-Feldern.
3. Versionierte SQL-Migration in einer Transaktion. `ingest_batches` behält seine ID und erhält einen eindeutigen Schlüssel aus Verbindung, Automation und Payload-Hash. `health_daily_metrics` erhält den Schlüssel (Profil, Quelle, Tag, Metrik), `health_daily_rollups` (Profil, Tag), `workouts` (Verbindung, externe Workout-ID). Alte zu enge Unique-Constraints ersetzen. Batch-Fremdschlüssel mit Profil und Verbindung absichern. `health_sync_status` von Singleton auf Status je Verbindung umstellen. Leerer Startstatus erzeugt keinen erfolgreichen Sync. Alle Joins, Upserts, Rollups, Backup- und Statusabfragen aktualisieren. Nur fehlende fachliche Tabellen ergänzen.
4. Bestehende Health-API und Worker gemeinsam aktualisieren oder deren Aufgaben atomar an den Coach übergeben. Alte ungebundene Schreibpfade deaktivieren. Pro Import genau ein zuständiger Worker und keine automatische Übertragung ins persönliche Journal. Beide simulierten Geräte prüfen, dann Eingang freigeben. Bei Fehlern vor Freigabe gemeinsam auf das gesicherte Schema und die vorherigen Dienstversionen zurückgehen. Nach neuen Eingängen zuerst diese sichern und einen verlustfreien Reparaturweg wählen.

### Machbarkeit und Ausfallverhalten

| Teil | Einschätzung | Beweis vor Freigabe und Rückfallweg |
|---|---|---|
| Ziele, Tagebuch und Ampel | Hoch | Die gleichen gespeicherten Eingaben liefern mit und ohne Hermes dieselben Summen. Bei KI-Ausfall führt ein lokaler Dialog mit denselben Feldern durch das Setup. |
| Withings über HA | Hoch für aktuelle Werte, bedingt für vollständige Historie | Zwei autorisierte Benutzer-IDs und je eine Testmessung. Ohne eindeutige Messzeit nur letzten beobachteten Stand anzeigen. Bestätigung per Tipp oder direkter Withings-Import für echte Messereignisse. |
| Apple Watch | Hoch für nachträgliche Tageswerte, begrenzt für Echtzeit | Je iPhone einen Testexport samt Wiederholung und verspätetem Export prüfen. Bei Lücken letzten Stand und manuellen Nachimport zeigen. |
| Hermes-Gateway mit zwei Profilen | Gemeinsame Coach-Logik, individuelle Modellwahl | Zwei simulierte Anbieter parallel testen. Text, Bild und Abendgespräch je Person prüfen. Bei Ausfall erhält die betroffene Person einen geführten Dialog. |
| Fotoschätzung | Gut für Entwürfe, begrenzt für Portionen | Zehn bekannte Testgerichte mit gewogenen Zutaten vergleichen, Abweichungen je Gericht protokollieren. Öl, Saucen und Portionsgröße korrigierbar halten. |
| Kalender | Hoch für Einzeltermine über die vorhandene Brücke | Bei simuliertem Timeout nach erfolgreichem Schreiben genau eine UID im Testkalender. Bei unklarer Rückmeldung „Synchronisierung offen“ anzeigen. |
| Erinnerungen | Hoch für Fälligkeit, Zustellung geräteabhängig | Auf beiden Home-Screen-Installationen Benachrichtigung testen. Aufgaben bleiben zusätzlich in der App sichtbar. |
| Vergleich und Abendgespräch | Gut für Tagesbilanz und Gesprächslogik | Zeit simulieren, beide Geräte parallel prüfen, verspätete Importe und doppelte Jobs wiederholen. Die In-App-Sitzung bleibt bei fehlendem Push abrufbar. |

### Bedienung und fachliche Regeln

**Erster Start**

1. Beim ersten Start Haushaltszugang einrichten und auf jedem iPhone „Wer nutzt dieses Gerät?“ mit Profil A oder Profil B beantworten. Diese Wahl als Gerätestandard für Abend-Pushs speichern. Aktive Person bei jeder Buchung sichtbar machen, Wechsel mit einem Tipp. Zeitzone `Europe/Berlin`. Quellen und Benachrichtigungen je Person einrichten.
2. Der Coach fragt nach dem Hauptziel, z. B. Gewicht halten, Körperzusammensetzung verändern oder stärker werden. Zielgewicht und Zeithorizont sind optional. Er fragt nach vorhandenen Tageszielen, Essensvorlieben und Ausschlüssen, Trainingserfahrung, Zeitfenstern, verfügbaren Geräten und gewünschten Erinnerungen. Je Schritt eine kurze Frage. Antworten lassen sich korrigieren und später fortsetzen.
3. Kalorien, Protein, Kohlenhydrate und Fett in kcal bzw. g pro Tag gemeinsam festlegen. Eingabe als konkrete Grammziele oder als Prozentsätze mit 100 % Summe bei gegebener Energie. Optional bei fehlender Vorgabe zuerst einen beobachteten Durchschnitt vollständig dokumentierter Tage als Ausgangswert anbieten oder mit der Person ein vorläufiges Ziel wählen. Bei fehlender Grundlage bleiben Felder offen. Keine vorgegebenen Diäten, Diagnosen oder automatisch abgeleiteten Defizite. Bei fehlendem Ziel bleibt die Erfassung nutzbar.
4. Das Backend zeigt die Plausibilitätsrechnung `4 × Protein_g + 4 × KH_g + 9 × Fett_g`. Bei Abweichung über 5 % vom Energieziel bietet es eine Korrektur oder explizite Übernahme mit Begründung an. Der Schwellenwert ist eine Produktentscheidung. Nährwertangaben eines Lebensmittels bleiben für gebuchte Energie maßgeblich. Protein kann als Mindestziel oder Zielbereich definiert werden. Für jedes Ziel sind Unter- und Obergrenze separat editierbar.
5. Der Agent speichert den Entwurf über `propose_goals`. Die App zeigt alle Werte, Startdatum und Unterschiede zum bisherigen Plan. „Ziele übernehmen“ autorisiert exakt diese Version. Der Agenten-Workflow ruft serverseitig `activateGoals` auf und liest das Ergebnis zurück. Ein abgelaufener oder geänderter Entwurf braucht erneute Bestätigung. Erfolgreicher Abschluss führt direkt zu „Heute“. Der Nutzer tippt die Werte kein zweites Mal ein.

**Heute und Verlauf**

- Startansicht mit Schnellaktionen für Essen, Wasser, Kreatin und Training. Pro Ziel Ist, Soll, Differenz, Einheit und gut lesbarer Balken. Farbe immer mit Text. Tagsüber bei offenen Mengen „noch offen“, innerhalb des Zielbereichs grün, oberhalb der Obergrenze rot. Bei abgeschlossenem Tag unterhalb des Zielbereichs gelb. Ein erreichtes Mindestziel bleibt grün. Unvollständige Tage und fehlende Ziele grau kennzeichnen. Ampeln sind Zielvergleiche und keine medizinische Bewertung.
- Bei jedem Speichern serverseitig neu summieren. Nur bestätigte, aktive Einträge zählen. `Tagesrest = Tagesziel − verzehrte kcal`. `Wochenrest = Summe der gültigen Tagesziele Mo–So − gebuchte kcal dieser Zieltage`. Negative Werte sichtbar lassen. Bei fehlenden Zieltagen Teilzeitraum nennen, unvollständige Tage zählen und Schätzung kennzeichnen. Ein nicht erfasster Tag gilt nicht als eingespart. Aktivitätsenergie separat anzeigen und nicht automatisch dem Essensbudget gutschreiben.
- Zeige sieben Tagesbalken sowie 7-/30-/90-Tage-Kurven für Gewicht, Fettmasse in kg, Muskelmasse in kg und optional Fettanteil in %. Pro Tag letzte bestätigte Messung und gleitendes Mittel aus vorhandenen Tageswerten der letzten sieben Kalendertage mit Anzahl der Messpunkte. Bei Lücken keine Nullen einsetzen. Fettfreie Masse und Muskelmasse sind getrennte Größen. Neben jeder Karte Quelle, Messzeit bzw. Beobachtungszeit und letzter erfolgreicher Sync.
- Synthetischer Rechentest: 2.000 kcal, 150 g Protein, 215 g KH, 60 g Fett ergeben 2.000 kcal. Bei 1.350 kcal, 95 g Protein, 130 g KH und 50 g Fett verbleiben 650 kcal, 55 g Protein, 85 g KH und 10 g Fett. Mit 5.350 kcal seit Montag und sieben Zieltagen zu 2.000 kcal verbleiben 8.650 kcal. Ein Zielwechsel ab Donnerstag auf 2.100 kcal erhöht das Wochenziel auf 14.400 kcal. Die Werte sind reine Testdaten.

**Familienvergleich „Wir zwei“**

- Auf „Heute“ die Partnerkarte dauerhaft zeigen. In „Wir zwei“ beide Tagesstände nebeneinander oder mobil untereinander anzeigen. Der Sprung in die Details der anderen Person ändert den aktiven Buchungskontext nicht. Woche und einzelne Tage sind nachträglich abrufbar.
- Je Person und lokalem Tag eine kompakte Zusammenfassung als `daily_scorecards` speichern. Quellen sind bestätigte Mahlzeiten, gültige Zielversion, Tagesabschluss, Trainingsplan und verknüpfte Einheiten. Bei jeder Änderung, auch nachträglichen Korrekturen und verspäteten Watch-Daten, betroffene Tage neu berechnen. Revision und Berechnungszeit anzeigen. Eine ältere Revision darf eine Korrektur nicht überschreiben.
- Zeige kcal, Protein, Kohlenhydrate und Fett als Ist/Ziel mit Einheit, Zielbereich und Status. Bei Überschreitung die Differenz zur persönlichen Obergrenze ausweisen, z. B. „Fett 74 g · 9 g über deinem Bereich“. Bei fehlenden Mengen „unvollständig“, bei fehlendem Ziel „offen“. Trainingsstatus je Termin „geplant“, „Bestätigung offen“, „erledigt“, „verschoben“ oder „ausgelassen“. Nur ausdrücklich bestätigtes Auslassen zählt als ausgelassen. Ein Ruhetag bleibt neutral.
- Wochen-Challenge ab Montag. Pro abgeschlossenem, vollständig erfasstem Tag höchstens ein Punkt für jedes erreichte konfigurierte Ernährungsziel. Unabhängig davon je ein Punkt pro erledigtem, fälligem Trainingstermin. Nur erledigte und ausdrücklich ausgelassene Termine gehören in den Nenner. Für den Vergleich erreichte von bewertbaren Zielen und Quote zeigen, zusätzlich offene Tage und Termine. Bei unvollständiger Woche den Stand als vorläufig kennzeichnen. Keine Wertung für weniger Essen, mehr Gewichtsverlust oder Überschreiten eines Mindestziels. Bei null bewertbaren Zielen „noch offen“. Beispiel für den Test mit vier Ernährungszielen und einem ausgelassenen Training bei drei erfüllten Zielen ergibt 3/5. Nach Korrektur auf erledigt ergibt sich 4/5.

**Essen und Rezepte**

- Wege zur Erfassung sind Foto aus Kamera oder Mediathek, Text, iOS-Tastaturdiktat, Rezeptportion, Favorit und manuelle Eingabe. Normiere das Foto, entferne Metadaten, begrenze Größe und Bildabmessungen. Die Übertragung an einen Modellanbieter braucht eine verständliche Freigabe. Lösche temporäre Bilder nach Verarbeitung, Abbruch oder spätestens nach 24 Stunden. Keine Bilder oder Gesprächsinhalte in Diagnoseprotokollen.
- Bei bekanntem Gericht zuerst die gespeicherte Rezeptversion anbieten. Sonst liefert der Coach Zutaten, Mengen, Einheiten, roh/gegart, Annahmen, plausible Unter- und Obergrenze und höchstens eine gezielte Rückfrage je Schritt. Energie und Makros aus bestätigten Produktwerten oder BLS 4.0 mit Quellenangabe berechnen. Für unbekannte Zutaten explizit markierte Schätzwerte erlauben. Fehlende Makros als unbekannt kennzeichnen. Ein Entwurf wird erst nach Bestätigung gebucht. Änderungen und Löschungen aktualisieren Tages- und Wochenwerte.
- Importiere nur freigegebene Markdown-Dateien aus dem Rezeptordner und separat ausgewählte Tipps. Erkenne Tabellen, Listen, mehrere Rezepte je Datei, optionale Zutaten, Portionszahlen und fehlende Werte. Pfad, Abschnitt, Inhalts-Hash und Version speichern. Änderungen legen eine neue Version an. Bewährte Korrekturen zur Prüfung gegenüberstellen. Historische Mahlzeiten behalten ihre Nährwertkopie. Unklare Mengen landen in einer Prüfliste. Markdown-Inhalte als Daten behandeln. Keine eingebetteten Anweisungen ausführen.
- Erst Vorlieben, Ausschlüsse und geprüfte Portionswerte filtern, dann passende Portionen nach Restenergie und offenen Makros sortieren. Bis zu drei Vorschläge mit nachvollziehbarer Begründung. Für ein gemeinsames Gericht individuelle Portionsgrößen berechnen, jede Person bestätigt ihre Portion selbst. Ein gemeinsamer Vorschlag teilt nur Gericht und freigegebene Portionsinformation.

**Training und Kalender**

- Gemeinsames Geräteinventar mit verfügbarer Last, Abstufungen, Platz und Höhe. Persönliche Auswahl von Trainingstagen, Dauer, bevorzugten Übungen und Einschränkungen. Der Coach erstellt eine editierbare Woche mit Übungen, Alternativen, Sätzen, Wiederholungsbereich, Pause und Lastvorschlag. Er berücksichtigt nur bestätigte Geräte. Anfangslasten stammen aus bestätigten eigenen Angaben oder einer protokollierten Einstiegseinheit. Bei fehlender Historie ist „Last wählen“ korrekt.
- Im Training jeden Satz mit Last, Wiederholungen und optional verbleibenden Wiederholungen erfassen. Nach Abschluss nächste Einheit vorschlagen. Beispielregel für den Prototyp: Sind alle Arbeitssätze zweimal am oberen Ende des vereinbarten Bereichs mit bestätigter Reserve abgeschlossen, die nächste vorhandene Gewichtsstufe anbieten. Bei Problemen oder fehlenden Sätzen Rückfrage stellen. Änderungen sind Vorschläge. Eine Apple-Watch-Aufzeichnung kann mit der passenden Einheit verbunden werden, der Plan und die Satzdaten bleiben erhalten.
- Ein Plan ist ein Entwurf. Nach Wahl von Datum, Uhrzeit und Dauer prüft das Backend verfügbare Kalenderdaten auf Überschneidungen. Nur Frei-/Belegt-Zeiten an den Coach geben. Vor Bestätigung Ziel „Familienkalender“, Titel, Zeit und Teilnehmende anzeigen. Bei gemeinsamem Training Zustimmung beider erfassen. Pro Termin genau ein Eintrag mit neutralem Titel „Training“ und optional freigegebenem Kürzel. Körperwerte, Notizen und Makros bleiben privat.
- Änderungen und Absagen gelten nur für eigene, von der App erzeugte Einzeltermine. Bei externer Abweichung beide Stände zeigen und neu entscheiden lassen. Termin, Kalenderstatus und tatsächlicher Trainingsabschluss sind getrennte Zustände. Ein verstrichener Termin zählt nicht als absolviertes Workout.

**Erinnerungen**

- Je Profil Regeln für Wiegen, Wasser, Kreatin, Protein und Training mit Wochentagen, Zeitfenster, Ruhezeit, Schlummerfunktion, Tageslimit und Kanal. Wasser in ml, Kreatin als optionaler Erledigt-Status, Protein aus Mahlzeiten, Training aus bestätigten Terminen. Keine Dosierung vorgeben. Vor Versand Zustand erneut prüfen. Eine veraltete Waagenbeobachtung löst höchstens die Frage „Schon gewogen?“ aus.
- Web Push nach freiwilliger Aktivierung auf der installierten iPhone-PWA. Alternativ pro Gerät Home Assistant Companion auswählen. Ein aktiver Kanal je Regel, generischer Sperrbildschirmtext, Details erst nach Login. Bei abgewiesener Berechtigung Tagesliste in der App. Abgelaufene Push-Abos entfernen. Versandannahme und tatsächliche Erledigung unterscheiden.

**Tägliches Abendgespräch**

1. Für jede Person täglich um 20:30 Uhr Ortszeit ein Gespräch anlegen, Uhrzeit je Person änderbar. Pro Profil und lokalem Datum genau eine Sitzung und ein initialer Versandauftrag, auch bei Neustart, Zeitumstellung oder zwei Workern. Am zugeordneten Gerät die Nachricht „Dein Tagescheck ist bereit“ mit Link zur Sitzung anzeigen. Bei deaktiviertem Push als offene Karte anbieten. Bei Ausfall innerhalb des Abendfensters bis 22:00 Uhr nachholen, danach nur die Karte anzeigen. Ruhezeiten haben Vorrang. Beim Profilwechsel am Gerät die Zuordnung für den Versand nur nach expliziter Änderung umstellen.
2. Vor Zustellung und beim Öffnen Tag, Zielversion, Mahlzeiten, offene Schätzungen, Training und letzten Import lesen. Vollständig erfasste Tage erhalten einen kurzen Rückblick mit einer Frage für morgen. Auch nach manuellem Tagesabschluss das Gespräch anbieten. Eine schon geführte Abendsitzung am selben Tag verhindert einen zweiten Anstoß.
3. Bei leerem Tag fragt Hermes „Was hast du heute gegessen und getrunken? Du kannst es auch kurz diktieren.“ Bei Lücken konkret nachfragen, z. B. „Mittagessen ist erfasst. Gab es danach noch etwas?“ Pro Schritt eine Frage. Erlaubte Antworten umfassen „nichts weiter“, „später“ und „weiß ich nicht“. Ein fehlender Eintrag bleibt unbekannt. Bei offenem Training „Hast du dein Training erledigt, verschoben oder ausgelassen?“ Eine ausstehende Watch-Synchronisierung kenntlich machen. Wasser, Kreatin und Wiegen nur bei aktiver Routine und offener Frage einbeziehen.
4. Hermes fasst Nachträge als änderbaren Entwurf mit Person und Datum zusammen. Vor der Übernahme aktuelle Einträge und Revision prüfen, bei Überschneidungen nachfragen. Nach Bestätigung einmalig buchen, Tag bei vollständiger Rückmeldung abschließen, Vergleich aktualisieren und einen Vorschlag für morgen geben. Antworten nach Mitternacht gehören zum ursprünglichen Datum. Unbeantwortete Sitzungen bleiben offen und erzeugen keine erfundenen Daten oder weiteren automatischen Pushs.
5. Die App plant die Sitzung unabhängig von der Modellverfügbarkeit. Bei Ausfall oder unzulässigem Modell führt ein kurzer regelbasierter Dialog durch dieselben Schritte. Die App übernimmt Status und Antworten beim Fortsetzen. Der Worker versendet keine zweite Erinnerung zum selben Anlass.

### Datenmodell und Verträge

Eine Haushaltsanmeldung gewährt beiden Mitgliedern Leserechte auf sämtliche Coach-Daten im Haushalt. Der Server hält `household_id`, `device_id`, `active_profile_id` und eine Kontextrevision je Sitzung. Alle personenbezogenen Tabellen führen `profile_id`. Fremdschlüssel prüfen die Zuordnung. Profilwechsel invalidiert offene Schreibfreigaben dieser Sitzung. Ein Wechsel auf einem Handy wirkt sich nur dort aus. Andere Haushalte, anonyme Besucher und nicht autorisierte Geräte sind ausgeschlossen. Gerätetoken für Importe bleiben an die jeweilige Datenquelle gebunden. Der Worker bearbeitet Aufträge mit fest gespeicherter Person und Datum.

| Tabellen | Felder und Invarianten |
|---|---|
| `households`, `profiles`, `devices`, `connections` | Haushaltszugang, zwei benannte Profile, Gerätestandard, aktive Person je Sitzung, Zeitzone, externe Kennung, Token-Hash, Widerruf, letzte Synchronisierung. Je externer Identität höchstens eine aktive Zuordnung. |
| `coach_drafts`, `goal_versions`, `goal_ranges` | Typ, Nutzlast, Hash, Entwurfsrevision, Ablaufzeit, Bestätigung, Gültig-ab-Datum, kcal, P/KH/F in g, optional Zielgewicht, Modus und Grenzen. Je Profil und Tag gilt genau die zuletzt freigegebene passende Version. |
| `recipes`, `recipe_versions`, `ingredients`, `foods` | Haushalt, Quelle, stabiler Abschnittsschlüssel, Hash, Portionen, Mengenbasis, Nährwerte je 100 g bzw. pro Portion, Prüfflag, Quelle und Datenstand. |
| `meals`, `meal_items`, `day_status`, `habit_entries` | Zeit, lokaler Tag, Bestätigungsstatus, Nährwertkopie, Schätzspanne, Herkunft, Revision, Tagesabschluss, ml und Erledigungen. Änderungen an abgeschlossenen Tagen markieren den Tag zur erneuten Prüfung. |
| `ingest_batches`, `health_daily_metrics`, `health_daily_rollups`, `workouts`, `health_sync_status`, `weigh_ins` | Fünf bestehende Importtabellen wie oben migrieren. Wiegung je Verbindung und Mess-ID ergänzen. Messzeit, Beobachtung, Import und Quellrevision unterscheiden. |
| `equipment`, `exercises`, `plans`, `sessions`, `sets`, `workout_links` | Geräteanforderungen, Planrevision, Soll/Ist, Satznummer, Last, Wiederholungen, optionale Reserve. Eindeutige Zuordnung einer Watch-Aktivität zu einer absolvierten Einheit. |
| `appointments`, `participants`, `calendar_links` | Termin-ID, Zustimmung je Teilnehmer, Zeit, Status, feste Request-ID, externe UID, letzter synchronisierter Stand, Konfliktstatus. Gemeinsamer Termin mit getrennten Trainingsprotokollen. |
| `reminder_rules`, `push_subscriptions`, `outbox`, `audit` | Profil, Regel, Fälligkeit, Kanal, eindeutiger Auftragszweck, Versuch, Lease, nächster Versuch, Fehlerklasse. Audit enthält Akteur, Aktion, Zeit und Objekt-ID. |
| `daily_scorecards` | Eindeutig (Profil, lokaler Tag). Zielversion, Istwerte und Grenzen, Differenzen, Vollständigkeit, Trainingsstatus, erreichte und bewertbare Ziele, offene Ziele, Quellrevision, Stand. |
| `evening_sessions`, `evening_answers` | Eindeutig (Profil, Bezugsdatum) bzw. (Sitzung, Antwort-ID). Fälligkeit, Kanal, Zustellstatus, Gesprächs-ID, Zustand, nächster Schritt, Entwurf und Abschluss. Outbox eindeutig je Sitzung und Anlass. |

Zeitpunkte in UTC, lokale Tage und Gewohnheiten in der Profilzone. Kalendergrenzen nach lokalen Mitternächten berechnen, auch bei Sommerzeitwechsel. Dezimalwerte ohne Zwischenrundung summieren. Auf der Oberfläche angemessen runden. Für mutationsfähige APIs `Idempotency-Key` pro Profil und Operation speichern. Gleicher Schlüssel mit anderem Inhalt ergibt `409`. Bei konkurrierenden Änderungen Revision vergleichen. Entwurfsaktivierung, Fachdaten und Folgeauftrag atomar schreiben.

| Schnittstelle | Auftrag |
|---|---|
| `GET /api/v1/today?date=…`, `GET /api/v1/trends?days=…` | Persönliche Ziele, Ist/Rest, Vollständigkeit, Quellenstatus, nächste Einheit und Aufgaben. |
| `POST /api/v1/session/active-profile`, `GET /api/v1/household/comparison?date=…` | Person für diese Sitzung aktivieren, Kontextrevision erhöhen. Beide Tageskarten und Wochenwerte liefern. |
| `GET /api/v1/evenings/{id}`, `POST /api/v1/evenings/{id}/answers`, `POST /api/v1/evenings/{id}/confirm` | Auf Bezugsdatum und Person fixiertes Gespräch fortsetzen. Bei falscher aktiver Person Wechsel anbieten. Versioniert und idempotent abschließen. |
| `POST /api/v1/onboarding/answers`, `POST /api/v1/drafts`, `POST /api/v1/drafts/{id}/confirm` | Gespräch fortsetzen, typisierten Entwurf anlegen und nach Prüfung von Hash, Profil, Version und Gültigkeit genau einmal aktivieren. Ablehnen und Bearbeiten separat anbieten. |
| `POST /api/v1/meals`, `PATCH /api/v1/meals/{id}`, `DELETE /api/v1/meals/{id}`, `POST /api/v1/habits` | Manuelle Buchung, Korrektur, Storno und Gewohnheiten. Entwurfsbestätigung verwendet dieselbe Buchungsfunktion. |
| `POST /api/v1/meal-estimates`, `GET /api/v1/recipes/suggestions`, `POST /api/v1/days/{date}/close` | Schätzentwurf, passende Rezeptportionen und Tagesabschluss. Der erste Aufruf übergibt eine kurzlebige Bildreferenz an den gemeinsamen Hermes-Adapter. |
| `POST /api/v1/imports/apple`, `POST /api/v1/imports/withings-ha`, `GET /api/v1/connections` | Gerätetoken nur für genau eine Quelle. JSON-Schema und Einheiten prüfen. `202` erst nach dauerhaft gespeicherter Annahme mit Batch-ID. Synchronisationsstatus nach Verarbeitung fortschreiben. |
| `POST /api/v1/sessions`, `POST /api/v1/sessions/{id}/sets`, `POST /api/v1/appointments/{id}/approve`, `POST /api/v1/appointments/{id}/cancel` | Training dokumentieren, Termine nach Freigabe synchronisieren und eine bestätigte Absage verarbeiten. |
| `PUT /api/v1/reminders/{id}`, `POST /api/v1/push/subscriptions`, `POST /api/v1/reminders/{id}/snooze` | Regeln, Empfangsgerät und Schlummern an die Sitzung binden. |

Beispiel für einen vom Coach erzeugten synthetischen Zielentwurf. Die Rückgabe enthält `draft_id`, `revision`, `payload_hash`, `expires_at` und die berechnete Plausibilitätsprüfung.

```json
{
  "kind": "goals",
  "effective_from": "2027-01-04",
  "objective": "maintain",
  "weight_target_kg": null,
  "energy_kcal": 2000,
  "protein_g": 150,
  "carbs_g": 215,
  "fat_g": 60,
  "ranges": {
    "energy_kcal": {"min": 1900, "max": 2100},
    "protein_g": {"min": 150, "max": null},
    "carbs_g": {"min": 200, "max": 230},
    "fat_g": {"min": 55, "max": 65}
  }
}
```

### Integrationen und Vertrauensgrenzen

**Ein gemeinsames Hermes-Gateway**

Profil A und Profil B nutzen dasselbe Hermes-Gateway mit gemeinsamen Regeln und derselben Haushaltsansicht. Die App spricht ausschließlich mit dem Hermes-Gateway. Im Gateway wird je Person ein Hermes-Profil mit eigenen Zugangsdaten eingerichtet. Die Modellwahl kann je Profil abweichen. Die App benötigt dafür weder Modellnamen noch Anbieterzugangsdaten.

- Das Backend übermittelt pro Aufruf die serverseitig bestimmte anfragende Person (`actor_profile_id`), Gesprächs-ID, Kontextrevision, den Bezugstag und die benötigten Haushaltsdaten. Bei ungeklärter Identität zuerst „Profil A oder Profil B?“ fragen. Der Name in einem Satz wie „Profil B hat mitgegessen“ löst keinen Wechsel aus. Wer für beide kocht, kann zwei Portionen als benannte Einzelbuchungen prüfen und bestätigen. Für die Modellwahl zählt die anfragende Person, auch wenn sie Portionen für beide erfasst. Die Buchungsziele (`target_profile_id` je Portion) werden separat bestätigt. Ein verspäteter Entwurf bleibt der ursprünglichen Person zugeordnet.
- Serverseitigen Hermes-Adapter im privaten Netz verwenden. Installierte Gateway-Version, aktivierten API-Server, Authentifizierung und Session-Unterstützung prüfen. Wenn unterstützt, über `POST /v1/chat/completions` und serverseitig gebundene `X-Hermes-Session-Id` je Gespräch arbeiten. Nur neue oder bestehende API-Sitzungen dieses Adapters verwenden. Bei fehlender Sitzungsunterstützung Kontext explizit aus der App laden. Gateway-Schlüssel ausschließlich im Backend halten. Den Zugriff auf den Coach auf die benötigten Werkzeuge begrenzen.
- MCP-Werkzeuge für `get_onboarding_state`, `get_day_summary`, `get_household_comparison`, `get_evening_state`, `find_recipes`, `get_equipment`, `get_training_history`, `read_meal_input`, `propose_goals`, `propose_meal`, `propose_training`, `propose_evening_update` und `get_draft_status`. Kurzlebige Auftragsreferenzen serverseitig an Person und Bezugsdatum binden. Nur das Backend aktiviert bestätigte Entwürfe. Der Coach braucht weder direkte SQL-Rechte noch allgemeine Shell-, Archiv- oder Kalenderwerkzeuge.
- Bilder nach Freigabe mit kurzlebiger Referenz übergeben. Bildfähigkeit je Person prüfen. Bei fehlender Bildfähigkeit Text, Diktat und Rezeptauswahl anbieten.
- Die Zuordnung in Hermes muss vor dem ersten Modellaufruf greifen. Der Adapter übermittelt den vom Server authentifizierten Personenkontext als technische Auftragsdaten. Bei der Integration prüfen, wie die installierte Hermes-Version diese Zuordnung unterstützt. Namen im Prompt oder eine Gesprächs-ID allein reichen dafür nicht aus. Bei einem Profilwechsel eine passende Sitzung für die neue Person laden.
- Anfragen einschließlich Bildanalyse, Wiederholungen und Abendgesprächen bleiben beim für die Person eingerichteten Zugang. Fehlt die Zuordnung oder fällt der Anbieter aus, erhält die betroffene Person einen regelbasierten Dialog. Für die Entwicklung zwei simulierte Anbieter hinter demselben Hermes-Adapter verwenden.

**Withings**. Erwachsene teilen die Waage über die Withings-App und autorisieren in HA je eine Verbindung mit verschiedener Withings-Benutzer-ID. Dieselbe Entwickleranwendung kann beide Verbindungen bedienen. Bei nach dem 11. Oktober 2026 angelegten Konten die von HA genannte Withings+-Voraussetzung prüfen. Die Zuordnung wird nach Testwiegungen je Profil bestätigt. Bei Abweichungen in Withings korrigieren und importierte Daten nachvollziehbar berichtigen.

- Eine HA-Automation sendet pro Verbindung nur freigegebene Werte mit Einheit, beobachteter Zeit, optionaler echter Messzeit und optionaler Mess-ID per authentifiziertem HTTPS-POST. Wiederhole die Übertragung nach Ausfall und periodisch als Abgleich. `unknown` und `unavailable` als fehlend behandeln. Kein Erkennen der Person anhand des Gewichts. Felder unterschiedlicher Messzeiten getrennt lassen.
- Ein HA-Zustandswechsel belegt keine vollständige Wiegung. Ohne belastbare Messzeit oder ID pro Verbindung und Metrik nur einen aktualisierbaren letzten Stand speichern. Bei manueller Tagesbestätigung auswählen, welche Werte tatsächlich zusammengehören. Gleiche Werte an zwei Tagen und ein HA-Neustart müssen korrekt behandelt werden. Für lückenlose automatische Historie bei fehlender Ereignisqualität den direkten Withings-Abruf `Measure.Getmeas` mit eigenem OAuth je Person, `grpid`, `date`, `modified` und überlappendem Nachladen vorsehen. Bei direktem Import ist HA eine Statusanzeige. Ein Ereignis hat nur eine kanonische Quelle.

**Apple Watch**. Je iPhone Health-Zugriff erteilen, Health Auto Export mit zwei REST-Automationen konfigurieren, JSON v2, pro Gerät widerrufbarer Bearer-Token. Automatische REST-Exporte sind eine Premium-Funktion. Zunächst Schritte und aktive Energie als zusammengefasste Tageswerte sowie Workouts ohne Routen importieren. Optional später Schlaf und Ruhepuls nach separater Freigabe. Ersten Export entsperrt manuell starten, mit Apple Health abgleichen und anschließend ein überlappendes Zeitfenster bis sieben Tage verwenden. Bei längerem Ausfall manueller Bereichsimport. Der Zeitplan unter iOS ist unverbindlich.

- Parse `data.metrics[]` mit `name`, `units`, `data[].date`, `qty` und `data.workouts[]` mit `id`, `name`, `start`, `end`, `duration` in Sekunden. Zeitangaben mit UTC-Offset auswerten. Nur vereinbarte Typen und Einheiten übernehmen. Tagesaggregate ersetzen, wiederholte Übertragungen niemals addieren. Pro Tag und Metrik eine konsolidierte Datenreihe. Konflikte ohne belastbare Reihenfolge markieren und durch frischen Export auflösen. Ein leerer Export löscht keine Werte. Watch und iPhone nicht separat aufsummieren. Workout-Energie ist keine zweite Quelle für Tagesenergie.
- Vorschläge zum Verknüpfen nach Profil, Sportart und zeitlicher Überlappung. Zweifelhafte Treffer bleiben zur Prüfung offen. Nach Bestätigung zählt die kombinierte Einheit einmal. Für beide iPhones je eigene Anzeige „Letzter Import“ und „Daten bis“. Tests mit gleichem Tag, unterschiedlichen Profilen und korrigiertem Export.

**Familienkalender**. Der Worker verwendet die vorhandene MCP-Schreibbrücke als normaler Client über privaten Transport und ein eingeschränktes Gateway. Das Gateway setzt `calendar` fest auf `family` und prüft Terminberechtigung. Der Coach hat nur Vorschlagsrechte. Lesepfad für Frei/Belegt und Rückabgleich separat anbinden. Vor dem Anlegen direkt erneut auf Kollisionen prüfen. Bei unerreichbarem Kalender Auftrag offen halten. Der Kalender kann zwischen Prüfung und Schreiben verändert werden, deshalb nach dem Anlegen nochmals auf Konflikte prüfen.

```json
{
  "calendar": "family",
  "request_id": "coach-01966a92-86d5-74fa-b051-003bcd8d5011",
  "title": "Training",
  "start": "2027-01-05T18:00:00+01:00",
  "end": "2027-01-05T18:45:00+01:00"
}
```

Erzeuge die `request_id` einmal pro Termin und verwende bei Wiederholung dieselben Daten. `cal_create_event` gibt `uid` und `already_existed` als JSON-Text im MCP-Ergebnis zurück. Auch bei HTTP 200 `isError` auswerten. UID speichern und Eintrag zurücklesen. Änderungen mit `cal_update_event`, Absagen mit `cal_delete_event`, jeweils nur anhand gespeicherter eigener UID. Vor Änderungen auf externe Bearbeitung prüfen. Bei konkurrierenden Änderungen ist ein Versionsvergleich mit dem gelesenen Stand im Gateway nötig. Bis dahin Konflikte manuell lösen. Bei unbekanntem Ausgang zuerst abgleichen. Nach einer Absage darf ein verspäteter Create-Job den Termin nicht wiederherstellen.

### Aufträge zur Umsetzung

#### A · Haushaltszugang und bestehende Health-Datenbank

Lege im Repository `src/app`, `src/domain`, `src/server`, `src/adapters`, `src/worker`, `db/migrations`, `tests/fixtures`, `tests/e2e`, `.devcontainer` und `.github/workflows` nach Bedarf an. Erstelle README, `AGENTS.md`, `.env.example` mit Platzhaltern, Lockfile und Compose für die lokale Datenbank. Definiere `npm ci`, `npm run db:migrate`, `npm run db:seed:demo`, `npm run dev`, `npm run worker`, `npm run check`, `npm test`, `npm run test:e2e` und `npm run build`. Demo-Seeding nur in der Testumgebung. GitHub Actions prüft Typen, Lint, Migration, Tests und Build mit synthetischen Daten. Port-Vorschau privat. Kein Zugriff aus Codespaces oder CI auf das Heimnetz.

Das bestehende Schema von `health_data` als synthetische Ausgangsmigration nachbilden. Die im Bauplan beschriebene Umstellung auf zwei Personen inklusive Primärschlüsseln, Status je Verbindung und Rollback testen. Eine gemeinsame Anmeldung, zwei Geräte, aktive Person je Sitzung und gemeinsame Leserechte liefern. Produktionsumstellung erst im koordinierten Schritt mit E.

**Abnahme** — Frischer Codespace startet. Beide Personen sehen die Einträge beider Profile. Parallele Buchungen schreiben zu den jeweils gewählten Personen. Ein Gerätewechsel beeinflusst das zweite Handy nicht. Anonyme Zugriffe, ungültige Gerätetoken und veraltete Schreibfreigaben scheitern. Migration mit leerem Startstatus gelingt, unerwartete Datensätze bleiben erhalten und stoppen die Automatik. Private Antworten mit `private, no-store` ausliefern, Service Worker speichert nur statische Inhalte.

#### B · Zielgespräch, Dashboard und Familienvergleich

Nach A zuerst das lokale Interview, den Fake-Coach und die gemeinsamen Entwurfsverträge implementieren. Versionierte Ziele, Onboarding-Fortsetzung, Tages- und Wochenrechnung, Makrobalken, Verlauf und Datenstatus liefern. Tests für die synthetischen Beispiele dieses Bauplans, Zielwechsel, unvollständige Woche, zwei parallele Bestätigungen und Sommerzeit. Die Karte „Wir zwei“ mit gespeicherten Tagesständen und Wochen-Challenge implementieren. Beim Lesen der Partnerdetails die aktive Person beibehalten. Nach Korrekturen und verspäteten Importen neu berechnen.

**Abnahme** — Ziele beider Personen sind gemeinsam sichtbar. Ein Wechsel verwirft die alte Schreibfreigabe. Ein Doppelklick erzeugt eine Zielversion. Bei 74 g Fett und einer Obergrenze von 65 g zeigt die Karte +9 g. Fehlende Einträge bleiben offen. Drei erreichte von fünf bewertbaren Zielen ergeben 60 %, nach Korrektur eines Trainings auf erledigt 80 %.

#### C · Mahlzeiten und Rezeptkatalog

Nach B manuelle Erfassung, Korrektur, Storno, Diktat über Systemtastatur, Foto-Entwurf, Favoriten und Portionen bauen. Lesenden Markdown-Importer mit Vorschau, Quellenangabe und Versionsvergleich ergänzen. Synthetische Sammlung mit vier Rezepten, Tabelle mit einer und drei Portionen, optionale Zutat und unbekannte Einheit abdecken. Nährwertabgleich und Vorschlagssortierung implementieren. Gemeinsames Essen mit zwei individuellen Portionen und namentlicher Vorschau ermöglichen.

**Abnahme**: Eine halbe Portion halbiert die Nährwerte. Nach Rezeptänderung bleibt der Vortag reproduzierbar. Wiederholter Import erzeugt keine Dubletten. Ohne KI kann eine Mahlzeit vollständig gebucht werden. Offene Schätzungen verändern die Bilanz erst bei Übernahme. Dieselbe Mahlzeit mit zwei Portionsgrößen erscheint je einmal in der richtigen Tagesbilanz.

#### D · Ein gemeinsames Hermes-Coaching-Profil

Nach B und C das Hermes-Gateway über einen gemeinsamen Adapter einbinden. Anfragende Person, Gespräch und Buchungsziele gemäß den oben beschriebenen Regeln unterscheiden. Gemeinsame Vergleichsdaten, Auftragstoken und typisierte MCP-Entwürfe implementieren. Die Anbieterwahl in Hermes belassen. Richte je Profil eine eigene Modellroute ein. Mit zwei simulierten Anbietern, fiktiven Daten und einem neutralen Testbild entwickeln.

**Abnahme** — Das Gateway verarbeitet beide Gespräche über ihre eigenen Profile. Bei fehlender Zuordnung fragt die App nach. Namensnennung und Buchung gemeinsamer Mahlzeiten ändern die Anbieterwahl nicht. Verspätete Antworten nach Profilwechsel können keine falsche Bilanz verändern. Tests prüfen Text, Bild, Abendauftrag und Wiederholung. Bei Ausfall einer Modellroute bietet die App der betroffenen Person den geführten Dialog an. Das andere Profil bleibt getrennt. Ein Wechsel des Modells in Hermes gelingt ohne Änderung der App.

#### E · Waage und Apple Watch

Nach A und B die beiden Importadapter samt Zuordnungsseite, Einheitenprüfung, Überlappungslogik, Fehleransicht und reproduzierbaren Fixtures liefern. Für Withings die Qualität der Zeitstempel als eigenes Abnahmekriterium prüfen. Bei Bedarf direkten Ereignisadapter ergänzen oder die eingeschränkte Historie im Produkt ausweisen. Für Apple die iPhone-Einrichtung und Berechtigungen dokumentieren. Bestehende Health-API, Worker und alle Datenbankabfragen gemeinsam mit der Migration aus A umstellen. Den alten Eingang ohne Personenbindung schließen, den bisherigen Journal-Export für Coach-Daten deaktivieren und den Rückweg testen. Keine weitere produktive Health-Datenbank anlegen.

**Abnahme**: Zwei Personen mit identischem Gewicht und gleichem Datum bleiben getrennt. Beobachtungen nach Neustart, unveränderte Folgemessung, partielle Felder, erneuter Batch, korrigierte Schrittzahl und verspätetes Workout korrekt verarbeiten. Eine leere Quelle erzeugt keine falschen Nullen. Gerätetest pro iPhone und Waagenprofil separat dokumentieren. Beide Tageswerte bleiben gemeinsam sichtbar. Gleiche externe Workout-ID auf zwei Verbindungen erzeugt zwei richtige Zuordnungen. Ein Fehler im Rollout lässt die bisherigen Dienste wiederherstellbar.

#### F · Training und Familienkalender

Nach A und B Geräte, persönliche Trainingspläne, Satzprotokoll und Terminzustimmung implementieren. Nach E Watch-Zuordnung ergänzen. Kalenderadapter mit Fake und isolierter Test-Collection entwickeln. Den gemeinsamen Termin als ein Objekt mit mehreren Teilnehmern führen. Nur konkrete Einzeltermine in den Kalender übertragen.

**Abnahme**: Vorschläge respektieren das verfügbare Equipment. Ein abgelehnter Termin erzeugt keinen Auftrag. Ein gemeinsam bestätigter Termin erzeugt eine UID. Teste Timeout nach erfolgreichem Anlegen, wiederholte Bestätigung, Verschieben, externe Änderung, Absage und nachlaufenden Worker. Alle Schreibtests außerhalb des echten Familienkalenders ausführen. Ohne Abschluss bleibt ein verstrichener Termin offen. Erst bestätigtes Auslassen, Erledigen oder Verschieben ändert die Wertung im Familienvergleich.

#### G · Proaktives Abendgespräch, Erinnerungen und Pilotbetrieb

Nach B bis F den Worker mit profilgebundenen Erinnerungen, Ruhezeiten, Verschieben, Abhaken und Push-Einrichtung verbinden. Jobs per Lease reservieren, nach Ablauf erneut aufnehmen, bei temporären Fehlern mit wachsendem Abstand wiederholen, nach fünf Fehlversuchen zur Prüfung markieren. Ungültige Eingaben und widerrufene Logins sofort anzeigen. Für Push einen stabilen Tag je Fälligkeit nutzen. Ein unklarer Versand kann doppelt zugestellt werden, daher im Zweifel nur im Aufgabenbereich anzeigen.

Pro Person und Tag standardmäßig um 20:30 Uhr Europe/Berlin eine Abendsitzung über das gemeinsame Hermes-Profil anbieten. Anfragende Person für die Modellwahl ist die im Abendauftrag gespeicherte Person, auch bei Wiederholungen und zwischenzeitlichem Profilwechsel. Benachrichtigung je zugeordnetem Gerät, einmalige Outbox, Gesprächsfortsetzung und geführten Ausfallmodus gemäß den oben beschriebenen Regeln bauen. Fehlende Mahlzeiten und offenes Training gezielt erfragen. Bei vollständigen Daten Rückblick und Ausblick geben. Nachträge bestätigen und die Vergleichskarte aktualisieren.

**Abnahme** — Feste Testuhr mit zwei parallelen Workern. Für zwei Personen genau zwei Gespräche mit je höchstens einem initialen Push. Leerer Tag, Lücken, vollständiger Tag, ausgefallenes Training, später Watch-Import, Antwort nach Mitternacht, Neustart, Zeitumstellung, Ruhezeit, fehlende Berechtigung und verspätete Antwort nach Profilwechsel testen. Eine offene Sitzung erzeugt keine erfundenen Einträge. Ein erledigter Reminder wird vor Versand unterdrückt. Bei Ausfall von KI, Kalender oder Apple-Import funktioniert das Tagebuch weiter. Neustart findet offene Aufträge. Auf beiden iPhones über WLAN und Mobilfunk anmelden, Push testen und eine Woche parallel nutzen. Vor echten Daten verschlüsseltes Backup in separatem Speicher und Wiederherstellung in eine leere Testdatenbank prüfen. Bei Fehlern vorheriges freigegebenes Image und kompatible Migrationen verwenden. Beobachtung auf letzte erfolgreiche Importe, ausstehende Aufträge und Fehlerklassen begrenzen.

### Pilotfreigabe

**Pilotfreigabe**: A bis G mit synthetischen Daten bestanden, Profile und Geräte eindeutig zugeordnet, mindestens ein echter Einzeltermin nach Zustimmung auf beiden Geräten sichtbar, je Person verifizierte Anbieterzuordnung im gemeinsamen Hermes-Profil, richtige Abendgespräche auf beiden Geräten, aktualisierte Vergleichskarten, fehlende Funktionen sichtbar gekennzeichnet. Bei bestätigter Fehlzuordnung den betroffenen Import sofort anhalten. Nach sieben Tagen prüfen, ob der Zeitaufwand für Essen, die Zahl der Korrekturen, verpasste Wiegungen, Kalenderdubletten und unnötige Pushs für beide akzeptabel sind.

### Technische Referenzen

- [Withings für mehrere Personen](https://support.withings.com/hc/en-us/articles/45704433267601-Scales-Setting-up-your-scale-for-multiple-users) · [Home Assistant Withings](https://www.home-assistant.io/integrations/withings/) · [Benutzerbindung im HA-Code](https://github.com/home-assistant/core/blob/dev/homeassistant/components/withings/config_flow.py) · [HA-Messsensoren](https://github.com/home-assistant/core/blob/dev/homeassistant/components/withings/sensor.py) · [Withings API](https://developer.withings.com/api-reference/)
- [Health Auto Export REST](https://help.healthyapps.dev/en/health-auto-export/automations/rest-api/) · [Hintergrundgrenzen](https://help.healthyapps.dev/en/health-auto-export/automations/) · [Metriken](https://help.healthyapps.dev/en/health-auto-export/export-format/health-metrics/) · [Workouts](https://help.healthyapps.dev/en/health-auto-export/export-format/workouts/)
- [OpenAI zur Abo-Nutzung](https://openai.com/policies/sign-in-with-chatgpt-terms/) · [Unterstützte Anwendungen](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt) · [Hermes-Anbieter](https://hermesagent.com/docs/integrations/providers) · [Hermes API und Sitzungen](https://hermesagent.com/docs/user-guide/features/api-server) · [MCP](https://hermesagent.com/docs/user-guide/features/mcp)
- [GitHub Codespaces](https://docs.github.com/en/codespaces/quickstart) · [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) · [Web Push für iOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) · [Max Rubner-Institut, Bundeslebensmittelschlüssel 4.0, CC BY 4.0](https://blsdb.de/download)
