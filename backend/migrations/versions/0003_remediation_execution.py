"""remediation execution: approval binding and execution log

Revision ID: 0003
Revises: 0002
"""
import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    insp = sa.inspect(op.get_bind())
    if "remediation_executions" not in insp.get_table_names():
        op.create_table(
            "remediation_executions",
            sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
            sa.Column("incident_id", sa.String(length=16), nullable=False),
            sa.Column("remediation_id", sa.Integer(), nullable=False),
            sa.Column("binding", sa.String(length=64), nullable=False),
            sa.Column("operation", sa.JSON(), nullable=False),
            sa.Column("status", sa.String(length=20), nullable=False),
            sa.Column("preflight", sa.JSON(), nullable=False),
            sa.Column("log", sa.JSON(), nullable=False),
            sa.Column("snapshot", sa.JSON(), nullable=False),
            sa.Column("actor", sa.String(length=80), nullable=False),
            sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
            sa.ForeignKeyConstraint(["incident_id"], ["incidents.id"]),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index("ix_remediation_executions_incident_id", "remediation_executions", ["incident_id"])
        op.create_index("ix_remediation_executions_remediation_id", "remediation_executions", ["remediation_id"])
    have = {c["name"] for c in insp.get_columns("remediations")}
    if "approved_binding" not in have:
        with op.batch_alter_table("remediations") as b:
            b.add_column(sa.Column("approved_binding", sa.String(length=64), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("remediations") as b:
        b.drop_column("approved_binding")
    op.drop_index("ix_remediation_executions_remediation_id", table_name="remediation_executions")
    op.drop_index("ix_remediation_executions_incident_id", table_name="remediation_executions")
    op.drop_table("remediation_executions")
