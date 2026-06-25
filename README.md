# Two-Tier Attention Queue with Amortized Triage

> A bounded in-memory attention tier that overflows to an unbounded persistent tier, with an **exactly-once triage invariant** — so an LLM agent absorbs input bursts without paying for them.

![status](https://img.shields.io/badge/status-published-success) ![type](https://img.shields.io/badge/type-defensive%20publication-blue) ![license](https://img.shields.io/badge/license-AGPL--3.0-green) ![prior art](https://img.shields.io/badge/prior%20art-2026--06--25-informational)

---

> ## 📑 Defensive Publication — Prior Art
> **This repository is a technical defensive publication.** It is published to establish dated, citable **prior art**.
> - **Publication date:** 2026-06-25
> - **Publisher:** Gus IT LLC (Florida, USA)
> - **Author:** Gustavo Assuncao, PhD
> - **Version:** 1.0 · **License:** AGPL-3.0-or-later · **Classification:** Public
>
> It is intentionally public to keep the described technique **freely practiceable and unpatentable by others**.

---

## Abstract (~250 words)

An autonomous agent backed by a large language model (LLM) frequently receives inputs in bursts: two hundred emails delivered at once, a flood of webhook events, a replayed backlog of chat messages. The dominant cost of processing such a burst is **triage** — classifying each input into a *type* and a *priority* so the agent knows what to do with it. When triage is itself an LLM call, a burst of *N* inputs produces *N* model calls *before any useful work begins* — a thundering herd whose token spend and latency track arrival rate.

This publication describes a **two-tier attention queue** that decouples burst *absorption* from burst *cost*. A bounded in-memory **hot tier** (default capacity 50) holds items awaiting focus; on overflow, items spill to an unbounded persistent **cold tier**. The defining invariant is **amortized, exactly-once triage**: each item is triaged at most once, at intake, and its assigned type and priority are *persisted with the item* so they survive every memory↔disk transition. Overflow carries the triage result with the payload and never re-triages; promotion back to the hot tier reuses the stored classification. Dequeue is **memory-first**, exploiting context warmth.

The result: burst absorption *without* proportional LLM spend, a steady-state rate bounded by worker throughput rather than arrival rate, and triage cost bounded by the number of *distinct* items rather than the number of *queue transitions* or *restarts*. The repository contains the full whitepaper, a prior-art delta, a data model, an original clean-room reference implementation that proves the cost bound, a worked 200-email scenario, failure-mode analysis, and inventive claims.

---

## Why this is published

This technique is published **defensively**. By placing a complete, dated, technical disclosure in the public record, we establish prior art so that the described combination — a two-tier bounded/unbounded attention queue with an exactly-once, item-bound, tier-crossing triage invariant — **cannot be patented by a third party** and remains free for anyone to implement and operate. The AGPL-3.0-or-later license (with its express patent grant) reinforces this: downstream users receive a patent license, and patent assertion against the technique is discouraged.

---

## Table of Contents

| Document | What it is |
|----------|------------|
| [DEFENSIVE-PUBLICATION.md](DEFENSIVE-PUBLICATION.md) | **The whitepaper** — exhaustive technical disclosure: architecture, mechanics, data model, claims, prior-art delta, evaluation. |
| [docs/PRIOR-ART.md](docs/PRIOR-ART.md) | Prior-art landscape, the delta table, and an honesty attestation. |
| [docs/FIGURES.md](docs/FIGURES.md) | All Mermaid figures with captions (Figure 1..N). |
| [docs/OPEN-SOURCE-APP.md](docs/OPEN-SOURCE-APP.md) | The **planned open-source reference app** and its Kubernetes/AKS deployment sketch. |
| [src/](src/) | Original, clean-room illustrative reference implementation + a self-checking example. |
| [LICENSE](LICENSE) · [NOTICE](NOTICE) · [CITATION.cff](CITATION.cff) | License, attribution, and citation metadata. |

## Planned open-source app

A small **burst-resilient agent inbox** service is planned as the open-source reference app — it triages each item once, buffers across the two tiers backed by a real durable store, and exposes the `triage_calls / distinct_items` ratio as a metric so operators can watch the cost bound hold. See [docs/OPEN-SOURCE-APP.md](docs/OPEN-SOURCE-APP.md).

## Quick demonstration

```bash
cd src
node example.js
# Pushes a 200-item burst through a capacity-50 hot tier, overflows to the cold
# tier, drains, simulates a restart, and asserts triage ran exactly once per
# distinct item despite all the buffer churn.
```

## License & Citation

Licensed under **AGPL-3.0-or-later** — see [LICENSE](LICENSE). Copyright 2026 Gus IT LLC (Florida, USA).

To cite this work, see [CITATION.cff](CITATION.cff):

> Assuncao, Gustavo (2026). *Two-Tier Attention Queue with Amortized Triage* (Version 1.0) [Technical Defensive Publication]. Gus IT LLC.

---

*Deposit: to be assigned (IP.com / Zenodo / arXiv) — establishes a public, dated, citable prior-art record.*
