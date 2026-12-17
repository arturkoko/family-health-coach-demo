# Family Health Coach

Deutschsprachige Web-App für Ernährung und Training in einem Haushalt. In der Demo haben **Profil A** und **Profil B** jeweils ein Tagebuch, eigene Ziele und einen Trainingsverlauf. Die Haushaltsansicht zeigt die Tagesstände beider Profile.

- Mahlzeiten manuell, per Chat, Diktat oder Foto erfassen und gespeicherte Schätzungen korrigieren.
- Im Assessment Ziele für Ernährung und Training besprechen. Nach der Freigabe zeigt die App die Zielversion und den Trainingsplan mit bearbeitbarer Satztabelle.
- Mahlzeiten aus gemeinsamen Rezepten portionieren, Geräte und Laststufen als Markdown importieren und den persönlichen Verlauf pro Übung ansehen.
- Geräteimporte, einen Testkalender, Tageschecks und Erinnerungen mit synthetischen Daten ausprobieren.

## Demo lokal starten

Voraussetzungen sind Node.js 24 und Docker Compose.

```sh
cp .env.example .env.local
```

Ersetze in `.env.local` den Platzhalter für `BETTER_AUTH_SECRET` durch die Ausgabe von `openssl rand -hex 32`. Die übrigen Voreinstellungen sind für die lokale Demo gedacht.

```sh
docker compose up -d --wait db
npm ci
npm run db:migrate
npm run db:seed:demo
npm run dev -- --hostname 127.0.0.1
```

Das Dashboard öffnet unter [localhost:3000](http://localhost:3000). Über den Profilumschalter wechselst du zwischen Profil A und Profil B. Ein privates Browserfenster simuliert ein weiteres Gerät. Datum und Inhalte der Demo sind fest vorgegeben. Hermes, Spracherkennung und Kalender sind in diesem Modus simuliert. Foto- und Diktatfunktionen zeigen den Ablauf mit synthetischen Antworten.

Der [Demo- und Pilotleitfaden](docs/demo-und-pilot.md) zeigt den vollständigen Ablauf einschließlich Geräteimport, Testkalender und Abendgespräch. Der [Entwurf der ersten Iteration](docs/iteration-1.md) erläutert die fachlichen Regeln und ursprünglichen Abnahmekriterien.

## Tests

```sh
npm run check
npm test
npx playwright install chromium
npm run test:e2e
npm run build
python3 -B -m unittest discover -s ops/hermes
```

Die [Beispielkonfiguration für GitHub Actions](docs/github-actions-example.yml) enthält dieselben Prüfungen für eine CI-Umgebung.

## Eigenbetrieb

Die [Hinweise zum Eigenbetrieb](docs/self-hosting.md) erklären, wie App, Datenbank, Worker und optionaler Hermes-Router konfiguriert werden. Bei einem externen Modell- oder Transkriptionsanbieter werden die für den jeweiligen Auftrag nötigen Eingaben an dessen Dienst übertragen. Beide Haushaltsprofile können innerhalb desselben Haushalts auf die gemeinsame App zugreifen.
