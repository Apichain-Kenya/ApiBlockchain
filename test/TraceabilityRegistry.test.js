const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("TraceabilityRegistry", function () {
  let roleManager, registry;
  let admin, beekeeper, processor, oracle, distributor, unauthorized;

  // Role hashes
  const BEEKEEPER_ROLE = ethers.keccak256(ethers.toUtf8Bytes("BEEKEEPER"));
  const PROCESSOR_ROLE = ethers.keccak256(ethers.toUtf8Bytes("PROCESSOR"));
  const ORACLE_ROLE = ethers.keccak256(ethers.toUtf8Bytes("ORACLE"));
  const DISTRIBUTOR_ROLE = ethers.keccak256(ethers.toUtf8Bytes("DISTRIBUTOR"));

  // BatchState enum values
  const State = {
    CREATED: 0,
    HARVESTED: 1,
    PROCESSED: 2,
    LAB_VERIFIED: 3,
    PACKAGED: 4,
    DISTRIBUTED: 5,
  };

  // Test hash helpers
  const hash = (label) => ethers.keccak256(ethers.toUtf8Bytes(label));
  const ZERO_HASH = ethers.ZeroHash;

  // Standard test hashes
  const APIARY_HASH = hash("apiary-record-001");
  const METADATA_HASH = hash("metadata-001");
  const HARVEST_HASH = hash("harvest-record-001");
  const PROCESS_HASH = hash("process-record-001");
  const LAB_PROOF_HASH = hash("lab-proof-001");
  const PACKAGING_HASH = hash("packaging-record-001");
  const DISTRIBUTION_HASH = hash("distribution-record-001");

  // Standard batchId
  const BATCH_ID = hash("batch-001");

  beforeEach(async function () {
    [admin, beekeeper, processor, oracle, distributor, unauthorized] =
      await ethers.getSigners();

    // Deploy RoleManager
    const RoleManager = await ethers.getContractFactory("RoleManager");
    roleManager = await RoleManager.deploy(admin.address);
    await roleManager.waitForDeployment();

    // Deploy TraceabilityRegistry
    const Registry = await ethers.getContractFactory("TraceabilityRegistry");
    registry = await Registry.deploy(await roleManager.getAddress());
    await registry.waitForDeployment();

    // Grant roles
    await roleManager.connect(admin).grantActorRole(BEEKEEPER_ROLE, beekeeper.address);
    await roleManager.connect(admin).grantActorRole(PROCESSOR_ROLE, processor.address);
    await roleManager.connect(admin).grantActorRole(ORACLE_ROLE, oracle.address);
    await roleManager.connect(admin).grantActorRole(DISTRIBUTOR_ROLE, distributor.address);
  });

  // Helper: advance batch to a given state
  async function advanceTo(state, batchId = BATCH_ID) {
    if (state >= State.CREATED) {
      await registry.connect(beekeeper).createBatch(batchId, APIARY_HASH, METADATA_HASH);
    }
    if (state >= State.HARVESTED) {
      await registry.connect(beekeeper).recordHarvest(batchId, HARVEST_HASH);
    }
    if (state >= State.PROCESSED) {
      await registry.connect(beekeeper).recordProcessing(batchId, PROCESS_HASH);
    }
    if (state >= State.LAB_VERIFIED) {
      await registry.connect(oracle).anchorLabProof(batchId, LAB_PROOF_HASH);
    }
    if (state >= State.PACKAGED) {
      await registry.connect(beekeeper).recordPackaging(batchId, PACKAGING_HASH);
    }
    if (state >= State.DISTRIBUTED) {
      await registry.connect(distributor).recordDistribution(batchId, DISTRIBUTION_HASH);
    }
  }

  // =================================================================
  // Deployment
  // =================================================================

  describe("Deployment", function () {
    it("should store the RoleManager address", async function () {
      expect(await registry.getRoleManagerAddress()).to.equal(
        await roleManager.getAddress()
      );
    });

    it("should revert if zero address is passed for RoleManager", async function () {
      const Registry = await ethers.getContractFactory("TraceabilityRegistry");
      await expect(
        Registry.deploy(ethers.ZeroAddress)
      ).to.be.revertedWith("TraceabilityRegistry: zero address for RoleManager");
    });

    it("should start with zero batches", async function () {
      expect(await registry.getBatchCount()).to.equal(0);
    });
  });

  // =================================================================
  // createBatch (S0 — CREATED)
  // =================================================================

  describe("createBatch", function () {
    it("beekeeper can create a batch", async function () {
      await registry.connect(beekeeper).createBatch(BATCH_ID, APIARY_HASH, METADATA_HASH);

      const batch = await registry.getBatch(BATCH_ID);
      expect(batch.batchId).to.equal(BATCH_ID);
      expect(batch.beekeeper).to.equal(beekeeper.address);
      expect(batch.state).to.equal(State.CREATED);
      expect(batch.labVerified).to.equal(false);
      expect(batch.apiaryHash).to.equal(APIARY_HASH);
      expect(batch.metadataHash).to.equal(METADATA_HASH);
    });

    it("should emit BatchCreated event", async function () {
      const tx = await registry.connect(beekeeper).createBatch(BATCH_ID, APIARY_HASH, METADATA_HASH);
      const receipt = await tx.wait();
      const block = await ethers.provider.getBlock(receipt.blockNumber);

      await expect(tx)
        .to.emit(registry, "BatchCreated")
        .withArgs(BATCH_ID, beekeeper.address, APIARY_HASH, METADATA_HASH, block.timestamp);
    });

    it("should increment batch count", async function () {
      await registry.connect(beekeeper).createBatch(BATCH_ID, APIARY_HASH, METADATA_HASH);
      expect(await registry.getBatchCount()).to.equal(1);
    });

    it("should set createdAt timestamp", async function () {
      await registry.connect(beekeeper).createBatch(BATCH_ID, APIARY_HASH, METADATA_HASH);
      const batch = await registry.getBatch(BATCH_ID);
      expect(batch.createdAt).to.be.greaterThan(0);
    });

    it("should revert if caller lacks BEEKEEPER_ROLE", async function () {
      await expect(
        registry.connect(unauthorized).createBatch(BATCH_ID, APIARY_HASH, METADATA_HASH)
      ).to.be.revertedWithCustomError(registry, "UnauthorizedRole")
        .withArgs(unauthorized.address, BEEKEEPER_ROLE);
    });

    it("should revert on duplicate batchId", async function () {
      await registry.connect(beekeeper).createBatch(BATCH_ID, APIARY_HASH, METADATA_HASH);
      await expect(
        registry.connect(beekeeper).createBatch(BATCH_ID, APIARY_HASH, METADATA_HASH)
      ).to.be.revertedWithCustomError(registry, "BatchAlreadyExists")
        .withArgs(BATCH_ID);
    });

    it("should revert if apiaryHash is zero", async function () {
      await expect(
        registry.connect(beekeeper).createBatch(BATCH_ID, ZERO_HASH, METADATA_HASH)
      ).to.be.revertedWithCustomError(registry, "ZeroHashNotAllowed")
        .withArgs("apiaryHash");
    });

    it("should revert if metadataHash is zero", async function () {
      await expect(
        registry.connect(beekeeper).createBatch(BATCH_ID, APIARY_HASH, ZERO_HASH)
      ).to.be.revertedWithCustomError(registry, "ZeroHashNotAllowed")
        .withArgs("metadataHash");
    });
  });

  // =================================================================
  // recordHarvest (S0 → S1 — HARVESTED)
  // =================================================================

  describe("recordHarvest", function () {
    beforeEach(async function () {
      await advanceTo(State.CREATED);
    });

    it("beekeeper (batch creator) can record harvest", async function () {
      await registry.connect(beekeeper).recordHarvest(BATCH_ID, HARVEST_HASH);

      const batch = await registry.getBatch(BATCH_ID);
      expect(batch.state).to.equal(State.HARVESTED);
      expect(batch.harvestHash).to.equal(HARVEST_HASH);
      expect(batch.harvestedAt).to.be.greaterThan(0);
    });

    it("should emit HarvestRecorded event", async function () {
      const tx = await registry.connect(beekeeper).recordHarvest(BATCH_ID, HARVEST_HASH);
      const receipt = await tx.wait();
      const block = await ethers.provider.getBlock(receipt.blockNumber);

      await expect(tx)
        .to.emit(registry, "HarvestRecorded")
        .withArgs(BATCH_ID, HARVEST_HASH, block.timestamp);
    });

    it("should revert if caller lacks BEEKEEPER_ROLE", async function () {
      await expect(
        registry.connect(processor).recordHarvest(BATCH_ID, HARVEST_HASH)
      ).to.be.revertedWithCustomError(registry, "UnauthorizedRole");
    });

    it("should revert if a different beekeeper tries to record harvest", async function () {
      // Grant beekeeper role to another signer
      await roleManager.connect(admin).grantActorRole(BEEKEEPER_ROLE, unauthorized.address);
      await expect(
        registry.connect(unauthorized).recordHarvest(BATCH_ID, HARVEST_HASH)
      ).to.be.revertedWith("TraceabilityRegistry: only the creating beekeeper can record harvest");
    });

    it("should revert if batch does not exist", async function () {
      const fakeBatchId = hash("nonexistent-batch");
      await expect(
        registry.connect(beekeeper).recordHarvest(fakeBatchId, HARVEST_HASH)
      ).to.be.revertedWithCustomError(registry, "BatchNotFound")
        .withArgs(fakeBatchId);
    });

    it("should revert if batch is not in CREATED state", async function () {
      await registry.connect(beekeeper).recordHarvest(BATCH_ID, HARVEST_HASH);
      // Now in HARVESTED — calling again should fail
      await expect(
        registry.connect(beekeeper).recordHarvest(BATCH_ID, HARVEST_HASH)
      ).to.be.revertedWithCustomError(registry, "InvalidStateTransition")
        .withArgs(BATCH_ID, State.HARVESTED, State.CREATED);
    });

    it("should revert if harvestHash is zero", async function () {
      await expect(
        registry.connect(beekeeper).recordHarvest(BATCH_ID, ZERO_HASH)
      ).to.be.revertedWithCustomError(registry, "ZeroHashNotAllowed")
        .withArgs("harvestHash");
    });
  });

  // =================================================================
  // recordProcessing (S1 → S2 — PROCESSED)
  // =================================================================

  describe("recordProcessing", function () {
    beforeEach(async function () {
      await advanceTo(State.HARVESTED);
    });

    it("beekeeper can record processing", async function () {
      await registry.connect(beekeeper).recordProcessing(BATCH_ID, PROCESS_HASH);

      const batch = await registry.getBatch(BATCH_ID);
      expect(batch.state).to.equal(State.PROCESSED);
      expect(batch.processHash).to.equal(PROCESS_HASH);
      expect(batch.processedAt).to.be.greaterThan(0);
    });

    it("processor can record processing", async function () {
      await registry.connect(processor).recordProcessing(BATCH_ID, PROCESS_HASH);
      expect(await registry.getBatchState(BATCH_ID)).to.equal(State.PROCESSED);
    });

    it("should emit ProcessingRecorded event with recordedBy", async function () {
      const tx = await registry.connect(processor).recordProcessing(BATCH_ID, PROCESS_HASH);
      const receipt = await tx.wait();
      const block = await ethers.provider.getBlock(receipt.blockNumber);

      await expect(tx)
        .to.emit(registry, "ProcessingRecorded")
        .withArgs(BATCH_ID, PROCESS_HASH, processor.address, block.timestamp);
    });

    it("should revert if caller has neither BEEKEEPER nor PROCESSOR role", async function () {
      await expect(
        registry.connect(unauthorized).recordProcessing(BATCH_ID, PROCESS_HASH)
      ).to.be.revertedWithCustomError(registry, "UnauthorizedRole");
    });

    it("should revert if batch is not in HARVESTED state", async function () {
      await registry.connect(beekeeper).recordProcessing(BATCH_ID, PROCESS_HASH);
      await expect(
        registry.connect(beekeeper).recordProcessing(BATCH_ID, PROCESS_HASH)
      ).to.be.revertedWithCustomError(registry, "InvalidStateTransition")
        .withArgs(BATCH_ID, State.PROCESSED, State.HARVESTED);
    });

    it("should revert if processHash is zero", async function () {
      await expect(
        registry.connect(beekeeper).recordProcessing(BATCH_ID, ZERO_HASH)
      ).to.be.revertedWithCustomError(registry, "ZeroHashNotAllowed")
        .withArgs("processHash");
    });
  });

  // =================================================================
  // anchorLabProof (S2 → S3 — LAB_VERIFIED)
  // =================================================================

  describe("anchorLabProof", function () {
    beforeEach(async function () {
      await advanceTo(State.PROCESSED);
    });

    it("oracle can anchor lab proof", async function () {
      await registry.connect(oracle).anchorLabProof(BATCH_ID, LAB_PROOF_HASH);

      const batch = await registry.getBatch(BATCH_ID);
      expect(batch.state).to.equal(State.LAB_VERIFIED);
      expect(batch.labVerified).to.equal(true);
      expect(batch.labProofHash).to.equal(LAB_PROOF_HASH);
      expect(batch.labVerifiedAt).to.be.greaterThan(0);
    });

    it("should emit LabProofAnchored event", async function () {
      const tx = await registry.connect(oracle).anchorLabProof(BATCH_ID, LAB_PROOF_HASH);
      const receipt = await tx.wait();
      const block = await ethers.provider.getBlock(receipt.blockNumber);

      await expect(tx)
        .to.emit(registry, "LabProofAnchored")
        .withArgs(BATCH_ID, LAB_PROOF_HASH, oracle.address, block.timestamp);
    });

    it("should set labVerified flag to true (defensive redundancy)", async function () {
      await registry.connect(oracle).anchorLabProof(BATCH_ID, LAB_PROOF_HASH);
      expect(await registry.isLabVerified(BATCH_ID)).to.equal(true);
    });

    it("should revert if caller is not ORACLE_ROLE", async function () {
      await expect(
        registry.connect(beekeeper).anchorLabProof(BATCH_ID, LAB_PROOF_HASH)
      ).to.be.revertedWithCustomError(registry, "UnauthorizedRole")
        .withArgs(beekeeper.address, ORACLE_ROLE);
    });

    it("admin cannot anchor lab proof (oracle-only)", async function () {
      await expect(
        registry.connect(admin).anchorLabProof(BATCH_ID, LAB_PROOF_HASH)
      ).to.be.revertedWithCustomError(registry, "UnauthorizedRole");
    });

    it("should revert if batch is not in PROCESSED state", async function () {
      await registry.connect(oracle).anchorLabProof(BATCH_ID, LAB_PROOF_HASH);
      await expect(
        registry.connect(oracle).anchorLabProof(BATCH_ID, LAB_PROOF_HASH)
      ).to.be.revertedWithCustomError(registry, "InvalidStateTransition")
        .withArgs(BATCH_ID, State.LAB_VERIFIED, State.PROCESSED);
    });

    it("should revert if proofHash is zero", async function () {
      await expect(
        registry.connect(oracle).anchorLabProof(BATCH_ID, ZERO_HASH)
      ).to.be.revertedWithCustomError(registry, "ZeroHashNotAllowed")
        .withArgs("proofHash");
    });
  });

  // =================================================================
  // recordPackaging (S3 → S4 — PACKAGED)
  // =================================================================

  describe("recordPackaging", function () {
    beforeEach(async function () {
      await advanceTo(State.LAB_VERIFIED);
    });

    it("beekeeper can record packaging", async function () {
      await registry.connect(beekeeper).recordPackaging(BATCH_ID, PACKAGING_HASH);

      const batch = await registry.getBatch(BATCH_ID);
      expect(batch.state).to.equal(State.PACKAGED);
      expect(batch.packagingHash).to.equal(PACKAGING_HASH);
      expect(batch.packagedAt).to.be.greaterThan(0);
    });

    it("processor can record packaging", async function () {
      await registry.connect(processor).recordPackaging(BATCH_ID, PACKAGING_HASH);
      expect(await registry.getBatchState(BATCH_ID)).to.equal(State.PACKAGED);
    });

    it("should emit PackagingRecorded event", async function () {
      const tx = await registry.connect(beekeeper).recordPackaging(BATCH_ID, PACKAGING_HASH);
      const receipt = await tx.wait();
      const block = await ethers.provider.getBlock(receipt.blockNumber);

      await expect(tx)
        .to.emit(registry, "PackagingRecorded")
        .withArgs(BATCH_ID, PACKAGING_HASH, block.timestamp);
    });

    it("should revert if caller has neither BEEKEEPER nor PROCESSOR role", async function () {
      await expect(
        registry.connect(unauthorized).recordPackaging(BATCH_ID, PACKAGING_HASH)
      ).to.be.revertedWithCustomError(registry, "UnauthorizedRole");
    });

    it("should revert if batch is not in LAB_VERIFIED state", async function () {
      await registry.connect(beekeeper).recordPackaging(BATCH_ID, PACKAGING_HASH);
      await expect(
        registry.connect(beekeeper).recordPackaging(BATCH_ID, PACKAGING_HASH)
      ).to.be.revertedWithCustomError(registry, "InvalidStateTransition")
        .withArgs(BATCH_ID, State.PACKAGED, State.LAB_VERIFIED);
    });

    it("should revert if packagingHash is zero", async function () {
      await expect(
        registry.connect(beekeeper).recordPackaging(BATCH_ID, ZERO_HASH)
      ).to.be.revertedWithCustomError(registry, "ZeroHashNotAllowed")
        .withArgs("packagingHash");
    });
  });

  // =================================================================
  // recordDistribution (S4 → S5 — DISTRIBUTED, terminal)
  // =================================================================

  describe("recordDistribution", function () {
    beforeEach(async function () {
      await advanceTo(State.PACKAGED);
    });

    it("distributor can record distribution", async function () {
      await registry.connect(distributor).recordDistribution(BATCH_ID, DISTRIBUTION_HASH);

      const batch = await registry.getBatch(BATCH_ID);
      expect(batch.state).to.equal(State.DISTRIBUTED);
      expect(batch.distributionHash).to.equal(DISTRIBUTION_HASH);
      expect(batch.distributedAt).to.be.greaterThan(0);
    });

    it("admin can record distribution", async function () {
      await registry.connect(admin).recordDistribution(BATCH_ID, DISTRIBUTION_HASH);
      expect(await registry.getBatchState(BATCH_ID)).to.equal(State.DISTRIBUTED);
    });

    it("should emit DistributionRecorded event", async function () {
      const tx = await registry.connect(distributor).recordDistribution(BATCH_ID, DISTRIBUTION_HASH);
      const receipt = await tx.wait();
      const block = await ethers.provider.getBlock(receipt.blockNumber);

      await expect(tx)
        .to.emit(registry, "DistributionRecorded")
        .withArgs(BATCH_ID, DISTRIBUTION_HASH, block.timestamp);
    });

    it("should revert if caller has neither DISTRIBUTOR nor ADMIN role", async function () {
      await expect(
        registry.connect(unauthorized).recordDistribution(BATCH_ID, DISTRIBUTION_HASH)
      ).to.be.revertedWithCustomError(registry, "UnauthorizedRole");
    });

    it("should revert if batch is not in PACKAGED state", async function () {
      await registry.connect(distributor).recordDistribution(BATCH_ID, DISTRIBUTION_HASH);
      // Now DISTRIBUTED — calling again should fail (terminal state)
      await expect(
        registry.connect(distributor).recordDistribution(BATCH_ID, DISTRIBUTION_HASH)
      ).to.be.revertedWithCustomError(registry, "InvalidStateTransition")
        .withArgs(BATCH_ID, State.DISTRIBUTED, State.PACKAGED);
    });

    it("should revert if distributionHash is zero", async function () {
      await expect(
        registry.connect(distributor).recordDistribution(BATCH_ID, ZERO_HASH)
      ).to.be.revertedWithCustomError(registry, "ZeroHashNotAllowed")
        .withArgs("distributionHash");
    });
  });

  // =================================================================
  // State Skipping Prevention
  // =================================================================

  describe("State Skipping Prevention", function () {
    beforeEach(async function () {
      await advanceTo(State.CREATED);
    });

    it("cannot skip from CREATED to PROCESSED", async function () {
      await expect(
        registry.connect(beekeeper).recordProcessing(BATCH_ID, PROCESS_HASH)
      ).to.be.revertedWithCustomError(registry, "InvalidStateTransition")
        .withArgs(BATCH_ID, State.CREATED, State.HARVESTED);
    });

    it("cannot skip from CREATED to LAB_VERIFIED", async function () {
      await expect(
        registry.connect(oracle).anchorLabProof(BATCH_ID, LAB_PROOF_HASH)
      ).to.be.revertedWithCustomError(registry, "InvalidStateTransition")
        .withArgs(BATCH_ID, State.CREATED, State.PROCESSED);
    });

    it("cannot skip from CREATED to PACKAGED", async function () {
      await expect(
        registry.connect(beekeeper).recordPackaging(BATCH_ID, PACKAGING_HASH)
      ).to.be.revertedWithCustomError(registry, "InvalidStateTransition")
        .withArgs(BATCH_ID, State.CREATED, State.LAB_VERIFIED);
    });

    it("cannot skip from CREATED to DISTRIBUTED", async function () {
      await expect(
        registry.connect(distributor).recordDistribution(BATCH_ID, DISTRIBUTION_HASH)
      ).to.be.revertedWithCustomError(registry, "InvalidStateTransition")
        .withArgs(BATCH_ID, State.CREATED, State.PACKAGED);
    });

    it("cannot skip from HARVESTED to LAB_VERIFIED", async function () {
      await registry.connect(beekeeper).recordHarvest(BATCH_ID, HARVEST_HASH);
      await expect(
        registry.connect(oracle).anchorLabProof(BATCH_ID, LAB_PROOF_HASH)
      ).to.be.revertedWithCustomError(registry, "InvalidStateTransition")
        .withArgs(BATCH_ID, State.HARVESTED, State.PROCESSED);
    });

    it("cannot skip from PROCESSED to PACKAGED", async function () {
      await registry.connect(beekeeper).recordHarvest(BATCH_ID, HARVEST_HASH);
      await registry.connect(beekeeper).recordProcessing(BATCH_ID, PROCESS_HASH);
      await expect(
        registry.connect(beekeeper).recordPackaging(BATCH_ID, PACKAGING_HASH)
      ).to.be.revertedWithCustomError(registry, "InvalidStateTransition")
        .withArgs(BATCH_ID, State.PROCESSED, State.LAB_VERIFIED);
    });
  });

  // =================================================================
  // Read / View Functions
  // =================================================================

  describe("View Functions", function () {
    beforeEach(async function () {
      await advanceTo(State.DISTRIBUTED);
    });

    describe("getBatch", function () {
      it("returns the full batch struct", async function () {
        const batch = await registry.getBatch(BATCH_ID);
        expect(batch.batchId).to.equal(BATCH_ID);
        expect(batch.beekeeper).to.equal(beekeeper.address);
        expect(batch.state).to.equal(State.DISTRIBUTED);
        expect(batch.labVerified).to.equal(true);
      });

      it("reverts for nonexistent batch", async function () {
        const fakeBatchId = hash("nonexistent");
        await expect(
          registry.getBatch(fakeBatchId)
        ).to.be.revertedWithCustomError(registry, "BatchNotFound")
          .withArgs(fakeBatchId);
      });
    });

    describe("getBatchState", function () {
      it("returns the current state", async function () {
        expect(await registry.getBatchState(BATCH_ID)).to.equal(State.DISTRIBUTED);
      });
    });

    describe("isLabVerified", function () {
      it("returns true for a lab-verified batch", async function () {
        expect(await registry.isLabVerified(BATCH_ID)).to.equal(true);
      });

      it("returns false before lab verification", async function () {
        const batchId2 = hash("batch-002");
        await registry.connect(beekeeper).createBatch(batchId2, APIARY_HASH, METADATA_HASH);
        expect(await registry.isLabVerified(batchId2)).to.equal(false);
      });
    });

    describe("getBatchCount", function () {
      it("returns the correct count", async function () {
        expect(await registry.getBatchCount()).to.equal(1);
      });

      it("increments with each new batch", async function () {
        const batchId2 = hash("batch-002");
        await registry.connect(beekeeper).createBatch(batchId2, APIARY_HASH, METADATA_HASH);
        expect(await registry.getBatchCount()).to.equal(2);
      });
    });

    describe("getBatchIdsPaginated", function () {
      it("returns batch IDs within range", async function () {
        const ids = await registry.getBatchIdsPaginated(0, 10);
        expect(ids.length).to.equal(1);
        expect(ids[0]).to.equal(BATCH_ID);
      });

      it("returns empty array if offset is beyond total", async function () {
        const ids = await registry.getBatchIdsPaginated(100, 10);
        expect(ids.length).to.equal(0);
      });

      it("clamps limit to available records", async function () {
        const ids = await registry.getBatchIdsPaginated(0, 100);
        expect(ids.length).to.equal(1);
      });

      it("supports pagination across multiple batches", async function () {
        // Create 2 more batches (total 3)
        const batchId2 = hash("batch-002");
        const batchId3 = hash("batch-003");
        await registry.connect(beekeeper).createBatch(batchId2, APIARY_HASH, METADATA_HASH);
        await registry.connect(beekeeper).createBatch(batchId3, APIARY_HASH, METADATA_HASH);

        const page1 = await registry.getBatchIdsPaginated(0, 2);
        expect(page1.length).to.equal(2);
        expect(page1[0]).to.equal(BATCH_ID);
        expect(page1[1]).to.equal(batchId2);

        const page2 = await registry.getBatchIdsPaginated(2, 2);
        expect(page2.length).to.equal(1);
        expect(page2[0]).to.equal(batchId3);
      });
    });

    describe("getBatchHashes", function () {
      it("returns all 6 hash anchors", async function () {
        const hashes = await registry.getBatchHashes(BATCH_ID);
        expect(hashes[0]).to.equal(APIARY_HASH);       // apiaryHash
        expect(hashes[1]).to.equal(HARVEST_HASH);       // harvestHash
        expect(hashes[2]).to.equal(PROCESS_HASH);       // processHash
        expect(hashes[3]).to.equal(LAB_PROOF_HASH);     // labProofHash
        expect(hashes[4]).to.equal(PACKAGING_HASH);     // packagingHash
        expect(hashes[5]).to.equal(DISTRIBUTION_HASH);  // distributionHash
      });
    });

    describe("getBatchTimeline", function () {
      it("returns all 6 timestamps (all non-zero for distributed batch)", async function () {
        const timeline = await registry.getBatchTimeline(BATCH_ID);
        for (let i = 0; i < 6; i++) {
          expect(timeline[i]).to.be.greaterThan(0);
        }
      });

      it("timestamps are in non-decreasing order", async function () {
        const timeline = await registry.getBatchTimeline(BATCH_ID);
        for (let i = 1; i < 6; i++) {
          expect(timeline[i]).to.be.greaterThanOrEqual(timeline[i - 1]);
        }
      });
    });

    describe("getRoleManagerAddress", function () {
      it("returns the correct RoleManager address", async function () {
        expect(await registry.getRoleManagerAddress()).to.equal(
          await roleManager.getAddress()
        );
      });
    });
  });

  // =================================================================
  // Access Control Edge Cases
  // =================================================================

  describe("Access Control Edge Cases", function () {
    it("processor cannot create a batch", async function () {
      await expect(
        registry.connect(processor).createBatch(BATCH_ID, APIARY_HASH, METADATA_HASH)
      ).to.be.revertedWithCustomError(registry, "UnauthorizedRole");
    });

    it("oracle cannot create a batch", async function () {
      await expect(
        registry.connect(oracle).createBatch(BATCH_ID, APIARY_HASH, METADATA_HASH)
      ).to.be.revertedWithCustomError(registry, "UnauthorizedRole");
    });

    it("distributor cannot record processing", async function () {
      await advanceTo(State.HARVESTED);
      await expect(
        registry.connect(distributor).recordProcessing(BATCH_ID, PROCESS_HASH)
      ).to.be.revertedWithCustomError(registry, "UnauthorizedRole");
    });

    it("beekeeper cannot anchor lab proof", async function () {
      await advanceTo(State.PROCESSED);
      await expect(
        registry.connect(beekeeper).anchorLabProof(BATCH_ID, LAB_PROOF_HASH)
      ).to.be.revertedWithCustomError(registry, "UnauthorizedRole");
    });

    it("oracle cannot record packaging", async function () {
      await advanceTo(State.LAB_VERIFIED);
      await expect(
        registry.connect(oracle).recordPackaging(BATCH_ID, PACKAGING_HASH)
      ).to.be.revertedWithCustomError(registry, "UnauthorizedRole");
    });

    it("beekeeper cannot record distribution", async function () {
      await advanceTo(State.PACKAGED);
      await expect(
        registry.connect(beekeeper).recordDistribution(BATCH_ID, DISTRIBUTION_HASH)
      ).to.be.revertedWithCustomError(registry, "UnauthorizedRole");
    });

    it("revoking a role blocks further actions", async function () {
      await advanceTo(State.PROCESSED);
      // Revoke oracle role
      await roleManager.connect(admin).revokeActorRole(ORACLE_ROLE, oracle.address);
      await expect(
        registry.connect(oracle).anchorLabProof(BATCH_ID, LAB_PROOF_HASH)
      ).to.be.revertedWithCustomError(registry, "UnauthorizedRole");
    });
  });
});
