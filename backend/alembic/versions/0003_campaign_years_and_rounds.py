"""Add campaign_years and campaign_rounds tables and backfill existing campaigns

Revision ID: 0003_campaign_years_and_rounds
Revises: 0002_operational_alerts
Create Date: 2026-12-15 00:00:00.000000
"""

from typing import Sequence, Union
import sqlalchemy as sa
from alembic import op
from app.models.models import CampaignRound, CampaignYear

revision: str = "0003_campaign_years_and_rounds"
down_revision: Union[str, None] = "0002_operational_alerts"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    CampaignYear.__table__.create(bind=bind, checkfirst=True)
    inspector = sa.inspect(bind)
    existing_cols = {c["name"] for c in inspector.get_columns("campaigns")}
    if "campaign_year_id" not in existing_cols:
        op.add_column("campaigns", sa.Column("campaign_year_id", sa.BigInteger(), nullable=True))
    if "round_label" not in existing_cols:
        op.add_column("campaigns", sa.Column("round_label", sa.String(length=64), nullable=True))
    CampaignRound.__table__.create(bind=bind, checkfirst=True)

    # Non-destructive backfill for existing campaigns
    op.execute(
        """
        INSERT INTO campaign_years (year, name, status, is_active, is_default)
        SELECT DISTINCT c.campaign_year,
               CAST(c.campaign_year AS TEXT) || ' Polio SIA Campaign Year',
               'ACTIVE', 1, CASE WHEN c.campaign_year = 2026 THEN 1 ELSE 0 END
        FROM campaigns c
        WHERE NOT EXISTS (SELECT 1 FROM campaign_years cy WHERE cy.year = c.campaign_year)
        """
    )
    op.execute(
        """
        UPDATE campaigns
        SET campaign_year_id = (SELECT cy.id FROM campaign_years cy WHERE cy.year = campaigns.campaign_year),
            round_label = COALESCE(round_label, 'Round ' || CAST(round_number AS TEXT))
        WHERE campaign_year_id IS NULL
        """
    )
    op.execute(
        """
        INSERT INTO campaign_rounds (campaign_year_id, round_number, campaign_id, round_label, is_active, status)
        SELECT c.campaign_year_id, c.round_number, c.id,
               COALESCE(c.round_label, 'Round ' || CAST(c.round_number AS TEXT)),
               CASE WHEN c.status = 'ARCHIVED' THEN 0 ELSE 1 END,
               c.status
        FROM campaigns c
        WHERE c.campaign_year_id IS NOT NULL
          AND c.round_number IN (1, 2)
          AND NOT EXISTS (SELECT 1 FROM campaign_rounds cr WHERE cr.campaign_id = c.id)
        """
    )


def downgrade() -> None:
    bind = op.get_bind()
    CampaignRound.__table__.drop(bind=bind, checkfirst=True)
    inspector = sa.inspect(bind)
    existing_cols = {c["name"] for c in inspector.get_columns("campaigns")}
    if "round_label" in existing_cols:
        op.drop_column("campaigns", "round_label")
    if "campaign_year_id" in existing_cols:
        op.drop_column("campaigns", "campaign_year_id")
    CampaignYear.__table__.drop(bind=bind, checkfirst=True)
