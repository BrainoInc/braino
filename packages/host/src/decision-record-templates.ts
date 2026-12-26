import type { Lifecycle } from "@braino/shared";
import type { CollectionTemplate } from "./collection-templates.js";

/**
 * A decision record fires its completeness gates on the two *committed* stages —
 * `queued` (proposed, awaiting sign-off) and `active` (accepted, in force) — and
 * exempts `drafting`. A proposed decision is asserting it is ready to accept, so
 * it must already name its `chosen` option and the Principal accountable for it;
 * only a `drafting` sketch may leave the choice open and the decider unnamed.
 * (Mirrors the process template's committed-lifecycle gating.)
 */
const DECISION_COMMITTED_LIFECYCLES: Lifecycle[] = ["queued", "active"];

export const DECISIONS_TEMPLATE: CollectionTemplate = {
  defaultNodeLifecycle: "drafting",
  perspectives: [{ slug: "list", isDefault: true }],
  name: "decisions",
  label: "Decisions",
  icon: "⚖️",
  description:
    "Keep each decision in one place with its rationale, alternatives and one or more categories.",
  policies: [
    // ── Membership: node + edge allowlists (deterministic, block) ───────────
    {
      // A decision record is the Decisions themselves plus the supporting cast
      // that gives each one meaning: the Principals accountable for it, the
      // Rules that captured its drivers/criteria, the Evals that confirm it, and
      // the References that supply context. Flow nodes (Action/State) belong in a
      // process collection, not here.
      policy:
        "Only Decision, Principal, Rule, Eval, and Reference belong in a decision record. A Decision is the record itself (its question, the options considered, the chosen path, and the rationale). Principals are who decided and who is accountable; Rules capture the decision drivers and criteria; Evals confirm or validate a decision; References supply context and link out to the artifacts a decision concerns. Actions, States, and other flow nodes belong in a process collection.",
      predicate: {
        kind: "requires_node_type",
        node_types: ["decision", "principal", "rule", "eval", "reference"],
      },
    },
    {
      // The edge analogue of the node allowlist. A decision record is a web of
      // decisions joined by attribution, drivers, evidence, supersession, and
      // see-also links — never sequence flow or pool membership.
      policy:
        "Only these relationship edge types may be used in a decision record: `attributed_to` (a Decision → the Principal who decided or is accountable), `constrained_by` (a Decision → a Rule that drove it), `supports` (an Eval or Reference → the Decision it confirms or informs), `replaces` (a new Decision → the one it supersedes), `derived_from` (provenance from a prior decision or source), and `relates_to` (a see-also link between related decisions). Sequence flow (`flows_to`) and pool membership (`has_parent`) belong in a process collection.",
      predicate: {
        kind: "requires_edge_type",
        edge_types: [
          "attributed_to",
          "constrained_by",
          "supports",
          "replaces",
          "derived_from",
          "relates_to",
        ],
      },
    },

    // ── Completeness (deterministic, committed stages only, block) ──────────
    {
      // A proposed/accepted decision has landed on something. Engine-checked via
      // `chosen` presence — `isNonEmpty` treats the `null` a drafting Decision
      // carries as missing, so this fires only once the record is committed.
      policy:
        "A committed (proposed or accepted) Decision names its `chosen` option — the path it lands on. A `drafting` decision may leave `chosen` empty while the choice is still open.",
      predicate: {
        kind: "requires_field",
        fields: ["chosen"],
        when_node_type: ["decision"],
      },
      fires_when_node_lifecycle: DECISION_COMMITTED_LIFECYCLES,
    },
    {
      // Accountability. Every committed decision names who made it / who owns it,
      // via an `attributed_to` edge to a Principal — the analogue of the process
      // gateway-decider gate. A drafting decision may defer naming the decider.
      policy:
        "A committed (proposed or accepted) Decision is attributed to the Principal who made it or is accountable for it — an `attributed_to` edge from the Decision to that Principal. A `drafting` decision may defer naming the decider.",
      predicate: {
        kind: "requires_edge",
        edge_type: "attributed_to",
        target_node_type: "principal",
        when_node_type: ["decision"],
      },
      fires_when_node_lifecycle: DECISION_COMMITTED_LIFECYCLES,
    },
    {
      // The CEILING that complements the accountability FLOOR above: a committed
      // Decision is attributed to AT MOST one Principal — its single accountable
      // owner (the decider who made it / who owns it). A record attributed to two
      // Principals is ambiguous about who is answerable for the call. A `drafting`
      // decision may defer or over-attach while it is still being shaped. (Mirrors
      // the process template's gateway-decider attribution cap.)
      policy:
        "A committed (proposed or accepted) Decision is attributed to AT MOST one Principal — the single decider who made it or is accountable for it. It carries at most one `attributed_to` edge to a Principal; two named deciders leaves accountability ambiguous. A `drafting` decision may defer naming the decider.",
      predicate: {
        kind: "limits_edge",
        edge_type: "attributed_to",
        target_node_type: "principal",
        max_count: 1,
        when_node_type: ["decision"],
      },
      fires_when_node_lifecycle: DECISION_COMMITTED_LIFECYCLES,
    },

    // ── Record quality (probabilistic, LLM-judged, warn, committed only) ────
    // Warnings, not blocks: an LLM verdict is non-deterministic, so a block both
    // traps legitimate records and can flip on retry. These surface the gaps that
    // make a record useless later without standing between the author and a save.
    // They fire only on the committed stages (queued/active), like the
    // deterministic completeness gates: a `drafting` sketch is a work in progress
    // and shouldn't be nagged about incomplete rationale or unlisted options.
    {
      on_violation: "warn",
      predicate: {
        kind: "probabilistic",
        spec: "Check the Decision's `question`. PASS when it poses a genuine decision — a choice to be made, with real alternatives and consequences (e.g. `Which datastore backs the event log?`, `Do we gate signups behind an invite?`). FAIL when it is a vague topic with no choice in it (`Database stuff`), merely restates the chosen answer, or describes a task to perform rather than a decision to make.",
        when_node_type: ["decision"],
      },
      fires_when_node_lifecycle: DECISION_COMMITTED_LIFECYCLES,
    },
    {
      on_violation: "warn",
      predicate: {
        kind: "probabilistic",
        spec: "Check the Decision's `decision` prose together with `chosen`. PASS when it states BOTH the context that made the decision necessary AND the rationale for the chosen option — why this option over the alternatives. FAIL when it records what was chosen with no reasoning, or describes context with no decision. A record without its justification can't be re-evaluated when the circumstances that drove it change.",
        when_node_type: ["decision"],
      },
      fires_when_node_lifecycle: DECISION_COMMITTED_LIFECYCLES,
    },
    {
      on_violation: "warn",
      predicate: {
        kind: "probabilistic",
        spec: "Check the Decision's `alternatives`. PASS when the real options that were weighed are listed, each with why it lost (`rejected_because`), OR when the decision genuinely had a single viable path and the prose says so. FAIL when alternatives are omitted on a decision that plainly had them, so a reader can't tell what trade-off was made.",
        when_node_type: ["decision"],
      },
      fires_when_node_lifecycle: DECISION_COMMITTED_LIFECYCLES,
    },

    // ── Status, supersession, drivers, evidence (prose guidance) ────────────
    {
      policy:
        "Map a decision's status onto the node lifecycle: `drafting` = a draft or RFC still being explored (the choice may be open); `queued` = proposed and awaiting sign-off (fully formed — it already names its `chosen` option and its decider Principal); `active` = accepted and in force; `retired` = deprecated or superseded. `queue` a decision to propose it, `activate` it once accepted, and `supersede` it (the op creates the replacement and links the two with a `replaces` edge) when a later decision overrides it.",
    },
    {
      policy:
        "A decision record is append-only. When the direction changes, do NOT rewrite an accepted Decision — supersede it: create the new Decision, link it to the old one with a `replaces` edge, and `retire` the old one. This preserves the history of what was decided and why the direction shifted, which is the whole point of keeping the log.",
    },
    {
      policy:
        "Capture the forces that drove a decision — its drivers, criteria, and constraints — as Rules, and link each to the Decision with a `constrained_by` edge. Making the drivers explicit lets a reader judge whether they still hold, which is what tells you when a decision is due to be revisited.",
    },
    {
      policy:
        "Confirm a decision with an Eval linked by `supports` — the check, test, or measure that tells you whether the decision is holding up. Link the context a decision concerns — specs, components, mockups, data sources, external docs — as References, also via `supports`.",
    },
    {
      policy:
        "Capture exactly one decision per Decision node. A record that bundles several choices can't be superseded, re-evaluated, or linked cleanly. Split a compound decision into separate records and connect them with `relates_to`.",
    },
    {
      policy:
        "Agents should read `GET /<handle>/api/authoring-contract.json` and write with `POST /<handle>/api/changesets.json`, creating each Decision together with its `attributed_to`, `constrained_by`, and `supports` edges in the same changeset rather than as disconnected nodes.",
    },
    {
      policy:
        'Assign one or more categories yourself based on the choice. Write short labels in the categories array, for example ["Product", "Design"]. Reuse labels and record a choice only once even when it spans categories.',
      predicate: { kind: "requires_field", fields: ["categories"], when_node_type: ["decision"] },
    },
    {
      policy:
        "For a security decision, name the threat, the asset it affects, the residual risk and the Principal who owns that risk. Record compensating controls and an expiry date for exceptions. Never write a secret, credential or working exploit into a record.",
    },
  ],
};
