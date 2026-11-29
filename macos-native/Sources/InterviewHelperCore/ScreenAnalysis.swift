import Foundation

public struct ScreenAnalysis: Sendable, Equatable {
    public var id: String
    public var createdAt: String
    public var summary: String
    public var question: String
    public var solution: String
    public var codeSnippet: String
    public var timeComplexity: String
    public var spaceComplexity: String
    public var detectedContentType: String

    public init(
        id: String = UUID().uuidString,
        createdAt: String = ISO8601DateFormatter().string(from: Date()),
        summary: String = "",
        question: String = "",
        solution: String = "",
        codeSnippet: String = "",
        timeComplexity: String = "",
        spaceComplexity: String = "",
        detectedContentType: String = "unknown"
    ) {
        self.id = id
        self.createdAt = createdAt
        self.summary = summary
        self.question = question
        self.solution = solution
        self.codeSnippet = codeSnippet
        self.timeComplexity = timeComplexity
        self.spaceComplexity = spaceComplexity
        self.detectedContentType = detectedContentType
    }

    public static func fromParsedJSON(_ parsed: [String: String], id: String? = nil) -> ScreenAnalysis {
        ScreenAnalysis(
            id: id ?? UUID().uuidString,
            summary: parsed["summary"] ?? "No summary",
            question: nonEmpty(parsed["question"]) ?? parsed["summary"] ?? "",
            solution: parsed["solution"] ?? "",
            codeSnippet: CodeFence.strip(parsed["codeSnippet"] ?? ""),
            timeComplexity: parsed["timeComplexity"] ?? "",
            spaceComplexity: parsed["spaceComplexity"] ?? "",
            detectedContentType: parsed["detectedContentType"] ?? "unknown"
        )
    }

    private static func nonEmpty(_ value: String?) -> String? {
        guard let value, !value.isEmpty else { return nil }
        return value
    }

    /// The question, or the summary when the model left the question empty.
    public var displayQuestion: String {
        question.isEmpty ? summary : question
    }

    /// Field value by schema key; `question` is `displayQuestion`.
    func value(forKey key: String) -> String {
        switch key {
        case "summary": return summary
        case "question": return displayQuestion
        case "solution": return solution
        case "codeSnippet": return codeSnippet
        case "timeComplexity": return timeComplexity
        case "spaceComplexity": return spaceComplexity
        case "detectedContentType": return detectedContentType
        default: return ""
        }
    }

    public var displayText: String {
        """
        \(summary)

        Question
        \(question)

        Solution
        \(solution)

        Code
        \(codeSnippet)

        Time: \(timeComplexity)  Space: \(spaceComplexity)
        """
    }
}

public struct QARecord: Codable, Sendable, Equatable {
    public static let questionMaxChars = 4000
    public static let answerMaxChars = 12000

    public var id: String
    public var at: String
    public var q: String
    public var a: String

    public init(id: String, at: String, q: String, a: String) {
        self.id = id
        self.at = at
        self.q = q
        self.a = a
    }

    public static func from(_ analysis: ScreenAnalysis) -> QARecord {
        QARecord(
            id: analysis.id,
            at: analysis.createdAt,
            q: String(analysis.displayQuestion.prefix(questionMaxChars)),
            a: String((analysis.codeSnippet.isEmpty ? analysis.solution : analysis.codeSnippet).prefix(answerMaxChars))
        )
    }
}
