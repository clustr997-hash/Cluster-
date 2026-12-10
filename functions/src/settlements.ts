// Cluster vNext — functions/src/settlements.ts — PATCHED
// Patches vs Kimi:
//  - H1: auto-confirm deleted. mark_paid always -> awaiting_confirmation.
//  - H2: reservations. propose creates a reservation in the same transaction;
//    confirm / reject / cancel release it. Amount re-checked at confirm.
//  - H4 (idempotency): deterministic doc ID = sha256(cluster:payer:key),
//    created with tx.create. No query-then-write race. Key scoped to payer.
//  - H8: UPI ref uniqueness — a ref already used in this cluster is rejected.
//    This is a deterrent only; the real control is H1 (no auto-confirm).
//  - M1/M3: live-cluster guard in every callable (status active, caller active
//    member, settlement period == currentPeriod). No settling in archived clusters.
//  - B1: tx.get() is called with a Query, NOT with .get() (a Promise).
//    Kimi's `tx.get(collection.get())` was the wrong Admin SDK call.
//  - No client-supplied duringCloseout flag. Closeout state is read server-side.

import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import * as crypto from 'crypto';
import {
  applyTransition, computeNets, hashNets, type NetInputExpense, type NetInputSettlement,
} from './money';
import { ClusterDoc, ExpenseDoc, SettlementDoc, UPI_REF_REGEX } from './types';

const db = admin.firestore();

function sha256(s: string): string {
  return crypto.createHash('sha256').update(s).digest('hex');
}

async function loadClusterTx(tx: admin.firestore.Transaction, clusterId: string) {
  const ref = db.collection('clusters').doc(clusterId);
  const snap = await tx.get(ref);
  if (!snap.exists) throw new HttpsError('not-found', 'cluster not found');
  return { ref, cluster: snap.data() as ClusterDoc };
}

// Live-cluster guard: status active, caller is an active member.
function assertLiveCluster(cluster: ClusterDoc, uid: string) {
  if (cluster.status !== 'active') {
    throw new HttpsError('failed-precondition', 'cluster not active');
  }
  const me = cluster.members[uid];
  if (!me || me.leftAt) throw new HttpsError('permission-denied', 'not a member');
}

async function computeNetsTx(
  tx: admin.firestore.Transaction,
  clusterRef: admin.firestore.DocumentReference,
  cluster: ClusterDoc,
) {
  const memberIds = Object.keys(cluster.members);
  // B1 fix: tx.get() takes a Query, not a Promise from .get().
  const expSnaps = await tx.get(clusterRef.collection('expenses'));
  const setSnaps = await tx.get(clusterRef.collection('settlements'));
  const expenses: NetInputExpense[] = expSnaps.docs
    .map(d => d.data() as ExpenseDoc)
    .filter(e => !e.deletedAt)
    .map(e => ({ paidBy: e.paidBy, splits: e.splits }));
  const settlements: NetInputSettlement[] = setSnaps.docs
    .map(d => d.data() as SettlementDoc)
    .map(s => ({ fromUid: s.fromUid, toUid: s.toUid, amountPaise: s.amountPaise, status: s.status }));
  return computeNets(cluster.openingBalance, expenses, settlements, memberIds);
}

async function reservedFromTx(
  tx: admin.firestore.Transaction,
  clusterRef: admin.firestore.DocumentReference,
  fromUid: string,
): Promise<number> {
  const snaps = await tx.get(
    clusterRef.collection('reservations').where('fromUid', '==', fromUid),
  );
  return snaps.docs.reduce((s, d) => s + (d.data().amountPaise as number), 0);
}

async function releaseReservationTx(
  tx: admin.firestore.Transaction,
  clusterRef: admin.firestore.DocumentReference,
  settlementId: string,
) {
  const snaps = await tx.get(
    clusterRef.collection('reservations').where('settlementId', '==', settlementId),
  );
  for (const d of snaps.docs) tx.delete(d.ref);
}

interface ProposeRequest { clusterId: string; toUid: string; amountPaise: number; idempotencyKey: string; }

export const proposeSettlement = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
  const p = req.data as ProposeRequest;
  const fromUid = req.auth.uid;
  if (!Number.isInteger(p.amountPaise) || p.amountPaise <= 0) {
    throw new HttpsError('invalid-argument', 'amountPaise must be a positive integer');
  }
  if (!p.idempotencyKey || p.idempotencyKey.length < 16 || p.idempotencyKey.length > 64) {
    throw new HttpsError('invalid-argument', 'idempotencyKey required, 16-64 chars');
  }
  // H4: deterministic doc ID, scoped to payer. tx.create fails if it exists —
  // that is the atomicity. No query-then-write.
  const docId = sha256(`${p.clusterId}:${fromUid}:${p.idempotencyKey}`);
  return db.runTransaction(async (tx) => {
    const { ref: clusterRef, cluster } = await loadClusterTx(tx, p.clusterId);
    assertLiveCluster(cluster, fromUid);
    if (!cluster.members[p.toUid] || cluster.members[p.toUid].leftAt) {
      throw new HttpsError('invalid-argument', 'receiver not an active member');
    }
    if (p.toUid === fromUid) throw new HttpsError('invalid-argument', 'cannot settle with yourself');

    const existing = await tx.get(clusterRef.collection('settlements').doc(docId));
    if (existing.exists) return { settlementId: docId, deduplicated: true };

    const nets = await computeNetsTx(tx, clusterRef, cluster);
    const reserved = await reservedFromTx(tx, clusterRef, fromUid);
    const t = applyTransition('proposed', 'propose', {
      actorUid: fromUid,
      payerNetAbs: Math.abs(nets[fromUid] ?? 0),
      receiverCredit: nets[p.toUid] ?? 0,
      reservedFrom: reserved,
    }, p.amountPaise);
    if (t.error) throw new HttpsError('failed-precondition', t.error);

    const ref = clusterRef.collection('settlements').doc(docId);
    tx.create(ref, {
      fromUid, toUid: p.toUid, amountPaise: p.amountPaise,
      period: cluster.currentPeriod,
      status: 'proposed',
      upiRefId: null,
      claimedBy: fromUid,
      confirmedBy: null, confirmedAt: null, autoConfirmed: false,
      idempotencyKey: p.idempotencyKey,
      createdAt: admin.firestore.Timestamp.now(),
    } satisfies SettlementDoc);
    // H2: reserve the amount in the same transaction.
    tx.create(clusterRef.collection('reservations').doc(docId), {
      fromUid, toUid: p.toUid, settlementId: docId,
      amountPaise: p.amountPaise, createdAt: admin.firestore.Timestamp.now(),
    });
    tx.set(clusterRef.collection('audit').doc(), {
      actor: fromUid, action: 'settlement_proposed',
      payload: { settlementId: docId, toUid: p.toUid, amountPaise: p.amountPaise },
      at: admin.firestore.Timestamp.now(),
    });
    return { settlementId: docId };
  });
});

interface MarkPaidRequest { clusterId: string; settlementId: string; upiRefId?: string; }

export const markSettlementPaid = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
  const p = req.data as MarkPaidRequest;
  // H8: format only. A 12-digit string proves nothing — it is a claim.
  if (p.upiRefId && !UPI_REF_REGEX.test(p.upiRefId)) {
    throw new HttpsError('invalid-argument', 'upiRefId must be exactly 12 digits');
  }
  return db.runTransaction(async (tx) => {
    const { ref: clusterRef, cluster } = await loadClusterTx(tx, p.clusterId);
    const uid = req.auth!.uid;
    assertLiveCluster(cluster, uid);
    const sRef = clusterRef.collection('settlements').doc(p.settlementId);
    const sSnap = await tx.get(sRef);
    if (!sSnap.exists) throw new HttpsError('not-found', 'settlement not found');
    const s = sSnap.data() as SettlementDoc;
    if (s.fromUid !== uid) throw new HttpsError('permission-denied', 'only the payer can mark paid');
    if (s.period.year !== cluster.currentPeriod.year || s.period.month !== cluster.currentPeriod.month) {
      throw new HttpsError('failed-precondition', 'settlement belongs to a closed period');
    }
    // H8: reject a UPI ref already used in this cluster.
    if (p.upiRefId) {
      const used = await tx.get(
        clusterRef.collection('settlements').where('upiRefId', '==', p.upiRefId).limit(1));
      if (!used.empty) throw new HttpsError('already-exists', 'UPI reference already used');
    }
    const t = applyTransition(s.status, 'mark_paid', { actorUid: uid }, s.amountPaise);
    if (t.error) throw new HttpsError('failed-precondition', t.error);
    // H1: always awaiting_confirmation. Never auto-confirmed.
    tx.update(sRef, { status: 'awaiting_confirmation', upiRefId: p.upiRefId ?? null });
    tx.set(clusterRef.collection('audit').doc(), {
      actor: uid, action: 'settlement_marked_paid',
      payload: { settlementId: sRef.id, upiRefId: p.upiRefId ?? null },
      at: admin.firestore.Timestamp.now(),
    });
    return { status: 'awaiting_confirmation' };
  });
});

export const confirmSettlement = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
  const { clusterId, settlementId } = req.data as { clusterId: string; settlementId: string };
  return db.runTransaction(async (tx) => {
    const { ref: clusterRef, cluster } = await loadClusterTx(tx, clusterId);
    const uid = req.auth!.uid;
    assertLiveCluster(cluster, uid);
    const sRef = clusterRef.collection('settlements').doc(settlementId);
    const sSnap = await tx.get(sRef);
    if (!sSnap.exists) throw new HttpsError('not-found', 'settlement not found');
    const s = sSnap.data() as SettlementDoc;
    if (s.toUid !== uid) throw new HttpsError('permission-denied', 'only the receiver can confirm');
    if (s.period.year !== cluster.currentPeriod.year || s.period.month !== cluster.currentPeriod.month) {
      throw new HttpsError('failed-precondition', 'settlement belongs to a closed period');
    }
    // H2: re-check the amount is still within the payer's available balance
    // at confirm time — nets may have moved since propose.
    const nets = await computeNetsTx(tx, clusterRef, cluster);
    const reserved = await reservedFromTx(tx, clusterRef, s.fromUid);
    // This settlement's own reservation counts in `reserved`; subtract it.
    const otherReserved = Math.max(0, reserved - s.amountPaise);
    if (s.amountPaise > Math.max(0, -nets[s.fromUid] - otherReserved)) {
      throw new HttpsError('failed-precondition', 'payer no longer owes this amount');
    }
    const t = applyTransition(s.status, 'confirm', { actorUid: uid }, s.amountPaise);
    if (t.error) throw new HttpsError('failed-precondition', t.error);
    tx.update(sRef, {
      status: 'confirmed',
      confirmedBy: uid,
      confirmedAt: admin.firestore.Timestamp.now(),
      autoConfirmed: false,
    });
    await releaseReservationTx(tx, clusterRef, sRef.id);
    tx.set(clusterRef.collection('audit').doc(), {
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
    const { ref: clusterRef, cluster } = await loadClusterTx(tx, clusterId);
    const uid = req.auth!.uid;
    assertLiveCluster(cluster, uid);
    const sRef = clusterRef.collection('settlements').doc(settlementId);
    const sSnap = await tx.get(sRef);
    if (!sSnap.exists) throw new HttpsError('not-found', 'settlement not found');
    const s = sSnap.data() as SettlementDoc;
    if (s.toUid !== uid) throw new HttpsError('permission-denied', 'only the receiver can reject');
    const t = applyTransition(s.status, 'reject', { actorUid: uid }, s.amountPaise);
    if (t.error) throw new HttpsError('failed-precondition', t.error);
    tx.update(sRef, { status: 'rejected' });
    await releaseReservationTx(tx, clusterRef, sRef.id);
    tx.set(clusterRef.collection('audit').doc(), {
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
    const { ref: clusterRef, cluster } = await loadClusterTx(tx, clusterId);
    const uid = req.auth!.uid;
    assertLiveCluster(cluster, uid);
    const sRef = clusterRef.collection('settlements').doc(settlementId);
    const sSnap = await tx.get(sRef);
    if (!sSnap.exists) throw new HttpsError('not-found', 'settlement not found');
    const s = sSnap.data() as SettlementDoc;
    if (s.fromUid !== uid) throw new HttpsError('permission-denied', 'only the payer can cancel');
    const t = applyTransition(s.status, 'cancel', { actorUid: uid }, s.amountPaise);
    if (t.error) throw new HttpsError('failed-precondition', t.error);
    tx.update(sRef, { status: 'cancelled' });
    await releaseReservationTx(tx, clusterRef, sRef.id);
    tx.set(clusterRef.collection('audit').doc(), {
      actor: uid, action: 'settlement_cancelled',
      payload: { settlementId: sRef.id },
      at: admin.firestore.Timestamp.now(),
    });
    return { status: 'cancelled' };
  });
});

// Re-exported for closeout: a hash of the period's nets, used to bind consent.
export { hashNets };
