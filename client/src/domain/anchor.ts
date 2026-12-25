/** How a commitment reached the chain. Mirrors `domain::anchor::Rail`. */
export type Rail = "Strk20" | "Direct";

/** What the chain remembers about a payment. Mirrors `domain::anchor::AnchorRecord`. */
export type AnchorRecord = {
  rail: Rail;
  /** Block timestamp when the commitment was anchored. */
  anchoredAt: number;
  blockNumber: number;
};
