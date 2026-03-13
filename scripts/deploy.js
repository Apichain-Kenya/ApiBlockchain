/**
 * deploy.js
 * ApiChain Kenya -- Deployment Script
 *
 * Deploys RoleManager first, then TraceabilityRegistry with the
 * RoleManager address injected. After deployment, grants the
 * ORACLE_ROLE to a designated oracle EOA address.
 *
 * Usage:
 *   npx hardhat run scripts/deploy.js --network localhost
 *   npx hardhat run scripts/deploy.js --network sepolia
 */

const { ethers } = require("hardhat");

async function main() {
  const [deployer, oracle, beekeeper, processor, distributor] =
    await ethers.getSigners();

  console.log("=================================================");
  console.log("  ApiChain Kenya -- Contract Deployment");
  console.log("=================================================");
  console.log(`  Deployer : ${deployer.address}`);
  console.log(`  Oracle   : ${oracle.address}`);
  console.log(`  Beekeeper: ${beekeeper.address}`);
  console.log("");

  // ----------------------------------------------------------------
  // Step 1: Deploy RoleManager
  // ----------------------------------------------------------------
  console.log("1. Deploying RoleManager...");

  const RoleManager = await ethers.getContractFactory("RoleManager");
  const roleManager = await RoleManager.deploy(deployer.address);
  await roleManager.waitForDeployment();

  const rmAddress = await roleManager.getAddress();
  console.log(`   RoleManager deployed at: ${rmAddress}`);

  // ----------------------------------------------------------------
  // Step 2: Deploy TraceabilityRegistry
  // ----------------------------------------------------------------
  console.log("\n2. Deploying TraceabilityRegistry...");

  const TraceabilityRegistry = await ethers.getContractFactory(
    "TraceabilityRegistry"
  );
  const registry = await TraceabilityRegistry.deploy(rmAddress);
  await registry.waitForDeployment();

  const regAddress = await registry.getAddress();
  console.log(`   TraceabilityRegistry deployed at: ${regAddress}`);

  // ----------------------------------------------------------------
  // Step 3: Grant roles to test actors
  // ----------------------------------------------------------------
  console.log("\n3. Granting roles...");

  const BEEKEEPER_ROLE   = await roleManager.BEEKEEPER_ROLE();
  const PROCESSOR_ROLE   = await roleManager.PROCESSOR_ROLE();
  const ORACLE_ROLE      = await roleManager.ORACLE_ROLE();
  const DISTRIBUTOR_ROLE = await roleManager.DISTRIBUTOR_ROLE();

  await roleManager.grantActorRole(ORACLE_ROLE,      oracle.address);
  await roleManager.grantActorRole(BEEKEEPER_ROLE,   beekeeper.address);
  await roleManager.grantActorRole(PROCESSOR_ROLE,   processor.address);
  await roleManager.grantActorRole(DISTRIBUTOR_ROLE, distributor.address);

  console.log(`   ORACLE_ROLE      -> ${oracle.address}`);
  console.log(`   BEEKEEPER_ROLE   -> ${beekeeper.address}`);
  console.log(`   PROCESSOR_ROLE   -> ${processor.address}`);
  console.log(`   DISTRIBUTOR_ROLE -> ${distributor.address}`);

  // ----------------------------------------------------------------
  // Summary
  // ----------------------------------------------------------------
  console.log("\n=================================================");
  console.log("  Deployment complete.");
  console.log("  Save these addresses in your .env or config:");
  console.log(`    ROLE_MANAGER_ADDRESS=${rmAddress}`);
  console.log(`    REGISTRY_ADDRESS=${regAddress}`);
  console.log("=================================================");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
