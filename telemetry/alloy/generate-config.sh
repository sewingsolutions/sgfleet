#!/bin/sh
set -e

OUT="/etc/alloy/runtime.alloy"

if [ -z "$PROMETHEUS_HOST" ]; then
  echo "[alloy] PROMETHEUS_HOST not set — metrics export disabled"
  cat > "$OUT" << 'EOF'
// Metrics export disabled: PROMETHEUS_HOST not configured
logging.file "disabled" {
  directory    = "/tmp/alloy"
  mode         = "file"
  flush_period = "30s"
}
EOF
else
  echo "[alloy] Metrics export enabled → ${PROMETHEUS_HOST}:9090"
  cat > "$OUT" << EOF
prometheus.scrape "sgfleet_server" {
  // "sgfleet-server" is the network alias of the primary model, so scraping
  // follows model switches. If alias lookups start failing again (the Docker
  // embedded DNS returned SERVFAIL for aliases 2026-10-12..2026-10-18; a
  // daemon restart cleared it), temporarily target the container name
  // "sgfleet-<model_id>:30000" instead.
  targets       = [{"__address__" = "sgfleet-server:30000"}]
  job_name      = "sgfleet_server"
  scrape_interval = "15s"
  forward_to    = [prometheus.relabel.sglang.receiver]
}

prometheus.relabel "sglang" {
  forward_to    = [prometheus.remote_write.monitoring.receiver]
  // SGLang >= 0.5.20 exposes metrics with a "sglang:" (colon) prefix instead
  // of "sglang_" (underscore). Rewrite them back to the underscore form so
  // dashboards and historical series stay consistent across SGLang versions.
  rule {
    source_labels = ["__name__"]
    regex         = "sglang:(.*)"
    replacement   = "sglang_\$1"
    target_label  = "__name__"
  }
}

prometheus.scrape "sgfleet_admin" {
  targets       = [{"__address__" = "sgfleet-backend:8000"}]
  metrics_path  = "/api/metrics"
  job_name      = "sgfleet_admin"
  scrape_interval = "15s"
  forward_to    = [prometheus.remote_write.monitoring.receiver]
}

prometheus.remote_write "monitoring" {
  endpoint {
    url = "http://${PROMETHEUS_HOST}:9090/api/v1/write"
  }
}
EOF
fi
