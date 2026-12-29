import "./style.css";
import {
  AmmoraV4ActivationType,
  AmmoraV4FeeSchedulerMode,
  AmmoraV4GraduatedCollectFeeMode,
  AmmoraV4LaunchCollectFeeMode,
  AmmoraV4LaunchCurveClient,
  AmmoraV4MigrationMode,
  ammoraLaunchFactoryV4Abi,
  buildCreateAmmoraV4Launch,
  buildPortableAmmoraV4Config,
  buildRegisterConfigAndCreateAmmoraV4Launch,
  classifyAmmoraV4ExactInputFill,
  getAmmoraProtocolFeePolicyV1,
  getAmmoraV4ConfigAtBlock,
  getAmmoraV4NextConfigId,
  getAmmoraV4PredictedLaunchAtBlock,
  giwaSepoliaAutoRouteDeployment,
  parseAmmoraV4ConfigCreatedReceipt,
  parseAmmoraV4LaunchCreatedReceipt,
  parseAmmoraV4MigratedReceipt,
  parseAmmoraV4SwapReceipt,
  planCreateAmmoraV4Config,
  previewAmmoraLaunchFeeDistribution,
  verifyAmmoraV4CoreAtBlock,
} from "@ammora-protocol/sdk";
import {
  createPublicClient,
  createWalletClient,
  custom,
  decodeFunctionResult,
  defineChain,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  http,
  isAddress,
  keccak256,
  parseAbi,
  parseAbiItem,
  parseUnits,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import {
  FEE_PRESET_CANDIDATES_BPS,
  PREFERRED_OWNER_FEE_PERCENT,
  bpsToPercent,
  chooseFeePreset,
  isPlanExpired,
  parseSlippagePercent,
  percentToBps,
  shortAddress,
} from "./logic";

type ConfigSnapshot = Awaited<ReturnType<typeof getAmmoraV4ConfigAtBlock>>;
type FeePolicy = Awaited<ReturnType<typeof getAmmoraProtocolFeePolicyV1>>;
type CurveState = Awaited<
  ReturnType<AmmoraV4LaunchCurveClient["getStateAtBlock"]>
>;
type MigrationProgress = Awaited<
  ReturnType<AmmoraV4LaunchCurveClient["getMigrationProgressAtBlock"]>
>;

type Eip1193Provider = {
  request: (args: { method: string; params?: unknown }) => Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
};

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

type LaunchItem = {
  token: Address;
  curve: Address;
  creator: Address;
  configId: bigint;
  metadataURI: string;
  blockNumber: bigint;
  name: string;
  symbol: string;
};

type SelectedMarket = {
  curve: Address;
  token: Address;
  state: CurveState;
  config: ConfigSnapshot;
  progress: MigrationProgress;
  baseName: string;
  baseSymbol: string;
  baseDecimals: number;
  quoteSymbol: string;
  quoteDecimals: number;
};

type PlanKind =
  | "register-config"
  | "register-and-create"
  | "create-token"
  | "approval"
  | "wrap"
  | "swap"
  | "migrate";

type TxPlan = {
  kind: PlanKind;
  title: string;
  account: Address;
  chainId: number;
  to: Address;
  data: Hex;
  value: bigint;
  gasLimit: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  createdAt: number;
  expiresAt: number;
  summary: Array<[string, string]>;
  warnings: string[];
  blockedReason?: string;
  context: Record<string, unknown>;
};

const deployment = giwaSepoliaAutoRouteDeployment;
const rpcUrl = import.meta.env.VITE_GIWA_RPC_URL || deployment.chain.rpcUrls[0]!;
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

const publicClient = createPublicClient({
  chain,
  transport: http(rpcUrl, { retryCount: 1, timeout: 20_000 }),
});

const launch = deployment.contracts.launch;
const weth = deployment.contracts.tokens.wrappedNative as Address;
const sampleOperator = "0x000000000000000000000000000000000000dEaD" as Address;
const wethAbi = parseAbi([
  "function deposit() payable",
  "function withdraw(uint256 amount)",
]);
const launchCreatedEvent = parseAbiItem(
  "event LaunchCreated(address indexed token,address indexed curve,address indexed creator,uint256 configId,bytes32 configHash,uint16 protocolVersion,string metadataURI)",
);

const state: {
  deploymentOk: boolean;
  feePolicy: FeePolicy | null;
  supportedFeeBps: number[];
  selectedFeeBps: number | null;
  config: ConfigSnapshot | null;
  account: Address | null;
  walletChainId: number | null;
  launches: LaunchItem[];
  selected: SelectedMarket | null;
  side: "buy" | "sell";
  plan: TxPlan | null;
  sending: boolean;
} = {
  deploymentOk: false,
  feePolicy: null,
  supportedFeeBps: [],
  selectedFeeBps: null,
  config: null,
  account: null,
  walletChainId: null,
  launches: [],
  selected: null,
  side: "buy",
  plan: null,
  sending: false,
};

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element as T;
}

function setText(id: string, value: string): void {
  byId(id).textContent = value;
}

function setNotice(
  message: string,
  kind: "info" | "warning" | "error" = "info",
): void {
  const notice = byId("notice");
  notice.textContent = message;
  notice.className = `notice notice-${kind}`;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const maybe = error as Error & { shortMessage?: string };
    return (maybe.shortMessage || error.message).slice(0, 700);
  }
  return String(error).slice(0, 700);
}

function renderDetails(
  element: HTMLElement,
  rows: Array<[string, string]>,
): void {
  element.replaceChildren();
  for (const [label, value] of rows) {
    const wrapper = document.createElement("div");
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = label;
    dd.textContent = value;
    if (value.startsWith("0x") && value.length > 20) dd.className = "mono";
    wrapper.append(dt, dd);
    element.append(wrapper);
  }
}

function renderRowsBox(
  element: HTMLElement,
  rows: Array<[string, string]>,
): void {
  const dl = document.createElement("dl");
  dl.className = "details";
  renderDetails(dl, rows);
  element.replaceChildren(dl);
  element.classList.remove("muted");
}

function trimDecimal(value: string): string {
  if (!value.includes(".")) return value;
  return value.replace(/\.?0+$/, "");
}

function groupInteger(value: string): string {
  const [whole, fraction] = value.split(".");
  const sign = whole?.startsWith("-") ? "-" : "";
  const digits = sign ? whole!.slice(1) : whole!;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fraction ? `${sign}${grouped}.${fraction}` : `${sign}${grouped}`;
}

function formatAmount(
  raw: bigint,
  decimals: number,
  symbol = "",
  maxFraction = 8,
): string {
  const exact = formatUnits(raw, decimals);
  const [whole, fraction = ""] = exact.split(".");
  const shownFraction = trimDecimal(`0.${fraction.slice(0, maxFraction)}`).slice(2);
  const value = groupInteger(
    shownFraction ? `${whole}.${shownFraction}` : whole!,
  );
  return symbol ? `${value} ${symbol}` : value;
}

function formatNative(raw: bigint): string {
  return formatAmount(raw, 18, "ETH", 8);
}

function formatPercentFromBps(bps: number): string {
  return bpsToPercent(bps);
}

function formatTradePercent(bpsOfTrade: number): string {
  return `${(bpsOfTrade / 100).toFixed(3).replace(/\.?0+$/, "")}%`;
}

function explorerAddress(address: Address): string {
  return `${deployment.chain.blockExplorerUrl}/address/${address}`;
}

function explorerTx(hash: Hex): string {
  return `${deployment.chain.blockExplorerUrl}/tx/${hash}`;
}

async function finalizedBlock(): Promise<bigint> {
  const latest = await publicClient.getBlockNumber();
  return latest > 12n ? latest - 12n : latest;
}

function statusLabel(status: number): string {
  switch (status) {
    case 0:
      return "Pending / inactive (0)";
    case 1:
      return "Active curve (1)";
    case 2:
      return "ReadyToMigrate (2)";
    case 3:
      return "Migrated (3)";
    default:
      return `Unknown status (${status})`;
  }
}

function spotPriceQuotePerBase(
  sqrtPrice: bigint,
  baseDecimals: number,
  quoteDecimals: number,
): number {
  const ratio = Number(sqrtPrice) / Number(1n << 64n);
  return ratio * ratio * 10 ** (baseDecimals - quoteDecimals);
}

function formatPrice(price: number, quoteSymbol: string): string {
  if (!Number.isFinite(price) || price <= 0) return "—";
  const value =
    price < 0.000001
      ? price.toExponential(4)
      : price.toLocaleString("en-US", { maximumSignificantDigits: 8 });
  return `${value} ${quoteSymbol}`;
}

function buildHatchConfig(
  operator: Address,
  feeBps: number,
  creatorShareBps: number,
) {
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
      partnerRecipient: operator,
      poolCreationFee: 0n,
      cliffFeeBps: feeBps,
      creatorShareOfNonProtocolBps: creatorShareBps,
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
      leftoverReceiver: operator,
      creatorMigrationFeeShareBps: 0,
      postMigrationCompoundingFeeBps: 10_000,
      postMigrationCollectFeeMode: AmmoraV4GraduatedCollectFeeMode.BothTokens,
      liquidityDistribution: {
        partner: operator,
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

function creatorShareBps(): number {
  return Number(byId<HTMLSelectElement>("creatorShare").value);
}

function feeSplitRows(feeBps: number, shareBps: number): Array<[string, string]> {
  const protocolBps = feeBps * 0.2;
  const nonProtocolBps = feeBps * 0.8;
  const creatorBps = nonProtocolBps * (shareBps / 10_000);
  const partnerBps = nonProtocolBps - creatorBps;
  return [
    ["Gross curve fee", formatPercentFromBps(feeBps)],
    ["Protocol share", `${formatTradePercent(protocolBps)} of trade`],
    ["Creator share", `${formatTradePercent(creatorBps)} of trade`],
    ["Partner / operator share", `${formatTradePercent(partnerBps)} of trade`],
    [
      "If operator is also Creator",
      `${formatTradePercent(creatorBps + partnerBps)} of trade before referral/rounding`,
    ],
  ];
}

function renderFeeSplit(): void {
  const box = byId("feeSplitPreview");
  if (state.selectedFeeBps === null) {
    box.textContent =
      "The preferred 1.5% fee is not currently confirmed as supported. Choose one of the supported presets above; no fee will be substituted silently.";
    return;
  }
  renderRowsBox(box, feeSplitRows(state.selectedFeeBps, creatorShareBps()));
}

function renderFeePresets(): void {
  const container = byId("feePresets");
  container.replaceChildren();
  for (const bps of FEE_PRESET_CANDIDATES_BPS) {
    const supported = state.supportedFeeBps.includes(bps);
    const button = document.createElement("button");
    button.type = "button";
    button.className = `preset${state.selectedFeeBps === bps ? " selected" : ""}`;
    button.disabled = !supported;
    button.setAttribute("role", "radio");
    button.setAttribute("aria-checked", String(state.selectedFeeBps === bps));
    const strong = document.createElement("strong");
    strong.textContent = formatPercentFromBps(bps);
    const span = document.createElement("span");
    span.textContent = supported
      ? bps === percentToBps(PREFERRED_OWNER_FEE_PERCENT)
        ? "Preferred · supported by simulation"
        : "Supported by simulation"
      : "Not confirmed supported";
    button.append(strong, span);
    button.addEventListener("click", () => {
      state.selectedFeeBps = bps;
      invalidatePlan("Fee preset changed; build a fresh preview.");
      renderFeePresets();
      renderFeeSplit();
    });
    container.append(button);
  }
  renderFeeSplit();
}

async function checkFeeSupport(): Promise<void> {
  const block = await finalizedBlock();
  const supported: number[] = [];
  for (const bps of FEE_PRESET_CANDIDATES_BPS) {
    try {
      const built = buildHatchConfig(sampleOperator, bps, 3_000);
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
      await publicClient.call({
        account: sampleOperator,
        to: launch.factory,
        data: tx.data,
        value: tx.value,
        blockNumber: block,
      });
      supported.push(bps);
    } catch {
      // A failed validation/simulation means this preset is not offered.
    }
  }
  state.supportedFeeBps = supported;
  state.selectedFeeBps = chooseFeePreset(
    percentToBps(PREFERRED_OWNER_FEE_PERCENT),
    supported,
  );
  setText(
    "feeSupportStatus",
    supported.length
      ? `Supported presets verified at block ${block.toString()}: ${supported
          .map(formatPercentFromBps)
          .join(", ")}. ${
          state.selectedFeeBps
            ? "Preferred 1.5% is supported and selected."
            : "Preferred 1.5% is unsupported; choose a supported preset."
        }`
      : "No fee preset passed validation and live simulation. Config registration is blocked until the RPC/deployment check succeeds.",
  );
  renderFeePresets();
}

async function verifyDeployment(): Promise<void> {
  const block = await finalizedBlock();
  const [chainId, core, policy, wethSymbol, wethDecimals, nextConfigId] =
    await Promise.all([
      publicClient.getChainId(),
      verifyAmmoraV4CoreAtBlock(
        publicClient,
        {
          configRegistry: launch.configRegistry,
          launchFactory: launch.factory,
          graduationAdapter: launch.graduationAdapter,
          feePolicy: launch.feePolicy,
        },
        block,
      ),
      getAmmoraProtocolFeePolicyV1(publicClient, launch.feePolicy, block),
      publicClient.readContract({
        address: weth,
        abi: erc20Abi,
        functionName: "symbol",
        blockNumber: block,
      }),
      publicClient.readContract({
        address: weth,
        abi: erc20Abi,
        functionName: "decimals",
        blockNumber: block,
      }),
      getAmmoraV4NextConfigId(publicClient, launch.configRegistry, block),
    ]);
  if (chainId !== deployment.chain.id) {
    throw new Error(`RPC chain ID ${chainId} does not match 91342.`);
  }
  if (wethDecimals !== 18) {
    throw new Error(`Catalog WETH decimals are ${wethDecimals}, expected 18.`);
  }
  state.deploymentOk = true;
  state.feePolicy = policy;
  byId("deploymentDot").className = "dot dot-ok";
  setText("deploymentStatus", "Deployment verified");
  renderDetails(byId("deploymentDetails"), [
    ["Network", `${deployment.chain.name} (${chainId})`],
    ["Verified block", core.asOfBlock.toString()],
    ["Factory", launch.factory],
    ["Config registry", launch.configRegistry],
    ["Fee policy", launch.feePolicy],
    ["Quote token", `${wethSymbol} · ${weth}`],
    ["Next Config ID", nextConfigId.toString()],
    [
      "Protocol trading share",
      `${formatPercentFromBps(policy.protocolTradingFeeShareBps)} of curve fee`,
    ],
  ]);
}

function requireWallet(): Address {
  if (!state.account) throw new Error("Connect a wallet first.");
  if (state.walletChainId !== deployment.chain.id) {
    throw new Error("Switch the wallet to GIWA Sepolia (91342) first.");
  }
  if (!state.deploymentOk) {
    throw new Error("Deployment verification has not passed; transactions are blocked.");
  }
  return state.account;
}

function updateWalletUi(): void {
  const button = byId<HTMLButtonElement>("walletButton");
  if (!state.account) {
    button.textContent = "Connect wallet";
    setText("walletStatus", "Wallet not connected.");
    return;
  }
  button.textContent = shortAddress(state.account);
  setText(
    "walletStatus",
    state.walletChainId === deployment.chain.id
      ? `Connected ${state.account} on GIWA Sepolia.`
      : `Connected ${state.account}, but wallet chain is ${state.walletChainId ?? "unknown"}; switch to 91342.`,
  );
}

async function switchToGiwa(provider: Eip1193Provider): Promise<void> {
  const chainIdHex = `0x${deployment.chain.id.toString(16)}`;
  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: chainIdHex }],
    });
  } catch (error) {
    const code = (error as { code?: number }).code;
    if (code !== 4902) throw error;
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: chainIdHex,
          chainName: deployment.chain.name,
          nativeCurrency: deployment.chain.nativeCurrency,
          rpcUrls: [rpcUrl],
          blockExplorerUrls: [deployment.chain.blockExplorerUrl],
        },
      ],
    });
  }
}

async function connectWallet(): Promise<void> {
  const provider = window.ethereum;
  if (!provider) {
    throw new Error(
      "No injected EVM wallet found. Install/open a wallet such as MetaMask, then reconnect.",
    );
  }
  const accounts = (await provider.request({
    method: "eth_requestAccounts",
  })) as string[];
  const account = accounts[0];
  if (!account || !isAddress(account)) throw new Error("Wallet returned no valid account.");
  state.account = account;
  state.walletChainId = Number(
    await provider.request({ method: "eth_chainId" }),
  );
  if (state.walletChainId !== deployment.chain.id) {
    await switchToGiwa(provider);
    state.walletChainId = Number(
      await provider.request({ method: "eth_chainId" }),
    );
  }
  updateWalletUi();
  invalidatePlan("Wallet changed; build a fresh preview.");
  if (state.selected) await refreshBalances();
  setNotice(`Wallet connected: ${state.account} on GIWA Sepolia.`);
}

function bindWalletEvents(): void {
  const provider = window.ethereum;
  if (!provider?.on) return;
  provider.on("accountsChanged", (...args: unknown[]) => {
    const accounts = args[0] as string[];
    state.account =
      accounts[0] && isAddress(accounts[0]) ? accounts[0] : null;
    updateWalletUi();
    invalidatePlan("Wallet account changed; build a fresh preview.");
    if (state.selected) void refreshBalances().catch(() => undefined);
  });
  provider.on("chainChanged", (...args: unknown[]) => {
    state.walletChainId = Number(args[0]);
    updateWalletUi();
    invalidatePlan("Wallet chain changed; build a fresh preview.");
  });
}

function renderConfig(snapshot: ConfigSnapshot): void {
  const config = snapshot.config;
  setText("configBadge", `Config #${snapshot.configId.toString()}`);
  renderRowsBox(byId("configDetails"), [
    ["Config ID", snapshot.configId.toString()],
    ["Enabled", snapshot.enabled ? "Yes" : "No"],
    ["Config hash", snapshot.configHash],
    ["Owner", snapshot.identity.owner],
    ["Fee claimer", snapshot.identity.feeClaimer],
    ["Partner recipient", config.partnerRecipient],
    ["Leftover receiver", config.leftoverReceiver],
    ["Quote token", config.quoteToken],
    ["Gross curve fee", formatPercentFromBps(config.cliffFeeBps)],
    [
      "Creator share of non-protocol",
      formatPercentFromBps(config.creatorShareOfNonProtocolBps),
    ],
    ["Pool-creation fee", formatNative(config.poolCreationFee)],
    [
      "Total supply",
      formatAmount(config.totalSupply, config.tokenDecimals, "tokens", 2),
    ],
    ["Token decimals", String(config.tokenDecimals)],
    [
      "Graduation WETH target",
      formatAmount(config.migrationQuoteThreshold, 18, "WETH"),
    ],
    [
      "Migration base threshold",
      formatAmount(
        config.migrationBaseThreshold,
        config.tokenDecimals,
        "tokens",
      ),
    ],
    [
      "Migration mode",
      config.migrationMode === AmmoraV4MigrationMode.Compounding
        ? "Compounding"
        : "Concentrated",
    ],
    ["Post-graduation fee", formatPercentFromBps(config.postMigrationFeeBps)],
    ["Snapshot block", snapshot.asOfBlock.toString()],
  ]);
}

async function loadConfig(
  configId: bigint,
  minimumBlock?: bigint,
): Promise<ConfigSnapshot> {
  const finalized = await finalizedBlock();
  const block =
    minimumBlock !== undefined && minimumBlock > finalized
      ? minimumBlock
      : finalized;
  const snapshot = await getAmmoraV4ConfigAtBlock(
    publicClient,
    launch.configRegistry,
    configId,
    block,
  );
  if (!snapshot.enabled) {
    throw new Error(`Config #${configId.toString()} is disabled.`);
  }
  if (snapshot.config.quoteToken.toLowerCase() !== weth.toLowerCase()) {
    throw new Error(
      `Config #${configId.toString()} does not use catalog WETH as quote token; this Hatch UI will not create under it.`,
    );
  }
  if (snapshot.feePolicy.toLowerCase() !== launch.feePolicy.toLowerCase()) {
    throw new Error("Config fee policy does not match the pinned deployment.");
  }
  state.config = snapshot;
  byId<HTMLInputElement>("configIdInput").value = configId.toString();
  localStorage.setItem("hatch-config-id", configId.toString());
  renderConfig(snapshot);
  renderLaunches();
  return snapshot;
}

async function estimateTxFees(
  account: Address,
  to: Address,
  data: Hex,
  value: bigint,
): Promise<{
  gasLimit: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  estimatedGas: bigint;
}> {
  const estimatedGas = await publicClient.estimateGas({
    account,
    to,
    data,
    value,
  });
  const fees = await publicClient.estimateFeesPerGas();
  const maxFeePerGas = fees.maxFeePerGas ?? fees.gasPrice ?? 0n;
  const maxPriorityFeePerGas = fees.maxPriorityFeePerGas ?? 0n;
  return {
    estimatedGas,
    gasLimit: (estimatedGas * 120n) / 100n + 1_000n,
    maxFeePerGas,
    maxPriorityFeePerGas,
  };
}

async function makePlan(input: {
  kind: PlanKind;
  title: string;
  to: Address;
  data: Hex;
  value: bigint;
  summary: Array<[string, string]>;
  warnings?: string[];
  context?: Record<string, unknown>;
  simulate?: boolean;
}): Promise<TxPlan> {
  const account = requireWallet();
  if (input.simulate !== false) {
    await publicClient.call({
      account,
      to: input.to,
      data: input.data,
      value: input.value,
    });
  }
  const fees = await estimateTxFees(account, input.to, input.data, input.value);
  const nativeBalance = await publicClient.getBalance({ address: account });
  const maxNativeCost =
    input.value + fees.gasLimit * fees.maxFeePerGas;
  const blockedReason =
    nativeBalance < maxNativeCost
      ? `Native balance ${formatNative(nativeBalance)} is below preview maximum ${formatNative(maxNativeCost)} (value + gas limit × fee cap). Add GIWA Sepolia ETH or rebuild after fees fall.`
      : undefined;
  const now = Date.now();
  const plan: TxPlan = {
    kind: input.kind,
    title: input.title,
    account,
    chainId: deployment.chain.id,
    to: input.to,
    data: input.data,
    value: input.value,
    gasLimit: fees.gasLimit,
    maxFeePerGas: fees.maxFeePerGas,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    createdAt: now,
    expiresAt: now + 180_000,
    summary: [
      ...input.summary,
      ["Estimated gas units", fees.estimatedGas.toString()],
      ["Gas limit in preview", fees.gasLimit.toString()],
      ["Max fee per gas", formatAmount(fees.maxFeePerGas, 9, "gwei", 6)],
      [
        "Maximum network fee",
        formatNative(fees.gasLimit * fees.maxFeePerGas),
      ],
      ["Native balance", formatNative(nativeBalance)],
      ["Maximum native cost", formatNative(maxNativeCost)],
    ],
    warnings: input.warnings ?? [],
    ...(blockedReason ? { blockedReason } : {}),
    context: input.context ?? {},
  };
  state.plan = plan;
  renderPlan();
  byId("previewPanel").scrollIntoView({ behavior: "smooth", block: "start" });
  return plan;
}

function renderPlan(): void {
  const plan = state.plan;
  const body = byId("previewBody");
  const confirm = byId<HTMLInputElement>("confirmPlan");
  const send = byId<HTMLButtonElement>("sendPlanButton");
  const discard = byId<HTMLButtonElement>("discardPlanButton");
  if (!plan) {
    setText("previewTitle", "No transaction prepared");
    setText("previewBadge", "Preview only");
    body.className = "muted";
    body.textContent =
      "Build a Config, creation, approval, wrap, swap, or migration preview. This panel will show the exact target, value, calldata hash, gas limit, fee cap, expected fees, warnings, and expiry.";
    confirm.checked = false;
    confirm.disabled = true;
    send.disabled = true;
    discard.disabled = true;
    return;
  }
  setText("previewTitle", plan.title);
  setText(
    "previewBadge",
    plan.blockedReason ? "Preview blocked" : "Awaiting explicit confirmation",
  );
  body.className = "";
  body.replaceChildren();
  const dl = document.createElement("dl");
  dl.className = "details preview-grid";
  renderDetails(dl, [
    ["From", plan.account],
    ["Chain", `${deployment.chain.name} (${plan.chainId})`],
    ["Target contract", plan.to],
    ["Native value", formatNative(plan.value)],
    ["Calldata bytes", String((plan.data.length - 2) / 2)],
    ["Calldata hash", keccak256(plan.data)],
    ["Preview expires", new Date(plan.expiresAt).toLocaleTimeString()],
    ...plan.summary,
  ]);
  body.append(dl);
  const warnings = [
    ...plan.warnings,
    ...(plan.blockedReason ? [plan.blockedReason] : []),
    "This is GIWA Sepolia testnet. Test assets have no guaranteed real-world value.",
    "If the wallet shows a different target, value, or chain, reject it and rebuild the preview.",
  ];
  const ul = document.createElement("ul");
  ul.className = "warning-list";
  for (const warning of warnings) {
    const li = document.createElement("li");
    li.textContent = warning;
    ul.append(li);
  }
  body.append(ul);
  confirm.checked = false;
  confirm.disabled = Boolean(plan.blockedReason) || state.sending;
  send.disabled = true;
  discard.disabled = state.sending;
}

function invalidatePlan(reason?: string): void {
  if (!state.plan || state.sending) return;
  state.plan = null;
  renderPlan();
  if (reason) setText("transactionStatus", reason);
}

async function previewRegisterConfig(): Promise<void> {
  const account = requireWallet();
  if (state.selectedFeeBps === null) {
    throw new Error("Choose a supported fee preset first.");
  }
  const built = buildHatchConfig(
    account,
    state.selectedFeeBps,
    creatorShareBps(),
  );
  const sdkPlan = await planCreateAmmoraV4Config(
    publicClient,
    launch.configRegistry,
    built.config,
    built.segments,
    account,
    account,
  );
  await makePlan({
    kind: "register-config",
    title: "Register Hatch launch Config",
    to: sdkPlan.transaction.to,
    data: sdkPlan.transaction.data,
    value: sdkPlan.transaction.value ?? 0n,
    summary: [
      ["Expected Config ID", sdkPlan.expectedConfigId.toString()],
      ["Simulated Config hash", sdkPlan.simulatedConfigHash],
      ["Config owner / Partner", account],
      ["Leftover receiver", account],
      ...feeSplitRows(state.selectedFeeBps, creatorShareBps()),
      ["Supply", "1,000,000,000 tokens · 6 decimals"],
      ["Curve allocation", "800,000,000 tokens"],
      ["Migration reserve", "200,000,000 tokens"],
      ["Graduation target", "6.5 WETH net reserves"],
      ["Pool-creation fee", "0 ETH"],
      ["Post-graduation fee", "1%"],
      ["Fee policy", sdkPlan.feePolicy],
      ["Simulation block", sdkPlan.asOfBlock.toString()],
    ],
    warnings: [
      "Config terms are immutable after registration.",
      "Expected Config ID is optimistic until mined; the receipt is authoritative.",
    ],
    context: { expectedConfigId: sdkPlan.expectedConfigId },
  });
  setNotice("Config registration preview built. Review it before confirming.");
}

function metadataUriFromForm(name: string, symbol: string): string {
  const customUri = byId<HTMLInputElement>("metadataUri").value.trim();
  if (customUri) {
    if (!/^(ipfs|https|data):/i.test(customUri)) {
      throw new Error("Custom metadata URI must start with ipfs://, https://, or data:.");
    }
    if (customUri.length > 2_048) throw new Error("Metadata URI is too long.");
    return customUri;
  }
  const description = byId<HTMLTextAreaElement>("tokenDescription").value.trim();
  const image = byId<HTMLInputElement>("tokenImage").value.trim();
  if (image && !/^(ipfs|https):/i.test(image)) {
    throw new Error("Image URL must start with ipfs:// or https://.");
  }
  const metadata: Record<string, string> = { name, symbol };
  if (description) metadata.description = description;
  if (image) metadata.image = image;
  const uri = `data:application/json,${encodeURIComponent(JSON.stringify(metadata))}`;
  if (uri.length > 2_048) throw new Error("Generated metadata URI is too long.");
  return uri;
}

async function previewCreateToken(): Promise<void> {
  const account = requireWallet();
  const name = byId<HTMLInputElement>("tokenName").value.trim();
  const symbol = byId<HTMLInputElement>("tokenSymbol").value.trim().toUpperCase();
  if (!name || name.length > 64) throw new Error("Token name must be 1–64 characters.");
  if (!/^[A-Z0-9]{1,16}$/.test(symbol)) {
    throw new Error("Symbol must be 1–16 letters or numbers.");
  }
  const metadataURI = metadataUriFromForm(name, symbol);

  if (state.config) {
    const snapshot = state.config;
    const launchInput = {
      name,
      symbol,
      metadataURI,
      creatorMetadataURI: "",
      tokenDecimals: snapshot.config.tokenDecimals,
    };
    const built = buildCreateAmmoraV4Launch(
      launchInput,
      snapshot.configId,
      snapshot.config.poolCreationFee,
    );
    const block = await finalizedBlock();
    const predicted = await getAmmoraV4PredictedLaunchAtBlock(
      publicClient,
      launch.factory,
      account,
      snapshot.configId,
      metadataURI,
      block,
    );
    await makePlan({
      kind: "create-token",
      title: `Create ${symbol} under Config #${snapshot.configId.toString()}`,
      to: launch.factory,
      data: built.data,
      value: built.value,
      summary: [
        ["Creator", account],
        ["Token name / symbol", `${name} / ${symbol}`],
        ["Config ID", snapshot.configId.toString()],
        ["Config hash", snapshot.configHash],
        ["Partner recipient", snapshot.config.partnerRecipient],
        ...feeSplitRows(
          snapshot.config.cliffFeeBps,
          snapshot.config.creatorShareOfNonProtocolBps,
        ),
        ["Pool-creation fee", formatNative(snapshot.config.poolCreationFee)],
        ["Token decimals", String(snapshot.config.tokenDecimals)],
        [
          "Total supply",
          formatAmount(
            snapshot.config.totalSupply,
            snapshot.config.tokenDecimals,
            symbol,
            2,
          ),
        ],
        [
          "Graduation target",
          formatAmount(snapshot.config.migrationQuoteThreshold, 18, "WETH"),
        ],
        ["Predicted token", predicted.token],
        ["Predicted curve", predicted.curve],
        ["Metadata URI", metadataURI],
      ],
      warnings: [
        "Predicted token/curve are nonce-sensitive; the LaunchCreated receipt is authoritative.",
        ...(snapshot.config.partnerRecipient.toLowerCase() !== account.toLowerCase()
          ? [
              "Partner fees for this Config go to the Partner recipient shown above, not necessarily to the Creator.",
            ]
          : []),
      ],
    });
  } else if (byId<HTMLInputElement>("registerAndCreate").checked) {
    if (state.selectedFeeBps === null) {
      throw new Error("Choose a supported fee preset first.");
    }
    const builtConfig = buildHatchConfig(
      account,
      state.selectedFeeBps,
      creatorShareBps(),
    );
    const built = buildRegisterConfigAndCreateAmmoraV4Launch(
      builtConfig.config,
      builtConfig.segments,
      {
        name,
        symbol,
        metadataURI,
        creatorMetadataURI: "",
        tokenDecimals: 6,
        callback: zeroAddress,
        callbackData: "0x",
      },
    );
    const block = await finalizedBlock();
    const [nextConfigId, simulation] = await Promise.all([
      getAmmoraV4NextConfigId(publicClient, launch.configRegistry, block),
      publicClient.call({
        account,
        to: launch.factory,
        data: built.data,
        value: built.value,
        blockNumber: block,
      }),
    ]);
    let simulated = "Simulation succeeded";
    if (simulation.data) {
      const decoded = decodeFunctionResult({
        abi: ammoraLaunchFactoryV4Abi,
        functionName: "registerConfigAndLaunch",
        data: simulation.data,
      }) as unknown as readonly [bigint, Address, Address];
      simulated = `Config #${decoded[0].toString()} · token ${decoded[1]} · curve ${decoded[2]}`;
    }
    await makePlan({
      kind: "register-and-create",
      title: `Register Hatch Config and create ${symbol}`,
      to: launch.factory,
      data: built.data,
      value: built.value,
      summary: [
        ["Creator / Config owner / Partner", account],
        ["Token name / symbol", `${name} / ${symbol}`],
        ["Expected next Config ID", nextConfigId.toString()],
        ["Simulated result", simulated],
        ...feeSplitRows(state.selectedFeeBps, creatorShareBps()),
        ["Supply", `1,000,000,000 ${symbol} · 6 decimals`],
        ["Curve allocation", `800,000,000 ${symbol}`],
        ["Migration reserve", `200,000,000 ${symbol}`],
        ["Graduation target", "6.5 WETH net reserves"],
        ["Pool-creation fee", "0 ETH"],
        ["Post-graduation fee", "1%"],
        ["Metadata URI", metadataURI],
      ],
      warnings: [
        "Config terms are immutable after registration.",
        "Simulated Config/token/curve identities can change if another transaction lands first; receipts are authoritative.",
      ],
    });
  } else {
    throw new Error(
      "Load an existing Config first, or check the register-and-create option.",
    );
  }
  setNotice("Token creation preview built. Review fees and identities before confirming.");
}

function parseMetadataNameSymbol(uri: string): { name: string; symbol: string } {
  try {
    if (!uri.startsWith("data:application/json")) return { name: "", symbol: "" };
    const encoded = uri.slice(uri.indexOf(",") + 1);
    const parsed = JSON.parse(decodeURIComponent(encoded)) as {
      name?: unknown;
      symbol?: unknown;
    };
    return {
      name: typeof parsed.name === "string" ? parsed.name.slice(0, 64) : "",
      symbol: typeof parsed.symbol === "string" ? parsed.symbol.slice(0, 16) : "",
    };
  } catch {
    return { name: "", symbol: "" };
  }
}

async function refreshLaunches(): Promise<void> {
  setText("marketStatus", "Reading recent LaunchCreated logs from the pinned factory…");
  const latest = await publicClient.getBlockNumber();
  let logs;
  try {
    logs = await publicClient.getLogs({
      address: launch.factory,
      event: launchCreatedEvent,
      fromBlock: latest > 9_999n ? latest - 9_999n : 0n,
      toBlock: latest,
    });
  } catch {
    logs = await publicClient.getLogs({
      address: launch.factory,
      event: launchCreatedEvent,
      fromBlock: latest > 999n ? latest - 999n : 0n,
      toBlock: latest,
    });
  }
  const seen = new Set<string>();
  const items: LaunchItem[] = [];
  for (const log of [...logs].reverse()) {
    const args = log.args as {
      token?: Address;
      curve?: Address;
      creator?: Address;
      configId?: bigint;
      metadataURI?: string;
    };
    if (!args.token || !args.curve || !args.creator || args.configId === undefined) {
      continue;
    }
    const key = args.curve.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const metadata = parseMetadataNameSymbol(args.metadataURI ?? "");
    items.push({
      token: args.token,
      curve: args.curve,
      creator: args.creator,
      configId: args.configId,
      metadataURI: args.metadataURI ?? "",
      blockNumber: log.blockNumber,
      name: metadata.name,
      symbol: metadata.symbol,
    });
  }
  state.launches = items;
  setText(
    "marketStatus",
    `${items.length} recent launches found in the latest factory logs at block ${latest.toString()}. Select one to verify its curve state and Config on-chain.`,
  );
  renderLaunches();
}

function renderLaunches(): void {
  const container = byId("launchList");
  container.replaceChildren();
  const hatchOnly = byId<HTMLInputElement>("hatchOnly").checked;
  const filtered = state.launches.filter(
    (item) =>
      !hatchOnly ||
      (state.config !== null && item.configId === state.config.configId),
  );
  if (!filtered.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = hatchOnly
      ? "No recent launches under the loaded Hatch Config in this log window."
      : "No recent launches found in this log window.";
    container.append(empty);
    return;
  }
  for (const item of filtered.slice(0, 24)) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `launch-card${
      state.selected?.curve.toLowerCase() === item.curve.toLowerCase()
        ? " selected"
        : ""
    }`;
    const title = document.createElement("strong");
    title.textContent =
      item.name || item.symbol || `Token ${shortAddress(item.token)}`;
    const symbol = document.createElement("span");
    symbol.textContent = item.symbol
      ? `$${item.symbol} · Config #${item.configId.toString()}`
      : `Config #${item.configId.toString()}`;
    const curve = document.createElement("span");
    curve.textContent = `Curve ${shortAddress(item.curve)}`;
    const creator = document.createElement("span");
    creator.textContent = `Creator ${shortAddress(item.creator)} · block ${item.blockNumber.toString()}`;
    button.append(title, symbol, curve, creator);
    button.addEventListener("click", () => {
      void selectCurve(item.curve).catch((error: unknown) =>
        setNotice(errorMessage(error), "error"),
      );
    });
    container.append(button);
  }
}

async function readTokenMeta(
  token: Address,
  block: bigint,
): Promise<{ name: string; symbol: string; decimals: number }> {
  const [name, symbol, decimals] = await Promise.all([
    publicClient
      .readContract({
        address: token,
        abi: erc20Abi,
        functionName: "name",
        blockNumber: block,
      })
      .catch(() => "Unknown token"),
    publicClient
      .readContract({
        address: token,
        abi: erc20Abi,
        functionName: "symbol",
        blockNumber: block,
      })
      .catch(() => "TOKEN"),
    publicClient.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "decimals",
      blockNumber: block,
    }),
  ]);
  return { name, symbol, decimals };
}

async function selectCurve(
  curveAddress: Address,
  minimumBlock?: bigint,
): Promise<void> {
  const finalized = await finalizedBlock();
  const block =
    minimumBlock !== undefined && minimumBlock > finalized
      ? minimumBlock
      : finalized;
  const client = new AmmoraV4LaunchCurveClient(publicClient, curveAddress, {
    launchFactory: launch.factory,
    feePolicy: launch.feePolicy,
  });
  const [curveState, progress] = await Promise.all([
    client.getStateAtBlock(block),
    client.getMigrationProgressAtBlock(block),
  ]);
  if (
    curveState.feePolicy.toLowerCase() !== launch.feePolicy.toLowerCase() ||
    curveState.graduationAdapter.toLowerCase() !==
      launch.graduationAdapter.toLowerCase()
  ) {
    throw new Error("Curve bindings do not match the pinned Ammora deployment.");
  }
  const [config, baseMeta, quoteMeta] = await Promise.all([
    getAmmoraV4ConfigAtBlock(
      publicClient,
      launch.configRegistry,
      curveState.configId,
      block,
    ),
    readTokenMeta(curveState.baseToken, block),
    readTokenMeta(curveState.quoteToken, block),
  ]);
  state.selected = {
    curve: curveAddress,
    token: curveState.baseToken,
    state: curveState,
    config,
    progress,
    baseName: baseMeta.name,
    baseSymbol: baseMeta.symbol,
    baseDecimals: baseMeta.decimals,
    quoteSymbol: quoteMeta.symbol,
    quoteDecimals: quoteMeta.decimals,
  };
  localStorage.setItem("hatch-selected-curve", curveAddress);
  byId<HTMLInputElement>("curveLookupInput").value = curveAddress;
  renderSelectedMarket();
  renderLaunches();
  await refreshBalances(block);
  setNotice(
    `Market loaded: ${baseMeta.name} (${baseMeta.symbol}) · ${statusLabel(curveState.status)} · block ${block.toString()}.`,
  );
}

async function lookupCurve(): Promise<void> {
  const value = byId<HTMLInputElement>("curveLookupInput").value.trim();
  if (!isAddress(value)) throw new Error("Enter a valid token or curve address.");
  const block = await finalizedBlock();
  const tokenForCurve = await publicClient.readContract({
    address: launch.factory,
    abi: ammoraLaunchFactoryV4Abi,
    functionName: "tokenForCurve",
    args: [value],
    blockNumber: block,
  });
  if (tokenForCurve !== zeroAddress) {
    await selectCurve(value);
    return;
  }
  const curveForToken = await publicClient.readContract({
    address: launch.factory,
    abi: ammoraLaunchFactoryV4Abi,
    functionName: "curveForToken",
    args: [value],
    blockNumber: block,
  });
  if (curveForToken === zeroAddress) {
    throw new Error("Address is not a token or curve in the pinned Ammora factory.");
  }
  await selectCurve(curveForToken);
}

function renderSelectedMarket(): void {
  const selected = state.selected;
  if (!selected) return;
  const curveState = selected.state;
  const config = selected.config.config;
  setText(
    "selectedTitle",
    `${selected.baseName} (${selected.baseSymbol})`,
  );
  setText("curveStatusBadge", statusLabel(curveState.status));
  const price = spotPriceQuotePerBase(
    curveState.sqrtPrice,
    selected.baseDecimals,
    selected.quoteDecimals,
  );
  const fdv =
    price *
    Number(formatUnits(config.totalSupply, selected.baseDecimals));
  renderDetails(byId("curveDetails"), [
    ["Token", selected.token],
    ["Curve", selected.curve],
    ["Creator", curveState.creator],
    ["Partner recipient", curveState.partnerRecipient],
    ["Config ID", curveState.configId.toString()],
    ["Config enabled", selected.config.enabled ? "Yes" : "No"],
    ["Current curve fee", formatPercentFromBps(curveState.currentFeeBps)],
    [
      "Dynamic fee",
      formatPercentFromBps(curveState.currentDynamicFeeBps),
    ],
    ["Spot price", formatPrice(price, selected.quoteSymbol)],
    [
      "FDV at spot",
      Number.isFinite(fdv)
        ? `${fdv.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${selected.quoteSymbol}`
        : "—",
    ],
    [
      "Base reserve",
      formatAmount(
        curveState.baseReserve,
        selected.baseDecimals,
        selected.baseSymbol,
      ),
    ],
    [
      "Quote reserve",
      formatAmount(
        curveState.quoteReserve,
        selected.quoteDecimals,
        selected.quoteSymbol,
      ),
    ],
    ["State block", curveState.asOfBlock.toString()],
  ]);

  const progressPercent = Math.min(
    100,
    selected.progress.progressBps / 100,
  );
  setText("graduationPercent", `${progressPercent.toFixed(2)}%`);
  byId("graduationBar").style.width = `${progressPercent}%`;
  setText(
    "graduationAmounts",
    `${formatAmount(selected.progress.current, selected.quoteDecimals, selected.quoteSymbol)} of ${formatAmount(selected.progress.target, selected.quoteDecimals, selected.quoteSymbol)} net quote target`,
  );
  setText(
    "graduationBadge",
    selected.progress.migrated
      ? "Migrated"
      : selected.progress.ready
        ? "ReadyToMigrate"
        : "Bonding curve active",
  );
  renderDetails(byId("graduationDetails"), [
    ["Curve status", statusLabel(curveState.status)],
    [
      "Quote reserve / target",
      `${formatAmount(curveState.quoteReserve, selected.quoteDecimals, selected.quoteSymbol)} / ${formatAmount(curveState.migrationQuoteThreshold, selected.quoteDecimals, selected.quoteSymbol)}`,
    ],
    [
      "Base reserve / migration threshold",
      `${formatAmount(curveState.baseReserve, selected.baseDecimals, selected.baseSymbol)} / ${formatAmount(curveState.migrationBaseThreshold, selected.baseDecimals, selected.baseSymbol)}`,
    ],
    [
      "Canonical pool",
      curveState.canonicalPool === zeroAddress
        ? "Not created yet"
        : curveState.canonicalPool,
    ],
    [
      "Migration mode",
      config.migrationMode === AmmoraV4MigrationMode.Compounding
        ? "Compounding"
        : "Concentrated",
    ],
    ["Post-graduation fee", formatPercentFromBps(config.postMigrationFeeBps)],
    [
      "Protocol liquidity migration fee",
      state.feePolicy
        ? formatPercentFromBps(state.feePolicy.protocolLiquidityMigrationFeeBps)
        : "Reading fee policy…",
    ],
    ["Graduation adapter", curveState.graduationAdapter],
    ["Fee vault", curveState.feeVault],
  ]);
  byId<HTMLButtonElement>("migrateButton").disabled =
    curveState.status !== 2 || selected.progress.migrated;
  updateTradeLabels();
}

async function refreshBalances(minimumBlock?: bigint): Promise<void> {
  const selected = state.selected;
  const box = byId("balanceDetails");
  if (!selected) return;
  if (!state.account) {
    box.className = "details-box muted";
    box.textContent =
      "Connect a wallet to see native ETH, WETH, token balance, and allowance.";
    return;
  }
  const account = state.account;
  const blockNumber =
    minimumBlock !== undefined
      ? minimumBlock > (await finalizedBlock())
        ? minimumBlock
        : undefined
      : undefined;
  const [native, quoteBalance, baseBalance, quoteAllowance, baseAllowance] =
    await Promise.all([
      publicClient.getBalance({ address: account, blockNumber }),
      publicClient.readContract({
        address: selected.state.quoteToken,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [account],
        blockNumber,
      }),
      publicClient.readContract({
        address: selected.token,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [account],
        blockNumber,
      }),
      publicClient.readContract({
        address: selected.state.quoteToken,
        abi: erc20Abi,
        functionName: "allowance",
        args: [account, selected.curve],
        blockNumber,
      }),
      publicClient.readContract({
        address: selected.token,
        abi: erc20Abi,
        functionName: "allowance",
        args: [account, selected.curve],
        blockNumber,
      }),
    ]);
  renderRowsBox(box, [
    ["Wallet", account],
    ["Native balance", formatNative(native)],
    [
      `${selected.quoteSymbol} balance`,
      formatAmount(quoteBalance, selected.quoteDecimals, selected.quoteSymbol),
    ],
    [
      `${selected.baseSymbol} balance`,
      formatAmount(baseBalance, selected.baseDecimals, selected.baseSymbol),
    ],
    [
      `${selected.quoteSymbol} allowance to curve`,
      formatAmount(quoteAllowance, selected.quoteDecimals, selected.quoteSymbol),
    ],
    [
      `${selected.baseSymbol} allowance to curve`,
      formatAmount(baseAllowance, selected.baseDecimals, selected.baseSymbol),
    ],
  ]);
}

function updateTradeLabels(): void {
  const selected = state.selected;
  byId("buyTab").classList.toggle("active", state.side === "buy");
  byId("sellTab").classList.toggle("active", state.side === "sell");
  setText(
    "tradeAmountLabel",
    state.side === "buy"
      ? `Amount in (${selected?.quoteSymbol ?? "WETH"})`
      : `Amount in (${selected?.baseSymbol ?? "token"})`,
  );
}

async function previewTrade(): Promise<void> {
  const account = requireWallet();
  const selected = state.selected;
  if (!selected) throw new Error("Select a launch/curve first.");
  if (selected.state.status !== 1) {
    throw new Error(
      `Bonding-curve trading is unavailable while status is ${statusLabel(selected.state.status)}.`,
    );
  }
  if (!selected.config.enabled) throw new Error("This curve’s Config is disabled.");
  const baseForQuote = state.side === "sell";
  const inputDecimals = baseForQuote
    ? selected.baseDecimals
    : selected.quoteDecimals;
  const outputDecimals = baseForQuote
    ? selected.quoteDecimals
    : selected.baseDecimals;
  const inputSymbol = baseForQuote ? selected.baseSymbol : selected.quoteSymbol;
  const outputSymbol = baseForQuote ? selected.quoteSymbol : selected.baseSymbol;
  const amountText = byId<HTMLInputElement>("tradeAmount").value.trim();
  const amountIn = parseUnits(amountText, inputDecimals);
  if (amountIn <= 0n) throw new Error("Trade amount must be greater than zero.");
  const slippageBps = parseSlippagePercent(
    byId<HTMLInputElement>("slippage").value.trim(),
  );
  const deadline = BigInt(Math.floor(Date.now() / 1_000) + 1_200);
  const curveClient = new AmmoraV4LaunchCurveClient(
    publicClient,
    selected.curve,
    {
      launchFactory: launch.factory,
      feePolicy: launch.feePolicy,
    },
  );
  const plan = await curveClient.planSwapExactInput({
    includedAmountIn: amountIn,
    baseForQuote,
    allowPartialFill: false,
    slippageBps,
    recipient: account,
    deadline,
  });
  let fill = classifyAmmoraV4ExactInputFill(plan.quote, baseForQuote);
  let finalPlan = plan;
  if (fill.kind === "graduation-boundary") {
    finalPlan = await curveClient.planSwapExactInput({
      includedAmountIn: amountIn,
      baseForQuote,
      allowPartialFill: true,
      slippageBps,
      recipient: account,
      deadline,
    });
    fill = classifyAmmoraV4ExactInputFill(finalPlan.quote, baseForQuote);
  }
  if (fill.kind === "terminal-dust") {
    throw new Error("Terminal-dust quote: this buy would return zero. Reduce the amount; no approval was prepared.");
  }
  if (fill.kind === "partial") {
    throw new Error("Partial fill quote: ordinary orders stay strict. Reduce the amount; no approval was prepared.");
  }

  const config = selected.config.config;
  const feeAsset =
    config.collectFeeMode === AmmoraV4LaunchCollectFeeMode.QuoteToken
      ? {
          symbol: selected.quoteSymbol,
          decimals: selected.quoteDecimals,
        }
      : { symbol: outputSymbol, decimals: outputDecimals };
  const distribution = previewAmmoraLaunchFeeDistribution(
    finalPlan.quote.fee,
    config.creatorShareOfNonProtocolBps,
    false,
  );
  const inputToken = baseForQuote ? selected.token : selected.state.quoteToken;
  const [balance, allowance] = await Promise.all([
    publicClient.readContract({
      address: inputToken,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [account],
    }),
    publicClient.readContract({
      address: inputToken,
      abi: erc20Abi,
      functionName: "allowance",
      args: [account, selected.curve],
    }),
  ]);
  const quoteRows: Array<[string, string]> = [
    ["Side", baseForQuote ? `Sell ${inputSymbol}` : `Buy ${outputSymbol}`],
    ["Requested input", formatAmount(amountIn, inputDecimals, inputSymbol)],
    [
      "Consumed input",
      formatAmount(fill.consumedAmountIn, inputDecimals, inputSymbol),
    ],
    [
      "Refundable / unused input",
      formatAmount(fill.refundableAmountIn, inputDecimals, inputSymbol),
    ],
    [
      "Expected output",
      formatAmount(finalPlan.quote.amountOut, outputDecimals, outputSymbol),
    ],
    [
      "Minimum output after slippage",
      formatAmount(
        finalPlan.quote.minimumAmountOut,
        outputDecimals,
        outputSymbol,
      ),
    ],
    ["Slippage tolerance", formatPercentFromBps(slippageBps)],
    ["Fill classification", fill.kind],
    ["Current curve fee", formatPercentFromBps(selected.state.currentFeeBps)],
    [
      "Expected total fee",
      formatAmount(finalPlan.quote.fee, feeAsset.decimals, feeAsset.symbol),
    ],
    [
      "Protocol fee",
      formatAmount(distribution.protocolFeeNet, feeAsset.decimals, feeAsset.symbol),
    ],
    [
      "Creator fee",
      formatAmount(distribution.creatorFee, feeAsset.decimals, feeAsset.symbol),
    ],
    [
      "Partner / operator fee",
      formatAmount(distribution.partnerFee, feeAsset.decimals, feeAsset.symbol),
    ],
    ["Recipient", account],
    ["Deadline", new Date(Number(deadline) * 1_000).toLocaleString()],
    ["Quote block", finalPlan.quote.asOfBlock.toString()],
    ["Input balance", formatAmount(balance, inputDecimals, inputSymbol)],
    ["Current allowance", formatAmount(allowance, inputDecimals, inputSymbol)],
    [
      "Exact approval required",
      formatAmount(
        finalPlan.approvalRequirement.amount,
        inputDecimals,
        inputSymbol,
      ),
    ],
  ];
  renderRowsBox(byId("quoteDetails"), quoteRows);

  if (balance < amountIn) {
    throw new Error(
      `Insufficient ${inputSymbol} balance for this quote. ${
        !baseForQuote && selected.state.quoteToken.toLowerCase() === weth.toLowerCase()
          ? "Use the wrap preview below if you have native test ETH."
          : ""
      }`,
    );
  }

  const warnings = [
    ...(fill.kind === "graduation-boundary"
      ? [
          "Graduation-boundary buy: only the consumed input is spent and the refundable remainder returns to the payer. Migration is still a separate transaction after ReadyToMigrate.",
        ]
      : []),
    "Quote can move before inclusion; minimum output and deadline are encoded in the swap preview.",
  ];

  if (allowance < finalPlan.approvalRequirement.amount) {
    const approvalData = encodeFunctionData({
      abi: erc20Abi,
      functionName: "approve",
      args: [
        finalPlan.approvalRequirement.spender,
        finalPlan.approvalRequirement.amount,
      ],
    });
    await makePlan({
      kind: "approval",
      title: `Approve exact ${inputSymbol} amount`,
      to: finalPlan.approvalRequirement.token,
      data: approvalData,
      value: 0n,
      summary: [
        ["Approval token", finalPlan.approvalRequirement.token],
        ["Spender (curve)", finalPlan.approvalRequirement.spender],
        [
          "Exact approval amount",
          formatAmount(
            finalPlan.approvalRequirement.amount,
            inputDecimals,
            inputSymbol,
          ),
        ],
        ["Current allowance", formatAmount(allowance, inputDecimals, inputSymbol)],
        ["Intended trade", `${formatAmount(amountIn, inputDecimals, inputSymbol)} → expected ${formatAmount(finalPlan.quote.amountOut, outputDecimals, outputSymbol)}`],
        ["Swap authorized by this preview?", "No — approval only"],
      ],
      warnings: [
        ...warnings,
        "After the approval receipt, re-quote and explicitly confirm a fresh swap preview.",
      ],
      context: {
        token: finalPlan.approvalRequirement.token,
        spender: finalPlan.approvalRequirement.spender,
        amount: finalPlan.approvalRequirement.amount,
      },
    });
    setNotice("Exact approval preview built. The swap is not authorized yet.");
    return;
  }

  await makePlan({
    kind: "swap",
    title: baseForQuote
      ? `Sell ${selected.baseSymbol} on bonding curve`
      : `Buy ${selected.baseSymbol} on bonding curve`,
    to: finalPlan.transaction.to,
    data: finalPlan.transaction.data,
    value: finalPlan.transaction.value ?? 0n,
    summary: quoteRows,
    warnings,
    context: {
      curve: selected.curve,
      baseForQuote,
      requestedAmountIn: amountIn,
      minimumAmountOut: finalPlan.quote.minimumAmountOut,
      recipient: account,
    },
  });
  setNotice("Swap quote and transaction preview built. Review before confirming.");
}

async function previewWrap(): Promise<void> {
  const account = requireWallet();
  const selected = state.selected;
  if (
    selected &&
    selected.state.quoteToken.toLowerCase() !== weth.toLowerCase()
  ) {
    throw new Error("Selected curve does not use catalog WETH.");
  }
  const amount = parseUnits(
    byId<HTMLInputElement>("tradeAmount").value.trim(),
    18,
  );
  if (amount <= 0n) throw new Error("Enter a positive WETH amount first.");
  const data = encodeFunctionData({
    abi: wethAbi,
    functionName: "deposit",
  });
  await makePlan({
    kind: "wrap",
    title: "Wrap ETH to WETH",
    to: weth,
    data,
    value: amount,
    summary: [
      ["From", account],
      ["Wrap amount", formatNative(amount)],
      ["Receive", formatAmount(amount, 18, "WETH")],
      ["WETH contract", weth],
    ],
    warnings: ["Native ETH is still needed separately for gas."],
  });
  setNotice("Wrap preview built. Review before confirming.");
}

async function previewMigrate(): Promise<void> {
  const account = requireWallet();
  const selected = state.selected;
  if (!selected) throw new Error("Select a curve first.");
  if (selected.state.status !== 2 || selected.progress.migrated) {
    throw new Error("Curve is not ReadyToMigrate.");
  }
  const block = await finalizedBlock();
  const client = new AmmoraV4LaunchCurveClient(publicClient, selected.curve, {
    launchFactory: launch.factory,
    feePolicy: launch.feePolicy,
  });
  const migration = await client.planMigrateAtBlock(block);
  await makePlan({
    kind: "migrate",
    title: `Migrate ${selected.baseSymbol} to destination pool`,
    to: migration.transaction.to,
    data: migration.transaction.data,
    value: migration.transaction.value ?? 0n,
    summary: [
      ["Caller", account],
      ["Curve", selected.curve],
      ["Token", selected.token],
      ["Status", statusLabel(selected.state.status)],
      [
        "Quote reserve / target",
        `${formatAmount(selected.state.quoteReserve, selected.quoteDecimals, selected.quoteSymbol)} / ${formatAmount(selected.state.migrationQuoteThreshold, selected.quoteDecimals, selected.quoteSymbol)}`,
      ],
      [
        "Base reserve / threshold",
        `${formatAmount(selected.state.baseReserve, selected.baseDecimals, selected.baseSymbol)} / ${formatAmount(selected.state.migrationBaseThreshold, selected.baseDecimals, selected.baseSymbol)}`,
      ],
      [
        "Migration mode",
        selected.config.config.migrationMode ===
        AmmoraV4MigrationMode.Compounding
          ? "Compounding"
          : "Concentrated",
      ],
      [
        "Post-graduation fee",
        formatPercentFromBps(selected.config.config.postMigrationFeeBps),
      ],
      [
        "Protocol liquidity migration fee",
        state.feePolicy
          ? formatPercentFromBps(
              state.feePolicy.protocolLiquidityMigrationFeeBps,
            )
          : "Unknown",
      ],
      ["Plan block", migration.asOfBlock.toString()],
    ],
    warnings: [
      "Migration is permissionless and separate from the final buy.",
      "Verify canonicalPool from the confirmed receipt before treating graduated trading as live.",
    ],
    context: { curve: selected.curve },
  });
  setNotice("Migration preview built. Review before confirming.");
}

function setTransactionStatus(message: string, hash?: Hex): void {
  const element = byId("transactionStatus");
  element.replaceChildren();
  const span = document.createElement("span");
  span.textContent = message;
  element.append(span);
  if (hash) {
    const link = document.createElement("a");
    link.href = explorerTx(hash);
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = ` View ${shortAddress(hash)} on explorer`;
    element.append(link);
  }
}


function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isReceiptNotFound(error: unknown): boolean {
  const message = errorMessage(error).toLowerCase();
  return (
    message.includes("requested resource not found") ||
    message.includes("transaction receipt") && message.includes("not found") ||
    message.includes("receipt not found")
  );
}

async function waitForReceiptWithRetry(
  hash: Hex,
): Promise<
  Awaited<ReturnType<typeof publicClient.waitForTransactionReceipt>>
> {
  const deadline = Date.now() + 180_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      return await publicClient.waitForTransactionReceipt({
        hash,
        confirmations: 1,
        timeout: 30_000,
        pollingInterval: 2_000,
      });
    } catch (error) {
      lastError = error;
      if (!isReceiptNotFound(error) && !/timeout|timed out/i.test(errorMessage(error))) {
        throw error;
      }
    }
    try {
      return await publicClient.getTransactionReceipt({ hash });
    } catch (error) {
      lastError = error;
      if (!isReceiptNotFound(error)) throw error;
    }
    await sleep(3_000);
  }
  throw new Error(
    `Receipt wait timed out; outcome is unknown. Last RPC response: ${errorMessage(lastError)}`,
  );
}

async function readAllowanceWithRetry(
  token: Address,
  account: Address,
  spender: Address,
  amount: bigint,
  receiptBlock: bigint,
): Promise<bigint> {
  let allowance = 0n;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    allowance = await publicClient.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "allowance",
      args: [account, spender],
      blockNumber: attempt === 0 ? receiptBlock : undefined,
    });
    if (allowance >= amount) return allowance;
    await sleep(2_000);
  }
  return allowance;
}

async function handleReceipt(
  plan: TxPlan,
  receipt: Awaited<
    ReturnType<typeof publicClient.waitForTransactionReceipt>
  >,
): Promise<string> {
  switch (plan.kind) {
    case "register-config": {
      const parsed = parseAmmoraV4ConfigCreatedReceipt(
        receipt,
        launch.configRegistry,
      );
      await loadConfig(parsed.configId, receipt.blockNumber);
      return `Config #${parsed.configId.toString()} registered. Hash ${parsed.configHash}.`;
    }
    case "register-and-create": {
      const configReceipt = parseAmmoraV4ConfigCreatedReceipt(
        receipt,
        launch.configRegistry,
      );
      const launchReceipt = parseAmmoraV4LaunchCreatedReceipt(
        receipt,
        launch.factory,
      );
      await loadConfig(configReceipt.configId, receipt.blockNumber);
      await selectCurve(launchReceipt.curve, receipt.blockNumber);
      return `Config #${configReceipt.configId.toString()} registered and token created. Token ${launchReceipt.token}; curve ${launchReceipt.curve}.`;
    }
    case "create-token": {
      const parsed = parseAmmoraV4LaunchCreatedReceipt(receipt, launch.factory);
      await selectCurve(parsed.curve, receipt.blockNumber);
      return `Token created under Config #${parsed.configId.toString()}. Token ${parsed.token}; curve ${parsed.curve}.`;
    }
    case "approval": {
      const token = plan.context.token as Address;
      const spender = plan.context.spender as Address;
      const amount = plan.context.amount as bigint;
      const allowance = await readAllowanceWithRetry(
        token,
        plan.account,
        spender,
        amount,
        receipt.blockNumber,
      );
      if (allowance < amount) {
        return "Exact approval transaction confirmed, but the RPC allowance read is still catching up. Wait a few seconds, refresh the page, then re-quote; do not approve again unless the refreshed allowance is still below the exact amount.";
      }
      await refreshBalances(receipt.blockNumber);
      return "Exact approval confirmed. Re-quote and confirm a fresh swap preview; the swap has not been sent.";
    }
    case "wrap": {
      await refreshBalances(receipt.blockNumber);
      return "Wrap confirmed. Re-quote the buy before confirming a swap preview.";
    }
    case "swap": {
      const parsed = parseAmmoraV4SwapReceipt(
        receipt,
        plan.context.curve as Address,
        {
          trader: plan.account,
          recipient: plan.context.recipient as Address,
          baseForQuote: plan.context.baseForQuote as boolean,
          requestedAmountIn: plan.context.requestedAmountIn as bigint,
          minimumAmountOut: plan.context.minimumAmountOut as bigint,
        },
      );
      await selectCurve(plan.context.curve as Address, receipt.blockNumber);
      return `Swap confirmed. Consumed ${parsed.consumedAmountIn.toString()} raw input; received ${parsed.amountOut.toString()} raw output; fee ${parsed.fee.toString()} raw fee units; leftover ${parsed.amountLeft.toString()}.`;
    }
    case "migrate": {
      const parsed = parseAmmoraV4MigratedReceipt(
        receipt,
        plan.context.curve as Address,
      );
      await selectCurve(plan.context.curve as Address, receipt.blockNumber);
      return `Migration confirmed. Canonical pool ${parsed.canonicalPool}; base ${parsed.baseAmount.toString()} raw; quote ${parsed.quoteAmount.toString()} raw; liquidity ${parsed.liquidity.toString()}.`;
    }
  }
}

async function sendPlan(): Promise<void> {
  const plan = state.plan;
  if (!plan) throw new Error("No preview to send.");
  if (!byId<HTMLInputElement>("confirmPlan").checked) {
    throw new Error("Explicit confirmation checkbox is required.");
  }
  if (isPlanExpired(plan.expiresAt, Date.now())) {
    invalidatePlan("Preview expired; rebuild it before signing.");
    throw new Error("Preview expired; rebuild it before signing.");
  }
  if (plan.blockedReason) throw new Error(plan.blockedReason);
  const account = requireWallet();
  if (account.toLowerCase() !== plan.account.toLowerCase()) {
    invalidatePlan("Wallet account changed; rebuild the preview.");
    throw new Error("Wallet account changed; rebuild the preview.");
  }
  const provider = window.ethereum;
  if (!provider) throw new Error("Injected wallet disappeared.");
  const walletClient = createWalletClient({
    chain,
    transport: custom(provider),
  });
  state.sending = true;
  renderPlan();
  let hash: Hex | undefined;
  try {
    hash = await walletClient.sendTransaction({
      account,
      chain,
      to: plan.to,
      data: plan.data,
      value: plan.value,
      gas: plan.gasLimit,
      maxFeePerGas: plan.maxFeePerGas,
      maxPriorityFeePerGas: plan.maxPriorityFeePerGas,
    });
    setTransactionStatus("Transaction submitted; waiting for receipt. Do not resubmit.", hash);
    const receipt = await waitForReceiptWithRetry(hash);
    if (receipt.status !== "success") {
      state.plan = null;
      renderPlan();
      throw new Error(`Transaction reverted in block ${receipt.blockNumber.toString()}.`);
    }
    // The transaction is final at this point. Clear the preview before any
    // post-receipt refresh so an RPC/indexer lag can never leave the same
    // transaction confirmable again.
    state.plan = null;
    renderPlan();
    try {
      const message = await handleReceipt(plan, receipt);
      setTransactionStatus(message, hash);
      setNotice(message);
    } catch (refreshError) {
      const message =
        `Transaction confirmed in block ${receipt.blockNumber.toString()}, ` +
        `but the page refresh is still catching up (${errorMessage(refreshError)}). ` +
        "Do not resubmit; wait a few seconds and refresh the page.";
      setTransactionStatus(message, hash);
      setNotice(message, "warning");
    }
    void refreshLaunches().catch(() => undefined);
  } catch (error) {
    const message = errorMessage(error);
    if (hash && /timeout|timed out|outcome is unknown/i.test(message)) {
      state.plan = null;
      renderPlan();
      setTransactionStatus(
        "Receipt wait timed out; outcome is unknown. Check the explorer and do not resubmit until the original transaction is resolved.",
        hash,
      );
      setNotice(
        "Transaction outcome is unknown after the receipt timeout. Do not resubmit until it is resolved on-chain.",
        "warning",
      );
      return;
    }
    setTransactionStatus(
      hash
        ? `Transaction failed or receipt verification failed: ${message}`
        : `Wallet did not submit the transaction: ${message}`,
      hash,
    );
    throw error;
  } finally {
    state.sending = false;
    renderPlan();
  }
}

function guard(action: () => Promise<void>): void {
  void action().catch((error: unknown) => {
    setNotice(errorMessage(error), "error");
  });
}

function bindEvents(): void {
  byId("walletButton").addEventListener("click", () => guard(connectWallet));
  byId("registerConfigButton").addEventListener("click", () =>
    guard(previewRegisterConfig),
  );
  byId("loadConfigButton").addEventListener("click", () =>
    guard(async () => {
      const value = byId<HTMLInputElement>("configIdInput").value.trim();
      if (!/^\d+$/.test(value)) throw new Error("Enter a numeric Config ID.");
      const snapshot = await loadConfig(BigInt(value));
      setNotice(
        `Config #${snapshot.configId.toString()} loaded and verified enabled with catalog WETH.`,
      );
    }),
  );
  byId<HTMLSelectElement>("creatorShare").addEventListener("change", () => {
    invalidatePlan("Creator share changed; build a fresh preview.");
    renderFeeSplit();
  });
  byId("createForm").addEventListener("submit", (event) => {
    event.preventDefault();
    guard(previewCreateToken);
  });
  byId("refreshMarketButton").addEventListener("click", () =>
    guard(refreshLaunches),
  );
  byId("lookupCurveButton").addEventListener("click", () => guard(lookupCurve));
  byId<HTMLInputElement>("hatchOnly").addEventListener("change", renderLaunches);
  byId("buyTab").addEventListener("click", () => {
    state.side = "buy";
    invalidatePlan("Trade side changed; build a fresh preview.");
    updateTradeLabels();
  });
  byId("sellTab").addEventListener("click", () => {
    state.side = "sell";
    invalidatePlan("Trade side changed; build a fresh preview.");
    updateTradeLabels();
  });
  byId("tradeForm").addEventListener("submit", (event) => {
    event.preventDefault();
    guard(previewTrade);
  });
  byId("wrapButton").addEventListener("click", () => guard(previewWrap));
  byId("migrateButton").addEventListener("click", () => guard(previewMigrate));
  byId<HTMLInputElement>("confirmPlan").addEventListener("change", (event) => {
    const checked = (event.target as HTMLInputElement).checked;
    byId<HTMLButtonElement>("sendPlanButton").disabled =
      !checked || !state.plan || Boolean(state.plan.blockedReason) || state.sending;
  });
  byId("sendPlanButton").addEventListener("click", () => guard(sendPlan));
  byId("discardPlanButton").addEventListener("click", () => {
    state.plan = null;
    renderPlan();
    setTransactionStatus("Preview discarded. Nothing was sent.");
  });

  for (const element of document.querySelectorAll(
    "input, select, textarea",
  )) {
    if ((element as HTMLElement).id === "confirmPlan") continue;
    element.addEventListener("input", () => {
      if (state.plan) {
        invalidatePlan("Inputs changed; the previous preview was discarded.");
      }
    });
  }
}

async function init(): Promise<void> {
  bindEvents();
  bindWalletEvents();
  renderFeePresets();
  updateTradeLabels();
  try {
    await verifyDeployment();
    await checkFeeSupport();
    const configuredId =
      import.meta.env.VITE_HATCH_CONFIG_ID ||
      localStorage.getItem("hatch-config-id") ||
      "";
    if (/^\d+$/.test(configuredId)) {
      try {
        await loadConfig(BigInt(configuredId));
      } catch (error) {
        setNotice(
          `Configured Config #${configuredId} could not be loaded: ${errorMessage(error)}`,
          "warning",
        );
      }
    }
    await refreshLaunches();
    const savedCurve = localStorage.getItem("hatch-selected-curve");
    if (savedCurve && isAddress(savedCurve)) {
      try {
        await selectCurve(savedCurve);
      } catch {
        localStorage.removeItem("hatch-selected-curve");
      }
    }
    if (state.selectedFeeBps !== null) {
      setNotice(
        "Deployment verified. Preferred 1.5% gross curve fee is supported by SDK validation and live simulation; review the split before registering a Config.",
      );
    } else {
      setNotice(
        "Deployment verified, but preferred 1.5% was not confirmed supported. Choose a supported preset; no fee was substituted.",
        "warning",
      );
    }
  } catch (error) {
    byId("deploymentDot").className = "dot dot-error";
    setText("deploymentStatus", "Deployment check failed");
    setNotice(
      `Deployment verification failed; transactions are blocked. ${errorMessage(error)}`,
      "error",
    );
  }
}

void init();
