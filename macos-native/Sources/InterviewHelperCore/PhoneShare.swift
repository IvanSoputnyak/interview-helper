import Foundation

/// "Share to phone" (in the IH menu) sends the screen to the Node server on this Mac (`make start`), which
/// shows it on phones at h.local. These are the requests it sends and the state the menu shows.
public enum PhoneShare {
    /// Pause between frames, matching the browser share page (public/broadcast.js FRAME_INTERVAL_MS).
    public static let frameInterval: Duration = .seconds(1)
    /// Same quality as the browser share page, so a 2048px frame stays well under the server's 3 MB cap.
    public static let jpegQuality = 0.8
    static let jpegContentType = "image/jpeg"

    public enum Status: Equatable, Sendable {
        case off
        case live
        case serverUnreachable
        case captureFailed

        /// The menu's status line for sharing.
        public var statusText: String {
            switch self {
            case .off:
                return "Phone · Off"
            case .live:
                return "Phone · Live at h.local"
            case .serverUnreachable:
                return "Phone · Can't reach the server: run make start (retrying)"
            case .captureFailed:
                return "Phone · Can't capture the screen: check Screen Recording (retrying)"
            }
        }

        /// How the IH menu bar icon looks: outlined when off, solid while sharing, solid with "!" when stuck.
        public var iconLook: IconLook {
            switch self {
            case .off:
                return .normal
            case .live:
                return .sharing
            case .serverUnreachable, .captureFailed:
                return .problem
            }
        }
    }

    public enum IconLook: Equatable, Sendable {
        case normal
        case sharing
        case problem
    }

    /// POST /api/frame with one JPEG frame as the body.
    public static func frameRequest(jpeg: Data) -> URLRequest {
        var request = LocalServer.postRequest(path: "api/frame", timeout: LocalServer.quickRequestTimeout)
        request.setValue(jpegContentType, forHTTPHeaderField: "Content-Type")
        request.httpBody = jpeg
        return request
    }

    /// POST /api/frame/stop: phones drop the picture so an old screen is never shown or analyzed.
    public static func stopRequest() -> URLRequest {
        LocalServer.postRequest(path: "api/frame/stop", timeout: LocalServer.quickRequestTimeout)
    }
}
