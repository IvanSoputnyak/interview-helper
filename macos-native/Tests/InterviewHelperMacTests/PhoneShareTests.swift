import Foundation
import Testing
@testable import InterviewHelperCore

@Suite("Share to phone requests")
struct PhoneShareRequestTests {
    @Test func test_frameRequest_postsToFrameEndpointOnThisMac() {
        let request = PhoneShare.frameRequest(jpeg: Data([0xFF, 0xD8]))
        #expect(request.url?.absoluteString == "http://localhost/api/frame")
    }

    @Test func test_frameRequest_usesPost() {
        #expect(PhoneShare.frameRequest(jpeg: Data([0xFF, 0xD8])).httpMethod == "POST")
    }

    @Test func test_frameRequest_declaresJPEG() {
        let request = PhoneShare.frameRequest(jpeg: Data([0xFF, 0xD8]))
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "image/jpeg")
    }

    @Test func test_frameRequest_sendsTheFrameAsTheBody() {
        let jpeg = Data([0xFF, 0xD8, 0x01, 0x02])
        #expect(PhoneShare.frameRequest(jpeg: jpeg).httpBody == jpeg)
    }

    @Test func test_frameRequest_givesUpQuicklyInsteadOfQueueing() {
        #expect(PhoneShare.frameRequest(jpeg: Data([0xFF])).timeoutInterval == LocalServer.quickRequestTimeout)
    }

    @Test func test_stopRequest_postsToStopEndpointOnThisMac() {
        let request = PhoneShare.stopRequest()
        #expect(request.url?.absoluteString == "http://localhost/api/frame/stop")
    }

    @Test func test_stopRequest_usesPostWithoutBody() {
        let request = PhoneShare.stopRequest()
        #expect(request.httpMethod == "POST" && request.httpBody == nil)
    }
}

@Suite("Share to phone: send only changed frames")
struct PhoneShareSendTests {
    private let frame = Data([0xFF, 0xD8, 0x01])
    private let changedFrame = Data([0xFF, 0xD8, 0x02])

    @Test func test_shouldSend_whenNothingSentYet_sends() {
        #expect(PhoneShare.shouldSend(frame, lastSent: nil, timeSinceLastSend: .zero))
    }

    @Test func test_shouldSend_whenScreenChanged_sendsAtOnce() {
        #expect(PhoneShare.shouldSend(changedFrame, lastSent: frame, timeSinceLastSend: .zero))
    }

    @Test func test_shouldSend_whenScreenUnchangedRecently_skips() {
        #expect(!PhoneShare.shouldSend(frame, lastSent: frame, timeSinceLastSend: .milliseconds(1999)))
    }

    @Test func test_shouldSend_whenScreenUnchangedForTheResendInterval_sendsToStayLive() {
        #expect(PhoneShare.shouldSend(frame, lastSent: frame, timeSinceLastSend: PhoneShare.unchangedResendInterval))
    }

    @Test func test_unchangedResendInterval_isWellUnderThePhonesStaleWarning() {
        let phoneStaleWarning: Duration = .seconds(5)  // public/viewer.js STALE_FRAME_MS
        #expect(PhoneShare.unchangedResendInterval * 2 <= phoneStaleWarning)
    }

    @Test func test_frameInterval_isUnderHalfASecondSoSwitchesFeelInstant() {
        #expect(PhoneShare.frameInterval < .milliseconds(500))
    }
}

@Suite("Share to phone status")
struct PhoneShareStatusTests {
    @Test func test_statusText_whenOff_saysOff() {
        #expect(PhoneShare.Status.off.statusText == "Phone · Off")
    }

    @Test func test_statusText_whenLive_namesThePhoneAddress() {
        #expect(PhoneShare.Status.live.statusText.contains("h.local"))
    }

    @Test func test_statusText_whenServerUnreachable_saysToRunMakeStart() {
        #expect(PhoneShare.Status.serverUnreachable.statusText.contains("make start"))
    }

    @Test func test_statusText_whenCaptureFailed_pointsToScreenRecordingPermission() {
        #expect(PhoneShare.Status.captureFailed.statusText.contains("Screen Recording"))
    }

    @Test func test_iconLook_whenOff_isTheNormalIcon() {
        #expect(PhoneShare.Status.off.iconLook == .normal)
    }

    @Test func test_iconLook_whenLive_isTheSharingIcon() {
        #expect(PhoneShare.Status.live.iconLook == .sharing)
    }

    @Test func test_iconLook_whenServerUnreachable_isTheProblemIcon() {
        #expect(PhoneShare.Status.serverUnreachable.iconLook == .problem)
    }

    @Test func test_iconLook_whenCaptureFailed_isTheProblemIcon() {
        #expect(PhoneShare.Status.captureFailed.iconLook == .problem)
    }
}
