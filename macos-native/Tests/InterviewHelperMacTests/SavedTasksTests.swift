import Foundation
import Testing
@testable import InterviewHelperCore

private let taskID = "0b6f9a52-3c1e-4d2b-9f4a-1e2d3c4b5a69"
/// Fixed so the date text does not depend on the machine running the tests.
private let utc = TimeZone(identifier: "UTC")!
private let english = Locale(identifier: "en_US_POSIX")

private func reply(status: Int) -> HTTPURLResponse {
    HTTPURLResponse(url: LocalServer.url, statusCode: status, httpVersion: nil, headerFields: nil)!
}

private func json(_ object: Any) -> Data {
    try! JSONSerialization.data(withJSONObject: object)
}

private func summaryJSON(id: String = taskID, screenCount: Int = 2) -> [String: Any] {
    [
        "id": id,
        "savedAt": "2100-03-04T05:06:07.000Z",
        "summary": "Use a map",
        "detectedContentType": "coding_problem",
        "screenCount": screenCount,
    ]
}

private func taskJSON(explanation: String = "", screens: [[String: String]] = [["file": "screen-1.jpg", "mimeType": "image/jpeg"]]) -> [String: Any] {
    [
        "id": taskID,
        "createdAt": "2100-03-04T05:00:00.000Z",
        "savedAt": "2100-03-04T05:06:07.000Z",
        "summary": "Use a map",
        "question": "Two sum",
        "solution": "Remember each number.",
        "codeSnippet": "return []",
        "timeComplexity": "O(n)",
        "spaceComplexity": "O(n)",
        "detectedContentType": "coding_problem",
        "explanation": explanation,
        "screens": screens,
    ]
}

private func summary(screenCount: Int = 2) throws -> SavedTaskSummary {
    try #require(try SavedTasks.parseList(json(["tasks": [summaryJSON(screenCount: screenCount)]]), response: reply(status: 200)).first)
}

private func task(explanation: String = "", screens: [[String: String]] = [["file": "screen-1.jpg", "mimeType": "image/jpeg"]]) throws -> SavedTask {
    try SavedTasks.parseTask(json(taskJSON(explanation: explanation, screens: screens)), response: reply(status: 200))
}

private func page(_ saved: SavedTasksState, recent: [QARecord] = []) -> [HistoryLine] {
    HistoryPage.lines(saved: saved, recent: recent, timeZone: utc, locale: english)
}

@Suite("Saved task requests")
struct SavedTaskRequestTests {
    @Test func test_listRequest_getsTheSavedTasks() {
        let request = SavedTasks.listRequest()
        #expect(request.url?.absoluteString == "http://localhost/api/saved" && request.httpMethod == "GET")
    }

    @Test func test_taskRequest_getsOneSavedTask() {
        let request = SavedTasks.taskRequest(id: taskID)
        #expect(request.url?.absoluteString == "http://localhost/api/saved/\(taskID)" && request.httpMethod == "GET")
    }

    @Test func test_screenRequest_getsTheNumberedScreen() {
        let request = SavedTasks.screenRequest(id: taskID, number: 2)
        #expect(request.url?.absoluteString == "http://localhost/api/saved/\(taskID)/screens/2")
    }

    @Test func test_deleteRequest_usesDelete() {
        let request = SavedTasks.deleteRequest(id: taskID)
        #expect(request.url?.absoluteString == "http://localhost/api/saved/\(taskID)" && request.httpMethod == "DELETE")
    }
}

@Suite("Saved task replies")
struct SavedTaskReplyTests {
    @Test func test_parseList_readsEachSavedTask() throws {
        #expect(try summary().summary == "Use a map")
    }

    @Test func test_parseList_whenNothingIsSaved_isEmpty() throws {
        #expect(try SavedTasks.parseList(json(["tasks": []]), response: reply(status: 200)).isEmpty)
    }

    @Test func test_parseList_whenAFieldIsMissing_throwsInvalidResponse() {
        #expect(throws: LocalServer.ServerError.invalidResponse) {
            try SavedTasks.parseList(json(["tasks": [["id": taskID]]]), response: reply(status: 200))
        }
    }

    @Test func test_parseList_whenTheServerRefuses_throwsItsMessage() {
        #expect(throws: LocalServer.ServerError.http(403, "Only the Mac running the server can do this.")) {
            try SavedTasks.parseList(json(["error": "Only the Mac running the server can do this."]), response: reply(status: 403))
        }
    }

    @Test func test_parseTask_readsTheExplanation() throws {
        #expect(try task(explanation: "Idea: remember numbers.").explanation == "Idea: remember numbers.")
    }

    @Test func test_parseTask_readsTheScreensInOrder() throws {
        let screens = [["file": "screen-1.jpg", "mimeType": "image/jpeg"], ["file": "screen-2.jpg", "mimeType": "image/jpeg"]]
        #expect(try task(screens: screens).screens.map(\.file) == ["screen-1.jpg", "screen-2.jpg"])
    }

    @Test func test_parseTask_whenNotFound_throwsTheServerMessage() {
        #expect(throws: LocalServer.ServerError.http(404, "No saved task with that id.")) {
            try SavedTasks.parseTask(json(["error": "No saved task with that id."]), response: reply(status: 404))
        }
    }

    @Test func test_parseTask_whenTheBodyIsNotJSON_throwsInvalidResponse() {
        #expect(throws: LocalServer.ServerError.invalidResponse) {
            try SavedTasks.parseTask(Data("<html>".utf8), response: reply(status: 200))
        }
    }

    @Test func test_savedTask_analysisKeepsTheCode() throws {
        #expect(try task().analysis.codeSnippet == "return []")
    }

    @Test func test_savedTask_analysisKeepsTheID() throws {
        #expect(try task().analysis.id == taskID)
    }

    @Test func test_parseScreen_returnsTheImageBytes() throws {
        let jpeg = Data([0xFF, 0xD8, 0x01])
        #expect(try SavedTasks.parseScreen(jpeg, response: reply(status: 200)) == jpeg)
    }

    @Test func test_parseScreen_whenNotFound_throws() {
        #expect(throws: LocalServer.ServerError.http(404, "No saved task with that id.")) {
            try SavedTasks.parseScreen(json(["error": "No saved task with that id."]), response: reply(status: 404))
        }
    }

    @Test func test_parseDelete_whenDeleted_doesNotThrow() throws {
        try SavedTasks.parseDelete(Data(), response: reply(status: 204))
    }

    @Test func test_parseDelete_whenNotFound_throws() {
        #expect(throws: LocalServer.ServerError.http(404, "No saved task with that id.")) {
            try SavedTasks.parseDelete(json(["error": "No saved task with that id."]), response: reply(status: 404))
        }
    }
}

@Suite("History links")
struct HistoryLinkTests {
    @Test(arguments: [HistoryLink.open(taskID), .back, .delete(taskID), .copy(taskID)])
    func test_historyLink_survivesTheRoundTripThroughItsURL(link: HistoryLink) {
        #expect(HistoryLink(url: link.url) == link)
    }

    @Test func test_historyLink_fromAWebURL_isNil() {
        #expect(HistoryLink(url: URL(string: "https://example.com/open/\(taskID)")!) == nil)
    }

    @Test func test_historyLink_openWithoutAnID_isNil() {
        #expect(HistoryLink(url: URL(string: "ih-history://open")!) == nil)
    }

    @Test func test_historyLink_copyWithoutAnID_isNil() {
        #expect(HistoryLink(url: URL(string: "ih-history://copy")!) == nil)
    }

    @Test func test_historyLink_copyURL_namesTheTask() {
        #expect(HistoryLink.copy(taskID).url.absoluteString == "ih-history://copy/\(taskID)")
    }

    @Test func test_historyLink_withAnUnknownAction_isNil() {
        #expect(HistoryLink(url: URL(string: "ih-history://share/\(taskID)")!) == nil)
    }
}

@Suite("History page")
struct HistoryPageTests {
    @Test func test_lines_startWithTheSavedTasksHeading() {
        #expect(page(.loading).first == .heading("Saved tasks"))
    }

    @Test func test_lines_whileLoading_sayLoading() {
        #expect(page(.loading).contains(.text("Loading…")))
    }

    @Test func test_lines_whenTheServerIsNotRunning_sayHowToStartIt() {
        let lines = page(.serverNotRunning)
        #expect(lines.contains { if case .text(let text) = $0 { return text.contains("make start") } else { return false } })
    }

    @Test func test_lines_whenLoadingFailed_showTheReason() {
        #expect(page(.failed("Server error 500.")).contains(.text("Could not load saved tasks: Server error 500.")))
    }

    @Test func test_lines_whenNothingIsSaved_sayHowToSave() {
        #expect(page(.loaded([])).contains(.text("Nothing saved yet. On the phone, tap Save under an answer.")))
    }

    @Test func test_lines_linkEachSavedTaskToItsDetail() throws {
        let saved = try summary()
        let label = "Mar 4, 2100 at 5:06 AM · Use a map · 2 screens"
        #expect(page(.loaded([saved])).contains(.link(label, .open(taskID))))
    }

    @Test func test_listLabel_namesOneScreenInTheSingular() throws {
        #expect(HistoryPage.listLabel(try summary(screenCount: 1), timeZone: utc, locale: english).hasSuffix("· 1 screen"))
    }

    @Test func test_listLabel_withoutScreens_leavesTheCountOut() throws {
        #expect(HistoryPage.listLabel(try summary(screenCount: 0), timeZone: utc, locale: english) == "Mar 4, 2100 at 5:06 AM · Use a map")
    }

    @Test func test_lines_includeTheRecentMacCapturesHeading() {
        #expect(page(.loading).contains(.heading("Recent Mac captures")))
    }

    @Test func test_lines_withoutMacCaptures_sayHowToCapture() {
        #expect(page(.loading).contains(.text("No Mac captures yet. Capture with ⌥⇧S from the menu bar.")))
    }

    @Test func test_lines_showRecentMacCapturesNumbered() {
        let recent = [QARecord(id: "a", at: "t", q: "Two sum", a: "return []")]
        #expect(page(.loading, recent: recent).contains(.text("1. Q: Two sum\nA: return []")))
    }

    @Test func test_detailLoadingLines_offerTheWayBackWhileLoading() {
        #expect(HistoryPage.detailLoadingLines() == [.link("← Back to history", .back), .text("Loading…")])
    }

    @Test func test_detailLines_startWithTheBackLink() throws {
        #expect(HistoryPage.detailLines(try task(), timeZone: utc, locale: english).first == .link("← Back to history", .back))
    }

    @Test func test_detailLines_showEachScreenBeforeTheAnswer() throws {
        let screens = [["file": "screen-1.jpg", "mimeType": "image/jpeg"], ["file": "screen-2.jpg", "mimeType": "image/jpeg"]]
        let lines = HistoryPage.detailLines(try task(screens: screens), timeZone: utc, locale: english)
        let screenIndexes = [1, 2].compactMap { lines.firstIndex(of: .screen($0)) }
        let answerIndex = try #require(lines.firstIndex { if case .text(let text) = $0 { return text.hasPrefix("Use a map") } else { return false } })
        #expect(screenIndexes.count == 2 && screenIndexes.allSatisfy { $0 < answerIndex })
    }

    @Test func test_detailLines_showTheAnswerLikeTheResultsWindow() throws {
        let saved = try task(explanation: "Idea: remember numbers.")
        let expected = ResultsText.compose(analysis: saved.analysis, explanation: "Idea: remember numbers.", showSolution: true)
        #expect(HistoryPage.detailLines(saved, timeZone: utc, locale: english).contains(.text(expected)))
    }

    @Test func test_detailLines_withoutAnExplanation_leaveTheExplanationOut() throws {
        let lines = HistoryPage.detailLines(try task(), timeZone: utc, locale: english)
        #expect(!lines.contains { if case .text(let text) = $0 { return text.contains(ResultsText.explanationHeading) } else { return false } })
    }

    @Test func test_detailLines_endWithTheDeleteLink() throws {
        #expect(HistoryPage.detailLines(try task(), timeZone: utc, locale: english).last == .link("Delete this saved task", .delete(taskID)))
    }

    @Test func test_detailLines_offerToCopyTheTaskRightBeforeDelete() throws {
        let lines = HistoryPage.detailLines(try task(), timeZone: utc, locale: english)
        #expect(lines.suffix(2).first == .link("Copy as text", .copy(taskID)))
    }

    @Test func test_detailLines_onceCopied_sayCopied() throws {
        let lines = HistoryPage.detailLines(try task(), copied: true, timeZone: utc, locale: english)
        #expect(lines.contains(.link("Copied ✓", .copy(taskID))))
    }

    @Test func test_detailLines_onceCopied_stillEndWithTheDeleteLink() throws {
        let lines = HistoryPage.detailLines(try task(), copied: true, timeZone: utc, locale: english)
        #expect(lines.last == .link("Delete this saved task", .delete(taskID)))
    }

    @Test func test_copiedText_isTheAnswerAsShownWithItsExplanation() throws {
        let saved = try task(explanation: "Idea: remember numbers.")
        let shown = ResultsText.compose(analysis: saved.analysis, explanation: "Idea: remember numbers.", showSolution: true)
        #expect(HistoryPage.copiedText(saved) == shown)
    }

    @Test func test_copiedText_withoutAnExplanation_leavesTheExplanationHeadingOut() throws {
        #expect(!HistoryPage.copiedText(try task()).contains(ResultsText.explanationHeading))
    }

    @Test func test_copiedText_includesTheCode() throws {
        #expect(HistoryPage.copiedText(try task()).contains("Code\nreturn []"))
    }

    @Test func test_copiedText_isTheTextTheDetailPageShows() throws {
        let saved = try task(explanation: "Idea.")
        #expect(HistoryPage.detailLines(saved, timeZone: utc, locale: english).contains(.text(HistoryPage.copiedText(saved))))
    }

    @Test func test_savedDate_whenNotADate_showsTheTextAsIs() {
        #expect(HistoryPage.savedDate("yesterday", timeZone: utc, locale: english) == "yesterday")
    }
}
