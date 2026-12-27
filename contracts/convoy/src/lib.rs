//! # Convoy
//!
//! Fleet upgrades for Soroban. One Convoy contract owns a fleet of upgradeable
//! contracts (anything that implements OpenZeppelin's `Upgradeable` interface
//! and names Convoy as its `Ownable` owner) and upgrades many of them together:
//!
//! 1. A council member **proposes** a plan: a list of `(contract, new wasm hash)`
//!    pairs. Convoy checks every contract is in the fleet, is owned by Convoy,
//!    is not already part of another open plan, and is not already running that
//!    code. It records the code each contract runs now.
//! 2. Council members **approve** it until the threshold is met. Any member can
//!    **cancel** it while it waits.
//! 3. After the **timelock**, anyone can **execute** it. In one transaction Convoy
//!    swaps the code of every contract, then reads each contract's code hash back
//!    from the ledger, checks it reports the expected version, and runs its
//!    health check. If any one of them fails, the whole transaction reverts and
//!    no contract in the fleet changes.
//! 4. Plans can go out in two stages: a **canary** group first, then the rest
//!    once the soak period has passed.
//! 5. Within the rollback window any council member can **roll back** a plan in
//!    one call, which puts every contract back on the exact code it ran before.
//!
//! Existing contracts join through OpenZeppelin's two-step ownership transfer
//! and leave the same way, through a handover that needs the same approvals and
//! timelock as an upgrade.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    symbol_short, vec, Address, BytesN, Env, Executable, IntoVal, String, Symbol, Val, Vec,
};
use stellar_contract_utils::upgradeable::UpgradeableClient;

/// Most contracts one plan may touch, to stay well inside transaction limits.
pub const MAX_BATCH: u32 = 10;
/// Most contracts one Convoy may manage.
pub const MAX_FLEET: u32 = 50;
/// `locked_by` value for a contract that is being handed to a new owner.
pub const HANDOVER_LOCK: u64 = u64::MAX;
/// Most council members.
pub const MAX_COUNCIL: u32 = 10;

const DAY_LEDGERS: u32 = 17_280;
const BUMP_THRESHOLD: u32 = 14 * DAY_LEDGERS;
const BUMP_TO: u32 = 60 * DAY_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The council, threshold or timing settings are invalid.
    BadConfig = 1,
    /// The caller is not on the council.
    NotCouncil = 2,
    /// The contract is not in this fleet.
    UnknownTarget = 3,
    /// The contract is already in this fleet.
    AlreadyInFleet = 4,
    /// Convoy is not the owner of the contract, so it cannot upgrade it.
    NotOwnedByConvoy = 5,
    /// The address is not a Wasm contract.
    NotAContract = 6,
    /// The fleet is full.
    FleetFull = 7,
    /// The plan is empty or larger than `MAX_BATCH`.
    BadBatchSize = 8,
    /// The same contract appears twice in one plan.
    DuplicateTarget = 9,
    /// The contract is already part of another open plan.
    TargetLocked = 10,
    /// The contract already runs the code the plan would install.
    NoOpUpgrade = 11,
    /// The canary group must be smaller than the plan.
    BadCanary = 12,
    /// No plan with that id.
    UnknownPlan = 13,
    /// This member already approved the plan.
    AlreadyApproved = 14,
    /// The plan is not in a state that allows this action.
    WrongStatus = 15,
    /// Not enough approvals yet.
    NeedsApprovals = 16,
    /// The timelock (or the canary soak period) has not passed yet.
    TooEarly = 17,
    /// The plan was not executed within the grace period and has expired.
    Expired = 18,
    /// A contract's code changed outside Convoy since the plan was proposed.
    CodeDrifted = 19,
    /// After the swap, the ledger does not show the new code hash.
    HashMismatch = 20,
    /// After the swap, the contract reports a different version than expected.
    VersionMismatch = 21,
    /// After the swap, the contract's health check failed.
    Unhealthy = 22,
    /// The rollback window has closed.
    RollbackClosed = 23,
    /// A contract was changed again after this plan, so rolling it back would
    /// overwrite newer code.
    StaleRollback = 24,
    /// The contract is part of an open plan and cannot be removed.
    TargetBusy = 25,
    /// No handover is open for this contract.
    UnknownHandover = 26,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub council: Vec<Address>,
    /// Approvals a plan needs before it can run.
    pub threshold: u32,
    /// Seconds between proposal and earliest execution.
    pub delay: u64,
    /// Seconds between the canary stage and the rest of the fleet.
    pub soak: u64,
    /// Seconds after the earliest execution time before a plan expires.
    pub grace: u64,
    /// Seconds after execution during which a plan can be rolled back.
    pub rollback_window: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Upgrade {
    pub target: Address,
    pub wasm_hash: BytesN<32>,
    /// Version the contract must report after the swap. 0 skips the check.
    pub expect_version: u32,
    /// Call the contract's `health() -> bool` after the swap and require `true`.
    pub check_health: bool,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    Queued,
    Canary,
    Executed,
    Cancelled,
    RolledBack,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Plan {
    pub id: u64,
    pub proposer: Address,
    pub note: String,
    pub upgrades: Vec<Upgrade>,
    /// Code hash each contract ran when the plan was proposed, in plan order.
    pub previous: Vec<BytesN<32>>,
    pub approvals: Vec<Address>,
    /// How many contracts, from the start of the list, go out in the canary stage.
    pub canary: u32,
    /// How many contracts have been upgraded so far.
    pub applied: u32,
    pub status: Status,
    pub created_at: u64,
    /// Earliest time the plan can execute.
    pub eta: u64,
    /// Time of the last stage that ran (canary or full).
    pub stage_at: u64,
}

/// A pending transfer of one contract from Convoy to a new owner.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Handover {
    pub target: Address,
    pub new_owner: Address,
    pub approvals: Vec<Address>,
    /// Earliest time the handover can execute.
    pub eta: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Member {
    pub address: Address,
    pub label: String,
    pub added_at: u64,
    /// Open plan that holds this contract, 0 if free, or `HANDOVER_LOCK`.
    pub locked_by: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MemberView {
    pub address: Address,
    pub label: String,
    pub added_at: u64,
    pub locked_by: u64,
    /// Code hash the contract runs right now, read from the ledger.
    pub wasm_hash: Option<BytesN<32>>,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Config,
    Fleet,
    NextPlan,
    Member(Address),
    Plan(u64),
    Handover(Address),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TargetAdded {
    #[topic]
    pub target: Address,
    pub label: String,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HandoverProposed {
    #[topic]
    pub target: Address,
    pub new_owner: Address,
    pub eta: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HandoverCancelled {
    #[topic]
    pub target: Address,
    pub member: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HandoverExecuted {
    #[topic]
    pub target: Address,
    pub new_owner: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlanProposed {
    #[topic]
    pub plan_id: u64,
    pub proposer: Address,
    pub size: u32,
    pub eta: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlanApproved {
    #[topic]
    pub plan_id: u64,
    pub member: Address,
    pub approvals: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlanCancelled {
    #[topic]
    pub plan_id: u64,
    pub member: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContractUpgraded {
    #[topic]
    pub plan_id: u64,
    #[topic]
    pub target: Address,
    pub from: BytesN<32>,
    pub to: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlanStage {
    #[topic]
    pub plan_id: u64,
    pub status: Status,
    pub applied: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlanRolledBack {
    #[topic]
    pub plan_id: u64,
    pub member: Address,
    pub reverted: u32,
}

#[contract]
pub struct Convoy;

#[contractimpl]
impl Convoy {
    pub fn __constructor(
        e: &Env,
        council: Vec<Address>,
        threshold: u32,
        delay: u64,
        soak: u64,
        grace: u64,
        rollback_window: u64,
    ) {
        let n = council.len();
        if n == 0 || n > MAX_COUNCIL || threshold == 0 || threshold > n || grace == 0 {
            panic_with_error!(e, Error::BadConfig);
        }
        for i in 0..n {
            for j in (i + 1)..n {
                if council.get_unchecked(i) == council.get_unchecked(j) {
                    panic_with_error!(e, Error::BadConfig);
                }
            }
        }
        let cfg = Config {
            council,
            threshold,
            delay,
            soak,
            grace,
            rollback_window,
        };
        e.storage().instance().set(&Key::Config, &cfg);
        e.storage()
            .instance()
            .set(&Key::Fleet, &Vec::<Address>::new(e));
        e.storage().instance().set(&Key::NextPlan, &1u64);
        e.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
    }

    // ----- fleet -----

    /// Add a contract to the fleet. Convoy must be its owner already, or the
    /// current owner must have started an OpenZeppelin two-step transfer to
    /// Convoy, which this call accepts.
    pub fn add_target(e: &Env, member: Address, target: Address, label: String) {
        let _ = Self::council_auth(e, &member);
        let mut fleet = Self::fleet(e);
        if e.storage().persistent().has(&Key::Member(target.clone())) {
            panic_with_error!(e, Error::AlreadyInFleet);
        }
        if fleet.len() >= MAX_FLEET {
            panic_with_error!(e, Error::FleetFull);
        }
        Self::current_hash(e, &target);
        if !Self::is_owned(e, &target) {
            // A failure here means no transfer to Convoy is pending; the
            // ownership check below then rejects the contract.
            let _ = e.try_invoke_contract::<(), soroban_sdk::Error>(
                &target,
                &Symbol::new(e, "accept_ownership"),
                Vec::<Val>::new(e),
            );
        }
        Self::assert_owned(e, &target);
        let m = Member {
            address: target.clone(),
            label: label.clone(),
            added_at: now(e),
            locked_by: 0,
        };
        Self::save_member(e, &m);
        fleet.push_back(target.clone());
        e.storage().instance().set(&Key::Fleet, &fleet);
        e.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
        TargetAdded { target, label }.publish(e);
    }

    /// Start handing a contract to a new owner. This is how a contract leaves
    /// the fleet. It needs the same approvals and timelock as an upgrade,
    /// because a new owner can change the contract's code.
    pub fn propose_handover(e: &Env, member: Address, target: Address, new_owner: Address) {
        let cfg = Self::council_auth(e, &member);
        let mut m = Self::member(e, &target);
        if m.locked_by != 0 {
            panic_with_error!(e, Error::TargetBusy);
        }
        let eta = now(e) + cfg.delay;
        let h = Handover {
            target: target.clone(),
            new_owner: new_owner.clone(),
            approvals: vec![e, member],
            eta,
        };
        m.locked_by = HANDOVER_LOCK;
        Self::save_member(e, &m);
        Self::save_handover(e, &h);
        HandoverProposed {
            target,
            new_owner,
            eta,
        }
        .publish(e);
    }

    pub fn approve_handover(e: &Env, member: Address, target: Address) -> u32 {
        let _ = Self::council_auth(e, &member);
        let mut h = Self::handover(e, target);
        if h.approvals.contains(&member) {
            panic_with_error!(e, Error::AlreadyApproved);
        }
        h.approvals.push_back(member);
        Self::save_handover(e, &h);
        h.approvals.len()
    }

    /// Any council member can stop a handover before it executes.
    pub fn cancel_handover(e: &Env, member: Address, target: Address) {
        let _ = Self::council_auth(e, &member);
        let _ = Self::handover(e, target.clone());
        let mut m = Self::member(e, &target);
        m.locked_by = 0;
        Self::save_member(e, &m);
        e.storage()
            .persistent()
            .remove(&Key::Handover(target.clone()));
        HandoverCancelled { target, member }.publish(e);
    }

    /// Start the two-step ownership transfer and drop the contract from the
    /// fleet. The new owner must accept before `live_until_ledger`. If they do
    /// not, Convoy still owns the contract and it can be added again.
    pub fn execute_handover(e: &Env, target: Address, live_until_ledger: u32) {
        let cfg = Self::config(e);
        let h = Self::handover(e, target.clone());
        if h.approvals.len() < cfg.threshold {
            panic_with_error!(e, Error::NeedsApprovals);
        }
        if now(e) < h.eta {
            panic_with_error!(e, Error::TooEarly);
        }
        if now(e) > h.eta + cfg.grace {
            panic_with_error!(e, Error::Expired);
        }
        e.storage()
            .persistent()
            .remove(&Key::Handover(target.clone()));
        e.storage()
            .persistent()
            .remove(&Key::Member(target.clone()));
        let mut fleet = Self::fleet(e);
        if let Some(i) = fleet.first_index_of(&target) {
            fleet.remove(i);
        }
        e.storage().instance().set(&Key::Fleet, &fleet);
        e.invoke_contract::<()>(
            &target,
            &Symbol::new(e, "transfer_ownership"),
            vec![e, h.new_owner.into_val(e), live_until_ledger.into_val(e)],
        );
        HandoverExecuted {
            target,
            new_owner: h.new_owner,
        }
        .publish(e);
    }

    // ----- plans -----

    /// Propose a fleet upgrade. The proposer's approval counts as the first.
    pub fn propose(
        e: &Env,
        proposer: Address,
        upgrades: Vec<Upgrade>,
        canary: u32,
        note: String,
    ) -> u64 {
        let cfg = Self::council_auth(e, &proposer);
        let n = upgrades.len();
        if n == 0 || n > MAX_BATCH {
            panic_with_error!(e, Error::BadBatchSize);
        }
        if canary >= n {
            panic_with_error!(e, Error::BadCanary);
        }
        let id: u64 = e.storage().instance().get(&Key::NextPlan).unwrap_or(1);
        let mut previous = Vec::new(e);
        for i in 0..n {
            let u = upgrades.get_unchecked(i);
            for j in (i + 1)..n {
                if upgrades.get_unchecked(j).target == u.target {
                    panic_with_error!(e, Error::DuplicateTarget);
                }
            }
            let mut m = Self::member(e, &u.target);
            if m.locked_by != 0 {
                panic_with_error!(e, Error::TargetLocked);
            }
            Self::assert_owned(e, &u.target);
            let current = Self::current_hash(e, &u.target);
            if current == u.wasm_hash {
                panic_with_error!(e, Error::NoOpUpgrade);
            }
            previous.push_back(current);
            m.locked_by = id;
            Self::save_member(e, &m);
        }
        let t = now(e);
        let plan = Plan {
            id,
            proposer: proposer.clone(),
            note,
            upgrades,
            previous,
            approvals: vec![e, proposer.clone()],
            canary,
            applied: 0,
            status: Status::Queued,
            created_at: t,
            eta: t + cfg.delay,
            stage_at: 0,
        };
        Self::save_plan(e, &plan);
        e.storage().instance().set(&Key::NextPlan, &(id + 1));
        e.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
        PlanProposed {
            plan_id: id,
            proposer,
            size: n,
            eta: plan.eta,
        }
        .publish(e);
        id
    }

    pub fn approve(e: &Env, member: Address, plan_id: u64) -> u32 {
        let _ = Self::council_auth(e, &member);
        let mut plan = Self::plan(e, plan_id);
        if plan.status != Status::Queued {
            panic_with_error!(e, Error::WrongStatus);
        }
        if plan.approvals.contains(&member) {
            panic_with_error!(e, Error::AlreadyApproved);
        }
        plan.approvals.push_back(member.clone());
        let approvals = plan.approvals.len();
        Self::save_plan(e, &plan);
        PlanApproved {
            plan_id,
            member,
            approvals,
        }
        .publish(e);
        approvals
    }

    /// Any council member can stop a plan before it starts running.
    pub fn cancel(e: &Env, member: Address, plan_id: u64) {
        let _ = Self::council_auth(e, &member);
        let mut plan = Self::plan(e, plan_id);
        if plan.status != Status::Queued {
            panic_with_error!(e, Error::WrongStatus);
        }
        plan.status = Status::Cancelled;
        Self::unlock(e, &plan);
        Self::save_plan(e, &plan);
        PlanCancelled { plan_id, member }.publish(e);
    }

    /// Run the next stage of a plan. Anyone can call this once the plan is
    /// approved and its timelock has passed. Returns the plan's new status.
    pub fn execute(e: &Env, plan_id: u64) -> Status {
        let cfg = Self::config(e);
        let mut plan = Self::plan(e, plan_id);
        let t = now(e);
        let (from, to) = match plan.status {
            Status::Queued => {
                if plan.approvals.len() < cfg.threshold {
                    panic_with_error!(e, Error::NeedsApprovals);
                }
                if t < plan.eta {
                    panic_with_error!(e, Error::TooEarly);
                }
                if t > plan.eta + cfg.grace {
                    panic_with_error!(e, Error::Expired);
                }
                let end = if plan.canary > 0 {
                    plan.canary
                } else {
                    plan.upgrades.len()
                };
                (0, end)
            }
            Status::Canary => {
                if t < plan.stage_at + cfg.soak {
                    panic_with_error!(e, Error::TooEarly);
                }
                (plan.applied, plan.upgrades.len())
            }
            _ => panic_with_error!(e, Error::WrongStatus),
        };

        let me = e.current_contract_address();
        for i in from..to {
            let u = plan.upgrades.get_unchecked(i);
            let before = plan.previous.get_unchecked(i);
            if Self::current_hash(e, &u.target) != before {
                panic_with_error!(e, Error::CodeDrifted);
            }
            UpgradeableClient::new(e, &u.target).upgrade(&u.wasm_hash, &me);
            Self::verify(e, &u);
            ContractUpgraded {
                plan_id,
                target: u.target.clone(),
                from: before,
                to: u.wasm_hash.clone(),
            }
            .publish(e);
        }

        plan.applied = to;
        plan.stage_at = t;
        plan.status = if to == plan.upgrades.len() {
            Status::Executed
        } else {
            Status::Canary
        };
        if plan.status == Status::Executed {
            Self::unlock(e, &plan);
        }
        Self::save_plan(e, &plan);
        PlanStage {
            plan_id,
            status: plan.status,
            applied: plan.applied,
        }
        .publish(e);
        plan.status
    }

    /// Put every contract the plan touched back on the code it ran before.
    /// One council member is enough: rollback only restores code the fleet
    /// was already running. A finished plan can be rolled back only inside the
    /// window. A plan paused at its canary stage can always be rolled back, so
    /// it can never get stuck half way.
    pub fn rollback(e: &Env, member: Address, plan_id: u64) -> u32 {
        let cfg = Self::council_auth(e, &member);
        let mut plan = Self::plan(e, plan_id);
        if plan.status != Status::Executed && plan.status != Status::Canary {
            panic_with_error!(e, Error::WrongStatus);
        }
        if plan.status == Status::Executed && now(e) > plan.stage_at + cfg.rollback_window {
            panic_with_error!(e, Error::RollbackClosed);
        }
        let me = e.current_contract_address();
        for i in 0..plan.applied {
            let u = plan.upgrades.get_unchecked(i);
            if Self::current_hash(e, &u.target) != u.wasm_hash {
                panic_with_error!(e, Error::StaleRollback);
            }
            let back = plan.previous.get_unchecked(i);
            UpgradeableClient::new(e, &u.target).upgrade(&back, &me);
            if Self::current_hash(e, &u.target) != back {
                panic_with_error!(e, Error::HashMismatch);
            }
            ContractUpgraded {
                plan_id,
                target: u.target.clone(),
                from: u.wasm_hash.clone(),
                to: back,
            }
            .publish(e);
        }
        if plan.status == Status::Canary {
            Self::unlock(e, &plan);
        }
        plan.status = Status::RolledBack;
        Self::save_plan(e, &plan);
        PlanRolledBack {
            plan_id,
            member,
            reverted: plan.applied,
        }
        .publish(e);
        plan.applied
    }

    // ----- views -----

    pub fn config(e: &Env) -> Config {
        e.storage().instance().get(&Key::Config).unwrap()
    }

    pub fn fleet(e: &Env) -> Vec<Address> {
        e.storage()
            .instance()
            .get(&Key::Fleet)
            .unwrap_or(Vec::new(e))
    }

    /// Every contract in the fleet with the code hash it runs right now.
    pub fn fleet_status(e: &Env) -> Vec<MemberView> {
        let mut out = Vec::new(e);
        for a in Self::fleet(e).iter() {
            let m = Self::member(e, &a);
            let wasm_hash = match a.executable() {
                Some(Executable::Wasm(h)) => Some(h),
                _ => None,
            };
            out.push_back(MemberView {
                address: m.address,
                label: m.label,
                added_at: m.added_at,
                locked_by: m.locked_by,
                wasm_hash,
            });
        }
        out
    }

    pub fn plan(e: &Env, plan_id: u64) -> Plan {
        e.storage()
            .persistent()
            .get(&Key::Plan(plan_id))
            .unwrap_or_else(|| panic_with_error!(e, Error::UnknownPlan))
    }

    pub fn handover(e: &Env, target: Address) -> Handover {
        e.storage()
            .persistent()
            .get(&Key::Handover(target))
            .unwrap_or_else(|| panic_with_error!(e, Error::UnknownHandover))
    }

    pub fn plan_count(e: &Env) -> u64 {
        e.storage()
            .instance()
            .get::<_, u64>(&Key::NextPlan)
            .unwrap_or(1)
            - 1
    }

    // ----- internals -----

    fn council_auth(e: &Env, member: &Address) -> Config {
        member.require_auth();
        let cfg = Self::config(e);
        if !cfg.council.contains(member) {
            panic_with_error!(e, Error::NotCouncil);
        }
        cfg
    }

    fn member(e: &Env, target: &Address) -> Member {
        e.storage()
            .persistent()
            .get(&Key::Member(target.clone()))
            .unwrap_or_else(|| panic_with_error!(e, Error::UnknownTarget))
    }

    fn save_member(e: &Env, m: &Member) {
        let key = Key::Member(m.address.clone());
        e.storage().persistent().set(&key, m);
        e.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
    }

    fn save_handover(e: &Env, h: &Handover) {
        let key = Key::Handover(h.target.clone());
        e.storage().persistent().set(&key, h);
        e.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
    }

    fn save_plan(e: &Env, p: &Plan) {
        let key = Key::Plan(p.id);
        e.storage().persistent().set(&key, p);
        e.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
    }

    fn unlock(e: &Env, plan: &Plan) {
        for u in plan.upgrades.iter() {
            if let Some(mut m) = e
                .storage()
                .persistent()
                .get::<_, Member>(&Key::Member(u.target.clone()))
            {
                if m.locked_by == plan.id {
                    m.locked_by = 0;
                    Self::save_member(e, &m);
                }
            }
        }
    }

    /// Code hash the contract runs now, read from the ledger.
    fn current_hash(e: &Env, target: &Address) -> BytesN<32> {
        match target.executable() {
            Some(Executable::Wasm(h)) => h,
            _ => panic_with_error!(e, Error::NotAContract),
        }
    }

    fn is_owned(e: &Env, target: &Address) -> bool {
        let owner = e.try_invoke_contract::<Option<Address>, soroban_sdk::Error>(
            target,
            &symbol_short!("get_owner"),
            Vec::<Val>::new(e),
        );
        matches!(owner, Ok(Ok(Some(o))) if o == e.current_contract_address())
    }

    fn assert_owned(e: &Env, target: &Address) {
        if !Self::is_owned(e, target) {
            panic_with_error!(e, Error::NotOwnedByConvoy);
        }
    }

    /// Checks after a swap: ledger hash, reported version, health.
    fn verify(e: &Env, u: &Upgrade) {
        if Self::current_hash(e, &u.target) != u.wasm_hash {
            panic_with_error!(e, Error::HashMismatch);
        }
        if u.expect_version != 0 {
            let v: u32 =
                e.invoke_contract(&u.target, &symbol_short!("version"), Vec::<Val>::new(e));
            if v != u.expect_version {
                panic_with_error!(e, Error::VersionMismatch);
            }
        }
        if u.check_health {
            let ok: bool =
                e.invoke_contract(&u.target, &symbol_short!("health"), Vec::<Val>::new(e));
            if !ok {
                panic_with_error!(e, Error::Unhealthy);
            }
        }
    }
}

fn now(e: &Env) -> u64 {
    e.ledger().timestamp()
}

#[cfg(test)]
mod test;
