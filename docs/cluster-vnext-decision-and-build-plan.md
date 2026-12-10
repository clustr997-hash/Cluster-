# Cluster vNext — my decision, build plan, and what to do first
Date: 2026-12-10
Status: Decision made by Muse, based on live tests + 7 AI reviews (DeepSeek, Claude, ChatGPT, Qwen, GLM, Kimi, Indus). Gemini gave no readable answer.

## Why anyone would use Cluster when Khatabook / PhonePe / WhatsApp / spreadsheet exist

Khatabook is a shopkeeper's khata: one-directional, customer owes shop. No peer group, no common pool.
PhonePe / Paytm / GPay split one transaction, then the group dissolves. No membership, no recurrence, no month.
WhatsApp is where the argument happens. Unqueryable, unscrollable, gone when someone changes phones. UPI screenshots are the "proof".
A spreadsheet is owned by one person, breaks when a row is inserted, dies when that person moves out.

None of them hold a standing account of what each person owes the house, keep it current as bills recur and members change, and state the number to everyone at the same time.

The real job is not arithmetic — arithmetic is free. The job is depersonalising the ask. Asking a flatmate for ₹1,840 feels petty, so you let it slide for two months, then it's ₹5,500 and a real fight. Every alternative still leaves you as the person doing the asking. Cluster's value is that the app asks, on a schedule, to everyone, impersonally.

## The first user

Not "flatmates". The treasurer.

Arjun, 27, backend engineer in Bellandur, shares a 3BHK with two others. He pays the landlord from his own account, has the maid's and water-can guy's numbers, and a file called flat_final_v3.xlsx. By the 10th of every month he has sent four messages that begin "hey bro, reminder". He is doing unpaid admin work and being made to feel like a nag. He will install the app and drag the other three in, because he is the only one with the pain.

Design consequence (Indus, new): the topology is a star, not a mesh. In an Indian flat, everyone owes the treasurer; the treasurer owes the landlord. Model the star explicitly — a treasurer role, every member's balance against him by default. That makes the UI simpler, the numbers match what people believe, and settlement is one payment per person instead of a web.

What makes him switch this month: a date, not a feature. Rent and maid fall on the 1st–5th, electricity around the 7th. If he sets Cluster up before the 1st, on the 1st four people get their number without him typing anything. December version, live now: everyone flies home, settle the flat before you fly home.

Conversion blocker none of the first six named: Arjun's group is eight months old. A ledger that starts at zero is useless to him. He will not re-enter eight months of groceries. Cluster must ingest "as of today, Rahul owes ₹9,400, Priya owes ₹2,100, you are owed ₹11,500" in three fields at signup. Every group you will ever acquire is mid-tenancy.

## My USP decision

Landing line, treasurer-facing: "Every bill posts itself. Everyone sees their number. Month-end is one statement instead of forty messages."

Keep Kimi's line as the short version: "Splitting apps split a bill. Cluster closes the month." — but Indus is right: the mechanism must hang off rent day, 1st–5th, not invent a month-end ceremony. Indian flatmates do not currently close months; they argue ad hoc.

Receiver-confirmed settlement is table stakes, not the USP (Kimi). Trust is the prerequisite, not the wedge.

## Best part from each AI — my pick

- DeepSeek: fix trust first, own collection not recording. Keep.
- Claude: ledger + netting, integer paise, settlement lifecycle, DPDP delete, activation metric. Keep as engineering core.
- ChatGPT: monthly rollover, 4 invariant tests, PG operator layer idea. Keep rollover + invariants; park operator layer (see Indus).
- Qwen: Claim + Proof, End-of-Month Closeout ritual. Keep ritual, soften proof to optional UTR.
- GLM: writable sandbox not read-only, sell to the house, opt-in recurring not opt-out, optional UTR. Keep all three.
- Kimi: "closes the month" USP, UPI link as group invite, ship only 3 things, Firestore build spec. Keep.
- Indus: treasurer / star topology, opening balance import, link-based read-only member view, exit + deposit settlement + asset register, rent-day timing, threshold for settlement lifecycle, park PG operator. Keep — Indus changed my decision on sequencing and on the operator layer.

## What I am dropping / parking

- Receiver-confirmation as the USP.
- Mandatory UTR. Optional evidence, mandatory confirmation — except small amounts: full lifecycle only above ~₹2,000 and at close-out; auto-confirm small amounts when the UPI reference matches (Indus).
- 3-day opt-out recurring. Opt-in recurring.
- Personal Expenses First, AI settlement / analytics / reports-as-charts, Scan & Pay, percent splits (custom covers it), 15+ categories → 8.
- PG/hostel operator layer at ₹15/bed/month: right insight, wrong sequence. ₹15 × 30 beds = ₹450/month per PG; need ~200 operators for ₹90,000 MRR, each hand-held, in a sector that runs on cash and prefers being off-book. Park it. Revisit only if the flatmate side stalls after two quarters of real distribution.
- Writable demo sandbox vs link-based member view: do NOT build two things. The link-based read-only member view is load-bearing for the product anyway and gives most of the demo benefit. Build the link view first; the writable sandbox is second, only if the link view does not convert.

## Build order — my decision

Run trust fixes and positioning in parallel. Indus is right: fix every bug and still have no reason for Arjun to switch, because the reason is not a bug fix — it is a positioning change. Trust is necessary, not sufficient.

### Week 1 — Trust + treasurer core (in parallel)
- Router/auth: /dashboard direct load, /login redirect when logged in, logged-out → /login?next=, real 404, one version constant (V6/V7 gone).
- Settlement count from one server query; History reads the audit collection; delete "Member came online" entirely; mobile FAB + tall history rows; Google signup parity; Privacy / Terms / contact.
- Cluster lifecycle: active → archived → closed_out. Close-out computes final balances, generates the settlement statement, freezes the cluster. This fixes the no-delete / dead-Exit bug AND ships the statement.
- Treasurer / star model: treasurer role, balances against treasurer by default, one payment per person.
- Opening balance import at cluster creation: three fields, no history required.
- Paid-by as a visible, changeable chip in Quick Add.

Done when: create junk cluster → add expense → exit → cluster gone from my list, still intact for others; one cluster, 5 expenses, 2 settlements — same number on home card, History, and settlement list; a mid-tenancy group can start with opening balances in under 2 minutes.

### Week 2 — Money flows
- Math engine in integer paise, deterministic remainder rule, net-per-member, minimum-settlement plan. Invariant tests in CI: sum(splits) = amount, Σ net = 0, pending count = rows rendered, only confirmed settles, closingBalance[Dec] = openingBalance[Jan], 10,000 random amounts split 3 ways with zero drift. Until green, no other feature ships.
- Claim + Proof settlement, thresholded: full lifecycle above ~₹2,000 and at close-out; small amounts auto-confirm on UPI reference match. UPI deep link carries invite code.
- Recurring bill templates: rent ₹52,000 posts on the 5th, electricity template "enter amount" on the 7th, maid ₹4,000 fixed on the 1st. Opt-in.
- Link-based member view: shareable link, read-only web view — "Your share this month: ₹6,180. Pay Arjun." No install required for non-treasurer members.

Done when: two test accounts, full settle cycle confirm → nets update, reject → nets unchanged; a non-member can open the link view and see their number.

### Week 3 — Close the month, and the exit
- Monthly closeout + shareable statement (PDF/PNG): per-member totals, who-pays-whom, opening balance next month, each member taps Accept. Statement is the deliverable, not a nice-to-have — it is what Arjun forwards when someone disputes.
- Exit + deposit settlement + asset register: shared asset register (fridge ₹24,000 bought by Priya, owned in thirds, whoever keeps it on exit owes the others their share), vacate flow that nets the deposit against outstanding balances and produces one statement. Acquisition moment: May–June re-forming, and December going home.
- Writable demo sandbox only if link view does not convert: seeded 5-member Goa-trip cluster, 30 expenses, hard-reset every 24h, 60-second proof script.

Done when: a seeded month closes, January opening balance = December closing balance, statement renders and share URL works for a non-member.

## What to do next, in my order

1. Get Kimi (as team member) to turn its §1–2 into actual Firestore rules + the settlement state-machine function. That is the riskiest piece.
2. Get Claude to review that Firestore rules + state machine for security holes (Firestore rules audit was in its top 5).
3. Get ChatGPT to write the treasurer onboarding + opening-balance import flow (3 fields, rent-day timing).
4. Only then: code location. The real Cluster code is still not in GitHub (README only). No code fix can be made until Vishwesh points to where the code lives or pushes it.
5. Pilot: one real flat, treasurer-led, before the 1st of a month. Measure: invitation acceptance, first shared expense time, receiver confirmation rate, unresolved dues after 7 days, 4-week group retention. Do not launch to all Indian users.

## Sources
- Live signed-in test, end-to-end disposable test, mobile check — 2026-12-10
- DeepSeek: https://chat.deepseek.com/a/chat/s/a410014a-2262-4dc3-929f-8e2ea202b6e2
- Claude: https://claude.ai/chat/c05105be-7617-4ce8-8856-d351b6f209e6
- ChatGPT: https://chatgpt.com/c/6b1abe29-1a48-83e8-9288-a3f577e32bba
- Qwen: https://chat.qwen.ai/c/ff6d0c58-be80-4547-a1eb-a9dcd74361f6
- GLM: https://chat.z.ai/c/85b62c41-a10f-4824-9e59-006fb40caf90
- Kimi review: https://www.kimi.ai/chat/1a260c9e-95b2-86b8-8000-0955d98deb7d?chat_enter_method=home
- Kimi build spec: https://www.kimi.ai/chat/1a260d12-1422-81f0-8000-09550b4deff5?chat_enter_method=new_chat
- Indus: https://indus.sarvam.ai/indus/c/01M9GDC4YDE58MSCZ2HGJFD4W5
- Gemini: no readable answer; two blank conversations created
- Incumbent check: workspace/goals/credon-ai-and-cluster-product-development/files/cluster-incumbent-split-check-2026-12-10.md
- Bug addendum B1–B15: workspace/goals/credon-ai-and-cluster-product-development/files/cluster-new-confirmed-bugs-2026-12-10.md
