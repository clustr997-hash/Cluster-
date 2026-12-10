# Cluster vNext — patched code — PATCH NOTES
Date: 2026-12-10
Author: Muse (my own work — Kimi's draft as the base, Claude as backup review)
Base: Kimi's Firestore rules + state machine, workspace/goals/credon-ai-and-cluster-product-development/files/kimi-firestore-rules-state-machine.md
Review: workspace/goals/credon-ai-and-cluster-product-development/files/muse-security-review-kimi-code.md (my review + Claude comparison)

## Files in this folder
```
firestore.rules
functions/src/types.ts
functions/src/money.ts
functions/src/expenses.ts
functions/src/settlements.ts
functions/src/closeout.ts
functions/src/clusters.ts   (NEW — was missing entirely)
functions/src/index.ts
functions/test/money.test.ts
```

## What I patched, mapped to the review

### H1 — Auto-confirm deleted (Critical)
- `SMALL_AUTO_CONFIRM_MAX` removed from types and money.
- `applyTransition('mark_paid')` always returns `awaiting_confirmation`.
- `autoConfirmed` is now always `false` in SettlementDoc.
- `confirmedBy` is only ever the receiver.
- A 12-digit UPI ref is stored as a claim only. There is no NPCI verification API.

### H2 — Double-spend / over-proposal (Critical, found by Claude)
- New `ReservationDoc`: created in the same transaction as propose, released on confirm / reject / cancel.
- `availableToPay(net, reserved)` — creditors cannot settle, amount must be <= |net| - reserved and <= receiver's credit.
- Confirm re-checks the payer's available balance at confirm time.

### H3 — Closeout consent forged (Critical)
- `closeoutMonth` takes NO consents param.
- New callable `consentToCloseout({clusterId, netsHash})`: written by that member only, verified against the current nets hash, stored in `closeoutConsents/{period}_{uid}`.
- Closeout reads those stored consents server-side, each bound to the nets hash.

### H4 — Closeout race / double-closeout (Critical)
- Closeout is owner-only, checks the closeout doc does not already exist (tx.create), and rejects if any settlement is in-flight (proposed / awaiting_confirmation).
- Idempotency: deterministic doc ID `sha256(cluster:payer:key)`, `tx.create` — no query-then-write race. Same for expenses. Key must be 16–64 chars, scoped to the payer.

### H5 — Expense paid by anyone (High)
- `createExpense`: paidBy is always the caller. `createdBy` is set server-side from auth.uid. No client-supplied paidBy at all.

### Operator / invite leaks (High)
- Rules: `isFullMember` excludes `operator_view`. Operators never read the ledger.
- `inviteCode` removed from ClusterDoc. Invites live only in `/invites/{code}`, read/write false, 128-bit, single-use, rotated after use.
- `operatorRooms` read also checks `cluster.operatorId == operatorId`.

### Closed periods are mutable (High)
- Expenses only in the current period and <= today. No backdating.
- Delete only in the current period, no confirmed/awaiting settlement in the period, within 24h unless owner. The comment in Kimi's code said this; the code did not do it — now it does.

### Live-cluster guard (Medium)
- Shared `assertLiveCluster` in every settlement callable: status active, caller active member, settlement period == currentPeriod.
- Closeout owner-only.

### Validation / caps (Medium)
- `MAX_EXPENSE_PAISE = 10,000,000` (₹1,00,000), category enum validated, splitMode validated, weightDefault 1..100, per-user daily cap 50 expenses/day.

### Demo / presence bugs
- Rules: demoClusters now check membership in `/demoClusters`, not `/clusters`, with subcollection rules.
- `lastActiveAt` removed from users entirely. Presence is deleted, not debounced.

### Likely runtime bug B1
- `tx.get(collection.get())` → `tx.get(collection)`. Kimi passed a Promise to `tx.get()`; the Admin SDK expects a Query. Flagged as "verify in emulator" in the review; fixed here to the correct form.

### New file: clusters.ts
- `createCluster` (opening balances must sum to 0), `joinCluster` (invite resolved server-side, rotated), `leaveCluster` (zero net only, owner cannot leave), `archiveCluster` (owner only), `deleteCluster` (owner only, archived first, all balances zero). This is the delete/archive that did not exist in the live app or in Kimi's draft.

## Verification — done 2026-12-10 by Muse
- `npx tsc --noEmit` in `functions/`: **clean, 0 errors** (after fixes below).
- `npx jest --no-coverage`: **16 passed, 0 failed.**
- Run with: `cd functions && npm install && npx jest`
- Firestore emulator could NOT be run here: no Java installed, and the
  emulator needs Java. So the Firestore-level tests (rules, idempotency
  race, closeout consent fabrication) are still unverified in an emulator.
  That is the remaining gate before deploy.

### Bugs found by actually running the code (not by reading it)
1. **Kimi's computeNets settlement sign was inverted.** `nets[from] -= amount; nets[to] += amount` made a confirmed settlement INCREASE both parties' balances. A debtor paying ₹1,000 went from -1,000 to -2,000. Fixed to `from += amount; to -= amount`, and the same sign fixed in closeout.settlementTotals. Caught by the planSettlements test: plan + original nets must go to zero, and with the inverted sign it did not. My own invariant-3 test had initially matched Kimi's wrong sign — the plan test is what caught it.
2. **Kimi's NetInputExpense had no amountPaise, but computeNets used e.amountPaise.** That was a compile error in the draft. Fixed by deriving amount from sum(splits) (invariant 1).
3. **Kimi's planSettlements test was wrong.** It applied the plan to zero opening nets and expected zero. The plan settles the ORIGINAL nets, so it must be applied on top of those nets. Fixed.
4. **Kimi's invariant-4 test was vacuous** (computed nets twice, expected equal). Replaced with a test that actually fails on a duplicate.
5. **Category type error** in expenses.ts (`string` not assignable to the Category union). Fixed with a cast after enum validation.

## What is NOT in this patch (still to do)
- Statement renderer (Week 3) — closeout.statementUrl is still null.
- Recurring scheduler — recurring flag is stored, no scheduled function posts it yet.
- demo.ts sandbox seed/reset, operator aggregate writer.
- Emulator integration tests — money.test.ts is real now, but the emulator suite is still a skeleton. Do not merge until it is real: at minimum client cannot write expenses, non-member cannot read, double-tap propose creates exactly one settlement, closeout consent cannot be fabricated, auto-confirm cannot be triggered.
- The `tx.get()` fix (B1) and the transaction read limit (500 docs) must be verified in the emulator — I have not run this code against Firebase here.

## How to use this
This is a patch set, not a deployed app. The real Cluster code is still not in GitHub (README only). To apply: copy these files into the real Firebase project (firestore.rules + functions/), run `firebase emulators:exec --only firestore -- jest`, fix whatever the emulator finds, then deploy. Do not deploy without the emulator suite above.
