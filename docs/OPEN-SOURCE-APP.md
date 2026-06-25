# Planned Open-Source Reference App

> This document sketches the open-source reference application that will accompany this defensive publication — *one open-source app per disclosed article*. It is a plan, not yet a deliverable. It contains **no internal cluster, namespace, registry, or infrastructure identifiers**.

## 1. What it does

**`burst-inbox`** — a small, self-contained "burst-resilient agent inbox" service. It demonstrates the [two-tier attention queue with amortized triage](../DEFENSIVE-PUBLICATION.md) end-to-end against real traffic.

- Accepts items over HTTP (`POST /items`) from any source (mail relay, webhook fan-in, chat bridge).
- Triages each item **exactly once** at intake into `{type, priority}` (an LLM call for ambiguous free-text; a heuristic fast-path for pre-typed items).
- Buffers items across a **bounded in-memory hot tier** and an **unbounded persistent cold tier** backed by a real durable store.
- Drains **memory-first** with a single worker (multi-consumer variant on the roadmap).
- Exposes the cost bound as a metric: `triage_calls / distinct_items` should hold at ~1.0 no matter how bursty the input is — operators can *watch the invariant*.

The point of the app is to make the central claim **observable in production**: a burst arrives, queue depths spike, but the triage-call counter rises by exactly the number of distinct items.

## 2. Minimal architecture

```mermaid
graph LR
    CLIENT[HTTP client / source] -->|POST /items| API[burst-inbox API]
    API -->|triage once| LLM[(LLM triage<br/>provider)]
    API --> HOT[Hot tier<br/>in-process]
    HOT -->|overflow| STORE[(Durable store:<br/>Postgres / SQLite / Redis)]
    STORE -.->|promote| HOT
    HOT --> WORKER[Worker]
    WORKER -->|GET /metrics| METRICS[Prometheus metrics]
```

| Component | Responsibility | Implementation note |
|-----------|----------------|---------------------|
| API | Intake, triage-once, admission/overflow | Node.js HTTP server, no heavy framework |
| Hot tier | Bounded weight-ordered in-memory queue | Reuses the disclosed `TwoTierAttentionQueue` |
| Cold tier adapter | Durable overflow + promote-by-weight | Pluggable: Postgres / SQLite / Redis Streams |
| Worker | Memory-first dequeue + do the work | Single consumer (v1) |
| Metrics | Expose `triage_calls`, `distinct_items`, depths | `/metrics` in Prometheus text format |

## 3. How it maps to the invention

| Invention element (whitepaper) | App element |
|--------------------------------|-------------|
| Exactly-once triage (§7.2) | `POST /items` runs `triageOnce`; sticky `_triaged` marker persisted |
| Triage-result migration (§7.3) | Cold-tier row stores `type, priority, triaged`; promotion deserializes, never re-triages |
| Two-tier overflow (§7.1) | Hot tier cap (env) → durable store on overflow |
| Memory-first dequeue (§7.4) | Worker drains hot before cold |
| Cost bound (§7.6, §13) | `/metrics` exposes `triage_calls / distinct_items` |
| Fail-open intake (§11) | LLM error → default classification, item still admitted |

## 4. Configuration (all external)

| Env var | Meaning | Default |
|---------|---------|---------|
| `HOT_CAPACITY` | Hot-tier bound | `50` |
| `DEFAULT_TYPE` | Fallback classification | `task` |
| `DEFAULT_PRIORITY` | Fallback priority | `normal` |
| `COLD_STORE_URL` | Durable store connection (provided at deploy time) | — |
| `LLM_ENDPOINT` | Triage classifier endpoint (provided at deploy time) | — |
| `MAX_TRIAGE_CHARS` | Body truncation for triage | `500` |

No secrets, endpoints, or store URLs are baked into the image; all come from the environment / a secret at deploy time.

## 5. Deployment sketch (generic Kubernetes / AKS)

The app is a single stateless container plus a durable store. Deployment uses **generic** `kubectl` / Helm — no internal cluster, namespace, or registry names appear here. Replace `<...>` placeholders for your environment.

### 5.1 Container

```dockerfile
FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
EXPOSE 8080
CMD ["node", "src/server.js"]
```

### 5.2 Manifest skeleton

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: burst-inbox
spec:
  replicas: 1                      # single consumer in v1
  selector:
    matchLabels: { app: burst-inbox }
  template:
    metadata:
      labels: { app: burst-inbox }
    spec:
      containers:
        - name: burst-inbox
          image: <your-registry>/burst-inbox:1.0
          ports: [{ containerPort: 8080 }]
          env:
            - name: HOT_CAPACITY
              value: "50"
            - name: COLD_STORE_URL
              valueFrom:
                secretKeyRef: { name: burst-inbox-secrets, key: cold-store-url }
            - name: LLM_ENDPOINT
              valueFrom:
                secretKeyRef: { name: burst-inbox-secrets, key: llm-endpoint }
          readinessProbe:
            httpGet: { path: /healthz, port: 8080 }
---
apiVersion: v1
kind: Service
metadata:
  name: burst-inbox
spec:
  selector: { app: burst-inbox }
  ports: [{ port: 80, targetPort: 8080 }]
```

### 5.3 Helm-style values (sketch)

```yaml
# values.yaml
image:
  repository: <your-registry>/burst-inbox
  tag: "1.0"
hotCapacity: 50
coldStore:
  kind: postgres          # postgres | sqlite | redis
metrics:
  enabled: true
  path: /metrics
```

```bash
helm install burst-inbox ./chart -f values.yaml
kubectl rollout status deploy/burst-inbox
```

A `ServiceMonitor` (Prometheus Operator) or a scrape annotation surfaces `/metrics` so the `triage_calls / distinct_items` ratio is graphable.

## 6. Roadmap

1. **v1** — single-consumer, in-process hot tier, Postgres cold tier, `/metrics`.
2. **v2** — pluggable cold-tier adapters (SQLite for laptops, Redis Streams for low-latency).
3. **v3** — multi-consumer with row-level promotion locks preserving the once-only invariant.
4. **v4** — dashboard visualizing hot/cold depths and the cost-bound ratio over time.
5. **v5** — Helm chart hardening, autoscaling guidance, load-test harness.

The reference code in [`../src/`](../src/) is the seed for v1's queue core.
