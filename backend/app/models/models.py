from datetime import datetime
from typing import Optional, List
from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    pass


class Region(Base):
    __tablename__ = "regions"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    code: Mapped[str] = mapped_column(String(40), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(120), unique=True, nullable=False)
    is_active: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    zones: Mapped[List["Zone"]] = relationship(back_populates="region")


class Zone(Base):
    __tablename__ = "zones"
    __table_args__ = (UniqueConstraint("region_id", "name", name="uq_zones_region_name"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    region_id: Mapped[int] = mapped_column(ForeignKey("regions.id", ondelete="RESTRICT"), nullable=False)
    code: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    zone_type: Mapped[str] = mapped_column(String(32), nullable=False, default="ZONE")
    aliases_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    is_active: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    region: Mapped["Region"] = relationship(back_populates="zones")
    woredas: Mapped[List["Woreda"]] = relationship(back_populates="zone")


class Woreda(Base):
    __tablename__ = "woredas"
    __table_args__ = (UniqueConstraint("zone_id", "name", name="uq_woredas_zone_name"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    zone_id: Mapped[int] = mapped_column(ForeignKey("zones.id", ondelete="RESTRICT"), nullable=False)
    code: Mapped[str] = mapped_column(String(80), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    aliases_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    display_order: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    is_active: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    zone: Mapped["Zone"] = relationship(back_populates="woredas")
    settlements: Mapped[List["Settlement"]] = relationship(back_populates="woreda")


class Settlement(Base):
    __tablename__ = "settlements"
    __table_args__ = (UniqueConstraint("woreda_id", "name", name="uq_settlements_woreda_name"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    woreda_id: Mapped[int] = mapped_column(ForeignKey("woredas.id", ondelete="RESTRICT"), nullable=False)
    code: Mapped[Optional[str]] = mapped_column(String(120), unique=True, nullable=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    kebele_name: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    latitude: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    longitude: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    coords_verified: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    is_security_affected: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    is_active: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    woreda: Mapped["Woreda"] = relationship(back_populates="settlements")


class Role(Base):
    __tablename__ = "roles"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    code: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(120), unique=True, nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    is_read_only: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    is_system_role: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Permission(Base):
    __tablename__ = "permissions"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    code: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    resource: Mapped[str] = mapped_column(String(64), nullable=False)
    action: Mapped[str] = mapped_column(String(64), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)


class RolePermission(Base):
    __tablename__ = "role_permissions"

    role_id: Mapped[int] = mapped_column(ForeignKey("roles.id", ondelete="CASCADE"), primary_key=True)
    permission_id: Mapped[int] = mapped_column(ForeignKey("permissions.id", ondelete="CASCADE"), primary_key=True)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    username: Mapped[str] = mapped_column(String(80), unique=True, nullable=False)
    email: Mapped[str] = mapped_column(String(180), unique=True, nullable=False)
    full_name: Mapped[str] = mapped_column(String(160), nullable=False)
    phone_number: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    password_hash: Mapped[str] = mapped_column(Text, nullable=False)
    role_id: Mapped[int] = mapped_column(ForeignKey("roles.id", ondelete="RESTRICT"), nullable=False)
    is_active: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    must_change_password: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_login_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    role: Mapped["Role"] = relationship()


class UserGeographicalAssignment(Base):
    __tablename__ = "user_geographical_assignments"
    __table_args__ = (
        CheckConstraint("scope_level IN ('NATIONAL','REGION','ZONE','WOREDA','SETTLEMENT')", name="ck_geo_scope_level"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    scope_level: Mapped[str] = mapped_column(String(20), nullable=False)
    region_id: Mapped[Optional[int]] = mapped_column(ForeignKey("regions.id", ondelete="CASCADE"), nullable=True)
    zone_id: Mapped[Optional[int]] = mapped_column(ForeignKey("zones.id", ondelete="CASCADE"), nullable=True)
    woreda_id: Mapped[Optional[int]] = mapped_column(ForeignKey("woredas.id", ondelete="CASCADE"), nullable=True)
    settlement_id: Mapped[Optional[int]] = mapped_column(ForeignKey("settlements.id", ondelete="CASCADE"), nullable=True)
    is_primary: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    assigned_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class UserSession(Base):
    __tablename__ = "user_sessions"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    jti: Mapped[str] = mapped_column(String(80), unique=True, nullable=False)
    refresh_token_hash: Mapped[str] = mapped_column(String(128), nullable=False)
    ip_address: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    user_agent: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[str] = mapped_column(String(64), nullable=False)
    revoked_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)


class PasswordResetToken(Base):
    __tablename__ = "password_reset_tokens"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(128), unique=True, nullable=False)
    expires_at: Mapped[str] = mapped_column(String(64), nullable=False)
    used_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    created_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class CampaignYear(Base):
    __tablename__ = "campaign_years"
    __table_args__ = (
        CheckConstraint("status IN ('PLANNED','ACTIVE','COMPLETED','ARCHIVED')", name="ck_campaign_year_status"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    year: Mapped[int] = mapped_column(Integer, unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="ACTIVE")
    is_active: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    is_default: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class Campaign(Base):
    __tablename__ = "campaigns"
    __table_args__ = (
        CheckConstraint("status IN ('PLANNED','ACTIVE','COMPLETED','ARCHIVED')", name="ck_campaign_status"),
        Index("ix_campaigns_year_round", "campaign_year", "round_number"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    code: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    campaign_year: Mapped[int] = mapped_column(Integer, nullable=False)
    campaign_year_id: Mapped[Optional[int]] = mapped_column(ForeignKey("campaign_years.id", ondelete="RESTRICT"), nullable=True)
    round_number: Mapped[int] = mapped_column(Integer, nullable=False)
    round_label: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    vaccines_used_json: Mapped[str] = mapped_column(Text, nullable=False, default='["nOPV2","bOPV"]')
    nopv2_doses_per_vial: Mapped[int] = mapped_column(Integer, nullable=False, default=50)
    bopv_doses_per_vial: Mapped[int] = mapped_column(Integer, nullable=False, default=20)
    total_days: Mapped[int] = mapped_column(Integer, nullable=False, default=6)
    target_divisor_days: Mapped[int] = mapped_column(Integer, nullable=False, default=4)
    include_60_120m_in_total: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    include_lost_in_wastage: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    wastage_alert_threshold_pct: Mapped[float] = mapped_column(Float, nullable=False, default=15.0)
    start_date: Mapped[str] = mapped_column(String(20), nullable=False)
    end_date: Mapped[str] = mapped_column(String(20), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="ACTIVE")
    created_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class CampaignRound(Base):
    __tablename__ = "campaign_rounds"
    __table_args__ = (
        UniqueConstraint("campaign_year_id", "round_number", name="uq_campaign_year_round"),
        CheckConstraint("round_number IN (1, 2)", name="ck_campaign_round_number"),
        CheckConstraint("status IN ('PLANNED','ACTIVE','COMPLETED','ARCHIVED')", name="ck_campaign_round_status"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    campaign_year_id: Mapped[int] = mapped_column(ForeignKey("campaign_years.id", ondelete="CASCADE"), nullable=False)
    round_number: Mapped[int] = mapped_column(Integer, nullable=False)
    campaign_id: Mapped[int] = mapped_column(ForeignKey("campaigns.id", ondelete="CASCADE"), unique=True, nullable=False)
    round_label: Mapped[str] = mapped_column(String(64), nullable=False)
    is_active: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="ACTIVE")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class CampaignDay(Base):
    __tablename__ = "campaign_days"
    __table_args__ = (
        UniqueConstraint("campaign_id", "day_number", name="uq_campaign_day_number"),
        UniqueConstraint("campaign_id", "campaign_date", name="uq_campaign_day_date"),
        CheckConstraint("day_type IN ('REGULAR','MOP_UP')", name="ck_campaign_day_type"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    campaign_id: Mapped[int] = mapped_column(ForeignKey("campaigns.id", ondelete="CASCADE"), nullable=False)
    day_number: Mapped[int] = mapped_column(Integer, nullable=False)
    day_label: Mapped[str] = mapped_column(String(80), nullable=False)
    campaign_date: Mapped[str] = mapped_column(String(20), nullable=False)
    day_type: Mapped[str] = mapped_column(String(20), nullable=False, default="REGULAR")
    is_locked: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class CampaignTarget(Base):
    __tablename__ = "campaign_targets"
    __table_args__ = (
        CheckConstraint("total_planned_target >= 0", name="ck_target_non_negative"),
        Index("uq_campaign_targets_woreda", "campaign_id", "woreda_id", unique=True, postgresql_where="settlement_id IS NULL"),
        Index("uq_campaign_targets_settlement", "campaign_id", "woreda_id", "settlement_id", unique=True, postgresql_where="settlement_id IS NOT NULL"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    campaign_id: Mapped[int] = mapped_column(ForeignKey("campaigns.id", ondelete="CASCADE"), nullable=False)
    woreda_id: Mapped[int] = mapped_column(ForeignKey("woredas.id", ondelete="RESTRICT"), nullable=False)
    settlement_id: Mapped[Optional[int]] = mapped_column(ForeignKey("settlements.id", ondelete="RESTRICT"), nullable=True)
    total_planned_target: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    target_0_11m: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    target_12_59m: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    target_60_120m: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    daily_target_override: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    created_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class ImportBatch(Base):
    __tablename__ = "import_batches"
    __table_args__ = (
        CheckConstraint("status IN ('PENDING','VALIDATED','IMPORTED','FAILED','PARTIAL','ROLLED_BACK')", name="ck_import_status"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    campaign_id: Mapped[Optional[int]] = mapped_column(ForeignKey("campaigns.id", ondelete="SET NULL"), nullable=True)
    uploaded_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    file_name: Mapped[str] = mapped_column(String(255), nullable=False)
    file_checksum_sha256: Mapped[str] = mapped_column(String(128), nullable=False)
    import_type: Mapped[str] = mapped_column(String(64), nullable=False, default="CAMPAIGN_WORKBOOK")
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="PENDING")
    total_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    valid_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    error_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    duplicate_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    validation_summary_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    mapping_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    rolled_back_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    rolled_back_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    completed_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)


class DailyReport(Base):
    __tablename__ = "daily_reports"
    __table_args__ = (
        CheckConstraint("report_scope IN ('WOREDA','SETTLEMENT_SECURITY')", name="ck_report_scope"),
        CheckConstraint("status IN ('DRAFT','SUBMITTED','UNDER_REVIEW','APPROVED','RETURNED')", name="ck_report_status"),
        CheckConstraint("approved_by IS NULL OR submitted_by IS NULL OR approved_by <> submitted_by", name="ck_segregation_of_duties"),
        Index("uq_daily_reports_woreda_day", "campaign_id", "campaign_day_id", "woreda_id", unique=True, postgresql_where="settlement_id IS NULL"),
        Index("uq_daily_reports_settlement_day", "campaign_id", "campaign_day_id", "settlement_id", unique=True, postgresql_where="settlement_id IS NOT NULL"),
        Index("ix_daily_reports_campaign_day_status", "campaign_id", "campaign_day_id", "status"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    campaign_id: Mapped[int] = mapped_column(ForeignKey("campaigns.id", ondelete="RESTRICT"), nullable=False)
    campaign_day_id: Mapped[int] = mapped_column(ForeignKey("campaign_days.id", ondelete="RESTRICT"), nullable=False)
    woreda_id: Mapped[int] = mapped_column(ForeignKey("woredas.id", ondelete="RESTRICT"), nullable=False)
    settlement_id: Mapped[Optional[int]] = mapped_column(ForeignKey("settlements.id", ondelete="RESTRICT"), nullable=True)
    report_scope: Mapped[str] = mapped_column(String(32), nullable=False, default="WOREDA")
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="DRAFT")
    version_number: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    is_locked: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    rejection_reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    remarks: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    import_batch_id: Mapped[Optional[int]] = mapped_column(ForeignKey("import_batches.id", ondelete="SET NULL"), nullable=True)
    created_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    submitted_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    submitted_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    reviewed_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    reviewed_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    approved_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    approved_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class VaccinationRecord(Base):
    __tablename__ = "vaccination_records"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    daily_report_id: Mapped[int] = mapped_column(ForeignKey("daily_reports.id", ondelete="CASCADE"), unique=True, nullable=False)
    age_0_11m_vaccinated_before: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    age_0_11m_not_vaccinated_before: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    age_12_59m_vaccinated_before: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    age_12_59m_not_vaccinated_before: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    age_60_120m_vaccinated_before: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    age_60_120m_not_vaccinated_before: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class VaccineInventory(Base):
    __tablename__ = "vaccine_inventory"
    __table_args__ = (
        UniqueConstraint("daily_report_id", "vaccine_type", name="uq_vaccine_inv_report_type"),
        CheckConstraint("vaccine_type IN ('nOPV2','bOPV','IPV','OTHER')", name="ck_vaccine_type"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    daily_report_id: Mapped[int] = mapped_column(ForeignKey("daily_reports.id", ondelete="CASCADE"), nullable=False)
    vaccine_type: Mapped[str] = mapped_column(String(16), nullable=False)
    doses_per_vial: Mapped[int] = mapped_column(Integer, nullable=False)
    vials_opening: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    vials_received: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    vials_distributed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    vials_used: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    vials_partially_used: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    vials_returned_unused_good: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    vials_broken: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    vials_returned_bad_vvm: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    vials_lost: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    vials_closing: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    computed_wastage_rate_pct: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    discrepancy_flag: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    discrepancy_note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class VaccineTransaction(Base):
    __tablename__ = "vaccine_transactions"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    campaign_id: Mapped[int] = mapped_column(ForeignKey("campaigns.id", ondelete="RESTRICT"), nullable=False)
    campaign_day_id: Mapped[Optional[int]] = mapped_column(ForeignKey("campaign_days.id", ondelete="RESTRICT"), nullable=True)
    woreda_id: Mapped[int] = mapped_column(ForeignKey("woredas.id", ondelete="RESTRICT"), nullable=False)
    vaccine_type: Mapped[str] = mapped_column(String(16), nullable=False)
    txn_type: Mapped[str] = mapped_column(String(32), nullable=False)
    vials_delta: Mapped[int] = mapped_column(Integer, nullable=False)
    batch_number: Mapped[Optional[str]] = mapped_column(String(80), nullable=True)
    expiry_date: Mapped[Optional[str]] = mapped_column(String(20), nullable=True)
    vvm_stage: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    reference_note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    recorded_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    import_batch_id: Mapped[Optional[int]] = mapped_column(ForeignKey("import_batches.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class SurveillanceAlert(Base):
    __tablename__ = "surveillance_alerts"
    __table_args__ = (
        CheckConstraint("alert_type IN ('AFP','AEFI')", name="ck_alert_type"),
        CheckConstraint("status IN ('OPEN','UNDER_INVESTIGATION','VERIFIED','DISCARDED','CLOSED')", name="ck_alert_status"),
        Index("ix_surveillance_campaign_type", "campaign_id", "alert_type", "status"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    daily_report_id: Mapped[Optional[int]] = mapped_column(ForeignKey("daily_reports.id", ondelete="CASCADE"), nullable=True)
    campaign_id: Mapped[int] = mapped_column(ForeignKey("campaigns.id", ondelete="RESTRICT"), nullable=False)
    campaign_day_id: Mapped[Optional[int]] = mapped_column(ForeignKey("campaign_days.id", ondelete="RESTRICT"), nullable=True)
    woreda_id: Mapped[int] = mapped_column(ForeignKey("woredas.id", ondelete="RESTRICT"), nullable=False)
    settlement_id: Mapped[Optional[int]] = mapped_column(ForeignKey("settlements.id", ondelete="SET NULL"), nullable=True)
    alert_type: Mapped[str] = mapped_column(String(10), nullable=False)
    alert_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    reporting_date: Mapped[str] = mapped_column(String(24), nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="OPEN")
    follow_up_notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    responsible_officer_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    responsible_officer_name: Mapped[Optional[str]] = mapped_column(String(160), nullable=True)
    sensitive_case_details_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    remarks: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    import_batch_id: Mapped[Optional[int]] = mapped_column(ForeignKey("import_batches.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class SecurityAffectedArea(Base):
    __tablename__ = "security_affected_areas"
    __table_args__ = (
        UniqueConstraint("campaign_id", "settlement_id", name="uq_security_campaign_settlement"),
        CheckConstraint(
            "accessibility_status IN ('ACCESSIBLE','PARTIALLY_ACCESSIBLE','INACCESSIBLE','ACCESS_RESTORED','UNDER_ASSESSMENT')",
            name="ck_security_accessibility",
        ),
        Index("ix_security_areas_campaign_woreda", "campaign_id", "woreda_id", "accessibility_status"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    campaign_id: Mapped[int] = mapped_column(ForeignKey("campaigns.id", ondelete="RESTRICT"), nullable=False)
    woreda_id: Mapped[int] = mapped_column(ForeignKey("woredas.id", ondelete="RESTRICT"), nullable=False)
    settlement_id: Mapped[int] = mapped_column(ForeignKey("settlements.id", ondelete="RESTRICT"), nullable=False)
    source_sn: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    security_classification: Mapped[str] = mapped_column(String(64), nullable=False, default="CONFLICT_AFFECTED")
    accessibility_status: Mapped[str] = mapped_column(String(32), nullable=False, default="UNDER_ASSESSMENT")
    unreached_population: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    sub_zone_note: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    last_status_update: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    operational_remarks: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    responsible_officer_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    responsible_officer_name: Mapped[Optional[str]] = mapped_column(String(160), nullable=True)
    import_batch_id: Mapped[Optional[int]] = mapped_column(ForeignKey("import_batches.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class ZeroDoseRecord(Base):
    __tablename__ = "zero_dose_records"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    daily_report_id: Mapped[Optional[int]] = mapped_column(ForeignKey("daily_reports.id", ondelete="CASCADE"), nullable=True)
    campaign_id: Mapped[int] = mapped_column(ForeignKey("campaigns.id", ondelete="RESTRICT"), nullable=False)
    campaign_day_id: Mapped[Optional[int]] = mapped_column(ForeignKey("campaign_days.id", ondelete="RESTRICT"), nullable=True)
    woreda_id: Mapped[int] = mapped_column(ForeignKey("woredas.id", ondelete="RESTRICT"), nullable=False)
    settlement_id: Mapped[Optional[int]] = mapped_column(ForeignKey("settlements.id", ondelete="SET NULL"), nullable=True)
    identified_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    linked_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    vaccinated_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    unique_child_code: Mapped[Optional[str]] = mapped_column(String(80), nullable=True)
    dedup_verified: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    follow_up_notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    recorded_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    import_batch_id: Mapped[Optional[int]] = mapped_column(ForeignKey("import_batches.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class UnderVaccinatedRecord(Base):
    __tablename__ = "under_vaccinated_records"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    daily_report_id: Mapped[Optional[int]] = mapped_column(ForeignKey("daily_reports.id", ondelete="CASCADE"), nullable=True)
    campaign_id: Mapped[int] = mapped_column(ForeignKey("campaigns.id", ondelete="RESTRICT"), nullable=False)
    campaign_day_id: Mapped[Optional[int]] = mapped_column(ForeignKey("campaign_days.id", ondelete="RESTRICT"), nullable=True)
    woreda_id: Mapped[int] = mapped_column(ForeignKey("woredas.id", ondelete="RESTRICT"), nullable=False)
    settlement_id: Mapped[Optional[int]] = mapped_column(ForeignKey("settlements.id", ondelete="SET NULL"), nullable=True)
    identified_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    linked_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    vaccinated_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    unique_child_code: Mapped[Optional[str]] = mapped_column(String(80), nullable=True)
    dedup_verified: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    follow_up_notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    recorded_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    import_batch_id: Mapped[Optional[int]] = mapped_column(ForeignKey("import_batches.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class VaccinationTeam(Base):
    __tablename__ = "vaccination_teams"
    __table_args__ = (UniqueConstraint("campaign_id", "campaign_day_id", "woreda_id", name="uq_teams_campaign_day_woreda"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    daily_report_id: Mapped[Optional[int]] = mapped_column(ForeignKey("daily_reports.id", ondelete="CASCADE"), unique=True, nullable=True)
    campaign_id: Mapped[int] = mapped_column(ForeignKey("campaigns.id", ondelete="RESTRICT"), nullable=False)
    campaign_day_id: Mapped[int] = mapped_column(ForeignKey("campaign_days.id", ondelete="RESTRICT"), nullable=False)
    woreda_id: Mapped[int] = mapped_column(ForeignKey("woredas.id", ondelete="RESTRICT"), nullable=False)
    teams_deployed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    teams_expected_to_report: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    teams_reported: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    geographical_assignment_note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    performance_notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    import_batch_id: Mapped[Optional[int]] = mapped_column(ForeignKey("import_batches.id", ondelete="SET NULL"), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class SocialMobilizationRecord(Base):
    __tablename__ = "social_mobilization_records"
    __table_args__ = (UniqueConstraint("campaign_id", "campaign_day_id", "woreda_id", name="uq_socmob_campaign_day_woreda"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    daily_report_id: Mapped[Optional[int]] = mapped_column(ForeignKey("daily_reports.id", ondelete="CASCADE"), unique=True, nullable=True)
    campaign_id: Mapped[int] = mapped_column(ForeignKey("campaigns.id", ondelete="RESTRICT"), nullable=False)
    campaign_day_id: Mapped[int] = mapped_column(ForeignKey("campaign_days.id", ondelete="RESTRICT"), nullable=False)
    woreda_id: Mapped[int] = mapped_column(ForeignKey("woredas.id", ondelete="RESTRICT"), nullable=False)
    households_visited: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    caregivers_group_discussions: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    caregivers_home_ipc: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    import_batch_id: Mapped[Optional[int]] = mapped_column(ForeignKey("import_batches.id", ondelete="SET NULL"), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class ReportSubmission(Base):
    __tablename__ = "report_submissions"
    __table_args__ = (UniqueConstraint("daily_report_id", "submission_number", name="uq_submission_number"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    daily_report_id: Mapped[int] = mapped_column(ForeignKey("daily_reports.id", ondelete="CASCADE"), nullable=False)
    submission_number: Mapped[int] = mapped_column(Integer, nullable=False)
    submitted_by: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    submitted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    snapshot_payload_json: Mapped[str] = mapped_column(Text, nullable=False)
    submission_note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)


class ReportApproval(Base):
    __tablename__ = "report_approvals"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    daily_report_id: Mapped[int] = mapped_column(ForeignKey("daily_reports.id", ondelete="CASCADE"), nullable=False)
    submission_id: Mapped[int] = mapped_column(ForeignKey("report_submissions.id", ondelete="RESTRICT"), nullable=False)
    action: Mapped[str] = mapped_column(String(32), nullable=False)
    actor_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    actor_role_code: Mapped[str] = mapped_column(String(64), nullable=False)
    comments: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ReportCorrectionRequest(Base):
    __tablename__ = "report_correction_requests"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    daily_report_id: Mapped[int] = mapped_column(ForeignKey("daily_reports.id", ondelete="CASCADE"), nullable=False)
    requested_by: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    proposed_changes_json: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="PENDING")
    reviewed_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    reviewed_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    review_comment: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Notification(Base):
    __tablename__ = "notifications"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    recipient_user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    category: Mapped[str] = mapped_column(String(40), nullable=False, default="SYSTEM")
    related_entity_type: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    related_entity_id: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    is_read: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    read_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class AuditLog(Base):
    __tablename__ = "audit_logs"
    __table_args__ = (Index("ix_audit_logs_created", "created_at"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    actor_user_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    actor_username: Mapped[Optional[str]] = mapped_column(String(80), nullable=True)
    action: Mapped[str] = mapped_column(String(80), nullable=False)
    entity_type: Mapped[str] = mapped_column(String(80), nullable=False)
    entity_id: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    before_state_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    after_state_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    ip_address: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    user_agent: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class SystemSetting(Base):
    __tablename__ = "system_settings"

    key: Mapped[str] = mapped_column(String(120), primary_key=True)
    value_json: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    updated_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class OperationalAlert(Base):
    __tablename__ = "operational_alerts"
    __table_args__ = (Index("ix_operational_alerts_campaign_status", "campaign_id", "status", "severity"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    campaign_id: Mapped[int] = mapped_column(ForeignKey("campaigns.id", ondelete="CASCADE"), nullable=False)
    campaign_day_id: Mapped[Optional[int]] = mapped_column(ForeignKey("campaign_days.id", ondelete="SET NULL"), nullable=True)
    woreda_id: Mapped[Optional[int]] = mapped_column(ForeignKey("woredas.id", ondelete="SET NULL"), nullable=True)
    settlement_id: Mapped[Optional[int]] = mapped_column(ForeignKey("settlements.id", ondelete="SET NULL"), nullable=True)
    alert_code: Mapped[str] = mapped_column(String(80), nullable=False)
    category: Mapped[str] = mapped_column(String(32), nullable=False)
    severity: Mapped[str] = mapped_column(String(16), nullable=False)
    title: Mapped[str] = mapped_column(String(220), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    metric_value: Mapped[Optional[str]] = mapped_column(String(80), nullable=True)
    threshold_value: Mapped[Optional[str]] = mapped_column(String(80), nullable=True)
    dedup_key: Mapped[str] = mapped_column(String(160), unique=True, nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="OPEN")
    acknowledged_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    acknowledged_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    acknowledgement_note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    resolved_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    resolved_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    resolution_note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    first_detected_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_detected_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class BackupRecord(Base):
    __tablename__ = "backup_records"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    backup_type: Mapped[str] = mapped_column(String(40), nullable=False, default="MANUAL_SNAPSHOT")
    file_name: Mapped[str] = mapped_column(String(200), nullable=False)
    checksum_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="COMPLETED")
    triggered_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class SmtpConfiguration(Base):
    __tablename__ = "smtp_configurations"
    __table_args__ = (
        CheckConstraint("smtp_port BETWEEN 1 AND 65535", name="ck_smtp_port_range"),
        CheckConstraint("encryption IN ('NONE','SSL_TLS','STARTTLS')", name="ck_smtp_encryption"),
        CheckConstraint("connection_timeout_sec BETWEEN 3 AND 120", name="ck_smtp_timeout_range"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    smtp_host: Mapped[str] = mapped_column(String(255), nullable=False)
    smtp_port: Mapped[int] = mapped_column(Integer, nullable=False, default=587)
    encryption: Mapped[str] = mapped_column(String(16), nullable=False, default="STARTTLS")
    smtp_username: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    smtp_password_encrypted: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    sender_name: Mapped[str] = mapped_column(String(160), nullable=False, default="Oromia Health Bureau – OHB-PCMS")
    sender_email: Mapped[str] = mapped_column(String(255), nullable=False)
    reply_to_email: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    connection_timeout_sec: Mapped[int] = mapped_column(Integer, nullable=False, default=15)
    validate_certificates: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    is_enabled: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_tested_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    last_test_status: Mapped[Optional[str]] = mapped_column(String(24), nullable=True)
    last_test_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    updated_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class EmailNotificationSetting(Base):
    __tablename__ = "email_notification_settings"
    __table_args__ = (
        CheckConstraint(
            "recipient_scope IN ('TARGET_USER','ADMINS','COORDINATORS','ALL_ACTIVE_USERS')",
            name="ck_email_notif_scope",
        ),
    )

    event_key: Mapped[str] = mapped_column(String(80), primary_key=True)
    event_name: Mapped[str] = mapped_column(String(160), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    is_enabled: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    recipient_scope: Mapped[str] = mapped_column(String(32), nullable=False, default="TARGET_USER")
    updated_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class EmailTemplate(Base):
    __tablename__ = "email_templates"

    event_key: Mapped[str] = mapped_column(String(80), primary_key=True)
    subject_template: Mapped[str] = mapped_column(String(300), nullable=False)
    body_template: Mapped[str] = mapped_column(Text, nullable=False)
    sender_name: Mapped[str] = mapped_column(String(160), nullable=False, default="Oromia Health Bureau – OHB-PCMS")
    updated_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class EmailDeliveryLog(Base):
    __tablename__ = "email_delivery_logs"
    __table_args__ = (
        CheckConstraint(
            "delivery_status IN ('QUEUED','SENT','DELIVERY_CONFIRMED','FAILED')",
            name="ck_email_delivery_status",
        ),
        Index("ix_email_logs_created", "created_at"),
        Index("ix_email_logs_status_type", "delivery_status", "notification_type"),
        Index("ix_email_logs_dedup", "dedup_key"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    dedup_key: Mapped[Optional[str]] = mapped_column(String(160), nullable=True)
    recipient_email: Mapped[str] = mapped_column(String(255), nullable=False)
    recipient_name: Mapped[Optional[str]] = mapped_column(String(160), nullable=True)
    subject: Mapped[str] = mapped_column(String(300), nullable=False)
    notification_type: Mapped[str] = mapped_column(String(80), nullable=False)
    delivery_status: Mapped[str] = mapped_column(String(24), nullable=False)
    attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    provider_message_id: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    smtp_response: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    triggered_by_user_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    sent_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    confirmed_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)


