/**
 * two-tier-queue.js
 * ─────────────────────────────────────────────────────────────────────────
 * Clean-room, illustrative reference implementation of a TWO-TIER ATTENTION
 * QUEUE WITH AMORTIZED (EXACTLY-ONCE) TRIAGE.
 *
 * This file accompanies the defensive publication of the same name. It is
 * ORIGINAL, dependency-light (Node standard library only), and ILLUSTRATIVE —
 * it is NOT production code and contains no proprietary source, secrets, or
 * infrastructure identifiers.
 *
 * The novel mechanism it demonstrates:
 *   • A bounded in-memory HOT tier that overflows to an unbounded persistent
 *     COLD tier.
 *   • An EXACTLY-ONCE triage invariant: each distinct item is triaged at most
 *     once, at intake; the resulting {type, priority} is persisted WITH the
 *     item and migrates across every hot↔cold transition and restart.
 *   • MEMORY-FIRST dequeue: the hot tier is drained before the cold tier.
 *
 * The triage function's invocation count is observable, so the cost claim
 * (triage calls == distinct items) is machine-checkable rather than asserted.
 *
 * Copyright 2026 Gus IT LLC (Florida, USA). Licensed under AGPL-3.0-or-later.
 */

'use strict';

const DEFAULT_CONFIG = Object.freeze({
  capacity: 50,                 // hot-tier bound (R1)
  defaultType: 'task',          // fail-open / thin-body fallback (R8)
  defaultPriority: 'normal',
  priorityWeights: { low: 20, normal: 40, high: 60, urgent: 80, critical: 100 },
  humanBonus: 20,               // weight bonus for human-sourced items (R7)
  maxTriageChars: 500,          // body truncation for the classifier
  minBodyChars: 10,             // below this, skip the classifier (R7)
});

/**
 * An in-memory stand-in for a durable, unbounded persistent store. The METHODS
 * here define the seam where a real backend (Postgres, SQLite, Redis Streams)
 * plugs in. Items stored here carry their triage result, so promotion never
 * needs to re-triage.
 */
class PersistentColdTier {
  constructor() { this._rows = new Map(); } // id -> row (durable record)

  /** Persist an already-triaged item (carries type, priority, triaged=true). */
  persist(item) {
    this._rows.set(item.id, { ...item, triaged: true, state: 'queued' });
  }

  /** Fetch + remove the highest-weight queued row (promote-by-weight). */
  popHighestWeight() {
    let best = null;
    for (const row of this._rows.values()) {
      if (row.state !== 'queued') continue;
      if (!best || row.weight > best.weight ||
          (row.weight === best.weight && row.enqueuedAt < best.enqueuedAt)) {
        best = row;
      }
    }
    if (!best) return null;
    this._rows.delete(best.id);
    return best;
  }

  size() {
    let n = 0;
    for (const r of this._rows.values()) if (r.state === 'queued') n++;
    return n;
  }

  /** Simulate a process restart: the durable store survives; in-memory does not. */
  snapshotForRestart() { return new Map(this._rows); }
  restoreFromSnapshot(snap) { this._rows = new Map(snap); }
}

class TwoTierAttentionQueue {
  /**
   * @param {object}   opts
   * @param {function} opts.triageFn  async (body) => {type, priority, reasoning}
   *                                  The expensive classifier (e.g. an LLM call).
   * @param {object}   [opts.config]  overrides for DEFAULT_CONFIG
   * @param {PersistentColdTier} [opts.coldTier]
   */
  constructor({ triageFn, config = {}, coldTier } = {}) {
    if (typeof triageFn !== 'function') {
      throw new TypeError('triageFn (the classifier) is required');
    }
    this.cfg = { ...DEFAULT_CONFIG, ...config };
    this._triageFn = triageFn;
    this._hot = [];                          // bounded in-memory tier
    this._cold = coldTier || new PersistentColdTier();
    this._seen = new Set();                  // idempotency: ids ever admitted
    this.triageCalls = 0;                    // observable cost counter (R11)
  }

  // ── intake ───────────────────────────────────────────────────────────────

  /**
   * Admit one raw item. Triages it EXACTLY ONCE, then routes to hot or cold.
   * @returns {{added:boolean, tier:'hot'|'cold'|'duplicate'}}
   */
  async intake(raw) {
    const id = raw.id || `item-${Date.now()}-${Math.random().toString(36).slice(2)}`;

    // R13: idempotency — never triage or admit a duplicate.
    if (this._seen.has(id)) return { added: false, tier: 'duplicate' };

    const item = await this._triageOnce({ ...raw, id });
    item.weight = this._computeWeight(item);
    this._seen.add(id);

    if (this._hot.length < this.cfg.capacity) {
      this._hot.push(item);
      this._sortHot();
      return { added: true, tier: 'hot' };
    }
    // R4: overflow carries the triage result; NO re-triage.
    item.enqueuedAt = item.enqueuedAt || Date.now();
    this._cold.persist(item);
    return { added: true, tier: 'cold' };
  }

  // ── the exactly-once triage invariant (R2, R3, R8) ─────────────────────────

  async _triageOnce(item) {
    // Guard: already classified → NO classifier call (sticky idempotence).
    if (item._triaged === true ||
        (item.type && item.type !== 'unknown')) {
      item._triaged = item._triaged === true; // preserve marker; do not set on heuristic
      item.type = item.type || this.cfg.defaultType;
      item.priority = item.priority || this.cfg.defaultPriority;
      return item;
    }

    const body = String(item.body || item.subject || '').slice(0, this.cfg.maxTriageChars);

    // Heuristic fast-path: too little to classify → default, no classifier call.
    if (body.length < this.cfg.minBodyChars) {
      item.type = this.cfg.defaultType;
      item.priority = item.priority || this.cfg.defaultPriority;
      return item;
    }

    try {
      this.triageCalls++;                      // the ONE expensive call (counted)
      const c = await this._triageFn(body);
      item.type = c.type || this.cfg.defaultType;
      item.priority = c.priority || this.cfg.defaultPriority;
      item.reasoning = c.reasoning || '';
      item._triaged = true;                    // sticky marker → never re-triage
    } catch {
      // R8: fail-open. Admit with defaults; do NOT mark _triaged so an explicit
      // re-classification path may retry later — but ordinary buffer churn won't.
      item.type = item.type || this.cfg.defaultType;
      item.priority = item.priority || this.cfg.defaultPriority;
    }
    return item;
  }

  // ── memory-first dequeue (R6) ──────────────────────────────────────────────

  /**
   * Pop the next item to work on. Drains the hot tier before the cold tier.
   * Promotion from cold NEVER re-triages (the row is already triaged=true).
   * @returns {object|null}
   */
  dequeue() {
    if (this._hot.length > 0) {
      return this._hot.shift();                // warm: same-process memory
    }
    const row = this._cold.popHighestWeight(); // promote + serve
    return row ? this._rowToItem(row) : null;
  }

  /** Refill the hot tier from cold up to capacity (reuse stored triage). */
  promote() {
    let promoted = 0;
    while (this._hot.length < this.cfg.capacity) {
      const row = this._cold.popHighestWeight();
      if (!row) break;
      this._hot.push(this._rowToItem(row));    // _triaged=true → guard skips triage
      promoted++;
    }
    if (promoted) this._sortHot();
    return promoted;
  }

  // ── escalation (R12): re-weight in place, NO re-triage ────────────────────

  escalate(id, priority = 'urgent') {
    const it = this._hot.find((x) => x.id === id);
    if (!it) return false;
    it.priority = priority;
    it.weight = Math.max(it.weight, this._computeWeight(it));
    this._sortHot();
    return true;
  }

  // ── restart simulation (R9) ────────────────────────────────────────────────

  /**
   * Simulate a crash/restart: hot tier is lost; cold tier (durable) survives;
   * promotion rebuilds hot WITHOUT re-triage. Returns a fresh queue sharing the
   * surviving cold tier and the idempotency set.
   */
  simulateRestart() {
    const snap = this._cold.snapshotForRestart();
    const fresh = new TwoTierAttentionQueue({
      triageFn: this._triageFn, config: this.cfg, coldTier: new PersistentColdTier(),
    });
    fresh._cold.restoreFromSnapshot(snap);
    fresh._seen = new Set(this._seen);
    fresh.triageCalls = this.triageCalls;      // carry the counter across restart
    return fresh;
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  _rowToItem(row) {
    return { ...row, _triaged: true };         // durable witness → no re-triage
  }

  _computeWeight(item) {
    let w = this.cfg.priorityWeights[item.priority] || this.cfg.priorityWeights.normal;
    if (item.from_human) w += this.cfg.humanBonus;
    if (item.admin_override) w = Math.max(w, 100);
    return w;
  }

  _sortHot() {
    this._hot.sort((a, b) =>
      b.weight - a.weight || (a.enqueuedAt || 0) - (b.enqueuedAt || 0));
  }

  hotSize() { return this._hot.length; }
  coldSize() { return this._cold.size(); }
}

module.exports = { TwoTierAttentionQueue, PersistentColdTier, DEFAULT_CONFIG };
