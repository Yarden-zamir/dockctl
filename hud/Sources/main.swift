// dockctl-hud: a persistent, single-instance HUD that shows which Dock app a hotkey selected.
//
//   dockctl-hud                      serve on ~/.cache/dockctl/hud.sock (DOCKCTL_HUD_DIR overrides)
//   dockctl-hud --request <base64>   serve, and show this request first; if another instance
//                                    already serves, forward the request to it and exit
//   dockctl-hud --version

import AppKit
import Foundation

let arguments = Array(CommandLine.arguments.dropFirst())
if arguments.first == "--version" {
    print(hudVersion)
    exit(0)
}

var initialLine: Data?
if let index = arguments.firstIndex(of: "--request"), index + 1 < arguments.count {
    initialLine = Data(base64Encoded: arguments[index + 1])
}
let debugEnabled = ["1", "true"].contains(ProcessInfo.processInfo.environment["DOCKCTL_HUD_DEBUG"] ?? "")

let paths = HUDPaths.resolve()
do {
    try paths.prepareDirectory()
} catch {
    FileHandle.standardError.write(Data("dockctl-hud: \(error)\n".utf8))
    exit(1)
}

guard let lockDescriptor = acquireLock(paths.lock) else {
    // Another instance owns the socket. Hand it our request (it may still be binding) and leave.
    if let initialLine {
        _ = sendLine(initialLine, to: paths.socket, retryFor: 3)
    }
    exit(0)
}
_ = lockDescriptor

let server: SocketServer
do {
    server = try SocketServer(path: paths.socket)
} catch {
    FileHandle.standardError.write(Data("dockctl-hud: \(error)\n".utf8))
    exit(1)
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)

let controller = HUDController(debug: debugEnabled) {
    server.close()
    exit(0)
}

func handle(_ line: Data) -> Data {
    let request: HUDRequest
    do {
        request = try HUDRequest.decode(line)
    } catch let error as ProtocolError {
        return replyLine(["ok": false, "error": error.message])
    } catch {
        return replyLine(["ok": false, "error": "\(error)"])
    }
    switch request.action {
    case "show":
        DispatchQueue.main.async { MainActor.assumeIsolated { controller.show(request) } }
        return replyLine(["ok": true])
    case "status":
        DispatchQueue.main.async { MainActor.assumeIsolated { controller.touch() } }
        return replyLine(controller.status(slots: request.slots ?? []))
    case "stop":
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
            server.close()
            exit(0)
        }
        return replyLine(["ok": true, "stopping": true])
    default:
        return replyLine(["ok": false, "error": "unknown action"])
    }
}

server.start(handler: handle)

let signals = [SIGTERM, SIGINT, SIGHUP].map { number -> DispatchSourceSignal in
    signal(number, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
    source.setEventHandler {
        server.close()
        exit(0)
    }
    source.resume()
    return source
}
_ = signals

if let initialLine, let request = try? HUDRequest.decode(initialLine), request.action == "show" {
    controller.show(request)
}

application.run()
