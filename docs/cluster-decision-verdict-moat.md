# Cluster — Decision: should this app exist, and if so, what is its moat?
Date: 2026-12-10
Decision taker: Muse, on Vishwesh's instruction to decide everything myself.
Verdict in one line: **No, not as a generic split app. Yes, only as the treasurer's house ledger for shared living in India — and only if it ships the exit/deposit + opening-balance + rent-day pieces first.**

## 1. Should an app like this exist at all?

### As Cluster is today: NO.
- It is a Splitwise clone with UPI links, in a market that already has Splitwise (ledger, no UPI), Paytm Split Bills (29 July 2026, free, unlimited, all split types, prefilled UPI), PhonePe Split Expenses (May 2023), Google Pay bill splitting (per-bill), and India-first clones Splntr, Niptao, FairShare and Hisab Kitab — all free, all with UPI deep links, unlimited expenses, receipt scan, INR-first pricing.
- A generic "log expense, split, UPI link" app has no reason to exist. The user already has that in the app they pay with.
- Worse, Cluster today is broken in the ways that kill a money app: blank /dashboard, no 404, no delete/archive, dead Exit, settlement count 1 vs 4 rows of ₹18, History empty, Timeline 607 "Member came online" entries. A broken ledger is worse than no ledger.

### As the narrowed product below: YES, narrowly.
- Only if the group is 3+ people, 3+ bills that repeat every month, in organised-rental cities: Bengaluru, Pune, Hyderabad, Gurgaon, Mumbai. 3–4 people, ₹45,000–70,000 rent, plus electricity, maid, water cans, broadband, gas, groceries.
- Only if the first user is the treasurer, not "flatmates" in general.
- Only if it does the job none of the incumbents do: hold a standing account of what each person owes the house, keep it current as bills recur and members change, and state the number to everyone at the same time, impersonally, on rent day.

If it cannot do that, do not build it. A website is not a product.

## 2. Why anyone would use it — my own reasoning

The job is not arithmetic. Arithmetic is free.
The job is depersonalising the ask. Asking a flatmate for ₹1,840 feels petty, so you let it slide for two months, then it's ₹5,500 and a real fight. Every alternative — Khatabook, PhonePe, WhatsApp, spreadsheet — still leaves you as the person doing the asking. Cluster's value is that the app asks, on a schedule, to everyone, impersonally.

Khatabook: shopkeeper's khata, one-directional, customer owes shop. No peer group, no common pool, no Indian flatmate wants to feel like a shop.
PhonePe / Paytm / GPay: split one transaction, then the group dissolves. No membership, no recurrence, no month.
WhatsApp: where the argument happens. Unqueryable, unscrollable, gone when someone changes phones. UPI screenshots are the "proof".
Spreadsheet: owned by one person, breaks when a row is inserted, dies when that person moves out. The real competitor, and it wins on flexibility — but it has no receiver confirmation, no UPI link as invite, no statement.

The treasurer: Arjun, 27, backend engineer in Bellandur, 3BHK with two others. He pays the landlord from his own account, has the maid's and water-can guy's numbers, and a file called flat_final_v3.xlsx. By the 10th he has sent four messages that begin "hey bro, reminder". He is doing unpaid admin work and being made to feel like a nag. He will install the app and drag the other three in, because he is the only one with the pain.

What makes him switch this month: a date, not a feature. Rent and maid 1st–5th, electricity around the 7th. If he sets up before the 1st, on the 1st four people get their number without him typing anything. December, live now: "Settle the flat before you fly home."

## 3. The moat — what is defensible, and what is not

### NOT a moat
- UPI deep link. Everyone has it. Splntr / Niptao / FairShare already do it free.
- Equal / exact / percentage splits. Paytm does all of them, free.
- Receiver-confirmed settlement. Table stakes (Kimi). Once it works, it is just the app not being broken.
- Monthly closeout ritual alone. A tagline, not a job (Indus). Indian flatmates do not currently close months; they argue ad hoc. Attach to rent day, not a ceremony.
- PG/hostel operator layer, as a first moat. Parked. EasyAavaas, StayOne and Feezy already do PG rent collection: bill-all, pro-rata for mid-month joiners, proof review (screenshot / UTR approve/reject), cash + UPI + bank, WhatsApp reminders, receipts. Indus is right: ₹15 × 30 beds = ₹450/month per PG, need ~200 operators for ₹90,000 MRR, each hand-held, cash sector that prefers being off-book. It is a sales-led business wearing a self-serve product's clothes. Revisit only after two quarters of flatmate distribution.

### The actual moat — three layers, in order
1. **The exit / deposit ledger + asset register.** This is the single most painful money event in Indian shared living, and nobody handles it.
   - Bangalore deposits run 8–10 months' rent — for a 2BHK at ₹30,000/month, ₹3,00,000. Who contributed what, proportional to rent share (larger room 55–60%)? What happens when one person leaves and the landlord refuses to release a rupee unless all vacate together, and the refund goes only to the original depositor? Co-occupants who contributed informally have a private claim, not a legal one against the landlord. The primary tenant is fully responsible for the entire rent, regardless of what flatmates paid them. Joint and several liability (Indian Contract Act, s.43) means the landlord can demand the full rent from any one occupant.
   - Vacating: ₹60,000–₹1.5 lakh deposit coming back to one person's account, split three ways, minus painting, minus the fridge someone bought in year one, minus two months of unpaid electricity nobody recorded. That fight is why friendships end.
   - Cluster's answer: shared asset register (fridge ₹24,000 bought by Priya, owned in thirds, whoever keeps it on exit owes the others their share) + vacate flow that nets the deposit against outstanding balances and produces one statement. That is data no incumbent has, and it is the acquisition moment: groups re-form in May–June and in December, and a treasurer setting up a new flat has no existing ledger to migrate.
2. **Mid-tenancy ingestion + treasurer star topology.** Every group you will ever acquire is mid-tenancy. Opening balance import in three fields — "Rahul owes ₹9,400, Priya owes ₹2,100, you are owed ₹11,500" — is the difference between serving new tenancies only and serving every flat in the country. Star topology (everyone owes the treasurer; treasurer owes the landlord) makes the UI simpler, the numbers match what people believe, and settlement is one payment per person instead of a web.
3. **Rent-day distribution, not app distribution.** Link-based member view, no install required: "Your share this month: ₹6,180. Pay Arjun." Three of four flatmates will not install an app to see one number. The monthly statement (PDF/PNG, posted into the flat WhatsApp group) + every settlement UPI link doubling as a group invite is the growth loop. WhatsApp is where the audience already sits; SMS/email reminders are ignored in this market.

Together: deposit data + mid-tenancy ingestion + rent-day statement distribution. That is hard for Paytm/PhonePe to copy — it contradicts their per-transaction design, and adds friction to the funnel they monetise — and hard for Splitwise to copy — it has no UPI rails in India and no deposit/exit model.

## 4. What problems / features / architecture are missing in India

Verified from live tests, 7 AI reviews, and web search 2026-12-10:

### Problems no incumbent solves
- **Unequal room rent + proportional deposit.** Larger room / attached bathroom pays 55–60% of rent, and the same proportion of the deposit. No split app models this as a first-class rule.
- **Deposit return when one leaves but others stay.** Landlord refuses unless all vacate together; refund goes only to the original depositor. No app tracks who contributed what to the deposit, or nets it on exit.
- **Mid-month joiner pro-rata.** Someone moves in on the 14th, rent cycle is 1st–30th. PG tools do this; flatmate split apps do not.
- **Mixed payments with proof review.** Half pay by UPI to the owner, a few hand cash to the warden, two pay part now and part later, one joined on the 18th. A screenshot treated as money received is a record problem. No flatmate app does approve/reject proof review.
- **Joint and several liability documentation.** One person signs the rent agreement and bears 100% liability. Co-occupants have no direct tenancy rights. No app generates a co-occupant agreement covering rent shares, deposit contributions, notice and house rules.
- **The treasurer's unpaid admin.** No app is built for the one person who does the chasing, with the star topology and rent-day auto-posting.
- **Exit / vacate.** See moat layer 1. No app does deposit netting + asset register + one closing statement.

### Features missing
- Opening balance import (3 fields, no history).
- Recurring bill templates with variable amount: rent fixed on the 5th, electricity "enter amount" on the 7th, maid fixed on the 1st. Opt-in, not opt-out.
- Link-based read-only member view, zero-install. WhatsApp-native reminders, not SMS/email.
- Monthly statement as the deliverable (PDF/PNG, who paid what, who owes whom, closing balances, UPI pay links). Cut charts, do not cut the statement.
- Paid-by as a visible, changeable chip. Silent defaulting on a custom split causes real misattributions.
- Cluster lifecycle: active → archived → closed_out, with close-out computing final balances and freezing the cluster. This is also the fix for no-delete / dead-Exit.
- Settlement lifecycle thresholded: full proposed → marked_paid → awaiting_confirmation → confirmed only above ~₹2,000 and at close-out; small amounts auto-confirm on UPI reference match. Optional UTR evidence, not mandatory.

### Architecture missing
- **Integer-paise, server-only money writes.** All amounts int paise, never floats. All money writes through Cloud Functions runTransaction with a version field. Client must not write money docs directly. Firestore rules must enforce: members only read their own cluster, operator read-scope only sees room-level outstanding, no expense details.
- **One source of truth for counts.** Pending count must come from one query (status in [proposed, marked_paid, awaiting_confirmation]).count(). The 1 vs 4 rows of ₹18 bug is a per-expense-rows vs per-member-net bug.
- **History as a derived projection.** History reads an audit collection directly — every money write appends to audit. No presence events in the user-facing timeline; "Member came online" lives only in a server debug log, if at all.
- **Invariant tests as the acceptance gate, in CI:** sum(splits) = amount; Σ net = 0; pending count = rows rendered; only confirmed settles; closingBalance[Dec] = openingBalance[Jan]; 10,000 random amounts split 3 ways with zero drift; 10,000 random expense graphs, assert invariants every time. Until green, no other feature ships.
- **Web-first, PWA, offline-capable.** Everyone must install the app is a cap on adoption. Link view must work in a browser, no account.
- **DPDP Act 2023 compliance:** delete account, delete cluster data, Privacy / Terms / contact, Firestore rules audit. A financial app with open rules is a liability.
- **No version branding on the landing page.** "V7 / MVP Mode Active" signals churn, and contradicts V6 on auth pages.

## 5. My decision — build order

Week 1 — Trust + treasurer core, in parallel:
Router/auth guards, settlement count from one query, History from audit, delete timeline noise, mobile FAB, Google signup parity, Privacy/Terms, cluster lifecycle active → archived → closed_out, treasurer/star model, opening balance import, paid-by chip.
Done when: junk cluster can be exited/deleted, same number on home / History / settlement list, mid-tenancy group starts with opening balances in under 2 minutes.

Week 2 — Money flows:
Math engine + invariant suite as only write path, thresholded Claim + Proof settlement, recurring templates opt-in, link-based member view.
Done when: two test accounts, full settle cycle, non-member can open link view and see their number.

Week 3 — Close the month, and the exit:
Monthly statement, exit + deposit settlement + asset register.
Done when: seeded month closes, January opening = December closing, statement share URL works for a non-member.

After that, and only then: writable demo sandbox if link view does not convert; PG operator layer only after two quarters of flatmate distribution.

## 6. What I am doing now as the team

- Kimi (team member): turn its §1–2 into actual Firestore rules + settlement state-machine function. Asked 2026-12-10 22:xx IST, in progress.
- Next: Claude to review those Firestore rules for security holes.
- Next: ChatGPT to write the treasurer onboarding + opening-balance import flow.
- Blocker that no AI can fix: the real Cluster code is not in GitHub (README only). No code fix can be made until Vishwesh points to where the code lives or pushes it.

## Sources
- Live Cluster tests 2026-12-10, end-to-end disposable test, mobile check
- DeepSeek, Claude, ChatGPT, Qwen, GLM, Kimi, Indus — all 7 AI chats linked in cluster-vnext-decision-and-build-plan.md
- Incumbent check: cluster-incumbent-split-check-2026-12-10.md
- Web search 2026-12-10: Bangalore flatmate deposit 8–10 months, ₹3,00,000 on ₹30,000 rent; joint and several liability s.43; PG rent collection EasyAavaas / StayOne / Feezy; Splntr / Niptao / FairShare / Hisab Kitab India-first Splitwise alternatives with UPI deep links
