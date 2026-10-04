# SQLite / Python deployment

## Local development

Requires Python 3.

```bash
python3 server.py
```

Open **http://127.0.0.1:8000/** in the browser. Do not double-click `index.html` for the live workbench.

On the first launch, the server creates `magic_rewards.db` and seeds the default 34-student roster. If the browser already has the old IndexedDB database, the app sends that data to `/api/bootstrap` once and SQLite becomes the source of truth.


Useful checks:

```bash
python3 test_server.py
curl http://127.0.0.1:8000/api/health
```

## Production

The Python service should bind to **127.0.0.1:8000**. Nginx serves the static files and proxies only `/api/` to the Python service.

- `magic-rewards.service` is a systemd unit example.
- `nginx-api.conf.example` is the API location block to add inside the existing HTTPS server.
- The production database is kept outside the Git checkout by systemd's `StateDirectory`.

After deployment:

```bash
systemctl enable --now magic-rewards.service
curl http://127.0.0.1:8000/api/health
```

Then reload Nginx after adding the API location.

## Data model

The browser still uses the same JavaScript data shape, but SQLite stores normalized tables:

- students
- groups
- records
- shop
- redeems
- prizes
- draws
- wishes
- rounds
- round_snapshots
- settings

Point values are stored as **integer tenths** (`13` means `1.3`) instead of SQLite REAL values. SQLite documents that INTEGER values are exact while floating-point values are approximate, so this avoids decimal artifacts at the storage layer.

Score writes are sent as API batches and committed in one SQLite transaction. Shop redemption has a dedicated transaction that checks the balance and stock and performs the deduction + redemption record atomically.

## Important migration rule

Do not delete the old browser IndexedDB until the first SQLite migration has been verified and a JSON backup has been made.

Once the server is initialized, it is the authoritative database. A second browser/client will load the existing SQLite state rather than seeding its own copy.