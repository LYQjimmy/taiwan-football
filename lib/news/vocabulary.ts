// Wire spellings. Nullability belongs to each field, never to the vocabulary.
export const NEWS_ENUMS = {
  decision: ["keep", "reject", "needs_review"],
  category: ["transfer", "personnel", "major_news"],
  modality: ["possible", "reported", "expected", "agreed", "official"],
  transfer_status: ["rumour", "interest", "contact", "negotiations", "bid", "agreement", "here_we_go", "official"],
  bid_status: ["none", "preparing", "submitted", "rejected", "accepted", "withdrawn"],
  transfer_outcome: ["pending", "completed", "collapsed", "cancelled", "staying"],
  agreement_scope: ["personal_terms", "club_to_club", "full_agreement", "unknown"],
  official_basis: ["first_party_official", "source_reports_official"],
  precision: ["exact", "approximate", "reported", "package", "free_transfer", "loan_fee", "undisclosed"],
} as const;

export type NewsEnum<K extends keyof typeof NEWS_ENUMS> = (typeof NEWS_ENUMS)[K][number];
