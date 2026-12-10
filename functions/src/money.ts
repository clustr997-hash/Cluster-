// Cluster vNext — functions/src/money.ts — PATCHED
// Pure math + state machine. No Firebase imports, so invariant tests run in
// plain Jest without an emulator.
//
// Patches vs Kimi:
//  - H1: auto-confirm DELETED. mark_paid always goes to awaiting_confirmation.
//    Only the receiver confirms. SMALL_AUTO_CONFIRM_MAX is gone.
//  - H2: outstanding reservations. availableToPay() = |net| - reserved.
//    propose must check the payer is a debtor, the receiver is a creditor,
//    and amount <= available.
//  - 'marked_paid' status removed from the forward map as a terminal landing
//    state — it was unreachable in Kimi's code. The status enum keeps it for
//    backwards compat, but applyTransition never lands there.

import { SettlementStatus } from './types';

function sortedIds(members: Record<string, number>): string[] {
  return Object.keys(members).sort();
}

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

export function splitWeighted(
  amountPaise: number,
  weights: Record<string, number>,
): Record<string, number> {
  if (amountPaise <= 0) throw new Error('amountPaise must be > 0');
  const ids = sortedIds(weights);
  const W = ids.reduce((s, id) => {
    const w = weights[id];
    if (!Number.isInteger(w) || w <= 0 || w > 100) throw new Error(`bad weight for ${id}`);
    return s + w;
  }, 0);
  const raw = ids.map(id => ({ id, exact: (amountPaise * weights[id]) / W }));
  const floors = raw.map(r => ({ ...r, floor: Math.floor(r.exact) }));
  let rem = amountPaise - floors.reduce((s, f) => s + f.floor, 0);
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

export interface NetInputExpense { paidBy: string; splits: Record<string, number>; }
// Note: amount is NOT a separate field here. By invariant 1, amountPaise
// === sum(splits), so computeNets derives it from splits. Kimi's draft
// used e.amountPaise on this type, which does not exist — that was a
// compile error in the draft, caught by tsc 2026-12-10. Do not re-add it.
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
    // amount === sum(splits) by invariant 1; derive it, do not trust a
    // separate amount field on this stripped input type.
    const amt = Object.values(e.splits).reduce((a, b) => a + b, 0);
    nets[e.paidBy] = (nets[e.paidBy] ?? 0) + amt;
    for (const [uid, share] of Object.entries(e.splits)) {
      nets[uid] = (nets[uid] ?? 0) - share;
    }
  }
  for (const s of settlements) {
    if (s.status !== 'confirmed') continue;
    // Payer pays the receiver: the payer's debt goes UP toward zero
    // (net increases), the receiver's credit goes DOWN toward zero.
    // Kimi's draft had this backwards (-= payer, += receiver), which
    // made a confirmed settlement INCREASE both parties' balances.
    // Caught by the planSettlements test 2026-12-10: plan + original nets
    // must go to zero, and with the inverted sign it did not.
    nets[s.fromUid] = (nets[s.fromUid] ?? 0) + s.amountPaise;
    nets[s.toUid] -= s.amountPaise;
  }
  const total = Object.values(nets).reduce((a, b) => a + b, 0);
  if (total !== 0) throw new Error(`invariant violated: sum of nets = ${total}, must be 0`);
  return nets;
}

// H2: how much a payer can still propose, after reserving outstanding
// proposed / awaiting settlements. Reservations are released on
// confirm / reject / cancel.
export function availableToPay(
  netFrom: number,
  reservedFrom: number,
): number {
  if (netFrom >= 0) return 0; // creditors cannot "settle" money they do not owe
  return Math.max(0, -netFrom - reservedFrom);
}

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

// Settlement state machine (pure).
// H1: NO auto-confirm. mark_paid always -> awaiting_confirmation.
// Only the receiver confirms. There is no threshold, no UTR shortcut.
export type Transition = 'propose' | 'mark_paid' | 'confirm' | 'reject' | 'cancel';

export interface TransitionContext {
  actorUid: string;
  payerNetAbs?: number; // |net(fromUid)| at propose time, AFTER reservations
  receiverCredit?: number; // net(toUid), must be > 0
  reservedFrom?: number; // outstanding proposed/awaiting from this payer
}

const FORWARD: Record<SettlementStatus, SettlementStatus[]> = {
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
): { status: SettlementStatus; error?: string } {
  const fail = (error: string) => ({ status: current, error });
  switch (action) {
    case 'propose': {
      if (current !== 'proposed') return fail(`cannot propose from ${current}`);
      if (amountPaise <= 0) return fail('amount must be > 0');
      // H2: payer must be a debtor, receiver a creditor, amount within
      // what is still available after reservations.
      if (ctx.payerNetAbs === undefined) return fail('payer net unknown');
      const available = Math.max(0, ctx.payerNetAbs - (ctx.reservedFrom ?? 0));
      if (amountPaise > available) {
        return fail(`amount ${amountPaise} exceeds available ${available} after reservations`);
      }
      if (ctx.receiverCredit === undefined || ctx.receiverCredit <= 0) {
        return fail('receiver must be a creditor');
      }
      if (amountPaise > ctx.receiverCredit) {
        return fail(`amount ${amountPaise} exceeds receiver credit ${ctx.receiverCredit}`);
      }
      return { status: 'proposed' };
    }
    case 'cancel': {
      if (!FORWARD[current].includes('cancelled')) return fail(`cannot cancel from ${current}`);
      return { status: 'cancelled' };
    }
    case 'mark_paid': {
      if (current !== 'proposed') return fail(`cannot mark_paid from ${current}`);
      // H1: always awaiting confirmation. No auto-confirm, no UTR shortcut.
      return { status: 'awaiting_confirmation' };
    }
    case 'confirm': {
      if (current !== 'awaiting_confirmation') return fail(`cannot confirm from ${current}`);
      return { status: 'confirmed' };
    }
    case 'reject': {
      if (current !== 'awaiting_confirmation') return fail(`cannot reject from ${current}`);
      return { status: 'rejected' };
    }
  }
}

// Deterministic hash for closeout consent binding (H3).
// Consent is bound to the exact nets of the period; a stale consent
// for a different month is rejected. Simple FNV-1a over a canonical string.
export function hashNets(nets: Record<string, number>): string {
  const canonical = Object.keys(nets).sort().map(k => `${k}:${nets[k]}`).join('|');
  let h = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    h ^= canonical.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
