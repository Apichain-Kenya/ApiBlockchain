// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./RoleManager.sol";

/**
 * @title TraceabilityRegistry
 * @author ApiChain Kenya -- IAN NDOLO MWAU (SCT211-0034/2022)
 *
 * @notice Core smart contract for ApiChain Kenya's blockchain-based
 *         organic honey traceability system.
 *
 *         Models honey batch traceability as a deterministic
 *         state-transition system enforced through role-restricted
 *         functions. Implements a hybrid on-chain/off-chain storage
 *         architecture: raw data (lab reports, images, GPS records)
 *         remains off-chain; only Keccak-256 cryptographic hash
 *         anchors are stored immutably on-chain.
 *
 * @dev    Depends on RoleManager for all access control decisions.
 *         The RoleManager address is set at construction and is
 *         immutable -- redeploy if the RoleManager must be replaced.
 *
 * State machine (6 states, strictly ordered, no skipping):
 *
 *   [init] --> CREATED
 *              |
 *              v  recordHarvest()         [BEEKEEPER]
 *           HARVESTED
 *              |
 *              v  recordProcessing()      [BEEKEEPER | PROCESSOR]
 *           PROCESSED
 *              |
 *              v  anchorLabProof()        [ORACLE only]
 *           LAB_VERIFIED
 *              |
 *              v  recordPackaging()       [BEEKEEPER | PROCESSOR]
 *           PACKAGED
 *              |
 *              v  recordDistribution()    [DISTRIBUTOR | ADMIN]
 *           DISTRIBUTED  <-- terminal state
 *
 * Data anchoring strategy:
 *   All hashes are bytes32 (single EVM storage slot, gas efficient).
 *   Off-chain hash computation uses keccak256 or SHA-256 before
 *   submission. Consumers verify integrity by recomputing the hash
 *   of the off-chain document and comparing to the on-chain anchor.
 *
 * Oracle trust model (prototype):
 *   A single trusted EOA holds ORACLE_ROLE (Option A). This address
 *   is the only actor permitted to transition PROCESSED -> LAB_VERIFIED.
 *   See RoleManager.sol for the production upgrade path to multi-sig.
 */
contract TraceabilityRegistry {

    // ---------------------------------------------------------------
    // State machine types
    // ---------------------------------------------------------------

    /**
     * @dev BatchState encodes the lifecycle position of a honey batch.
     *      Values are uint8 under the hood (Solidity enum default).
     *      Strict sequential enforcement means no transition can skip
     *      a state -- each function checks the exact expected state.
     */
    enum BatchState {
        CREATED,        // S0: batch registered on-chain
        HARVESTED,      // S1: harvest hash anchored
        PROCESSED,      // S2: processing hash anchored
        LAB_VERIFIED,   // S3: oracle-anchored lab proof, labVerified=true
        PACKAGED,       // S4: packaging hash anchored
        DISTRIBUTED     // S5: terminal -- distribution hash anchored
    }

    // ---------------------------------------------------------------
    // Core data structure
    // ---------------------------------------------------------------

    /**
     * @dev The Batch struct is the single source of truth for a
     *      honey batch's on-chain state. Stored in the `batches`
     *      mapping keyed by a bytes32 batchId.
     *
     *      Storage layout note: Solidity packs struct fields into
     *      32-byte slots where possible. The current layout uses
     *      approximately 9 storage slots per batch. Optimization
     *      is possible (e.g. packing bools with state enum) but
     *      is deferred for readability at prototype stage.
     */
    struct Batch {

        // --- Identity ---
        bytes32 batchId;            // echoed for convenience in return structs
        address beekeeper;          // EOA that called createBatch()

        // --- State machine ---
        BatchState state;
        bool labVerified;           // set true by anchorLabProof(), guards
                                    // the S3->S4 transition independently
                                    // of state enum (defensive redundancy)

        // --- Hash anchors (bytes32 = single storage slot each) ---
        // All hashes computed off-chain and submitted; never computed
        // on-chain to avoid gas overhead and oracle dependency.
        bytes32 apiaryHash;         // keccak256(apiary record) -- at S0
        bytes32 metadataHash;       // keccak256(batch metadata) -- at S0
        bytes32 harvestHash;        // keccak256(harvest record) -- at S1
        bytes32 processHash;        // keccak256(processing record) -- at S2
        bytes32 labProofHash;       // keccak256(oracle proof package) -- at S3
        bytes32 packagingHash;      // keccak256(packaging record) -- at S4
        bytes32 distributionHash;   // keccak256(distribution record) -- at S5

        // --- Timestamps ---
        // block.timestamp (seconds since Unix epoch). Acceptable
        // precision for supply chain audit trails (not financial use).
        uint256 createdAt;
        uint256 harvestedAt;
        uint256 processedAt;
        uint256 labVerifiedAt;
        uint256 packagedAt;
        uint256 distributedAt;
    }

    // ---------------------------------------------------------------
    // Storage
    // ---------------------------------------------------------------

    /// @dev Immutable reference to the deployed RoleManager contract.
    RoleManager private immutable roleManager;

    /// @dev Primary store: batchId => Batch struct.
    ///      Private to enforce access through getter functions only.
    mapping(bytes32 => Batch) private batches;

    /// @dev Guards against duplicate batch registration. O(1) lookup.
    mapping(bytes32 => bool) private batchExists;

    /// @dev Ordered list of all batchIds for enumeration by the frontend.
    ///      Append-only -- batches are never removed.
    bytes32[] private allBatchIds;

    // ---------------------------------------------------------------
    // Events
    // ---------------------------------------------------------------

    /**
     * @notice Emitted when a new honey batch is registered on-chain.
     * @param batchId      Unique identifier for this batch.
     * @param beekeeper    Address of the creating beekeeper.
     * @param apiaryHash   Hash of the associated apiary record.
     * @param metadataHash Hash of the batch metadata document.
     * @param timestamp    Block timestamp of creation.
     */
    event BatchCreated(
        bytes32 indexed batchId,
        address indexed beekeeper,
        bytes32 apiaryHash,
        bytes32 metadataHash,
        uint256 timestamp
    );

    /**
     * @notice Emitted when harvest data is anchored (S0 -> S1).
     * @param batchId     The batch transitioning to HARVESTED.
     * @param harvestHash Hash of the harvest record document.
     * @param timestamp   Block timestamp.
     */
    event HarvestRecorded(
        bytes32 indexed batchId,
        bytes32 harvestHash,
        uint256 timestamp
    );

    /**
     * @notice Emitted when processing data is anchored (S1 -> S2).
     * @param batchId     The batch transitioning to PROCESSED.
     * @param processHash Hash of the processing/handling record.
     * @param recordedBy  Address of the actor (beekeeper or processor).
     * @param timestamp   Block timestamp.
     */
    event ProcessingRecorded(
        bytes32 indexed batchId,
        bytes32 processHash,
        address indexed recordedBy,
        uint256 timestamp
    );

    /**
     * @notice Emitted when the oracle anchors a lab verification proof
     *         (S2 -> S3). This is the critical trust-gating event.
     * @param batchId      The batch transitioning to LAB_VERIFIED.
     * @param labProofHash Hash of the oracle's proof package
     *                     (structured document including lab results,
     *                     file CID, timestamp, verifier signature).
     * @param oracle       The oracle EOA address that submitted the proof.
     * @param timestamp    Block timestamp.
     */
    event LabProofAnchored(
        bytes32 indexed batchId,
        bytes32 labProofHash,
        address indexed oracle,
        uint256 timestamp
    );

    /**
     * @notice Emitted when packaging data is anchored (S3 -> S4).
     * @param batchId       The batch transitioning to PACKAGED.
     * @param packagingHash Hash of the packaging record.
     * @param timestamp     Block timestamp.
     */
    event PackagingRecorded(
        bytes32 indexed batchId,
        bytes32 packagingHash,
        uint256 timestamp
    );

    /**
     * @notice Emitted when distribution is recorded (S4 -> S5).
     *         This is the terminal lifecycle event.
     * @param batchId          The batch transitioning to DISTRIBUTED.
     * @param distributionHash Hash of the distribution record.
     * @param timestamp        Block timestamp.
     */
    event DistributionRecorded(
        bytes32 indexed batchId,
        bytes32 distributionHash,
        uint256 timestamp
    );

    // ---------------------------------------------------------------
    // Errors (custom errors -- cheaper than revert strings in Solidity 0.8+)
    // ---------------------------------------------------------------

    /// @dev Thrown when caller lacks the required role.
    error UnauthorizedRole(address caller, bytes32 requiredRole);

    /// @dev Thrown when a batchId is not found in the registry.
    error BatchNotFound(bytes32 batchId);

    /// @dev Thrown when attempting to register a batchId that already exists.
    error BatchAlreadyExists(bytes32 batchId);

    /// @dev Thrown when a state transition is attempted from the wrong state.
    error InvalidStateTransition(
        bytes32 batchId,
        BatchState currentState,
        BatchState expectedState
    );

    /// @dev Thrown when recordPackaging is called and labVerified is false.
    ///      Should not occur if state machine is correct, but acts as a
    ///      defensive guard.
    error LabVerificationRequired(bytes32 batchId);

    /// @dev Thrown when a zero-value hash is submitted (likely a bug).
    error ZeroHashNotAllowed(string field);

    // ---------------------------------------------------------------
    // Modifiers
    // ---------------------------------------------------------------

    /**
     * @dev Reverts with UnauthorizedRole if msg.sender does not hold
     *      the specified role in the RoleManager contract.
     */
    modifier onlyRole(bytes32 role) {
        if (!roleManager.checkRole(role, msg.sender)) {
            revert UnauthorizedRole(msg.sender, role);
        }
        _;
    }

    /**
     * @dev Reverts with BatchNotFound if the batchId has not been
     *      registered via createBatch().
     */
    modifier batchMustExist(bytes32 batchId) {
        if (!batchExists[batchId]) {
            revert BatchNotFound(batchId);
        }
        _;
    }

    /**
     * @dev Enforces strict state ordering. Reverts with
     *      InvalidStateTransition if the batch is not in exactly
     *      the expected state. This prevents any state skipping.
     */
    modifier inState(bytes32 batchId, BatchState expected) {
        BatchState current = batches[batchId].state;
        if (current != expected) {
            revert InvalidStateTransition(batchId, current, expected);
        }
        _;
    }

    // ---------------------------------------------------------------
    // Constructor
    // ---------------------------------------------------------------

    /**
     * @param roleManagerAddress Address of the deployed RoleManager.
     *        Must be a valid contract address. Stored as immutable
     *        to save gas on every role check (no SLOAD needed).
     */
    constructor(address roleManagerAddress) {
        require(
            roleManagerAddress != address(0),
            "TraceabilityRegistry: zero address for RoleManager"
        );
        roleManager = RoleManager(roleManagerAddress);
    }

    // ---------------------------------------------------------------
    // State transition functions
    // ---------------------------------------------------------------

    /**
     * @notice Registers a new honey batch on-chain. This is the entry
     *         point for the traceability lifecycle.
     *
     * @dev    Apiary registration is assumed to have occurred off-chain.
     *         The apiary record is anchored here as a hash.
     *         batchId must be unique -- generated off-chain as
     *         keccak256(abi.encodePacked(beekeeperAddress, uuid, chainId))
     *         to prevent collisions across deployments.
     *
     * @param batchId      Unique batch identifier (off-chain generated).
     * @param apiaryHash   keccak256 of the structured apiary record.
     * @param metadataHash keccak256 of the batch metadata document.
     *
     * Emits: BatchCreated
     * Access: BEEKEEPER_ROLE
     */
    function createBatch(
        bytes32 batchId,
        bytes32 apiaryHash,
        bytes32 metadataHash
    )
        external
        onlyRole(roleManager.BEEKEEPER_ROLE())
    {
        // Guard: no duplicate batch IDs
        if (batchExists[batchId]) {
            revert BatchAlreadyExists(batchId);
        }

        // Guard: reject zero hashes (indicates a likely off-chain bug)
        if (apiaryHash == bytes32(0))   revert ZeroHashNotAllowed("apiaryHash");
        if (metadataHash == bytes32(0)) revert ZeroHashNotAllowed("metadataHash");

        // Write batch to storage
        batches[batchId] = Batch({
            batchId:          batchId,
            beekeeper:        msg.sender,
            state:            BatchState.CREATED,
            labVerified:      false,
            apiaryHash:       apiaryHash,
            metadataHash:     metadataHash,
            harvestHash:      bytes32(0),
            processHash:      bytes32(0),
            labProofHash:     bytes32(0),
            packagingHash:    bytes32(0),
            distributionHash: bytes32(0),
            createdAt:        block.timestamp,
            harvestedAt:      0,
            processedAt:      0,
            labVerifiedAt:    0,
            packagedAt:       0,
            distributedAt:    0
        });

        batchExists[batchId] = true;
        allBatchIds.push(batchId);

        emit BatchCreated(
            batchId,
            msg.sender,
            apiaryHash,
            metadataHash,
            block.timestamp
        );
    }

    /**
     * @notice Anchors the harvest record hash. Transitions CREATED -> HARVESTED.
     *
     * @dev    Only the beekeeper who created the batch can record harvest.
     *         This enforces producer-level accountability for harvest claims.
     *
     * @param batchId     The batch to transition.
     * @param harvestHash keccak256 of the harvest record document
     *                    (includes date, quantity, hive IDs, GPS tag).
     *
     * Emits: HarvestRecorded
     * Access: BEEKEEPER_ROLE
     * Guard:  state == CREATED
     */
    function recordHarvest(bytes32 batchId, bytes32 harvestHash)
        external
        onlyRole(roleManager.BEEKEEPER_ROLE())
        batchMustExist(batchId)
        inState(batchId, BatchState.CREATED)
    {
        if (harvestHash == bytes32(0)) revert ZeroHashNotAllowed("harvestHash");

        // Additional check: only the original beekeeper can record harvest
        require(
            batches[batchId].beekeeper == msg.sender,
            "TraceabilityRegistry: only the creating beekeeper can record harvest"
        );

        batches[batchId].harvestHash  = harvestHash;
        batches[batchId].state        = BatchState.HARVESTED;
        batches[batchId].harvestedAt  = block.timestamp;

        emit HarvestRecorded(batchId, harvestHash, block.timestamp);
    }

    /**
     * @notice Anchors the processing/handling record hash.
     *         Transitions HARVESTED -> PROCESSED.
     *
     * @dev    Permits both BEEKEEPER and PROCESSOR roles because in
     *         Kenya's honey value chain, smallholder beekeepers often
     *         handle their own processing, while cooperative aggregators
     *         may process on behalf of multiple producers.
     *
     * @param batchId     The batch to transition.
     * @param processHash keccak256 of the processing record document
     *                    (includes extraction method, filtering,
     *                    moisture measurement, handling notes).
     *
     * Emits: ProcessingRecorded
     * Access: BEEKEEPER_ROLE or PROCESSOR_ROLE
     * Guard:  state == HARVESTED
     */
    function recordProcessing(bytes32 batchId, bytes32 processHash)
        external
        batchMustExist(batchId)
        inState(batchId, BatchState.HARVESTED)
    {
        // Dual-role check: modifier pattern does not support OR logic cleanly
        bool isBeekeeper = roleManager.checkRole(
            roleManager.BEEKEEPER_ROLE(), msg.sender
        );
        bool isProcessor = roleManager.checkRole(
            roleManager.PROCESSOR_ROLE(), msg.sender
        );

        if (!isBeekeeper && !isProcessor) {
            revert UnauthorizedRole(msg.sender, roleManager.PROCESSOR_ROLE());
        }

        if (processHash == bytes32(0)) revert ZeroHashNotAllowed("processHash");

        batches[batchId].processHash  = processHash;
        batches[batchId].state        = BatchState.PROCESSED;
        batches[batchId].processedAt  = block.timestamp;

        emit ProcessingRecorded(batchId, processHash, msg.sender, block.timestamp);
    }

    /**
     * @notice Oracle anchors the lab verification proof hash.
     *         Transitions PROCESSED -> LAB_VERIFIED.
     *
     * @dev    This is the critical trust-gating function. Only the
     *         address holding ORACLE_ROLE can call this. The oracle
     *         submits a single proofHash representing a structured
     *         proof package that was validated off-chain:
     *
     *         Proof package includes:
     *           - recordHash: keccak256 of structured lab result record
     *           - fileHash / CID: pointer to IPFS/object storage
     *           - metadataHash: optional additional metadata
     *           - timestamp: oracle-side timestamp
     *           - verifierSignature: optional off-chain verifier sig
     *
     *         The proofHash = keccak256(abi.encode(all above fields))
     *         computed off-chain before submission.
     *
     *         Sets labVerified = true as a defensive redundant flag.
     *
     * @param batchId    The batch to transition.
     * @param proofHash  keccak256 of the oracle's validated proof package.
     *
     * Emits: LabProofAnchored
     * Access: ORACLE_ROLE (single trusted EOA -- see RoleManager.sol)
     * Guard:  state == PROCESSED
     */
    function anchorLabProof(bytes32 batchId, bytes32 proofHash)
        external
        onlyRole(roleManager.ORACLE_ROLE())
        batchMustExist(batchId)
        inState(batchId, BatchState.PROCESSED)
    {
        if (proofHash == bytes32(0)) revert ZeroHashNotAllowed("proofHash");

        batches[batchId].labProofHash   = proofHash;
        batches[batchId].state          = BatchState.LAB_VERIFIED;
        batches[batchId].labVerified    = true;         // defensive flag
        batches[batchId].labVerifiedAt  = block.timestamp;

        emit LabProofAnchored(batchId, proofHash, msg.sender, block.timestamp);
    }

    /**
     * @notice Anchors the packaging record hash.
     *         Transitions LAB_VERIFIED -> PACKAGED.
     *
     * @dev    Requires labVerified == true as a defensive guard
     *         independent of the state enum check. This ensures that
     *         even if a future refactor inadvertently allows reaching
     *         LAB_VERIFIED state without setting the flag, packaging
     *         will still be blocked.
     *
     *         Packaging includes jar linkage (unit count, jar IDs,
     *         QR code assignments) for downstream retail traceability.
     *
     * @param batchId       The batch to transition.
     * @param packagingHash keccak256 of the packaging record document
     *                      (includes unit count, jar IDs, QR codes).
     *
     * Emits: PackagingRecorded
     * Access: BEEKEEPER_ROLE or PROCESSOR_ROLE
     * Guard:  state == LAB_VERIFIED AND labVerified == true
     */
    function recordPackaging(bytes32 batchId, bytes32 packagingHash)
        external
        batchMustExist(batchId)
        inState(batchId, BatchState.LAB_VERIFIED)
    {
        // Defensive guard independent of state enum
        if (!batches[batchId].labVerified) {
            revert LabVerificationRequired(batchId);
        }

        // Dual-role check
        bool isBeekeeper = roleManager.checkRole(
            roleManager.BEEKEEPER_ROLE(), msg.sender
        );
        bool isProcessor = roleManager.checkRole(
            roleManager.PROCESSOR_ROLE(), msg.sender
        );

        if (!isBeekeeper && !isProcessor) {
            revert UnauthorizedRole(msg.sender, roleManager.PROCESSOR_ROLE());
        }

        if (packagingHash == bytes32(0)) revert ZeroHashNotAllowed("packagingHash");

        batches[batchId].packagingHash  = packagingHash;
        batches[batchId].state          = BatchState.PACKAGED;
        batches[batchId].packagedAt     = block.timestamp;

        emit PackagingRecorded(batchId, packagingHash, block.timestamp);
    }

    /**
     * @notice Records the final distribution event.
     *         Transitions PACKAGED -> DISTRIBUTED (terminal state).
     *
     * @dev    Once DISTRIBUTED, no further state transitions are
     *         possible. This is the terminal state of the lifecycle.
     *         The batch record remains readable on-chain permanently.
     *
     * @param batchId          The batch to transition.
     * @param distributionHash keccak256 of the distribution handover
     *                         record (includes retailer ID, handover
     *                         timestamp, transport reference).
     *
     * Emits: DistributionRecorded
     * Access: DISTRIBUTOR_ROLE or DEFAULT_ADMIN_ROLE
     * Guard:  state == PACKAGED
     */
    function recordDistribution(bytes32 batchId, bytes32 distributionHash)
        external
        batchMustExist(batchId)
        inState(batchId, BatchState.PACKAGED)
    {
        // Dual-role check: DISTRIBUTOR or ADMIN
        bool isDistributor = roleManager.checkRole(
            roleManager.DISTRIBUTOR_ROLE(), msg.sender
        );
        bool isAdmin = roleManager.isAdmin(msg.sender);

        if (!isDistributor && !isAdmin) {
            revert UnauthorizedRole(msg.sender, roleManager.DISTRIBUTOR_ROLE());
        }

        if (distributionHash == bytes32(0)) {
            revert ZeroHashNotAllowed("distributionHash");
        }

        batches[batchId].distributionHash = distributionHash;
        batches[batchId].state            = BatchState.DISTRIBUTED;
        batches[batchId].distributedAt    = block.timestamp;

        emit DistributionRecorded(batchId, distributionHash, block.timestamp);
    }

    // ---------------------------------------------------------------
    // Read functions (view -- no gas cost when called externally)
    // ---------------------------------------------------------------

    /**
     * @notice Returns the full Batch struct for a given batchId.
     * @dev    Returns a memory copy. Reverts if batch does not exist.
     * @param batchId The batch to query.
     * @return The complete Batch struct including all hashes and timestamps.
     */
    function getBatch(bytes32 batchId)
        external
        view
        batchMustExist(batchId)
        returns (Batch memory)
    {
        return batches[batchId];
    }

    /**
     * @notice Returns only the current state of a batch.
     * @dev    Cheaper than getBatch() when only state is needed.
     * @param batchId The batch to query.
     * @return Current BatchState enum value.
     */
    function getBatchState(bytes32 batchId)
        external
        view
        batchMustExist(batchId)
        returns (BatchState)
    {
        return batches[batchId].state;
    }

    /**
     * @notice Returns whether a batch has passed lab verification.
     * @dev    Useful for quick consumer-facing checks without fetching
     *         the full batch struct.
     * @param batchId The batch to query.
     * @return True if labVerified flag is set (oracle has anchored proof).
     */
    function isLabVerified(bytes32 batchId)
        external
        view
        batchMustExist(batchId)
        returns (bool)
    {
        return batches[batchId].labVerified;
    }

    /**
     * @notice Returns the total number of registered batches.
     * @return Count of all batches ever registered (including terminal ones).
     */
    function getBatchCount() external view returns (uint256) {
        return allBatchIds.length;
    }

    /**
     * @notice Returns a paginated slice of all batch IDs.
     * @dev    Pagination prevents out-of-gas errors when the registry
     *         grows large. Frontend should call repeatedly with
     *         increasing offset until fewer than `limit` results return.
     * @param offset Starting index in the allBatchIds array.
     * @param limit  Maximum number of IDs to return.
     * @return ids   Array of batchId values in registration order.
     */
    function getBatchIdsPaginated(uint256 offset, uint256 limit)
        external
        view
        returns (bytes32[] memory ids)
    {
        uint256 total = allBatchIds.length;

        // If offset is beyond the array, return empty
        if (offset >= total) return new bytes32[](0);

        // Clamp limit to available records
        uint256 count = limit;
        if (offset + limit > total) {
            count = total - offset;
        }

        ids = new bytes32[](count);
        for (uint256 i = 0; i < count; i++) {
            ids[i] = allBatchIds[offset + i];
        }

        return ids;
    }

    /**
     * @notice Returns only the hash anchors for a batch (no metadata).
     * @dev    Useful for a consumer-facing integrity check endpoint
     *         where the full struct is not needed.
     * @param batchId The batch to query.
     * @return apiaryHash       Hash of the apiary record.
     * @return harvestHash      Hash of the harvest record.
     * @return processHash      Hash of the processing record.
     * @return labProofHash     Hash of the oracle lab proof package.
     * @return packagingHash    Hash of the packaging record.
     * @return distributionHash Hash of the distribution record.
     */
    function getBatchHashes(bytes32 batchId)
        external
        view
        batchMustExist(batchId)
        returns (
            bytes32 apiaryHash,
            bytes32 harvestHash,
            bytes32 processHash,
            bytes32 labProofHash,
            bytes32 packagingHash,
            bytes32 distributionHash
        )
    {
        Batch storage b = batches[batchId];
        return (
            b.apiaryHash,
            b.harvestHash,
            b.processHash,
            b.labProofHash,
            b.packagingHash,
            b.distributionHash
        );
    }

    /**
     * @notice Returns only the timestamps for a batch.
     * @dev    Useful for building a timeline view in the frontend
     *         without fetching all hash data.
     * @param batchId The batch to query.
     * @return createdAt      Timestamp of batch creation.
     * @return harvestedAt    Timestamp of harvest recording.
     * @return processedAt    Timestamp of processing recording.
     * @return labVerifiedAt  Timestamp of oracle lab proof anchoring.
     * @return packagedAt     Timestamp of packaging recording.
     * @return distributedAt  Timestamp of distribution recording.
     */
    function getBatchTimeline(bytes32 batchId)
        external
        view
        batchMustExist(batchId)
        returns (
            uint256 createdAt,
            uint256 harvestedAt,
            uint256 processedAt,
            uint256 labVerifiedAt,
            uint256 packagedAt,
            uint256 distributedAt
        )
    {
        Batch storage b = batches[batchId];
        return (
            b.createdAt,
            b.harvestedAt,
            b.processedAt,
            b.labVerifiedAt,
            b.packagedAt,
            b.distributedAt
        );
    }

    /**
     * @notice Returns the address of the RoleManager contract.
     * @dev    Useful for frontend contract wiring and verification.
     */
    function getRoleManagerAddress() external view returns (address) {
        return address(roleManager);
    }
}
