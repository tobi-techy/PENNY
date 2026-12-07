#!/usr/bin/env node
//
// The age verifier, as a process.
//
// Reads one JSON object on stdin:
//
//   { network, minAge, challenge, presentation }
//
// and writes one JSON line on stdout: the verifier's answer, `{ ok, ... }`. Exits 0
// when a proof verified and 1 for anything else, so a caller that reads only the
// exit code still fails closed.
//
// The commitment is never read from stdin. The presentation names an account DID,
// this process derives the account from it and reads that account's attribute
// commitments from the chain itself, so a caller cannot hand it a commitment map
// that would make some other credential pass. Those two chain reads are the only
// network this process does; when either fails, the answer is a refusal, not a
// guess.
//
// It runs here rather than in the engine because @concordium/web-sdk v12 does not
// import under Bun, and the engine is Bun.

import * as sdk from '@concordium/web-sdk';
import { MIN_AGE, verifyAgeProof } from './age-proof.mjs';
import { grpcEndpoint, NETWORK } from './shared.mjs';

const DID_RE = /^did:ccd:(testnet|mainnet):cred:([0-9a-f]{96})$/;

const CHAIN_TIMEOUT_MS = 20_000;

/**
 * The account's attribute commitments, read from the chain. Returns null when the
 * account or that credential is not on this network, which the verifier reports as
 * a refusal like any other.
 */
async function commitmentsFor(client, credId, account) {
  const info = await client.getAccountInfo(sdk.AccountAddress.fromBase58(account));
  const entries = Array.isArray(info.accountCredentials)
    ? info.accountCredentials
    : Object.values(info.accountCredentials ?? {});
  for (const entry of entries) {
    const contents = entry?.value?.contents ?? entry?.contents ?? entry?.value ?? {};
    const id = contents.credentialId;
    const hex = typeof id === 'string' ? id : id?.toString?.();
    if (hex !== credId) continue;
    const commitments = contents.commitments?.cmmAttributes;
    if (commitments && typeof commitments === 'object') return commitments;
  }
  return null;
}

/**
 * Verify one presentation. `client` is injectable so a test can answer both chain
 * reads without a node. `log` gets one line per refusal, with attribute keys only:
 * no attribute value reaches it, ever.
 */
export async function ageVerifyMain({ input, client, log = () => {}, now = new Date() }) {
  const network = input?.network ?? NETWORK;
  const minAge = input?.minAge ?? MIN_AGE;
  const { challenge, presentation } = input ?? {};

  if (network !== 'testnet' && network !== 'mainnet')
    return { ok: false, reason: 'unknown Concordium network' };
  if (!Number.isInteger(minAge) || minAge < 1 || minAge > 150)
    return { ok: false, reason: 'unknown age bound' };
  if (typeof challenge !== 'string' || !/^[0-9a-f]{64}$/.test(challenge))
    return { ok: false, reason: 'the challenge is not one this build asks for' };

  const claimed = presentation?.verifiableCredential?.[0]?.credentialSubject?.id;
  const m = typeof claimed === 'string' ? DID_RE.exec(claimed) : null;
  if (!m) return { ok: false, reason: 'the presentation names no Concordium account DID' };
  const [, didNetwork, credId] = m;
  if (didNetwork !== network) return { ok: false, reason: 'the proof did not verify' };

  const account = sdk.AccountAddress.toBase58(sdk.getAccountAddress(credId));
  const node = client ?? new sdk.ConcordiumGRPCWebClient(grpcEndpoint(network), CHAIN_TIMEOUT_MS);

  let globalContext;
  try {
    globalContext = await node.getCryptographicParameters();
  } catch {
    return { ok: false, reason: 'the chain could not be read, so nothing was verified' };
  }

  // An account the chain does not know, a credential no longer on it and a read that
  // fails all end the same way: no commitment, which is no proof accepted. The
  // verifier does not guess which of them it was.
  const commitment = await commitmentsFor(node, credId, account).catch(() => null);

  const result = await verifyAgeProof({
    sdk,
    presentation,
    globalContext,
    commitment,
    challenge,
    network,
    minAge,
    now,
  });

  if (!result.ok) log({ event: 'age.verify.refused', reason: result.reason, network, minAge });
  return result;
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);

  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    process.stdout.write(
      `${JSON.stringify({ ok: false, reason: 'the verifier got no request' })}\n`,
    );
    process.exitCode = 1;
    return;
  }

  let result;
  try {
    result = await ageVerifyMain({
      input,
      log: (line) => process.stderr.write(`${JSON.stringify(line)}\n`),
    });
  } catch (e) {
    // A crash is a refusal too, and its text stays out of the answer: an unexpected
    // error is no evidence about the holder.
    const error = String(e?.message ?? e).slice(0, 200);
    process.stderr.write(`${JSON.stringify({ event: 'age.verify.error', error })}\n`);
    result = { ok: false, reason: 'the proof did not verify' };
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) await main();
