import Foundation

/// One row of History's "Saved tasks": a task saved with the phone's Save button (GET /api/saved).
public struct SavedTaskSummary: Decodable, Equatable, Sendable {
    public let id: String
    public let savedAt: String
    public let summary: String
    public let detectedContentType: String
    public let screenCount: Int
}

/// One screenshot kept with a saved task; fetched by its 1-based position (GET /api/saved/<id>/screens/<n>).
public struct SavedScreen: Decodable, Equatable, Sendable {
    public let file: String
    public let mimeType: String
}

/// A saved task in full (GET /api/saved/<id>): the answer, its explanation (empty if none) and its screens.
public struct SavedTask: Decodable, Equatable, Sendable {
    public let id: String
    public let createdAt: String
    public let savedAt: String
    public let summary: String
    public let question: String
    public let solution: String
    public let codeSnippet: String
    public let timeComplexity: String
    public let spaceComplexity: String
    public let detectedContentType: String
    public let explanation: String
    public let screens: [SavedScreen]

    /// The answer as the Results window shows it.
    public var analysis: ScreenAnalysis {
        ScreenAnalysis(
            id: id,
            createdAt: createdAt,
            summary: summary,
            question: question,
            solution: solution,
            codeSnippet: codeSnippet,
            timeComplexity: timeComplexity,
            spaceComplexity: spaceComplexity,
            detectedContentType: detectedContentType
        )
    }
}

/// Requests for the server's saved tasks and readers for its replies. Only this Mac may browse them (phones only save).
public enum SavedTasks {
    private struct ListReply: Decodable {
        let tasks: [SavedTaskSummary]
    }

    public static func listRequest() -> URLRequest {
        request(path: "api/saved", method: "GET")
    }

    public static func taskRequest(id: String) -> URLRequest {
        request(path: "api/saved/\(id)", method: "GET")
    }

    public static func screenRequest(id: String, number: Int) -> URLRequest {
        request(path: "api/saved/\(id)/screens/\(number)", method: "GET")
    }

    public static func deleteRequest(id: String) -> URLRequest {
        request(path: "api/saved/\(id)", method: "DELETE")
    }

    public static func parseList(_ data: Data, response: URLResponse) throws -> [SavedTaskSummary] {
        try decodeSuccess(ListReply.self, data, response: response).tasks
    }

    public static func parseTask(_ data: Data, response: URLResponse) throws -> SavedTask {
        try decodeSuccess(SavedTask.self, data, response: response)
    }

    /// The image bytes of a saved screen.
    public static func parseScreen(_ data: Data, response: URLResponse) throws -> Data {
        try LocalServer.requireSuccess(data, response: response)
        return data
    }

    public static func parseDelete(_ data: Data, response: URLResponse) throws {
        try LocalServer.requireSuccess(data, response: response)
    }

    /// The server answers at once from disk, so these use the short timeout.
    private static func request(path: String, method: String) -> URLRequest {
        var request = URLRequest(url: LocalServer.url.appendingPathComponent(path), timeoutInterval: LocalServer.quickRequestTimeout)
        request.httpMethod = method
        return request
    }

    private static func decodeSuccess<Reply: Decodable>(_ type: Reply.Type, _ data: Data, response: URLResponse) throws -> Reply {
        try LocalServer.requireSuccess(data, response: response)
        guard let reply = try? JSONDecoder().decode(type, from: data) else {
            throw LocalServer.ServerError.invalidResponse
        }
        return reply
    }
}

/// What a link in the History text does; carried in the link's URL (ih-history://open/<id>, …/back, …/delete/<id>,
/// …/copy/<id>).
public enum HistoryLink: Equatable, Sendable {
    case open(String)
    case back
    case delete(String)
    /// Copy the saved task as plain text.
    case copy(String)

    private static let scheme = "ih-history"

    public var url: URL {
        switch self {
        case .open(let id):
            return URL(string: "\(Self.scheme)://open/\(id)")!
        case .back:
            return URL(string: "\(Self.scheme)://back")!
        case .delete(let id):
            return URL(string: "\(Self.scheme)://delete/\(id)")!
        case .copy(let id):
            return URL(string: "\(Self.scheme)://copy/\(id)")!
        }
    }

    /// Nil for any URL that is not one of ours, so other links behave as usual.
    public init?(url: URL) {
        guard url.scheme == Self.scheme else { return nil }
        let id = url.pathComponents.dropFirst().first
        switch (url.host, id) {
        case ("back", _):
            self = .back
        case ("open", let id?):
            self = .open(id)
        case ("delete", let id?):
            self = .delete(id)
        case ("copy", let id?):
            self = .copy(id)
        default:
            return nil
        }
    }
}

/// One piece of the History text: drawn by the Results window (a screen becomes the saved screenshot image).
public enum HistoryLine: Equatable, Sendable {
    case heading(String)
    case text(String)
    case link(String, HistoryLink)
    /// Saved screen number n (1-based).
    case screen(Int)
}

/// Where loading the saved tasks stands.
public enum SavedTasksState: Equatable, Sendable {
    case loading
    case serverNotRunning
    case failed(String)
    case loaded([SavedTaskSummary])
}

/// The History text: saved tasks (each a link to its detail), then the Mac's own recent captures.
public enum HistoryPage {
    static let savedHeading = "Saved tasks"
    static let recentHeading = "Recent Mac captures"
    static let loadingText = "Loading…"
    static let serverNotRunningText =
        "The server isn't running, so saved tasks can't be shown. Run make start (or double-click Start Interview Helper on the Desktop). Saved tasks stay in the data/saved folder."
    static let nothingSavedText = "Nothing saved yet. On the phone, tap Save under an answer."
    static let noMacCapturesText = "No Mac captures yet. Capture with ⌥⇧S from the menu bar."
    static let backLabel = "← Back to history"
    static let deleteLabel = "Delete this saved task"
    static let copyLabel = "Copy as text"
    static let copiedLabel = "Copied ✓"
    static let recentSeparator = "———"
    static let savedDateFormat = "MMM d, yyyy 'at' h:mm a"

    public static func lines(saved: SavedTasksState, recent: [QARecord], timeZone: TimeZone = .current, locale: Locale = .current) -> [HistoryLine] {
        [.heading(savedHeading)] + savedLines(saved, timeZone: timeZone, locale: locale) + [.heading(recentHeading)] + recentLines(recent)
    }

    /// While a saved task loads: the way back, and that it is loading.
    public static func detailLoadingLines() -> [HistoryLine] {
        [.link(backLabel, .back), .text(loadingText)]
    }

    /// One saved task: back link, when it was saved, its screenshots, the answer and explanation, then copy and
    /// delete. `copied` is true once the task was copied, so the copy link says so.
    public static func detailLines(_ task: SavedTask, copied: Bool = false, timeZone: TimeZone = .current, locale: Locale = .current) -> [HistoryLine] {
        let screens = task.screens.indices.map { HistoryLine.screen($0 + 1) }
        return [.link(backLabel, .back), .text("Saved \(savedDate(task.savedAt, timeZone: timeZone, locale: locale))")]
            + screens
            + [.text(copiedText(task)), .link(copied ? copiedLabel : copyLabel, .copy(task.id)), .link(deleteLabel, .delete(task.id))]
    }

    /// The saved task as plain text, exactly as its page shows it: summary, question, approach, code, time and space,
    /// then the explanation if it has one.
    public static func copiedText(_ task: SavedTask) -> String {
        let explanation = task.explanation.isEmpty ? nil : task.explanation
        return ResultsText.compose(analysis: task.analysis, explanation: explanation, showSolution: true)
    }

    /// "Mar 4, 2100 at 5:06 AM · Use a map · 2 screens" (the count is left out when no screen was kept).
    public static func listLabel(_ task: SavedTaskSummary, timeZone: TimeZone = .current, locale: Locale = .current) -> String {
        var parts = [savedDate(task.savedAt, timeZone: timeZone, locale: locale), task.summary]
        if task.screenCount > 0 {
            parts.append("\(task.screenCount) \(task.screenCount == 1 ? "screen" : "screens")")
        }
        return parts.joined(separator: " · ")
    }

    /// The server's ISO 8601 time as a local date and time; text that is not such a time is shown as it is.
    public static func savedDate(_ isoTime: String, timeZone: TimeZone, locale: Locale) -> String {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let date = parser.date(from: isoTime) else { return isoTime }
        let formatter = DateFormatter()
        // A fixed pattern: the system's medium/short styles put a narrow no-break space before AM on recent macOS.
        formatter.dateFormat = savedDateFormat
        formatter.timeZone = timeZone
        formatter.locale = locale
        return formatter.string(from: date)
    }

    private static func savedLines(_ saved: SavedTasksState, timeZone: TimeZone, locale: Locale) -> [HistoryLine] {
        switch saved {
        case .loading:
            return [.text(loadingText)]
        case .serverNotRunning:
            return [.text(serverNotRunningText)]
        case .failed(let reason):
            return [.text("Could not load saved tasks: \(reason)")]
        case .loaded(let tasks) where tasks.isEmpty:
            return [.text(nothingSavedText)]
        case .loaded(let tasks):
            return tasks.map { .link(listLabel($0, timeZone: timeZone, locale: locale), .open($0.id)) }
        }
    }

    /// The Mac's own captures as before: numbered Q/A pairs (already capped at the History size setting).
    private static func recentLines(_ recent: [QARecord]) -> [HistoryLine] {
        guard !recent.isEmpty else { return [.text(noMacCapturesText)] }
        let rows = recent.enumerated().map { index, row in HistoryLine.text("\(index + 1). Q: \(row.q)\nA: \(row.a)") }
        return Array(rows.map { [$0] }.joined(separator: [.text(recentSeparator)]))
    }
}
