import {
  AmmoraV4ActivationType,
  AmmoraV4FeeSchedulerMode,
  AmmoraV4GraduatedCollectFeeMode,
  AmmoraV4LaunchCollectFeeMode,
  AmmoraV4LaunchCurveClient,
  buildPortableAmmoraV4Config,
  buildRegisterConfigAndCreateAmmoraV4Launch,
  classifyAmmoraV4ExactInputFill,
  getAmmoraProtocolFeePolicyV1,
  getAmmoraV4NextConfigId,
  giwaSepoliaAutoRouteDeployment,
  verifyAmmoraV4CoreAtBlock,
} from "@ammora-protocol/sdk";
import {
  createPublicClient,
  defineChain,
  erc20Abi,
  http,
  parseAbiItem,
  zeroAddress,
} from "viem";

const deployment = giwaSepoliaAutoRouteDeployment;
const rpcUrl = process.env.VITE_GIWA_RPC_URL || deployment.chain.rpcUrls[0];
const chain = defineChain({
  id: deployment.chain.id,
  name: deployment.chain.name,
  nativeCurrency: deployment.chain.nativeCurrency,
  rpcUrls: { default: { http: [rpcUrl] } },
  blockExplorers: {
    default: {
      name: "GIWA Sepolia Explorer",
      url: deployment.chain.blockExplorerUrl,
    },
  },
  testnet: true,
});
const client = createPublicClient({
  chain,
  transport: http(rpcUrl, { retryCount: 0, timeout: 20_000 }),
});
const launch = deployment.contracts.launch;
const weth = deployment.contracts.tokens.wrappedNative;
const sampleOperator = "0x000000000000000000000000000000000000dEaD";

function buildConfig(feeBps) {
  const zeroVesting = {
    allocationBps: 0,
    bpsPerPeriod: 0,
    numberOfPeriods: 0,
    periodFrequency: 0,
    cliffDuration: 0,
  };
  return buildPortableAmmoraV4Config(
    {
      baseDecimals: 6,
      quoteDecimals: 18,
      totalSupplyRaw: 1_000_000_000_000_000n,
      saleAllocationRaw: 800_000_000_000_000n,
      lockedBaseRaw: 0n,
      start: { fdv: { numerator: 203_125n, denominator: 100_000n } },
      graduation: { fdv: { numerator: 65n, denominator: 2n } },
      migrationQuoteThreshold: { kind: "derive" },
      migrationQuoteFeeBps: 0n,
      migration: {
        kind: "compounding",
        baseBudgetRaw: 200_000_000_000_000n,
        quoteBudgetRaw: 6_500_000_000_000_000_000n,
        maxQuoteSurplusToProtocolRaw: 1_000_000_000_000_000n,
      },
      rounding: {
        sqrtPrice: "floor",
        liquidity: "floor",
        requiredAmounts: "ceil",
        quoteThreshold: "ceil",
        maxPriceErrorBps: 10n,
        maxSaleDustRaw: 10n,
      },
    },
    {
      quoteToken: weth,
      partnerRecipient: sampleOperator,
      poolCreationFee: 0n,
      cliffFeeBps: feeBps,
      creatorShareOfNonProtocolBps: 3_000,
      feeNumberOfPeriods: 0,
      feePeriodFrequency: 0,
      feeReductionFactorBps: 0,
      feeSchedulerMode: AmmoraV4FeeSchedulerMode.Static,
      rateLimiterEnabled: false,
      rateLimiterFeeIncrementBps: 0,
      rateLimiterDuration: 0,
      rateLimiterReferenceAmount: 0n,
      dynamicFeeEnabled: false,
      maxVolatilityAccumulator: 0,
      variableFeeControl: 0,
      dynamicFeeBinStepBps: 0,
      dynamicFeeFilterPeriod: 0,
      dynamicFeeDecayPeriod: 0,
      dynamicFeeReductionFactorBps: 0,
      dynamicFeeBinStepQ64: 0n,
      collectFeeMode: AmmoraV4LaunchCollectFeeMode.QuoteToken,
      enableFirstSwapWithMinFee: false,
      leftoverReceiver: sampleOperator,
      creatorMigrationFeeShareBps: 0,
      postMigrationCompoundingFeeBps: 10_000,
      postMigrationCollectFeeMode: AmmoraV4GraduatedCollectFeeMode.BothTokens,
      liquidityDistribution: {
        partner: sampleOperator,
        partnerUnlockedBps: 0,
        partnerPermanentLockedBps: 6_250,
        creatorPermanentLockedBps: 3_750,
        partnerVesting: zeroVesting,
        creatorVesting: zeroVesting,
      },
      lockedBaseVesting: {
        cliffUnlockAmount: 0n,
        amountPerPeriod: 0n,
        numberOfPeriods: 0,
        frequency: 0n,
        cliffDuration: 0n,
      },
      postMigrationFeeBps: 100,
      postMigrationFeeNumberOfPeriods: 0,
      postMigrationFeePeriodFrequency: 0,
      postMigrationFeeReductionFactorBps: 0,
      postMigrationFeeSchedulerMode: AmmoraV4FeeSchedulerMode.Static,
      activationDelay: 0,
      activationType: AmmoraV4ActivationType.Timestamp,
    },
  );
}

const latest = await client.getBlockNumber();
const block = latest > 12n ? latest - 12n : latest;
const [chainId, core, policy, wethSymbol, wethDecimals, nextConfigId] =
  await Promise.all([
    client.getChainId(),
    verifyAmmoraV4CoreAtBlock(
      client,
      {
        configRegistry: launch.configRegistry,
        launchFactory: launch.factory,
        graduationAdapter: launch.graduationAdapter,
        feePolicy: launch.feePolicy,
      },
      block,
    ),
    getAmmoraProtocolFeePolicyV1(client, launch.feePolicy, block),
    client.readContract({
      address: weth,
      abi: erc20Abi,
      functionName: "symbol",
      blockNumber: block,
    }),
    client.readContract({
      address: weth,
      abi: erc20Abi,
      functionName: "decimals",
      blockNumber: block,
    }),
    getAmmoraV4NextConfigId(client, launch.configRegistry, block),
  ]);

if (chainId !== 91342) throw new Error(`Unexpected chain ID ${chainId}`);
if (deployment.chain.id !== 91342) throw new Error("Catalog chain mismatch");
if (launch.protocolVersion !== 4) throw new Error("Catalog protocol mismatch");
if (wethDecimals !== 18) throw new Error("WETH decimals mismatch");

const supportedFeeBps = [];
for (const feeBps of [85, 100, 125, 150, 200, 250]) {
  try {
    const built = buildConfig(feeBps);
    const tx = buildRegisterConfigAndCreateAmmoraV4Launch(
      built.config,
      built.segments,
      {
        name: "Fee Support Check",
        symbol: "FEECHK",
        metadataURI: "data:application/json,%7B%7D",
        creatorMetadataURI: "",
        tokenDecimals: 6,
        callback: zeroAddress,
        callbackData: "0x",
      },
    );
    await client.call({
      account: sampleOperator,
      to: launch.factory,
      data: tx.data,
      value: tx.value,
      blockNumber: block,
    });
    supportedFeeBps.push(feeBps);
  } catch {
    // Unsupported presets are omitted.
  }
}
if (!supportedFeeBps.includes(150)) {
  throw new Error("Preferred 150 bps fee did not pass live simulation");
}

const event = parseAbiItem(
  "event LaunchCreated(address indexed token,address indexed curve,address indexed creator,uint256 configId,bytes32 configHash,uint16 protocolVersion,string metadataURI)",
);
let logs;
try {
  logs = await client.getLogs({
    address: launch.factory,
    event,
    fromBlock: latest > 9_999n ? latest - 9_999n : 0n,
    toBlock: latest,
  });
} catch {
  logs = await client.getLogs({
    address: launch.factory,
    event,
    fromBlock: latest > 999n ? latest - 999n : 0n,
    toBlock: latest,
  });
}

let sampleQuote = null;
for (const log of [...logs].reverse()) {
  const curveAddress = log.args.curve;
  if (!curveAddress) continue;
  const curve = new AmmoraV4LaunchCurveClient(client, curveAddress, {
    launchFactory: launch.factory,
    feePolicy: launch.feePolicy,
  });
  try {
    const state = await curve.getStateAtBlock(block);
    if (state.status !== 1) continue;
    const quote = await curve.quoteExactInputAtBlock(
      1_000_000_000_000_000n,
      false,
      block,
    );
    sampleQuote = {
      curve: curveAddress,
      token: state.baseToken,
      configId: state.configId.toString(),
      status: state.status,
      currentFeeBps: state.currentFeeBps,
      amountIn: quote.amountIn.toString(),
      amountOut: quote.amountOut.toString(),
      amountLeft: quote.amountLeft.toString(),
      fee: quote.fee.toString(),
      fill: classifyAmmoraV4ExactInputFill(quote, false).kind,
      asOfBlock: quote.asOfBlock.toString(),
    };
    break;
  } catch {
    // Try another recent active curve.
  }
}
if (!sampleQuote) throw new Error("No recent active curve quote succeeded");

console.log(
  JSON.stringify(
    {
      ok: true,
      readOnly: true,
      sdk: "@ammora-protocol/sdk@0.4.4",
      chainId,
      latestBlock: latest.toString(),
      verifiedBlock: core.asOfBlock.toString(),
      deploymentSlot: deployment.slot,
      factory: launch.factory,
      configRegistry: launch.configRegistry,
      graduationAdapter: launch.graduationAdapter,
      feePolicy: launch.feePolicy,
      feePolicyVersion: policy.version,
      protocolTradingFeeShareBps: policy.protocolTradingFeeShareBps,
      protocolLiquidityMigrationFeeBps:
        policy.protocolLiquidityMigrationFeeBps,
      weth,
      wethSymbol,
      wethDecimals,
      nextConfigId: nextConfigId.toString(),
      supportedFeeBps,
      preferredFeeBps: 150,
      preferredFeeSupported: true,
      recentLaunchLogs: logs.length,
      sampleQuote,
    },
    null,
    2,
  ),
);
