import { canonicalize } from './canonical.ts';
import { sha256Base64Url } from './encoding.ts';
import type { IntentPlan, NearAction } from './schemas.ts';

/**
 * planHash = base64url(sha256(canonicalJSON({ plan, actions })))   (ARCHITECTURE.md)
 * The object shape { "actions": [...], "plan": {...} } is fixed; Swift must match.
 */
export function planHashInput(plan: IntentPlan, actions: readonly NearAction[]): string {
  return canonicalize({ plan, actions });
}

export function planHash(plan: IntentPlan, actions: readonly NearAction[]): string {
  return sha256Base64Url(planHashInput(plan, actions));
}

/**
 * A plan the IntentPlan union does not cover (a peer payment is one) seals the
 * same way: the hash is over exactly { plan, actions }, so the page that signs
 * can recompute it from what it was handed.
 */
export function standalonePlanHash(plan: unknown, actions: readonly unknown[] = []): string {
  return sha256Base64Url(canonicalize({ plan, actions }));
}
