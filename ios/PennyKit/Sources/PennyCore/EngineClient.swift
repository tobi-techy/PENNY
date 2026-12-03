import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// approvalId + cardToken carried in the live card's URL. Accepted forms:
///   https://<engine>/a/<approvalId>#t=<cardToken>            (engine MessagingPort, apps/engine/src/ports/messaging.ts)
///   https://<engine>/c?approvalId=<id>&cardToken=<token>     (also `a` / `t` query aliases)
/// The URL's host is ignored on purpose: requests always go to the configured engine URL.
/// The fragment form keeps the token out of server/proxy logs.
public struct CardLink: Equatable, Sendable {
    public let approvalId: String
    public let cardToken: String

    public init?(approvalId: String, cardToken: String) {
        guard Validate.approvalId(approvalId), Validate.cardToken(cardToken) else { return nil }
        self.approvalId = approvalId
        self.cardToken = cardToken
    }

    public init?(url: URL) {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        var pairs: [String: String] = [:]
        for item in components.queryItems ?? [] { if let v = item.value { pairs[item.name] = v } }
        if let fragment = components.fragment {
            for part in fragment.split(separator: "&") {
                let kv = part.split(separator: "=", maxSplits: 1).map(String.init)
                if kv.count == 2 { pairs[kv[0]] = kv[1].removingPercentEncoding ?? kv[1] }
            }
        }
        // Path form: .../a/<approvalId>
        let segments = components.path.split(separator: "/").map(String.init)
        var pathId: String?
        if let idx = segments.lastIndex(of: "a"), idx + 1 < segments.count { pathId = segments[idx + 1] }

        guard let id = pairs["approvalId"] ?? pairs["a"] ?? pathId,
              let token = pairs["cardToken"] ?? pairs["t"] else { return nil }
        self.init(approvalId: id, cardToken: token)
    }
}

/// HTTP client for the Penny engine (ARCHITECTURE.md › Engine HTTP API).
/// Never logs tokens, keys or bodies. All responses are parsed strictly.
public struct EngineClient: Sendable {
    public let baseURL: URL
    private let session: URLSession

    public init(baseURL: URL, session: URLSession = .shared) {
        self.baseURL = baseURL
        self.session = session
    }

    // GET /v1/approvals/:id   (Authorization: Card <cardToken>)
    public func approval(_ link: CardLink) async throws -> Approval {
        let data = try await send("GET", "/v1/approvals/\(link.approvalId)", cardToken: link.cardToken)
        let approval = try Approval.parse(data)
        guard approval.id == link.approvalId else { throw PennyError.invalidResponse("approval id mismatch") }
        return approval
    }

    // GET /v1/approvals/by-token/:token -> the card (+ action, approval hash, challenge, expiry)
    public func card(_ token: CardToken) async throws -> CardByToken {
        let data = try await send("GET", "/v1/approvals/by-token/\(token.value)", cardToken: nil)
        return try CardByToken.parse(data)
    }

    // POST /v1/approvals/:id/sign  {deviceId, signature, signedDelegateAction | planSignature}
    public func sign(_ link: CardLink, deviceId: String, signatures: ApprovalSignatures,
                     idempotencyKey: String = UUID().uuidString) async throws -> ApprovalStatus {
        var fields: [String: JSONValue] = [
            "deviceId": .string(deviceId),
            "signature": .string(signatures.signature.base64URLEncodedString()),
        ]
        if let sda = signatures.signedDelegateAction { fields["signedDelegateAction"] = .string(sda.base64) }
        if let plan = signatures.planSignature { fields["planSignature"] = .string(plan.base64URLEncodedString()) }
        let data = try await send("POST", "/v1/approvals/\(link.approvalId)/sign", cardToken: link.cardToken,
                                  body: CanonicalJSON.data(.object(fields)), idempotencyKey: idempotencyKey)
        return try StatusOnly.parse(data)
    }

    // POST /v1/approvals/by-token/:token/renew -> the new approval id, or nil when none was made
    public func renew(_ token: CardToken, idempotencyKey: String = UUID().uuidString) async throws -> String? {
        let data = try await send("POST", "/v1/approvals/by-token/\(token.value)/renew", cardToken: nil,
                                  body: CanonicalJSON.data(.object([:])), idempotencyKey: idempotencyKey)
        return try JSONParser.parse(data)["approvalId"]?.stringValue
    }

    // POST /v1/approvals/by-token/:token/fresh-price: an invest card gets a fresh quote in place
    public func freshPrice(_ token: CardToken, idempotencyKey: String = UUID().uuidString) async throws {
        _ = try await send("POST", "/v1/approvals/by-token/\(token.value)/fresh-price", cardToken: nil,
                           body: CanonicalJSON.data(.object([:])), idempotencyKey: idempotencyKey)
    }

    // POST /v1/me/age/challenge {accountId, timestamp, did, signature} -> the request to prove
    public func ageChallenge(accountId: String, did: String, timestamp: Int, signature: String,
                             idempotencyKey: String = UUID().uuidString) async throws -> Data {
        let body = CanonicalJSON.data(.object([
            "accountId": .string(accountId),
            "timestamp": .number(Double(timestamp)),
            "did": .string(did),
            "signature": .string(signature),
        ]))
        return try await send("POST", "/v1/me/age/challenge", cardToken: nil, body: body,
                              idempotencyKey: idempotencyKey)
    }

    // POST /v1/me/age/verify {accountId, timestamp, signature, challenge, presentation} -> validUntil
    public func ageVerify(accountId: String, timestamp: Int, signature: String, challenge: String,
                          presentation: Data, idempotencyKey: String = UUID().uuidString) async throws -> Data {
        // The presentation is the SDK's bytes, parsed here only to sit inside the body:
        // the engine hands it to the verifier whole, so nothing is re-derived from it.
        let body = CanonicalJSON.data(.object([
            "accountId": .string(accountId),
            "timestamp": .number(Double(timestamp)),
            "signature": .string(signature),
            "challenge": .string(challenge),
            "presentation": try JSONParser.parse(presentation),
        ]))
        return try await send("POST", "/v1/me/age/verify", cardToken: nil, body: body,
                              idempotencyKey: idempotencyKey)
    }

    // POST /v1/cards/by-token/:token/unfreeze {deviceId, signature}: Face ID with the frozen key
    public func unfreeze(_ token: CardToken, deviceId: String, signature: Data,
                         idempotencyKey: String = UUID().uuidString) async throws {
        let body = CanonicalJSON.data(.object([
            "deviceId": .string(deviceId),
            "signature": .string(signature.base64URLEncodedString()),
        ]))
        _ = try await send("POST", "/v1/cards/by-token/\(token.value)/unfreeze", cardToken: nil,
                           body: body, idempotencyKey: idempotencyKey)
    }

    // POST /v1/cards/by-token/:token/press {buttonId}: Undo, Edit, Send (turns into an approval card), Not me
    public func press(_ token: CardToken, buttonId: String, confirm: Bool = false,
                      idempotencyKey: String = UUID().uuidString) async throws {
        var fields: [String: JSONValue] = ["buttonId": .string(buttonId)]
        if confirm { fields["confirm"] = .bool(true) }
        _ = try await send("POST", "/v1/cards/by-token/\(token.value)/press", cardToken: nil,
                           body: CanonicalJSON.data(.object(fields)), idempotencyKey: idempotencyKey)
    }

    // POST /v1/approvals/:id/decline  {reason?}
    public func decline(_ link: CardLink, reason: String? = nil, idempotencyKey: String = UUID().uuidString) async throws -> ApprovalStatus {
        var fields: [String: JSONValue] = [:]
        if let reason { fields["reason"] = .string(String(reason.prefix(140))) }
        let data = try await send("POST", "/v1/approvals/\(link.approvalId)/decline", cardToken: link.cardToken, body: CanonicalJSON.data(.object(fields)), idempotencyKey: idempotencyKey)
        return try StatusOnly.parse(data)
    }

    // GET /v1/approvals/:id/status
    public func status(_ link: CardLink) async throws -> ApprovalStatusResponse {
        let data = try await send("GET", "/v1/approvals/\(link.approvalId)/status", cardToken: link.cardToken)
        let response = try ApprovalStatusResponse.parse(data)
        guard response.id == link.approvalId else { throw PennyError.invalidResponse("status id mismatch") }
        return response
    }

    // POST /v1/devices/enroll  {enrollCode, publicKeyEd25519}
    public func enroll(code: String, publicKey: NearPublicKey, idempotencyKey: String = UUID().uuidString) async throws -> EnrollResponse {
        guard EnrollCode.isValid(code) else { throw PennyError.invalidInput("enroll code") }
        var fields: [String: JSONValue] = [
            "enrollCode": .string(code),
            "publicKeyEd25519": .string(publicKey.base64URL),
        ]
        // App Attest when the device supports it: challenge -> attest -> enroll.
        // The engine verifies the attestation; absence is a dev-only path.
        if AppAttestManager.shared.isSupported,
           let challenge = try? await attestChallenge(code: code) {
            let attestation = try await AppAttestManager.shared.attest(challengeB64: challenge.challenge)
            fields["appAttest"] = .string(attestation)
            fields["appAttestChallengeId"] = .string(challenge.challengeId)
        }
        let body = CanonicalJSON.data(.object(fields))
        let data = try await send("POST", "/v1/devices/enroll", cardToken: nil, body: body, idempotencyKey: idempotencyKey)
        return try EnrollResponse.parse(data)
    }

    public struct AttestChallenge: Sendable {
        public let challengeId: String
        public let challenge: String
    }

    public func attestChallenge(code: String) async throws -> AttestChallenge {
        let body = CanonicalJSON.data(.object(["enrollCode": .string(code)]))
        let data = try await send("POST", "/v1/devices/app-attest/challenge", cardToken: nil, body: body, idempotencyKey: nil)
        let root = try JSONParser.parse(data)
        guard let id = root["challengeId"]?.stringValue, let ch = root["challenge"]?.stringValue else {
            throw PennyError.invalidResponse("attest challenge")
        }
        return AttestChallenge(challengeId: id, challenge: ch)
    }

    // GET /healthz
    public func health() async -> Bool {
        (try? await send("GET", "/healthz", cardToken: nil)) != nil
    }

    func send(_ method: String, _ path: String, cardToken: String? = nil, body: Data? = nil, idempotencyKey: String? = nil) async throws -> Data {
        guard baseURL.scheme == "https" || baseURL.host == "localhost" || baseURL.host == "127.0.0.1" else {
            throw PennyError.invalidInput("engine URL must use https")
        }
        // appendingPathComponent keeps any path prefix on the base URL (e.g. https://host/penny).
        let url = baseURL.appendingPathComponent(String(path.dropFirst()))
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let cardToken { request.setValue("Card \(cardToken)", forHTTPHeaderField: "Authorization") }
        if let idempotencyKey { request.setValue(idempotencyKey, forHTTPHeaderField: "Idempotency-Key") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw PennyError.network
        }
        guard let http = response as? HTTPURLResponse else { throw PennyError.network }
        guard (200..<300).contains(http.statusCode) else {
            // Enroll refuses a revoked device key with a named code so the app
            // can rotate its local key instead of retrying a dead key forever.
            if http.statusCode == 409,
               let root = try? JSONParser.parse(data),
               root["error"]?.stringValue == "key_revoked" {
                throw PennyError.keyRevoked
            }
            if http.statusCode == 423 { throw PennyError.frozen }
            if http.statusCode == 409, (try? JSONParser.parse(data))?["error"]?.stringValue == "frozen" {
                throw PennyError.frozen
            }
            if http.statusCode == 410 { throw PennyError.expired }
            throw PennyError.http(status: http.statusCode)
        }
        return data
    }
}

/// One-time 8-char code Penny texts the user. Alphabet matches ENROLL_CODE_ALPHABET in packages/shared.
public enum EnrollCode {
    public static let alphabet = "ABCDEFGHJKMNPQRSTVWXYZ23456789"

    public static func isValid(_ code: String) -> Bool {
        code.count == 8 && code.allSatisfy { alphabet.contains($0) }
    }

    /// Uppercases and drops anything outside the alphabet (spaces, dashes, look-alikes), max 8 chars.
    public static func normalize(_ input: String) -> String {
        String(input.uppercased().filter { alphabet.contains($0) }.prefix(8))
    }

    /// Code from a `penny://enroll?code=…` tap in Penny's text. Nothing else is accepted.
    public static func fromLink(_ url: URL) -> String? {
        guard url.scheme == "penny", url.host == "enroll",
              let raw = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                  .queryItems?.first(where: { $0.name == "code" })?.value
        else { return nil }
        let code = normalize(raw)
        return isValid(code) ? code : nil
    }
}
