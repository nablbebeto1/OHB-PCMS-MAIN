"""Add SMTP configuration, email notification settings, templates, and delivery logs

Revision ID: 0004_smtp_email_notifications
Revises: 0003_campaign_years_and_rounds
Create Date: 2026-12-15 05:30:00.000000
"""

from typing import Sequence, Union
from alembic import op
from app.models.models import (
    EmailDeliveryLog,
    EmailNotificationSetting,
    EmailTemplate,
    SmtpConfiguration,
)

revision: str = "0004_smtp_email_notifications"
down_revision: Union[str, None] = "0003_campaign_years_and_rounds"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    SmtpConfiguration.__table__.create(bind=bind, checkfirst=True)
    EmailNotificationSetting.__table__.create(bind=bind, checkfirst=True)
    EmailTemplate.__table__.create(bind=bind, checkfirst=True)
    EmailDeliveryLog.__table__.create(bind=bind, checkfirst=True)


def downgrade() -> None:
    bind = op.get_bind()
    EmailDeliveryLog.__table__.drop(bind=bind, checkfirst=True)
    EmailTemplate.__table__.drop(bind=bind, checkfirst=True)
    EmailNotificationSetting.__table__.drop(bind=bind, checkfirst=True)
    SmtpConfiguration.__table__.drop(bind=bind, checkfirst=True)
