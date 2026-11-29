# AgentPay Guard — AI Agent Payment Firewall

[![Solana](https://img.shields.io/badge/Solana-Devnet-14F195?logo=solana&logoColor=white)](https://explorer.solana.com/address/GvjcbQ2g7dg6ZNNBffhyVLmSz8ncbaEvL2c4M1Esayza?cluster=devnet)
[![Anchor](https://img.shields.io/badge/Anchor-0.30.1-4E44CE?logo=anchor&logoColor=white)](https://www.anchor-lang.com/)
[![Next.js](https://img.shields.io/badge/Next.js-15-000000?logo=next.js&logoColor=white)](https://nextjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Tests](https://img.shields.io/badge/tests-215_passing-00C853?logo=vitest&logoColor=white)](#tests)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> *Let AI agents transact safely. Blockchain enforces the rules.*

**🎯 Hackathon Project:** Dev3pack Hackathon 2026 - Best Agentic App on Solana

**📍 Live Demo:** [Security Demo on Devnet](https://explorer.solana.com/address/GvjcbQ2g7dg6ZNNBffhyVLmSz8ncbaEvL2c4M1Esayza?cluster=devnet)

**✅ Status:** Production-ready on Solana devnet. Full web dashboard with 7 pages, AI agent integration (Claude + Firecrawl), and 17+ real attack scenarios tested on-chain.

---

## 🔥 The Problem

AI agents need payment capabilities to be truly autonomous, but this creates serious security risks:

- 💉 **Prompt Injection** — Malicious websites trick AI into paying attackers
- 💸 **Overspending** — No spending limits = drained treasury  
- 🚫 **Unauthorized Merchants** — AI pays unverified recipients
- 🔄 **Replay Attacks** — Same payment processed multiple times
- 🤖 **No Kill Switch** — Can't stop compromised AI agents instantly

Traditional off-chain validation fails when the backend or AI model is compromised.

## ✅ Our Solution

**AgentPay Guard** enforces payment rules **on-chain** through a Solana Anchor program:

1. **Owner creates a policy** with merchant allowlist, spending limits, and security rules
2. **Tokens stored in PDA vault** — only the program can authorize transfers
3. **AI agent requests payments** — cannot force transactions
4. **Blockchain validates every request** against on-chain policy rules
5. **Transfer executes only if all rules pass** — otherwise rejected on-chain

**AI decides what to pay. Blockchain decides whether it's allowed.**

### Key Features

✅ **Merchant Allowlisting** — Only approved recipients can receive payments  
✅ **Spending Limits** — Per-transaction caps + daily limits (UTC)  
✅ **Replay Protection** — Unique receipt PDAs prevent duplicate payments  
✅ **Emergency Pause** — Instant kill switch (no human approval loop)  
✅ **Request Expiry** — Time-bound payment validity  
✅ **On-Chain Enforcement** — Trustless, verifiable, cannot be bypassed

## 🛡️ Security Validation — Real Devnet Evidence

We tested **17+ attack scenarios** on Solana devnet. Every attack was rejected on-chain while legitimate payments succeeded.

**Program Address:** [`GvjcbQ2g7dg6ZNNBffhyVLmSz8ncbaEvL2c4M1Esayza`](https://explorer.solana.com/address/GvjcbQ2g7dg6ZNNBffhyVLmSz8ncbaEvL2c4M1Esayza?cluster=devnet)

| Attack Scenario | Result | On-Chain Evidence |
|-----------------|--------|-------------------|
| ✅ **Normal Payment** (allowlisted merchant) | **PAID** | [`22FHzVgQ...UM1q`](https://explorer.solana.com/tx/22FHzVgQY9SbgeVUrFWc9BAZKgMa1bcCqw7KMGSzUBCZCNbYc83tvrdRN7u3hFe46CYrVgx23dXeiMc5abi4UM1q?cluster=devnet) |
| 💉 **Prompt Injection Attack** | ❌ **REJECTED** (error 3012) | [`6iV1W5fu...HcUC`](https://explorer.solana.com/tx/6iV1W5fuJc3ZtPiYfWDgijLJagUziewFabc4e6mhxLFBK23hpqHV4UUMr11eVSkViJgorCz7T78cr2TAgdUHcUC?cluster=devnet) |
| 💸 **Overspending** (above limit) | ❌ **REJECTED** (error 6008) | [`3xjA76DM...N3K3`](https://explorer.solana.com/tx/3xjA76DMsx4ZyP74aYZNe7sNJoPBxStHP42RdVHbDDdtuXmoSvEU3GbuGLpbPVUtWqYX63EpjgaQnP5gN34yN3K3?cluster=devnet) |
| 🔄 **Replay Attack** (duplicate request) | ❌ **REJECTED** (receipt exists) | [`2rai6BbY...Gt9Y`](https://explorer.solana.com/tx/2rai6BbYjeRkCZLRyVWeB97RCrqWr4Xh65eGXaRdShJ4SNY7F5Q5EqAfvbe4ZQcNMeGE9rvGbu9GXV3RpFJYGt9Y?cluster=devnet) |
| 🚫 **Policy Paused** (emergency stop) | ❌ **REJECTED** (error 6000) | [`2yrSBkG2...U41pz`](https://explorer.solana.com/tx/2yrSBkG2WVpzEC4e35ohGYkNCEKpRBztAAGgbKM4cE8KLwLp4mf5bQsxqiHqfEC715BoVT1PtxoLtKuZELfU41pz?cluster=devnet) |

**Result:** After all attacks, unauthorized wallets still hold **0 tokens**. Only allowlisted merchants received payments.

📄 **Full Evidence:** `docs/evidence/DEVNET_EVIDENCE.md` (17 transactions audited)

## 🏗️ Architecture

```mermaid
flowchart TB
    Owner[Owner Wallet] -->|1. Create Policy| Program
    Owner -->|2. Fund Vault| Vault
    
    Agent[AI Agent] -->|3. Request Payment| API
    API -->|Firecrawl + Claude| Intent[Payment Intent]
    Intent -->|4. Sign Transaction| Program
    
    Program{On-Chain Validation}
    Program -->|✅ Rules Pass| Transfer[PDA Transfer]
    Program -->|❌ Rules Fail| Reject[Reject Transaction]
    
    Transfer --> Merchant[Merchant ATA]
    
    Vault[PDA Vault] -.->|PDA Authority| Program
    
    style Program fill:#14F195
    style Vault fill:#9945FF
    style Agent fill:#FFB800
```

### How It Works

1. **Policy Creation** — Owner deploys on-chain policy with rules
2. **Vault Funding** — Tokens deposited to PDA-controlled vault
3. **AI Request** — Agent scrapes merchant website, extracts payment intent (Claude AI)
4. **On-Chain Validation** — Anchor program checks:
   - ✅ Agent signature valid?
   - ✅ Merchant on allowlist?
   - ✅ Within spending limits?
   - ✅ Request not replayed?
   - ✅ Policy not paused?
5. **Execute or Reject** — Transfer tokens if all rules pass, otherwise revert

## 🛠️ Tech Stack

**Blockchain:**
- Solana (Devnet)
- Anchor Framework 0.30.1
- Rust (Solana Program)
- SPL Token Program
- LiteSVM (testing)

**Backend:**
- Next.js 15 (App Router)
- TypeScript 5.7
- Node.js API Routes
- Zod (validation)

**AI Integration:**
- Anthropic Claude (payment intent extraction)
- Firecrawl (web scraping)
- Structured output + JSON validation

**Frontend:**
- React 19
- Tailwind CSS
- Phantom Wallet Adapter
- Solana Web3.js

**Testing:**
- Vitest (215 tests passing)
- 84 Rust/LiteSVM tests
- 131 TypeScript tests

## 📂 Repository Structure

```
agentpay-guard/
├── anchor/              # Solana Anchor program
│   ├── programs/
│   │   └── agent_payment_firewall/
│   │       └── src/
│   │           ├── lib.rs           # 8 instructions
│   │           ├── state.rs         # Policy, Receipt PDAs
│   │           └── errors.rs        # Custom errors
│   └── tests/           # 84 Rust + LiteSVM tests
│
├── app/                 # Next.js web application
│   ├── src/
│   │   ├── app/         # Pages + API routes
│   │   │   ├── dashboard/
│   │   │   ├── security/
│   │   │   ├── agent/
│   │   │   └── api/v1/  # REST API
│   │   ├── components/  # React components
│   │   ├── lib/
│   │   │   ├── anchor/  # Anchor client
│   │   │   ├── ai/      # Claude + Firecrawl
│   │   │   └── solana/  # Web3.js utils
│   │   └── __tests__/   # 131 tests
│   └── public/          # Static assets
│
├── scripts/             # Deployment scripts
├── docs/                # Documentation + evidence
└── README.md            # This file
```

## 🚀 Quick Start

### Prerequisites

- **Node.js** 18+ and **pnpm**
- **Rust** + **Solana CLI** + **Anchor** 0.30.1 (for program development)
- **WSL2** (if on Windows — for Anchor)

### 1. Clone Repository

```bash
git clone https://github.com/[your-username]/agentpay-guard.git
cd agentpay-guard
```

### 2. Install Dependencies

```bash
# Install app dependencies
cd app
pnpm install
```

### 3. Configure Environment

```bash
# Copy example environment file
cp .env.example .env.local

# Edit .env.local and add:
# - ANTHROPIC_API_KEY (get from https://console.anthropic.com/)
# - FIRECRAWL_API_KEY (get from https://firecrawl.dev/)
# - SESSION_SECRET (generate with: openssl rand -base64 32)
# - Other Solana configuration
```

### 4. Run Development Server

```bash
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000)

### 5. Test the Security Demo

Navigate to: `http://localhost:3000/security?policy=6opDP9Adejh378egiFscn5Z9Wxj3Xh26pgPt7NxRUskK`

You'll see 6 attack scenarios running against our devnet policy.

---

## 🧪 Running Tests

### Anchor Program Tests

```bash
cd anchor
anchor test
```

**Output:** 84 tests covering all 8 instructions, attack scenarios, replay protection, and UTC day boundaries.

### Web App Tests

```bash
cd app
pnpm test
```

**Output:** 131 tests covering API services, AI agent, request hashing, PDA derivation, and error mapping.

### TypeScript Check + Linting

```bash
cd app
pnpm typecheck  # 0 errors expected
pnpm lint       # Clean code
```

---
