# Figures

All Mermaid figures referenced by [the whitepaper](../DEFENSIVE-PUBLICATION.md), collected with captions. These render natively on GitHub.

---

## Figure 1 — System Architecture

Sources feed a single Intake stage, the only place triage runs. Triaged items go to the bounded hot tier or, on overflow, to the unbounded persistent cold tier carrying their triage result. Dequeue is memory-first; promotion reuses stored triage with no re-classification.

```mermaid
graph TD
    subgraph Sources
        MB[Mailbox]
        WH[Webhook]
        CH[Chat]
    end
    MB --> IN[Intake]
    WH --> IN
    CH --> IN

    IN -->|"exactly-once triage T(item)"| TR{Triage<br/>classifier}
    TR -->|"item + {type, priority}"| ADM[Admission /<br/>overflow controller]

    ADM -->|"hot tier has room"| HOT["HOT TIER<br/>(bounded, in-memory)<br/>cap = 50, weight-ordered"]
    ADM -->|"hot tier full → overflow<br/>(carries triage result)"| COLD[("COLD TIER<br/>(unbounded, persistent)<br/>payload + triage result")]

    HOT -->|"memory-first dequeue"| SCH[Dequeue scheduler]
    COLD -.->|"promote on free capacity<br/>(reuse stored triage, NO re-triage)"| HOT
    SCH --> WK[Worker / focus engine]
    WK -->|complete| DONE([Done])

    CFG[Config provider] -. capacity / weights / defaults .-> ADM
    CFG -. .-> TR
```

---

## Figure 2 — Exactly-Once Triage State Machine

The `_triaged = true` marker is sticky. No transition below the `Triaged` state re-invokes the classifier — overflow, promotion, restart, and escalation all preserve the once-computed classification.

```mermaid
stateDiagram-v2
    [*] --> Intake
    Intake --> Triaged: triage_once()<br/>(≤1 LLM call)
    Triaged --> Hot: hot.size < capacity
    Triaged --> Cold: hot full (overflow,<br/>carries triage result)
    Cold --> Hot: promote on free capacity<br/>(reuse stored triage)
    Hot --> Working: memory-first dequeue
    Cold --> Working: promote_one_and_pop()<br/>(hot empty)
    Working --> Done: complete
    Hot --> Hot: escalate (re-weight, NO re-triage)
    Cold --> Cold: persisted across restart
    Done --> [*]
    note right of Triaged
        _triaged = true is sticky.
        No transition below re-invokes triage.
    end note
```

---

## Figure 3 — Worked Example: 200-Email Burst (Sequence)

A 200-email burst is triaged once each (196 LLM calls; 3 pre-typed + 1 thin-body fast-path skips), buffered across both tiers, partially drained, survives a restart, and fully drained — with zero re-triage despite ~150 overflows and ~150 promotions. The runnable harness in `src/` reports exactly this count.

```mermaid
sequenceDiagram
    participant Mail as Mail integration
    participant IN as Intake
    participant T as Triage (LLM)
    participant H as Hot tier (cap 50)
    participant C as Cold tier (persistent)
    participant W as Worker

    Mail->>IN: burst of 200 emails
    loop each distinct item (once)
        IN->>T: triage(item)  [skip if pre-typed or thin-body]
        T-->>IN: {type, priority}  (196 calls)
    end
    IN->>H: insert first 50 (weight-ordered)
    Note over H: urgent+human → weight 100 → interrupt focus (no re-triage)
    IN->>C: overflow remaining 150 (with triage result)
    W->>H: dequeue (memory-first)
    H-->>W: highest-weight item
    H->>C: promote highest-weight (reuse stored triage, 0 LLM)
    Note over W,C: process restarts → cold tier survives
    W->>C: promote_one_and_pop() (triaged=true → no re-triage)
    C-->>W: item
    Note over T: Total triage LLM calls = 196 (one per distinct item needing classification)
```

---

## Figure 4 — Data Model (ER)

The cold tier persists the triage result (`type`, `priority`) and the `triaged` witness alongside the payload, so promotion is a pure deserialize with no recomputation.

```mermaid
erDiagram
    PERSONA ||--o{ ATTENTION_QUEUE : owns
    PERSONA ||--|| PROCESS_STATE : has
    ATTENTION_QUEUE {
        text id PK
        text persona_id FK
        text type "triage result (once)"
        text priority "triage result (once)"
        int weight
        bool triaged "durable witness"
        text body
        timestamptz enqueued_at
        text state
    }
    PROCESS_STATE {
        text persona_id PK
        text attention_state
        int attention_queue_depth
        int hot_tier_size
        text focus_task
    }
    PERSONA {
        text persona_id PK
        json attention_config
    }
```
