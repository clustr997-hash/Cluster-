// Cluster vNext — functions/src/expenses.ts — PATCHED
// Patches vs Kimi:
//  - H5: paidBy must equal the caller. No member can record an expense saying
//    someone else paid. createdBy is set server-side from auth.uid.
//  - H7: expenses now have idempotency too (deterministic doc ID, tx.create).
//  - H9: expenses only in the current period and <= today. No backdating into
//    a closed period. Delete only in the current period, with no confirmed
//    or awaiting settlement in that period, and within 24h unless owner.
//  - M-category: category validated against the allowed list.
//  - Amount cap MAX_EXPENSE_PAISE, per-user daily cap (50/day, counted in tx).

import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import * as crypto from 'crypto';
import { splitEqual, splitWeighted, validateCustomSplits } from './money';
import {
  CATEGORIES, MAX_EXPENSE_PAISE, MAX_NOTE_CHARS, MAX_EXPENSES_PER_USER_PER_DAY,
  ClusterDoc, ExpenseDoc, Category,
} from './types';

const db = admin.firestore();

function sha256(s: string): string {
  return crypto.createHash('sha256').update(s).digest('hex');
}

interface CreateExpenseRequest {
  clusterId: string;
  amountPaise: number;
  splitMode: 'equal' | 'weighted' | 'custom';
  splits?: Record<string, number>;
  weights?: Record<string, number>;
  category: string;
  note?: string;
  date?: string; // ISO; defaults to now
  recurring?: boolean;
  idempotencyKey: string;
}

export const createExpense = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'sign in required');
  const p = req.data as CreateExpenseRequest;
  const uid = req.auth.uid;
  if (!Number.isInteger(p.amountPaise) || p.amountPaise <= 0 || p.amountPaise > MAX_EXPENSE_PAISE) {
    throw new HttpsError('invalid-argument', `amountPaise must be 1..${MAX_EXPENSE_PAISE}`);
  }
  if (!CATEGORIES.includes(p.category as any)) {
    throw new HttpsError('invalid-argument', 'unknown category');
  }
  if (!['equal', 'weighted', 'custom'].includes(p.splitMode)) {
    throw new HttpsError('invalid-argument', 'unknown splitMode');
  }
  if (!p.idempotencyKey || p.idempotencyKey.length < 16 || p.idempotencyKey.length > 64) {
    throw new HttpsError('invalid-argument', 'idempotencyKey required, 16-64 chars');
  }
  const note = (p.note ?? '').slice(0, MAX_NOTE_CHARS);
  const date = p.date ? new Date(p.date) : new Date();
  if (isNaN(date.getTime())) throw new HttpsError('invalid-argument', 'bad date');
  if (date.getTime() > Date.now()) throw new HttpsError('invalid-argument', 'date cannot be in the future');

  const docId = sha256(`${p.clusterId}:${uid}:${p.idempotencyKey}`);
  try {
    return await db.runTransaction(async (tx) => {
      const clusterRef = db.collection('clusters').doc(p.clusterId);
      const snap = await tx.get(clusterRef);
      if (!snap.exists) throw new HttpsError('not-found', 'cluster not found');
      const cluster = snap.data() as ClusterDoc;
      const me = cluster.members[uid];
      if (!me || me.leftAt) throw new HttpsError('permission-denied', 'not a member');
      if (cluster.status !== 'active') throw new HttpsError('failed-precondition', 'cluster not active');
      // H9: expense must be in the current period. No backdating into a closed period.
      if (date.getFullYear() !== cluster.currentPeriod.year
        || date.getMonth() + 1 !== cluster.currentPeriod.month) {
        throw new HttpsError('failed-precondition', 'expense date must be in the current period');
      }
      const existing = await tx.get(clusterRef.collection('expenses').doc(docId));
      if (existing.exists) return { expenseId: docId, deduplicated: true, splits: existing.data()!.splits };

      // Per-user daily cap (count today's expenses by this user in this cluster).
      const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
      const todays = await tx.get(
        clusterRef.collection('expenses')
          .where('createdBy', '==', uid)
          .where('createdAt', '>=', admin.firestore.Timestamp.fromDate(todayStart)),
      );
      if (todays.size >= MAX_EXPENSES_PER_USER_PER_DAY) {
        throw new HttpsError('resource-exhausted', 'daily expense limit reached');
      }

      // H5: paidBy is always the caller. No one records someone else's payment.
      const paidBy = uid;
      const activeIds = Object.entries(cluster.members)
        .filter(([, m]) => !m.leftAt)
        .map(([id]) => id)
        .sort();

      let splits: Record<string, number>;
      if (p.splitMode === 'equal') {
        splits = splitEqual(p.amountPaise, activeIds);
      } else if (p.splitMode === 'weighted') {
        const weights: Record<string, number> = {};
        for (const id of activeIds) {
          const w = p.weights?.[id] ?? cluster.members[id].weightDefault ?? 1;
          if (!Number.isInteger(w) || w <= 0 || w > 100) {
            throw new HttpsError('invalid-argument', `bad weight for ${id}`);
          }
          weights[id] = w;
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

      const expenseRef = clusterRef.collection('expenses').doc(docId);
      tx.create(expenseRef, {
        amountPaise: p.amountPaise,
        paidBy,
        splitMode: p.splitMode,
        splits,
        category: p.category as Category,
        note,
        date: admin.firestore.Timestamp.fromDate(date),
        recurring: p.recurring ? { rule: 'monthly', active: true } : null,
        createdBy: uid,
        createdAt: admin.firestore.Timestamp.now(),
        deletedAt: null,
        version: 1,
        idempotencyKey: p.idempotencyKey,
      } satisfies ExpenseDoc);
      tx.set(clusterRef.collection('audit').doc(), {
        actor: uid, action: 'expense_created',
        payload: { expenseId: docId, amountPaise: p.amountPaise, paidBy, splits },
        at: admin.firestore.Timestamp.now(),
      });
      tx.update(clusterRef, { version: admin.firestore.FieldValue.increment(1) });
      return { expenseId: docId, splits };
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
    if (cluster.status !== 'active') throw new HttpsError('failed-precondition', 'cluster not active');
    const expRef = clusterRef.collection('expenses').doc(expenseId);
    const expSnap = await tx.get(expRef);
    if (!expSnap.exists) throw new HttpsError('not-found', 'expense not found');
    const exp = expSnap.data() as ExpenseDoc;
    if (exp.deletedAt) throw new HttpsError('failed-precondition', 'already deleted');
    // H9: only in the current period, and only if no confirmed/awaiting
    // settlement exists in this period. Deleting after settlement rewrites
    // closed books.
    if (exp.date.toDate().getFullYear() !== cluster.currentPeriod.year
      || exp.date.toDate().getMonth() + 1 !== cluster.currentPeriod.month) {
      throw new HttpsError('failed-precondition', 'cannot delete an expense from a closed period');
    }
    const settled = await tx.get(
      clusterRef.collection('settlements')
        .where('status', 'in', ['confirmed', 'awaiting_confirmation']).limit(1),
    );
    if (!settled.empty) {
      throw new HttpsError('failed-precondition', 'cannot delete while settlements are confirmed or awaiting');
    }
    const isCreator = exp.createdBy === uid;
    const isOwner = cluster.members[uid].role === 'owner';
    if (!isCreator && !isOwner) throw new HttpsError('permission-denied', 'only creator or owner');
    const ageMs = Date.now() - exp.createdAt.toDate().getTime();
    if (ageMs > 24 * 60 * 60 * 1000 && !isOwner) {
      throw new HttpsError('failed-precondition', 'only the owner can delete after 24h');
    }
    tx.update(expRef, { deletedAt: admin.firestore.Timestamp.now(), version: admin.firestore.FieldValue.increment(1) });
    tx.set(clusterRef.collection('audit').doc(), {
      actor: uid, action: 'expense_deleted',
      payload: { expenseId, amountPaise: exp.amountPaise, splits: exp.splits },
      at: admin.firestore.Timestamp.now(),
    });
    tx.update(clusterRef, { version: admin.firestore.FieldValue.increment(1) });
    return { ok: true };
  });
});
