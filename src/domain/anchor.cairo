//! What the chain remembers about a payment: that a commitment was anchored, how, and when.

/// How the commitment reached the chain.
#[derive(Copy, Drop, Serde, PartialEq, Debug, Default, starknet::Store)]
pub enum Rail {
    /// Anchored by the STRK20 privacy pool during a private transaction. The payer is
    /// hidden.
    #[default]
    Strk20,
    /// Anchored by the payer's own account, in the same multicall as a payment on another
    /// rail (a Tongo transfer, for example). The payer is public.
    Direct,
}

#[derive(Copy, Drop, Serde, PartialEq, Debug, starknet::Store)]
pub struct AnchorRecord {
    pub rail: Rail,
    /// Block timestamp when the commitment was anchored.
    pub anchored_at: u64,
    /// Block number when the commitment was anchored.
    pub block_number: u64,
}
