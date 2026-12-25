import { Account, WalletAccount, num, type AccountInterface, type ProviderInterface } from "starknet";

/** A wallet the user can connect: a browser extension, or one of devnet's test accounts. */
export type WalletOption = {
  key: string;
  name: string;
  kind: "browser" | "devnet";
  icon?: string;
  /** Known up front for devnet accounts only. */
  address?: string;
};

export type Connection = { key: string; name: string; account: AccountInterface };

export type DevnetAccount = { name: string; address: string; privateKey: string };

/** What a Starknet browser wallet injects into the page as `window.starknet_<id>`. */
type InjectedWallet = ConstructorParameters<typeof WalletAccount>[0]["walletProvider"];

function injectedWallets(): Map<string, InjectedWallet> {
  const found = new Map<string, InjectedWallet>();
  for (const key of Object.getOwnPropertyNames(window)) {
    if (!key.startsWith("starknet")) {
      continue;
    }
    const candidate = (window as unknown as Record<string, unknown>)[key] as
      | Partial<InjectedWallet>
      | undefined;
    if (
      candidate &&
      typeof candidate === "object" &&
      typeof candidate.id === "string" &&
      typeof candidate.name === "string" &&
      typeof candidate.request === "function"
    ) {
      found.set(candidate.id, candidate as InjectedWallet);
    }
  }
  return found;
}

export function listWallets(devnet: DevnetAccount[]): WalletOption[] {
  const browser = [...injectedWallets().values()].map((wallet): WalletOption => {
    const icon = typeof wallet.icon === "string" ? wallet.icon : wallet.icon?.dark;
    return {
      key: `browser:${wallet.id}`,
      name: wallet.name,
      kind: "browser",
      // Only inline images: a wallet's icon should not make the page fetch anything.
      ...(icon?.startsWith("data:image/") ? { icon } : {}),
    };
  });
  const test = devnet.map(
    (account, index): WalletOption => ({
      key: `devnet:${index}`,
      name: account.name,
      kind: "devnet",
      address: account.address,
    }),
  );
  return [...browser, ...test];
}

/**
 * Connects the chosen wallet. `silent` reconnects a wallet the user already approved for
 * this site without opening its window, and fails if it would have to ask.
 */
export async function connectWallet(
  key: string,
  opts: { provider: ProviderInterface; chainId: string; devnet: DevnetAccount[]; silent?: boolean },
): Promise<Connection> {
  const [kind, id = ""] = key.split(":");
  if (kind === "devnet") {
    const info = opts.devnet[Number(id)];
    if (!info) {
      throw new Error("unknown devnet account");
    }
    return {
      key,
      name: info.name,
      account: new Account({ provider: opts.provider, address: info.address, signer: info.privateKey }),
    };
  }

  const wallet = injectedWallets().get(id);
  if (!wallet) {
    throw new Error("That wallet is not available in this browser.");
  }
  const account = opts.silent
    ? await WalletAccount.connectSilent(opts.provider, wallet)
    : await WalletAccount.connect(opts.provider, wallet);
  if (!account.address || BigInt(account.address) === 0n) {
    throw new Error(`${wallet.name} did not share an account.`);
  }
  const chainId = await wallet.request({ type: "wallet_requestChainId" });
  if (BigInt(chainId) !== BigInt(opts.chainId)) {
    throw new Error(
      `${wallet.name} is on another network. Switch it to its devnet network (http://127.0.0.1:5051) and connect again.`,
    );
  }
  // Wallets pad addresses differently; use one spelling everywhere.
  account.address = num.toHex(BigInt(account.address));
  // The page holds state for one account, so start over when the wallet changes it.
  account.onAccountChange(() => location.reload());
  account.onNetworkChanged(() => location.reload());
  return { key, name: wallet.name, account };
}
