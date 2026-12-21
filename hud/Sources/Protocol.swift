// Wire format shared with `dockctl`: one JSON object per line over ~/.cache/dockctl/hud.sock.

import Foundation

struct SlotInfo: Codable, Sendable, Equatable {
    var slot: Int
    var name: String
    var path: String?
}

struct HUDRequest: Codable, Sendable {
    var v: Int
    var action: String
    var slot: Int?
    var name: String?
    var path: String?
    var bundleId: String?
    var slots: [SlotInfo]?
    var theme: String?
    var customCssPath: String?
    var durationMs: Double?
}

enum Limits {
    static let maxLine = 64 * 1024
    static let maxSlots = 64
    static let maxName = 256
    static let maxPath = 4096
    static let maxCSS = 256 * 1024
    static let durationRange: ClosedRange<Double> = 50...60_000
    static let defaultDurationMs: Double = 550
}

enum Theme: String, Sendable, CaseIterable {
    case glassPill = "glass-pill"
    case slotStrip = "slot-strip"
    case neoBrutalist = "neo-brutalist"
    case custom
}

struct ProtocolError: Error {
    let message: String
}

extension HUDRequest {
    static let actions: Set<String> = ["show", "status", "stop"]

    static func decode(_ line: Data) throws -> HUDRequest {
        let request: HUDRequest
        do {
            request = try JSONDecoder().decode(HUDRequest.self, from: line)
        } catch {
            throw ProtocolError(message: "invalid request JSON")
        }
        try request.validate()
        return request
    }

    func validate() throws {
        guard v == 1 else { throw ProtocolError(message: "unsupported protocol version \(v)") }
        guard Self.actions.contains(action) else { throw ProtocolError(message: "unknown action \(action)") }
        if let name, name.count > Limits.maxName { throw ProtocolError(message: "name is too long") }
        if let path, path.utf8.count > Limits.maxPath { throw ProtocolError(message: "path is too long") }
        if let customCssPath, customCssPath.utf8.count > Limits.maxPath {
            throw ProtocolError(message: "customCssPath is too long")
        }
        if let slots {
            guard slots.count <= Limits.maxSlots else { throw ProtocolError(message: "too many slots") }
            for slot in slots where slot.name.count > Limits.maxName || (slot.path?.utf8.count ?? 0) > Limits.maxPath {
                throw ProtocolError(message: "slot \(slot.slot) is too long")
            }
        }
        if let theme, Theme(rawValue: theme) == nil { throw ProtocolError(message: "unknown theme \(theme)") }
        if action == "show", slot == nil || name == nil {
            throw ProtocolError(message: "show needs slot and name")
        }
    }

    var target: SlotInfo { SlotInfo(slot: slot ?? 0, name: name ?? "", path: path) }

    var duration: Double {
        guard let durationMs, durationMs.isFinite else { return Limits.defaultDurationMs }
        return min(max(durationMs, Limits.durationRange.lowerBound), Limits.durationRange.upperBound)
    }
}

/// Encodes a reply line. Values are plain JSON types.
func replyLine(_ object: [String: Any]) -> Data {
    var data = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data(#"{"ok":false}"#.utf8)
    data.append(0x0A)
    return data
}
