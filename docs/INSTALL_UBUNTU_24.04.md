# OHB Polio Campaign Management System (OHB-PCMS)
## Ubuntu Server 24.04 LTS Production Installation Guide

### 1. System Packages (PostgreSQL 16, Python 3.12, Node.js 22, Apache 2.4)
```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y postgresql postgresql-contrib python3-venv python3-dev build-essential \
  libpq-dev apache2 certbot python3-certbot-apache git curl
```

### 2. Create PostgreSQL Database & Least-Privilege Role
```bash
sudo -u postgres psql <<'SQL'
CREATE USER ohb_user WITH PASSWORD 'REPLACE_WITH_STRONG_DB_PASSWORD';
CREATE DATABASE ohb_pcms OWNER ohb_user ENCODING 'UTF8';
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT ALL ON SCHEMA public TO ohb_user;
SQL
```

### 3. Deploy Application Files & Build React Frontend
```bash
sudo useradd --system --shell /usr/sbin/nologin --home-dir /opt/ohb-pcms ohbpcms
sudo mkdir -p /opt/ohb-pcms /var/www/ohb-pcms /etc/ohb-pcms /opt/ohb-pcms/logs
sudo cp -r . /opt/ohb-pcms/
cd /opt/ohb-pcms

# Build Vite + React + TypeScript frontend
npm ci
npm run build
sudo cp -r dist /var/www/ohb-pcms/dist
sudo chown -R www-data:www-data /var/www/ohb-pcms/dist
```

### 4. Configure Python FastAPI Environment & Run Alembic Migrations
```bash
python3 -m venv /opt/ohb-pcms/venv
/opt/ohb-pcms/venv/bin/pip install --upgrade pip
/opt/ohb-pcms/venv/bin/pip install -r /opt/ohb-pcms/backend/requirements.txt

sudo cp /opt/ohb-pcms/deploy/.env.production.example /etc/ohb-pcms/ohb-pcms.env
sudo chmod 600 /etc/ohb-pcms/ohb-pcms.env
sudo chown ohbpcms:ohbpcms /etc/ohb-pcms/ohb-pcms.env
# Edit /etc/ohb-pcms/ohb-pcms.env with real DATABASE_URL & openssl rand -hex 32 SECRET_KEY

cd /opt/ohb-pcms/backend
set -a && source /etc/ohb-pcms/ohb-pcms.env && set +a
/opt/ohb-pcms/venv/bin/python scripts/verify_db.py
/opt/ohb-pcms/venv/bin/alembic upgrade head
```

### 5. Enable Systemd Service & Apache HTTPS Reverse Proxy
```bash
sudo cp /opt/ohb-pcms/deploy/ohb-pcms.service /etc/systemd/system/ohb-pcms.service
sudo systemctl daemon-reload
sudo systemctl enable --now ohb-pcms

sudo a2enmod ssl rewrite headers proxy proxy_http
sudo cp /opt/ohb-pcms/deploy/apache-ohb-pcms.conf /etc/apache2/sites-available/ohb-pcms.conf
sudo a2dissite 000-default.conf
sudo a2ensite ohb-pcms.conf
sudo certbot --apache -d polio.ohb.gov.et
sudo apache2ctl configtest && sudo systemctl reload apache2
```

### 6. First-Run Super Administrator Initialization
No default or hardcoded password is created. Open `https://polio.ohb.gov.et` in your browser to claim the initial Super Administrator account via the one-time setup form, or set `OHB_BOOTSTRAP_ADMIN_PASSWORD` in `/etc/ohb-pcms/ohb-pcms.env` before starting the service.
