//! Fleet Pool: a small savings-pool contract used as the demo fleet for Convoy.
//!
//! It is a normal OpenZeppelin-style upgradeable contract: an `Ownable` owner
//! and the `Upgradeable` interface (`upgrade(new_wasm_hash, operator)`). Hand
//! ownership to a Convoy contract and Convoy can upgrade it as part of a fleet.
//!
//! The same source builds three releases, picked with cargo features:
//! - default: v1
//! - `v2`: adds a withdrawal fee and a `stats` call, reports version 2
//! - `broken`: a bad v2 release whose health check fails, used to show that
//!   Convoy aborts the whole fleet upgrade when one contract comes up unhealthy
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    BytesN, Env, String,
};
use stellar_access::ownable::{self as ownable, Ownable};
use stellar_contract_utils::upgradeable::{self as upgradeable, Upgradeable};

#[cfg(not(feature = "v2"))]
const VERSION: u32 = 1;
#[cfg(feature = "v2")]
const VERSION: u32 = 2;

/// Fee charged on withdrawals from v2 on, in basis points.
#[cfg(feature = "v2")]
const FEE_BPS: i128 = 25;

const DAY_LEDGERS: u32 = 17_280;
const BUMP_THRESHOLD: u32 = 7 * DAY_LEDGERS;
const BUMP_TO: u32 = 30 * DAY_LEDGERS;

#[contracttype]
#[derive(Clone)]
enum Key {
    Name,
    Total,
    Fees,
    Balance(Address),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum PoolError {
    NotOwner = 1,
    BadAmount = 2,
    Insufficient = 3,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deposited {
    #[topic]
    pub from: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdrawn {
    #[topic]
    pub to: Address,
    pub amount: i128,
    pub fee: i128,
}

#[contract]
pub struct FleetPool;

#[contractimpl]
impl FleetPool {
    pub fn __constructor(e: &Env, owner: Address, name: String) {
        ownable::set_owner(e, &owner);
        e.storage().instance().set(&Key::Name, &name);
        e.storage().instance().set(&Key::Total, &0i128);
    }

    /// Release number of the code that is running now.
    pub fn version(_e: &Env) -> u32 {
        VERSION
    }

    /// Post-upgrade self check that Convoy calls after swapping the code.
    pub fn health(e: &Env) -> bool {
        if cfg!(feature = "broken") {
            // The bad release misreads the stored total, so it reports unhealthy.
            return false;
        }
        let total: Option<i128> = e.storage().instance().get(&Key::Total);
        matches!(total, Some(t) if t >= 0)
    }

    pub fn name(e: &Env) -> String {
        e.storage().instance().get(&Key::Name).unwrap()
    }

    pub fn total(e: &Env) -> i128 {
        e.storage().instance().get(&Key::Total).unwrap_or(0)
    }

    pub fn balance(e: &Env, of: Address) -> i128 {
        e.storage().persistent().get(&Key::Balance(of)).unwrap_or(0)
    }

    pub fn deposit(e: &Env, from: Address, amount: i128) -> i128 {
        from.require_auth();
        if amount <= 0 {
            panic_with_error!(e, PoolError::BadAmount);
        }
        let key = Key::Balance(from.clone());
        let bal = Self::balance(e, from.clone()) + amount;
        e.storage().persistent().set(&key, &bal);
        e.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        e.storage()
            .instance()
            .set(&Key::Total, &(Self::total(e) + amount));
        e.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
        Deposited { from, amount }.publish(e);
        bal
    }

    pub fn withdraw(e: &Env, to: Address, amount: i128) -> i128 {
        to.require_auth();
        if amount <= 0 {
            panic_with_error!(e, PoolError::BadAmount);
        }
        let bal = Self::balance(e, to.clone());
        if bal < amount {
            panic_with_error!(e, PoolError::Insufficient);
        }
        let fee = Self::fee_for(amount);
        let key = Key::Balance(to.clone());
        e.storage().persistent().set(&key, &(bal - amount));
        e.storage()
            .instance()
            .set(&Key::Total, &(Self::total(e) - amount));
        if fee > 0 {
            let fees: i128 = e.storage().instance().get(&Key::Fees).unwrap_or(0);
            e.storage().instance().set(&Key::Fees, &(fees + fee));
        }
        Withdrawn {
            to,
            amount: amount - fee,
            fee,
        }
        .publish(e);
        amount - fee
    }

    /// Only in v2: fee settings and fees collected so far.
    #[cfg(feature = "v2")]
    pub fn stats(e: &Env) -> (u32, i128, i128) {
        let fees: i128 = e.storage().instance().get(&Key::Fees).unwrap_or(0);
        (FEE_BPS as u32, fees, Self::total(e))
    }

    fn fee_for(amount: i128) -> i128 {
        #[cfg(feature = "v2")]
        {
            amount * FEE_BPS / 10_000
        }
        #[cfg(not(feature = "v2"))]
        {
            let _ = amount;
            0
        }
    }
}

#[contractimpl(contracttrait)]
impl Ownable for FleetPool {}

#[contractimpl]
impl Upgradeable for FleetPool {
    fn upgrade(e: &Env, new_wasm_hash: BytesN<32>, operator: Address) {
        operator.require_auth();
        let owner = ownable::get_owner(e);
        if owner != Some(operator) {
            panic_with_error!(e, PoolError::NotOwner);
        }
        upgradeable::upgrade(e, &new_wasm_hash);
    }
}

#[cfg(test)]
mod test;
