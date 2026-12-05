import { Contract, type Abi, type AccountInterface, type ProviderInterface } from "starknet";

/** A device key as stored in the KeyRegistry contract. */
export type DeviceKey = {
  deviceId: string;
  encPubkey: string;
  pqKeyHash: string;
  addedAt: number;
  revoked: boolean;
  revokedAt: number;
};

type RawDeviceKey = {
  device_id: bigint;
  enc_pubkey: bigint;
  pq_key_hash: bigint;
  added_at: bigint;
  revoked: boolean;
  revoked_at: bigint;
};

const hex = (value: bigint) => `0x${value.toString(16)}`;

function toDeviceKey(raw: RawDeviceKey): DeviceKey {
  return {
    deviceId: hex(raw.device_id),
    encPubkey: hex(raw.enc_pubkey),
    pqKeyHash: hex(raw.pq_key_hash),
    addedAt: Number(raw.added_at),
    revoked: raw.revoked,
    revokedAt: Number(raw.revoked_at),
  };
}

/** The KeyRegistry contract on a Starknet network. */
export class StarknetKeyRegistry {
  private readonly contract: Contract;

  constructor(
    private readonly provider: ProviderInterface,
    readonly address: string,
    abi: Abi,
  ) {
    this.contract = new Contract({ abi, address, providerOrAccount: provider });
  }

  /** The devices a sender should encrypt to. */
  async getActiveDevices(account: string): Promise<DeviceKey[]> {
    const result = (await this.contract.call("get_active_devices", [account])) as RawDeviceKey[];
    return result.map(toDeviceKey);
  }

  async getVersion(account: string): Promise<number> {
    return Number(await this.contract.call("get_version", [account]));
  }

  /** Authorises a device for `account`. Waits for the transaction to succeed. */
  async registerDevice(
    account: AccountInterface,
    device: { deviceId: string; encPubkey: string; pqKeyHash?: string },
  ): Promise<string> {
    return this.send(
      account,
      "register_device",
      [device.deviceId, device.encPubkey, device.pqKeyHash ?? "0x0"],
    );
  }

  async revokeDevice(account: AccountInterface, deviceId: string): Promise<string> {
    return this.send(account, "revoke_device", [deviceId]);
  }

  private async send(account: AccountInterface, method: string, args: string[]): Promise<string> {
    const { transaction_hash } = await account.execute(this.contract.populate(method, args));
    const receipt = await this.provider.waitForTransaction(transaction_hash);
    if (!receipt.isSuccess()) {
      throw new Error(`${method} transaction ${transaction_hash} did not succeed`);
    }
    return transaction_hash;
  }
}
