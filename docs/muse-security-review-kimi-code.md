# My own security review — Kimi's Firestore rules + settlement state machine
Date: 2026-12-10
Reviewer: Muse (my own work — other AIs are backup/perspective only, per Vishwesh)
Code reviewed: workspace/goals/credon-ai-and-cluster-product-development/files/kimi-firestore-rules-state-machine.md
Kimi chat: https://www.kimi.ai/chat/1a260d12-1422-81f0-8000-09550b4deff5?chat_enter_method=new_chat
Claude review was also requested as backup, in progress separately. This review is mine, not Claude's.

Verdict: **Do not merge as-is. 4 High holes, 5 Medium, plus 1 likely runtime bug and several missing pieces. The core design — zero client write to money docs, server-side integer-paise math, derived nets — is right. The holes are in who can claim what, and what the server trusts the client to say.**

## High — fix before any real money

### H1. Auto-confirm lets the payer mark their own payment as settled, with a fake 12-digit number
Severity: High — this is the settlement loop itself.
Attack: Priya owes ₹1,999. She proposes a settlement, then calls markSettlementPaid with upiRefId "123456789012" (any 12 digits pass, including 000000000000). Amount < ₹2,000, ref format-valid, not closeout → status becomes `confirmed`, `autoConfirmed: true`, `confirmedBy: <payer's uid>`. The ledger now says she paid. The receiver never confirmed anything. There is no NPCI verification API, so "format-valid" is not "paid".
Worse: the same ref can be reused for many settlements — no uniqueness check, no replay protection.
Also: `confirmedBy` is set to the payer on the auto path. Downstream, a reader seeing confirmedBy will think the receiver confirmed.
Fix (my decision): remove auto-confirm as a settlement. Replace with "unverified" — small amounts go to `awaiting_confirmation` like everything else, but the receiver gets a one-tap Confirm and a 48-hour dispute window. If you must keep an auto path, make it: auto-confirm only after 48h with no dispute AND the UTR has not been used before AND the receiver was notified. Do not ship the current auto-confirm.
Patched sketch:
```ts
// mark_paid: NEVER auto-confirm on format alone
return { status: 'awaiting_confirmation', autoConfirmed: false };
// receiver confirms, or 48h no-dispute job confirms with flag autoConfirmedAfterNoDispute: true
// and a separate UTR uniqueness check:
const refUsed = await tx.get(clusterRef.collection('settlements').where('upiRefId','==',ref).limit(1));
if (!refUsed.empty) throw new HttpsError('already-exists','UTR already used');
```

### H2. Closeout consent is fabricated by the caller
Severity: High.
Attack: any active member calls closeoutMonth with `consents: {rahul: true, priya: true, you: true}` — the map is supplied by the caller, not by Rahul or Priya. The server checks `if (!consents?.[id]) throw`, but the caller invented the map. One member can close the month, carry everyone's balances forward, and freeze the period, without anyone agreeing.
Fix: consent must be a per-member write, by that member, stored in a subcollection, read server-side.
```ts
// new callable: consentCarryForward({clusterId}) — caller = the member, writes
// clusters/{id}/closeoutConsents/{period}_{uid} = {uid, consented: true, at}
// closeoutMonth: NO consents param. Inside tx, read closeoutConsents for this period,
// require a doc for every non-zero member. Never trust a caller-supplied map.
```

### H3. `duringCloseout` is client-supplied, so the closeout protection can be bypassed
Severity: High.
Attack: during closeout, a payer calls markSettlementPaid with `duringCloseout: false` (or omits it). `forceFullLifecycle` is set from that flag, so auto-confirm is re-enabled exactly when it must be disabled.
Fix: derive it server-side. Never accept it from the client.
```ts
// in markSettlementPaid, delete duringCloseout from the request type.
// const inCloseout = cluster.status === 'closed_out' || closeoutInProgress(cluster);
// applyTransition(..., { forceFullLifecycle: inCloseout })
```

### H4. Idempotency dedup is racy, and the key is not scoped to the payer
Severity: High.
Attack 1 (race): two parallel proposeSettlement calls with the same idempotencyKey both run the query inside a transaction, both see empty, both write a new doc with different IDs. Firestore transactions do not lock a query result the way a deterministic doc ID would. Double-tap = two settlements.
Attack 2 (scope): the key is queried per-cluster, not per-payer. Rahul can reuse Priya's key and get Priya's settlement returned as `deduplicated: true`.
Fix: make the settlement doc ID deterministic from payer + key, and use tx.create (fails if exists).
```ts
const docId = `${fromUid}_${p.idempotencyKey}`; // or a hash
const ref = clusterRef.collection('settlements').doc(docId);
// tx.create(ref, {...}) — second concurrent call fails, retry reads the existing doc
// do NOT query-then-write for dedup.
```

### H5. Any member can create an expense saying someone else paid
Severity: High.
Attack: Rahul creates an expense amountPaise 100000, paidBy "priya", split equal. The ledger now says Priya paid ₹1,000 and everyone owes her, when Priya paid nothing. createExpense checks paidBy is an active member, but never checks paidBy == caller, and there is no approval flow for the alleged payer.
Fix (my decision): default paidBy must equal caller. If paidBy != caller, require the alleged payer to confirm the expense (a pending_expense state), or restrict paid-by-others to the treasurer/owner role only, with an audit entry naming both.
```ts
if (p.paidBy !== uid && cluster.members[uid].role !== 'owner') {
  throw new HttpsError('permission-denied', 'you can only record expenses you paid');
}
```

## Medium

### M1. proposeSettlement allows a creditor to "settle" money they do not owe
Attack: Priya's net is +₹1,000 (she is owed). She proposes to pay ₹1,000 to Rahul. applyTransition checks amount <= |payer net|, not net < 0. The transfer is allowed, nets still sum to zero, but it is not a settlement — it is a gift / money movement between a creditor and anyone.
Fix: require nets[fromUid] < 0 and amountPaise <= -nets[fromUid], and require nets[toUid] > 0.
```ts
if (nets[fromUid] >= 0) throw ...;
if (nets[toUid] <= 0) throw ...;
```

### M2. Any member can close out the month, not just the treasurer/owner
Attack: a non-treasurer member calls closeoutMonth early, freezing the period for everyone.
Fix: require cluster.members[uid].role === 'owner' (treasurer) in closeoutMonth.

### M3. Settlements can be proposed in archived / closed_out clusters
proposeSettlement never checks cluster.status. createExpense and closeoutMonth do. Add the same check to propose/confirm/reject/cancel, and add a period check to confirm/reject (a settlement from a closed period must not become confirmed after closeout, or it will diverge from the closeout snapshot while still affecting next-period nets via computeNetsTx).

### M4. deleteExpense can rewrite a closed period
deleteExpense has no cluster-status check, no period check, and no confirmed-settlement guard — despite the comment saying "allow delete only if created <24h OR no confirmed settlements". The code implements creator-or-owner only. Deleting an expense after a settlement on it was confirmed changes nets retroactively and breaks the closeout snapshot.
Fix: implement the comment — deny delete if the expense's period is closed, or if any confirmed settlement exists in that period, or if created >24h ago and caller is not owner. And soft-delete must be audited with the period.

### M5. operator_view role can read the full cluster
Types define role 'operator_view', but rules never check role. isClusterMember only checks leftAt. If an operator is ever put in a cluster's members map, they get full read of expenses, notes, categories — defeating the whole operatorRooms privacy design.
Fix: in rules, add `&& clusterData(clusterId).members[request.auth.uid].role != 'operator_view'` to isClusterMember, or never put operators in members at all. Prefer both: rules exclude operator_view, and functions never add an operator to members.

## Likely runtime bug — verify before merging

### B1. `tx.get(collection.get())` is the wrong Admin SDK call
In settlements.ts computeNetsTx and in closeout.ts:
```ts
const expSnaps = await tx.get(clusterRef.collection('expenses').get());
```
`collection(...).get()` returns a Promise<QuerySnapshot>. `tx.get()` expects a DocumentReference or a Query, not a Promise. This looks like it will throw or return the wrong thing at runtime. It should be:
```ts
const expSnaps = await tx.get(clusterRef.collection('expenses'));
```
I have not run this code (no Firebase project / emulator here), so I am flagging it as "appears incorrect, must be tested in the emulator before merge", not as proven. If the emulator test passes with the current form, disregard this — but do not merge without that test.

## Other gaps I found

- **demoClusters rules are broken.** isClusterMember() reads `/clusters/{id}`, not `/demoClusters/{id}`. So a demo member cannot read a demo cluster (no real cluster with that ID), and a real-cluster member with the same ID could read a demo cluster. Demo subcollections have no rules at all, so they fall to catch-all deny. Fix: a separate isDemoMember helper, or put demo clusters in the same clusters collection with a flag.
- **lastActiveAt is still writable by the client, with no rate limit.** Rules allow any signed-in user to update lastActiveAt to any value, as often as they like. That is exactly how the 607 "Member came online" spam happened. My decision: delete lastActiveAt from the user doc entirely. Presence does not belong in a financial app.
- **No createCluster / join / leave / archive / delete functions at all.** Rules say write:false on clusters, so as delivered this code cannot create a cluster, cannot set openingBalance, cannot archive or delete one. The top bug (no delete/archive, dead Exit) has no code yet. Opening balance import also has no code and no sum==0 validation anywhere. Do not call this "complete" until those callables exist.
- **Category is not validated.** createExpense does `category: p.category ?? 'other'` — any string is stored. Validate against the allowed list.
- **No upper bound / rate limit on expenses.** A member can spam expenses and fill the collection. Add a per-user per-day cap in the function (e.g. 50/day) and a max amount (e.g. ₹1,00,000) unless owner.
- **Backdated expenses.** `date` is client-supplied with no validation. A backdated expense into a closed period is excluded from that period's closeout (date filter) but included in computeNetsTx (no date filter) — the two nets diverge. Fix: reject dates outside the current period, or reject dates more than 7 days in the past without owner approval.
- **computeNetsTx scale ceiling.** Loading all expenses + settlements inside a transaction will hit Firestore's 500-read transaction limit on a busy cluster. Flagged by Kimi, still true. The fix is precomputed per-member running nets on the cluster doc. Acceptable for the pilot (flatmate clusters, hundreds of docs), not for scale.
- **Invariant 4 test is vacuous.** money.test.ts computes nets twice with the same settlement list and expects equality — that proves nothing about dedup. The real dedup test is the emulator test, which is a skeleton. Do not mark invariant 4 as passing until the emulator test exists.
- **'marked_paid' status is unreachable.** applyTransition mark_paid goes straight to awaiting_confirmation or confirmed, never to marked_paid. Either remove the status or make mark_paid land there and confirm from there. Dead states confuse the next developer.
- **Recurring templates do nothing.** createExpense accepts recurring:true and stores it, but no scheduled function ever posts the next month's bill. Do not ship the UI toggle until the scheduler exists.

## What is actually safe — one line each
- Client cannot write money docs directly: rules write:false + Admin SDK bypass is the right design.
- Payer cannot confirm, receiver cannot mark paid: those checks are present and correct in confirm/reject/markPaid.
- Nets are derived, not stored: confirming only flips status, so there is no separate balance write to go out of sync.
- Custom splits are server-validated: sum must equal amount, non-negative ints.
- Idempotency key length is validated, and the dedup query exists — it is just racy (H4), not absent.
- Operator aggregate contains no expense fields by design — the design is right, the role check (M5) is the hole.

## My decision on next steps
1. Kimi (or I) patches H1–H5, M1–M5, and B1, with the emulator test for B1 and for H4.
2. Do not merge until the emulator suite is real, not a skeleton — at minimum: client cannot write expenses, non-member cannot read, idempotency double-tap creates exactly one settlement, closeout consent cannot be fabricated.
3. Then write the missing callables: createCluster (with opening-balance sum==0 validation), join/leave/archive/delete, recurring scheduler, statement renderer. Those are Week 1–2 scope, not this review.
4. Claude's review (running as backup) should be compared against this list — if Claude finds something I missed, add it; if it disagrees on H1, I will keep H1 as High, because a payer self-certifying payment is the settlement loop itself.

## Claude backup review — comparison, 2026-12-10 22:38 IST
Claude chat: https://claude.ai/chat/c05105be-7617-4ce8-8856-d351b6f209e6
Verdict: concur, DO NOT SHIP.
Correct tally per Claude: 4 Critical, 5 High, 3 Medium (my posted header said 3/4/3, which was wrong).

Claude agreed with my H1, H2 (closeout consent), H3 (client-supplied closeout flag — folded into its H4), H4 (idempotency race), H5 (paid-by anyone), M5 (operator_view).

**Claude found one Critical I missed — H2 double-spend / over-proposal:**
computeNets counts only confirmed settlements, so a debtor owing ₹1,000 can propose ₹1,000 each to B, C and D and have all confirm. Patch: reserve outstanding proposed/marked_paid/awaiting amounts, require amount <= |payer net| - outstanding and <= receiver's credit, re-checked at confirm. Reservations must release on reject/cancel. I accept this — add it to the patch list as Critical, before merge.

**Other Claude additions I accept:**
- Closeout race / double-closeout: no existence check for `${year}_${month}` in my reading — I noted a second call could create a spurious closeout, Claude adds: concurrent calls advance the period twice, expenses between load and write fall in neither period, in-flight settlements are bricked after rollover. Patch: transactional closeout, existence + in-flight checks, owner-only. Note: closeoutMonth IS in a transaction in Kimi's code, but the existence/in-flight checks are still missing — the race is about the checks, not the transaction wrapper alone.
- inviteCode is readable by every member in the cluster doc. Move inviteCode out of the cluster doc, rotate it, and make operatorRooms also check cluster.operatorId.
- One genuine UPI ref can be reused across settlements — reject a ref already used in the cluster, reserving it transactionally. Claude's own correction: this is a deterrent, not a control, since a self-reported ref is unverifiable without a payment API — the real control is removing auto-confirm (H1). I agree.
- Amount cap: MAX_EXPENSE_PAISE 10,000,000, enum validation, 0 < weightDefault <= 100, per-user/per-cluster rate limits. App Check is not a defence against an authenticated attacker.
- Rules get() cost: Claude says my cost claim is probably overstated — Firestore evaluates rules once per query, not per returned document — measure in the emulator before redesigning around it. I accept that correction.
- Bind each closeout consent to a hash of the period's nets (reject stale consents); maintain a transactional balances document and reconcile it against recomputed nets.
- The earlier "1 pending, 4 rows of ₹18" UI defect likely comes from counter and list deriving from different sources — consistent with my one-source-of-truth fix.
- DPDP note: operatorRooms aggregates over time still reveal members' payment behaviour to the operator; treat operator sharing as explicit, revocable consent.

**Ship-blockers, in Claude's order (which I adopt):** (1) remove auto-confirm + unique UPI refs, (2) reserve outstanding settlements, (3) per-member consent + transactional closeout, (4) paidBy==caller + atomic idempotency, (5) freeze closed periods + live-cluster guard, (6) operator_view split + inviteCode removal — plus a red emulator test per attack H1–H10 before handling real money.
