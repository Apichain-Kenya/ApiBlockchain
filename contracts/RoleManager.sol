// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/access/AccessControl.sol";

/**
 * @title RoleManager
 * @author ApiChain Kenya -- IAN NDOLO MWAU (SCT211-0034/2022)
 *
 * @notice Manages role-based access control for the ApiChain Kenya
 *         traceability system. All roles used across the system are
 *         defined and granted/revoked here.
 *
 * @dev Inherits OpenZeppelin AccessControl. The deploying address
 *      receives DEFAULT_ADMIN_ROLE automatically and is responsible
 *      for granting roles to actors before the registry is used.
 *
 * Role hierarchy:
 *  DEFAULT_ADMIN_ROLE  -- grants/revokes all roles, system oversight
 *  BEEKEEPER_ROLE      -- creates batches, records harvest & packaging
 *  PROCESSOR_ROLE      -- records processing & packaging (aggregators)
 *  ORACLE_ROLE         -- single trusted EOA that anchors lab proofs
 *  DISTRIBUTOR_ROLE    -- records final distribution (terminal state)
 *
 * Production upgrade path:
 *  ORACLE_ROLE should be migrated to a 2-of-3 multi-sig wallet
 *  before any mainnet deployment to remove the single point of
 *  failure on the oracle trust model.
 */
contract RoleManager is AccessControl {

    // ---------------------------------------------------------------
    // Role identifiers
    // ---------------------------------------------------------------

    /// @notice Role for registered beekeepers (producers)
    bytes32 public constant BEEKEEPER_ROLE   = keccak256("BEEKEEPER");

    /// @notice Role for processors and aggregators
    bytes32 public constant PROCESSOR_ROLE   = keccak256("PROCESSOR");

    /**
     * @notice Role for the trusted oracle service.
     *
     * @dev    SECURITY NOTE: This is a single trusted EOA in the
     *         prototype (Option A oracle model). The address holding
     *         this role is the only account permitted to call
     *         anchorLabProof() in TraceabilityRegistry. If this key
     *         is compromised, an attacker could anchor false lab
     *         proofs immutably. Mitigation: admin can revoke and
     *         reissue this role via revokeActorRole/grantActorRole.
     *         Production systems should use a multi-sig wallet.
     */
    bytes32 public constant ORACLE_ROLE      = keccak256("ORACLE");

    /// @notice Role for distributors and logistics actors
    bytes32 public constant DISTRIBUTOR_ROLE = keccak256("DISTRIBUTOR");

    // ---------------------------------------------------------------
    // Events
    // ---------------------------------------------------------------

    /**
     * @notice Emitted when an actor is granted a role.
     * @dev    Supplements the RoleGranted event from OpenZeppelin
     *         AccessControl with a human-readable role name for
     *         easier off-chain log filtering.
     */
    event ActorRoleGranted(
        bytes32 indexed role,
        address indexed account,
        address indexed grantedBy,
        uint256 timestamp
    );

    /**
     * @notice Emitted when an actor's role is revoked.
     */
    event ActorRoleRevoked(
        bytes32 indexed role,
        address indexed account,
        address indexed revokedBy,
        uint256 timestamp
    );

    // ---------------------------------------------------------------
    // Constructor
    // ---------------------------------------------------------------

    /**
     * @param admin The address that will receive DEFAULT_ADMIN_ROLE.
     *              In deployment this should be a hardware wallet or
     *              multi-sig, not a hot wallet.
     */
    constructor(address admin) {
        require(admin != address(0), "RoleManager: admin is zero address");
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    // ---------------------------------------------------------------
    // Admin functions
    // ---------------------------------------------------------------

    /**
     * @notice Grants a role to an actor address.
     * @dev    Only callable by DEFAULT_ADMIN_ROLE.
     *         Emits ActorRoleGranted in addition to OZ RoleGranted.
     * @param role    One of the bytes32 role constants defined above.
     * @param account The address to receive the role.
     */
    function grantActorRole(bytes32 role, address account)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        require(account != address(0), "RoleManager: account is zero address");
        _grantRole(role, account);

        emit ActorRoleGranted(role, account, msg.sender, block.timestamp);
    }

    /**
     * @notice Revokes a role from an actor address.
     * @dev    Only callable by DEFAULT_ADMIN_ROLE.
     *         Use this immediately if an oracle key is compromised.
     * @param role    The role to revoke.
     * @param account The address to lose the role.
     */
    function revokeActorRole(bytes32 role, address account)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        _revokeRole(role, account);

        emit ActorRoleRevoked(role, account, msg.sender, block.timestamp);
    }

    // ---------------------------------------------------------------
    // View helpers (used by TraceabilityRegistry modifiers)
    // ---------------------------------------------------------------

    /**
     * @notice Returns true if account holds the given role.
     * @dev    Thin wrapper around OZ hasRole() for explicit
     *         inter-contract calls from TraceabilityRegistry.
     */
    function checkRole(bytes32 role, address account)
        external
        view
        returns (bool)
    {
        return hasRole(role, account);
    }

    /**
     * @notice Returns true if account is a system admin.
     */
    function isAdmin(address account) external view returns (bool) {
        return hasRole(DEFAULT_ADMIN_ROLE, account);
    }
}
