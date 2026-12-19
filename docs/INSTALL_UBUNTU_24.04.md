# OHB Polio Campaign Management System (OHB-PCMS)
## Ubuntu Server 24.04 LTS Production Installation Guide

### 1. System Packages (PostgreSQL 16, Node.js 22.5+, Apache 2.4)
```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y postgresql postgresql-contrib apache2 certbot python3-certbot-apache git curl
```
Install Node.js 22 LTS (`>=22.5.0`) if not already installed. The active backend is `server.js` (not the legacy Python `/backend` directory).

### 2. Create PostgreSQL Database & Least-Privilege Role
```bash
sudo -u postgres psql <<'SQL'
CREATE USER ohb_user WITH PASSWORD 'REPLACE_WITH_STRONG_DB_PASSWORD';
CREATE DATABASE ohb_pcms OWNER ohb_user ENCODING 'UTF8';
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT ALL ON SCHEMA public TO ohb_user;
SQL
```

### 3. Deploy Application Files & Build React Frontend + Node Server
```bash
sudo useradd --system --shell /usr/sbin/nologin --home-dir /opt/ohb-pcms ohbpcms
sudo mkdir -p /opt/ohb-pcms /var/www/ohb-pcms /etc/ohb-pcms /opt/ohb-pcms/logs
sudo cp -r . /opt/ohb-pcms/
cd /opt/ohb-pcms

# Build Vite + React frontend (dist/) and Node Express bundle (server.js)
npm ci
npm run build
sudo cp -r dist /var/www/ohb-pcms/dist
sudo chown -R www-data:www-data /var/www/ohb-pcms/dist
```

### 4. Configure Production Environment (Node.js Express Service on Port 1119)
```bash
sudo cp /opt/ohb-pcms/deploy/.env.production.example /etc/ohb-pcms/ohb-pcms.env
sudo chmod 600 /etc/ohb-pcms/ohb-pcms.env
sudo chown ohbpcms:ohbpcms /etc/ohb-pcms/ohb-pcms.env
# Edit /etc/ohb-pcms/ohb-pcms.env:
#   HOST=127.0.0.1
#   PORT=1119
#   APP_URL=https://your-domain.example
#   CORS_ORIGINS=https://your-domain.example
#   VITE_API_BASE_URL=/api/v1
#   DATABASE_URL=postgresql://ohb_user:<STRONG_PASSWORD>@127.0.0.1:5432/ohb_pcms (or omit and use SQLITE_DB_PATH)
#   SECRET_KEY=<openssl rand -hex 32>
#   SMTP_ENCRYPTION_KEY=<openssl rand -hex 32>
```
Startup schema migrations (`001`–`004`) and idempotent role/structure seeding run automatically when `server.js` starts. Back up any existing database before restarting the service.

### 5. Enable Systemd Service & Apache HTTPS Reverse Proxy
```bash
sudo cp /opt/ohb-pcms/deploy/ohb-pcms.service /etc/systemd/system/ohb-pcms.service
sudo systemctl daemon-reload
sudo systemctl enable --now ohb-pcms

sudo a2enmod ssl rewrite headers proxy proxy_http
sudo cp /opt/ohb-pcms/deploy/apache-ohb-pcms.conf /etc/apache2/sites-available/ohb-pcms.conf
# Replace your-domain.example with your actual server domain in ohb-pcms.conf
sudo a2dissite 000-default.conf
sudo a2ensite ohb-pcms.conf
sudo certbot --apache -d your-domain.example
sudo apache2ctl configtest && sudo systemctl reload apache2
```

### 6. Verify API Endpoints Before Browser Login
```bash
curl -i http://127.0.0.1:1119/api/v1/health
curl -i https://your-domain.example/api/v1/health
curl -i -X POST -H "Content-Type: application/json" -H "X-Requested-With: OHB-PCMS" \
  -d '{"identifier":"probe","password":"wrong"}' \
  https://your-domain.example/api/v1/auth/login
# Expect HTTP 401 JSON (never HTTP 404 or HTML)
```

### 7. First-Run Super Administrator Initialization
No default or hardcoded password is created. If no `SUPER_ADMIN` exists yet, open `https://your-domain.example` to claim the initial Super Administrator account via the one-time setup form, or set `OHB_BOOTSTRAP_ADMIN_PASSWORD` in `/etc/ohb-pcms/ohb-pcms.env` before starting the service.
