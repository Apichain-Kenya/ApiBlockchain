# ApiChain Kenya — Blockchain Component

## Instructions for Claude Code

This file is the single source of truth for this project.
You must keep it updated as the project evolves.

After every working session, update this file to reflect:

- Any new decisions made (architecture, design, tooling)
- Any completed items (move them to the completed checklist)
- Any new items discovered for the "What Comes Next" section
- Any changes to contract logic, function signatures, or state machine

Do not wait to be asked. Updating this file is part of completing any task.
If you are unsure whether something is worth recording, record it.

## CLAUDE.md — Project Context for Claude Code

**Student:** Ian Ndolo Mwau | **Reg No:** SCT211-0034/2022
**Unit:** ICS 2406 Computer Systems Project — BSc CS Year 4 (JKUAT)
**Supervisor:** Dr. Agnes Mindila
**My scope:** Blockchain component only (smart contracts, testing, deployment)

---

## Project Overview

ApiChain Kenya is a blockchain-based organic honey traceability system for Kenya's
smallholder honey value chain. The system enables end-to-end traceability of honey
batches from hive to distribution using Ethereum smart contracts.

The project is built by a team of 3. Teammates own:
- UI / HCI layer
- Data Engineering / Geo-AI layer / Analytics layer

My responsibility is the **blockchain layer only** — smart contracts, RBAC, oracle
interface, testing, and gas analysis.

---

## Research Objectives (from Proposal)

1. Model honey batch traceability as a deterministic state-transition system in Solidity.
2. Design role-based access control restricting state changes to authorized actors.
3. Implement hybrid on-chain/off-chain storage anchoring cryptographic hashes.
4. Integrate a structured oracle interface for validated off-chain data.
5. Evaluate functional correctness, gas efficiency, and security using Hardhat tests.

---

## Architecture Decisions (Locked In)

### Oracle Trust Model
- **Chosen: Option A — Single trusted EOA** holds `ORACLE_ROLE`
- Only the oracle can call `anchorLabProof()` (S2 → S3 transition)
- Lab submission is entirely off-chain; oracle is the sole on-chain actor for lab verification
- **Production upgrade path:** migrate `ORACLE_ROLE` to a 2-of-3 multi-sig wallet
- Document this limitation explicitly in the evaluation chapter

### Tokenization
- **Deferred.** Strong batch traceability takes priority over tokenization.
- `BatchToken.sol` (ERC-721) is a planned future contract but NOT in scope for the prototype.
- When added, it will call `createBatch()` internally and link a `tokenId` to a `batchId`.
- Tokenization must serve traceability — not the other way around.

### Storage Strategy
- **Hybrid on-chain / off-chain architecture**
- Raw data (lab PDFs, images, GPS records) stays off-chain (IPFS / object storage)
- Only `bytes32` keccak256 / SHA-256 hash anchors are stored on-chain
- `bytes32` chosen over `string` — fixed 32-byte storage slot, gas efficient

### Apiary Registration
- Apiary registration is **off-chain**. Its hash is anchored at batch creation.
- S0 (Registered) and S1 (Batch Created) are **merged**. Batch creation is the
  first on-chain event.

---

## State Machine (6 States, Strictly Ordered)

```
[init] --> CREATED (S0)
               |
               | recordHarvest()         [BEEKEEPER]
               v
           HARVESTED (S1)
               |
               | recordProcessing()      [BEEKEEPER | PROCESSOR]
               v
           PROCESSED (S2)
               |
               | anchorLabProof()        [ORACLE only]
               v
          LAB_VERIFIED (S3)
               |
               | recordPackaging()       [BEEKEEPER | PROCESSOR]
               | guard: labVerified == true
               v
           PACKAGED (S4)
               |
               | recordDistribution()    [DISTRIBUTOR | ADMIN]
               v
          DISTRIBUTED (S5)  <-- terminal state
```

**Rules enforced in code:**
- No state skipping — each function checks the exact current state via `inState` modifier
- `labVerified` bool is set redundantly alongside the state enum at S3 (defensive redundancy)
- `recordPackaging` checks BOTH `state == LAB_VERIFIED` AND `labVerified == true`
- Terminal state: once DISTRIBUTED, no further transitions are possible

---

## Roles (5 Total)

| Role Constant        | Actor                  | Key Permissions                        |
|----------------------|------------------------|----------------------------------------|
| `DEFAULT_ADMIN_ROLE` | System admin           | Grants/revokes all roles               |
| `BEEKEEPER_ROLE`     | Registered beekeeper   | createBatch, recordHarvest, recordPackaging |
| `PROCESSOR_ROLE`     | Processor/aggregator   | recordProcessing, recordPackaging      |
| `ORACLE_ROLE`        | Trusted oracle EOA     | anchorLabProof only                    |
| `DISTRIBUTOR_ROLE`   | Distributor/logistics  | recordDistribution                     |

---

## Smart Contract Architecture

### Contract 1: `RoleManager.sol`
- Extends OpenZeppelin `AccessControl`
- Defines all 5 role constants as `bytes32 keccak256` identifiers
- `grantActorRole(role, account)` — admin only
- `revokeActorRole(role, account)` — admin only (use immediately if oracle key compromised)
- `checkRole(role, account)` — view helper for cross-contract calls
- `isAdmin(account)` — view helper
- Emits `ActorRoleGranted` and `ActorRoleRevoked` events with timestamps

### Contract 2: `TraceabilityRegistry.sol`
- Imports and depends on `RoleManager` (address injected at constructor, stored as `immutable`)
- Implements the full 6-state deterministic state machine
- Core storage: `mapping(bytes32 => Batch) private batches`
- Batch enumeration: `bytes32[] private allBatchIds` + `mapping(bytes32 => bool) private batchExists`

**`Batch` struct fields:**
```
batchId, beekeeper                          // identity
state (BatchState enum), labVerified (bool) // state machine
apiaryHash, metadataHash                    // anchored at S0
harvestHash                                 // anchored at S1
processHash                                 // anchored at S2
labProofHash                                // anchored at S3
packagingHash                               // anchored at S4
distributionHash                            // anchored at S5
createdAt, harvestedAt, processedAt,        // block.timestamp per transition
labVerifiedAt, packagedAt, distributedAt
```

**Modifiers:**
- `onlyRole(bytes32 role)` — reverts with `UnauthorizedRole` custom error
- `batchMustExist(bytes32 batchId)` — reverts with `BatchNotFound`
- `inState(bytes32 batchId, BatchState expected)` — reverts with `InvalidStateTransition`

**Custom errors (cheaper than revert strings):**
- `UnauthorizedRole(address caller, bytes32 requiredRole)`
- `BatchNotFound(bytes32 batchId)`
- `BatchAlreadyExists(bytes32 batchId)`
- `InvalidStateTransition(bytes32 batchId, BatchState current, BatchState expected)`
- `LabVerificationRequired(bytes32 batchId)`
- `ZeroHashNotAllowed(string field)`

**State transition functions:**
- `createBatch(batchId, apiaryHash, metadataHash)` — BEEKEEPER
- `recordHarvest(batchId, harvestHash)` — BEEKEEPER (must be original creator)
- `recordProcessing(batchId, processHash)` — BEEKEEPER or PROCESSOR
- `anchorLabProof(batchId, proofHash)` — ORACLE only
- `recordPackaging(batchId, packagingHash)` — BEEKEEPER or PROCESSOR
- `recordDistribution(batchId, distributionHash)` — DISTRIBUTOR or ADMIN

**Read/view functions:**
- `getBatch(batchId)` — returns full Batch struct
- `getBatchState(batchId)` — returns BatchState enum only
- `isLabVerified(batchId)` — returns bool
- `getBatchCount()` — returns total number of batches
- `getBatchIdsPaginated(offset, limit)` — paginated enumeration
- `getBatchHashes(batchId)` — returns all 6 hash anchors
- `getBatchTimeline(batchId)` — returns all 6 timestamps
- `getRoleManagerAddress()` — returns RoleManager contract address

**Events (one per transition, indexed for off-chain querying):**
- `BatchCreated(batchId, beekeeper, apiaryHash, metadataHash, timestamp)`
- `HarvestRecorded(batchId, harvestHash, timestamp)`
- `ProcessingRecorded(batchId, processHash, recordedBy, timestamp)`
- `LabProofAnchored(batchId, labProofHash, oracle, timestamp)`
- `PackagingRecorded(batchId, packagingHash, timestamp)`
- `DistributionRecorded(batchId, distributionHash, timestamp)`

### Contract 3: `BatchToken.sol` (DEFERRED — not yet written)
- ERC-721 token per batch for optional tokenization layer
- Will call `createBatch()` internally when minted
- Links `tokenId` to `batchId` for consumer-facing QR verification

---

## Compilation Results

Compiled against `solc 0.8.26` (bundled), target `0.8.20`, zero errors.

| Contract               | Bytecode Size | % of 24KB limit | Functions | Events | Custom Errors |
|------------------------|---------------|-----------------|-----------|--------|----------------|
| RoleManager.sol        | 2,127 bytes   | 8.7%            | 15        | 5      | 2              |
| TraceabilityRegistry.sol | 8,220 bytes | 33.4%           | 14        | 6      | 6              |

Both contracts are well within Ethereum's 24KB deployment size limit.

---

## Project Setup

### Tech Stack
- **Solidity:** `^0.8.20`
- **Framework:** Hardhat v2 (JavaScript, CommonJS)
- **Testing:** Mocha + Chai + Ethers.js v6
- **OpenZeppelin:** `@openzeppelin/contracts` (AccessControl)
- **Node.js:** v25.2.1 (warning: Hardhat recommends v22 LTS — works but note this)

### File Structure
```
ApiBlockchain/
├── contracts/
│   ├── RoleManager.sol
│   └── TraceabilityRegistry.sol
├── scripts/
│   └── deploy.js
├── test/
│   ├── RoleManager.test.js
│   ├── TraceabilityRegistry.test.js
│   └── integration.test.js
├── hardhat.config.js
├── package.json
└── node_modules/
```

### Key Commands
```bash
# Compile contracts
npx hardhat compile

# Run tests
npx hardhat test

# Run tests with gas report
REPORT_GAS=true npx hardhat test

# Start local blockchain node
npx hardhat node

# Deploy to local node (requires node running in another terminal)
npx hardhat run scripts/deploy.js --network localhost

# Deploy to Sepolia testnet (requires .env setup)
npx hardhat run scripts/deploy.js --network sepolia
```

### Install from Scratch
```bash
mkdir ApiBlockchain && cd ApiBlockchain
npx hardhat init
# Select: A Javascript project using Mocha and Ethers.js
# Answer Y to install dependencies
npm install @openzeppelin/contracts
```

---

## What Has Been Completed

- [x] Proposal analysis and assumption review
- [x] Oracle trust model decided (Option A, single EOA)
- [x] State machine finalized (6 states, S0-S5, no S7)
- [x] S0/S1 merge decision (apiary off-chain, createBatch = first on-chain event)
- [x] Lab verification flow decided (oracle only, no dual-anchor)
- [x] `RoleManager.sol` — written, documented, compiled clean
- [x] `TraceabilityRegistry.sol` — written, documented, compiled clean
- [x] `deploy.js` — deployment script written
- [x] Hardhat project initialized and compiling
- [x] `hardhat.config.js` — updated to use `@nomicfoundation/hardhat-toolbox` (includes chai-matchers, gas reporter)
- [x] `RoleManager.test.js` — 27 tests (deployment, role constants, grant/revoke, events, edge cases)
- [x] `TraceabilityRegistry.test.js` — 71 tests (all 6 transitions, access control, state skipping, view functions, edge cases)
- [x] `integration.test.js` — 20 tests (full S0→S5 lifecycle, concurrent batches, oracle key rotation, gas analysis)
- [x] **Full test suite: 118/118 passing**

---

## Test Results Summary

### Test Coverage by Category (per Proposal Section 3.7)

| Category | Tests | File(s) |
|----------|-------|---------|
| Functional testing (state transitions, events) | 42 | TraceabilityRegistry.test.js, integration.test.js |
| Access control testing (unauthorized reverts) | 24 | RoleManager.test.js, TraceabilityRegistry.test.js |
| Gas analysis (per-function measurement) | 6 | integration.test.js |
| Security/edge cases (zero hashes, duplicates, skipping) | 22 | TraceabilityRegistry.test.js |
| Lifecycle simulation (S0→S5 with all roles) | 14 | integration.test.js |
| View/read function correctness | 10 | TraceabilityRegistry.test.js |

### Gas Measurements (from integration tests)

| Function | Gas Used |
|----------|----------|
| `createBatch` | 215,004 |
| `recordHarvest` | 82,461 |
| `recordProcessing` | 86,543 |
| `anchorLabProof` | 82,612 |
| `recordPackaging` | 86,372 |
| `recordDistribution` | 85,430 |

`createBatch` is the most expensive (~215K gas) because it initializes the full
Batch struct in storage. Subsequent transitions average ~85K gas (updating 2-3
storage slots each). All are well within block gas limits.

---

## What Comes Next

### After Tests:
- Gas efficiency analysis and optimization report
- Security assessment documentation
- `BatchToken.sol` (ERC-721, optional/deferred)
- Final project documentation and write-up

---

## Key Design Principles (Do Not Deviate Without Review)

1. **Tokenization serves traceability, not the reverse.** Do not add ERC-721/ERC-20
   logic that doesn't directly strengthen provenance tracking.

2. **Oracle is the single on-chain actor for lab verification.** Do not add a
   separate `submitLabVerification` function for the lab officer — lab submission
   is entirely off-chain.

3. **No state skipping.** Every transition checks the exact expected state.
   Do not change `inState` to check `>=` or any range comparison.

4. **Hashes only on-chain.** Never store raw strings, addresses of external parties,
   or large data blobs in contract storage. Everything is `bytes32`.

5. **`labVerified` flag is intentionally redundant.** Do not remove it.
   It is a defensive guard independent of the state enum.

6. **Lifecycle terminates at DISTRIBUTED (S5).** There is no S6 Closed/Sold state.

---

## References (from Proposal)
- Marchesi et al. (2022) — event-driven traceability in Ethereum
- Almiani et al. (2025) — FHC blockchain honey traceability framework
- Casino et al. (2019) — systematic review of blockchain applications
- Nakamoto (2008) — Bitcoin whitepaper (oracle limitation basis)
- Hevner et al. (2004) — Design Science Research methodology
- OpenZeppelin AccessControl — https://docs.openzeppelin.com/contracts/access-control
