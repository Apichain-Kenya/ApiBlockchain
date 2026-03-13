const { expect } = require("chai");
const { ethers } = require("hardhat");

/**
 * Integration Tests — End-to-End Honey Batch Lifecycle
 *
 * Simulates a realistic S0 → S5 scenario with all five actor roles
 * interacting across both contracts. Also covers gas analysis for
 * each state transition function.
 */
describe("Integration: Full Lifecycle Simulation", function () {
  let roleManager, registry;
  let admin, beekeeper, processor, oracle, distributor;

  // Role hashes
  const BEEKEEPER_ROLE = ethers.keccak256(ethers.toUtf8Bytes("BEEKEEPER"));
  const PROCESSOR_ROLE = ethers.keccak256(ethers.toUtf8Bytes("PROCESSOR"));
  const ORACLE_ROLE = ethers.keccak256(ethers.toUtf8Bytes("ORACLE"));
  const DISTRIBUTOR_ROLE = ethers.keccak256(ethers.toUtf8Bytes("DISTRIBUTOR"));

  const hash = (label) => ethers.keccak256(ethers.toUtf8Bytes(label));

  before(async function () {
    [admin, beekeeper, processor, oracle, distributor] =
      await ethers.getSigners();

    // Deploy contracts
    const RoleManager = await ethers.getContractFactory("RoleManager");
    roleManager = await RoleManager.deploy(admin.address);
    await roleManager.waitForDeployment();

    const Registry = await ethers.getContractFactory("TraceabilityRegistry");
    registry = await Registry.deploy(await roleManager.getAddress());
    await registry.waitForDeployment();

    // Admin grants all roles
    await roleManager.connect(admin).grantActorRole(BEEKEEPER_ROLE, beekeeper.address);
    await roleManager.connect(admin).grantActorRole(PROCESSOR_ROLE, processor.address);
    await roleManager.connect(admin).grantActorRole(ORACLE_ROLE, oracle.address);
    await roleManager.connect(admin).grantActorRole(DISTRIBUTOR_ROLE, distributor.address);
  });

  // =================================================================
  // Scenario 1: Complete honey batch lifecycle (S0 → S5)
  // =================================================================

  describe("Scenario 1: Complete S0 → S5 lifecycle", function () {
    const batchId = ethers.keccak256(ethers.toUtf8Bytes("HONEY-KE-2026-001"));
    const apiaryHash = hash("apiary-mwingi-north-001");
    const metadataHash = hash("metadata-wildflower-5kg");
    const harvestHash = hash("harvest-2026-03-10-hive-A7");
    const processHash = hash("processing-filtered-moisture-18pct");
    const labProofHash = hash("lab-proof-kebs-2026-03-12");
    const packagingHash = hash("packaging-500g-jars-x10-qr");
    const distributionHash = hash("distribution-nairobi-retailer-R42");

    it("S0: Beekeeper creates batch", async function () {
      const tx = await registry.connect(beekeeper).createBatch(batchId, apiaryHash, metadataHash);
      await tx.wait();

      const batch = await registry.getBatch(batchId);
      expect(batch.state).to.equal(0); // CREATED
      expect(batch.beekeeper).to.equal(beekeeper.address);
      expect(await registry.getBatchCount()).to.equal(1);
    });

    it("S1: Beekeeper records harvest", async function () {
      const tx = await registry.connect(beekeeper).recordHarvest(batchId, harvestHash);
      await tx.wait();

      expect(await registry.getBatchState(batchId)).to.equal(1); // HARVESTED
    });

    it("S2: Processor records processing", async function () {
      const tx = await registry.connect(processor).recordProcessing(batchId, processHash);
      await tx.wait();

      expect(await registry.getBatchState(batchId)).to.equal(2); // PROCESSED
    });

    it("S3: Oracle anchors lab proof", async function () {
      const tx = await registry.connect(oracle).anchorLabProof(batchId, labProofHash);
      await tx.wait();

      expect(await registry.getBatchState(batchId)).to.equal(3); // LAB_VERIFIED
      expect(await registry.isLabVerified(batchId)).to.equal(true);
    });

    it("S4: Beekeeper records packaging", async function () {
      const tx = await registry.connect(beekeeper).recordPackaging(batchId, packagingHash);
      await tx.wait();

      expect(await registry.getBatchState(batchId)).to.equal(4); // PACKAGED
    });

    it("S5: Distributor records distribution (terminal)", async function () {
      const tx = await registry.connect(distributor).recordDistribution(batchId, distributionHash);
      await tx.wait();

      expect(await registry.getBatchState(batchId)).to.equal(5); // DISTRIBUTED
    });

    it("Terminal: no further transitions possible", async function () {
      await expect(
        registry.connect(beekeeper).recordHarvest(batchId, harvestHash)
      ).to.be.revertedWithCustomError(registry, "InvalidStateTransition");
    });

    it("Full batch data is retrievable after lifecycle completes", async function () {
      const batch = await registry.getBatch(batchId);
      expect(batch.batchId).to.equal(batchId);
      expect(batch.beekeeper).to.equal(beekeeper.address);
      expect(batch.state).to.equal(5);
      expect(batch.labVerified).to.equal(true);
      expect(batch.apiaryHash).to.equal(apiaryHash);
      expect(batch.metadataHash).to.equal(metadataHash);
      expect(batch.harvestHash).to.equal(harvestHash);
      expect(batch.processHash).to.equal(processHash);
      expect(batch.labProofHash).to.equal(labProofHash);
      expect(batch.packagingHash).to.equal(packagingHash);
      expect(batch.distributionHash).to.equal(distributionHash);
    });

    it("All hashes are retrievable via getBatchHashes", async function () {
      const hashes = await registry.getBatchHashes(batchId);
      expect(hashes[0]).to.equal(apiaryHash);
      expect(hashes[1]).to.equal(harvestHash);
      expect(hashes[2]).to.equal(processHash);
      expect(hashes[3]).to.equal(labProofHash);
      expect(hashes[4]).to.equal(packagingHash);
      expect(hashes[5]).to.equal(distributionHash);
    });

    it("All timestamps are recorded via getBatchTimeline", async function () {
      const timeline = await registry.getBatchTimeline(batchId);
      // All 6 timestamps should be non-zero
      for (let i = 0; i < 6; i++) {
        expect(timeline[i]).to.be.greaterThan(0);
      }
      // Timestamps should be non-decreasing
      for (let i = 1; i < 6; i++) {
        expect(timeline[i]).to.be.greaterThanOrEqual(timeline[i - 1]);
      }
    });
  });

  // =================================================================
  // Scenario 2: Multiple concurrent batches
  // =================================================================

  describe("Scenario 2: Multiple concurrent batches", function () {
    const batch1 = hash("BATCH-A-concurrent");
    const batch2 = hash("BATCH-B-concurrent");
    const batch3 = hash("BATCH-C-concurrent");
    const h = (label) => hash(label);

    it("three batches can exist at different lifecycle stages simultaneously", async function () {
      // Create all three
      await registry.connect(beekeeper).createBatch(batch1, h("ap1"), h("m1"));
      await registry.connect(beekeeper).createBatch(batch2, h("ap2"), h("m2"));
      await registry.connect(beekeeper).createBatch(batch3, h("ap3"), h("m3"));

      // Advance batch1 to HARVESTED
      await registry.connect(beekeeper).recordHarvest(batch1, h("harv1"));

      // Advance batch2 to PROCESSED
      await registry.connect(beekeeper).recordHarvest(batch2, h("harv2"));
      await registry.connect(processor).recordProcessing(batch2, h("proc2"));

      // batch3 stays at CREATED

      expect(await registry.getBatchState(batch1)).to.equal(1); // HARVESTED
      expect(await registry.getBatchState(batch2)).to.equal(2); // PROCESSED
      expect(await registry.getBatchState(batch3)).to.equal(0); // CREATED
    });

    it("batch count reflects all created batches", async function () {
      // 1 from scenario 1 + 3 from this scenario
      expect(await registry.getBatchCount()).to.equal(4);
    });

    it("paginated enumeration returns all batch IDs", async function () {
      const ids = await registry.getBatchIdsPaginated(0, 10);
      expect(ids.length).to.equal(4);
    });
  });

  // =================================================================
  // Scenario 3: Oracle key rotation mid-lifecycle
  // =================================================================

  describe("Scenario 3: Oracle key rotation", function () {
    let newOracle;
    const batchId = hash("BATCH-oracle-rotation");

    before(async function () {
      // Get an extra signer to act as the new oracle
      const signers = await ethers.getSigners();
      newOracle = signers[5];

      // Create and advance a batch to PROCESSED
      await registry.connect(beekeeper).createBatch(batchId, hash("ap-orc"), hash("m-orc"));
      await registry.connect(beekeeper).recordHarvest(batchId, hash("harv-orc"));
      await registry.connect(processor).recordProcessing(batchId, hash("proc-orc"));
    });

    it("old oracle key is compromised — admin revokes and grants new oracle", async function () {
      // Revoke old oracle
      await roleManager.connect(admin).revokeActorRole(ORACLE_ROLE, oracle.address);
      expect(await roleManager.checkRole(ORACLE_ROLE, oracle.address)).to.equal(false);

      // Old oracle can no longer anchor
      await expect(
        registry.connect(oracle).anchorLabProof(batchId, hash("fake-proof"))
      ).to.be.revertedWithCustomError(registry, "UnauthorizedRole");

      // Grant new oracle
      await roleManager.connect(admin).grantActorRole(ORACLE_ROLE, newOracle.address);
      expect(await roleManager.checkRole(ORACLE_ROLE, newOracle.address)).to.equal(true);

      // New oracle successfully anchors
      await registry.connect(newOracle).anchorLabProof(batchId, hash("real-proof"));
      expect(await registry.getBatchState(batchId)).to.equal(3); // LAB_VERIFIED
    });
  });

  // =================================================================
  // Gas Analysis
  // =================================================================

  describe("Gas Analysis", function () {
    const batchId = hash("BATCH-gas-analysis");
    const gasUsed = {};

    it("measures gas for createBatch", async function () {
      const tx = await registry.connect(beekeeper).createBatch(
        batchId, hash("ap-gas"), hash("m-gas")
      );
      const receipt = await tx.wait();
      gasUsed.createBatch = receipt.gasUsed;
      console.log(`        createBatch:        ${receipt.gasUsed.toString()} gas`);
    });

    it("measures gas for recordHarvest", async function () {
      const tx = await registry.connect(beekeeper).recordHarvest(batchId, hash("harv-gas"));
      const receipt = await tx.wait();
      gasUsed.recordHarvest = receipt.gasUsed;
      console.log(`        recordHarvest:      ${receipt.gasUsed.toString()} gas`);
    });

    it("measures gas for recordProcessing", async function () {
      const tx = await registry.connect(processor).recordProcessing(batchId, hash("proc-gas"));
      const receipt = await tx.wait();
      gasUsed.recordProcessing = receipt.gasUsed;
      console.log(`        recordProcessing:   ${receipt.gasUsed.toString()} gas`);
    });

    it("measures gas for anchorLabProof", async function () {
      // Re-grant oracle role to original oracle (was revoked in scenario 3)
      await roleManager.connect(admin).grantActorRole(ORACLE_ROLE, oracle.address);

      const tx = await registry.connect(oracle).anchorLabProof(batchId, hash("lab-gas"));
      const receipt = await tx.wait();
      gasUsed.anchorLabProof = receipt.gasUsed;
      console.log(`        anchorLabProof:     ${receipt.gasUsed.toString()} gas`);
    });

    it("measures gas for recordPackaging", async function () {
      const tx = await registry.connect(beekeeper).recordPackaging(batchId, hash("pkg-gas"));
      const receipt = await tx.wait();
      gasUsed.recordPackaging = receipt.gasUsed;
      console.log(`        recordPackaging:    ${receipt.gasUsed.toString()} gas`);
    });

    it("measures gas for recordDistribution", async function () {
      const tx = await registry.connect(distributor).recordDistribution(batchId, hash("dist-gas"));
      const receipt = await tx.wait();
      gasUsed.recordDistribution = receipt.gasUsed;
      console.log(`        recordDistribution: ${receipt.gasUsed.toString()} gas`);
    });
  });
});
