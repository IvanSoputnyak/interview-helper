import Foundation
import InterviewHelperCore

/// "Share to phone": while on, captures the screen under the mouse a few times a second and sends it to the server
/// on this Mac when it changed. Each frame waits for the previous one, so a slow moment never builds a backlog.
@MainActor
final class PhoneSharing {
    private(set) var status: PhoneShare.Status = .off {
        didSet { onStatusChange(status) }
    }
    private let onStatusChange: (PhoneShare.Status) -> Void
    private var loop: Task<Void, Never>?
    private var lastSentFrame: Data?
    private var lastSentAt = ContinuousClock.now

    var isOn: Bool { loop != nil }

    init(onStatusChange: @escaping (PhoneShare.Status) -> Void) {
        self.onStatusChange = onStatusChange
    }

    func start() {
        guard loop == nil else { return }
        lastSentFrame = nil
        status = .live
        loop = Task { [weak self] in
            while !Task.isCancelled {
                await self?.sendFrame()
                try? await Task.sleep(for: PhoneShare.frameInterval)
            }
        }
    }

    /// Clears the picture on phones once the last frame is done, so that frame cannot arrive after the stop.
    /// Returns the task sending the stop (quit waits for it; both requests give up after a few seconds), or nil
    /// when sharing was already off.
    @discardableResult
    func stop() -> Task<Void, Never>? {
        guard let loop else { return nil }
        self.loop = nil
        loop.cancel()
        status = .off
        return Task {
            await loop.value
            _ = try? await URLSession.shared.data(for: PhoneShare.stopRequest())
        }
    }

    private func sendFrame() async {
        let jpeg: Data
        do {
            jpeg = try await ScreenCapture.captureJPEGUnderCursor()
        } catch {
            show(.captureFailed)
            return
        }
        guard PhoneShare.shouldSend(jpeg, lastSent: lastSentFrame, timeSinceLastSend: lastSentAt.duration(to: .now)) else {
            return
        }
        do {
            let (_, response) = try await URLSession.shared.data(for: PhoneShare.frameRequest(jpeg: jpeg))
            let accepted = (response as? HTTPURLResponse)?.statusCode == 204
            if accepted {
                // Only a frame the server took counts, so a failed one is retried at the next capture.
                lastSentFrame = jpeg
                lastSentAt = .now
            }
            show(accepted ? .live : .serverUnreachable)
        } catch {
            show(.serverUnreachable)
        }
    }

    /// Ignores results that arrive after sharing was turned off, so the widget never flips back on by itself.
    private func show(_ newStatus: PhoneShare.Status) {
        guard isOn, !Task.isCancelled else { return }
        status = newStatus
    }
}
