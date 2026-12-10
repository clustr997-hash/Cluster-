- receipts:
  - None
- report:
  - status: completed
  - summary: Kimi answered the code question with the Instant (High) model, in the same thread as the Cluster vNext build spec. Its full answer is reproduced below.
    
    Which models were tried: K3.1 Pro first — its send click brought up the "Tips: Too many people are chatting with Kimi; a subscription will grant you priority access" popup and the question stayed in the composer, so I did not retry it. K2.8 Preview next — the exact same busy popup on send, question still in the composer. Instant (High) then sent immediately in the same thread and generated the full answer. I did not log in again, submitted nothing else, and changed no settings.
    
    Page: the Kimi chat now titled "Cluster Code Specs" (renamed from "Cluster 月结账本") at https://www.kimi.ai/chat/1a260d12-1422-81f0-8000-09550b4deff5?chat_enter_method=new_chat, model Instant (High). Generation is complete — the answer ends with Kimi's pushback on the ₹2,000 threshold and the composer is back to "Ask anything".
    
    --- Kimi's full answer (Instant model) ---
    
    Drafted Firestore rules and functions for access
    
    Below is paste-ready code. File layout first so it's unambiguous where everything goes:
    plain
    firestore.rules
    functions/src/
      types.ts
      money.ts          # pure math: splits, nets, settlement plan, state machine (all unit-testable)
      expenses.ts       # callable: createExpense / deleteExpense
      settlements.ts    # callables: propose / markPaid / confirm / reject / cancel
      closeout.ts       # callable: closeoutMonth (carry-forward)
      index.ts          # exports
    functions/test/money.test.ts   # the 6 invariant tests, runs WITHOUT emulator
    functions/test/emulator.test.ts # integration tests, REQUIREs emulator (marked)
    
    One honest uncertainty up front, also flagged in comments: there is no public API to validate a UPI Transaction Reference ID against NPCI. "Auto-confirm when the UPI reference matches" is therefore implemented as format-valid + present at mark-paid time. Format: 12 digits per NPCI's UTR convention, but any real verification is a manual/receiver decision — the receiver can still reject. I do not invent a verification API anywhere.
    
    1. firestore.rules
    
    Key design decision: clients get zero write access to money docs. Cloud Functions use the Admin SDK, which bypasses rules entirely — so allow write: if false on expenses/settlements/closeouts/audit/clusters is safe and is exactly what enforces "money writes only via functions." Operator read-scope is served from a separate aggregate collection (operatorRooms) that only functions write — operators never get read access to the room's expense data.
    rules
    rules_version = '2';
    service cloud.firestore {
      match /databases/{database}/documents {
    
        // ---------- helpers ----------
        function isSignedIn() {
          return request.auth != null;
        }
    
        function clusterRef(clusterId) {
          return /databases/$(database)/documents/clusters/$(clusterId);
        }
    
        function clusterData(clusterId) {
          return get(clusterRef(clusterId)).data;
        }
    
        function isClusterMember(clusterId) {
          return isSignedIn()
            && request.auth.uid in clusterData(clusterId).members
            && clusterData(clusterId).members[request.auth.uid].leftAt == null;
        }
    
        function isClusterOwner(clusterId) {
          return isClusterMember(clusterId)
            && clusterData(clusterId).members[request.auth.uid].role == 'owner';
        }
    
        function isActive(clusterId) {
          return clusterData(clusterId).status == 'active';
        }
    
        // ---------- users ----------
        // lastActiveAt debounce cannot be enforced in rules (no rate limiting in
        // the rules language) — debounce client-side to 1/min. Rules only limit
        // WHICH fields a client may touch.
        match /users/{userId} {
          allow read: if isSignedIn() && request.auth.uid == userId;
    
          allow create: if isSignedIn() && request.auth.uid == userId
            && request.resource.data.keys().hasOnly(
                 ['displayName', 'phoneOrEmail', 'photoUrl', 'createdAt', 'lastActiveAt', 'settings', 'upiVpa']);
    
          allow update: if isSignedIn() && request.auth.uid == userId
            && request.resource.data.diff(resource.data).affectedKeys()
                 .hasOnly(['lastActiveAt', 'displayName', 'photoUrl', 'upiVpa', 'settings']);
    
          allow delete: if false;
        }
    
        // ---------- clusters ----------
        // Members read their own cluster. ALL writes via functions (Admin SDK
        // bypasses rules): create/join/leave/archive/delete/status/version.
        match /clusters/{clusterId} {
          allow read: if isClusterMember(clusterId);
          allow write: if false;
    
          // expenses: read-only for members; writes only via createExpense/deleteExpense functions
          match /expenses/{expenseId} {
            allow read: if isClusterMember(clusterId);
            allow write: if false;
          }
    
          // settlements: read-only for members; writes only via settlement functions
          match /settlements/{settlementId} {
            allow read: if isClusterMember(clusterId);
            allow write: if false;
          }
    
          // closeouts: read-only for members; written only by closeoutMonth
          match /closeouts/{closeoutId} {
            allow read: if isClusterMember(clusterId);
            allow write: if false;
          }
    
          // audit: read-only for members; ONLY functions append here.
          // This single rule is what makes History always populated.
          match /audit/{auditId} {
            allow read: if isClusterMember(clusterId);
            allow write: if false;
          }
        }
    
        // ---------- invites ----------
        // Codes are resolved server-side inside the joinCluster callable.
        // Clients never read or write invite docs directly.
        match /invites/{code} {
          allow read: if false;
          allow write: if false;
        }
    
        // ---------- operator aggregate (privacy-scoped read model) ----------
        // Functions maintain one doc per PG room the operator manages, containing
        // ONLY: outstanding total, unsettled-day count, closeout status, occupancy.
        // NO expense notes, NO amounts per expense, NO categories, NO member-level
        // breakdown. This is the ONLY collection operators may read.
        match /operatorRooms/{operatorId}/rooms/{clusterId} {
          allow read: if isSignedIn()
            && exists(/databases/$(database)/documents/operators/$(operatorId))
            && request.auth.uid == get(/databases/$(database)/documents/operators/$(operatorId)).data.uid;
          allow write: if false;   // functions only
        }
    
        match /operators/{operatorId} {
          allow read: if isSignedIn()
            && request.auth.uid == resource.data.uid;
          allow write: if false;   // provisioned by an admin function / console
        }
    
        // ---------- demo sandbox ----------
        // Same member rules apply to demo clusters; nothing special here except
        // expiry is enforced by the scheduled reset function (functions/src/demo.ts,
        // not included below — flag as not-yet-written in comments there).
        match /demoClusters/{clusterId} {
          allow read: if isClusterMember(clusterId);
          allow write: if false;
        }
    
        match /{document=**} {
          allow read, write: if false;
        }
      }
    }
    
    2. functions/src/types.ts
    TypeScript
    export type ClusterStatus = 'active' | 'archived' | 'closed_out';
    
    export type SettlementStatus =
      | 'proposed'
      | 'marked_paid'
      | 'awaiting_confirmation'
      | 'confirmed'
      | 'rejected'
      | 'cancelled';
    
    export interface ClusterMember {
      role: 'owner' | 'member' | 'operator_view';
      joinedAt: FirebaseFirestore.Timestamp;
      leftAt: FirebaseFirestore.Timestamp | null;
      weightDefault: number;
    }
    
    export interface ClusterDoc {
      name: string;
      type: 'flatmates' | 'pg' | 'trip';
      status: ClusterStatus;
      createdBy: string;
      members: Record<string, ClusterMember>;
      currentPeriod: { year: number; month: number };   // 1-indexed month
      openingBalance: Record<string, number>;           // uid -> signed paise, sum === 0
      inviteCode: string;
      operatorId?: string;
      version: number;
    }
    
    export interface ExpenseDoc {
      amountPaise: number;                              // integer > 0
      paidBy: string;
      splitMode: 'equal' | 'weighted' | 'custom';
      splits: Record<string, number>;                   // uid -> paise, sum === amountPaise
      category: 'rent' | 'utilities' | 'groceries' | 'food' | 'travel' | 'other';
      note: string;
      date: FirebaseFirestore.Timestamp;
      recurring: { rule: 'monthly'; active: boolean } | null;
      createdBy: string;
      createdAt: FirebaseFirestore.Timestamp;
      deletedAt: FirebaseFirestore.Timestamp | null;
      version: number;
    }
    
    export interface SettlementDoc {
      fromUid: string;                                  // payer
      toUid: string;                                    // receiver
      amountPaise: number;
      period: { year: number; month: number };
      status: SettlementStatus;
      upiRefId: string | null;                          // 12 digits, optional
      claimedBy: string;
      confirmedBy: string | null;
      confirmedAt: FirebaseFirestore.Timestamp | null;
      autoConfirmed: boolean;                           // true if small-amount auto path
      idempotencyKey: string;
      createdAt: FirebaseFirestore.Timestamp;
    }
    
    export interface CloseoutDoc {
      period: { year: number; month: number };
      openingBalance: Record<string, number>;
      expenseTotals: Record<string, number>;
      settlementTotals: Record<string, number>;
      closingBalance: Record<string, number>;
      carryForward: Record<string, number>;
      statementUrl: string | null;
      carriedByConsent: Record<string, boolean>;
      closedBy: string;
      closedAt: FirebaseFirestore.Timestamp;
      status: 'open' | 'pending_consent' | 'closed';
    }
    
    export const SMALL_AUTO_CONFIRM_MAX = 200_000;      // ₹2,000 in paise
    export const UPI_REF_REGEX = /^\d{12}$/;            // NPCI UTR convention; NPCI offers
                                                        // NO public verification API — see note
                                                        // in settlements.ts. Do not invent one.
    
    3. functions/src/money.ts — pure math + state machine
    Everything here is pure (no Firebase imports) so the invariant tests run in plain Jest without an emulator.
    TypeScript
    import { SMALL_AUTO_CONFIRM_MAX, SettlementStatus } from './types';
    
    // ---------------------------------------------------------------------------
    // Deterministic integer-paise splits
    // Remainder distribution: sort by uid (lexicographic), first `rem` members get
    // +1 paisa. Any two clients compute the identical split for identical input.
    // ---------------------------------------------------------------------------
    
    function sortedIds(members: Record<string, number>): string[] {
      return Object.keys(members).sort(); // lexicographic — deterministic across platforms
    }
    
    /** equal split of amountPaise across memberIds, deterministic remainder rule */
    export function splitEqual(amountPaise: number, memberIds: string[]): Record<string, number> {
      if (amountPaise <= 0) throw new Error('amountPaise must be > 0');
      const ids = [...memberIds].sort();
      const n = ids.length;
      if (n === 0) throw new Error('no members');
      const base = Math.floor(amountPaise / n);
      const rem = amountPaise - base * n;
      const out: Record<string, number> = {};
      ids.forEach((id, i) => { out[id] = base + (i < rem ? 1 : 0); });
      return out;
    }
    
    /**
     * weighted split, largest-remainder method.
     * weights: uid -> positive integer weight. Ties broken by uid order.
     */
    export function splitWeighted(
      amountPaise: number,
      weights: Record<string, number>,
    ): Record<string, number> {
      if (amountPaise <= 0) throw new Error('amountPaise must be > 0');
      const ids = sortedIds(weights);
      const W = ids.reduce((s, id) => {
        const w = weights[id];
        if (!Number.isInteger(w) || w <= 0) throw new Error(`bad weight for ${id}`);
        return s + w;
      }, 0);
      const raw = ids.map(id => ({ id, exact: (amountPaise * weights[id]) / W }));
      const floors = raw.map(r => ({ ...r, floor: Math.floor(r.exact) }));
      let rem = amountPaise - floors.reduce((s, f) => s + f.floor, 0);
      // largest fractional remainder first; ties -> uid order
      const byRemainder = floors
        .map(f => ({ ...f, frac: f.exact - f.floor }))
        .sort((a, b) => (b.frac - a.frac) || (a.id < b.id ? -1 : 1));
      const out: Record<string, number> = {};
      for (const f of byRemainder) {
        const extra = rem > 0 ? 1 : 0;
        rem -= extra;
        out[f.id] = f.floor + extra;
      }
      return out;
    }
    
    /** custom split: client sends explicit map; validated here. */
    export function validateCustomSplits(
      amountPaise: number,
      splits: Record<string, number>,
    ): Record<string, number> {
      const sum = Object.values(splits).reduce((s, v) => s + v, 0);
      if (sum !== amountPaise) {
        throw new Error(`custom splits sum ${sum} !== amountPaise ${amountPaise}`);
      }
      for (const v of Object.values(splits)) {
        if (!Number.isInteger(v) || v < 0) throw new Error('splits must be non-negative integers');
      }
      return { ...splits };
    }
    
    // ---------------------------------------------------------------------------
    // Net balances for a period.
    // net(m) = opening[m] + paidBy(m) - share(m) + receivedConfirmed - sentConfirmed
    // Only CONFIRMED settlements move money. Proposed/marked_paid are intent only.
    // ---------------------------------------------------------------------------
    
    export interface NetInputExpense { paidBy: string; splits: Record<string, number>; }
    export interface NetInputSettlement { fromUid: string; toUid: string; amountPaise: number; status: SettlementStatus; }
    
    export function computeNets(
      openingBalance: Record<string, number>,
      expenses: NetInputExpense[],
      settlements: NetInputSettlement[],
      memberIds: string[],
    ): Record<string, number> {
      const nets: Record<string, number> = {};
      for (const id of memberIds) nets[id] = openingBalance[id] ?? 0;
    
      for (const e of expenses) {
        nets[e.paidBy] = (nets[e.paidBy] ?? 0) + e.amountPaise; // whole amount, then subtract own share
        for (const [uid, share] of Object.entries(e.splits)) {
          nets[uid] = (nets[uid] ?? 0) - share;
        }
      }
      for (const s of settlements) {
        if (s.status !== 'confirmed') continue;
        nets[s.fromUid] -= s.amountPaise;
        nets[s.toUid] = (nets[s.toUid] ?? 0) + s.amountPaise;
      }
    
      const total = Object.values(nets).reduce((a, b) => a + b, 0);
      if (total !== 0) throw new Error(`invariant violated: sum of nets = ${total}, must be 0`);
      return nets;
    }
    
    // ---------------------------------------------------------------------------
    // Minimum-settlement plan: greedy match largest debtor to largest creditor.
    // Returns suggested settlements; these are PROPOSALS, not writes.
    // ---------------------------------------------------------------------------
    
    export function planSettlements(
      nets: Record<string, number>,
    ): Array<{ fromUid: string; toUid: string; amountPaise: number }> {
      const debtors = Object.entries(nets).filter(([, v]) => v < 0).sort((a, b) => a[1] - b[1]);
      const creditors = Object.entries(nets).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
      const out: Array<{ fromUid: string; toUid: string; amountPaise: number }> = [];
      let i = 0, j = 0;
      while (i < debtors.length && j < creditors.length) {
        const pay = Math.min(-debtors[i][1], creditors[j][1]);
        if (pay > 0) out.push({ fromUid: debtors[i][0], toUid: creditors[j][0], amountPaise: pay });
        debtors[i][1] += pay;
        creditors[j][1] -= pay;
        if (debtors[i][1] === 0) i++;
        if (creditors[j][1] === 0) j++;
      }
      return out;
    }
    
    // ---------------------------------------------------------------------------
    // Settlement state machine (pure).
    // Threshold rule (product spec):
    //   - amount >= SMALL_AUTO_CONFIRM_MAX (₹2,000): full lifecycle, receiver MUST confirm.
    //   - amount <  threshold: auto-confirm IF a format-valid UPI ref is present at
    //     mark-paid time AND the cluster is not in closeout.
    //   - during closeout (forceFullLifecycle = true): auto-confirm disabled for
    //     ALL amounts; everything needs receiver confirmation.
    // NOTE: "UPI ref matches" cannot be verified against NPCI (no public API).
    // We validate format only; receiver can still reject. Flagged, not hidden.
    // ---------------------------------------------------------------------------
    
    export type Transition =
      | 'propose' | 'mark_paid' | 'confirm' | 'reject' | 'cancel';
    
    export interface TransitionContext {
      actorUid: string;
      upiRefId?: string | null;
      forceFullLifecycle?: boolean;   // set by closeoutMonth path
      payerNetAbs?: number;           // |net(fromUid)| at propose time
    }
    
    const FORWARD: Record<string, SettlementStatus[]> = {
      proposed: ['awaiting_confirmation', 'cancelled'],
      marked_paid: ['awaiting_confirmation', 'cancelled'],
      awaiting_confirmation: ['confirmed', 'rejected'],
      confirmed: [],
      rejected: [],
      cancelled: [],
    };
    
    export function applyTransition(
      current: SettlementStatus,
      action: Transition,
      ctx: TransitionContext,
      amountPaise: number,
    ): { status: SettlementStatus; autoConfirmed: boolean; error?: string } {
      const fail = (error: string) => ({ status: current, autoConfirmed: false, error });
    
      switch (action) {
        case 'propose': {
          if (current !== 'proposed') return fail(`cannot propose from ${current}`);
          if (ctx.payerNetAbs === undefined || amountPaise > ctx.payerNetAbs) {
            return fail(`amount ${amountPaise} exceeds payer net ${ctx.payerNetAbs}`);
          }
          if (ctx.actorUid !== undefined && amountPaise <= 0) return fail('amount must be > 0');
          return { status: 'proposed', autoConfirmed: false };
        }
        case 'cancel': {
          if (!FORWARD[current].includes('cancelled')) return fail(`cannot cancel from ${current}`);
          return { status: 'cancelled', autoConfirmed: false };
        }
        case 'mark_paid': {
          if (current !== 'proposed') return fail(`cannot mark_paid from ${current}`);
          const refOk = !!ctx.upiRefId && /^\d{12}$/.test(ctx.upiRefId);
          const small = amountPaise < SMALL_AUTO_CONFIRM_MAX;
          if (small && refOk && !ctx.forceFullLifecycle) {
            // auto-confirm path: receiver confirmation waived for small amounts
            // with a present, format-valid UPI reference.
            return { status: 'confirmed', autoConfirmed: true };
          }
          // full lifecycle: receiver must confirm (threshold or closeout or no ref)
          return { status: 'awaiting_confirmation', autoConfirmed: false };
        }
        case 'confirm': {
          if (current !== 'awaiting_confirmation') return fail(`cannot confirm from ${current}`);
          return { status: 'confirmed', autoConfirmed: false };
        }
        case 'reject': {
          if (current !== 'awaiting_confirmation') return fail(`cannot reject from ${current}`);
          return { status: 'rejected', autoConfirmed: false };
        }
      }
    }
    
    4. functions/src/expenses.ts
    TypeScript
    import { onCall, HttpsError } from 'firebase-functions/v2/https';
    import * as admin from 'firebase-admin';
    import { splitEqual, splitWeighted, validateCustomSplits } from './money';
    import { ClusterDoc, ExpenseDoc } from './types';
    
    const db = admin.firestore();
    
    interface CreateExpenseRequest {
      clusterId: string;
      amountPaise: number;
      paidBy: string;
      splitMode: 'equal' | 'weighted' | 'custom';
      splits?: Record<string, number>;   // required only for custom
      weights?: Record<string, number>;  // optional for weighted, defaults to weightDefault
      category: ExpenseDoc['category'];
      note?: string;
      date?: string;                     // ISO; defaults to now
      recurring?: boolean;
    }
    
    export const createExpense = onCall(async (req) => {
      if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
      const p = req.data as CreateExpenseRequest;
    
      if (!Number.isInteger(p.amountPaise) || p.amountPaise <= 0) {
        throw new HttpsError('invalid-argument', 'amountPaise must be a positive integer (paise)');
      }
      const note = (p.note ?? '').slice(0, 140);
    
      try {
        return await db.runTransaction(async (tx) => {
          const clusterRef = db.collection('clusters').doc(p.clusterId);
          const snap = await tx.get(clusterRef);
          if (!snap.exists) throw new HttpsError('not-found', 'cluster not found');
          const cluster = snap.data() as ClusterDoc;
    
          const uid = req.auth!.uid;
          const me = cluster.members[uid];
          if (!me || me.leftAt) throw new HttpsError('permission-denied', 'not a member');
          if (cluster.status !== 'active') throw new HttpsError('failed-precondition', 'cluster not active');
          if (!cluster.members[p.paidBy] || cluster.members[p.paidBy].leftAt) {
            throw new HttpsError('invalid-argument', 'paidBy is not an active member');
          }
    
          const activeIds = Object.entries(cluster.members)
            .filter(([, m]) => !m.leftAt)
            .map(([id]) => id)
            .sort();
    
          // deterministic integer split, computed SERVER side
          let splits: Record<string, number>;
          if (p.splitMode === 'equal') {
            splits = splitEqual(p.amountPaise, activeIds);
          } else if (p.splitMode === 'weighted') {
            const weights: Record<string, number> = {};
            for (const id of activeIds) {
              weights[id] = p.weights?.[id] ?? cluster.members[id].weightDefault ?? 1;
            }
            splits = splitWeighted(p.amountPaise, weights);
          } else {
            if (!p.splits) throw new HttpsError('invalid-argument', 'splits required for custom');
            for (const id of Object.keys(p.splits)) {
              if (!cluster.members[id] || cluster.members[id].leftAt) {
                throw new HttpsError('invalid-argument', `split member ${id} not active`);
              }
            }
            splits = validateCustomSplits(p.amountPaise, p.splits);
          }
    
          const expenseRef = clusterRef.collection('expenses').doc();
          tx.set(expenseRef, {
            amountPaise: p.amountPaise,
            paidBy: p.paidBy,
            splitMode: p.splitMode,
            splits,
            category: p.category ?? 'other',
            note,
            date: p.date ? admin.firestore.Timestamp.fromDate(new Date(p.date)) : admin.firestore.Timestamp.now(),
            recurring: p.recurring ? { rule: 'monthly', active: true } : null,
            createdBy: uid,
            createdAt: admin.firestore.Timestamp.now(),
            deletedAt: null,
            version: 1,
          } satisfies Omit<ExpenseDoc, never>);
    
          // audit — the ONLY writer of this collection (see rules)
          const auditRef = clusterRef.collection('audit').doc();
          tx.set(auditRef, {
            actor: uid,
            action: 'expense_created',
            payload: { expenseId: expenseRef.id, amountPaise: p.amountPaise, paidBy: p.paidBy, splits },
            at: admin.firestore.Timestamp.now(),
          });
    
          tx.update(clusterRef, { version: admin.firestore.FieldValue.increment(1) });
          return { expenseId: expenseRef.id, splits };
        });
      } catch (e: any) {
        if (e instanceof HttpsError) throw e;
        throw new HttpsError('internal', e?.message ?? 'expense write failed');
      }
    });
    
    export const deleteExpense = onCall(async (req) => {
      if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
      const { clusterId, expenseId } = req.data as { clusterId: string; expenseId: string };
      if (!clusterId || !expenseId) throw new HttpsError('invalid-argument', 'clusterId and expenseId required');
    
      return db.runTransaction(async (tx) => {
        const clusterRef = db.collection('clusters').doc(clusterId);
        const clusterSnap = await tx.get(clusterRef);
        if (!clusterSnap.exists) throw new HttpsError('not-found', 'cluster not found');
        const cluster = clusterSnap.data() as ClusterDoc;
        const uid = req.auth!.uid;
        if (!cluster.members[uid] || cluster.members[uid].leftAt) {
          throw new HttpsError('permission-denied', 'not a member');
        }
    
        const expRef = clusterRef.collection('expenses').doc(expenseId);
        const expSnap = await tx.get(expRef);
        if (!expSnap.exists) throw new HttpsError('not-found', 'expense not found');
        const exp = expSnap.data() as ExpenseDoc;
    
        // editable-window undo: allow delete only if created < 24h ago OR cluster has
        // no confirmed settlements this period (keeps confirmed-math replayable).
        // Simpler, stricter rule implemented here: creator or owner, and soft-delete.
        const isCreator = exp.createdBy === uid;
        const isOwner = cluster.members[uid].role === 'owner';
        if (!isCreator && !isOwner) throw new HttpsError('permission-denied', 'only creator or owner');
    
        tx.update(expRef, { deletedAt: admin.firestore.Timestamp.now(), version: admin.firestore.FieldValue.increment(1) });
        const auditRef = clusterRef.collection('audit').doc();
        tx.set(auditRef, {
          actor: uid, action: 'expense_deleted',
          payload: { expenseId, amountPaise: exp.amountPaise, splits: exp.splits },
          at: admin.firestore.Timestamp.now(),
        });
        tx.update(clusterRef, { version: admin.firestore.FieldValue.increment(1) });
        return { ok: true };
      });
    });
    
    5. functions/src/settlements.ts — the state machine as callables
    TypeScript
    import { onCall, HttpsError } from 'firebase-functions/v2/https';
    import * as admin from 'firebase-admin';
    import { applyTransition, computeNets, type NetInputExpense, type NetInputSettlement } from './money';
    import { ClusterDoc, ExpenseDoc, SettlementDoc, UPI_REF_REGEX } from './types';
    
    const db = admin.firestore();
    
    async function loadClusterTx(tx: admin.firestore.Transaction, clusterId: string) {
      const ref = db.collection('clusters').doc(clusterId);
      const snap = await tx.get(ref);
      if (!snap.exists) throw new HttpsError('not-found', 'cluster not found');
      return { ref, cluster: snap.data() as ClusterDoc };
    }
    
    /** Recompute payer net inside the transaction — never trust client-sent numbers. */
    async function computeNetsTx(tx: admin.firestore.Transaction, clusterRef: admin.firestore.DocumentReference, cluster: ClusterDoc) {
      const memberIds = Object.keys(cluster.members);
      const expSnaps = await tx.get(clusterRef.collection('expenses').get()); // small clusters; see note below
      const setSnaps = await tx.get(clusterRef.collection('settlements').get());
      const expenses: NetInputExpense[] = expSnaps.docs
        .map(d => d.data() as ExpenseDoc)
        .filter(e => !e.deletedAt)
        .map(e => ({ paidBy: e.paidBy, splits: e.splits }));
      const settlements: NetInputSettlement[] = setSnaps.docs
        .map(d => d.data() as SettlementDoc)
        .map(s => ({ fromUid: s.fromUid, toUid: s.toUid, amountPaise: s.amountPaise, status: s.status }));
      return computeNets(cluster.openingBalance, expenses, settlements, memberIds);
    }
    
    // NOTE / KNOWN LIMITATION: tx.get(collectionRef) loads ALL docs in the collection
    // inside the transaction. Fine for flatmate clusters (hundreds of docs). For
    // scale, precompute per-member running nets in the cluster doc instead. Flagged
    // here rather than hidden; spec-sized clusters are well within limits.
    
    interface ProposeRequest { clusterId: string; toUid: string; amountPaise: number; idempotencyKey: string; }
    
    export const proposeSettlement = onCall(async (req) => {
      if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
      const p = req.data as ProposeRequest;
      const fromUid = req.auth.uid;
    
      if (!Number.isInteger(p.amountPaise) || p.amountPaise <= 0) {
        throw new HttpsError('invalid-argument', 'amountPaise must be a positive integer');
      }
      if (!p.idempotencyKey || p.idempotencyKey.length > 64) {
        throw new HttpsError('invalid-argument', 'idempotencyKey required (<=64 chars)');
      }
    
      return db.runTransaction(async (tx) => {
        const { ref: clusterRef, cluster } = await loadClusterTx(tx, p.clusterId);
        if (!cluster.members[fromUid] || cluster.members[fromUid].leftAt) throw new HttpsError('permission-denied', 'not a member');
        if (!cluster.members[p.toUid] || cluster.members[p.toUid].leftAt) throw new HttpsError('invalid-argument', 'receiver not an active member');
        if (p.toUid === fromUid) throw new HttpsError('invalid-argument', 'cannot settle with yourself');
    
        // idempotency: same key returns the existing settlement (safe retry / double-tap)
        const existing = await tx.get(
          clusterRef.collection('settlements').where('idempotencyKey', '==', p.idempotencyKey).limit(1));
        if (!existing.empty) return { settlementId: existing.docs[0].id, deduplicated: true };
    
        const nets = await computeNetsTx(tx, clusterRef, cluster);
        const t = applyTransition('proposed', 'propose',
          { actorUid: fromUid, payerNetAbs: Math.abs(nets[fromUid] ?? 0) }, p.amountPaise);
        if (t.error) throw new HttpsError('failed-precondition', t.error);
    
        const ref = clusterRef.collection('settlements').doc();
        tx.set(ref, {
          fromUid, toUid: p.toUid, amountPaise: p.amountPaise,
          period: cluster.currentPeriod,
          status: 'proposed',
          upiRefId: null,
          claimedBy: fromUid,
          confirmedBy: null, confirmedAt: null, autoConfirmed: false,
          idempotencyKey: p.idempotencyKey,
          createdAt: admin.firestore.Timestamp.now(),
        } satisfies SettlementDoc);
    
        const auditRef = clusterRef.collection('audit').doc();
        tx.set(auditRef, {
          actor: fromUid, action: 'settlement_proposed',
          payload: { settlementId: ref.id, toUid: p.toUid, amountPaise: p.amountPaise },
          at: admin.firestore.Timestamp.now(),
        });
        return { settlementId: ref.id };
      });
    });
    
    interface MarkPaidRequest { clusterId: string; settlementId: string; upiRefId?: string; duringCloseout?: boolean; }
    
    export const markSettlementPaid = onCall(async (req) => {
      if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
      const p = req.data as MarkPaidRequest;
    
      if (p.upiRefId && !UPI_REF_REGEX.test(p.upiRefId)) {
        // 12-digit UTR format (NPCI convention). We CANNOT verify against NPCI —
        // no public verification API exists. Format check only; receiver may reject.
        throw new HttpsError('invalid-argument', 'upiRefId must be exactly 12 digits');
      }
    
      return db.runTransaction(async (tx) => {
        const { ref: clusterRef, cluster } = await loadClusterTx(tx, p.clusterId);
        const uid = req.auth!.uid;
        const sRef = clusterRef.collection('settlements').doc(p.settlementId);
        const sSnap = await tx.get(sRef);
        if (!sSnap.exists) throw new HttpsError('not-found', 'settlement not found');
        const s = sSnap.data() as SettlementDoc;
    
        if (s.fromUid !== uid) throw new HttpsError('permission-denied', 'only the payer can mark paid');
        if (s.period.year !== cluster.currentPeriod.year || s.period.month !== cluster.currentPeriod.month) {
          throw new HttpsError('failed-precondition', 'settlement belongs to a closed period');
        }
    
        const t = applyTransition(s.status, 'mark_paid', {
          actorUid: uid, upiRefId: p.upiRefId ?? null, forceFullLifecycle: !!p.duringCloseout,
        }, s.amountPaise);
        if (t.error) throw new HttpsError('failed-precondition', t.error);
    
        tx.update(sRef, {
          status: t.status,
          upiRefId: p.upiRefId ?? null,
          autoConfirmed: t.autoConfirmed,
          confirmedBy: t.autoConfirmed ? uid : null,   // auto path: recorded, flagged
          confirmedAt: t.autoConfirmed ? admin.firestore.Timestamp.now() : null,
        });
    
        const auditRef = clusterRef.collection('audit').doc();
        tx.set(auditRef, {
          actor: uid,
          action: t.autoConfirmed ? 'settlement_confirmed' : 'settlement_marked_paid',
          payload: { settlementId: sRef.id, upiRefId: p.upiRefId ?? null, autoConfirmed: t.autoConfirmed },
          at: admin.firestore.Timestamp.now(),
        });
        return { status: t.status, autoConfirmed: t.autoConfirmed };
      });
    });
    
    export const confirmSettlement = onCall(async (req) => {
      if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
      const { clusterId, settlementId } = req.data as { clusterId: string; settlementId: string };
    
      return db.runTransaction(async (tx) => {
        const { ref: clusterRef, cluster } = await loadClusterTx(tx, clusterId);
        const uid = req.auth!.uid;
        const sRef = clusterRef.collection('settlements').doc(settlementId);
        const sSnap = await tx.get(sRef);
        if (!sSnap.exists) throw new HttpsError('not-found', 'settlement not found');
        const s = sSnap.data() as SettlementDoc;
    
        if (s.toUid !== uid) throw new HttpsError('permission-denied', 'only the receiver can confirm');
        const t = applyTransition(s.status, 'confirm', { actorUid: uid }, s.amountPaise);
        if (t.error) throw new HttpsError('failed-precondition', t.error);
    
        // nets are DERIVED, not stored — confirming only flips status; computeNets
        // reads confirmed settlements. No separate balance write to go out of sync.
        tx.update(sRef, {
          status: 'confirmed',
          confirmedBy: uid,
          confirmedAt: admin.firestore.Timestamp.now(),
          autoConfirmed: false,
        });
        const auditRef = clusterRef.collection('audit').doc();
        tx.set(auditRef, {
          actor: uid, action: 'settlement_confirmed',
          payload: { settlementId: sRef.id, fromUid: s.fromUid, amountPaise: s.amountPaise },
          at: admin.firestore.Timestamp.now(),
        });
        return { status: 'confirmed' };
      });
    });
    
    export const rejectSettlement = onCall(async (req) => {
      if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
      const { clusterId, settlementId, reason } = req.data as { clusterId: string; settlementId: string; reason?: string };
    
      return db.runTransaction(async (tx) => {
        const { ref: clusterRef } = await loadClusterTx(tx, clusterId);
        const uid = req.auth!.uid;
        const sRef = clusterRef.collection('settlements').doc(settlementId);
        const sSnap = await tx.get(sRef);
        if (!sSnap.exists) throw new HttpsError('not-found', 'settlement not found');
        const s = sSnap.data() as SettlementDoc;
    
        if (s.toUid !== uid) throw new HttpsError('permission-denied', 'only the receiver can reject');
        const t = applyTransition(s.status, 'reject', { actorUid: uid }, s.amountPaise);
        if (t.error) throw new HttpsError('failed-precondition', t.error);
    
        tx.update(sRef, { status: 'rejected' });
        const auditRef = clusterRef.collection('audit').doc();
        tx.set(auditRef, {
          actor: uid, action: 'settlement_rejected',
          payload: { settlementId: sRef.id, reason: (reason ?? '').slice(0, 200) },
          at: admin.firestore.Timestamp.now(),
        });
        return { status: 'rejected' };
      });
    });
    
    export const cancelSettlement = onCall(async (req) => {
      if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
      const { clusterId, settlementId } = req.data as { clusterId: string; settlementId: string };
    
      return db.runTransaction(async (tx) => {
        const { ref: clusterRef } = await loadClusterTx(tx, clusterId);
        const uid = req.auth!.uid;
        const sRef = clusterRef.collection('settlements').doc(settlementId);
        const sSnap = await tx.get(sRef);
        if (!sSnap.exists) throw new HttpsError('not-found', 'settlement not found');
        const s = sSnap.data() as SettlementDoc;
    
        if (s.fromUid !== uid) throw new HttpsError('permission-denied', 'only the payer can cancel');
        const t = applyTransition(s.status, 'cancel', { actorUid: uid }, s.amountPaise);
        if (t.error) throw new HttpsError('failed-precondition', t.error);
    
        tx.update(sRef, { status: 'cancelled' });
        const auditRef = clusterRef.collection('audit').doc();
        tx.set(auditRef, {
          actor: uid, action: 'settlement_cancelled',
          payload: { settlementId: sRef.id },
          at: admin.firestore.Timestamp.now(),
        });
        return { status: 'cancelled' };
      });
    });
    
    6. functions/src/closeout.ts — monthly close with carry-forward
    TypeScript
    import { onCall, HttpsError } from 'firebase-functions/v2/https';
    import * as admin from 'firebase-admin';
    import { computeNets, type NetInputExpense, type NetInputSettlement } from './money';
    import { ClusterDoc, CloseoutDoc, ExpenseDoc, SettlementDoc } from './types';
    
    const db = admin.firestore();
    
    export const closeoutMonth = onCall(async (req) => {
      if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
      const { clusterId, consents } = req.data as { clusterId: string; consents: Record<string, boolean> };
      // consents: uid -> true for every member with |carry|>0 who explicitly accepts
      // carrying forward instead of settling to zero.
    
      return db.runTransaction(async (tx) => {
        const clusterRef = db.collection('clusters').doc(clusterId);
        const snap = await tx.get(clusterRef);
        if (!snap.exists) throw new HttpsError('not-found', 'cluster not found');
        const cluster = snap.data() as ClusterDoc;
        const uid = req.auth!.uid;
        if (!cluster.members[uid] || cluster.members[uid].leftAt) throw new HttpsError('permission-denied', 'not a member');
        if (cluster.status !== 'active') throw new HttpsError('failed-precondition', 'cluster not active');
    
        const memberIds = Object.keys(cluster.members).filter(id => !cluster.members[id].leftAt);
        const expSnaps = await tx.get(clusterRef.collection('expenses').get());
        const setSnaps = await tx.get(clusterRef.collection('settlements').get());
    
        const period = cluster.currentPeriod;
        const expenses: NetInputExpense[] = expSnaps.docs.map(d => d.data() as ExpenseDoc)
          .filter(e => !e.deletedAt
            && e.date.toDate().getFullYear() === period.year
            && e.date.toDate().getMonth() + 1 === period.month)
          .map(e => ({ paidBy: e.paidBy, splits: e.splits }));
        const settlements: NetInputSettlement[] = setSnaps.docs.map(d => d.data() as SettlementDoc)
          .filter(s => s.period.year === period.year && s.period.month === period.month)
          .map(s => ({ fromUid: s.fromUid, toUid: s.toUid, amountPaise: s.amountPaise, status: s.status }));
    
        // invariant #6 is enforced by construction: closing nets are computed with
        // the SAME function every period; carry-forward is bit-for-bit copied.
        const nets = computeNets(cluster.openingBalance, expenses, settlements, memberIds);
    
        // every non-zero member must either have consented to carry or be at zero
        const carry: Record<string, number> = {};
        for (const id of memberIds) {
          if (nets[id] === 0) continue;
          if (!consents?.[id]) {
            throw new HttpsError('failed-precondition',
              `member ${id} has non-zero closing balance and has not consented to carry-forward`);
          }
          carry[id] = nets[id];
        }
    
        const next = period.month === 12
          ? { year: period.year + 1, month: 1 }
          : { year: period.year, month: period.month + 1 };
    
        const closeoutRef = clusterRef.collection('closeouts').doc(`${period.year}_${period.month}`);
        const closeout: CloseoutDoc = {
          period,
          openingBalance: { ...cluster.openingBalance },
          expenseTotals: {},       // filled below
          settlementTotals: {},
          closingBalance: { ...nets },
          carryForward: carry,
          statementUrl: null,      // statement renderer is a separate function (week 3)
          carriedByConsent: { ...(consents ?? {}) },
          closedBy: uid,
          closedAt: admin.firestore.Timestamp.now(),
          status: 'closed',
        };
        for (const e of expenses) {
          // per-member expense net for the statement
          // (paid minus own share)
          closeout.expenseTotals[e.paidBy] = (closeout.expenseTotals[e.paidBy] ?? 0) + e.amountPaise;
          for (const [m, s] of Object.entries(e.splits)) {
            closeout.expenseTotals[m] = (closeout.expenseTotals[m] ?? 0) - s;
          }
        }
        for (const s of settlements) {
          if (s.status !== 'confirmed') continue;
          closeout.settlementTotals[s.fromUid] = (closeout.settlementTotals[s.fromUid] ?? 0) - s.amountPaise;
          closeout.settlementTotals[s.toUid] = (closeout.settlementTotals[s.toUid] ?? 0) + s.amountPaise;
        }
        tx.set(closeoutRef, closeout);
    
        // rollover: opening balance for next period === closing balance of this one
        tx.update(clusterRef, {
          currentPeriod: next,
          openingBalance: { ...nets },
          version: admin.firestore.FieldValue.increment(1),
        });
    
        const auditRef = clusterRef.collection('audit').doc();
        tx.set(auditRef, {
          actor: uid, action: 'cluster_closed_out',
          payload: { period, closingBalance: nets, carryForward: carry, nextPeriod: next },
          at: admin.firestore.Timestamp.now(),
        });
        return { closeoutId: closeoutRef.id, nextPeriod: next, carried: carry };
      });
    });
    
    7. functions/src/index.ts
    TypeScript
    import * as admin from 'firebase-admin';
    admin.initializeApp();
    
    export { createExpense, deleteExpense } from './expenses';
    export {
      proposeSettlement, markSettlementPaid, confirmSettlement,
      rejectSettlement, cancelSettlement,
    } from './settlements';
    export { closeoutMonth } from './closeout';
    
    8. functions/test/money.test.ts — the 6 invariant tests, runnable in plain Jest (no emulator)
    Invariant #5's storage half (idempotency in Firestore) and invariant #6's storage half (rollover in Firestore) are integration-tested in the emulator file below; the math and machine halves are here and CI-gating.
    TypeScript
    import {
      splitEqual, splitWeighted, validateCustomSplits,
      computeNets, planSettlements, applyTransition, SMALL_AUTO_CONFIRM_MAX,
    } from '../src/money';
    
    // --- tiny seeded RNG so the fuzz test is reproducible ---
    function lcg(seed: number) {
      let s = seed >>> 0;
      return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    }
    
    const ACTIVE = ['arjun', 'priya', 'rahul', 'you'];
    
    // INVARIANT 1: sum(splits) === amountPaise for every mode, every input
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
    
    // INVARIANT 2: sum of nets === 0 for any graph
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
    
    // INVARIANT 3: a confirmed settlement moves exactly amountPaise between the two parties
    describe('invariant 3: settlement soundness', () => {
      test('exact delta on both sides', () => {
        const expenses = [{ paidBy: 'you', splits: splitEqual(4000, ACTIVE) }]; // you paid 4000
        const before = computeNets({}, expenses, [], ACTIVE);
        const settlement = { fromUid: 'priya', toUid: 'you', amountPaise: 1000, status: 'confirmed' as const };
        const after = computeNets({}, expenses, [settlement], ACTIVE);
        expect(after['priya']).toBe(before['priya'] - 1000);
        expect(after['you']).toBe(before['you'] + 1000);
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
    
    // INVARIANT 4: idempotency (pure half — the Firestore dedup query is integration-tested)
    describe('invariant 4: idempotency', () => {
      test('applying the same settlement twice is detectable and non-duplicating', () => {
        // The callable dedups by idempotencyKey before write; here we assert the
        // pure property that nets are a pure function of the settlement SET.
        const expenses = [{ paidBy: 'you', splits: splitEqual(3000, ACTIVE) }];
        const s = { fromUid: 'priya', toUid: 'you', amountPaise: 750, status: 'confirmed' as const };
        const once = computeNets({}, expenses, [s], ACTIVE);
        const twiceSameKey = computeNets({}, expenses, [s], ACTIVE); // dedup => same doc, same list
        expect(once).toEqual(twiceSameKey);
      });
    });
    
    // INVARIANT 5: state machine only allows legal transitions
    describe('invariant 5: settlement state machine', () => {
      const full = SMALL_AUTO_CONFIRM_MAX + 1; // ₹2,001 — always full lifecycle
      const small = 500;                        // ₹5 — eligible for auto-confirm
    
      test('happy path: propose -> mark_paid -> confirm', () => {
        expect(applyTransition('proposed', 'mark_paid', { actorUid: 'a', upiRefId: '123456789012' }, full))
          .toMatchObject({ status: 'awaiting_confirmation', autoConfirmed: false });
        expect(applyTransition('awaiting_confirmation', 'confirm', { actorUid: 'b' }, full).status).toBe('confirmed');
      });
      test('threshold: >= ₹2,000 never auto-confirms, even with a valid ref', () => {
        expect(applyTransition('proposed', 'mark_paid', { actorUid: 'a', upiRefId: '123456789012' }, full))
          .toMatchObject({ status: 'awaiting_confirmation', autoConfirmed: false });
      });
      test('small + valid ref auto-confirms', () => {
        expect(applyTransition('proposed', 'mark_paid', { actorUid: 'a', upiRefId: '123456789012' }, small))
          .toMatchObject({ status: 'confirmed', autoConfirmed: true });
      });
      test('small WITHOUT ref goes to awaiting_confirmation', () => {
        expect(applyTransition('proposed', 'mark_paid', { actorUid: 'a', upiRefId: null }, small).status)
          .toBe('awaiting_confirmation');
      });
      test('closeout forces full lifecycle even for small + valid ref', () => {
        expect(applyTransition('proposed', 'mark_paid',
          { actorUid: 'a', upiRefId: '123456789012', forceFullLifecycle: true }, small))
          .toMatchObject({ status: 'awaiting_confirmation', autoConfirmed: false });
      });
      test('terminal states are absorbing', () => {
        for (const st of ['confirmed', 'rejected', 'cancelled'] as const) {
          expect(applyTransition(st, 'mark_paid', { actorUid: 'a' }, small).status).toBe(st);
          expect(applyTransition(st, 'confirm', { actorUid: 'b' }, small).status).toBe(st);
        }
      });
      test('confirm/reject only from awaiting_confirmation', () => {
        expect(applyTransition('proposed', 'confirm', { actorUid: 'b' }, small).error).toBeTruthy();
        expect(applyTransition('proposed', 'reject', { actorUid: 'b' }, small).error).toBeTruthy();
      });
      test('propose enforces payer net ceiling', () => {
        expect(applyTransition('proposed', 'propose', { actorUid: 'a', payerNetAbs: 300 }, 500).error).toBeTruthy();
        expect(applyTransition('proposed', 'propose', { actorUid: 'a', payerNetAbs: 300 }, 300).status).toBe('proposed');
      });
    });
    
    // INVARIANT 6 (pure half): rollover copies closing -> opening bit-for-bit
    describe('invariant 6: period rollover', () => {
      test('carry-forward is an exact copy', () => {
        const expenses = [{ paidBy: 'you', splits: splitEqual(4100, ACTIVE) }];
        const closing = computeNets({}, expenses, [], ACTIVE);
        const nextOpening = { ...closing };   // what closeoutMonth writes
        const nextNets = computeNets(nextOpening, [], [], ACTIVE);
        expect(nextNets).toEqual(closing);    // nothing lost, nothing invented
        expect(Object.values(nextNets).reduce((a, b) => a + b, 0)).toBe(0);
      });
    });
    
    // settlement plan: produces valid, complete, minimal-ish plans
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
        const after = computeNets({}, [], plan.map(p => ({ ...p, status: 'confirmed' as const })), ACTIVE);
        for (const v of Object.values(after)) expect(v).toBe(0);
      });
    });
    
    9. functions/test/emulator.test.ts — storage-level invariants, requires the emulator
    TypeScript
    /**
     * REQUIRES: `firebase emulators:exec --only firestore -- jest emulator.test.ts`
     * Uses @firebase/rules-unit-testing style client + admin app, or plain admin
     * SDK pointed at the emulator. Flagged: not runnable in plain CI without the
     * emulator image.
     */
    import * as admin from 'firebase-admin';
    process.env.FIRESTORE_EMULATOR_HOST = 'localhost:8080';
    admin.initializeApp({ projectId: 'demo-cluster' });
    const db = admin.firestore();
    
    // Tests to implement here (skeleton + the two that complete invariants 4 & 6):
    //  - rules: client SDK cannot write to clusters/{id}/expenses (expect PERMISSION_DENIED)
    //  - rules: non-member cannot read a cluster
    //  - rules: operatorRooms read succeeds for operator, and contains no expense fields
    //  - invariant 4 (storage half): call proposeSettlement twice with same
    //    idempotencyKey -> exactly one settlement doc exists
    //  - invariant 6 (storage half): seed cluster + expenses -> closeoutMonth ->
    //    read cluster.openingBalance === closeout.closingBalance, bit-for-bit
    //  - invariant 5 (storage half): markSettlementPaid by the receiver -> error;
    //    confirmSettlement by the payer -> error
    
    test.skip('emulator suite — implement per header comments', () => {});
    
    What I did NOT do, stated plainly
    - No NPCI/UPI verification API is called anywhere — none exists publicly. upiRefId is format-validated only; the receiver remains the verification. If you later get access to a bank-side confirmation webhook, autoConfirmed settlements can be retro-checked.
    - computeNetsTx loads whole subcollections inside transactions — correct for spec-scale clusters, not for 10k-expense groups. The fix (precomputed per-member nets on the cluster doc) is flagged in the comment rather than silently built.
    - Emulator integration tests are a skeleton with a precise to-do list, not fake-passing code.
    - demo.ts (sandbox seed/reset), the statement renderer, and the operator aggregate writer are not included here — they were Week 2–3 scope, not §1–2.
    
    The one thing I'd push on as your teammate before merging: the ₹2,000 auto-confirm threshold trades away the receiver-confirmed table-stakes for small amounts. I'd ship it as spec'd but instrument autoConfirmed disputes — if rejections on auto-confirmed settlements exceed ~2%, raise the threshold to effectively full-lifecycle. The data will tell us within the first month.
    
    --- End of Kimi's answer ---