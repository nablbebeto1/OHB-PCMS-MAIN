# OHB-PCMS Final System Architecture Diagram

```mermaid
flowchart TB
    Users["Field Officers, Coordinators, Command Room Leadership & Auditors"] -->|HTTPS :443 TLS 1.2+| Apache["Apache 2.4 Reverse Proxy & Static Assets (/var/www/ohb-pcms/dist)"]

    subgraph Frontend["React 19 + TypeScript + Vite + Tailwind CSS + Leaflet"]
        Dash["Executive Dashboard & Regional Analytics"]
        CR["5-Screen Rotating Command Room"]
        GIS["Leaflet GIS Map (Verified GPS Only)"]
        Modules["Daily Reporting, Vaccines, Security (621), Surveillance, Zero-Dose, Imports/10 Reports"]
    end

    Apache -->|Static SPA| Frontend
    Apache -->|"ProxyPass /api/ -> 127.0.0.1:8000"| API

    subgraph Backend["FastAPI / Node Express Dual-Verified REST API (/api/v1)"]
        Auth["JWT Access + HttpOnly Refresh Cookie + 12-Role RBAC + Geo Scope"]
        Workflow["Draft -> Submit -> Approve (SoD Enforced) -> Reject / Correction Requests"]
        Engine["Early-Warning Engine (11 Rules) + 10-Report Exporter (XLSX/CSV/PDF)"]
        Audit["Immutable Audit Logs & Scoped In-App Notifications"]
    end

    API --> Backend
    Backend -->|SQLAlchemy 2.0 / Alembic Migrations| PG[("PostgreSQL 16 (33 Normalized Tables)")]
    PG -->|Daily 02:00 Systemd Timer + SHA-256| Backup[("/var/backups/ohb-pcms/*.dump")]
```

## Database Schema Summary (33 Normalized Tables)
- **Geography & Scope**: `regions`, `zones`, `woredas`, `settlements`
- **Identity & Access Control**: `roles`, `permissions`, `role_permissions`, `users`, `user_geographical_assignments`, `user_sessions`, `password_reset_tokens`
- **Campaign & Targets**: `campaigns`, `campaign_days`, `campaign_targets`
- **Reporting & Workflow**: `daily_reports`, `vaccination_records`, `report_submissions`, `report_approvals`, `report_correction_requests`
- **Vaccines**: `vaccine_inventory`, `vaccine_transactions`
- **Public Health & Operations**: `surveillance_alerts`, `security_affected_areas`, `zero_dose_records`, `under_vaccinated_records`, `vaccination_teams`, `social_mobilization_records`
- **Command Center, Alerts & Governance**: `operational_alerts`, `backup_records`, `import_batches`, `notifications`, `audit_logs`, `system_settings`
