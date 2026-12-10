// Cluster vNext — functions/src/closeout.ts — PATCHED
// Patches vs Kimi:
//  - H3: consents param DELETED. Consent is per-member, written by that member
//    via consentToCloseout(), stored in closeoutConsents/{period}_{uid}, and
//    read server-side here. Each consent is bound to a hash of the period's
//    nets — a stale consent for a different month is rejected.
//  - H4: closeout is owner-only, checks the closeout doc does not already
//    exist (tx.create), and rejects if any settlement is in-flight
//    (proposed / awaiting_confirmation) in this period. In-flight settlements
//    would otherwise be bricked after rollover.
//  - B1: tx.get() with a Query, not .get().
//  - netsHash is stored on the closeout doc for audit / statement rendering.

import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { computeNets, hashNets, type NetInputExpense, type NetInputSettlement } from './money';
import { ClusterDoc, CloseoutDoc, ExpenseDoc, SettlementDoc } from './types';

const db = admin.firestore();

// Per-member consent, written by that member only. Bound to the nets hash
// of the period they are consenting to.
export const consentToCloseout = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
  const { clusterId, netsHash } = req.data as { clusterId: string; netsHash: string };
  const uid = req.auth.uid;
  if (!netsHash || typeof netsHash !== 'string') {
    throw new HttpsError('invalid-argument', 'netsHash required');
  }
  return db.runTransaction(async (tx) => {
    const clusterRef = db.collection('clusters').doc(clusterId);
    const snap = await tx.get(clusterRef);
    if (!snap.exists) throw new HttpsError('not-found', 'cluster not found');
    const cluster = snap.data() as ClusterDoc;
    if (!cluster.members[uid] || cluster.members[uid].leftAt) {
      throw new HttpsError('permission-denied', 'not a member');
    }
    if (cluster.status !== 'active') throw new HttpsError('failed-precondition', 'cluster not active');
    const period = cluster.currentPeriod;
    // Verify the hash matches the current nets, so a stale consent cannot
    // be replayed for a different month.
    const memberIds = Object.keys(cluster.members).filter(id => !cluster.members[id].leftAt);
    const expSnaps = await tx.get(clusterRef.collection('expenses'));
    const setSnaps = await tx.get(clusterRef.collection('settlements'));
    const expenses: NetInputExpense[] = expSnaps.docs.map(d => d.data() as ExpenseDoc)
      .filter(e => !e.deletedAt
        && e.date.toDate().getFullYear() === period.year
        && e.date.toDate().getMonth() + 1 === period.month)
      .map(e => ({ paidBy: e.paidBy, splits: e.splits }));
    const settlements: NetInputSettlement[] = setSnaps.docs.map(d => d.data() as SettlementDoc)
      .filter(s => s.period.year === period.year && s.period.month === period.month)
      .map(s => ({ fromUid: s.fromUid, toUid: s.toUid, amountPaise: s.amountPaise, status: s.status }));
    const nets = computeNets(cluster.openingBalance, expenses, settlements, memberIds);
    if (hashNets(nets) !== netsHash) {
      throw new HttpsError('failed-precondition', 'nets changed since consent was shown — re-confirm');
    }
    const consentRef = clusterRef.collection('closeoutConsents').doc(`${period.year}_${period.month}_${uid}`);
    tx.set(consentRef, {
      uid, period, netsHash, consentedAt: admin.firestore.Timestamp.now(),
    });
    return { ok: true, period, netsHash };
  });
});

export const closeoutMonth = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
  const { clusterId } = req.data as { clusterId: string };
  // NOTE: no consents param. Consent is read server-side from closeoutConsents.
  return db.runTransaction(async (tx) => {
    const clusterRef = db.collection('clusters').doc(clusterId);
    const snap = await tx.get(clusterRef);
    if (!snap.exists) throw new HttpsError('not-found', 'cluster not found');
    const cluster = snap.data() as ClusterDoc;
    const uid = req.auth!.uid;
    if (!cluster.members[uid] || cluster.members[uid].leftAt) {
      throw new HttpsError('permission-denied', 'not a member');
    }
    if (cluster.status !== 'active') throw new HttpsError('failed-precondition', 'cluster not active');
    // Owner (treasurer) only.
    if (cluster.members[uid].role !== 'owner') {
      throw new HttpsError('permission-denied', 'only the treasurer can close out the month');
    }
    const memberIds = Object.keys(cluster.members).filter(id => !cluster.members[id].leftAt);
    const period = cluster.currentPeriod;
    const closeoutRef = clusterRef.collection('closeouts').doc(`${period.year}_${period.month}`);
    const closeoutSnap = await tx.get(closeoutRef);
    if (closeoutSnap.exists) {
      throw new HttpsError('already-exists', 'this period is already closed');
    }
    const expSnaps = await tx.get(clusterRef.collection('expenses'));
    const setSnaps = await tx.get(clusterRef.collection('settlements'));
    const expenses: NetInputExpense[] = expSnaps.docs.map(d => d.data() as ExpenseDoc)
      .filter(e => !e.deletedAt
        && e.date.toDate().getFullYear() === period.year
        && e.date.toDate().getMonth() + 1 === period.month)
      .map(e => ({ paidBy: e.paidBy, splits: e.splits }));
    const settlements: NetInputSettlement[] = setSnaps.docs.map(d => d.data() as SettlementDoc)
      .filter(s => s.period.year === period.year && s.period.month === period.month)
      .map(s => ({ fromUid: s.fromUid, toUid: s.toUid, amountPaise: s.amountPaise, status: s.status }));
    // H4: no in-flight settlements. They would be bricked after rollover.
    const inFlight = settlements.filter(s => s.status === 'proposed' || s.status === 'awaiting_confirmation');
    if (inFlight.length > 0) {
      throw new HttpsError('failed-precondition', `${inFlight.length} settlement(s) still in flight — resolve them first`);
    }
    const nets = computeNets(cluster.openingBalance, expenses, settlements, memberIds);
    const netsHash = hashNets(nets);
    // H3: every non-zero member must have a stored consent bound to this hash.
    const carry: Record<string, number> = {};
    const carriedByConsent: Record<string, boolean> = {};
    for (const id of memberIds) {
      if (nets[id] === 0) continue;
      const consentSnap = await tx.get(
        clusterRef.collection('closeoutConsents').doc(`${period.year}_${period.month}_${id}`),
      );
      if (!consentSnap.exists || consentSnap.data()!.netsHash !== netsHash) {
        throw new HttpsError('failed-precondition', `member ${id} has not consented to carry-forward for these exact balances`);
      }
      carry[id] = nets[id];
      carriedByConsent[id] = true;
    }
    const next = period.month === 12
      ? { year: period.year + 1, month: 1 }
      : { year: period.year, month: period.month + 1 };
    const closeout: CloseoutDoc = {
      period,
      openingBalance: { ...cluster.openingBalance },
      expenseTotals: {},
      settlementTotals: {},
      closingBalance: { ...nets },
      carryForward: carry,
      statementUrl: null, // statement renderer is Week 3, separate function
      carriedByConsent,
      closedBy: uid,
      closedAt: admin.firestore.Timestamp.now(),
      status: 'closed',
      netsHash,
    };
    for (const e of expenses) {
      // amount === sum(splits) by invariant 1 (see money.ts note).
      const amt = Object.values(e.splits).reduce((a, b) => a + b, 0);
      closeout.expenseTotals[e.paidBy] = (closeout.expenseTotals[e.paidBy] ?? 0) + amt;
      for (const [m, s] of Object.entries(e.splits)) {
        closeout.expenseTotals[m] = (closeout.expenseTotals[m] ?? 0) - s;
      }
    }
    for (const s of settlements) {
      if (s.status !== 'confirmed') continue;
      // Same sign as computeNets: payer's net increases, receiver's decreases.
      closeout.settlementTotals[s.fromUid] = (closeout.settlementTotals[s.fromUid] ?? 0) + s.amountPaise;
      closeout.settlementTotals[s.toUid] = (closeout.settlementTotals[s.toUid] ?? 0) - s.amountPaise;
    }
    tx.create(closeoutRef, closeout);
    tx.update(clusterRef, {
      currentPeriod: next,
      openingBalance: { ...nets },
      version: admin.firestore.FieldValue.increment(1),
    });
    tx.set(clusterRef.collection('audit').doc(), {
      actor: uid, action: 'cluster_closed_out',
      payload: { period, closingBalance: nets, carryForward: carry, nextPeriod: next, netsHash },
      at: admin.firestore.Timestamp.now(),
    });
    return { closeoutId: closeoutRef.id, nextPeriod: next, carried: carry, netsHash };
  });
});
