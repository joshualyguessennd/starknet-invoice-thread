import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { json, type Abi, type CairoAssembly, type CompiledSierra } from "starknet";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Where `scarb build` writes our compiled contracts. */
const TARGET_DIR = resolve(REPO_ROOT, "target/dev");

export type ContractName = "IncomeAttestor" | "InvoiceAnchor" | "KeyRegistry";

export type Artifact = { sierra: CompiledSierra; casm: CairoAssembly; abi: Abi };

/** Loads a contract compiled by Scarb: `<package>_<name>` in `targetDir`. */
export function loadArtifactFrom(
  targetDir: string,
  packageName: string,
  name: string,
  buildHint: string,
): Artifact {
  const read = (suffix: string): unknown => {
    const file = resolve(REPO_ROOT, targetDir, `${packageName}_${name}.${suffix}.json`);
    try {
      return json.parse(readFileSync(file, "utf8"));
    } catch (cause) {
      throw new Error(`cannot read ${file}; run \`${buildHint}\` first`, { cause });
    }
  };
  const sierra = read("contract_class") as CompiledSierra;
  const casm = read("compiled_contract_class") as CairoAssembly;
  return { sierra, casm, abi: sierra.abi };
}

/** Loads one of our own compiled contracts. */
export function loadArtifact(name: ContractName): Artifact {
  return loadArtifactFrom(TARGET_DIR, "invoice_thread", name, "scarb build");
}
