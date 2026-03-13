const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("RoleManager", function () {
  let roleManager;
  let admin, beekeeper, processor, oracle, distributor, unauthorized;

  // Pre-compute role hashes to match the contract constants
  const BEEKEEPER_ROLE = ethers.keccak256(ethers.toUtf8Bytes("BEEKEEPER"));
  const PROCESSOR_ROLE = ethers.keccak256(ethers.toUtf8Bytes("PROCESSOR"));
  const ORACLE_ROLE = ethers.keccak256(ethers.toUtf8Bytes("ORACLE"));
  const DISTRIBUTOR_ROLE = ethers.keccak256(ethers.toUtf8Bytes("DISTRIBUTOR"));
  const DEFAULT_ADMIN_ROLE = ethers.ZeroHash; // 0x00...00

  beforeEach(async function () {
    [admin, beekeeper, processor, oracle, distributor, unauthorized] =
      await ethers.getSigners();

    const RoleManager = await ethers.getContractFactory("RoleManager");
    roleManager = await RoleManager.deploy(admin.address);
    await roleManager.waitForDeployment();
  });

  // =================================================================
  // Deployment
  // =================================================================

  describe("Deployment", function () {
    it("should grant DEFAULT_ADMIN_ROLE to the admin address", async function () {
      expect(await roleManager.isAdmin(admin.address)).to.equal(true);
      expect(await roleManager.checkRole(DEFAULT_ADMIN_ROLE, admin.address)).to.equal(true);
    });

    it("should not grant admin role to other addresses", async function () {
      expect(await roleManager.isAdmin(beekeeper.address)).to.equal(false);
    });

    it("should revert if zero address is passed as admin", async function () {
      const RoleManager = await ethers.getContractFactory("RoleManager");
      await expect(
        RoleManager.deploy(ethers.ZeroAddress)
      ).to.be.revertedWith("RoleManager: admin is zero address");
    });
  });

  // =================================================================
  // Role Constants
  // =================================================================

  describe("Role Constants", function () {
    it("BEEKEEPER_ROLE matches keccak256('BEEKEEPER')", async function () {
      expect(await roleManager.BEEKEEPER_ROLE()).to.equal(BEEKEEPER_ROLE);
    });

    it("PROCESSOR_ROLE matches keccak256('PROCESSOR')", async function () {
      expect(await roleManager.PROCESSOR_ROLE()).to.equal(PROCESSOR_ROLE);
    });

    it("ORACLE_ROLE matches keccak256('ORACLE')", async function () {
      expect(await roleManager.ORACLE_ROLE()).to.equal(ORACLE_ROLE);
    });

    it("DISTRIBUTOR_ROLE matches keccak256('DISTRIBUTOR')", async function () {
      expect(await roleManager.DISTRIBUTOR_ROLE()).to.equal(DISTRIBUTOR_ROLE);
    });

    it("all four role constants are unique", async function () {
      const roles = [BEEKEEPER_ROLE, PROCESSOR_ROLE, ORACLE_ROLE, DISTRIBUTOR_ROLE];
      const unique = new Set(roles);
      expect(unique.size).to.equal(roles.length);
    });
  });

  // =================================================================
  // grantActorRole
  // =================================================================

  describe("grantActorRole", function () {
    it("admin can grant BEEKEEPER_ROLE", async function () {
      await roleManager.connect(admin).grantActorRole(BEEKEEPER_ROLE, beekeeper.address);
      expect(await roleManager.checkRole(BEEKEEPER_ROLE, beekeeper.address)).to.equal(true);
    });

    it("admin can grant PROCESSOR_ROLE", async function () {
      await roleManager.connect(admin).grantActorRole(PROCESSOR_ROLE, processor.address);
      expect(await roleManager.checkRole(PROCESSOR_ROLE, processor.address)).to.equal(true);
    });

    it("admin can grant ORACLE_ROLE", async function () {
      await roleManager.connect(admin).grantActorRole(ORACLE_ROLE, oracle.address);
      expect(await roleManager.checkRole(ORACLE_ROLE, oracle.address)).to.equal(true);
    });

    it("admin can grant DISTRIBUTOR_ROLE", async function () {
      await roleManager.connect(admin).grantActorRole(DISTRIBUTOR_ROLE, distributor.address);
      expect(await roleManager.checkRole(DISTRIBUTOR_ROLE, distributor.address)).to.equal(true);
    });

    it("should emit ActorRoleGranted event with correct parameters", async function () {
      const tx = await roleManager.connect(admin).grantActorRole(BEEKEEPER_ROLE, beekeeper.address);
      const receipt = await tx.wait();
      const block = await ethers.provider.getBlock(receipt.blockNumber);

      await expect(tx)
        .to.emit(roleManager, "ActorRoleGranted")
        .withArgs(BEEKEEPER_ROLE, beekeeper.address, admin.address, block.timestamp);
    });

    it("non-admin cannot grant roles", async function () {
      await expect(
        roleManager.connect(unauthorized).grantActorRole(BEEKEEPER_ROLE, beekeeper.address)
      ).to.be.reverted;
    });

    it("should revert when granting role to zero address", async function () {
      await expect(
        roleManager.connect(admin).grantActorRole(BEEKEEPER_ROLE, ethers.ZeroAddress)
      ).to.be.revertedWith("RoleManager: account is zero address");
    });

    it("granting the same role twice does not revert (idempotent)", async function () {
      await roleManager.connect(admin).grantActorRole(BEEKEEPER_ROLE, beekeeper.address);
      await roleManager.connect(admin).grantActorRole(BEEKEEPER_ROLE, beekeeper.address);
      expect(await roleManager.checkRole(BEEKEEPER_ROLE, beekeeper.address)).to.equal(true);
    });

    it("one account can hold multiple roles", async function () {
      await roleManager.connect(admin).grantActorRole(BEEKEEPER_ROLE, beekeeper.address);
      await roleManager.connect(admin).grantActorRole(PROCESSOR_ROLE, beekeeper.address);
      expect(await roleManager.checkRole(BEEKEEPER_ROLE, beekeeper.address)).to.equal(true);
      expect(await roleManager.checkRole(PROCESSOR_ROLE, beekeeper.address)).to.equal(true);
    });
  });

  // =================================================================
  // revokeActorRole
  // =================================================================

  describe("revokeActorRole", function () {
    beforeEach(async function () {
      // Grant roles first so we can revoke them
      await roleManager.connect(admin).grantActorRole(BEEKEEPER_ROLE, beekeeper.address);
      await roleManager.connect(admin).grantActorRole(ORACLE_ROLE, oracle.address);
    });

    it("admin can revoke a granted role", async function () {
      await roleManager.connect(admin).revokeActorRole(BEEKEEPER_ROLE, beekeeper.address);
      expect(await roleManager.checkRole(BEEKEEPER_ROLE, beekeeper.address)).to.equal(false);
    });

    it("should emit ActorRoleRevoked event with correct parameters", async function () {
      const tx = await roleManager.connect(admin).revokeActorRole(ORACLE_ROLE, oracle.address);
      const receipt = await tx.wait();
      const block = await ethers.provider.getBlock(receipt.blockNumber);

      await expect(tx)
        .to.emit(roleManager, "ActorRoleRevoked")
        .withArgs(ORACLE_ROLE, oracle.address, admin.address, block.timestamp);
    });

    it("non-admin cannot revoke roles", async function () {
      await expect(
        roleManager.connect(unauthorized).revokeActorRole(BEEKEEPER_ROLE, beekeeper.address)
      ).to.be.reverted;
    });

    it("revoking a role that was not granted does not revert", async function () {
      // distributor was never granted DISTRIBUTOR_ROLE — should not revert
      await roleManager.connect(admin).revokeActorRole(DISTRIBUTOR_ROLE, distributor.address);
      expect(await roleManager.checkRole(DISTRIBUTOR_ROLE, distributor.address)).to.equal(false);
    });

    it("oracle role can be revoked and re-granted (key rotation)", async function () {
      // Simulate oracle key compromise: revoke old, grant new
      const newOracle = unauthorized; // reuse signer as new oracle
      await roleManager.connect(admin).revokeActorRole(ORACLE_ROLE, oracle.address);
      await roleManager.connect(admin).grantActorRole(ORACLE_ROLE, newOracle.address);

      expect(await roleManager.checkRole(ORACLE_ROLE, oracle.address)).to.equal(false);
      expect(await roleManager.checkRole(ORACLE_ROLE, newOracle.address)).to.equal(true);
    });
  });

  // =================================================================
  // checkRole (view helper)
  // =================================================================

  describe("checkRole", function () {
    it("returns true for a granted role", async function () {
      await roleManager.connect(admin).grantActorRole(PROCESSOR_ROLE, processor.address);
      expect(await roleManager.checkRole(PROCESSOR_ROLE, processor.address)).to.equal(true);
    });

    it("returns false for a role that was not granted", async function () {
      expect(await roleManager.checkRole(PROCESSOR_ROLE, processor.address)).to.equal(false);
    });

    it("returns false after a role is revoked", async function () {
      await roleManager.connect(admin).grantActorRole(PROCESSOR_ROLE, processor.address);
      await roleManager.connect(admin).revokeActorRole(PROCESSOR_ROLE, processor.address);
      expect(await roleManager.checkRole(PROCESSOR_ROLE, processor.address)).to.equal(false);
    });
  });

  // =================================================================
  // isAdmin (view helper)
  // =================================================================

  describe("isAdmin", function () {
    it("returns true for the deployer (admin)", async function () {
      expect(await roleManager.isAdmin(admin.address)).to.equal(true);
    });

    it("returns false for non-admin addresses", async function () {
      expect(await roleManager.isAdmin(beekeeper.address)).to.equal(false);
      expect(await roleManager.isAdmin(unauthorized.address)).to.equal(false);
    });
  });
});
