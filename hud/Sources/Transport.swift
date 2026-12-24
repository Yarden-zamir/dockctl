// Unix-socket transport and single-instance lock. Plain POSIX, no dependencies.

import Darwin
import Foundation

struct HUDPaths {
    var directory: String
    var socket: String
    var lock: String
    /// Where the extension leaves a request, so a hotkey needs no process and no socket to reach us.
    var request: String

    static func resolve() -> HUDPaths {
        let environment = ProcessInfo.processInfo.environment
        let directory: String
        if let override = environment["DOCKCTL_HUD_DIR"], !override.isEmpty {
            directory = override
        } else {
            directory = (NSHomeDirectory() as NSString).appendingPathComponent(".cache/dockctl")
        }
        return HUDPaths(
            directory: directory,
            socket: (directory as NSString).appendingPathComponent("hud.sock"),
            lock: (directory as NSString).appendingPathComponent("hud.lock"),
            request: (directory as NSString).appendingPathComponent("hud.request.json"))
    }

    /// Creates the directory with mode 0700 and tightens it if it already exists.
    func prepareDirectory() throws {
        try FileManager.default.createDirectory(
            atPath: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        guard chmod(directory, 0o700) == 0 else { throw TransportError("cannot set permissions on \(directory)") }
    }
}

struct TransportError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

/// Returns the locked descriptor (held for the process lifetime), or nil when another instance holds it.
func acquireLock(_ path: String) -> Int32? {
    let fd = open(path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
    guard fd >= 0 else { return nil }
    guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
        close(fd)
        return nil
    }
    ftruncate(fd, 0)
    let pid = "\(getpid())\n"
    _ = pid.withCString { write(fd, $0, strlen($0)) }
    return fd
}

private func makeAddress(_ path: String) throws -> sockaddr_un {
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let bytes = Array(path.utf8)
    let capacity = MemoryLayout.size(ofValue: address.sun_path)
    guard bytes.count < capacity else { throw TransportError("socket path is too long: \(path)") }
    withUnsafeMutableBytes(of: &address.sun_path) { buffer in
        buffer.copyBytes(from: bytes)
        buffer[bytes.count] = 0
    }
    address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
    return address
}

private func setTimeouts(_ fd: Int32, seconds: Int) {
    var timeout = timeval(tv_sec: seconds, tv_usec: 0)
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
    var one: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
}

/// Reads one newline-terminated line of at most `Limits.maxLine` bytes.
private func readLine(_ fd: Int32) -> Data? {
    var data = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while data.count <= Limits.maxLine {
        let count = read(fd, &buffer, buffer.count)
        if count <= 0 { return data.isEmpty ? nil : data }
        if let newline = buffer[0..<count].firstIndex(of: 0x0A) {
            data.append(contentsOf: buffer[0..<newline])
            return data
        }
        data.append(contentsOf: buffer[0..<count])
    }
    return nil
}

private func writeAll(_ fd: Int32, _ data: Data) {
    data.withUnsafeBytes { raw in
        var offset = 0
        while offset < raw.count {
            let written = write(fd, raw.baseAddress! + offset, raw.count - offset)
            if written <= 0 { return }
            offset += written
        }
    }
}

final class SocketServer: @unchecked Sendable {
    let path: String
    private let fd: Int32

    init(path: String) throws {
        self.path = path
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw TransportError("socket() failed: \(errno)") }
        _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
        unlink(path)  // a stale socket from a crashed instance; we hold the lock, so it is not live
        var address = try makeAddress(path)
        let previous = umask(0o177)
        let bound = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        umask(previous)
        guard bound == 0 else {
            Darwin.close(fd)
            throw TransportError("cannot bind \(path): errno \(errno)")
        }
        chmod(path, 0o600)
        guard listen(fd, 16) == 0 else {
            Darwin.close(fd)
            throw TransportError("listen failed: errno \(errno)")
        }
        self.fd = fd
    }

    func start(handler: @escaping @Sendable (Data) -> Data) {
        let fd = self.fd
        let thread = Thread {
            while true {
                let client = accept(fd, nil, nil)
                if client < 0 {
                    if errno == EINTR { continue }
                    return
                }
                DispatchQueue.global(qos: .userInteractive).async {
                    defer { Darwin.close(client) }
                    var uid: uid_t = 0
                    var gid: gid_t = 0
                    guard getpeereid(client, &uid, &gid) == 0, uid == getuid() else { return }
                    setTimeouts(client, seconds: 1)
                    guard let line = readLine(client) else {
                        writeAll(client, replyLine(["ok": false, "error": "request too large or empty"]))
                        return
                    }
                    writeAll(client, handler(line))
                }
            }
        }
        thread.qualityOfService = .userInteractive
        thread.start()
    }

    func close() {
        unlink(path)
    }
}

/// Sends one request line, retrying the connection for up to `retryFor` seconds. Returns the reply line.
func sendLine(_ line: Data, to path: String, retryFor seconds: Double) -> Data? {
    let deadline = Date().addingTimeInterval(seconds)
    while true {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0, var address = try? makeAddress(path) else { return nil }
        let connected = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        if connected == 0 {
            defer { Darwin.close(fd) }
            setTimeouts(fd, seconds: 2)
            var payload = line
            payload.append(0x0A)
            writeAll(fd, payload)
            return readLine(fd)
        }
        Darwin.close(fd)
        if Date() >= deadline { return nil }
        usleep(25_000)
    }
}

/// Hands over each request file renamed into `directory`, and deletes it so the writer knows it was read.
final class RequestFileWatcher: @unchecked Sendable {
    private let path: String
    private let queue = DispatchQueue(label: "dockctl.hud.request-file", qos: .userInteractive)
    private let source: any DispatchSourceFileSystemObject

    init(paths: HUDPaths) throws {
        path = paths.request
        // Left over from before this instance; the request that started us carries the current one.
        unlink(path)
        let fd = open(paths.directory, O_EVTONLY | O_CLOEXEC)
        guard fd >= 0 else { throw TransportError("cannot watch \(paths.directory): errno \(errno)") }
        source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: .write, queue: queue)
        source.setCancelHandler { Darwin.close(fd) }
    }

    func start(handler: @escaping @Sendable (Data) -> Void) {
        let read: @Sendable () -> Void = { [path] in
            if let line = Self.take(path) { handler(line) }
        }
        source.setEventHandler(handler: read)
        source.resume()
        // One may have landed before the watch was live.
        queue.async(execute: read)
    }

    private static func take(_ path: String) -> Data? {
        let fd = open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { return nil }
        defer { Darwin.close(fd) }
        unlink(path)
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_uid == getuid(), info.st_mode & S_IFMT == S_IFREG,
            info.st_size > 0, info.st_size <= Limits.maxLine
        else { return nil }
        return try? FileHandle(fileDescriptor: fd, closeOnDealloc: false).readToEnd()
    }
}
