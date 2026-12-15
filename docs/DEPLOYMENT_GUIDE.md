# OHB-PCMS Production Deployment Guide (Ubuntu 24.04 LTS)

## 1. Required Production Environment Variables
Store secrets in `/etc/ohb-pcms/ohb-pcms.env` (`chmod 600`, owned by `ohbpcms:ohbpcms`), never in source code or git. See `/deploy/.env.production.example`:
- `APP_NAME=OHB-PCMS`
- `APP_ENV=production`
- `DEBUG=false`
- `DATABASE_URL=postgresql+psycopg://ohb_user:<STRONG_PASSWORD>@127.0.0.1:5432/ohb_pcms`
- `SECRET_KEY=<openssl rand -hex 32>`
- `ACCESS_TOKEN_EXPIRE_MINUTES=60`
- `CORS_ORIGINS=https://polio.ohb.gov.et`
- `VITE_API_BASE_URL=https://polio.ohb.gov.et/api/v1`
- `UPLOAD_DIR=/opt/ohb-pcms/uploads`
- `MAX_UPLOAD_SIZE_MB=25`
- `TIMEZONE=Africa/Addis_Ababa`
- `ENABLE_AUDIT_LOG=true`
- `ENABLE_BACKUP=true`
- `BACKUP_RETENTION_DAYS=30`

## 2. Deployment Steps Summary
1. Follow `/docs/INSTALL_UBUNTU_24.04.md` to provision PostgreSQL 16, Python 3.12 virtualenv, Vite frontend build (`/var/www/ohb-pcms/dist`), and Alembic migrations (`alembic upgrade head`).
2. Install systemd API service (`/deploy/ohb-pcms.service`) or PM2 (`/deploy/ecosystem.config.cjs`).
3. Configure Apache 2.4 HTTPS reverse proxy (`/deploy/apache-ohb-pcms.conf`) with Let's Encrypt or institutional TLS certificates.
4. Enable daily automated PostgreSQL backups and log rotation:
   ```bash
   sudo cp /opt/ohb-pcms/deploy/ohb-pcms-backup.service /etc/systemd/system/
   sudo cp /opt/ohb-pcms/deploy/ohb-pcms-backup.timer /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now ohb-pcms-backup.timer
   sudo cp /opt/ohb-pcms/deploy/logrotate-ohb-pcms /etc/logrotate.d/ohb-pcms
   ```

## 3. Health Monitoring & Server Restart Persistence
- Verify service health via `curl -sS https://polio.ohb.gov.et/api/v1/health`.
- Test persistence across service restart: `sudo systemctl restart ohb-pcms && systemctl status ohb-pcms`.
- All data persists in PostgreSQL (`/var/lib/postgresql/16/main`) across restarts.
