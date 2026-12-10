# Cluster — Runs the flat's account

**Every bill posts itself. Everyone sees their number. Month-end is one statement instead of forty messages.**

Splitting apps split a bill. Cluster closes the month — for the treasurer of a shared flat, PG, or hostel in India.

## Try it now — no sign-up

Open `web/index.html` in a browser, or serve the `web/` folder. Click **Try the live demo**. Data stays on your device (localStorage) in this build.

## Why this exists

PhonePe, Paytm and GPay split one bill and forget it. Khatabook is a shop ledger. WhatsApp is where the argument happens. A spreadsheet dies when its owner moves out. None of them hold a standing account of what each person owes the house, keep it current as bills recur and members change, and state the number to everyone at the same time, on rent day.

Cluster does four things the others don't:

1. **Treasurer / star model** — everyone owes the treasurer; the treasurer owes the landlord. One payment per person, not a web.
2. **Opening balance import** — a mid-tenancy flat starts in three fields, no history required. Every group you will ever acquire is mid-tenancy.
3. **Rent-day recurring bills** — rent on the 5th, maid on the 1st, electricity "enter amount" on the 7th. Opt-in, never opt-out.
4. **Exit & deposit settlement + asset register** — when someone vacates, the deposit (8–10 months' rent in Bengaluru) is netted against outstanding balances, and shared assets like a fridge are split. One statement, not a fight.

## What the app does

- Create a cluster, add members by invite link
- Add expenses: equal / weighted (unequal rooms) / custom, integer paise, deterministic remainder
- Settlements: propose → mark paid → **receiver confirms**. No auto-confirm. A payer can never mark their own payment as settled, and a 12-digit UPI reference is a claim, not proof.
- Reservations: proposing a settlement reserves the amount, so a debtor owing ₹1,000 cannot propose ₹1,000 to three people at once
- Monthly closeout: per-member consent to the exact balances, then carry-forward bit-for-bit, with a printable monthly statement
- Link-based member view: read-only, no install — "Your share this month: ₹6,180. Pay Arjun."
- Cluster lifecycle: active → archived → deleted (only when all balances are zero). The old app had no delete at all.
- Real 404, Privacy / Terms / Contact pages

## Repo layout

```
web/            The working web app (index.html, app.js, styles.css) — no build step
firestore.rules Patched Firestore rules (zero client write to money docs)
functions/      Cloud Functions (TypeScript) — the production version of the same logic
  src/          types, money, expenses, settlements, closeout, clusters
  test/         Jest invariant tests — 16 passed, 0 failed (npx tsc --noEmit clean)
docs/           Decision, moat, build plan, security review, Kimi's original draft
PATCH_NOTES.md  Every patch, mapped to its hole
```

## Run the tests

```bash
cd functions && npm install && npx tsc --noEmit && npx jest
```

The Firestore emulator could not be run in the build environment (no Java), so Firestore-level tests are still the gate before deploy. See `PATCH_NOTES.md`.

## Status

vNext, built 2026-12-10. The old Cluster (Firebase, V7) had a blank `/dashboard`, no 404, no delete/archive, a dead Exit button, a settlement count that disagreed with its own list, and a Timeline full of "Member came online" noise. This build fixes those by design, not by patching the old UI.

Money never moves through Cluster. It moves in your UPI app, between you and your flatmates.
