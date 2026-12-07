"""Loads config/telemetry.yaml (what each telemetry source is expected to deliver)."""
import os
from datetime import timedelta
from functools import lru_cache
from pathlib import Path

import yaml
from pydantic import BaseModel, Field

from app.core.config import REPO_ROOT


class Freshness(BaseModel):
    span_metrics_window: str = "2m"
    collector_window: str = "5m"
    logs_window: str = "5m"
    traces_window_minutes: int = 5
    events_window_minutes: int = 60
    redaction_window: str = "15m"
    quiet_logs_window: str = "6h"


class K8sEventsConfig(BaseModel):
    loki_service_name: str = "k8s-events"
    collector_health_path: str | None = None
    collector_metrics_path: str | None = None


class PipelineConfig(BaseModel):
    namespace: str = "observability"
    restart_window_minutes: int = 60
    data_loss_on_restart: dict[str, str] = Field(default_factory=dict)


class TelemetryConfig(BaseModel):
    prometheus_jobs: list[str] = Field(default_factory=list)
    traced_services: list[str] = Field(default_factory=list)
    untraced_services: dict[str, str] = Field(default_factory=dict)
    quiet_log_services: dict[str, str] = Field(default_factory=dict)
    freshness: Freshness = Field(default_factory=Freshness)
    k8s_events: K8sEventsConfig = Field(default_factory=K8sEventsConfig)
    pipeline: PipelineConfig = Field(default_factory=PipelineConfig)


def parse_duration(v: str) -> timedelta:
    """'90s' / '15m' / '6h' / '1d' -> timedelta (the subset of PromQL/LogQL durations used in telemetry.yaml)."""
    units = {"s": "seconds", "m": "minutes", "h": "hours", "d": "days"}
    if len(v) < 2 or v[-1] not in units or not v[:-1].isdigit():
        raise ValueError(f"bad duration {v!r}")
    return timedelta(**{units[v[-1]]: int(v[:-1])})


def load_telemetry_config(path: Path) -> TelemetryConfig:
    return TelemetryConfig.model_validate(yaml.safe_load(path.read_text()) or {})


@lru_cache
def get_telemetry_config() -> TelemetryConfig:
    return load_telemetry_config(Path(os.environ.get("TRACE_TELEMETRY_FILE", REPO_ROOT / "config" / "telemetry.yaml")))
