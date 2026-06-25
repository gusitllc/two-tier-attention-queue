/**
 * example.js
 * ─────────────────────────────────────────────────────────────────────────
 * Self-checking harness for the two-tier attention queue. It proves the
 * central cost claim of the defensive publication:
 *
 *   triage (classifier) calls == number of DISTINCT free-text items
 *
 * ...despite many overflow/promotion transitions and a simulated restart.
 *
 * Run:  node example.js
 *
 * Illustrative only — NOT production code.
 * Copyright 2026 Gus IT LLC (Florida, USA). Licensed under AGPL-3.0-or-later.
 */

'use strict';

const { TwoTierAttentionQueue } = require('./two-tier-queue.js');

// A stub classifier standing in for an expensive LLM triage call. We only need
// it to return a plausible {type, priority}; the harness counts how often the
// queue invokes it.
async function llmTriage(body) {
  const lower = body.toLowerCase();
  const priority =
    /urgent|asap|emergency|immediately/.test(lower) ? 'urgent' :
    /please|review|reply/.test(lower) ? 'high' : 'normal';
  return { type: 'email', priority, reasoning: 'stub classification' };
}

function assert(cond, msg) {
  if (!cond) { console.error('FAIL:', msg); process.exitCode = 1; }
  else { console.log('  ok  -', msg); }
}

(async () => {
  const N = 200;
  const CAP = 50;
  const q = new TwoTierAttentionQueue({ triageFn: llmTriage, config: { capacity: CAP } });

  console.log(`\n# Burst of ${N} items into a capacity-${CAP} hot tier\n`);

  // ── 1. Burst intake ───────────────────────────────────────────────────────
  let preTyped = 0, thin = 0;
  for (let i = 0; i < N; i++) {
    let raw;
    if (i < 3) {                       // 3 PRE-TYPED items → fast-path, no LLM call
      raw = { id: `evt-${i}`, type: 'calendar', body: 'Calendar invite payload here.' };
      preTyped++;
    } else if (i === 7) {              // 1 THIN-body item → heuristic default, no LLM
      raw = { id: `thin-${i}`, type: 'unknown', body: 'hi' };
      thin++;
    } else if (i === 42) {             // 1 urgent + human → highest weight, interrupt
      raw = { id: `mail-${i}`, type: 'unknown', from_human: true,
              body: 'URGENT: drop everything and reply immediately.' };
    } else {                           // free-text emails → ONE LLM triage each
      raw = { id: `mail-${i}`, type: 'unknown',
              body: `Please review document ${i} and reply when you can.` };
    }
    await q.intake(raw);
  }

  const distinctFreeText = N - preTyped - thin;          // items that actually triage
  console.log(`  intake: ${N} items (${preTyped} pre-typed, ${thin} thin-body skipped)`);
  console.log(`  hot=${q.hotSize()} cold=${q.coldSize()} triageCalls=${q.triageCalls}`);

  assert(q.hotSize() <= CAP, `hot tier never exceeds capacity (R1): ${q.hotSize()} <= ${CAP}`);
  assert(q.coldSize() === N - CAP, `overflow went to cold tier (R4): ${q.coldSize()} == ${N - CAP}`);
  assert(q.triageCalls === distinctFreeText,
    `triage ran once per distinct free-text item (R2): ${q.triageCalls} == ${distinctFreeText}`);

  // Highest-weight item should be the urgent+human one.
  const head = q.dequeue();
  assert(head.id === 'mail-42', `urgent+human item is served first (R7/R12): ${head.id}`);

  // ── 2. Partial drain (memory-first), refilling hot from cold ──────────────
  // We COMMIT (acknowledge) each fully-processed item back to durability. In a
  // real system a worker acks after completing work; here we just count, and
  // critically we drain via promotion so cold shrinks as work completes.
  let committed = 1; // already took head (mail-42)
  for (let k = 0; k < 30; k++) {
    if (q.hotSize() === 0) q.promote();        // refill from cold (NO re-triage)
    if (q.dequeue()) committed++;
  }
  console.log(`\n  partial drain: ${committed} committed, triageCalls=${q.triageCalls}`);
  assert(q.triageCalls === distinctFreeText,
    `promotion did NOT re-triage (R5): still ${q.triageCalls}`);

  // ── 3. Simulate a restart, then drain the rest ────────────────────────────
  // The HOT tier is volatile: any items still sitting in hot at crash time are
  // lost (this is honest — the cold tier is the durable source of truth, R9).
  const inFlightHotLost = q.hotSize();
  const q2 = q.simulateRestart();              // hot lost; cold survives
  const q2InitialCold = q2.coldSize();         // durable items that must all survive
  console.log(`\n  RESTART: ${inFlightHotLost} volatile hot-tier items lost; ` +
              `cold (durable) survives = ${q2.coldSize()}. triageCalls=${q2.triageCalls}`);

  let drainedAfter = 0;
  while (true) {
    if (q2.hotSize() === 0) q2.promote();
    const it = q2.dequeue();
    if (!it) break;
    drainedAfter++;
  }
  console.log(`  drained after restart: ${drainedAfter}, triageCalls=${q2.triageCalls}`);

  assert(q2.triageCalls === distinctFreeText,
    `restart re-read did NOT re-triage (R9): ${q2.triageCalls} == ${distinctFreeText}`);
  // Accounting: committed-before-crash + lost-volatile-hot + drained-from-durable = N.
  assert(committed + inFlightHotLost + drainedAfter === N,
    `every item accounted for; only volatile hot-tier items were lost (R9): ` +
    `${committed} + ${inFlightHotLost} + ${drainedAfter} == ${N}`);
  assert(drainedAfter === q2InitialCold,
    `the durable cold tier lost NOTHING across restart (R4/R9): ${drainedAfter} == ${q2InitialCold}`);

  // ── 4. Idempotency ────────────────────────────────────────────────────────
  const before = q2.triageCalls;
  const dup = await q2.intake({ id: 'mail-99', type: 'unknown', body: 'duplicate body that is long enough' });
  assert(dup.tier === 'duplicate', 'duplicate id is rejected (R13)');
  assert(q2.triageCalls === before, 'duplicate did NOT trigger a new triage (R2/R13)');

  // ── Summary ───────────────────────────────────────────────────────────────
  const naiveEstimate = distinctFreeText + (N - CAP) /*promotions*/ + q2InitialCold /*restart re-reads*/;
  console.log(`\n# RESULT`);
  console.log(`  distinct free-text items : ${distinctFreeText}`);
  console.log(`  THIS design triage calls : ${q2.triageCalls}   (one per distinct item)`);
  console.log(`  naive (re-triage) estimate: ~${naiveEstimate}+  (illustrative)`);
  console.log(`  cost ratio triageCalls/distinct = ${(q2.triageCalls / distinctFreeText).toFixed(3)}\n`);

  if (process.exitCode) console.log('SOME CHECKS FAILED');
  else console.log('ALL CHECKS PASSED — exactly-once triage invariant holds.\n');
})();
