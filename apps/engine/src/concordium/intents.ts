/**
 * The two trust answers Penny gives without the model: an on-chain badge check
 * and a price quote from a peer agent. Reading them from the text is a routing
 * decision the demo has to get right every time, so it lives here as pure
 * functions with tests instead of depending on the model picking a tool.
 */

/** The crew in `config/concordium-agents.json`, by slug. */
export const CREW_SLUGS = ['penny', 'guard', 'invest', 'mail'] as const;
export type CrewSlug = (typeof CREW_SLUGS)[number];

export type TrustAsk =
  | { kind: 'badge'; subject: string }
  /** `subject` is the crew member the question named, when it named one. */
  | { kind: 'quote'; subject?: string };

/** A registry badge id: 21 characters, mixed case, as the Concordium registry issues them. */
const BADGE_RE = /^[A-Za-z0-9]{21}$/;
/** A Concordium account: 50 base-58 characters. */
const ACCOUNT_RE = /^[1-9A-HJ-NP-Za-km-z]{48,56}$/;

/** A Concordium account address, as opposed to a registry badge id. */
export function isAccountAddress(s: string): boolean {
  return ACCOUNT_RE.test(s);
}

/** Words that mean the question is about the user's own money or mail, not a badge. */
const OWN_MONEY =
  /\b(balance|balances|email|emails|inbox|password|passcode|bill|bills|rent|invoice|invoices|statement|salary|paycheck|transactions?)\b|\bmy (mail|messages?|inbox)\b/;
/** On top of that, anything that makes "how much" a question about their own money. */
const OWN_PRICE =
  /\b(balance|balances|email|emails|inbox|password|passcode|bill|bills|rent|invoices?|statement|salary|paycheck|transactions?|owe|owed|debt|due|credit card)\b/;

/** Nouns that are only ever a badge question. */
const BADGE_NOUN = /\b(badge|badges|passport|agent card)\b/;
/** Words that name the trust topic and also come up in ordinary questions, so they
 * only route to a badge check when trust vocabulary or a crew name is present:
 * "is the registry up" and "what is concordium?" are not badge lookups. */
const TRUST_TOPIC = /\b(registry|on[-\s]?chain|concordium)\b/;
/** Vocabulary that only makes sense as a question about trust. */
const LEGIT =
  /\b(legit|legitimate|real|genuine|trustworthy|trusted|verified|scam|fake|reputation)\b/;
/** "verify guard" is a badge check; "check my mail" is not. */
const VERIFY = /\b(verify|validate|confirm)\b/;
const WHO = /\b(who'?s|who is|who runs|who owns|which agent)\b/;
const PRICE = /\b(quote|quotes|price|cost|costs|charge|charges|fee|x402)\b/;

/** The crew name a message opens with and then talks to: "guard, ..." */
function addressedTo(text: string): CrewSlug | null {
  const m = text.match(/^([a-z]+)\s*[,:]/);
  const slug = m?.[1];
  return CREW_SLUGS.find((s) => s === slug) ?? null;
}

function crewName(text: string): CrewSlug | null {
  const named = CREW_SLUGS.filter((slug) => new RegExp(`\\b${slug}\\b`).test(text));
  // "penny, what does guard charge?" is how a group thread addresses her: the
  // name in that opening position is who is being spoken to, not what the
  // question is about. Drop it and answer about whoever is left, so "guard,
  // what does penny charge?" asks about Penny's price instead of naming Guard's
  // account on the card.
  const about = named.filter((slug) => slug !== addressedTo(text));
  return about.find((slug) => slug !== 'penny') ?? about[0] ?? addressedTo(text);
}

/**
 * What the message is asking, or null when it is asking something else. A badge id
 * or account on its own is a question; a bare crew name is not.
 */
export function trustAsk(raw: string): TrustAsk | null {
  const text = raw
    .trim()
    .toLowerCase()
    .replace(/[!.?]+$/, '');
  if (!text) return null;

  // A badge id and an account address are both case sensitive, so read them off
  // the original text rather than the lowercased copy.
  const tokens = raw
    .trim()
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  const code = tokens.find((w) => BADGE_RE.test(w)) ?? tokens.find((w) => ACCOUNT_RE.test(w));
  if (code) return { kind: 'badge', subject: code };

  const named = crewName(text);

  if (BADGE_NOUN.test(text) && !OWN_MONEY.test(text)) {
    return { kind: 'badge', subject: named ?? 'penny' };
  }

  // A price question routes only when it is about another agent's service. "what
  // does the price of near do" belongs to the model, not to a payment card.
  const aboutService = named || /\b(agents?|services?|x402|endpoints?|api)\b/.test(text);
  if (aboutService && !OWN_PRICE.test(text) && (PRICE.test(text) || /\bhow much\b/.test(text))) {
    return { kind: 'quote', ...(named ? { subject: named } : {}) };
  }

  // What is left is an identity question, and it needs trust vocabulary on top of
  // whoever it is about. "penny, show my balance" and "check my mail" are ordinary
  // asks about the person's own things and belong to the model, not to a badge.
  const aboutAgent = Boolean(named) || /\bagents?\b/.test(text);
  const trustQuestion =
    LEGIT.test(text) || VERIFY.test(text) || WHO.test(text) || TRUST_TOPIC.test(text);
  if (aboutAgent && trustQuestion && !OWN_MONEY.test(text)) {
    return { kind: 'badge', subject: named ?? 'penny' };
  }
  return null;
}
