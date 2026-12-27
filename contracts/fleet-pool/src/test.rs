extern crate std;

use super::*;
use soroban_sdk::{testutils::Address as _, Address, Env, String};

fn setup() -> (Env, Address, FleetPoolClient<'static>) {
    let e = Env::default();
    e.mock_all_auths();
    let owner = Address::generate(&e);
    let id = e.register(
        FleetPool,
        (owner.clone(), String::from_str(&e, "Lagos pool")),
    );
    let client = FleetPoolClient::new(&e, &id);
    (e, owner, client)
}

#[test]
fn deposit_and_withdraw() {
    let (e, _owner, pool) = setup();
    let user = Address::generate(&e);
    assert_eq!(pool.deposit(&user, &1_000), 1_000);
    assert_eq!(pool.total(), 1_000);
    let out = pool.withdraw(&user, &400);
    if cfg!(feature = "v2") {
        assert_eq!(out, 399);
    } else {
        assert_eq!(out, 400);
    }
    assert_eq!(pool.balance(&user), 600);
    assert_eq!(pool.total(), 600);
}

#[test]
fn rejects_overdraw() {
    let (e, _owner, pool) = setup();
    let user = Address::generate(&e);
    pool.deposit(&user, &10);
    assert!(pool.try_withdraw(&user, &11).is_err());
}

#[test]
fn only_owner_can_upgrade() {
    let (e, owner, pool) = setup();
    let stranger = Address::generate(&e);
    let hash = BytesN::from_array(&e, &[7; 32]);
    assert!(pool.try_upgrade(&hash, &stranger).is_err());
    assert_eq!(pool.get_owner(), Some(owner));
}

#[test]
fn reports_version_and_health() {
    let (_e, _owner, pool) = setup();
    assert_eq!(pool.version(), VERSION);
    assert_eq!(pool.health(), !cfg!(feature = "broken"));
}
