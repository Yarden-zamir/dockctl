// The panel, its pre-warmed WebKit page and the show/dismiss state machine.
//
// One HTML document is loaded once and reused. Every show passes its state as a JSON string
// argument to `window.dockHud.render`, so names and CSS are data and never become code.
// A monotonically increasing sequence number orders requests: stale AX results, renders and
// dismiss timers that belong to an older request do nothing.

import AppKit
import SwiftUI
import WebKit

final class HUDPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

private struct LocalOnlyNavigation: WebPage.NavigationDeciding {
    mutating func decidePolicy(
        for action: WebPage.NavigationAction, preferences: inout WebPage.NavigationPreferences
    ) async -> WKNavigationActionPolicy {
        let url = action.request.url?.absoluteString ?? "about:blank"
        return url == "about:blank" ? .allow : .cancel
    }
}

struct Layout {
    var panelFrame: CGRect
    var orientation: String
    var anchor: CGPoint
    /// Slot number → centre along the strip's axis, in panel CSS pixels.
    var centers: [Int: Double]
}

@MainActor
final class HUDController {
    static let bandHeight: CGFloat = 240
    static let sideWidth: CGFloat = 560
    static let gap: CGFloat = 6
    /// The panel reaches this far past the pointer tip, so shadows that fall toward the Dock are not clipped.
    static let overscan: CGFloat = 24
    static let fadeMs: Double = 140
    /// Seconds after the last request, more than any HUD stays up (`Limits.durationRange`).
    static let untrustedLife: Double = 70

    private let panel: HUDPanel
    private let page: WebPage
    private let locator = DockLocator()
    private let axQueue = DispatchQueue(label: "dockctl.hud.ax", qos: .userInteractive)
    private let debug: Bool

    private var ready = false
    private var pending: HUDRequest?
    private var sequence: UInt64 = 0
    private var dismissWork: DispatchWorkItem?
    private var leaveWork: DispatchWorkItem?
    private let leave: @MainActor () -> Void

    private struct CSSFile {
        var path: String
        var modified: Date
        var size: Int
        var css: String
    }
    private var cssCache: CSSFile?
    /// The custom CSS currently in the page ("" = none), so unchanged CSS is not resent.
    private var cssInPage = ""

    init(debug: Bool, leave: @escaping @MainActor () -> Void) {
        self.debug = debug
        self.leave = leave
        var configuration = WebPage.Configuration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.loadsSubresources = false
        configuration.upgradeKnownHostsToHTTPS = false
        page = WebPage(configuration: configuration, navigationDecider: LocalOnlyNavigation())

        panel = HUDPanel(
            contentRect: CGRect(x: 0, y: 0, width: 640, height: Self.bandHeight),
            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.ignoresMouseEvents = true
        panel.hidesOnDeactivate = false
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.isReleasedWhenClosed = false
        panel.animationBehavior = .none
        panel.isMovable = false

        let host = NSHostingView(
            rootView: WebView(page)
                .webViewContentBackground(.hidden)
                .scrollEdgeEffectHidden(true, for: .all)
                .scrollDisabled(true))
        host.sizingOptions = []
        host.autoresizingMask = [.width, .height]
        panel.contentView = host

        load()
        leaveUnlessTrusted()
    }

    private func log(_ message: @autoclosure () -> String) {
        if debug { FileHandle.standardError.write(Data("dockctl-hud: \(message())\n".utf8)) }
    }

    private func load() {
        let started = Date()
        Task { @MainActor in
            do {
                for try await event in page.load(html: hudHTML, baseURL: URL(string: "about:blank")!) where event == .finished {
                    break
                }
            } catch {
                log("page load failed: \(error)")
            }
            ready = true
            log("page ready in \(Int(Date().timeIntervalSince(started) * 1000))ms")
            if let request = pending {
                pending = nil
                show(request)
            }
        }
    }

    /// Accessibility comes from the app that started us. One without it must not keep the place of a
    /// helper that another app would start with it, so we leave once nobody has asked for a while.
    private func leaveUnlessTrusted() {
        leaveWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            MainActor.assumeIsolated {
                guard let self, !AXIsProcessTrusted() else { return }
                self.log("leaving: no Accessibility access")
                self.leave()
            }
        }
        leaveWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.untrustedLife, execute: work)
    }

    // MARK: Show

    func show(_ request: HUDRequest) {
        sequence &+= 1
        let current = sequence
        leaveUnlessTrusted()
        dismissWork?.cancel()
        dismissWork = nil
        guard ready else {
            pending = request  // keep only the latest; it renders as soon as the page loads
            return
        }
        let received = Date()
        let target = request.target
        let slots = request.slots ?? []
        axQueue.async { [locator] in
            let geometry = locator.locate(target: target, slots: slots)
            DispatchQueue.main.async {
                MainActor.assumeIsolated { self.present(request, geometry, current, received) }
            }
        }
    }

    private func present(_ request: HUDRequest, _ geometry: DockGeometry, _ current: UInt64, _ received: Date) {
        guard current == sequence else { return }  // a newer request is on its way
        let axDone = Date()
        let layout = Self.layout(for: geometry, slots: request.slots ?? [])
        var theme = Theme(rawValue: request.theme ?? "") ?? .glassPill
        var css = ""
        if theme == .custom {
            if let loaded = customCSS(at: request.customCssPath) {
                css = loaded
            } else {
                theme = .glassPill
            }
        }
        let selected = request.slot ?? 0
        var state: [String: Any] = [
            "seq": current,
            "theme": theme.rawValue,
            "orientation": layout.orientation,
            "slot": selected,
            "name": request.name ?? "",
            "anchor": ["x": layout.anchor.x, "y": layout.anchor.y],
            "aligned": !layout.centers.isEmpty && layout.centers.count == (request.slots ?? []).count,
            "reduceMotion": NSWorkspace.shared.accessibilityDisplayShouldReduceMotion,
            "slots": (request.slots ?? []).map { slot -> [String: Any] in
                var item: [String: Any] = ["slot": slot.slot, "name": slot.name, "selected": slot.slot == selected]
                if let center = layout.centers[slot.slot] { item["center"] = center }
                return item
            },
        ]
        if css != cssInPage {
            state["customCss"] = css
            cssInPage = css
        }
        guard let json = try? JSONSerialization.data(withJSONObject: state),
              let text = String(data: json, encoding: .utf8) else { return }

        if panel.frame != layout.panelFrame { panel.setFrame(layout.panelFrame, display: false) }
        if !panel.isVisible { panel.orderFrontRegardless() }
        let duration = request.duration
        Task { @MainActor in
            do {
                _ = try await page.callJavaScript("return window.dockHud.render(JSON.parse(state));", arguments: ["state": text])
            } catch {
                log("render failed: \(error)")
            }
            guard current == sequence else { return }
            let now = Date()
            log("show seq=\(current) ax=\(Int(axDone.timeIntervalSince(received) * 1000))ms render=\(Int(now.timeIntervalSince(axDone) * 1000))ms total=\(Int(now.timeIntervalSince(received) * 1000))ms orientation=\(layout.orientation) reason=\(geometry.fallbackReason ?? "-")")
            scheduleDismiss(current, after: duration)
        }
    }

    private func scheduleDismiss(_ current: UInt64, after milliseconds: Double) {
        dismissWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            MainActor.assumeIsolated { self?.hide(current) }
        }
        dismissWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + milliseconds / 1000, execute: work)
    }

    private func hide(_ current: UInt64) {
        guard current == sequence else { return }
        let fade = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : Self.fadeMs
        Task { @MainActor in
            _ = try? await page.callJavaScript("return window.dockHud.hide(seq);", arguments: ["seq": current])
            try? await Task.sleep(for: .milliseconds(Int(fade) + 40))
            // Ordering out a faded (fully transparent) page is invisible, and frees the window server.
            if current == sequence { panel.orderOut(nil) }
        }
    }

    // MARK: Custom CSS

    /// Reads the custom stylesheet, reusing the cached text until the path, size or mtime changes.
    private func customCSS(at rawPath: String?) -> String? {
        guard let rawPath, !rawPath.isEmpty else { return nil }
        let path = (rawPath as NSString).expandingTildeInPath
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: path),
              (attributes[.type] as? FileAttributeType) == .typeRegular,
              let size = (attributes[.size] as? NSNumber)?.intValue, size <= Limits.maxCSS,
              let modified = attributes[.modificationDate] as? Date else {
            log("custom CSS unavailable: \(path)")
            return nil
        }
        if let cache = cssCache, cache.path == path, cache.size == size, cache.modified == modified {
            return cache.css
        }
        guard let data = FileManager.default.contents(atPath: path), data.count <= Limits.maxCSS,
              let css = String(data: data, encoding: .utf8) else { return nil }
        cssCache = CSSFile(path: path, modified: modified, size: size, css: css)
        return css
    }

    // MARK: Status

    nonisolated func status(slots: [SlotInfo]) -> [String: Any] {
        let geometry = locator.locate(target: nil, slots: slots)
        var reply: [String: Any] = [
            "ok": true,
            "axTrusted": geometry.axTrusted,
            "dockFound": geometry.dockFound,
            "matchedCount": geometry.matchedCount,
            "visibleCount": geometry.slotFrames.count,
            "orientation": geometry.orientation.rawValue,
            "pid": Int(getpid()),
            "version": hudVersion,
        ]
        if let reason = geometry.fallbackReason { reply["fallbackReason"] = reason }
        return reply
    }

    // MARK: Layout

    /// Screen whose AppKit frame contains `point`, else the primary screen.
    private static func screen(containing point: CGPoint) -> NSScreen? {
        NSScreen.screens.first { $0.frame.contains(point) } ?? NSScreen.screens.first
    }

    static func layout(for geometry: DockGeometry, slots: [SlotInfo]) -> Layout {
        let primaryMaxY = NSScreen.screens.first?.frame.maxY ?? 0
        func appKit(_ r: CGRect) -> CGRect {
            CGRect(x: r.minX, y: primaryMaxY - r.minY - r.height, width: r.width, height: r.height)
        }
        guard let axTarget = geometry.target else { return fallbackLayout() }
        let icon = appKit(axTarget)
        guard let screen = screen(containing: CGPoint(x: icon.midX, y: icon.midY)) else { return fallbackLayout() }
        let bounds = screen.frame
        var frame: CGRect
        var anchor: CGPoint
        var centers: [Int: Double] = [:]
        switch geometry.orientation {
        case .bottom:
            frame = CGRect(x: bounds.minX, y: icon.maxY + gap - overscan, width: bounds.width, height: bandHeight)
            frame.origin.y = min(frame.origin.y, bounds.maxY - bandHeight)
            anchor = CGPoint(x: icon.midX - frame.minX, y: frame.maxY - (icon.maxY + gap))
            for (slot, ax) in geometry.slotFrames { centers[slot] = appKit(ax).midX - frame.minX }
        case .left:
            frame = CGRect(x: icon.maxX + gap - overscan, y: bounds.minY, width: sideWidth, height: bounds.height)
            frame.origin.x = min(frame.origin.x, bounds.maxX - sideWidth)
            anchor = CGPoint(x: icon.maxX + gap - frame.minX, y: frame.maxY - icon.midY)
            for (slot, ax) in geometry.slotFrames { centers[slot] = frame.maxY - appKit(ax).midY }
        case .right:
            frame = CGRect(x: icon.minX - gap + overscan - sideWidth, y: bounds.minY, width: sideWidth, height: bounds.height)
            frame.origin.x = max(frame.origin.x, bounds.minX)
            anchor = CGPoint(x: icon.minX - gap - frame.minX, y: frame.maxY - icon.midY)
            for (slot, ax) in geometry.slotFrames { centers[slot] = frame.maxY - appKit(ax).midY }
        }
        // Only align the strip when every requested slot has an on-screen icon on this display.
        let onScreen = slots.allSatisfy { slot in
            guard let ax = geometry.slotFrames[slot.slot] else { return false }
            let f = appKit(ax)
            return bounds.contains(CGPoint(x: f.midX, y: f.midY))
        }
        if !onScreen { centers = [:] }
        return Layout(panelFrame: frame, orientation: geometry.orientation.rawValue, anchor: anchor, centers: centers)
    }

    /// Bottom centre of the active screen's visible frame (the one under the pointer).
    static func fallbackLayout() -> Layout {
        let screen = Self.screen(containing: NSEvent.mouseLocation) ?? NSScreen.main
        let visible = screen?.visibleFrame ?? CGRect(x: 0, y: 0, width: 1440, height: 900)
        let frame = CGRect(x: visible.minX, y: visible.minY + 16 - overscan, width: visible.width, height: bandHeight)
        return Layout(
            panelFrame: frame, orientation: "fallback", anchor: CGPoint(x: visible.width / 2, y: bandHeight - overscan), centers: [:])
    }
}
