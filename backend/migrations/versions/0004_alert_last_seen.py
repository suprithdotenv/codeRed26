"""per-alert last_seen_at, so service health can follow each service's own alerts

Revision ID: 0004
Revises: 0003
"""
import sqlalchemy as sa
from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    have = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("alerts")}
    if "last_seen_at" not in have:
        with op.batch_alter_table("alerts") as b:
            b.add_column(sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("alerts") as b:
        b.drop_column("last_seen_at")
