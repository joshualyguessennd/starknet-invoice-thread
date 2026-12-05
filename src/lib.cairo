//! Private invoice thread: on-chain contracts.
//!
//! Layers, innermost first:
//! - `domain`: entities, value objects and rules. Pure: no storage, no syscalls.
//! - `application`: the contract interfaces (the use cases callers can invoke).
//! - `infrastructure`: Starknet contracts (storage, events, syscalls) and adapters to
//!   external contracts.
//!
//! Dependencies point inwards only: infrastructure -> application -> domain.

pub mod application;
pub mod domain;
pub mod infrastructure;

#[cfg(test)]
mod tests;
