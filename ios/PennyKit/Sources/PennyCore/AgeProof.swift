import Foundation

// Mirrors the age block in packages/shared/src/schemas.ts and the two routes it
// answers, POST /v1/me/age/challenge and POST /v1/me/age/verify.
//
// The one thing this build asks a Concordium ID credential: is your date of birth
// before the bound the engine computed? The answer is a zero-knowledge range proof
// over `dob`, produced holder-side, so the engine learns "yes" or "no" and no
// attribute value at all. This file holds the wire, the two signed messages, and
// the seam a prover plugs into. It never holds a secret and never sees a birth
// date: the range goes in, the proof comes out.
//
// The prover itself is the Concordium SDK's, not ours. `AgeProver` is the seam:
// the SDK adapter is written against the credential the person holds and is
// unproven until it runs on a device with that credential (see docs/CONCORDIUM.md).

public enum AgeProofWire {
    /// The one age this build asks about. Same as AGE_MIN in packages/shared.
    public static let minAge = 18
    /// The floor of the range: a range proof is bounded on both sides. Same as AGE_FLOOR.
    public static let floor = "18000101"

    /// The message the enrolled device signs to ask for a challenge.
    public static func challengeMessage(accountId: String, did: String, timestampSec: Int) -> String {
        "penny-age:challenge:v1:\(accountId):\(did):\(timestampSec)"
    }

    /// The message the enrolled device signs to hand back a presentation.
    public static func verifyMessage(accountId: String, challenge: String, timestampSec: Int) -> String {
        "penny-age:verify:v1:\(accountId):\(challenge):\(timestampSec)"
    }

    /// 32 raw bytes as lowercase hex, the challenge's one accepted form.
    public static func isChallenge(_ s: String) -> Bool {
        s.count == 64 && s.allSatisfy { ("0"..."9").contains($0) || ("a"..."f").contains($0) }
    }

    /// A Concordium account DID: `did:ccd:(testnet|mainnet):cred:<96 lowercase hex>`.
    public static func isAccountDid(_ s: String) -> Bool {
        let parts = s.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 5, parts[0] == "did", parts[1] == "ccd",
              parts[2] == "testnet" || parts[2] == "mainnet", parts[3] == "cred",
              parts[4].count == 96
        else { return false }
        return parts[4].allSatisfy { ("0"..."9").contains($0) || ("a"..."f").contains($0) }
    }
}

/// One range over `dob`. The engine computes `upper` from its own clock and echoes
/// it back on the challenge; the prover answers exactly that bound.
public struct AgeRange: Equatable, Sendable {
    public let lower: String
    public let upper: String

    public init(lower: String, upper: String) {
        self.lower = lower
        self.upper = upper
    }
}

/// What the engine minted: the challenge, the credential it was minted for, and the
/// one range to prove. Parsed strictly — anything else is an invalid response.
public struct AgeProofRequest: Equatable, Sendable {
    public let challenge: String
    public let did: String
    public let ranges: [AgeRange]
    public let network: String
    public let minAge: Int

    public init(challenge: String, did: String, ranges: [AgeRange], network: String, minAge: Int = AgeProofWire.minAge) {
        self.challenge = challenge
        self.did = did
        self.ranges = ranges
        self.network = network
        self.minAge = minAge
    }

    /// Reads a challenge response. The `request` it carries must answer the
    /// challenge the response was minted under, or this refuses.
    public static func parseChallenge(_ data: Data) throws -> AgeProofRequest {
        let root = try JSONParser.parse(data)
        guard let challenge = root["challenge"]?.stringValue, AgeProofWire.isChallenge(challenge),
              root["minAge"]?.numberValue == Double(AgeProofWire.minAge),
              let network = root["network"]?.stringValue, network == "testnet" || network == "mainnet",
              let upper = root["upper"]?.stringValue, isDate(upper),
              let request = root["request"],
              request["challenge"]?.stringValue == challenge,
              let credentials = request["credentialStatements"]?.arrayValue, credentials.count == 1,
              let did = credentials[0]["id"]?.stringValue, AgeProofWire.isAccountDid(did),
              let statement = credentials[0]["statement"]?.arrayValue, statement.count == 1
        else { throw PennyError.invalidResponse("age challenge") }
        let range = try parseRange(statement[0])
        guard range.upper == upper else { throw PennyError.invalidResponse("age bound") }
        return AgeProofRequest(challenge: challenge, did: did, ranges: [range], network: network)
    }

    private static func parseRange(_ value: JSONValue) throws -> AgeRange {
        guard value["type"]?.stringValue == "AttributeInRange",
              value["attributeTag"]?.stringValue == "dob",
              let lower = value["lower"]?.stringValue, isDate(lower),
              let upper = value["upper"]?.stringValue, isDate(upper)
        else { throw PennyError.invalidResponse("age statement") }
        return AgeRange(lower: lower, upper: upper)
    }

    private static func isDate(_ s: String) -> Bool {
        s.count == 8 && s.allSatisfy { ("0"..."9").contains($0) }
    }
}

/// The prover's answer, kept as the SDK wrote it. The bytes inside `proof` are the
/// SDK's, never re-encoded here: the engine hands the whole presentation to
/// `sdk.verifyPresentation` and a re-serialisation could change a field it checks.
public struct AgePresentation: Sendable {
    public let raw: Data
    /// The challenge this presentation answers, read back from the bytes.
    public let challenge: String

    public init(raw: Data) throws {
        let root = try JSONParser.parse(raw)
        guard let context = root["presentationContext"]?.stringValue,
              AgeProofWire.isChallenge(context),
              root["type"]?.stringValue == "VerifiablePresentation",
              root["proof"] != nil,
              let credentials = root["verifiableCredential"]?.arrayValue, credentials.count == 1
        else { throw PennyError.invalidResponse("age presentation") }
        self.raw = raw
        self.challenge = context
    }
}

/// The seam: something that can turn a request into a presentation with the
/// credential the person holds. Production is the Concordium SDK adapter, which
/// needs the credential secret on the device; tests and previews use a fake.
public struct AgeProver: Sendable {
    public typealias Prove = @Sendable (AgeProofRequest) async throws -> AgePresentation

    private let proveFn: Prove

    public init(prove: @escaping Prove) {
        self.proveFn = prove
    }

    public func prove(_ request: AgeProofRequest) async throws -> AgePresentation {
        let presentation = try await proveFn(request)
        // A prover that answers a different challenge is refused here, before any
        // signature is spent on it: the engine would refuse it anyway.
        guard presentation.challenge == request.challenge else {
            throw PennyError.invalidResponse("presentation answers another challenge")
        }
        return presentation
    }
}

/// What a verified proof buys: when it stops standing. Past that the payment gate
/// refuses again and the person proves once more.
public struct AgeVerification: Equatable, Sendable {
    public let range: AgeRange
    public let validUntil: Date

    public static func parse(_ data: Data) throws -> AgeVerification {
        let root = try JSONParser.parse(data)
        guard root["ok"]?.boolValue == true,
              root["minAge"]?.numberValue == Double(AgeProofWire.minAge),
              let range = root["range"],
              let lower = range["lower"]?.stringValue,
              let upper = range["upper"]?.stringValue,
              let raw = root["validUntil"]?.stringValue,
              let validUntil = Validate.date(raw)
        else { throw PennyError.invalidResponse("age verification") }
        return AgeVerification(range: AgeRange(lower: lower, upper: upper), validUntil: validUntil)
    }
}

/// The whole device flow, in the order the engine enforces it: sign a request for a
/// challenge bound to this account and this credential, prove, sign the answer.
/// Face ID is asked for twice because the two routes are two signed requests, and
/// each one is what the engine checks.
public struct AgeProofFlow: Sendable {
    private let client: EngineClient
    private let signer: MessageSigner
    private let prover: AgeProver
    private let accountId: String
    private let did: String
    private let network: String

    public init(client: EngineClient, signer: MessageSigner, prover: AgeProver,
                accountId: String, did: String, network: String = "testnet") {
        self.client = client
        self.signer = signer
        self.prover = prover
        self.accountId = accountId
        self.did = did
        self.network = network
    }

    public func run(now: Date = Date()) async throws -> AgeVerification {
        if let why = Self.refusal(accountId: accountId, did: did, network: network) {
            throw PennyError.invalidInput(why)
        }
        let askTimestamp = Int(now.timeIntervalSince1970)
        let askSignature = try await signer.sign(
            Data(AgeProofWire.challengeMessage(accountId: accountId, did: did, timestampSec: askTimestamp).utf8),
            reason: "Prove you're over 18"
        )
        let request = try AgeProofRequest.parseChallenge(
            try await client.ageChallenge(accountId: accountId, did: did, timestamp: askTimestamp,
                                          signature: askSignature.base64URLEncodedString())
        )
        guard request.network == network, request.did == did else {
            throw PennyError.invalidResponse("challenge names another network or credential")
        }
        let presentation = try await prover.prove(request)
        let answerTimestamp = Int(Date().timeIntervalSince1970)
        let answerSignature = try await signer.sign(
            Data(AgeProofWire.verifyMessage(accountId: accountId, challenge: request.challenge,
                                            timestampSec: answerTimestamp).utf8),
            reason: "Send your proof of age"
        )
        return try AgeVerification.parse(
            try await client.ageVerify(accountId: accountId, timestamp: answerTimestamp,
                                       signature: answerSignature.base64URLEncodedString(),
                                       challenge: request.challenge,
                                       presentation: presentation.raw)
        )
    }

    /// What this build refuses before it asks anything: a malformed account id or
    /// DID, or a network it cannot verify on.
    public static func refusal(accountId: String, did: String, network: String) -> String? {
        guard network == "testnet" || network == "mainnet" else { return "unknown network" }
        guard AgeProofWire.isAccountDid(did) else { return "not a Concordium account DID" }
        guard !accountId.isEmpty, accountId.hasSuffix(".near") || accountId.hasSuffix(".testnet") else {
            return "not a NEAR account"
        }
        // A testnet proof does not stand on mainnet: the DID names its network.
        let didNetwork = did.split(separator: ":")[2]
        return didNetwork == network ? nil : "the credential is on another network"
    }
}
