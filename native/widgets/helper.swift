import Foundation
import WidgetKit

// Reads one snapshot from standard input, saves it where the widgets look, and asks macOS
// to redraw them. Empty input means signed out: the saved copy is removed.
// macOS accepts the redraw only from a program that carries Brain's own bundle identifier,
// which the build embeds.
func stop(_ message: String) -> Never {
    FileHandle.standardError.write(Data("\(message)\n".utf8))
    exit(1)
}

guard let file = Store.file else { stop("The widget folder is unavailable. Rebuild and sign the Mac app.") }
let data = FileHandle.standardInput.readDataToEndOfFile()
do {
    if data.isEmpty {
        if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
    } else {
        _ = try Snapshot.decode(data)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: file, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }
} catch {
    stop("Could not save the widgets: \(error.localizedDescription)")
}

// The configurations call answers once the widget service has this connection, so the
// redraw is not lost by leaving too early.
let done = DispatchSemaphore(value: 0)
WidgetCenter.shared.reloadAllTimelines()
WidgetCenter.shared.getCurrentConfigurations { _ in done.signal() }
_ = done.wait(timeout: .now() + 3)
