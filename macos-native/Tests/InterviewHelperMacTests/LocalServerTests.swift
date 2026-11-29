import Foundation
import Testing
@testable import InterviewHelperCore

private func reply(status: Int) -> HTTPURLResponse {
    HTTPURLResponse(url: LocalServer.url, statusCode: status, httpVersion: nil, headerFields: nil)!
}

private func json(_ object: [String: Any]) -> Data {
    try! JSONSerialization.data(withJSONObject: object)
}

private func jsonBody(of request: URLRequest) throws -> [String: String] {
    let body = try #require(request.httpBody)
    return try #require(try JSONSerialization.jsonObject(with: body) as? [String: String])
}

@Suite("Local server requests")
struct LocalServerRequestTests {
    @Test func test_analyzeRequest_postsToTheAnalyzeRoute() {
        let request = LocalServer.analyzeRequest(screenshotJPEG: Data([0x89]), prompt: "p")
        #expect(request.url?.absoluteString == "http://localhost/api/analyze" && request.httpMethod == "POST")
    }

    @Test func test_analyzeRequest_isAMultipartFormWithItsBoundary() {
        let request = LocalServer.analyzeRequest(screenshotJPEG: Data([0x89]), prompt: "p", boundary: "B")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "multipart/form-data; boundary=B")
    }

    @Test func test_analyzeRequest_sendsThePromptField() throws {
        let request = LocalServer.analyzeRequest(screenshotJPEG: Data([0x89]), prompt: "Solve it", boundary: "B")
        let body = String(decoding: try #require(request.httpBody), as: UTF8.self)
        #expect(body.contains("name=\"prompt\"\r\n\r\nSolve it\r\n"))
    }

    @Test func test_analyzeRequest_sendsTheScreenshotAsAJPEGFile() throws {
        let jpeg = Data([0xFF, 0xD8, 0xFF, 0xE0])
        let body = try #require(LocalServer.analyzeRequest(screenshotJPEG: jpeg, prompt: "p", boundary: "B").httpBody)
        let header = Data("name=\"screenshot\"; filename=\"capture.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n".utf8)
        #expect(body.range(of: header + jpeg + Data("\r\n--B--\r\n".utf8)) != nil)
    }

    @Test func test_analyzeRequest_waitsAsLongAsADirectModelCall() {
        #expect(LocalServer.analyzeRequest(screenshotJPEG: Data(), prompt: "").timeoutInterval == LocalServer.aiRequestTimeout)
    }

    @Test func test_improveRequest_postsJSONToTheImproveRoute() {
        let request = LocalServer.improveRequest(analysisId: "srv-1")
        #expect(request.url?.path == "/api/improve" && request.value(forHTTPHeaderField: "Content-Type") == "application/json")
    }

    @Test func test_improveRequest_namesTheAnswerTheWindowShows() throws {
        #expect(try jsonBody(of: LocalServer.improveRequest(analysisId: "srv-1")) == ["id": "srv-1"])
    }

    @Test func test_explainRequest_postsToTheExplainRoute() {
        #expect(LocalServer.explainRequest(analysisId: "srv-1").url?.path == "/api/explain")
    }

    @Test func test_explainRequest_namesTheAnswerTheWindowShows() throws {
        #expect(try jsonBody(of: LocalServer.explainRequest(analysisId: "srv-1")) == ["id": "srv-1"])
    }

    @Test func test_settingsRequest_givesUpQuickly() {
        let request = LocalServer.settingsRequest(ModelSettings(model: "gpt-6-luna", reasoningEffort: .low))
        #expect(request.timeoutInterval == LocalServer.quickRequestTimeout)
    }

    @Test func test_settingsRequest_sendsModelAndEffort() throws {
        let request = LocalServer.settingsRequest(ModelSettings(model: "gpt-6.2-sol", reasoningEffort: .high))
        #expect(try jsonBody(of: request) == ["model": "gpt-6.2-sol", "reasoningEffort": "high"])
    }

    @Test func test_settingsRequest_postsToTheSettingsRoute() {
        let request = LocalServer.settingsRequest(ModelSettings(model: "gpt-6-luna", reasoningEffort: .low))
        #expect(request.url?.path == "/api/settings" && request.httpMethod == "POST")
    }
}

@Suite("Local server replies")
struct LocalServerReplyTests {
    @Test func test_parseAnalysis_keepsTheServersId() throws {
        let analysis = try LocalServer.parseAnalysis(json(["id": "srv-1", "summary": "s"]), response: reply(status: 200))
        #expect(analysis.id == "srv-1")
    }

    @Test func test_parseAnalysis_readsTheFields() throws {
        let data = json(["id": "srv-1", "summary": "Use a set", "codeSnippet": "x = 1", "createdAt": NSNull()])
        let analysis = try LocalServer.parseAnalysis(data, response: reply(status: 200))
        #expect(analysis.summary == "Use a set" && analysis.codeSnippet == "x = 1")
    }

    @Test func test_parseAnalysis_whenIdMissing_throwsInvalidResponse() {
        #expect(throws: LocalServer.ServerError.invalidResponse) {
            try LocalServer.parseAnalysis(json(["summary": "s"]), response: reply(status: 200))
        }
    }

    @Test func test_parseAnalysis_whenServerFails_showsItsMessage() {
        #expect(throws: LocalServer.ServerError.http(400, "OPENAI_API_KEY is missing.")) {
            try LocalServer.parseAnalysis(json(["error": "OPENAI_API_KEY is missing."]), response: reply(status: 400))
        }
    }

    @Test func test_parseAnalysis_whenErrorBodyIsNotJSON_namesTheStatus() {
        #expect(throws: LocalServer.ServerError.http(502, "Server error 502.")) {
            try LocalServer.parseAnalysis(Data("Bad gateway".utf8), response: reply(status: 502))
        }
    }

    @Test func test_parseAnalysis_whenSuccessBodyIsNotJSON_throwsInvalidResponse() {
        #expect(throws: LocalServer.ServerError.invalidResponse) {
            try LocalServer.parseAnalysis(Data("ok".utf8), response: reply(status: 200))
        }
    }

    @Test func test_parseExplanation_returnsTheText() throws {
        let text = try LocalServer.parseExplanation(json(["id": "srv-1", "explanation": "Idea: x"]), response: reply(status: 200))
        #expect(text == "Idea: x")
    }

    @Test func test_parseExplanation_whenAnswerNoLongerLive_showsTheServersMessage() {
        #expect(throws: LocalServer.ServerError.http(409, "Capture again.")) {
            try LocalServer.parseExplanation(json(["error": "Capture again."]), response: reply(status: 409))
        }
    }

    @Test func test_parseExplanation_whenTextMissing_throwsInvalidResponse() {
        #expect(throws: LocalServer.ServerError.invalidResponse) {
            try LocalServer.parseExplanation(json(["id": "srv-1"]), response: reply(status: 200))
        }
    }
}

@Suite("Local server availability")
struct LocalServerAvailabilityTests {
    @Test(arguments: [URLError.Code.cannotConnectToHost, .cannotFindHost, .networkConnectionLost])
    func test_isNotRunning_whenNothingListens_returnsTrue(code: URLError.Code) {
        #expect(LocalServer.isNotRunning(URLError(code)))
    }

    @Test func test_isNotRunning_whenRequestTimedOut_returnsFalse() {
        #expect(!LocalServer.isNotRunning(URLError(.timedOut)))
    }

    @Test func test_isNotRunning_whenServerAnsweredWithAnError_returnsFalse() {
        #expect(!LocalServer.isNotRunning(LocalServer.ServerError.http(500, "x")))
    }
}

@Suite("Default key via the server, or my own key")
struct LocalServerRoutingTests {
    private let request = LocalServer.explainRequest(analysisId: "a1")

    private func route(
        useOwnKey: Bool,
        send: (URLRequest) async throws -> (Data, URLResponse),
        savedKey: String? = "sk-own",
        onDirect: (String) -> Void = { _ in },
        onSend: () -> Void = {}
    ) async throws -> String {
        try await LocalServer.route(
            request,
            parse: LocalServer.parseExplanation,
            useOwnKey: useOwnKey,
            orDirect: { apiKey in
                onDirect(apiKey)
                return "direct"
            },
            send: { request in
                onSend()
                return try await send(request)
            },
            loadKey: { savedKey }
        )
    }

    private func serverAnswers(_ status: Int, _ body: [String: Any]) -> (URLRequest) async throws -> (Data, URLResponse) {
        { _ in (json(body), reply(status: status)) }
    }

    private func serverFails(_ code: URLError.Code) -> (URLRequest) async throws -> (Data, URLResponse) {
        { _ in throw URLError(code) }
    }

    // MARK: Own key off (default): the server and its .env key

    @Test func test_route_withDefaultKey_returnsTheServersResult() async throws {
        let result = try await route(useOwnKey: false, send: serverAnswers(200, ["explanation": "from server"]))
        #expect(result == "from server")
    }

    @Test func test_route_withDefaultKey_neverUsesTheSavedKey() async throws {
        var directCalls = 0
        _ = try await route(useOwnKey: false, send: serverAnswers(200, ["explanation": "x"])) { _ in directCalls += 1 }
        #expect(directCalls == 0)
    }

    @Test func test_route_withDefaultKey_whenServerIsOff_saysToRunMakeStart() async {
        await #expect(throws: LocalServer.RoutingError.serverNotRunning) {
            try await route(useOwnKey: false, send: serverFails(.cannotConnectToHost))
        }
    }

    @Test func test_route_withDefaultKey_whenServerIsOff_doesNotFallBackToTheSavedKey() async {
        var directCalls = 0
        _ = try? await route(useOwnKey: false, send: serverFails(.cannotConnectToHost)) { _ in directCalls += 1 }
        #expect(directCalls == 0)
    }

    @Test func test_route_withDefaultKey_whenServerRefuses_throwsItsMessage() async {
        await #expect(throws: LocalServer.ServerError.http(409, "Capture again.")) {
            try await route(useOwnKey: false, send: serverAnswers(409, ["error": "Capture again."]))
        }
    }

    @Test func test_route_withDefaultKey_whenServerTimesOut_throwsTheTimeout() async {
        await #expect(throws: URLError.self) {
            try await route(useOwnKey: false, send: serverFails(.timedOut))
        }
    }

    // MARK: Own key on: OpenAI directly with the saved key

    @Test func test_route_withOwnKey_callsOpenAIWithTheSavedKey() async throws {
        var usedKey: String?
        let result = try await route(useOwnKey: true, send: serverAnswers(200, ["explanation": "x"])) { usedKey = $0 }
        #expect(result == "direct" && usedKey == "sk-own")
    }

    @Test func test_route_withOwnKey_neverContactsTheServer() async throws {
        var serverCalls = 0
        _ = try await route(useOwnKey: true, send: serverAnswers(200, ["explanation": "x"]), onSend: { serverCalls += 1 })
        #expect(serverCalls == 0)
    }

    @Test func test_route_withOwnKey_whenNoKeySaved_saysToAddIt() async {
        await #expect(throws: LocalServer.RoutingError.ownKeyMissing) {
            try await route(useOwnKey: true, send: serverAnswers(200, ["explanation": "x"]), savedKey: nil)
        }
    }
}

@Suite("Use my own OpenAI key setting")
struct OwnAPIKeyTests {
    private func freshDefaults() -> UserDefaults {
        let name = "OwnAPIKeyTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    @Test func test_isOn_whenNeverSet_isOffSoTheDefaultKeyIsUsed() {
        #expect(OwnAPIKey.isOn(in: freshDefaults()) == false)
    }

    @Test func test_setOn_thenIsOn_returnsTrue() {
        let defaults = freshDefaults()
        OwnAPIKey.setOn(true, in: defaults)
        #expect(OwnAPIKey.isOn(in: defaults))
    }

    @Test func test_setOff_afterOn_returnsFalse() {
        let defaults = freshDefaults()
        OwnAPIKey.setOn(true, in: defaults)
        OwnAPIKey.setOn(false, in: defaults)
        #expect(OwnAPIKey.isOn(in: defaults) == false)
    }
}
