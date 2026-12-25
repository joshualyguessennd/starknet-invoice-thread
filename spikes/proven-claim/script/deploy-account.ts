import {
  Account,
  type DeployAccountSignerDetails,
  RpcProvider,
  type Signature,
  Signer,
  ec,
  hash,
  num,
  stark,
  uint256,
} from "starknet";

process.loadEnvFile(new URL("../.env", import.meta.url));

// Braavos computes addresses from this base class, salted with the Stark public key; its
// constructor checks the deploy params carried in the signature, then replaces itself with
// the implementation (myBraavos/braavos-account-cairo, src/presets/braavos_base_account.cairo).
const BRAAVOS_BASE_CLASS_HASH = "0x03d16c7a9a60b0593bd202f660a28c5d76e0403601d9ccc7e4fa253b6a70c201";
// braavos_account::presets::braavos_account::BraavosAccount, declared on Sepolia.
const BRAAVOS_ACCOUNT_CLASS_HASH = "0x00816dd0297efc55dc1e7559020a3a825e81ef734b558f03c83325d4da7e6253";
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";

const nodeUrl = process.env.RPC_URL;
const privateKey = process.env.ACCOUNT_PRIVATE_KEY;
if (!nodeUrl || !privateKey) throw new Error("RPC_URL and ACCOUNT_PRIVATE_KEY must be set in spikes/proven-claim/.env");

const provider = new RpcProvider({ nodeUrl });
const publicKey = num.toHex(ec.starkCurve.getStarkKey(privateKey));
const address = hash.calculateContractAddressFromHash(publicKey, BRAAVOS_BASE_CLASS_HASH, [publicKey], 0);
if (process.env.ACCOUNT_ADDRESS && BigInt(process.env.ACCOUNT_ADDRESS) !== BigInt(address)) {
  throw new Error(`ACCOUNT_ADDRESS in .env is not the Braavos address of this key (${address})`);
}

// The deploy signature: [r, s] over the transaction hash, then AdditionalDeploymentParams
// (account/interface.cairo) without its own signature field, then [r, s] over their poseidon hash.
class BraavosDeploySigner extends Signer {
  override async signDeployAccountTransaction(details: DeployAccountSignerDetails): Promise<Signature> {
    const [txR, txS] = stark.formatSignature(await super.signDeployAccountTransaction(details));
    const deploymentParams = [
      BRAAVOS_ACCOUNT_CLASS_HASH,
      "0x0", // signer_type: Empty, no hardware or webauthn signer
      "0x0", "0x0", "0x0", "0x0", // secp256r1_signer: pub_x, pub_y as u256 (low, high)
      "0x0", // multisig_threshold
      "0x0", // withdrawal_limit_low
      "0x0", // fee_rate
      "0x0", // stark_fee_rate
      num.toHex(details.chainId),
    ];
    const paramsSignature = ec.starkCurve.sign(num.toHex(hash.computePoseidonHashOnElements(deploymentParams)), privateKey!);
    return [txR, txS, ...deploymentParams, num.toHex(paramsSignature.r), num.toHex(paramsSignature.s)];
  }
}

const deployedClassHash = await provider.getClassHashAt(address).catch(() => undefined);
const [low, high] = await provider.callContract({ contractAddress: STRK, entrypoint: "balance_of", calldata: [address] });
console.log({ address, strk: Number(uint256.uint256ToBN({ low, high })) / 1e18, deployedClassHash });
if (deployedClassHash !== undefined) process.exit(0);

const account = new Account({ provider, address, signer: new BraavosDeploySigner(privateKey) });
const deployPayload = { classHash: BRAAVOS_BASE_CLASS_HASH, constructorCalldata: [publicKey], addressSalt: publicKey, contractAddress: address };
// The Braavos constructor reads the deploy params from the signature, so the estimate must be signed.
const estimate = await account.estimateAccountDeployFee(deployPayload, { skipValidate: false });
console.log({ estimatedFeeStrk: Number(estimate.overall_fee) / 1e18 });

if (!process.argv.includes("--deploy")) {
  console.log("Estimate only. Run with --deploy to send the transaction.");
  process.exit(0);
}
// Passing the bounds stops deployAccount from re-estimating with an unsigned (SKIP_VALIDATE) simulation.
const { transaction_hash } = await account.deployAccount(deployPayload, { resourceBounds: estimate.resourceBounds });
const receipt = await provider.waitForTransaction(transaction_hash);
if (!receipt.isSuccess()) {
  throw new Error(`deploy ${transaction_hash} failed: ${receipt.isReverted() ? receipt.value.revert_reason : "not accepted"}`);
}
console.log({ deployed: true, transaction_hash, classHash: await provider.getClassHashAt(address) });
