# Sub-account Event Monitor

Receiver for the Marketplace app **Sub-account Event Monitor** (Private). It does three things:

1. `GET  /monitor/oauth/callback`: finishes the install, exchanges the code for tokens and stores them.
2. `POST /monitor/webhook`: accepts HighLevel webhooks, **rejects anything without a valid `X-GHL-Signature`** (Ed25519), skips duplicates and logs events.
3. `GET  /monitor`: password-protected dashboard of installs and recent events. `GET /monitor/api/check` proves OAuth works by reading one contact.

No npm packages. Node 18+.

## Deploy on yousufquranacademy.com

1. Copy this folder to the server, for example `/opt/event-monitor`.
2. In the Marketplace: open the app, then **Manage > Secrets**. Copy the Client ID and Client Secret into a `.env` file (see `.env.example`). Never commit `.env`.
3. Run: `set -a; . ./.env; set +a; node server.js` (or use pm2 or systemd).
4. Put an HTTPS reverse proxy in front so that `https://yousufquranacademy.com/monitor/...` reaches `127.0.0.1:3000`. Nginx example:

   ```
   location /monitor/ { proxy_pass http://127.0.0.1:3000; proxy_set_header Host $host; }
   ```
5. Check `https://yousufquranacademy.com/monitor/health` returns `ok`.
6. In the Marketplace: **Build > Advanced Settings > Auth > Install link > Show**, and open that link while signed in to the app test account (Testing page). Approve the three scopes.
7. In the test sub-account, create or edit a contact (or book an appointment). It appears at `https://yousufquranacademy.com/monitor` within seconds.

## Configured in the portal

- Redirect URL: `https://yousufquranacademy.com/monitor/oauth/callback`
- Default webhook URL: `https://yousufquranacademy.com/monitor/webhook`
- Events: ContactCreate, ContactUpdate, AppointmentCreate
- Scopes: contacts.readonly, contacts.write, calendars/events.readonly

## Notes

- Webhook public keys rotate on 2026-12-21 07:30 UTC. Both keys are already included. Remove the old one in `app.js` afterwards.
- Refresh tokens rotate on use. The code always stores the newest one.
- The dashboard stays disabled (503) until `DASHBOARD_PASSWORD` is set. Events contain CRM data, so keep it private.
- `node test.js` runs the offline tests.

## Own-server deploy kit (`deploy/`)

1. Point the DNS A records for `yousufquranacademy.com` and `www` at the server (replaces GitHub Pages; nginx serves the same site from a clone of the repo, so redeploy the site with `git -C /var/www/yousufquranacademy pull`).
2. Copy this folder to the server, `cd` into it, run `sudo CERT_EMAIL=you@example.com ./deploy/install.sh`. The first run creates `/opt/event-monitor/.env` and stops.
3. Edit `/opt/event-monitor/.env` (Client ID/Secret from Manage > Secrets, a long `DASHBOARD_PASSWORD`), then run the script again. It ends by checking `/monitor/health`.
