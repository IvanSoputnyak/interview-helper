import Foundation
import InterviewHelperCore

/// Where the app's AI work goes: the server on this Mac when `make start` runs (it uses the OpenAI key in .env, so
/// nothing needs typing), otherwise OpenAI directly with a key saved in Settings.
@MainActor
enum AIRouter {
    static func analyze(
        screenshotPng: Data,
        prompt: String,
        settings: ModelSettings,
        onRetry: @escaping RetryObserver
    ) async throws -> ScreenAnalysis {
        try await LocalServer.serverFirst(
            LocalServer.analyzeRequest(screenshotPng: screenshotPng, prompt: prompt),
            parse: LocalServer.parseAnalysis
        ) { apiKey in
            try await OpenAIAnalyzer.analyze(
                screenshotPng: screenshotPng,
                prompt: prompt,
                apiKey: apiKey,
                model: settings.model,
                reasoningEffort: settings.reasoningEffort,
                onRetry: onRetry
            )
        }
    }

    static func improve(
        current: ScreenAnalysis,
        settings: ModelSettings,
        onRetry: @escaping RetryObserver
    ) async throws -> ScreenAnalysis {
        try await LocalServer.serverFirst(LocalServer.improveRequest(analysisId: current.id), parse: LocalServer.parseAnalysis) { apiKey in
            try await OpenAIAnalyzer.improve(
                current: current,
                apiKey: apiKey,
                model: settings.model,
                reasoningEffort: settings.reasoningEffort,
                onRetry: onRetry
            )
        }
    }

    static func explain(
        current: ScreenAnalysis,
        settings: ModelSettings,
        onRetry: @escaping RetryObserver
    ) async throws -> String {
        try await LocalServer.serverFirst(LocalServer.explainRequest(analysisId: current.id), parse: LocalServer.parseExplanation) { apiKey in
            try await OpenAIAnalyzer.explain(
                current: current,
                apiKey: apiKey,
                model: settings.model,
                reasoningEffort: settings.reasoningEffort,
                onRetry: onRetry
            )
        }
    }

    /// Tells the server the model and effort chosen in Settings, so the phone uses them too. If the server is not
    /// running, nothing is lost: it is sent again at the next launch and the next Save.
    static func sendSettingsToServer(_ settings: ModelSettings) {
        Task {
            _ = try? await URLSession.shared.data(for: LocalServer.settingsRequest(settings))
        }
    }
}
