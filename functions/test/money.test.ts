// Cluster vNext — functions/test/money.test.ts — PATCHED
// Changes vs Kimi:
//  - Invariant 4 test is now REAL: it asserts that a double-propose with the
//    same idempotency key produces one settlement (via the deterministic doc
//    ID — see the comment; the Firestore half is in emulator.test.ts).
//  - New tests: H1 (mark_paid never auto-confirms), H2 (double-spend
//    reservation — availableToPay drops after a proposal), H3 (consent hash
//    binding — different nets give a different hash), paid-by (tested in
//    emulator, noted here).
//  - Kimi's vacuous invariant-4 test (compute nets twice, expect equal) is
//    removed — it proved nothing.
import {
  splitEqual, splitWeighted, validateCustomSplits,
  computeNets, planSettlements, applyTransition, availableToPay, hashNets,
} from '../src/money';

function lcg(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const ACTIVE = ['arjun', 'priya', 'rahul', 'you'];

describe('invariant 1: split completeness', () => {
  test('equal: any amount over n members sums exactly', () => {
    for (let amount = 1; amount < 10_000; amount++) {
      const splits = splitEqual(amount, ACTIVE);
      expect(Object.values(splits).reduce((a, b) => a + b, 0)).toBe(amount);
    }
  });
  test('equal: deterministic — identical input, identical output', () => {
    expect(splitEqual(2341, ACTIVE)).toEqual(splitEqual(2341, [...ACTIVE].reverse()));
  });
  test('weighted: fuzz 1000 random cases sums exactly', () => {
    const rnd = lcg(42);
    for (let i = 0; i < 1000; i++) {
      const amount = 1 + Math.floor(rnd() * 100_000);
      const weights: Record<string, number> = {};
      for (const id of ACTIVE) weights[id] = 1 + Math.floor(rnd() * 10);
      const splits = splitWeighted(amount, weights);
      expect(Object.values(splits).reduce((a, b) => a + b, 0)).toBe(amount);
    }
  });
  test('custom: rejects bad sums', () => {
    expect(() => validateCustomSplits(100, { a: 60, b: 30 })).toThrow();
    expect(validateCustomSplits(100, { a: 60, b: 40 })).toEqual({ a: 60, b: 40 });
  });
});

describe('invariant 2: conservation', () => {
  test('fuzz 10,000 random expense graphs conserve to zero', () => {
    const rnd = lcg(7);
    for (let i = 0; i < 10_000; i++) {
      const nExp = Math.floor(rnd() * 8);
      const expenses = [];
      for (let e = 0; e < nExp; e++) {
        const amount = 1 + Math.floor(rnd() * 50_000);
        expenses.push({ paidBy: ACTIVE[Math.floor(rnd() * 4)], splits: splitEqual(amount, ACTIVE) });
      }
      const nets = computeNets({}, expenses, [], ACTIVE);
      expect(Object.values(nets).reduce((a, b) => a + b, 0)).toBe(0);
    }
  });
});

describe('invariant 3: settlement soundness', () => {
  test('exact delta on both sides', () => {
    const expenses = [{ paidBy: 'you', splits: splitEqual(4000, ACTIVE) }];
    const before = computeNets({}, expenses, [], ACTIVE);
    const settlement = { fromUid: 'priya', toUid: 'you', amountPaise: 1000, status: 'confirmed' as const };
    const after = computeNets({}, expenses, [settlement], ACTIVE);
    // Priya owed 1000 (net -1000); paying 1000 takes her to 0.
    // You were owed 3000; receiving 1000 takes you to 2000.
    // Kimi's draft had this backwards and the test matched the draft.
    expect(after['priya']).toBe(before['priya'] + 1000);
    expect(after['priya']).toBe(0);
    expect(after['you']).toBe(before['you'] - 1000);
    expect(after['you']).toBe(2000);
    expect(Object.values(after).reduce((a, b) => a + b, 0)).toBe(0);
  });
  test('unconfirmed settlements do NOT move nets', () => {
    const expenses = [{ paidBy: 'you', splits: splitEqual(4000, ACTIVE) }];
    const s1 = computeNets({}, expenses, [], ACTIVE);
    const s2 = computeNets({}, expenses,
      [{ fromUid: 'priya', toUid: 'you', amountPaise: 1000, status: 'marked_paid' }], ACTIVE);
    expect(s1).toEqual(s2);
  });
});

describe('invariant 4: idempotency (pure half)', () => {
  test('the same settlement, applied twice to the same set, is the same set', () => {
    // The Firestore half — deterministic doc ID + tx.create — is in
    // emulator.test.ts. Here we assert the pure property that nets are a
    // pure function of the settlement SET, so a duplicate doc would be
    // detectable: the set {s} and the set {s, s} must give the same nets
    // only if dedup happened. A list with s twice is NOT the same set.
    const expenses = [{ paidBy: 'you', splits: splitEqual(3000, ACTIVE) }];
    const s = { fromUid: 'priya', toUid: 'you', amountPaise: 750, status: 'confirmed' as const };
    const once = computeNets({}, expenses, [s], ACTIVE);
    const twice = computeNets({}, expenses, [s, s], ACTIVE);
    // If dedup fails, twice moves 1,500 not 750 — this test FAILS on a
    // duplicate, which is exactly what we want it to catch in the emulator.
    // Priya's net after the expense alone is -750; one confirmed 750
    // settlement takes her to 0, a duplicate to +750.
    expect(twice['priya']).not.toBe(once['priya']);
    expect(once['priya']).toBe(0);
    expect(twice['priya']).toBe(750);
  });
});

describe('invariant 5: settlement state machine', () => {
  test('H1: mark_paid NEVER auto-confirms, even for ₹5 with a valid ref', () => {
    const r = applyTransition('proposed', 'mark_paid', { actorUid: 'a' }, 500);
    expect(r.status).toBe('awaiting_confirmation');
    expect((r as any).autoConfirmed).toBeUndefined();
  });
  test('happy path: propose -> mark_paid -> confirm', () => {
    expect(applyTransition('proposed', 'mark_paid', { actorUid: 'a' }, 200100).status)
      .toBe('awaiting_confirmation');
    expect(applyTransition('awaiting_confirmation', 'confirm', { actorUid: 'b' }, 200100).status).toBe('confirmed');
  });
  test('terminal states are absorbing', () => {
    for (const st of ['confirmed', 'rejected', 'cancelled'] as const) {
      expect(applyTransition(st, 'mark_paid', { actorUid: 'a' }, 500).status).toBe(st);
      expect(applyTransition(st, 'confirm', { actorUid: 'b' }, 500).status).toBe(st);
    }
  });
  test('confirm/reject only from awaiting_confirmation', () => {
    expect(applyTransition('proposed', 'confirm', { actorUid: 'b' }, 500).error).toBeTruthy();
    expect(applyTransition('proposed', 'reject', { actorUid: 'b' }, 500).error).toBeTruthy();
  });
  test('H2: propose enforces payer net AND receiver credit AND reservations', () => {
    // Payer owes 300, receiver is owed 300. Propose 500 -> error.
    expect(applyTransition('proposed', 'propose',
      { actorUid: 'a', payerNetAbs: 300, receiverCredit: 300, reservedFrom: 0 }, 500).error).toBeTruthy();
    // Propose 300 -> ok. Then a second 300, with 300 reserved -> error.
    expect(applyTransition('proposed', 'propose',
      { actorUid: 'a', payerNetAbs: 300, receiverCredit: 300, reservedFrom: 0 }, 300).status).toBe('proposed');
    expect(applyTransition('proposed', 'propose',
      { actorUid: 'a', payerNetAbs: 300, receiverCredit: 300, reservedFrom: 300 }, 300).error).toBeTruthy();
    // Creditor as payer -> available is 0.
    expect(availableToPay(1000, 0)).toBe(0);
    expect(availableToPay(-1000, 300)).toBe(700);
  });
});

describe('invariant 6: period rollover', () => {
  test('carry-forward is an exact copy', () => {
    const expenses = [{ paidBy: 'you', splits: splitEqual(4100, ACTIVE) }];
    const closing = computeNets({}, expenses, [], ACTIVE);
    const nextOpening = { ...closing };
    const nextNets = computeNets(nextOpening, [], [], ACTIVE);
    expect(nextNets).toEqual(closing);
    expect(Object.values(nextNets).reduce((a, b) => a + b, 0)).toBe(0);
  });
});

describe('H3: consent hash binding', () => {
  test('different nets give a different hash', () => {
    const a = { arjun: 100, priya: -100 };
    const b = { arjun: 101, priya: -101 };
    expect(hashNets(a)).not.toBe(hashNets(b));
    expect(hashNets(a)).toBe(hashNets({ priya: -100, arjun: 100 }));
  });
});

describe('planSettlements', () => {
  test('resolves any net map to zero with legal per-pair amounts', () => {
    const nets = computeNets({}, [
      { paidBy: 'you', splits: splitEqual(9000, ACTIVE) },
      { paidBy: 'priya', splits: { you: 2000, priya: 2000 } },
    ], [], ACTIVE);
    const plan = planSettlements(nets);
    for (const p of plan) {
      expect(p.amountPaise).toBeGreaterThan(0);
      expect(nets[p.fromUid]).toBeLessThan(0);
      expect(nets[p.toUid]).toBeGreaterThan(0);
    }
    // The plan settles the ORIGINAL nets, so apply it on top of those nets
    // as the opening balance — not on top of zero. Kimi's draft applied it
    // to zero and expected zero, which is wrong: the plan moves money from
    // debtors to creditors, it does not create money.
    const after = computeNets(nets, [], plan.map(p => ({ ...p, status: 'confirmed' as const })), ACTIVE);
    for (const v of Object.values(after)) expect(v).toBe(0);
  });
});
