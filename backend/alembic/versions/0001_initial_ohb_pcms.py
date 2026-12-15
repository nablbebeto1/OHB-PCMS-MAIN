"""Initial normalized OHB-PCMS schema (31 tables + partial unique indexes)

Revision ID: 0001_initial_ohb_pcms
Revises:
Create Date: 2026-04-01 00:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
from app.models.models import Base

revision: str = "0001_initial_ohb_pcms"
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    Base.metadata.create_all(bind=bind)


def downgrade() -> None:
    bind = op.get_bind()
    Base.metadata.drop_all(bind=bind)
