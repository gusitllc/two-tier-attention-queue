# Reference Implementation — Two-Tier Attention Queue with Amortized Triage

> **Illustrative, clean-room code.** This is original code written specifically for the [defensive publication](../DEFENSIVE-PUBLICATION.md) to demonstrate the *novel mechanism*. It is dependency-light (Node.js standard library only) and is **not** production code. It contains no proprietary source, secrets, or infrastructure identifiers.

## What this shows

| File | What it demonstrates |
|------|----------------------|
| [`two-tier-queue.js`](two-tier-queue.js) | The `TwoTierAttentionQueue`: a **bounded in-memory hot tier**, a `PersistentColdTier` (the seam where a real durable store plugs in), the **overflow/promotion** controller, **memory-first dequeue**, and the **exactly-once triage invariant** enforced by a sticky `_triaged` marker and a triage guard. |
| [`example.js`](example.js) | A **self-checking** harness: a 200-item burst into a capacity-50 hot tier → overflow to cold → partial drain via promotion → a **simulated restart** → full drain. It asserts that the classifier ran **exactly once per distinct item** despite ~150 overflows, ~150 promotions, and a restart. |

## How to run

```bash
cd src
node example.js
```

Expected: every check prints `ok`, the final line reads **`ALL CHECKS PASSED — exactly-once triage invariant holds.`**, and the process exits `0`.

(If you run from a parent project whose `package.json` sets `"type": "module"`, the local `src/package.json` here declares `"type": "commonjs"` so the sample runs standalone.)

## What the run proves (maps to the whitepaper requirements)

- **R1** — the hot tier never exceeds its capacity (50).
- **R2** — `triageCalls == distinctItems`; the classifier (an LLM call in production) runs at most once per distinct item.
- **R4 / R9** — overflow and a simulated crash lose **nothing** from the durable cold tier; only *volatile* in-flight hot-tier items are lost on a crash (honest behavior — the cold tier is the source of truth).
- **R5 / R9** — promotion from cold and re-reading after a restart **never** re-triage.
- **R7 / R12** — an urgent + human item sorts to the head and is served first; escalation re-weights in place without re-triage.
- **R13** — a duplicate `id` is rejected and triggers no new triage.

## Note on the worked-example counts

This harness exercises **4 fast-path skips** out of 200 items: 3 pre-typed (a known `type`, no classifier call) and 1 thin-body (a too-short body that takes the heuristic default, no classifier call). It therefore reports **196** distinct items requiring classification / triage calls — matching the whitepaper's §10 walkthrough and Figure 3. The invariant on display: the triage-call count equals the number of distinct items that actually require classification, independent of buffer churn and restarts. The harness prints the **actual measured** counts on each run, so the cost claim is machine-checked rather than asserted.

## Configuration points (all injectable)

Constructor options on `TwoTierAttentionQueue` (`capacity`, `defaultType`, `defaultPriority`, `priorityWeights`, `humanBonus`, `maxTriageChars`, `minBodyChars`) plus the injected `triageFn` and cold-tier store. A real deployment swaps the in-memory `PersistentColdTier` for a durable backend (Postgres / SQLite / Redis Streams) and the stub classifier for an actual LLM call — without touching the queue logic.
