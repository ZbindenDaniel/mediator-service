// TODO(agentic-run-schema): Review any remaining ItemUUID-based agentic UI payloads after reference-key migration.
export interface AgenticRun {
  Id: number;
  Artikel_Nummer: string;
  SearchQuery: string | null;
  LastSearchLinksJson?: string | null;
  Status: string;
  LastModified: string;
  ReviewState: string;
  ReviewedBy: string | null;
  LastReviewDecision: string | null;
  LastReviewNotes: string | null;
  RetryCount: number;
  NextRetryAt: string | null;
  LastError: string | null;
  LastAttemptAt: string | null;
  TranscriptUrl?: string | null;
  Confidence?: number | null;
  // Spec contract version this run completed against; lets an idle sweep detect items enriched
  // against an outdated contract (stored < current) and re-apply it.
  SpecContractVersion?: number | null;
  // Standards (house exclusion/style rules) version this run applied; lets an idle sweep detect items
  // enriched before the operator changed the rules (stored < current) and re-word them.
  StandardsVersion?: number | null;
  // Serialized `Finding[]` snapshot from the run's output at completion (history). JSON string or null.
  FindingsJson?: string | null;
  // Ladder pricing: the AI's price suggestion, kept apart from the confirmed price (item_refs.Verkaufspreis).
  // PriceState: suggested | no_ladder | failed | confirmed | rejected (models/price-suggestion.ts).
  PriceSuggestion?: number | null;
  PriceState?: string | null;
  PriceTraceJson?: string | null;
  // Transient (never persisted): deterministic findings computed from the item's CURRENT stored
  // content on read, so review surfaces reflect live content + manual edits, not the last run's output.
  CurrentFindings?: import('./agentic-findings').Finding[];
  // Transient (never persisted): the catalogue data-quality grade (L10) derived on read from
  // CurrentFindings + the ref's spec gap + SpecContractVersion. null when the item has no spec contract.
  CurrentDataQuality?: import('./data-quality').DataQualityGrade | null;
  // Transient (never persisted): a one-line human-facing verdict for the current state, composed
  // deterministically from Status + CurrentFindings + CurrentDataQuality (no LLM). See run-verdict.ts.
  CurrentVerdict?: string;
}
