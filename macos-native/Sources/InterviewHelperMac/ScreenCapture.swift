import AppKit
import InterviewHelperCore
import ScreenCaptureKit

@MainActor
enum ScreenCapture {
    enum CaptureError: LocalizedError {
        case noDisplay
        case encodingFailed

        var errorDescription: String? {
            switch self {
            case .noDisplay:
                return "Could not find the display under the cursor."
            case .encodingFailed:
                return "Could not encode the screenshot."
            }
        }
    }

    static func hasPermission() -> Bool {
        CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess()
    }

    /// PNG of the display under the cursor, excluding Interview Helper's own windows, downscaled to `CaptureSizing`.
    static func captureDisplayUnderCursor() async throws -> Data {
        try encode(try await captureImageUnderCursor(), as: .png, properties: [:])
    }

    /// The same capture as a JPEG, much smaller than a PNG, for "Share to phone" (a few frames a second).
    static func captureJPEGUnderCursor() async throws -> Data {
        try encode(
            try await captureImageUnderCursor(),
            as: .jpeg,
            properties: [.compressionFactor: PhoneShare.jpegQuality]
        )
    }

    private static func captureImageUnderCursor() async throws -> CGImage {
        let mousePoint = NSEvent.mouseLocation
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(mousePoint) }) ?? NSScreen.main,
              let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber
        else {
            throw CaptureError.noDisplay
        }
        let displayID = CGDirectDisplayID(number.uint32Value)
        let scale = screen.backingScaleFactor

        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first(where: { $0.displayID == displayID }) else {
            throw CaptureError.noDisplay
        }
        let pid = ProcessInfo.processInfo.processIdentifier
        let ownApps = content.applications.filter { $0.processID == pid }
        let filter = SCContentFilter(display: display, excludingApplications: ownApps, exceptingWindows: [])

        let size = CaptureSizing.fit(
            width: Int((CGFloat(display.width) * scale).rounded()),
            height: Int((CGFloat(display.height) * scale).rounded())
        )
        let config = SCStreamConfiguration()
        config.width = size.width
        config.height = size.height
        config.showsCursor = false

        return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    }

    private static func encode(
        _ image: CGImage,
        as fileType: NSBitmapImageRep.FileType,
        properties: [NSBitmapImageRep.PropertyKey: Any]
    ) throws -> Data {
        guard let data = NSBitmapImageRep(cgImage: image).representation(using: fileType, properties: properties) else {
            throw CaptureError.encodingFailed
        }
        return data
    }
}
