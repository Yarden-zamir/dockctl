// Finds Dock icons through the Accessibility API. Runs off the main thread; never prompts for
// Accessibility and never touches the Dock's visibility.
//
// Frames stay in the AX/Quartz global space (origin at the top-left of the primary display, y down).
// CGDisplayBounds uses the same space, so visibility is checked here without AppKit.

import AppKit
import ApplicationServices
import CoreGraphics

enum DockOrientation: String, Sendable {
    case bottom, left, right
}

struct DockGeometry: Sendable {
    var axTrusted: Bool
    var dockFound: Bool
    var orientation: DockOrientation
    /// AX frame of the requested app's icon, when it matched and is on screen.
    var target: CGRect?
    /// AX frames of the requested slots that matched and are on screen, keyed by slot number.
    var slotFrames: [Int: CGRect]
    var matchedCount: Int
    var fallbackReason: String?
}

private struct DockItem {
    var title: String?
    var path: String?
    var frame: CGRect
}

/// Normalizes a file path or file URL for comparison: no trailing slash, standardized, case-folded.
func normalizedPath(_ raw: String) -> String? {
    var value = raw
    if value.hasPrefix("file://"), let url = URL(string: value) {
        value = url.path
    }
    guard value.hasPrefix("/") else { return nil }
    let standardized = URL(fileURLWithPath: value).standardizedFileURL.path
    var trimmed = standardized
    while trimmed.count > 1, trimmed.hasSuffix("/") { trimmed.removeLast() }
    return trimmed.lowercased()
}

final class DockLocator: @unchecked Sendable {
    static let axTimeout: Float = 0.15
    private let lock = NSLock()
    private var cachedPid: pid_t = 0
    private var cachedApp: AXUIElement?

    private func dockElement() -> (pid_t, AXUIElement)? {
        guard let dock = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.dock").first else {
            return nil
        }
        let pid = dock.processIdentifier
        lock.lock()
        defer { lock.unlock() }
        if pid != cachedPid || cachedApp == nil {
            let element = AXUIElementCreateApplication(pid)
            AXUIElementSetMessagingTimeout(element, Self.axTimeout)
            cachedPid = pid
            cachedApp = element
        }
        return (pid, cachedApp!)
    }

    static func orientation() -> DockOrientation {
        let value = CFPreferencesCopyAppValue("orientation" as CFString, "com.apple.dock" as CFString) as? String
        return DockOrientation(rawValue: value ?? "bottom") ?? .bottom
    }

    private func items() -> (items: [DockItem], error: String?) {
        guard let (_, app) = dockElement() else { return ([], "dock-not-running") }
        var children: CFTypeRef?
        let status = AXUIElementCopyAttributeValue(app, kAXChildrenAttribute as CFString, &children)
        guard status == .success, let lists = children as? [AXUIElement] else {
            return ([], "ax-error:\(status.rawValue)")
        }
        var result: [DockItem] = []
        let attributes = [kAXSubroleAttribute, kAXTitleAttribute, kAXURLAttribute, kAXPositionAttribute, kAXSizeAttribute] as CFArray
        for list in lists {
            var listChildren: CFTypeRef?
            guard AXUIElementCopyAttributeValue(list, kAXChildrenAttribute as CFString, &listChildren) == .success,
                  let elements = listChildren as? [AXUIElement] else { continue }
            for element in elements {
                var values: CFArray?
                guard AXUIElementCopyMultipleAttributeValues(element, attributes, [], &values) == .success,
                      let array = values as? [Any], array.count == 5 else { continue }
                guard (array[0] as? String) == "AXApplicationDockItem" else { continue }
                var origin = CGPoint.zero
                var size = CGSize.zero
                guard CFGetTypeID(array[3] as CFTypeRef) == AXValueGetTypeID(),
                      CFGetTypeID(array[4] as CFTypeRef) == AXValueGetTypeID(),
                      AXValueGetValue(array[3] as! AXValue, .cgPoint, &origin),
                      AXValueGetValue(array[4] as! AXValue, .cgSize, &size) else { continue }
                var path: String?
                if let url = array[2] as? URL {
                    path = url.path
                } else if let text = array[2] as? String {
                    path = text
                }
                result.append(DockItem(title: array[1] as? String, path: path, frame: CGRect(origin: origin, size: size)))
            }
        }
        return (result, nil)
    }

    /// True when `frame` lies fully on some active display: a hidden (auto-hide) Dock reports icons off screen.
    static func isOnScreen(_ frame: CGRect) -> Bool {
        guard frame.width > 1, frame.height > 1 else { return false }
        var count: UInt32 = 0
        guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else { return false }
        var displays = [CGDirectDisplayID](repeating: 0, count: Int(count))
        guard CGGetActiveDisplayList(count, &displays, &count) == .success else { return false }
        return displays.prefix(Int(count)).contains { CGDisplayBounds($0).insetBy(dx: -2, dy: -2).contains(frame) }
    }

    /// Matches each slot to one Dock item: by file path first, then by a title that only one item has.
    /// Never by position: the plist's slot order and the Dock's AX children differ (running apps, folders).
    private static func match(_ slot: SlotInfo, in items: [DockItem], taken: Set<Int>) -> Int? {
        if let wanted = slot.path.flatMap(normalizedPath) {
            let byPath = items.indices.filter { !taken.contains($0) && items[$0].path.flatMap(normalizedPath) == wanted }
            if byPath.count == 1 { return byPath[0] }
            if byPath.count > 1 { return nil }
        }
        let name = slot.name.lowercased()
        guard !name.isEmpty else { return nil }
        let byTitle = items.indices.filter { items[$0].title?.lowercased() == name }
        if byTitle.count == 1, !taken.contains(byTitle[0]) { return byTitle[0] }
        return nil
    }

    func locate(target: SlotInfo?, slots: [SlotInfo]) -> DockGeometry {
        let trusted = AXIsProcessTrusted()
        var geometry = DockGeometry(
            axTrusted: trusted, dockFound: false, orientation: Self.orientation(),
            target: nil, slotFrames: [:], matchedCount: 0, fallbackReason: nil)
        guard trusted else {
            geometry.dockFound = dockElement() != nil
            geometry.fallbackReason = "accessibility-not-granted"
            return geometry
        }
        let (items, error) = items()
        geometry.dockFound = error != "dock-not-running"
        if let error {
            geometry.fallbackReason = error
            return geometry
        }
        var taken = Set<Int>()
        var hidden = false
        for slot in slots {
            guard let index = Self.match(slot, in: items, taken: taken) else { continue }
            taken.insert(index)
            geometry.matchedCount += 1
            if Self.isOnScreen(items[index].frame) {
                geometry.slotFrames[slot.slot] = items[index].frame
            } else {
                hidden = true
            }
        }
        if let target {
            if let frame = geometry.slotFrames[target.slot], slots.contains(where: { $0.slot == target.slot && $0.path == target.path }) {
                geometry.target = frame
            } else if let index = Self.match(target, in: items, taken: []) {
                if Self.isOnScreen(items[index].frame) {
                    geometry.target = items[index].frame
                } else {
                    hidden = true
                }
            }
            if geometry.target == nil {
                geometry.fallbackReason = hidden ? "dock-hidden" : "no-match"
            }
        } else if hidden && geometry.slotFrames.isEmpty {
            geometry.fallbackReason = "dock-hidden"
        } else if !slots.isEmpty && geometry.matchedCount == 0 {
            geometry.fallbackReason = "no-match"
        }
        return geometry
    }
}
