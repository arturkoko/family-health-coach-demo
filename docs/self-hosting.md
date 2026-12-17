# Eigenbetrieb

Die Web-App und der Worker nutzen dieselbe PostgreSQL-Datenbank. Die Beispieldienste in [ops/self-hosted](../ops/self-hosted) erwarten eine Installation unter `/opt/family-health-coach/current` mit Node.js 24, ein eigenes Dienstkonto und eine private `runtime.env` unter `/etc/family-health-coach`. Pfade und Dienste können je nach Installation angepasst werden.

## App und Datenbank

1. Starte zuerst die lokale Demo aus der [README](../README.md) mit einem separaten, synthetischen Datenbestand.
2. Richte eine separate Produktionsdatenbank und eine eigene Datenbankrolle für die App ein. Für eine leere Datenbank kannst du die SQL-Dateien unter `db/migrations` mit der vorgesehenen Migrationsrolle in der angegebenen Reihenfolge anwenden. Verwende die Demo-Seed-Daten ausschließlich für die Demo. Für das passende leere Altschema gibt es unten einen getrennten Migrationsweg.
3. Konfiguriere für den Betrieb `COACH_MODE=production`, `DATABASE_URL`, `BETTER_AUTH_SECRET` und `BETTER_AUTH_URL`. Der letzte Wert ist die eigene private HTTPS-Adresse der App. Speichere diese Werte und etwaige weitere Zugangsdaten außerhalb des Repositorys.
4. Binde den Webdienst an Loopback und nutze privates Tailscale Serve mit Zugriffsbeschränkung auf die Haushaltsmitglieder. Die App erwartet die von Serve gesetzte Identität sowie den konfigurierten Host. Beide Profile teilen sich den Zugriff innerhalb des Haushalts.
5. Lege den Haushalt einmalig mit `node --import tsx src/server/bootstrap-household.ts` und der Betriebsumgebung an. Das Skript liest ein JSON-Objekt mit `email` und einem mindestens 20 Zeichen langen `password` von der Standardeingabe und legt Profil A und Profil B an. Verwende anschließend die private App-Adresse für den Gerätezugang.
6. Erstelle den Build mit `npm run build`. Starte App und Worker mit den Beispieldiensten oder direkt mit `npm start -- --hostname 127.0.0.1 --port 3300` und `npm run worker`.

### Optionaler Übergang vom unterstützten Altschema

[Die Produktionsmigration](../db/production/prepare-installed-health.sql) prüft Tabellenstruktur und leeren Ausgangsbestand des Altschemas. Für die Beispiele unter `ops/self-hosted` setzt du `COACH_DB_CONTAINER` auf den eigenen PostgreSQL-Container und `COACH_DB_ADMIN` auf dessen Administrationsrolle. `init-role.sh` legt die Anwendungsrolle an. `backup-and-restore-check.sh rehearsal` benötigt zusätzlich `COACH_BACKUP_DIR` mit einem bereits eingerichteten, absoluten Backup-Verzeichnis. Das Skript verschlüsselt den Dump und stellt ihn in einer separaten Prüfdatenbank wieder her. Der Schlüssel liegt unter `/etc/family-health-coach/backup.key` und muss separat vom Backup geschützt werden.

Prüfe zuerst die Migration und die Anwendungsrolle in der Wiederherstellung. Der Live-Pfad von `migrate-installed.sh` erwartet einen begründeten Cutover und die explizite Freigabe `--apply-verified-cutover`. Vor einer Änderung an laufenden Diensten müssen die bisherigen Schreibpfade pausiert sein. Abweichungen vom erwarteten Schema oder bereits vorhandene Messdaten brechen die Migration ab.

## Optionaler Hermes-Router

Der Router unter [ops/hermes](../ops/hermes) erwartet die native Hermes-API auf Loopback. Konfiguriere `HERMES_NATIVE_ORIGIN` mit deiner Loopback-URL und binde zu jedem aktiven Slot die passende Datenbank-Profil-ID und einen eigenen Hermes-API-Schlüssel.

| Einstellung | Zweck |
| --- | --- |
| `COACH_PROFILE_A_ID`, `HERMES_PROFILE_A_KEY` | Datenbank-Profil-ID und nativer API-Schlüssel für Profil A |
| `COACH_PROFILE_B_ID`, `HERMES_PROFILE_B_KEY` | Eigene Profil-ID und eigener Schlüssel für Profil B |
| `HERMES_PROFILE_A_NAME`, `HERMES_PROFILE_B_NAME` | Namen der Hermes-Profile, standardmäßig `profile-a` und `profile-b` |
| `HERMES_PROFILE_A_PROVIDER`, `HERMES_PROFILE_B_PROVIDER` | Optionale Vorgabe eines Anbieters je Route |
| `COACH_MCP_URL` | HTTPS-Adresse des eigenen MCP-Rückkanals einschließlich `/api/integrations/hermes/mcp` |
| `HERMES_GATEWAY_KEY`, `HERMES_ROUTING_KEY` | Zugangsschlüssel und Signaturschlüssel, abgestimmt mit der App |

Installiere den Trainings-Skill zusammen mit dem Router. Für den Rückkanal tragen die beiden systemd-Beispiele Zertifikate und Schlüssel einer eigenen CA ein. Setze `COACH_BRIDGE_BIND` in der Umgebung des Rückkanals auf die private Schnittstelle. Der Rückkanal erwartet mTLS und eine signierte Auftragsreferenz. Die App erhält `HERMES_GATEWAY_URL` für die private HTTPS-Route zum Router. Aktiviere `HERMES_ACTOR_ROUTING=verified` in der App, nachdem beide Slot-Bindungen geprüft wurden.

Die optionale Transkription verwendet einen eigenen OpenRouter-Schlüssel als systemd-Credential. Eine leere Credential-Datei lässt die Transkription deaktiviert. Wenn sie konfiguriert ist, sendet der Router die Aufnahme zur Transkription an den Anbieter. Umfang und Verarbeitung der Eingaben hängen auch bei den anderen KI-Funktionen vom eingestellten Modellanbieter ab.

Der Buchungstest `python3 ops/hermes/smoke-booking.py "$COACH_ORIGIN" --profile 'Profil B'` verwendet eine selbst gesetzte private Tailscale-Adresse. Verwende für den Test synthetische Eingaben. Kalender, Geräteexporte und Push-Zustellung lassen sich separat einrichten und auf Testdaten prüfen. Den Ablauf beschreibt der [Demo- und Pilotleitfaden](demo-und-pilot.md).
