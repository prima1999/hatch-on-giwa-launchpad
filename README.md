# Hatch on giwa

Public testnet app: https://prima1999.github.io/hatch-on-giwa-launchpad/

Registered Hatch Config: **#310**, owner/Partner
`0xB17b9828A90294197c7cC959807FDD3e6EBc3707`, gross curve fee 1.5%.

First token: **Hatch on Giwa (HATCH)**,
token `0xF053e316f75D51C308413311D053C5101c223c95`,
curve `0x00332357a4C8F31f39fd7d37636355b7a60ED23d`.

A GIWA Sepolia token launchpad built with the exact Ammora TypeScript SDK
version requested:

```bash
npm install --save-exact @ammora-protocol/sdk@0.4.4
```

Project preferences:

```json
{"name":"Hatch on giwa","preferredOwnerFeePercent":1.5}
```

The app uses the pinned SDK deployment catalog
(`giwaSepoliaAutoRouteDeployment`) rather than a copied partial address list.
It implements:

- injected-wallet connection and GIWA Sepolia chain switching/adding;
- deployment, fee-policy, WETH, and core-binding verification;
- supported fee-preset checks by SDK validation plus live `eth_call`
  simulation;
- operator Config registration;
- token creation under an existing Config, or register + create in one
  transaction;
- recent-launch discovery from the pinned factory’s `LaunchCreated` logs;
- token/curve lookup;
- bonding-curve buy and sell quotes;
- exact-amount ERC-20 approval previews;
- ETH → WETH wrap previews;
- graduation progress, ReadyToMigrate state, canonical pool, and migration
  previews;
- receipt parsing and on-chain state refresh after confirmed transactions.

Every transaction stays in preview until the user reviews the exact plan,
checks the explicit confirmation box, clicks confirm, and then signs in their
own wallet. Changing inputs, account, or chain discards the preview. Previews
expire after three minutes.

## Important fee semantics

The preferred **1.5%** is treated as the gross Ammora V4 curve trading fee
(`cliffFeeBps = 150`), not as guaranteed operator-net revenue.

At the verified fee policy:

- protocol receives 20% of the gross fee;
- the remaining 80% is split between Creator and Partner/operator according to
  `creatorShareOfNonProtocolBps`;
- with the default 30% Creator / 70% Partner split of the non-protocol share,
  a 1.5% gross fee becomes approximately:
  - 0.300% of trade to protocol;
  - 0.360% of trade to Creator;
  - 0.840% of trade to Partner/operator;
  - 1.200% of trade combined if the operator is also Creator,
    before referral effects and rounding.

The UI displays this split before Config registration and before every trade.
Candidate presets are 0.85%, 1%, 1.25%, 1.5%, 2%, and 2.5%. A preset is only
offered after `buildPortableAmmoraV4Config` validation and a live simulation of
register-config-and-create against GIWA Sepolia succeed. If 1.5% is
unsupported in a future deployment/configuration, the app does not substitute
another fee: it shows the supported presets and requires the operator to
choose.

Other fees are shown separately:

- new Hatch Config pool-creation fee: **0 ETH**;
- post-graduation pool fee: **1%**;
- migration quote fee: **0%**;
- protocol liquidity migration fee: read live from the fee policy
  (20 bps in the verified deployment);
- native gas: estimated per preview with gas limit, fee cap, and maximum
  native cost.

## Fixed testnet launch economics

A new Hatch Config uses:

- 1,000,000,000 total supply;
- 6 token decimals;
- 800,000,000 tokens allocated to the bonding curve;
- 200,000,000 tokens reserved for migration;
- start FDV approximately 2.03125 WETH;
- graduation FDV approximately 32.5 WETH;
- graduation target of 6.5 WETH net quote reserves;
- compounding destination pool;
- LP distribution of 62.5% Partner permanently locked and 37.5% Creator
  permanently locked;
- connected operator wallet as Partner recipient and leftover receiver;
- operator-selected Creator share of the non-protocol fee.

These are testnet defaults for review, not a claim that they are suitable
production tokenomics. Config terms are immutable after registration; changed
terms require a new Config.

## Local setup

Requirements:

- Node.js 24 or newer;
- npm;
- an injected EVM wallet for signing testnet transactions.

Install exact dependencies from the lockfile:

```bash
npm ci --ignore-scripts
```

Verify the pinned deployment read-only:

```bash
npm run verify:deployment
```

Run tests and build:

```bash
npm test
npm run build
```

Start the local app:

```bash
npm run dev
```

Open:

```text
http://127.0.0.1:5173
```

Optional environment variables are documented in `.env.example`:

```bash
cp .env.example .env.local
```

- `VITE_GIWA_RPC_URL` overrides the catalog RPC.
- `VITE_HATCH_CONFIG_ID` loads an already-registered Hatch Config for public
  deployments. Without it, the operator can register a Config in the UI or
  paste an existing ID; the browser remembers the last loaded Config ID.

## Testnet walkthrough

1. **Connect wallet**
   - Click **Connect wallet**.
   - Approve the account request.
   - Switch/add GIWA Sepolia, chain ID `91342`, if prompted.
   - Confirm the deployment card says **Deployment verified**.

2. **Operator registers the Hatch Config**
   - Review supported fee presets. Preferred 1.5% is selected only if it
     passed validation and live simulation.
   - Choose the Creator share of the non-protocol fee.
   - Click **Preview Config registration**.
   - Review owner/Partner/leftover recipient, fee split, supply, curve
     allocation, migration reserve, graduation target, gas, and maximum native
     cost.
   - Check explicit confirmation, click confirm, and sign in the wallet.
   - Wait for the receipt. The app parses `ConfigCreatedV4`, saves the Config
     ID, reloads the Config snapshot, and displays its hash and terms.

   Alternative: skip separate registration and use register + create during
   token creation.

3. **Creator creates a token**
   - Load the Hatch Config ID if it is not already loaded.
   - Enter name, symbol, optional description/image, or a custom metadata URI.
   - Click **Quote fees & preview creation**.
   - Review Config ID/hash, Partner recipient, fee split, pool-creation fee,
     supply/decimals, graduation target, predicted token/curve, metadata URI,
     gas, and maximum native cost.
   - Explicitly confirm and sign.
   - The app parses the `LaunchCreated` receipt and opens the verified curve.
     Predicted addresses are not treated as final.

4. **Trader wraps test ETH if needed**
   - Bonding-curve buys use WETH, while gas uses native GIWA Sepolia ETH.
   - Enter the buy amount and click **Preview wrapping**.
   - Review and confirm the exact wrap transaction separately.

5. **Trader buys on the bonding curve**
   - Select a recent launch or paste a token/curve address.
   - Choose **Buy with WETH**, enter amount and slippage.
   - Click **Quote & build transaction preview**.
   - Review requested/consumed/refundable input, expected/minimum output,
     fill classification, total fee and protocol/Creator/Partner split,
     recipient, deadline, balance, allowance, exact approval amount, gas, and
     maximum native cost.
   - If allowance is insufficient, the first preview is approval only. Confirm
     and sign that exact approval, wait for its receipt, then re-quote and
     confirm a fresh swap preview.
   - Terminal-dust and partial ordinary fills are blocked. A
     graduation-boundary buy shows consumed and refundable amounts before
     confirmation.

6. **Trader sells**
   - Choose **Sell token**, enter the token amount and slippage.
   - Quote and review the same fee/approval/minimum-output details.
   - Partial sells are blocked rather than silently reduced.
   - Confirm the exact approval first if required, then re-quote and confirm
     the swap.

7. **Graduation**
   - Watch net WETH reserves versus the Config target, base reserve versus
     migration threshold, curve status, and canonical pool.
   - The final buy can move the curve to `ReadyToMigrate`; that alone does not
     create the destination pool.
   - When status is ReadyToMigrate, click **Preview migration**.
   - Review reserves, thresholds, migration mode, post-graduation fee,
     protocol liquidity migration fee, gas, and maximum native cost.
   - Explicitly confirm and sign the separate permissionless `migrate()`
     transaction.
   - The app parses the migration receipt and reloads curve state. Treat
     graduated trading as live only after `canonicalPool` is non-zero and
     verified from the receipt/state.

## Safety and limitations

- GIWA Sepolia testnet only. Do not use this configuration as a mainnet or
  real-fund safety claim.
- Ammora SDK 0.4.4 describes itself as beta testnet software. The public docs
  pages checked during development still referenced SDK 0.4.3 in places, so
  the installed 0.4.4 package types/runtime were treated as the API authority
  where they differed.
- No private key is requested, stored, or used by the app.
- Approvals are exact-amount only; the app never requests unlimited approval.
- A submitted transaction with an unknown receipt outcome is not automatically
  retried or resubmitted. Check the explorer and resolve the original hash
  first.
- Recent-launch discovery reads a bounded factory log window. It is a
  convenience view, not a complete indexer. Selected curve state and Config
  terms are re-read on-chain.
- Metadata images are stored in metadata only and are not rendered from
  arbitrary URLs.
- Graduated-pool trading is not implemented in this scope; the graduation view
  verifies migration and canonical pool identity.
- The SDK 0.4.4 curve client used here does not expose the
  `wouldLeaveTerminalDust` inspection field described in some docs. The app
  blocks terminal-dust and partial fills from quote classification, but a
  future SDK inspection API should be adopted when available.

## Verification performed during development

The development checks included:

- exact SDK installation: `@ammora-protocol/sdk@0.4.4`;
- pinned catalog chain/protocol checks;
- live core-binding and fee-policy verification at a finalized block;
- WETH symbol/decimals verification;
- fee-preset validation and register/create `eth_call` simulations;
- a live quote against a recent active curve;
- TypeScript build;
- unit tests for fee conversion, unsupported-fee handling, preview expiry,
  slippage bounds, and address display.

No wallet transaction was signed or sent during development.
