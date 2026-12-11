"""engineer messages and question rounds

Adds the table that holds what the engineer told Gemini, and two columns on investigation_rounds. Idempotent on purpose: a database
that pre-dates Alembic is brought up to date by create_all() before it is stamped, so these objects may already exist.

Revision ID: 0002
Revises: 0001
"""
import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    insp = sa.inspect(op.get_bind())
    if "engineer_messages" not in insp.get_table_names():
        op.create_table(
            "engineer_messages",
            sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
            sa.Column("incident_id", sa.String(length=16), nullable=False),
            sa.Column("kind", sa.String(length=12), nullable=False),
            sa.Column("text", sa.Text(), nullable=False),
            sa.Column("after_round", sa.Integer(), nullable=False),
            sa.Column("actor", sa.String(length=80), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.ForeignKeyConstraint(["incident_id"], ["incidents.id"]),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index("ix_engineer_messages_incident_id", "engineer_messages", ["incident_id"])
    have = {c["name"] for c in insp.get_columns("investigation_rounds")}
    with op.batch_alter_table("investigation_rounds") as b:
        if "engineer_answer" not in have:
            b.add_column(sa.Column("engineer_answer", sa.Text(), nullable=True))
        if "trigger_message_id" not in have:
            b.add_column(sa.Column("trigger_message_id", sa.Integer(), nullable=True))
    have_d = {c["name"] for c in insp.get_columns("engineer_decisions")}
    if "remediation_id" not in have_d:
        with op.batch_alter_table("engineer_decisions") as b:
            b.add_column(sa.Column("remediation_id", sa.Integer(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("engineer_decisions") as b:
        b.drop_column("remediation_id")
    with op.batch_alter_table("investigation_rounds") as b:
        b.drop_column("trigger_message_id")
        b.drop_column("engineer_answer")
    op.drop_index("ix_engineer_messages_incident_id", table_name="engineer_messages")
    op.drop_table("engineer_messages")
