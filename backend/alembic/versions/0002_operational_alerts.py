"""Add operational_alerts and backup_records tables for Prompt 3 Command Center

Revision ID: 0002_operational_alerts
Revises: 0001_initial_ohb_pcms
Create Date: 2026-04-15 00:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
from app.models.models import BackupRecord, OperationalAlert

revision: str = "0002_operational_alerts"
down_revision: Union[str, None] = "0001_initial_ohb_pcms"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    OperationalAlert.__table__.create(bind=bind, checkfirst=True)
    BackupRecord.__table__.create(bind=bind, checkfirst=True)


def downgrade() -> None:
    bind = op.get_bind()
    BackupRecord.__table__.drop(bind=bind, checkfirst=True)
    OperationalAlert.__table__.drop(bind=bind, checkfirst=True)
