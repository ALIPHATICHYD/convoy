//! Tests run against the real compiled Fleet Pool releases in `artifacts/`,
//! so every upgrade below swaps real Wasm and reads the code hash back from
//! the ledger. Build them first with `./scripts/build-wasm.sh` (or `make test`).
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    vec, Address, BytesN, Env, String,
};

mod pool {
    soroban_sdk::contractimport!(file = "../../artifacts/fleet_pool_v1.wasm");
}

const V1: &[u8] = include_bytes!("../../../artifacts/fleet_pool_v1.wasm");
const V2: &[u8] = include_bytes!("../../../artifacts/fleet_pool_v2.wasm");
const BROKEN: &[u8] = include_bytes!("../../../artifacts/fleet_pool_v2_broken.wasm");

const DELAY: u64 = 3_600;
const SOAK: u64 = 600;
const GRACE: u64 = 86_400;
const WINDOW: u64 = 7_200;

struct World {
    e: Env,
    convoy: ConvoyClient<'static>,
    council: std::vec::Vec<Address>,
    pools: std::vec::Vec<Address>,
    v1: BytesN<32>,
    v2: BytesN<32>,
    broken: BytesN<32>,
}

fn world(fleet_size: u32) -> World {
    let e = Env::default();
    e.mock_all_auths();
    e.cost_estimate().budget().reset_unlimited();
    e.ledger().set_timestamp(1_000_000);

    let council: std::vec::Vec<Address> = (0..3).map(|_| Address::generate(&e)).collect();
    let mut c = Vec::new(&e);
    for a in &council {
        c.push_back(a.clone());
    }
    let convoy_id = e.register(Convoy, (c, 2u32, DELAY, SOAK, GRACE, WINDOW));
    let convoy = ConvoyClient::new(&e, &convoy_id);

    let v1 = e.deployer().upload_contract_wasm(V1);
    let v2 = e.deployer().upload_contract_wasm(V2);
    let broken = e.deployer().upload_contract_wasm(BROKEN);

    let mut pools = std::vec::Vec::new();
    for i in 0..fleet_size {
        let name = String::from_str(
            &e,
            ["Lagos", "Accra", "Nairobi", "Kigali", "Dakar"][i as usize % 5],
        );
        let id = e.register(pool::WASM, (convoy_id.clone(), name.clone()));
        convoy.add_target(&council[0], &id, &name);
        pools.push(id);
    }
    World {
        e,
        convoy,
        council,
        pools,
        v1,
        v2,
        broken,
    }
}

fn up(w: &World, idx: &[usize], hash: &BytesN<32>, version: u32) -> Vec<Upgrade> {
    let mut v = Vec::new(&w.e);
    for i in idx {
        v.push_back(Upgrade {
            target: w.pools[*i].clone(),
            wasm_hash: hash.clone(),
            expect_version: version,
            check_health: true,
        });
    }
    v
}

fn note(w: &World) -> String {
    String::from_str(&w.e, "pool v2: withdrawal fee")
}

fn hash_of(_w: &World, a: &Address) -> BytesN<32> {
    match a.executable() {
        Some(Executable::Wasm(h)) => h,
        _ => panic!("not wasm"),
    }
}

fn version_of(w: &World, a: &Address) -> u32 {
    pool::Client::new(&w.e, a).version()
}

fn skip(w: &World, secs: u64) {
    let t = w.e.ledger().timestamp();
    w.e.ledger().set_timestamp(t + secs);
}

fn assert_err<T: core::fmt::Debug, E: core::fmt::Debug>(
    r: Result<T, Result<E, soroban_sdk::InvokeError>>,
    want: Error,
) where
    E: Into<soroban_sdk::Error> + Clone,
{
    match r {
        Err(Ok(err)) => assert_eq!(
            err.into(),
            soroban_sdk::Error::from_contract_error(want as u32)
        ),
        other => panic!("expected {:?}, got {:?}", want, other),
    }
}

#[test]
fn whole_fleet_upgrades_in_one_transaction() {
    let w = world(3);
    let id = w
        .convoy
        .propose(&w.council[0], &up(&w, &[0, 1, 2], &w.v2, 2), &0, &note(&w));
    w.convoy.approve(&w.council[1], &id);
    skip(&w, DELAY);
    assert_eq!(w.convoy.execute(&id), Status::Executed);
    for p in &w.pools {
        assert_eq!(hash_of(&w, p), w.v2);
        assert_eq!(version_of(&w, p), 2);
    }
    let plan = w.convoy.plan(&id);
    assert_eq!(plan.applied, 3);
    assert_eq!(
        plan.previous,
        vec![&w.e, w.v1.clone(), w.v1.clone(), w.v1.clone()]
    );
    for m in w.convoy.fleet_status().iter() {
        assert_eq!(m.locked_by, 0);
        assert_eq!(m.wasm_hash, Some(w.v2.clone()));
    }
}

#[test]
fn one_bad_contract_reverts_the_whole_fleet() {
    let w = world(3);
    let mut plan = up(&w, &[0, 1], &w.v2, 2);
    plan.push_back(Upgrade {
        target: w.pools[2].clone(),
        wasm_hash: w.broken.clone(),
        expect_version: 2,
        check_health: true,
    });
    let id = w.convoy.propose(&w.council[0], &plan, &0, &note(&w));
    w.convoy.approve(&w.council[1], &id);
    skip(&w, DELAY);
    assert_err(w.convoy.try_execute(&id), Error::Unhealthy);
    // Nothing moved: the first two upgrades were rolled back with the transaction.
    for p in &w.pools {
        assert_eq!(hash_of(&w, p), w.v1);
        assert_eq!(version_of(&w, p), 1);
    }
    assert_eq!(w.convoy.plan(&id).status, Status::Queued);
}

#[test]
fn version_check_catches_wrong_release() {
    let w = world(2);
    // Claims to ship version 3, but the code reports 2.
    let id = w
        .convoy
        .propose(&w.council[0], &up(&w, &[0, 1], &w.v2, 3), &0, &note(&w));
    w.convoy.approve(&w.council[1], &id);
    skip(&w, DELAY);
    assert_err(w.convoy.try_execute(&id), Error::VersionMismatch);
    assert_eq!(hash_of(&w, &w.pools[0]), w.v1);
}

#[test]
fn timelock_and_threshold_are_enforced() {
    let w = world(2);
    let id = w
        .convoy
        .propose(&w.council[0], &up(&w, &[0, 1], &w.v2, 2), &0, &note(&w));
    skip(&w, DELAY);
    assert_err(w.convoy.try_execute(&id), Error::NeedsApprovals);
    let id2 = {
        w.convoy.cancel(&w.council[2], &id);
        w.convoy
            .propose(&w.council[0], &up(&w, &[0, 1], &w.v2, 2), &0, &note(&w))
    };
    w.convoy.approve(&w.council[1], &id2);
    assert_err(w.convoy.try_execute(&id2), Error::TooEarly);
    skip(&w, DELAY - 1);
    assert_err(w.convoy.try_execute(&id2), Error::TooEarly);
    skip(&w, 1);
    assert_eq!(w.convoy.execute(&id2), Status::Executed);
}

#[test]
fn plans_expire_after_grace() {
    let w = world(1);
    let id = w
        .convoy
        .propose(&w.council[0], &up(&w, &[0], &w.v2, 2), &0, &note(&w));
    w.convoy.approve(&w.council[1], &id);
    skip(&w, DELAY + GRACE + 1);
    assert_err(w.convoy.try_execute(&id), Error::Expired);
}

#[test]
fn canary_then_rest_after_soak() {
    let w = world(4);
    let id = w.convoy.propose(
        &w.council[0],
        &up(&w, &[0, 1, 2, 3], &w.v2, 2),
        &1,
        &note(&w),
    );
    w.convoy.approve(&w.council[1], &id);
    skip(&w, DELAY);
    assert_eq!(w.convoy.execute(&id), Status::Canary);
    assert_eq!(hash_of(&w, &w.pools[0]), w.v2);
    assert_eq!(hash_of(&w, &w.pools[1]), w.v1);
    assert_err(w.convoy.try_execute(&id), Error::TooEarly);
    skip(&w, SOAK);
    assert_eq!(w.convoy.execute(&id), Status::Executed);
    for p in &w.pools {
        assert_eq!(hash_of(&w, p), w.v2);
    }
}

#[test]
fn canary_can_be_rolled_back_before_the_rest() {
    let w = world(3);
    let id = w
        .convoy
        .propose(&w.council[0], &up(&w, &[0, 1, 2], &w.v2, 2), &1, &note(&w));
    w.convoy.approve(&w.council[1], &id);
    skip(&w, DELAY);
    w.convoy.execute(&id);
    assert_eq!(w.convoy.rollback(&w.council[2], &id), 1);
    for p in &w.pools {
        assert_eq!(hash_of(&w, p), w.v1);
    }
    assert_eq!(w.convoy.plan(&id).status, Status::RolledBack);
    // Targets are free again.
    w.convoy
        .propose(&w.council[0], &up(&w, &[0, 1, 2], &w.v2, 2), &0, &note(&w));
}

#[test]
fn rollback_restores_previous_code_and_keeps_state() {
    let w = world(2);
    let user = Address::generate(&w.e);
    let p0 = pool::Client::new(&w.e, &w.pools[0]);
    p0.deposit(&user, &5_000);

    let id = w
        .convoy
        .propose(&w.council[0], &up(&w, &[0, 1], &w.v2, 2), &0, &note(&w));
    w.convoy.approve(&w.council[1], &id);
    skip(&w, DELAY);
    w.convoy.execute(&id);
    assert_eq!(p0.balance(&user), 5_000);

    skip(&w, 60);
    assert_eq!(w.convoy.rollback(&w.council[1], &id), 2);
    for p in &w.pools {
        assert_eq!(hash_of(&w, p), w.v1);
        assert_eq!(version_of(&w, p), 1);
    }
    assert_eq!(p0.balance(&user), 5_000);
    assert_err(
        w.convoy.try_rollback(&w.council[1], &id),
        Error::WrongStatus,
    );
}

#[test]
fn rollback_window_closes() {
    let w = world(1);
    let id = w
        .convoy
        .propose(&w.council[0], &up(&w, &[0], &w.v2, 2), &0, &note(&w));
    w.convoy.approve(&w.council[1], &id);
    skip(&w, DELAY);
    w.convoy.execute(&id);
    skip(&w, WINDOW + 1);
    assert_err(
        w.convoy.try_rollback(&w.council[0], &id),
        Error::RollbackClosed,
    );
}

#[test]
fn rollback_refuses_to_overwrite_newer_code() {
    let w = world(1);
    let a = w
        .convoy
        .propose(&w.council[0], &up(&w, &[0], &w.v2, 2), &0, &note(&w));
    w.convoy.approve(&w.council[1], &a);
    skip(&w, DELAY);
    w.convoy.execute(&a);
    // A later plan moves the contract back to v1 on purpose.
    let b = w
        .convoy
        .propose(&w.council[0], &up(&w, &[0], &w.v1, 1), &0, &note(&w));
    w.convoy.approve(&w.council[1], &b);
    skip(&w, DELAY);
    w.convoy.execute(&b);
    assert_err(
        w.convoy.try_rollback(&w.council[0], &a),
        Error::StaleRollback,
    );
}

#[test]
fn proposal_safety_checks() {
    let w = world(2);
    let c = &w.council[0];
    // Empty and duplicate batches.
    assert_err(
        w.convoy.try_propose(c, &Vec::new(&w.e), &0, &note(&w)),
        Error::BadBatchSize,
    );
    assert_err(
        w.convoy
            .try_propose(c, &up(&w, &[0, 0], &w.v2, 2), &0, &note(&w)),
        Error::DuplicateTarget,
    );
    // Already running that code.
    assert_err(
        w.convoy
            .try_propose(c, &up(&w, &[0], &w.v1, 1), &0, &note(&w)),
        Error::NoOpUpgrade,
    );
    // Canary must leave something for stage two.
    assert_err(
        w.convoy
            .try_propose(c, &up(&w, &[0, 1], &w.v2, 2), &2, &note(&w)),
        Error::BadCanary,
    );
    // Not on the council.
    let outsider = Address::generate(&w.e);
    assert_err(
        w.convoy
            .try_propose(&outsider, &up(&w, &[0], &w.v2, 2), &0, &note(&w)),
        Error::NotCouncil,
    );
    // A contract can only be in one open plan.
    w.convoy.propose(c, &up(&w, &[0], &w.v2, 2), &0, &note(&w));
    assert_err(
        w.convoy
            .try_propose(c, &up(&w, &[0, 1], &w.v2, 2), &0, &note(&w)),
        Error::TargetLocked,
    );
    assert_err(
        w.convoy.try_propose_handover(c, &w.pools[0], &outsider),
        Error::TargetBusy,
    );
}

#[test]
fn approvals_are_unique_and_cancel_unlocks() {
    let w = world(1);
    let id = w
        .convoy
        .propose(&w.council[0], &up(&w, &[0], &w.v2, 2), &0, &note(&w));
    assert_err(
        w.convoy.try_approve(&w.council[0], &id),
        Error::AlreadyApproved,
    );
    w.convoy.cancel(&w.council[1], &id);
    assert_err(w.convoy.try_approve(&w.council[2], &id), Error::WrongStatus);
    assert_err(w.convoy.try_execute(&id), Error::WrongStatus);
    assert_eq!(w.convoy.fleet_status().get_unchecked(0).locked_by, 0);
}

#[test]
fn only_contracts_owned_by_convoy_can_join() {
    let w = world(0);
    let someone = Address::generate(&w.e);
    let foreign =
        w.e.register(pool::WASM, (someone, String::from_str(&w.e, "Foreign")));
    assert_err(
        w.convoy
            .try_add_target(&w.council[0], &foreign, &String::from_str(&w.e, "x")),
        Error::NotOwnedByConvoy,
    );
    let wallet = Address::generate(&w.e);
    assert_err(
        w.convoy
            .try_add_target(&w.council[0], &wallet, &String::from_str(&w.e, "x")),
        Error::NotAContract,
    );
}

#[test]
fn bad_config_is_rejected() {
    let e = Env::default();
    let a = Address::generate(&e);
    let council = vec![&e, a.clone(), a];
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        e.register(Convoy, (council, 1u32, 0u64, 0u64, 1u64, 0u64));
    }));
    assert!(r.is_err());
}

#[test]
fn max_batch_fits_the_budget() {
    let w = world(MAX_BATCH);
    let idx: std::vec::Vec<usize> = (0..MAX_BATCH as usize).collect();
    let id = w
        .convoy
        .propose(&w.council[0], &up(&w, &idx, &w.v2, 2), &0, &note(&w));
    w.convoy.approve(&w.council[1], &id);
    skip(&w, DELAY);
    w.e.cost_estimate().budget().reset_default();
    assert_eq!(w.convoy.execute(&id), Status::Executed);
    std::println!(
        "execute({} contracts): {:?}",
        MAX_BATCH,
        w.e.cost_estimate().resources()
    );
}

#[test]
fn existing_contract_joins_through_two_step_transfer() {
    let w = world(0);
    let founder = Address::generate(&w.e);
    let name = String::from_str(&w.e, "Existing");
    let id = w.e.register(pool::WASM, (founder, name.clone()));
    let live_until = w.e.ledger().sequence() + 1_000;
    pool::Client::new(&w.e, &id).transfer_ownership(&w.convoy.address, &live_until);
    w.convoy.add_target(&w.council[0], &id, &name);
    assert_eq!(
        pool::Client::new(&w.e, &id).get_owner(),
        Some(w.convoy.address.clone())
    );
    assert_eq!(w.convoy.fleet().len(), 1);
}

#[test]
fn handover_needs_approvals_and_timelock_then_frees_the_contract() {
    let w = world(2);
    let next = Address::generate(&w.e);
    let live_until = w.e.ledger().sequence() + 1_000;
    let t = &w.pools[0];
    w.convoy.propose_handover(&w.council[0], t, &next);
    // Held while the handover is open.
    assert_err(
        w.convoy
            .try_propose(&w.council[0], &up(&w, &[0], &w.v2, 2), &0, &note(&w)),
        Error::TargetLocked,
    );
    skip(&w, DELAY - 1);
    assert_err(
        w.convoy.try_execute_handover(t, &live_until),
        Error::NeedsApprovals,
    );
    w.convoy.approve_handover(&w.council[1], t);
    assert_err(
        w.convoy.try_execute_handover(t, &live_until),
        Error::TooEarly,
    );
    skip(&w, 1);
    w.convoy.execute_handover(t, &live_until);
    let p = pool::Client::new(&w.e, t);
    p.accept_ownership();
    assert_eq!(p.get_owner(), Some(next));
    assert_eq!(w.convoy.fleet(), vec![&w.e, w.pools[1].clone()]);
}

#[test]
fn cancelled_handover_frees_the_target() {
    let w = world(1);
    w.convoy
        .propose_handover(&w.council[0], &w.pools[0], &Address::generate(&w.e));
    w.convoy.cancel_handover(&w.council[2], &w.pools[0]);
    assert_err(w.convoy.try_handover(&w.pools[0]), Error::UnknownHandover);
    w.convoy
        .propose(&w.council[0], &up(&w, &[0], &w.v2, 2), &0, &note(&w));
}

#[test]
fn stalled_canary_can_be_rolled_back_after_the_window() {
    let w = world(2);
    let id = w
        .convoy
        .propose(&w.council[0], &up(&w, &[0, 1], &w.v2, 2), &1, &note(&w));
    w.convoy.approve(&w.council[1], &id);
    skip(&w, DELAY);
    w.convoy.execute(&id);
    skip(&w, WINDOW * 10);
    assert_eq!(w.convoy.rollback(&w.council[0], &id), 1);
    assert_eq!(hash_of(&w, &w.pools[0]), w.v1);
    assert_eq!(w.convoy.fleet_status().get_unchecked(0).locked_by, 0);
}

#[test]
fn council_actions_need_a_real_signature() {
    let w = world(1);
    let id = w
        .convoy
        .propose(&w.council[0], &up(&w, &[0], &w.v2, 2), &0, &note(&w));
    // Drop the mocked signatures: naming a council member is not enough.
    w.e.set_auths(&[]);
    assert!(w.convoy.try_approve(&w.council[1], &id).is_err());
    assert!(w.convoy.try_cancel(&w.council[1], &id).is_err());
    assert_eq!(w.convoy.plan(&id).approvals.len(), 1);
}
