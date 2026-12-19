# OHB-PCMS Production Deployment Guide (Ubuntu 24.04 LTS)

## 1. Required Production Environment Variables
Store secrets in `/etc/ohb-pcms/ohb-pcms.env` (`chmod 600`, owned by `ohbpcms:ohbpcms`), never in source code or git. See `/deploy/.env.production.example`:
- `APP_NAME=OHB-PCMS`
- `NODE_ENV=production`
- `APP_ENV=production`
- `DEBUG=false`
- `HOST=127.0.0.1` (optional; binds loopback behind Apache/Nginx, defaults to `0.0.0.0`)
- `PORT=1119` (must match `deploy/apache-ohb-pcms.conf` and `deploy/ecosystem.config.cjs`)
- `DATABASE_URL=postgresql://ohb_user:<STRONG_PASSWORD>@127.0.0.1:5432/ohb_pcms` (or omit and set `SQLITE_DB_PATH=/opt/ohb-pcms/data/ohb_pcms.db`; do not leave placeholder values in production)
- `SECRET_KEY=<openssl rand -hex 32>`
- `SMTP_ENCRYPTION_KEY=<openssl rand -hex 32>`
- `ACCESS_TOKEN_EXPIRE_MINUTES=60`
- `APP_URL=https://your-domain.example`
- `CORS_ORIGINS=https://your-domain.example`
- `VITE_API_BASE_URL=/api/v1`
- `DATA_DIR=/opt/ohb-pcms/data`
- `UPLOAD_DIR=/opt/ohb-pcms/uploads`
- `BACKUP_DIR=/opt/ohb-pcms/backups`
- `MAX_UPLOAD_SIZE_MB=25`
- `TIMEZONE=Africa/Addis_Ababa`
- `ENABLE_AUDIT_LOG=true`
- `ENABLE_BACKUP=true`
- `BACKUP_RETENTION_DAYS=30`

> **Runtime Note**: The active backend is the Node.js Express server (`server.ts` compiled to `server.js`, requiring Node.js `>=22.5` for embedded SQLite support and using `scrypt$` password hashes). Do **not** deploy the legacy `/backend` Python/FastAPI directory, which uses an incompatible schema/API contract (`argon2` hashes, `username`-only login, `requiresBootstrap`, and `ohb_refresh_token`).

## 2. Deployment Steps Summary
1. Build frontend & server bundle: `npm ci && npm run build` (outputs `dist/` and `server.js`).
2. Ensure `public/assets/aistudio/Oromia_Aligned_All_In_One_2026_d7909365.csv` and `public/assets/aistudio/Oromia_Polio_Campaign_All_Sheets_Combined_c6b1b254.csv` are present.
3. Take a database backup before restarting the service so automatic startup migrations (`001`–`004`) apply safely without data loss.
4. Start/restart the unified Node.js service on port `1119` via PM2 (`/deploy/ecosystem.config.cjs`) or systemd (`/deploy/ohb-pcms.service`).
5. Configure Apache 2.4 HTTPS reverse proxy (`/deploy/apache-ohb-pcms.conf`) replacing `your-domain.example` with your server domain, forwarding `/api/` and `/api` to `http://127.0.0.1:1119`, and serving `dist/` with SPA fallback excluded for `^/api($|/)`.
6. Enable daily automated backups and log rotation:
   ```bash
   sudo cp /opt/ohb-pcms/deploy/ohb-pcms-backup.service /etc/systemd/system/
   sudo cp /opt/ohb-pcms/deploy/ohb-pcms-backup.timer /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now ohb-pcms-backup.timer
   sudo cp /opt/ohb-pcms/deploy/logrotate-ohb-pcms /etc/logrotate.d/ohb-pcms
   ```

## 3. Health Monitoring & Post-Deployment Verification
- Verify local backend: `curl -sS http://127.0.0.1:1119/api/v1/health`
- Verify HTTPS proxy: `curl -sS https://your-domain.example/api/v1/health`
- Verify login endpoint returns JSON `401` (never `404` or HTML): `curl -sS -X POST -H "Content-Type: application/json" -H "X-Requested-With: OHB-PCMS" -d '{"identifier":"check","password":"wrong"}' https://your-domain.example/api/v1/auth/login`
- Verify persistence across restart: `pm2 restart ohb-pcms` (or `sudo systemctl restart ohb-pcms`).
