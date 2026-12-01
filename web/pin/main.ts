// Hash-pinning page: asks YOUR wallet to sign one CIS-8004 setAgentURI transaction.
// Nothing is sent until the "Check" step has passed and you approve it in the wallet.
import {
  AccountTransactionType,
  CcdAmount,
  ConcordiumGRPCClient,
  ContractAddress,
  ContractName,
  Energy,
  EntrypointName,
  ReceiveName,
  serializeUpdateContractParameters,
} from "@concordium/web-sdk";
import {
  CONCORDIUM_WALLET_CONNECT_PROJECT_ID,
  TESTNET,
  WalletConnectConnector,
  moduleSchema,
  type WalletConnection,
  type WalletConnectionDelegate,
} from "@concordium/wallet-connectors";
import { GrpcWebFetchTransport } from "@protobuf-ts/grpcweb-transport";
import { Buffer } from "buffer/";
import { EXPECTED, bytesToHex, checkBuilderResponse, checkUri, isHash, type BuilderResponse } from "./logic";

const REGISTRY = "https://agent-registry-mcp.concordium.com";
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const logEl = $<HTMLPreElement>("log");
const log = (m: string) => {
  logEl.textContent += `${new Date().toISOString().slice(11, 19)}  ${m}\n`;
  logEl.scrollTop = logEl.scrollHeight;
};
const fail = (e: unknown) => log(`ERROR: ${e instanceof Error ? e.message : String(e)}`);

const q = new URLSearchParams(location.search);
$<HTMLInputElement>("badge").value = q.get("badge") ?? "JyP9Yd9Jkhnn6E9k34XEF"; // agent A (token 1531)
$<HTMLInputElement>("hash").value = q.get("hash") ?? "";
$<HTMLInputElement>("uri").value = q.get("uri") ?? "";

let connection: WalletConnection | undefined;
let account: string | undefined;
let verified: { key: string; resp: BuilderResponse; schema: ReturnType<typeof moduleSchema>; parameters: unknown } | undefined;

const delegate: WalletConnectionDelegate = {
  onChainChanged: (_c, g) => log(`wallet chain changed: ${g}`),
  onAccountChanged: (_c, a) => { account = a; log(`wallet account: ${a}`); },
  onConnected: (c, a) => { connection = c; account = a; log(`connected: ${a}`); },
  onDisconnected: () => { connection = undefined; account = undefined; log("disconnected"); },
};

let connector: Promise<WalletConnectConnector> | undefined;
const getConnector = () =>
  (connector ??= WalletConnectConnector.create(
    {
      projectId: CONCORDIUM_WALLET_CONNECT_PROJECT_ID,
      metadata: { name: "Ordra pin tool", description: "Pins an agent card hash on the Concordium testnet", url: location.origin, icons: [] },
    },
    delegate,
    TESTNET,
  ));

$("connect").addEventListener("click", async () => {
  try {
    log("opening wallet connection (pick your wallet in the popup)…");
    const c = await (await getConnector()).connect();
    if (!c) return log("connection cancelled");
    connection = c;
    account = c.getConnectedAccount();
    log(`connected as ${account}`);
  } catch (e) { fail(e); }
});

function inputs() {
  const badge = $<HTMLInputElement>("badge").value.trim();
  const hashHex = $<HTMLInputElement>("hash").value.trim().toLowerCase();
  const uriRaw = $<HTMLInputElement>("uri").value.trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{10,}$/.test(badge)) throw new Error("badge must be the base58 token address");
  if (!isHash(hashHex)) throw new Error("hash must be 64 hex characters (sha256 of the card bytes)");
  return { badge, hashHex, uri: uriRaw ? checkUri(uriRaw) : undefined };
}

$("check").addEventListener("click", async () => {
  try {
    verified = undefined;
    if (!account) throw new Error("connect the wallet first");
    const { badge, hashHex, uri } = inputs();

    log("1/4 asking the registry to build the setAgentURI payload…");
    const url = new URL(`${REGISTRY}/v1/build-set-agent-uri/${badge}`);
    url.searchParams.set("network", "testnet");
    url.searchParams.set("metadata_hash_hex", hashHex);
    url.searchParams.set("sender", account);
    if (uri) url.searchParams.set("agent_uri", uri);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`registry answered HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const resp = (await res.json()) as BuilderResponse;

    log("2/4 checking the payload is exactly what you asked for…");
    const parsed = checkBuilderResponse(resp, { sender: account, hashHex, uri });
    log(`   token id ${parsed.tokenId}, hash ${parsed.hashHex}, URI ${parsed.uri ?? "(unchanged)"}`);

    log("3/4 reading the contract schema from the chain…");
    const client = new ConcordiumGRPCClient(new GrpcWebFetchTransport(TESTNET.grpcOpts!));
    const info = await client.getInstanceInfo(ContractAddress.create(EXPECTED.index, EXPECTED.subindex));
    const raw = await client.getEmbeddedSchema(info.sourceModule);
    if (!raw) throw new Error("the contract module has no embedded schema");
    const schemaBytes = Buffer.from(new Uint8Array(raw.buffer));
    const schemaVersion = raw.type === "unversioned" ? raw.version : undefined; // "versioned": the bytes carry it

    log("4/4 serialising the parameters locally and comparing with the registry…");
    const local = serializeUpdateContractParameters(
      ContractName.fromString(EXPECTED.contractName),
      EntrypointName.fromString(EXPECTED.entrypoint),
      resp.parameter_json,
      Uint8Array.from(schemaBytes).buffer,
      schemaVersion,
    );
    const localHex = bytesToHex(new Uint8Array(local.buffer));
    if (localHex !== resp.parameter_hex) throw new Error(`MISMATCH\n  registry: ${resp.parameter_hex}\n  local:    ${localHex}`);

    verified = { key: `${badge}|${hashHex}|${uri ?? ""}|${account}`, resp, schema: moduleSchema(schemaBytes, schemaVersion), parameters: resp.parameter_json };
    log("CHECK PASSED. Registry payload and on-chain schema agree byte for byte. Nothing has been sent.");
  } catch (e) { fail(e); }
});

$("send").addEventListener("click", async () => {
  try {
    if (!connection || !account) throw new Error("connect the wallet first");
    const { badge, hashHex, uri } = inputs();
    if (!verified || verified.key !== `${badge}|${hashHex}|${uri ?? ""}|${account}`) throw new Error("run Check first (inputs changed since the last check)");
    log("sending to your wallet — review it there and approve or reject…");
    const energy = Math.max(60_000, verified.resp.suggested_energy * 2); // a cap: unused energy is not charged
    const hash = await connection.signAndSendTransaction(
      account,
      AccountTransactionType.Update,
      {
        amount: CcdAmount.zero(),
        address: ContractAddress.create(EXPECTED.index, EXPECTED.subindex),
        receiveName: ReceiveName.fromString(EXPECTED.receiveName),
        maxContractExecutionEnergy: Energy.create(energy),
      },
      { parameters: verified.parameters as never, schema: verified.schema },
    );
    log(`SUBMITTED. Transaction hash: ${hash}\nhttps://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=${hash}`);
  } catch (e) { fail(e); }
});

log("ready. 1) Connect  2) Check  3) Send. Nothing is signed until you approve in your wallet.");
