// Cluster vNext — functions/src/types.ts — PATCHED
// Changes vs Kimi:
//  - inviteCode REMOVED from ClusterDoc (was readable by every member).
//  - lastActiveAt removed everywhere (presence deleted).
//  - MAX_EXPENSE_PAISE = 10,000,000 (₹1,00,000). No expense above that.
//  - SMALL_AUTO_CONFIRM_MAX REMOVED. Auto-confirm is deleted (H1). There is no
//    threshold at which a payer can self-certify payment.
//  - Added ReservationDoc (H2 double-spend), CloseoutConsentDoc (H3 consent),
//    CATEGORIES enum, and a live-cluster guard type.

export type ClusterStatus = 'active' | 'archived' | 'closed_out';

export type SettlementStatus =
  | 'proposed'
  | 'marked_paid'
  | 'awaiting_confirmation'
  | 'confirmed'
  | 'rejected'
  | 'cancelled';

export type ClusterType = 'flatmates' | 'pg' | 'trip';

export const CATEGORIES = [
  'rent', 'utilities', 'groceries', 'food', 'travel', 'household', 'other',
] as const;
export type Category = (typeof CATEGORIES)[number];

export const MAX_EXPENSE_PAISE = 10_000_000; // ₹1,00,000
export const MAX_NOTE_CHARS = 140;
export const MAX_EXPENSES_PER_USER_PER_DAY = 50;
export const UPI_REF_REGEX = /^\d{12}$/; // NPCI UTR convention, format only.
// There is NO public NPCI verification API. A 12-digit string proves nothing
// about payment. It is stored only as a claim, never as proof.

export interface ClusterMember {
  role: 'owner' | 'member' | 'operator_view';
  joinedAt: FirebaseFirestore.Timestamp;
  leftAt: FirebaseFirestore.Timestamp | null;
  weightDefault: number; // 1..100, validated server-side
}

export interface ClusterDoc {
  name: string;
  type: ClusterType;
  status: ClusterStatus;
  createdBy: string;
  members: Record<string, ClusterMember>;
  currentPeriod: { year: number; month: number }; // 1-indexed month
  openingBalance: Record<string, number>; // uid -> signed paise, sum === 0
  operatorId?: string;
  version: number;
  // NOTE: no inviteCode here. Invites live in /invites/{code}, server-only.
}

export interface ExpenseDoc {
  amountPaise: number; // integer > 0, <= MAX_EXPENSE_PAISE
  paidBy: string;
  splitMode: 'equal' | 'weighted' | 'custom';
  splits: Record<string, number>; // uid -> paise, sum === amountPaise
  category: Category;
  note: string;
  date: FirebaseFirestore.Timestamp;
  recurring: { rule: 'monthly'; active: boolean } | null;
  createdBy: string; // set server-side from auth.uid, never from the client
  createdAt: FirebaseFirestore.Timestamp;
  deletedAt: FirebaseFirestore.Timestamp | null;
  version: number;
  idempotencyKey: string;
}

export interface SettlementDoc {
  fromUid: string; // payer
  toUid: string; // receiver
  amountPaise: number;
  period: { year: number; month: number };
  status: SettlementStatus;
  upiRefId: string | null; // 12 digits, optional, a CLAIM only
  claimedBy: string;
  confirmedBy: string | null; // the RECEIVER who confirmed, never the payer
  confirmedAt: FirebaseFirestore.Timestamp | null;
  autoConfirmed: false; // always false now. Auto-confirm is deleted.
  idempotencyKey: string;
  createdAt: FirebaseFirestore.Timestamp;
}

// H2: outstanding settlement reservation. Created in the same transaction as
// propose, deleted/released on confirm, reject, or cancel. A debtor owing
// ₹1,000 cannot propose ₹1,000 to three people at once.
export interface ReservationDoc {
  fromUid: string;
  toUid: string;
  settlementId: string;
  amountPaise: number;
  createdAt: FirebaseFirestore.Timestamp;
}

// H3: per-member closeout consent, written by that member only, read
// server-side in closeoutMonth. Bound to a hash of the period's nets so a
// stale consent cannot be replayed for a different month.
export interface CloseoutConsentDoc {
  uid: string;
  period: { year: number; month: number };
  netsHash: string;
  consentedAt: FirebaseFirestore.Timestamp;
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
  netsHash: string;
}
