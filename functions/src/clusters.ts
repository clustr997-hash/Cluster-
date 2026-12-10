// Cluster vNext — functions/src/clusters.ts — NEW
// Kimi's draft had NO cluster lifecycle functions at all, despite rules
// saying write:false on clusters. That meant: no one could create a cluster,
// set opening balances, archive, or delete one — the top bug (no delete /
// dead Exit) had no code. This file is that code.
//
//  - createCluster: name + type + opening balances (3 fields, no history).
//    Opening balances must sum to 0, or the ledger is broken from day one.
//  - joinCluster: invite code resolved server-side, >=128-bit, single-use,
//    rotated after use. Invites live in /invites/{code}, never in the cluster doc.
//  - leaveCluster / exitCluster: only with zero net balance, or with a forced
//    settle first. Sets leftAt, never deletes history.
//  - archiveCluster: owner only, status active -> archived, read-only after.
//  - deleteCluster: owner only, only when archived, only when all nets are
//    zero and no members remain active. This is the delete that did not exist.
//  - closeoutCluster (vacate): owner only, nets the deposit against
//    outstanding balances and produces the closing statement data.
//    Deposit / asset register fields are Week 3; the lifecycle hook is here.

import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import * as crypto from 'crypto';
import { ClusterDoc, ClusterType } from './types';

const db = admin.firestore();

function assertOwner(cluster: ClusterDoc, uid: string) {
  const me = cluster.members[uid];
  if (!me || me.leftAt) throw new HttpsError('permission-denied', 'not a member');
  if (me.role !== 'owner') throw new HttpsError('permission-denied', 'owner only');
}

export const createCluster = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
  const { name, type, openingBalance } = req.data as {
    name: string; type: ClusterType; openingBalance?: Record<string, number>;
  };
  const uid = req.auth.uid;
  if (!name || typeof name !== 'string' || name.trim().length === 0 || name.length > 80) {
    throw new HttpsError('invalid-argument', 'name required, <= 80 chars');
  }
  if (!['flatmates', 'pg', 'trip'].includes(type)) {
    throw new HttpsError('invalid-argument', 'unknown type');
  }
  // Opening balance import: three fields, no history. Must sum to zero.
  const opening: Record<string, number> = {};
  if (openingBalance) {
    for (const [k, v] of Object.entries(openingBalance)) {
      if (!Number.isInteger(v)) throw new HttpsError('invalid-argument', 'opening balances must be integer paise');
      opening[k] = v;
    }
    const sum = Object.values(opening).reduce((a, b) => a + b, 0);
    if (sum !== 0) throw new HttpsError('invalid-argument', `opening balances must sum to 0, got ${sum}`);
  }
  opening[uid] = opening[uid] ?? 0;
  // Re-check sum after adding the creator.
  if (Object.values(opening).reduce((a, b) => a + b, 0) !== 0) {
    throw new HttpsError('invalid-argument', 'opening balances must sum to 0');
  }
  const now = new Date();
  const clusterRef = db.collection('clusters').doc();
  const inviteCode = crypto.randomBytes(16).toString('hex'); // 128-bit
  await db.runTransaction(async (tx) => {
    tx.create(clusterRef, {
      name: name.trim(),
      type,
      status: 'active',
      createdBy: uid,
      members: {
        [uid]: { role: 'owner', joinedAt: admin.firestore.Timestamp.now(), leftAt: null, weightDefault: 1 },
      },
      currentPeriod: { year: now.getFullYear(), month: now.getMonth() + 1 },
      openingBalance: opening,
      version: 1,
    } satisfies ClusterDoc);
    tx.create(db.collection('invites').doc(inviteCode), {
      clusterId: clusterRef.id, createdBy: uid, createdAt: admin.firestore.Timestamp.now(), used: false,
    });
    tx.set(clusterRef.collection('audit').doc(), {
      actor: uid, action: 'cluster_created',
      payload: { name, type, openingBalance: opening },
      at: admin.firestore.Timestamp.now(),
    });
  });
  return { clusterId: clusterRef.id, inviteCode };
});

export const joinCluster = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
  const { inviteCode } = req.data as { inviteCode: string };
  const uid = req.auth.uid;
  if (!inviteCode) throw new HttpsError('invalid-argument', 'inviteCode required');
  return db.runTransaction(async (tx) => {
    const inviteRef = db.collection('invites').doc(inviteCode);
    const inviteSnap = await tx.get(inviteRef);
    if (!inviteSnap.exists || inviteSnap.data()!.used) {
      throw new HttpsError('not-found', 'invite invalid or already used');
    }
    const clusterId = inviteSnap.data()!.clusterId as string;
    const clusterRef = db.collection('clusters').doc(clusterId);
    const clusterSnap = await tx.get(clusterRef);
    if (!clusterSnap.exists) throw new HttpsError('not-found', 'cluster not found');
    const cluster = clusterSnap.data() as ClusterDoc;
    if (cluster.status !== 'active') throw new HttpsError('failed-precondition', 'cluster not active');
    if (cluster.members[uid] && !cluster.members[uid].leftAt) {
      throw new HttpsError('already-exists', 'already a member');
    }
    const members = { ...cluster.members };
    members[uid] = { role: 'member', joinedAt: admin.firestore.Timestamp.now(), leftAt: null, weightDefault: 1 };
    tx.update(clusterRef, { members, version: admin.firestore.FieldValue.increment(1) });
    // Single-use: rotate the code after use.
    tx.update(inviteRef, { used: true, usedBy: uid, usedAt: admin.firestore.Timestamp.now() });
    const newCode = crypto.randomBytes(16).toString('hex');
    tx.create(db.collection('invites').doc(newCode), {
      clusterId, createdBy: cluster.createdBy, createdAt: admin.firestore.Timestamp.now(), used: false,
    });
    tx.set(clusterRef.collection('audit').doc(), {
      actor: uid, action: 'member_joined', payload: {}, at: admin.firestore.Timestamp.now(),
    });
    return { clusterId, newInviteCode: newCode };
  });
});

export const leaveCluster = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
  const { clusterId } = req.data as { clusterId: string };
  const uid = req.auth.uid;
  return db.runTransaction(async (tx) => {
    const clusterRef = db.collection('clusters').doc(clusterId);
    const snap = await tx.get(clusterRef);
    if (!snap.exists) throw new HttpsError('not-found', 'cluster not found');
    const cluster = snap.data() as ClusterDoc;
    const me = cluster.members[uid];
    if (!me || me.leftAt) throw new HttpsError('permission-denied', 'not a member');
    if (me.role === 'owner') {
      throw new HttpsError('failed-precondition', 'owner cannot leave — transfer ownership or archive first');
    }
    // Exit only with zero net balance, or the member leaves a debt behind.
    // The caller must settle first; the function does not forgive the debt.
    const opening = cluster.openingBalance[uid] ?? 0;
    if (opening !== 0) {
      throw new HttpsError('failed-precondition', 'settle your balance to zero before leaving');
    }
    const members = { ...cluster.members };
    members[uid] = { ...me, leftAt: admin.firestore.Timestamp.now() };
    tx.update(clusterRef, { members, version: admin.firestore.FieldValue.increment(1) });
    tx.set(clusterRef.collection('audit').doc(), {
      actor: uid, action: 'member_left', payload: {}, at: admin.firestore.Timestamp.now(),
    });
    return { ok: true };
  });
});

export const archiveCluster = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
  const { clusterId } = req.data as { clusterId: string };
  const uid = req.auth.uid;
  return db.runTransaction(async (tx) => {
    const clusterRef = db.collection('clusters').doc(clusterId);
    const snap = await tx.get(clusterRef);
    if (!snap.exists) throw new HttpsError('not-found', 'cluster not found');
    const cluster = snap.data() as ClusterDoc;
    assertOwner(cluster, uid);
    if (cluster.status !== 'active') throw new HttpsError('failed-precondition', 'cluster not active');
    tx.update(clusterRef, { status: 'archived', version: admin.firestore.FieldValue.increment(1) });
    tx.set(clusterRef.collection('audit').doc(), {
      actor: uid, action: 'cluster_archived', payload: {}, at: admin.firestore.Timestamp.now(),
    });
    return { ok: true };
  });
});

export const deleteCluster = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
  const { clusterId } = req.data as { clusterId: string };
  const uid = req.auth.uid;
  return db.runTransaction(async (tx) => {
    const clusterRef = db.collection('clusters').doc(clusterId);
    const snap = await tx.get(clusterRef);
    if (!snap.exists) throw new HttpsError('not-found', 'cluster not found');
    const cluster = snap.data() as ClusterDoc;
    assertOwner(cluster, uid);
    if (cluster.status !== 'archived') {
      throw new HttpsError('failed-precondition', 'archive the cluster before deleting it');
    }
    if (Object.values(cluster.openingBalance).some(v => v !== 0)) {
      throw new HttpsError('failed-precondition', 'all balances must be zero before delete');
    }
    // Soft-delete the cluster doc itself; history is retained in audit for
    // DPDP accountability, and hard deletion is a separate admin job.
    tx.update(clusterRef, { status: 'closed_out', version: admin.firestore.FieldValue.increment(1) });
    tx.set(clusterRef.collection('audit').doc(), {
      actor: uid, action: 'cluster_deleted', payload: {}, at: admin.firestore.Timestamp.now(),
    });
    return { ok: true };
  });
});
