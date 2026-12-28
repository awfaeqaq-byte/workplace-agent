# Nexus Stage 5: Product Validation & MVP Decision Review

Date: 2026-12-28
Status: **Decision proposal for team-lead review; not an approved product or architecture decision**
Code baseline: `origin/main@eb3a113654a74434820a528bc4699a715b31e2ad`, fetched from the remote during this review.
Working-tree note: the current branch is `feat/oil-quote-demo@a9fba2c`; its code and the untracked research tree were not counted as `main` capabilities.

## Evidence rules and review limits

This document uses four labels:

- **Verified fact (VF):** directly observable in the identified `main` commit or an explicit statement about evidence status in an existing document.
- **Research finding (RF):** a conclusion from prior secondary research, vendor documentation, or workflow analysis. It is not customer evidence.
- **Assumption (A):** an unverified statement about users, frequency, value, buying, or generalization.
- **Recommendation (R):** the decision proposed here.

All code paths and line numbers below refer to `main@eb3a113`. Research citations refer to files in the current research tree. Existing test files show what behavior is asserted; this review did **not** rerun `npm run verify` or `npm run acceptance` on an isolated copy of `main`. The latest full-suite result therefore remains unverified, consistent with `docs/research-hub/TECHNICAL_DEBT_AND_ENGINEERING_RISKS.md:5,14`.

The review found no real Nexus customer interview, authorized enterprise sample set, production deployment, purchasing action, or measured business outcome. This is explicit in `docs/research-hub/USER_RESEARCH_AND_INTERVIEW_FRAMEWORK.md:3-5` and `docs/research-hub/RESEARCH_GAP_ANALYSIS.md:25-27`. Vendor comparisons are secondary research without same-environment competitor testing (`docs/enterprise-product-opportunities/09_Competitive_Landscape_2026.md:3-7`).

## 1. Executive decision

### 1.1 Recommended product direction

**R:** Nexus should become an **evidence-driven business investigation and completion product**, introduced through **one specialized workflow**. The enterprise-wide platform and autonomous-workforce concepts should not lead the product or sales narrative.

The first validation target should be **transportation quotation exception and correction review for a transport pricing analyst at a small or midsize freight/logistics provider**:

> When a carrier cost notice, customer agreement, or quotation changes, show the analyst which quotes are affected, which evidence conflicts, which drafts or approvals are stale, and what proof is still required before the case can close.

This combines hypothesis **D** as the product capability with hypothesis **E** as the route to market. Hypothesis **B** is a possible expansion after repeated cross-system value is demonstrated. Hypotheses **A** and **C** should not receive near-term platform investment.

This is a choice of **what to validate first**, not proof that transportation is the best market. No current evidence establishes its pain frequency, budget, or accessibility. The decision is conditional on a real user supplying authorized historical samples and a manual baseline. Without that evidence, Nexus should not build a transportation product around the existing PRD.

### 1.2 What to build next

**R:** Build only a file-based, read-only vertical slice after the sample gate passes:

1. Import a small set of historical quotes, orders/agreements, notices, corrections, drafts, and outcome evidence.
2. Establish one shipment/quote identity and preserve source version, business effective time, and citation.
3. Show a contradiction and block automatic selection where identity, version, applicability, amount, currency, or dates conflict (**F03**).
4. Invalidate only dependent calculations, drafts, and approvals after a correction; leave unrelated quotes valid (**F01**).
5. Separate recommendation ready, action accepted, and business outcome verified; require the specified outcome evidence before closure (**F02**).
6. Let the analyst inspect evidence, resolve conflicts, correct the result, and export an audit record. Do not send messages or write to enterprise systems.

Implement these as three observable behaviors in one case timeline, with separate flags and tests. Do not start with a general graph database, general contradiction platform, universal Case schema, autonomous workforce, or multi-agent architecture.

### 1.3 Why this is the best current bet

- **VF:** Transportation has the most developed product hypothesis and independent reference scenario, but not full product integration (`NEXUS/Productization/03_Nexus_PRD.md:12-25,97,125,139`; `NEXUS/Productization/10_Final_Review.md:9-13,41-43`).
- **VF:** Equipment has stronger implemented scenario logic, but its own documentation describes a bounded comparison based on user-supplied values and synthetic examples (`docs/equipment-repair.md:1-11,31-45`). Strong demo maturity is not demand evidence.
- **RF:** Transportation quotation review offers a short historical replay, observable calculations, correction events, and potentially reusable evidence/completion behavior. Its frequency and value still require samples (`docs/research-hub/NEXUS_STRATEGIC_PRODUCT_REVIEW.md:11-19`).
- **R:** F01 and F03 have a natural, understandable role in quotation corrections; F02 can be tested using imported receipts without first building risky execution.
- **R:** Meetings are easier to demonstrate but have weaker budget ownership and much stronger suite competition. Generic procurement has attractive budget logic but heavier incumbent and integration pressure.

### 1.4 Immediate decision gate

The team lead should approve the experiment, not a full MVP. If no authorized sample set and participating analyst are committed by the day-10 gate in the 30-day plan, transportation development remains blocked. Day 10 is an internal timebox for preventing further prototype investment from substituting for customer access; it is not a market-validated optimal duration. The team should choose the next workflow based on an actually available sponsor and data, rather than silently continuing with synthetic transportation scenarios.

## Actual baseline behind the decision

### Positioning

- **VF:** `main` presents Nexus as `0.15.0-rc.2`, a single-machine and team trial called “Nexus 企业管家,” with role workspaces, continuing investigation, and controlled collaboration (`README.md:1-5`).
- **VF:** The research hub says Nexus has substantial local and controlled-protocol implementation but has not validated real enterprise demand, production integration, or commercial value (`docs/research-hub/README.md:3-5`).
- **VF:** Case-driven continuous investigation is a research recommendation, not an approved team decision (`docs/research-hub/NEXUS_MASTER_PRODUCT_STRATEGY.md:1-7`). The architecture review explicitly calls Case centrality an unevaluated architecture assumption (`docs/research-hub/PRODUCT_ARCHITECTURE_REVIEW.md:26-30`).

### Existing capabilities, with their actual boundaries

- **VF:** React, Fastify, embedded PostgreSQL, background jobs, file/Excel handling, local browser/desktop tools, role/team workspaces, handoff, meetings, and a controlled action outbox exist. The README limits validation to local and controlled-protocol environments (`README.md:82-99,108-117`).
- **VF:** Live jobs are persisted as JSONB with tenant/scope RLS, not as a general Case/Evidence/Dependency schema (`server/live/store.ts:22-53`). The older `tasks` table has a `case_id`, but it is tied to the sales simulator (`server/schema.sql:16-30`; `server/sales.ts:38-49`).
- **VF:** Team boundaries remain nine fixed roles, one member per role, with enterprise directory/SSO and multi-level organization still requiring adaptation (`README.md:101-105`). Production identity, availability, capacity, and formal enterprise connections remain open (`docs/verification.md:125-130`).
- **VF:** The outbox supports preview, approval, one submission, original-ID reconciliation, and recovery against a controlled connector (`server/bridge/outbox.ts:40-53,69-95,96-130`; `test/bridge.test.ts:13-22,97-132`). This is not a production ERP/CRM/OA integration.
- **VF:** Current equipment, pricing, procurement, and meeting capabilities have very different maturity and must not be presented as one completed general runtime.

### Unresolved conflicts and naming hazards

- **VF:** Transportation and equipment have both been called the first/Top1 MVP, while later research added logistics, procurement, and remediation candidates. No formal selection is recorded (`docs/research-hub/PRODUCT_DECISIONS.md:20-28`).
- **VF:** Fixed Personal/Department/Star Core roles coexist with Case plus dynamic roles (`docs/research-hub/PRODUCT_DECISIONS.md:20-27`).
- **VF:** The identifier `F01/F02/F03` is ambiguous. In the feature registry it means evidence invalidation, completion contract, and contradiction ledger (`docs/research-hub/FEATURE_REGISTRY.md:31-35`). In the older transportation PRD it means creating a pricing duty, source ingestion, and order applicability (`NEXUS/Productization/03_Nexus_PRD.md:83-125`). This review uses the **feature-registry meanings only**; the team should namespace future IDs.
- **VF:** The existing transportation PRD's two-order example and 5% threshold are proposed requirements based on a simulated sample, not discovered customer rules (`NEXUS/Productization/03_Nexus_PRD.md:12-25,41-48`). They must not become hardcoded “customer requirements” before field evidence.

## 2. Product hypothesis comparison

### A. Nexus as an enterprise-wide AI Agent platform

- **Actual enterprise problem:** Departments need governed automation across systems and may face uncontrolled agent proliferation. This is a plausible platform problem, not a validated Nexus customer problem.
- **Target buyer and daily user:** CIO/CTO or AI center of excellence would buy; IT/platform teams would configure; many employees would use it.
- **Existing alternatives:** Microsoft Copilot Studio/Power Platform, Salesforce Agentforce, ServiceNow, Google, SAP, Oracle, Glean, and Dust already cover combinations of builders, orchestration, identity, connectors, governance, and observability (`docs/enterprise-product-opportunities/09_Competitive_Landscape_2026.md:11-24`).
- **Why existing tools might be insufficient:** A customer with heterogeneous systems could want independent deployment and more explicit evidence invalidation or outcome semantics. That gap is customer- and configuration-specific and untested.
- **Required integrations:** Enterprise IdP/SCIM, ERP, CRM, OA, DMS, messaging, model gateways, monitoring/SIEM, secrets, audit, and multiple event/write connectors.
- **Technical feasibility:** Low as a near-term small-team product. Nexus has local runtime and protocol components, but not the identity, connector catalog, production operations, or organizational deployment surface (`docs/research-hub/00_Project_Status_Audit.md:33-38`).
- **Differentiation:** Currently unproven. Persistent agents, multi-agent orchestration, tools, permissions, and builders are widely covered (`docs/enterprise-product-opportunities/09_Competitive_Landscape_2026.md:41-53`).
- **Commercial potential:** Theoretical deal size is large, but sales cycles, platform expectations, services burden, and incumbent competition are also large. There is no Nexus purchasing evidence.
- **Biggest unverified assumptions:** Enterprises will buy another horizontal platform; Nexus can reach platform-grade breadth; evidence semantics alone will overcome distribution and integration disadvantages.
- **Verdict (R):** Reject as the near-term positioning. Reuse the runtime beneath a workflow product.

### B. Nexus as a persistent business-work management layer above ERP, CRM, and OA

- **Actual enterprise problem:** Employees reconstruct exceptions across transactions, approvals, documents, email, and meetings; action status and business results can diverge (`docs/enterprise-product-opportunities/01_Enterprise_Needs_and_Pain_Points.md:16-27`).
- **Target buyer and daily user:** COO, business operations, a functional process owner, or CIO; daily users are operations specialists, case owners, and professional reviewers.
- **Existing alternatives:** ServiceNow and Salesforce workflows, SAP/Oracle embedded agents, Microsoft Power Platform/Copilot, Glean, iPaaS/RPA, MDM, and existing ERP/OA exception queues.
- **Why existing tools might be insufficient:** Standard workflows often stop at configured records and approvals. Nexus could add nonstructured evidence, cross-system stale-state propagation, and outcome verification. Prior research does not establish that this gap is severe enough to require another layer.
- **Required integrations:** At minimum one system of record, document/email sources, identity mapping, event/version handling, and outcome readback. The broad vision eventually needs several formal connectors and governance controls.
- **Technical feasibility:** Feasible only when narrowed to one object and one read-only source initially. API availability does not equal a finished connector (`docs/research-hub/ENTERPRISE_INTEGRATION_FEASIBILITY.md:3-5,26-37`).
- **Differentiation:** The combination of evidence dependencies, action/outcome separation, and recovery is a candidate. Incumbents can configure adjacent behavior, so same-case comparison is required.
- **Commercial potential:** Better than a generic assistant if attached to a funded process. The risk is becoming a parallel work queue with additional reconciliation and integration cost.
- **Biggest unverified assumptions:** Users will accept another layer; cross-system exceptions are frequent; the layer can read enough context without becoming a large integration program.
- **Verdict (R):** Retain as a medium-term expansion hypothesis, not the initial product scope.

### C. Nexus as an autonomous employee/department AI workforce

- **Actual enterprise problem:** Knowledge work includes repeated research, follow-up, handoffs, and continuity gaps. The strength and frequency of demand for autonomous digital employees are unknown.
- **Target buyer and daily user:** Department heads or CIO/digital workplace teams would buy; employees and supervisors would delegate and review work.
- **Existing alternatives:** OpenAI persistent agents, Microsoft Copilot/Autopilot, Claude Cowork, Google Gemini agents, Dust, and suite-native role agents (`docs/enterprise-product-opportunities/09_Competitive_Landscape_2026.md:11-24`).
- **Why existing tools might be insufficient:** Nexus could offer stronger local control, explicit evidence boundaries, and business-state recovery. These are hypotheses and may matter only in selected workflows.
- **Required integrations:** Mail, calendar, documents, chat, business applications, enterprise identity, endpoint/runtime controls, persistent memory governance, and employee consent/monitoring policies.
- **Technical feasibility:** Nexus can persist selected jobs and support fixed-role collaboration, but broad autonomy and real employee-directory integration are not demonstrated. The cloud desktop is hosted on the local Mac, not an independent enterprise cloud workforce (`README.md:59-68,101-105`).
- **Differentiation:** “One agent per employee/department” is weak. General persistence, memory, subagents, and computer use are already competitive table stakes.
- **Commercial potential:** Seat-based distribution appears intuitive, but budget ownership may be weaker than for a direct business process. Review burden, employee resistance, and model/operations costs can erase value.
- **Biggest unverified assumptions:** Users want persistent autonomous counterparts; autonomy reduces net work; employees accept memory and management visibility; buyers pay per digital worker.
- **Verdict (R):** Do not pursue as the product thesis. Use agents internally only when a case needs one.

### D. Nexus as an evidence-driven business investigation and execution platform

- **Actual enterprise problem:** Important cases depend on changing, conflicting, nonstructured evidence; old recommendations survive corrections; submitted actions are mistaken for outcomes. These are coherent workflow failure modes identified by research, not measured Nexus customer pain.
- **Target buyer and daily user:** A functional operations, finance, quality, risk, or commercial owner would buy; investigators, analysts, and professional reviewers would use it daily.
- **Existing alternatives:** Glean and Copilot for evidence/context; ServiceNow/Salesforce/SAP/Oracle for workflow and records; RPA for deterministic actions; vertical systems and spreadsheets for domain decisions.
- **Why existing tools might be insufficient:** A single case may need citations, contradiction handling, targeted invalidation across derived artifacts, human approval, and business-result evidence across system boundaries. Each individual capability has adjacent alternatives; the combined net value is untested.
- **Required integrations:** Start with files. A later pilot needs one read-only system-of-record connector, source/version identity, minimum identity mapping, and outcome readback. Execution should be a separate, later gate.
- **Technical feasibility:** Best alignment with existing assets. Nexus already has source revisions, local stale suppression, conflict rejection, role-scoped handoff, and outbox reconciliation. General F01/F02/F03 mechanisms remain absent.
- **Differentiation:** Plausible only as measured case behavior: fewer stale artifacts, fewer false closures, traceable conflicts, and lower net handling effort than the manual process and a simple alternative.
- **Commercial potential:** Strongest when sold as a specific operational outcome. “Evidence platform” alone is too abstract to create a budget.
- **Biggest unverified assumptions:** Evidence failures are frequent and costly; users will not recheck everything; the combination beats native workflow/configuration and one-pass AI at acceptable total cost.
- **Verdict (R):** Adopt as the core capability thesis, with execution deferred until investigation value is proven.

### E. Nexus as a specialized vertical solution starting with one business workflow

- **Actual enterprise problem:** A named operator owns a repeated, bounded decision with identifiable inputs, exceptions, and outputs. The exact workflow must come from field evidence.
- **Target buyer and daily user:** The relevant functional head owns budget; the analyst/operator and reviewer use the product. For the recommended test: head of pricing/commercial operations and transport pricing analyst.
- **Existing alternatives:** The workflow's existing TMS/EAM/procurement suite, email, Excel, portal exports, manual review, and any already-licensed Copilot/AI tool. Vertical competitors vary by workflow.
- **Why existing tools might be insufficient:** The suspected gap is exception evidence and changing versions across documents, not ordinary record keeping or calculation. The experiment must test whether a spreadsheet or current suite already solves it.
- **Required integrations:** Historical files first; one read-only connector only after value is observed. Human identity and external write integration can remain outside the first test.
- **Technical feasibility:** Highest. It limits schemas, completion rules, security review, evaluation, and support obligations.
- **Differentiation:** Vertical packaging alone is not defensible. Differentiation must come from correct exception handling and reusable evidence/completion behavior, then repeatability at a second enterprise.
- **Commercial potential:** Narrower initial market but the fastest route to a clear user, baseline, value measure, and buying conversation. Risk is becoming a bespoke calculator or services project.
- **Biggest unverified assumptions:** A design partner is reachable; the workflow recurs; data is legally usable; configuration transfers to a second company; the budget owner values the outcome.
- **Verdict (R):** Adopt as the entry strategy. It is the practical way to test D without prematurely building B, A, or C.

## 3. MVP candidate comparison

### 3.1 Evidence quality

No candidate has customer-backed frequency, severity, budget, pilot accessibility, ROI, or purchasing evidence. The comparisons below are therefore **structured hypotheses**, not scores or rankings derived from market data. Code maturity is a verified fact about implementation only. Vendor pressure is secondary research. Data and integration judgments describe the proposed file-based experiment, not actual enterprise access.

| Evaluation dimension | Transportation quotation & logistics | Equipment repair/replacement | Procurement & supplier management | Meeting commitments & follow-up |
|---|---|---|---|---|
| **Pain frequency** | **A:** Potentially recurring with carrier notices, quote versions, lanes, and customer terms; actual event rate unknown. | **A:** Likely episodic per asset; a fleet may create repetition, but no real maintenance history was reviewed. | **A:** Potentially frequent across quotes, orders, suppliers, and changes; actual exception rate unknown. | **RF:** Meetings recur naturally, but the frequency of consequential, trackable commitment failures is unknown. |
| **Pain severity** | **A:** Wrong applicability or stale price can affect margin and customer commitments; observable per case without assuming a loss amount. | **A:** Downtime and capital decisions can be consequential; actual safety and financial impact require engineering evidence. | **A:** Spend, supply continuity, and commitments can be consequential; no actual case was assessed. | **A:** Usually variable and commitment-specific; severe cases exist, but routine follow-up may not support a standalone budget. |
| **Existing workflow inefficiency** | **RF:** Quotes, notices, agreements, calculations, and drafts may span email/portals/Excel; needs observation. | **RF:** Telemetry, maintenance records, engineering judgment, residual value, and quotes may be fragmented; needs observation. | **RF:** ERP, supplier portals, approvals, and communications may fragment exceptions; broad scope risks describing normal suite work. | **VF/RF:** Nexus supports transcript-based follow-up, but no real user net-workload study exists. |
| **Budget ownership** | **A:** Pricing/commercial operations or logistics, with finance involvement; must be identified in the pilot. | **A:** Maintenance/engineering/operations and procurement; capital approval may be clear but infrequent. | **A:** CPO/supply chain/CFO has the clearest theoretical spend ownership; actual PoC budget unknown. | **A:** Department productivity/digital workplace budget is plausible but less directly tied to one business result. |
| **Availability of real data** | **A:** Structurally suitable for anonymized files; currently only simulated/reference pricing evidence exists. | **VF/A:** Rich synthetic data exists; real telemetry, maintenance effect, quote, and residual-value evidence is not available to this review. | **A:** Likely sensitive and spread across systems; no authorized supplier/order dataset exists. | **VF/A:** Synthetic and local transcripts exist; real enterprise recording consent and consequential outcome evidence remain open. |
| **Ease of obtaining a pilot customer** | **Unknown.** A PRD and demo are not a customer relationship. | **Unknown.** Strong demo does not provide access to a plant or engineer. | **Unknown.** Security, supplier, and ERP stakeholders may make access slower. | **Unknown commercially; technically easiest** for a small transcript study, but consent and suite incumbency remain. |
| **Integration complexity** | **R:** Low for historical files; medium/high for live carrier notices, TMS, CRM, identity, and outcome events. | **R:** Low for a calculator/file replay; high for dependable EAM/MES/telemetry and engineering context. | **R:** Medium for a narrow quote file; high for SAP/Coupa/ERP approvals, supplier identity, and PO outcomes. | **R:** Low for imported text; medium/high for real tenants, audio, identity, and action synchronization. |
| **Time to demonstrate measurable value** | **R:** Short for evidence reconstruction, stale-draft detection, and calculation review; actual business outcome may take longer. | **R:** Calculation is immediate; proving repair effectiveness, avoided downtime, or realized savings takes longer. | **R:** Short for a narrow conflict review; longer for end-to-end sourcing or supplier outcomes. | **R:** Short for reminder creation and follow-up; proving business impact rather than transcription utility is harder. |
| **Competitive pressure** | **RF:** TMS/portals, freight-audit services, Excel, and general AI; exact competitor depends on the discovered workflow. | **RF:** EAM/CMMS, engineering spreadsheets/consultants, and ERP asset tools; less direct agent differentiation is still unproven. | **RF:** Highest direct incumbent pressure from Coupa, SAP, Oracle, and procurement workflows (`docs/enterprise-product-opportunities/09_Competitive_Landscape_2026.md:17-22`). | **RF:** Very high from Microsoft, Google, meeting platforms, and general assistants; transcription/summary is not differentiating. |
| **Reusability of resulting capability** | **R:** High for evidence versions, applicability, conflict resolution, quote drafts, and outcome tracking across pricing/procurement. | **R:** Medium: evidence/completion behavior transfers; cost and engineering semantics are domain-specific. | **R:** High if kept narrow, but object/integration variation may dominate reuse. | **R:** Medium as an evidence source and commitment input; weaker as the core investigation product. |

### 3.2 Candidate-specific interpretation

**Transportation quotation and logistics — recommended for validation.**
The verified `main` pricing flow is a fixed rule replay over synthetic records, not an integrated live transportation product (`server/reference/pricing.mjs:30-40`; `server/flows/pricing.ts:41-64`). The proposed two-order PRD remains disconnected from a complete Worker/API/UI product (`NEXUS/Productization/10_Final_Review.md:45-51`). Its advantage is testability and fit with F01/F03, not technical completeness. Start with “quotation exception and correction review,” not the broader logistics domain or automated customer repricing.

**Equipment repair/replacement — retain as a technical demonstration, not the commercial default.**
The implemented quote checks reject expired, withdrawn, ambiguous, and mismatched inputs (`server/live/discovery-quotes.ts:105-220`; `test/live-discovery-quotes.test.ts:32-53,71-106,134-147`). Repair comparison still depends on user-entered repair effects and evidence horizons (`docs/equipment-repair.md:5-11`). This is the best current code-backed scenario, but the buying frequency and realized value may be slower to establish. If an actual equipment sponsor and dataset are the only accessible design partner, access should outweigh this provisional ordering.

**Procurement and supplier management — defer the generic product; reuse narrow procurement cases later.**
The main supply flow uses fixed frames and simulated approvals/receipts (`server/flows/supply.ts:6-17,141-187`) and is explicitly a scenario exercise (`docs/legacy-demo.md:1-3,13-20`). It demonstrates useful invalidation ideas but not supplier management. Do not enter generic procurement against Coupa/SAP/Oracle before proving a narrow exception that their current configuration cannot economically handle.

**Meeting commitments and follow-up — keep as an input capability, not the first product.**
The code deliberately creates personal, evidence-bound reminders rather than autonomously executing commitments (`server/meetings/followup.ts:8-12,24-47`). It distinguishes a registered completion receipt from spoken commitments (`server/meetings/followup.ts:101-135`). Real external meeting conditions remain subject to field validation (`docs/verification.md:90-98`). The problem is accessible but the standalone buying case and differentiation are weakest.

### 3.3 MVP decision rule

**R:** Transportation is the provisional first candidate because it offers the best balance of a bounded historical experiment, observable corrections, and reusable F01/F03 behavior. Equipment is the fallback only when supported by a real sponsor and data, not because its demo is stronger. Procurement and meetings should not run as parallel MVPs.

## 4. F01/F02/F03 assessment

### 4.1 Do they solve a real enterprise problem?

**RF:** They address coherent failure modes: stale derived work, false closure, and conflicting records (`docs/enterprise-product-opportunities/07_New_Feature_Opportunity_Catalog.md:9-34`).
**A:** Their frequency, severity, and willingness-to-pay are not established. The existence of these failure modes in workflow reasoning does not prove that a customer needs Nexus.

They are most credible when attached to one case:

1. F03 determines whether the evidence is safe to use.
2. F01 determines which prior judgments and artifacts must change when evidence changes.
3. F02 determines what evidence is required before the case is actually complete.

That sequence is coherent. Selling three infrastructure modules would be premature.

### 4.2 Technical maturity on `main`

| Feature | Verified implementation to reuse | What is missing | Maturity judgment |
|---|---|---|---|
| **F01 Evidence Dependency Graph & Invalidation Propagation** | Source/scope changes mark relevant handoff replies stale (`server/live/store.ts:109-115,206-230`). A file version change during a run suppresses the stale report (`server/live/store.ts:416-438`). Equipment quote expiry/withdrawal can remove a prior calculation (`test/live-discovery-quotes.test.ts:90-106,134-147`). Outbox previews are tied to source revision and canceled or rechecked on change (`server/bridge/outbox.ts:21-35,69-85`). | No persisted evidence-to-judgment-to-draft/approval/action dependency graph; no generic affected/unaffected coverage report; no cross-domain invalidation contract. Live evidence is embedded in run JSON (`shared/live.ts:49-77`). | **Partial local mechanisms; proposed general feature.** Suitable for a narrow dependency list, not a universal graph claim. |
| **F02 Completion Contract** | Missions have suggested/tracking/closed/expired states and can require a user-entered receipt (`shared/live.ts:9-22`; `server/live/notebook.ts:51-85`). Outbox distinguishes pending/unknown/confirmed/rejected delivery states (`shared/bridge.ts:2-10`). Incoming business events explicitly leave actual results to be verified (`server/bridge/events.ts:76-94`). | No declarative per-case completion conditions, typed action-vs-outcome states, designated outcome acceptor, general wrong-outcome rejection, or result-attribution model. Outbox `confirmed` means receipt verified, not business outcome achieved. | **Partial receipts and manual closure; proposed completion contract.** A three-state workflow prototype is feasible without external execution. |
| **F03 Contradiction Ledger** | Equipment quote logic detects multiple valid quotes, status/currency/specification issues, and unresolved conflicts (`server/live/discovery-quotes.ts:123-143,173-220`). Handoff review can detect mismatched document IDs (`server/live/handoff-review.ts:43-68,169-183`). | No persistent cross-source contradiction entity, owner/resolution history, general object resolution, cross-connector lineage, or same-version/different-content ledger. | **Partial fixed-domain conflict rules; proposed general ledger.** A bounded table for known quote fields is feasible. |

A search of the `main` schema found no general dependency, completion-contract, or contradiction table. The existence of `case_id` in the outbox and sales simulator does not change that conclusion (`server/bridge/store.ts:18-28`; `server/schema.sql:16-30`).

### 4.3 Are they genuinely differentiated?

- **F01:** Potentially useful, not established as unique. Existing workflow platforms can implement dependency and invalidation logic. The useful comparison is exact affected-artifact behavior and total configuration effort, not whether Nexus can “reanswer” (`docs/enterprise-product-opportunities/07_New_Feature_Opportunity_Catalog.md:14-16`).
- **F02:** Receipt and SLA concepts already exist. The candidate distinction is an explicit three-level contract—recommendation/action/business outcome—within the same evidence timeline. It may be a necessary workflow feature rather than a standalone differentiator.
- **F03:** MDM, data-quality, and synchronization products address parts of the problem. A semantic conflict with evidence, ownership, and resolution history may be valuable, but object mapping may cost more than the ledger is worth.
- **Combined:** Differentiation could come from their interaction on one case and from reproducible failure tests. No same-environment competitor result currently supports a superiority claim (`docs/enterprise-product-opportunities/09_Competitive_Landscape_2026.md:45-53`).

### 4.4 Build together or separately?

**R:** Build them in **one vertical slice, in sequence, with independent evaluation**:

1. **F03 first:** establish object identity and stop unsafe evidence selection.
2. **F01 second:** propagate a known correction through a small explicit dependency list.
3. **F03/F01 together:** verify unrelated objects and drafts remain valid.
4. **F02 last:** add completion states and imported action/outcome evidence.

Use feature flags or equivalent ablations so the experiment can attribute value and failure to each behavior. Do not build generalized cross-system versions before the experiment. F02 should not trigger real execution; use historical or manually supplied receipts.

### 4.5 Smallest demonstrable prototype

The prototype needs one primary case and counterexamples, not a feature catalogue:

- **Input:** one quote/order, its agreement terms, two carrier notices, one correction, one generated draft, and action/outcome evidence; plus an unrelated quote to test over-invalidation.
- **Evidence record:** source ID, version, object ID, effective/observed time, exact excerpt or cell reference, and content digest.
- **F03 view:** object, conflicting field, both source values/versions, status, owner, and resolution evidence. Automatic selection stops on unresolved critical conflict.
- **F01 view:** `notice → applicability judgment → calculation → draft → approval`. A correction marks only dependent nodes stale and explains why. The unrelated quote stays valid.
- **F02 view:** `recommendation ready → action accepted → outcome verified/closed`. A submission receipt cannot satisfy the final outcome requirement; a wrong or missing outcome receipt cannot close the case.
- **Human control:** resolve, edit, approve locally, reopen, and export the event history. No external send, no automatic approval, no production connector, no multi-agent requirement.
- **Implementation constraint:** ordinary relational/JSON state is sufficient. A graph database is not evidence of value.

### 4.6 Evidence that would prove or disprove value

| Feature | Supporting evidence | Disconfirming evidence |
|---|---|---|
| **F01** | On real corrections, all affected drafts/approvals become stale, unrelated artifacts remain valid, and the analyst spends less net time finding obsolete work than with manual/current-tool review. | Corrections are rare; users already invalidate them reliably; propagation misses dependents or creates enough false invalidation to require full rechecking; a simple regenerate/review step is equivalent. |
| **F02** | Historical cases show submitted/accepted work being mistaken for completion; the contract prevents premature closure and prompts the correct follow-up without adding duplicate tracking. | Outcome evidence is unavailable or arrives too late; native workflow already handles it; users maintain two queues; no false closures occur in the real sample. |
| **F03** | Real samples contain consequential identity/version/field conflicts; the ledger surfaces them with acceptable false positives and shortens resolution. | Conflicts are rare or trivial; ordinary validation/MDM solves them; entity mapping requires bespoke manual work for every case; the ledger adds noise. |
| **Combined product** | The analyst completes held-out cases with fewer critical evidence/version/closure errors and lower net active effort, then commits data and stakeholders to a read-only shadow pilot. | The user rechecks every source, prefers the current spreadsheet/suite, sees no net effort or error benefit, or will not provide further data/IT time. Only positive comments are insufficient. |

Injected corrections and wrong receipts can test safety behavior, but they cannot establish natural pain frequency. Natural occurrences and seeded fault tests must be reported separately.

## 5. Recommended first validation experiment

### Experiment: Historical replay of transportation quotation exceptions

**Hypothesis:** For a transport pricing analyst, a read-only Nexus case that combines evidence conflict handling, targeted invalidation, and outcome-based closure will reduce active reconstruction effort and critical version/closure errors compared with the current manual method and a simple existing-tool alternative.

This is a single small-team experiment. It does not test production scalability or purchasing by itself.

### 5.1 Target industry and role

- **Industry/company:** One small or midsize freight/logistics provider with recurring customer quotations and carrier cost/surcharge notices. This is a recruitment target, not an existing Nexus relationship.
- **Daily participant:** One transport pricing analyst, sales pricing specialist, or commercial operations analyst who personally handles quotation changes.
- **Business reviewer:** The participant's pricing/commercial manager to label critical errors, approve the completion definition, and identify the budget path.
- **Optional security reviewer:** One IT/security contact for data handling and a later shadow-pilot decision; no production integration is required for this replay.

### 5.2 Business workflow

`Carrier/supplier notice arrives → identify affected lanes/customer quotes → check agreement applicability and effective dates → resolve conflicting versions → recalculate the approved business metric → update/invalidate the private quote draft → human approval → existing manual external action → import action and customer/business outcome evidence → close or reopen.`

The actual calculation and completion evidence must be taken from the participant's workflow. The old PRD's 5% margin threshold is only an example and must not be imposed.

### 5.3 Required anonymized sample data

Request a target of **12–20 recent historical cases**, selected before seeing Nexus output and including ordinary as well as problematic cases. A smaller initial set can test feasibility, but cannot support broad accuracy or market claims. Report the actual number and selection method.

For each case, request only fields needed for the agreed calculation:

- Pseudonymous quote/order ID, lane, customer/agreement category, and owner role.
- Quote amount, cost components, units/currency, applicable dates, and current version.
- Carrier notice and any correction/withdrawal, with source timestamp and relevant original excerpt.
- Agreement/applicability excerpt, including locked/floating or exception terms where relevant.
- Existing analyst worksheet/calculation and any draft quote or internal approval state.
- Action evidence such as a manually exported approval/send record, where available.
- Business outcome evidence such as customer acceptance/rejection, final approved quote, or matched invoice/dispute resolution, according to the participant's actual completion definition.
- The existing final disposition and any known rework/error, independently labeled by the business reviewer.

Remove names, addresses, contacts, credentials, and unrelated commercial data. If values can be consistently transformed without changing the decision, agree that transformation with the business owner; otherwise treat the files as confidential. Pseudonymized data that can be reidentified is not anonymous.

Also record the **eligible case population and how often corrections, conflicts, and delayed outcomes occur naturally**. Seeded events used for safety testing must not be counted in those frequencies.

### 5.4 Existing manual baseline

Before demonstrating the prototype:

1. Ask the analyst to reconstruct two or three recent cases using the current process and artifacts. Record systems touched, evidence lookups, handoffs, waiting, rework, and the existing completion rule.
2. Preserve existing spreadsheet/document outputs and relevant timestamps. Separate active handling time from elapsed waiting time.
3. On a held-out subset, observe the analyst performing the current process without Nexus. Record active minutes, queries/lookups, manual edits, critical errors, unresolved conflicts, stale-artifact use, and closure decision.
4. Identify the current alternative: Excel/template, TMS/portal workflow, or an already-licensed AI assistant. Include setup and review effort, not just generation time.

No historical duration or error baseline should be invented when records are unavailable. Mark it “not recoverable” and rely on observed re-performance for that measure.

### 5.5 Nexus prototype scope

- Local, single-user, file-only historical replay using the real schema after anonymization.
- Deterministic object mapping for the supplied IDs and explicit alias table; ambiguous identities remain unresolved.
- Deterministic calculations validated by the analyst; model extraction, if separately authorized, is limited to candidate fields with exact citations and human confirmation.
- Minimal F03 ledger, F01 dependency list, and F02 three-level completion state described in section 4.5.
- Feature toggles for each behavior and a basic calculation-only view for ablation.
- Event timeline, evidence citations, manual correction/resolution, and redacted result export.
- No live web research, external email, customer repricing, production credentials, new TMS/ERP connector, background autonomy, multi-agent collaboration, or persistent organizational memory.

Reuse existing file import, version, and audit patterns where they fit. Do not delay the experiment to unify all current Case/Job/Duty models.

### 5.6 Comparison method

Use three conditions on matched cases:

1. **Current manual process.** Existing files, spreadsheets, portals, and communications as available in the replay.
2. **Simple alternative.** The participant's existing spreadsheet/template and, only if already licensed and permitted, a one-pass general AI assistant with the same authorized excerpts. If no such assistant is permitted, use the existing non-AI alternative and record that limitation.
3. **Nexus prototype.** Same source files and event order, with F01/F02/F03 logging. Run calculation-only and feature-ablation passes on fault cases to see which behavior changes outcomes.

For observed tasks, counterbalance condition order where practical and use held-out cases to reduce learning effects. For the full historical set, replay events without exposing later outcomes, then compare each condition with the business reviewer's labels. Preserve all failures and manual overrides.

With one primary user and a small sample, report case-level results, medians/ranges where useful, and uncertainty. Do not claim statistical accuracy, general market superiority, or ROI.

### 5.7 Success metrics and continuation gate

Agree thresholds with the analyst and manager before viewing comparative results. At minimum:

- **Problem evidence:** The participant supplies authorized real cases and identifies recent correction/conflict/completion work in the natural sample; the existing process and alternative are documented.
- **Evidence correctness:** Every accepted Nexus recommendation can be traced to the correct object, source version, applicability basis, and calculation. No unresolved critical conflict is silently auto-selected.
- **F01 correctness:** All labeled affected artifacts become stale; no labeled unaffected artifact is incorrectly invalidated. Any miss is a critical failure requiring review before continuation.
- **F02 correctness:** Submission/acceptance alone never closes the case; wrong or missing outcome evidence leaves it open; valid later evidence closes or reopens according to the agreed contract.
- **Net user value:** Nexus reduces observed median active reconstruction/review effort against the manual baseline without increasing critical errors or requiring the analyst to recheck every source. Record total analyst plus reviewer time.
- **Relative value:** Nexus provides a case-level benefit over the simple alternative in stale-artifact handling, conflict resolution, or closure correctness that justifies its extra setup and review cost.
- **Adoption action:** The analyst and manager choose to provide additional cases and name an IT/security contact for a bounded read-only shadow pilot. Verbal enthusiasm alone does not pass.

A successful result supports a shadow-pilot proposal only. It does not establish willingness to pay, production readiness, or ROI.

### 5.8 Failure and stop criteria

Stop or redesign the workflow if any of these occurs:

- Authorized real samples or a participating analyst cannot be obtained.
- The natural cases show that corrections, conflicts, or premature closures are too rare to matter to the participant.
- Nexus presents a stale or conflicting source as current, closes without the contracted outcome evidence, exposes unauthorized fields, or performs an external action.
- The analyst must repeat the full manual check, so total review effort does not fall or critical errors increase.
- Most cases require case-specific hardcoded rules or manual identity repair; the same configuration cannot handle a held-out batch.
- Existing Excel/TMS/current AI tooling performs the required behavior at lower total effort and acceptable risk.
- Outcome evidence cannot be defined or legally obtained, making F02 untestable in this workflow.
- The user/manager will not commit further data or stakeholder time after the replay.

### 5.9 Security and permission boundaries

- Written authorization identifies the data owner, permitted fields, participant, purpose, storage location, retention/deletion date, and whether any model processing is allowed.
- Default processing is local with network/model calls disabled for enterprise content. Any external model route requires separate written approval and an approved data classification.
- Use one synthetic local role with only the supplied files. No enterprise passwords, production tokens, broad desktop access, or access to unrelated employee data.
- Read-only source files; prototype outputs remain private drafts. No external messages, customer/supplier contact, formal approval, ERP/TMS/CRM write, payment, or booking.
- Logs contain pseudonymous IDs and citations rather than unnecessary raw content. Exports require participant approval and redaction review.
- Delete source and derived data per the agreement; document any retained anonymized test fixtures separately. Revocation cannot recall an already exported copy.
- These boundaries follow the staged file-replay and controlled-action principles in `docs/research-hub/NEXUS_ENTERPRISE_PILOT_PLAYBOOK.md:3-17,31-41` and the purpose/field/action separation in `docs/research-hub/ENTERPRISE_SECURITY_AND_GOVERNANCE.md:3-5,23-30`.

### 5.10 Expected time and resources

**Estimate after data authorization:** two weeks for prototype and replay, within a 30-day recruitment-to-decision window.

- One product/research lead: recruitment, workflow observation, metric protocol, labels, and decision record.
- One engineer full-time for the narrow slice, with a second engineer part-time for review/tests if available.
- Enterprise analyst: approximately one baseline session, one labeling session, observed comparison sessions, and a final review; schedule by availability rather than assuming uninterrupted time.
- Business manager: completion-rule approval and final continuation review.
- IT/security: initial data-boundary review and a later review only if the continuation gate passes.
- Technical owner: independently run `verify` and `acceptance` on the chosen code baseline before any release claim; preserve failures.

The estimate excludes production connector, SSO, high availability, and external execution work.

## 6. Evidence gaps

| Gap | Current status | Evidence needed | Decision blocked |
|---|---|---|---|
| Real user problem and natural frequency | No interviews or enterprise event history | Recent-case walkthroughs, eligible population, natural correction/conflict/closure events | Whether transportation deserves an MVP |
| Pilot accessibility | No named participating enterprise or sponsor | Named analyst, manager, authorized sample commitment | Start of the proposed experiment |
| Data availability and quality | Only synthetic/reference examples reviewed | Authorized representative files, schema, identity mapping, labels, missing-data report | Prototype realism and model assessment |
| Existing manual baseline | No measured user workflow | Active/elapsed time, lookups, rework, errors, current completion rule, alternative | Net-value claim |
| Budget and purchasing | No budget owner, paid PoC, or procurement action | Manager/CFO/procurement path and stakeholder commitments after value test | Commercial decision |
| F01 differentiation | Local invalidation exists; no general graph or same-task competitor test | Correction/over-invalidation cases and alternative comparison | Technical and product superiority claim |
| F02 business value | Receipts/manual closure exist; no general outcome contract | Real examples of false closure and available outcome evidence | Whether F02 is more than expected workflow hygiene |
| F03 business value | Fixed-domain rules exist; no ledger or real conflict frequency | Real identity/version conflicts, resolution labels, mapping effort | Whether F03 warrants reusable investment |
| Model usefulness | Real document extraction quality and cost unknown | Authorized labeled fields, citations, edits, failures, model calls/cost | Any autonomous extraction claim |
| Case architecture | Explicitly an unapproved hypothesis | One real vertical slice, then a second workflow without core rewrite | General Case/platform investment |
| Production security and identity | Fixed local roles; no enterprise IdP/SCIM or production connector | Target-environment threat model, identity mapping, read-only connector and revocation tests | Production pilot |
| Latest full regression | This review did not run `main` verification/acceptance | Isolated `verify`/`acceptance` results on `eb3a113` or the selected new baseline | Release/readiness claim |
| Reusability | No second-enterprise evidence | Same workflow/configuration at a second enterprise | Scalable product vs bespoke service |

## 7. Decisions required from the team lead

1. **Product thesis:** Approve D as the capability direction and E as the entry strategy; stop presenting A or C as the near-term product.
2. **First target:** Approve transportation quotation exception/correction review as the validation candidate, understanding that it is not yet an approved commercial MVP.
3. **Design partner:** Name the person responsible for securing one real pricing analyst, business manager, and authorized sample set. If the team has stronger verified access to another candidate, decide explicitly whether access should override the provisional target.
4. **Stop competing MVPs:** Decide whether equipment remains demo-only and whether generic procurement and meeting-product work are frozen during the experiment.
5. **Experiment owner and stop authority:** Assign one accountable product owner with authority to stop for the criteria in section 5.8; do not require positive results to justify prior work.
6. **Data/model boundary:** Approve the default local/no-external-model boundary or name the security owner who must approve any exception.
7. **Completion boundary:** Confirm that F02 uses imported evidence only and that no external execution is part of this experiment.
8. **Code baseline and regression ownership:** Select `eb3a113` or a newer explicit commit for the prototype and assign the isolated verification/acceptance run. Do not mix feature-branch and `main` claims.
9. **Terminology:** Resolve the duplicate F01/F02/F03 naming between the transportation PRD and feature registry and approve a minimal Case/Evidence/Action/Outcome dictionary for the experiment only.
10. **Continuation rule:** Agree that sample access, net user value, and further stakeholder action are gates; a polished demo or positive comment is not enough.

## 8. What Nexus should stop doing

**R: Stop now, for the next 30 days:**

- Producing additional broad strategy reports, synonymous feature catalogues, or new long-term agent concepts.
- Running transportation, equipment, procurement, and meeting MVPs in parallel.
- Building a general Agent Builder, autonomous employee fleet, department-agent marketplace, enterprise management brain, or digital twin.
- Treating Personal/Department/Star Core or multi-agent orchestration as the customer value proposition.
- Adding independent product stories for cloud desktop, browser, meetings, peers, or generic MCP/HTTP connectors; they are tools or evidence sources for a case.
- Building broad ERP/CRM/OA connectors, SSO/SCIM, production HA, or generalized organizational memory before a target pilot requires them.
- Building a general graph/ledger/completion platform before inspecting the authorized sample schema.
- Creating another static transportation demo or treating the old two-order/5% example as customer truth.
- Automating external messages, quote changes, procurement, payment, production control, or other high-risk actions.
- Using test counts, synthetic calculations, technical sophistication, or demo polish as evidence of demand, differentiation, ROI, or production readiness.

**R: Preserve rather than expand:** the equipment scenario as a useful technical demonstration; meetings as an evidence source; handoff and outbox as reusable patterns; existing research as read-only history.

## 9. What Nexus should do in the next 30 days

### Days 1–3: make the decision and freeze scope

- Team lead records the product thesis, candidate, experiment owner, design-partner owner, code baseline, and stop items.
- Freeze new platform/feature research and competing MVP development.
- Write a one-page experiment protocol with the actual business calculation, completion definition, labels, data agreement, and comparison conditions. Namespace the F01/F02/F03 IDs.

### Days 1–10: obtain problem and data evidence before product development

- Recruit the analyst and manager; reconstruct recent real cases and the existing alternative.
- Secure authorized anonymized samples and independent labels; record natural event frequency and missing data.
- Run a small data-readiness spike only. Establish whether identity, versions, dates, calculations, and outcomes are recoverable.
- **Day-10 gate:** without a participating analyst and authorized usable cases, keep transportation blocked. Do not substitute synthetic cases and declare validation. Reselect only through an explicit sponsor/data decision.

### Days 11–18: build the smallest vertical slice after the gate

- Implement deterministic file ingestion and object/version mapping for the actual supplied schema.
- Add F03, then F01, then F02 with independent flags and event logs.
- Add counterexamples for wrong object, same-version/different-content, unrelated correction, stale approval, missing outcome, and wrong outcome receipt.
- Keep the no-write/no-external-model boundary unless separately approved. Record engineering and data-cleaning effort.

### Days 15–23: run the real-user comparison

- Capture the manual baseline and simple-alternative result on matched/held-out cases.
- Replay Nexus without exposing future outcomes; record active effort, edits, critical errors, false propagation, false closure, and reviewer burden.
- Separate natural cases from seeded fault injections. Preserve negative results and cases that none of the conditions handle.
- Have the business reviewer validate labels and the actual completion decision.

### Days 24–27: assess total value and technical evidence

- Compare Nexus with both manual and simple alternative, including setup, cleaning, review, and support effort.
- Run the targeted prototype regression and security checks; independently run the selected baseline's standard `verify` and `acceptance` before any release statement.
- Document which parts are reusable configuration and which are customer-specific code.

### Days 28–30: continue, adjust, or stop

- **Continue** only if the correctness, net-value, and stakeholder-action gates pass. Propose a bounded read-only shadow pilot with one object/source and explicit security review.
- **Adjust** if the problem is real but one mechanism adds noise or the workflow boundary is wrong; test only the changed hypothesis.
- **Stop** if data is inaccessible, the existing alternative is better, critical safety fails, customization dominates, or the user will not continue.
- Do not start external execution, a second vertical, or general platform unification. A second enterprise repeating the same workflow is the next scalability test after a successful shadow-pilot proposal.

## Team-lead discussion brief

**Decision requested:** Approve one experiment, not a broad platform build. Position Nexus as evidence-driven investigation and completion, delivered first through transportation quotation exception/correction review for a transport pricing analyst.

**Why:** This is the clearest way to test the strongest existing engineering assets—versions, conflicts, invalidation, and receipts—against an observable workflow. Equipment has better current scenario code but weaker evidence of recurring purchase value; generic procurement and meetings carry stronger incumbent/budget problems. None has customer validation.

**Build:** A local, read-only historical replay with minimal F03 conflict handling, F01 targeted stale propagation, and F02 action/outcome separation. No external execution, general graph platform, new connector program, or multi-agent expansion.

**Evidence gate:** A real analyst and manager must supply authorized historical cases, labels, and the current manual baseline. If that does not happen by day 10, transportation remains blocked; do not substitute synthetic demos.

**Success:** Correct evidence/version handling, no unsafe conflict selection or premature closure, lower net active effort without more critical errors, an advantage over the existing simple alternative, and a concrete commitment to additional data plus a read-only shadow-pilot review.

**Team-lead actions:** Name the sponsor/experiment owner, freeze competing MVP narratives, approve data boundaries and stop criteria, select the code baseline, and resolve the duplicated F01/F02/F03 terminology.
