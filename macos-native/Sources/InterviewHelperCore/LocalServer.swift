import Foundation

/// The Node server on this Mac (`make start`). It holds the OpenAI key from .env, so the app needs no key of its own
/// while it runs; it also relays "Share to phone" frames to phones at h.local.
public enum LocalServer {
    /// The server's default port is 80 (see PORT in .env.example), so no port is needed.
    public static let url = URL(string: "http://localhost")!
    /// AI answers can take a while (the server already retries OpenAI itself), so allow as long as a direct call.
    static let aiRequestTimeout: TimeInterval = 180
    /// Frames and settings: the server answers at once, and a stale frame is useless, so give up quickly.
    static let quickRequestTimeout: TimeInterval = 5
    static let jsonContentType = "application/json"

    public enum ServerError: LocalizedError, Equatable {
        case http(Int, String)
        case invalidResponse

        public var errorDescription: String? {
            switch self {
            case .http(_, let message):
                return message
            case .invalidResponse:
                return "Could not read the server's answer."
            }
        }
    }

    public enum RoutingError: LocalizedError, Equatable {
        case serverNotRunning
        case ownKeyMissing

        public var errorDescription: String? {
            switch self {
            case .serverNotRunning:
                return "The server isn't running: run make start (it uses the default key in .env), or turn on Use my own OpenAI key in Settings."
            case .ownKeyMissing:
                return "Use my own OpenAI key is on, but no key is saved: add it in Settings."
            }
        }
    }

    /// True when the request failed because nothing is listening, i.e. `make start` is not running.
    public static func isNotRunning(_ error: Error) -> Bool {
        guard let urlError = error as? URLError else { return false }
        return [.cannotConnectToHost, .cannotFindHost, .networkConnectionLost].contains(urlError.code)
    }

    /// Where the app's AI work goes. By default `request` goes to the server, which uses the default key in .env;
    /// with "Use my own OpenAI key" on, `direct` calls OpenAI with the saved key instead and the server is not used.
    /// `send` and `loadKey` are swapped for fakes in tests. Runs on the caller's thread, so callers keep their isolation.
    nonisolated(nonsending) public static func route<Result>(
        _ request: URLRequest,
        parse: (Data, URLResponse) throws -> Result,
        useOwnKey: Bool,
        orDirect direct: (String) async throws -> Result,
        send: (URLRequest) async throws -> (Data, URLResponse) = { try await URLSession.shared.data(for: $0) },
        loadKey: () -> String? = { KeychainStore.loadAPIKey() }
    ) async throws -> Result {
        if useOwnKey {
            guard let apiKey = loadKey() else { throw RoutingError.ownKeyMissing }
            return try await direct(apiKey)
        }
        do {
            let (data, response) = try await send(request)
            return try parse(data, response)
        } catch let error where isNotRunning(error) {
            throw RoutingError.serverNotRunning
        }
    }

    static func postRequest(path: String, timeout: TimeInterval) -> URLRequest {
        var request = URLRequest(url: url.appendingPathComponent(path), timeoutInterval: timeout)
        request.httpMethod = "POST"
        return request
    }

    // MARK: - AI requests (the same routes the phone uses)

    /// POST /api/analyze: the screenshot and prompt as a multipart form, like a browser file upload.
    public static func analyzeRequest(screenshotJPEG: Data, prompt: String, boundary: String = UUID().uuidString) -> URLRequest {
        var request = postRequest(path: "api/analyze", timeout: aiRequestTimeout)
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        var body = Data()
        func append(_ text: String) { body.append(Data(text.utf8)) }
        append("--\(boundary)\r\nContent-Disposition: form-data; name=\"prompt\"\r\n\r\n\(prompt)\r\n")
        append("--\(boundary)\r\nContent-Disposition: form-data; name=\"screenshot\"; filename=\"capture.jpg\"\r\n")
        append("Content-Type: image/jpeg\r\n\r\n")
        body.append(screenshotJPEG)
        append("\r\n--\(boundary)--\r\n")
        request.httpBody = body
        return request
    }

    /// POST /api/improve for the answer with `analysisId`; the server refuses (409) if it is no longer the live one.
    public static func improveRequest(analysisId: String) -> URLRequest {
        jsonRequest(path: "api/improve", body: ["id": analysisId], timeout: aiRequestTimeout)
    }

    /// POST /api/explain for the answer with `analysisId`; the server refuses (409) if it is no longer the live one.
    public static func explainRequest(analysisId: String) -> URLRequest {
        jsonRequest(path: "api/explain", body: ["id": analysisId], timeout: aiRequestTimeout)
    }

    /// POST /api/settings: the model and effort chosen in Settings, used for the phone's requests too.
    public static func settingsRequest(_ settings: ModelSettings) -> URLRequest {
        jsonRequest(
            path: "api/settings",
            body: ["model": settings.model, "reasoningEffort": settings.reasoningEffort.rawValue],
            timeout: quickRequestTimeout
        )
    }

    private static func jsonRequest(path: String, body: [String: String], timeout: TimeInterval) -> URLRequest {
        var request = postRequest(path: path, timeout: timeout)
        request.setValue(jsonContentType, forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        return request
    }

    // MARK: - Responses

    /// The analysis in a 2xx reply, keeping the server's id so later improve/explain replies can be matched to it.
    public static func parseAnalysis(_ data: Data, response: URLResponse) throws -> ScreenAnalysis {
        let json = try successJSON(data, response: response)
        guard let id = json["id"] as? String else { throw ServerError.invalidResponse }
        let fields = json.compactMapValues { $0 as? String }
        return ScreenAnalysis.fromParsedJSON(fields, id: id)
    }

    /// The explanation in a 2xx reply.
    public static func parseExplanation(_ data: Data, response: URLResponse) throws -> String {
        let json = try successJSON(data, response: response)
        guard let text = json["explanation"] as? String else { throw ServerError.invalidResponse }
        return text
    }

    /// The JSON object of a 2xx reply; any other status becomes `ServerError.http` with the server's message.
    private static func successJSON(_ data: Data, response: URLResponse) throws -> [String: Any] {
        try requireSuccess(data, response: response)
        guard let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            throw ServerError.invalidResponse
        }
        return json
    }

    /// Throws `ServerError.http` with the server's JSON `error` message unless the reply is 2xx.
    static func requireSuccess(_ data: Data, response: URLResponse) throws {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            throw ServerError.http(status, json?["error"] as? String ?? "Server error \(status).")
        }
    }
}
