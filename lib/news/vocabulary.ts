// Canonical Gemini relations. The renderer still has to verify each complete sentence.
export const PREDICATE_GUIDE = {
  could_join: "could join (modality possible)",
  negotiates: "negotiations in progress",
  reached_agreement: "agreement reached",
  agreed_personal_terms: "personal terms agreed",
  completed_transfer: "joined, signed for or completed the transfer",
  collapsed: "transfer collapsed or fell through",
  here_we_go: "Here we go report only",
  preparing: "preparing a bid",
  submitted: "bid submitted",
  withdrawn: "bid withdrawn",
  accepted: "bid accepted",
  rejected: "bid rejected",
  appointed: "head coach or manager appointed",
  resigned: "head coach or manager resigned",
  won: "club won a competition",
  unsupported: "no exact relation or ambiguous evidence (review only)",
} as const;

// Wire spellings. Nullability belongs to each field, never to the vocabulary.
export const NEWS_ENUMS = {
  decision: ["keep", "reject", "needs_review"],
  category: ["transfer", "personnel", "major_news"],
  predicate: Object.keys(PREDICATE_GUIDE) as (keyof typeof PREDICATE_GUIDE)[],
  modality: ["possible", "reported", "expected", "agreed", "official"],
  transfer_status: ["rumour", "interest", "contact", "negotiations", "bid", "agreement", "here_we_go", "official"],
  bid_status: ["none", "preparing", "submitted", "rejected", "accepted", "withdrawn"],
  transfer_outcome: ["pending", "completed", "collapsed", "cancelled", "staying"],
  agreement_scope: ["personal_terms", "club_to_club", "full_agreement", "unknown"],
  official_basis: ["first_party_official", "source_reports_official"],
  precision: ["exact", "approximate", "reported", "package", "free_transfer", "loan_fee", "undisclosed"],
} as const;

export type NewsEnum<K extends keyof typeof NEWS_ENUMS> = (typeof NEWS_ENUMS)[K][number];
