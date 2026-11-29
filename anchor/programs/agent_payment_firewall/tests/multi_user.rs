//! Permissionless, multi-owner isolation (MU-01…MU-04). Three independent owners create their
//! own policies on ONE chain, all naming the SAME agent key — exactly what public mode looks
//! like (every user picks the app's shared agent). Every guarantee below is enforced by the
//! program itself, independent of the backend.

#![allow(clippy::result_large_err)]

mod common;

use {
    agent_payment_firewall::errors::AgentPayError,
    anchor_lang::{error::ErrorCode as AnchorErrorCode, prelude::Pubkey},
    common::*,
    litesvm::LiteSVM,
    solana_keypair::Keypair,
    solana_signer::Signer,
};

struct User {
    owner: Keypair,
    policy: Pubkey,
    vault: Pubkey,
    merchant: Pubkey,
    merchant_ata: Pubkey,
}

struct World {
    svm: LiteSVM,
    agent: Keypair,
    mint: Pubkey,
    users: Vec<User>,
}

/// Owners A, B, C: own policy (default limits), own allowlisted merchant, vault funded 100.
fn world() -> World {
    let mut svm = new_svm();
    let mint_authority = funded_keypair(&mut svm);
    let agent = funded_keypair(&mut svm); // the shared "server" agent
    let mint = create_mint(&mut svm, &mint_authority, &mint_authority.pubkey());
    let mut users = Vec::new();
    for _ in 0..3 {
        let owner = funded_keypair(&mut svm);
        let policy_id = random_policy_id();
        let (policy, _) = policy_pda(&owner.pubkey(), &policy_id);
        // Permissionless: any wallet can create a policy naming any agent.
        send(
            &mut svm,
            &[initialize_policy_ix(
                &owner.pubkey(),
                &mint,
                policy_id,
                agent.pubkey(),
                DEFAULT_MAX_PER_TX,
                DEFAULT_DAILY_LIMIT,
            )],
            &owner,
            &[],
        )
        .expect("each owner can create a policy");
        let vault = vault_address(&policy, &mint);
        let merchant = Pubkey::new_unique();
        send(&mut svm, &[add_merchant_ix(&owner.pubkey(), &policy, &merchant)], &owner, &[]).expect("add merchant");
        let merchant_ata = create_ata(&mut svm, &owner, &merchant, &mint);
        mint_to(&mut svm, &mint_authority, &mint, &vault, &mint_authority, 100 * ONE);
        users.push(User { owner, policy, vault, merchant, merchant_ata });
    }
    World { svm, agent, mint, users }
}

fn pay(w: &mut World, policy: Pubkey, merchant: Pubkey, signer: &Keypair, amount: u64) -> litesvm::types::TransactionResult {
    let req = payment_request(&policy, &signer.pubkey(), &merchant, &w.mint, amount);
    let ix = execute_payment_ix(&payment_accounts(&signer.pubkey(), &policy, &merchant, &w.mint, &req.request_hash), &req);
    let s = signer.insecure_clone();
    send(&mut w.svm, &[ix], &s, &[])
}

/// MU-01: all three owners create policies and the shared agent pays each policy's own merchant;
/// only that policy's vault and counter move.
#[test]
fn mu01_three_owners_each_create_and_use_their_own_policy() {
    let mut w = world();
    for i in 0..3 {
        let p = fetch_policy(&w.svm, &w.users[i].policy);
        assert_eq!(p.owner, w.users[i].owner.pubkey());
        assert_eq!(p.agent, w.agent.pubkey());
    }
    let agent = w.agent.insecure_clone();
    for (i, amount) in [(0usize, 2 * ONE), (1, 3 * ONE), (2, 4 * ONE)] {
        let (policy, merchant) = (w.users[i].policy, w.users[i].merchant);
        pay(&mut w, policy, merchant, &agent, amount).expect("authorized payment");
    }
    for (i, amount) in [(0usize, 2 * ONE), (1, 3 * ONE), (2, 4 * ONE)] {
        assert_eq!(token_balance(&w.svm, &w.users[i].vault), 100 * ONE - amount, "only own vault debited");
        assert_eq!(token_balance(&w.svm, &w.users[i].merchant_ata), amount);
        assert_eq!(fetch_policy(&w.svm, &w.users[i].policy).spent_today, amount, "independent counters");
    }
}

/// MU-02: owner A cannot manage owner B's policy (pause, update limits/agent, allowlist, withdraw).
#[test]
fn mu02_owner_a_cannot_modify_owner_b_policy() {
    let mut w = world();
    let a = w.users[0].owner.insecure_clone();
    let b_policy = w.users[1].policy;
    let before = fetch_policy(&w.svm, &b_policy);

    let r = send(&mut w.svm, &[pause_policy_ix(&a.pubkey(), &b_policy)], &a, &[]);
    assert_error_code(r, custom(AgentPayError::UnauthorizedOwner));
    let r = send(
        &mut w.svm,
        &[update_policy_ix(&a.pubkey(), &b_policy, Some(u64::MAX / 4), Some(u64::MAX / 4), Some(a.pubkey()))],
        &a,
        &[],
    );
    assert_error_code(r, custom(AgentPayError::UnauthorizedOwner));
    let r = send(&mut w.svm, &[add_merchant_ix(&a.pubkey(), &b_policy, &a.pubkey())], &a, &[]);
    assert_error_code(r, custom(AgentPayError::UnauthorizedOwner));
    let a_ata = create_ata(&mut w.svm, &a, &a.pubkey(), &w.mint);
    let r = send(
        &mut w.svm,
        &[withdraw_ix(
            &WithdrawAccounts { owner: a.pubkey(), policy: b_policy, mint: w.mint, vault: w.users[1].vault, destination: a_ata },
            ONE,
        )],
        &a,
        &[],
    );
    assert_error_code(r, custom(AgentPayError::UnauthorizedOwner));

    let after = fetch_policy(&w.svm, &b_policy);
    assert_eq!((after.is_paused, after.max_per_tx, after.daily_limit, after.agent), (before.is_paused, before.max_per_tx, before.daily_limit, before.agent));
    assert_eq!(token_balance(&w.svm, &w.users[1].vault), 100 * ONE);
}

/// MU-03: owner B cannot spend through owner A's policy — not by signing as agent, and the shared
/// agent cannot route A's funds to B's merchant (not on A's allowlist).
#[test]
fn mu03_nobody_can_spend_through_another_owners_policy() {
    let mut w = world();
    let (a_policy, b_merchant) = (w.users[0].policy, w.users[1].merchant);
    let b_owner = w.users[1].owner.insecure_clone();
    let a_merchant = w.users[0].merchant;

    // B signs execute_payment for A's policy → not the policy's agent.
    let r = pay(&mut w, a_policy, a_merchant, &b_owner, ONE);
    assert_error_code(r, custom(AgentPayError::UnauthorizedAgent));
    // The shared agent tries to pay B's merchant from A's vault → no allowlist entry in A.
    let agent = w.agent.insecure_clone();
    let r = pay(&mut w, a_policy, b_merchant, &agent, ONE);
    assert_error_code(r, framework(AnchorErrorCode::AccountNotInitialized));

    assert_eq!(token_balance(&w.svm, &w.users[0].vault), 100 * ONE, "A's vault untouched");
    assert_eq!(token_balance(&w.svm, &w.users[1].merchant_ata), 0);
    assert_eq!(fetch_policy(&w.svm, &a_policy).spent_today, 0);
}

/// MU-04: limits are per policy and cannot be bypassed: A at its daily limit and over its
/// per-payment limit is refused while B and C keep working.
#[test]
fn mu04_limits_are_enforced_per_policy() {
    let mut w = world();
    let agent = w.agent.insecure_clone();
    let (a_policy, a_merchant) = (w.users[0].policy, w.users[0].merchant);
    let r = pay(&mut w, a_policy, a_merchant, &agent, DEFAULT_MAX_PER_TX + 1);
    assert_error_code(r, custom(AgentPayError::ExceedsMaxPerTx));
    pay(&mut w, a_policy, a_merchant, &agent, DEFAULT_MAX_PER_TX).expect("10");
    pay(&mut w, a_policy, a_merchant, &agent, DEFAULT_MAX_PER_TX).expect("20 = daily limit");
    let r = pay(&mut w, a_policy, a_merchant, &agent, 1);
    assert_error_code(r, custom(AgentPayError::ExceedsDailyLimit));

    for i in 1..3 {
        let (policy, merchant) = (w.users[i].policy, w.users[i].merchant);
        pay(&mut w, policy, merchant, &agent, DEFAULT_MAX_PER_TX).expect("other owners unaffected");
    }
    assert_eq!(fetch_policy(&w.svm, &a_policy).spent_today, DEFAULT_DAILY_LIMIT);
}
