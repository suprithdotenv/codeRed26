"""incident dismissed_at: dismissal from the Overview alert area, separate from acknowledge/resolve

Revision ID: 0005
Revises: 0004
"""
import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    have = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("incidents")}
    with op.batch_alter_table("incidents") as b:
        if "dismissed_at" not in have:
            b.add_column(sa.Column("dismissed_at", sa.DateTime(timezone=True), nullable=True))
        if "dismissed_by" not in have:
            b.add_column(sa.Column("dismissed_by", sa.String(80), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("incidents") as b:
        b.drop_column("dismissed_by")
        b.drop_column("dismissed_at")
