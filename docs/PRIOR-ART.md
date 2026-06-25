# Prior-Art Landscape

This document expands the prior-art analysis from [the whitepaper](../DEFENSIVE-PUBLICATION.md) (§4, §5, Appendix A). It is part of a **defensive publication** published 2026-06-25 by Gus IT LLC.

## 1. Well-trodden ground (NOT claimed as novel)

The following foundations are mature, widely implemented, and explicitly *adopted* by this work. No novelty is claimed over any of them individually.

| Area | Representative prior art | What we adopt |
|------|--------------------------|---------------|
| Hierarchical buffering / spill-to-disk | CPU cache→RAM→disk hierarchies; database buffer pools and sort/hash operators spilling to temp storage; OS page cache | The hot (fast, bounded) / cold (slow, unbounded) tier structure |
| Durable message brokers | Apache Kafka, Amazon SQS, RabbitMQ, Google Pub/Sub, POSIX/SysV message queues | Durable overflow, lossless persistence, redelivery semantics |
| Priority scheduling | Binary heaps, calendar queues, weighted fair queueing (WFQ), multilevel feedback queues (MLFQ) | Weight-ordered dequeue within a tier; urgency wins |
| Producer–consumer with backpressure | Dijkstra's bounded buffer; reactive-streams backpressure; admission control | Overflow-on-bound trigger |
| LLM cost control | Prompt caching; semantic response caching (GPTCache-style) | Orthogonal — helps repeated inputs, not bursts of distinct ones |
| Memoization | Classical result caching keyed by input | The *idea* of caching a function result; we extend it to persisted, item-bound, tier-crossing form |

## 2. Candidate-novel synthesis (claimed)

The contribution is a **combination**, not any single ingredient:

1. **Exactly-once triage invariant.** An LLM classification (`type`, `priority`) computed once at intake and **persisted with the item**, such that it migrates across the bounded↔unbounded tier boundary and survives process restarts. No buffer transition — overflow, promotion, restart re-read, or retry — ever re-invokes the classifier. The cache is co-located *in the durable queue item itself* (not a side cache), keyed by item identity, and is the durable witness (`triaged = true`) that the classification cost has been paid.

2. **Cost bound from the invariant.** Total classification invocations equal the number of *distinct* items (minus heuristic fast-path skips), independent of arrival rate, the number of queue transitions, or the number of restarts. A naive triage-at-dequeue design instead pays per dequeue.

3. **Memory-first dequeue coupled to the above.** Draining the hot tier before the cold tier to exploit in-process and model-context warmth, made safe and cheap because promotion never re-triages.

## 3. Prior-Art Delta Table

| Prior source | What it has | What it LACKS | What THIS adds |
|--------------|-------------|---------------|----------------|
| Durable broker (Kafka/SQS/RabbitMQ) | Durable buffering, overflow, redelivery, priority | A per-item classification computed once and carried with the payload; LLM-triage awareness | Triage result bound to the item, migrated across the bounded↔unbounded boundary, never recomputed |
| In-memory priority heap / ring | Bounded memory, priority ordering | Overflow to durable store; crash survival; once-only triage | A cold persistent tier with lossless overflow preserving the triage result |
| DB/OS spill-to-disk | Hot/cold tiering, overflow | An expensive per-item classification; memory-first *work* dequeue | An exactly-once LLM triage step amortized across the spill |
| LLM semantic/prompt cache | Avoids repeat inference for similar inputs | Help for bursts of *distinct* inputs; queue-transition coverage | Cost bound on distinct items via item-bound persistence, independent of repetition |
| Producer–consumer w/ backpressure | Bounded buffer, overflow trigger | Persisted classification; memory-first dequeue; triage cost bound | Overflow that moves the classification, not just the payload |
| Admission control / rate limiter | Bounds concurrency/spend over time | Reduction in per-item triage count; lossless absorption | Per-item triage count reduced to one regardless of arrival rate |
| Plain memoization | Caches a function result by key | Persistence across serialization to a durable queue; tier-crossing; LLM setting | Memoization co-located in the durable item and migrated across the tier boundary |
| Agent SDK event classifier | Classifies inbound events | Two-tier overflow; once-only-across-tiers invariant; cost bound | The two-tier + exactly-once triage discipline as a named, enforced invariant |

## 4. Differentiation summary

A skeptical reader should note: two-level buffering is ancient and producer–consumer overflow is close prior art. The claims (whitepaper §14) are therefore drafted to narrow on the **exactly-once, item-bound, tier-crossing, restart-surviving triage invariant in the LLM-classification setting** — not on tiering or overflow per se. The distinguishing limitation that survives an obviousness challenge is: *buffer churn (overflow/promotion/restart) provably never re-invokes the expensive classifier, because the classification is a durably-persisted property of the item rather than a recomputed step at handling time.*

## 5. Honesty Attestation

The prior-art searches behind this document are **directional, not exhaustive**. They reflect the authors' good-faith knowledge of queueing systems, message brokers, scheduling theory, and LLM cost-control patterns as of **2026-06-25**. No representation is made that every relevant reference has been located or reviewed. This document does not constitute a freedom-to-operate opinion or legal advice. Its purpose is **defensive**: to place the described combination in the public record as of the publication date so that it may serve as prior art and remain freely practiceable.
