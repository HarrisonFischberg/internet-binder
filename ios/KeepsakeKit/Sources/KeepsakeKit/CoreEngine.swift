import Foundation
import JavaScriptCore
import ImageIO
import UniformTypeIdentifiers

public enum CoreError: Error, LocalizedError, Equatable {
    /// The shared code threw; the message is written for people (storage.js copy).
    case failed(String)
    case storageFull(String)
    case loading(String)

    public var errorDescription: String? {
        switch self {
        case .failed(let m), .storageFull(let m), .loading(let m): m
        }
    }
}

/// Runs Internet Binder's shared rules and store (keepsake/src/shared, bundled by ios/tools/bundle-core.mjs)
/// in JavaScriptCore, on top of `RecordDatabase`. One context and one serial queue: every call into
/// JavaScript happens on `queue`, and the native backends answer synchronously, so the shared store
/// behaves exactly as it does in Chrome.
public final class KeepsakeCore: @unchecked Sendable {
    public let database: RecordDatabase
    public let transport: NetworkTransport
    private let queue = DispatchQueue(label: "com.harrisonfischberg.keepsake.core", qos: .userInitiated)
    private var context: JSContext!
    private var timers: [Int: DispatchWorkItem] = [:]
    private var nextTimer = 1
    private var loadError: String?
    /// Why the shared code couldn't load: every call then fails with it.
    private var loadFailure: Error?

    /// Returns at once: the shared code (~500 KB of JavaScript) loads on `queue`, which every call waits
    /// behind, so the first call finds it ready. Loading it here blocked whoever opened the library (the app's
    /// launch, the share sheet's first frame) while JavaScriptCore parsed it.
    public init(database: RecordDatabase, transport: NetworkTransport = URLSessionTransport()) throws {
        self.database = database
        self.transport = transport
        queue.async { [self] in
            do { try load() } catch { loadFailure = error }
        }
    }

    private func load() throws {
        guard let ctx = JSContext() else { throw CoreError.loading("JavaScriptCore is unavailable.") }
        ctx.name = "Internet Binder core"
        ctx.exceptionHandler = { [weak self] _, ex in self?.loadError = ex?.toString() }
        let native = JSValue(newObjectIn: ctx)!
        let uuid: @convention(block) () -> String = { UUID().uuidString.lowercased() }
        native.setObject(uuid, forKeyedSubscript: "uuid" as NSString)
        let log: @convention(block) (String) -> Void = { print("[core] \($0)") }
        native.setObject(log, forKeyedSubscript: "log" as NSString)
        let setTimeout: @convention(block) (JSValue, Double) -> Int = { [unowned self] fn, ms in
            let id = self.nextTimer
            self.nextTimer += 1
            let work = DispatchWorkItem { [unowned self] in
                self.timers[id] = nil
                fn.call(withArguments: [])
            }
            self.timers[id] = work
            self.queue.asyncAfter(deadline: .now() + max(0, ms) / 1000, execute: work)
            return id
        }
        native.setObject(setTimeout, forKeyedSubscript: "setTimeout" as NSString)
        let clearTimeout: @convention(block) (Int) -> Void = { [unowned self] id in self.timers.removeValue(forKey: id)?.cancel() }
        native.setObject(clearTimeout, forKeyedSubscript: "clearTimeout" as NSString)
        native.setObject(networkBridge(), forKeyedSubscript: "fetch" as NSString)
        native.setObject(pageBridge(), forKeyedSubscript: "fetchPage" as NSString)
        native.setObject(pageBridge(asked: true), forKeyedSubscript: "fetchAskedPage" as NSString)
        native.setObject(imageBridge(), forKeyedSubscript: "loadImage" as NSString)
        native.setObject(imageBridge(asked: true), forKeyedSubscript: "loadAskedImage" as NSString)
        native.setObject(recordBridge(in: ctx), forKeyedSubscript: "db" as NSString)
        native.setObject(settingsBridge(in: ctx), forKeyedSubscript: "kv" as NSString)
        native.setObject(appleAIBridge(in: ctx), forKeyedSubscript: "appleAI" as NSString)
        ctx.setObject(native, forKeyedSubscript: "__native" as NSString)

        for name in ["keepsake-core", "ios-bridge"] {
            guard let url = Bundle.module.url(forResource: name, withExtension: "js"),
                  let src = try? String(contentsOf: url, encoding: .utf8)
            else { throw CoreError.loading("\(name).js is missing from the app.") }
            ctx.evaluateScript(src, withSourceURL: url)
            if let e = loadError { throw CoreError.loading("\(name).js: \(e)") }
        }
        context = ctx
    }

    /// fetch for the shared code, behind the allowlist (NetworkPolicy). Answers on the core's queue.
    private func networkBridge() -> @convention(block) (String, String, String, String, JSValue) -> Void {
        let db = database
        let transport = transport
        return { [unowned self] urlString, method, headersJSON, body, done in
            let callback = JSBox(done)
            let finish: @Sendable (Int, String, String?) -> Void = { status, text, error in
                self.queue.async { callback.value.call(withArguments: [status, text, error ?? NSNull()]) }
            }
            let stored = (try? db.settings(["keepsake_settings", RecordDatabase.secretsKey])) ?? [:]
            let settings = (stored["keepsake_settings"] as? [String: Any]) ?? [:]
            let secrets = (stored[RecordDatabase.secretsKey] as? [String: Any]) ?? [:]
            let allowed = NetworkPolicy.allowedHosts(settings: settings, hasAIKey: !((secrets["aiApiKey"] as? String) ?? "").isEmpty)
            guard let url = URL(string: urlString), url.scheme == "https", let host = url.host(), allowed.contains(host) else {
                finish(0, "", "Internet Binder isn't allowed to contact \(URL(string: urlString)?.host() ?? "that address"). Turn it on in Settings first.")
                return
            }
            var request = URLRequest(url: url)
            request.httpMethod = method
            request.httpShouldHandleCookies = false
            for (k, v) in (try? JSONSerialization.jsonObject(with: Data(headersJSON.utf8)) as? [String: String]) ?? [:] { request.setValue(v, forHTTPHeaderField: k) }
            if !body.isEmpty { request.httpBody = Data(body.utf8) }
            Task {
                do {
                    let (status, data) = try await transport.send(request)
                    finish(status, String(decoding: data, as: UTF8.self), nil)
                } catch {
                    finish(0, "", "Couldn't reach \(host). \(error.localizedDescription)")
                }
            }
        }
    }

    /// Optional AI is on and a key is set: the only time the two readers below may go out.
    private func aiOn() -> Bool {
        let stored = (try? database.settings(["keepsake_settings", RecordDatabase.secretsKey])) ?? [:]
        let settings = (stored["keepsake_settings"] as? [String: Any]) ?? [:]
        let secrets = (stored[RecordDatabase.secretsKey] as? [String: Any]) ?? [:]
        return (settings["ai"] as? [String: Any])?["on"] as? Bool == true && !((secrets["aiApiKey"] as? String) ?? "").isEmpty
    }

    /// One GET of a public https page or picture, without cookies, for Optional AI (understand.js): the shop
    /// page your provider's web search found for a product, or the picture a card already shows.
    /// `asked`: a page you pasted yourself (Import recipe from a link), read whether or not Optional AI is on.
    private func readOnce(_ urlString: String, accept: String, limit: Int, asked: Bool = false, done: @escaping @Sendable (Data?) -> Void) {
        guard asked || aiOn(), let url = URL(string: urlString), url.scheme == "https", url.host() != nil else { done(nil); return }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.httpShouldHandleCookies = false
        request.timeoutInterval = 15
        request.setValue(accept, forHTTPHeaderField: "Accept")
        let transport = transport
        Task {
            let result = try? await transport.send(request, limit: limit)
            done(result.flatMap { (200..<300).contains($0.status) ? $0.body : nil })
        }
    }

    /// __native.fetchPage(url, done(html | null)); __native.fetchAskedPage the same for a link you pasted.
    private func pageBridge(asked: Bool = false) -> @convention(block) (String, JSValue) -> Void {
        return { [unowned self] url, done in
            let callback = JSBox(done)
            self.readOnce(url, accept: "text/html,application/xhtml+xml", limit: 3_000_000, asked: asked) { data in
                let html = data.map { String(decoding: $0, as: UTF8.self) }
                self.queue.async { callback.value.call(withArguments: [html ?? NSNull()]) }
            }
        }
    }

    /// __native.loadImage(url, done(dataURL | null)): a JPEG of at most 640 px, made on this device.
    /// `asked`: the picture of a page you pasted yourself (a product's link), read whether or not Optional AI is on.
    private func imageBridge(asked: Bool = false) -> @convention(block) (String, JSValue) -> Void {
        return { [unowned self] url, done in
            let callback = JSBox(done)
            self.readOnce(url, accept: "image/*", limit: 15_000_000, asked: asked) { data in
                let small = data.flatMap(KeepsakeCore.thumbnailDataURL)
                self.queue.async { callback.value.call(withArguments: [small ?? NSNull()]) }
            }
        }
    }

    /// __native.appleAI: ready() → Bool, resting() → Bool (Low Power Mode or a hot phone),
    /// respond(system, userText, maxTokens, done(text | null, error | null)), behind what you're doing.
    /// The model on this device (OnDeviceAI); provider.js asks it before your provider.
    private func appleAIBridge(in ctx: JSContext) -> JSValue {
        let o = JSValue(newObjectIn: ctx)!
        let ready: @convention(block) () -> Bool = { OnDeviceAI.status == .ready }
        let resting: @convention(block) () -> Bool = { OnDeviceAI.resting }
        let respond: @convention(block) (String, String, Int, JSValue) -> Void = { [unowned self] system, prompt, maxTokens, done in
            let callback = JSBox(done)
            Task(priority: .utility) {
                do {
                    let text = try await OnDeviceAI.respond(system: system, prompt: prompt, maxTokens: maxTokens)
                    self.queue.async { callback.value.call(withArguments: [text, NSNull()]) }
                } catch {
                    let message = error.localizedDescription
                    self.queue.async { callback.value.call(withArguments: [NSNull(), message]) }
                }
            }
        }
        o.setObject(ready, forKeyedSubscript: "ready" as NSString)
        o.setObject(resting, forKeyedSubscript: "resting" as NSString)
        o.setObject(respond, forKeyedSubscript: "respond" as NSString)
        return o
    }

    static func thumbnailDataURL(_ data: Data) -> String? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 640,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return "data:image/jpeg;base64," + (out as Data).base64EncodedString()
    }

    private func recordBridge(in ctx: JSContext) -> JSValue {
        let db = database
        let o = JSValue(newObjectIn: ctx)!
        func err(_ e: Error) -> String {
            let s = "\(e)"
            return s.contains("SQLITE_FULL") || s.contains("disk is full") ? "full: \(s)" : s
        }
        let strings: (String) -> [String] = { (try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String]) ?? [] }
        let all: @convention(block) (String) -> String = { (try? db.all($0)) ?? "[]" }
        let get: @convention(block) (String, String) -> String? = { try? db.get($0, $1) }
        let byIndex: @convention(block) (String, String, String) -> String = { (try? db.byIndex($0, $1, $2)) ?? "[]" }
        let count: @convention(block) (String) -> Int = { (try? db.count($0)) ?? 0 }
        // Items arrive as [body, fact] pairs; other stores as bodies.
        let put: @convention(block) (String, String) -> String = { store, json in
            do {
                let raw = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [Any] ?? []
                let bodies = raw.map { ($0 as? [Any])?.first as? String ?? $0 as? String ?? "" }
                let facts = raw.map { ($0 as? [Any]).flatMap { $0.count > 1 ? $0[1] as? String : nil } }
                try db.put(store, bodies: bodies, facts: facts)
                return ""
            } catch { return err(error) }
        }
        let liveCounts: @convention(block) (String) -> String = { column in
            String(decoding: (try? JSONSerialization.data(withJSONObject: (try? db.liveItemCounts(by: column)) ?? [:])) ?? Data("{}".utf8), as: UTF8.self)
        }
        let missingFacts: @convention(block) () -> String = { (try? db.itemsMissingFacts()) ?? "[]" }
        // Unreadable counts as there: what asks (storage.js init) writes an empty record when it isn't.
        let has: @convention(block) (String, String, String) -> Bool = { (try? db.has($0, $1, field: $2)) ?? true }
        let listChanges: @convention(block) (Int) -> String = { (try? db.listChanges(since: $0)) ?? "{}" }
        let trashedBefore: @convention(block) (String) -> String = { cutoff in
            String(decoding: (try? JSONSerialization.data(withJSONObject: (try? db.trashedItemKeys(before: cutoff)) ?? [])) ?? Data("[]".utf8), as: UTF8.self)
        }
        let setFacts: @convention(block) (String) -> String = { json in
            do { try db.setFacts((try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: String]) ?? [:]); return "" } catch { return err(error) }
        }
        let remove: @convention(block) (String, String) -> String = { store, json in
            do { try db.remove(store, keys: strings(json)); return "" } catch { return err(error) }
        }
        let swap: @convention(block) (String, String) -> String = { store, json in
            do {
                let raw = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [[Any]] ?? []
                let ops = raw.map { (key: $0[0] as? String ?? "", expected: $0[1] as? String, next: $0[2] as? String, fact: $0.count > 3 ? $0[3] as? String : nil) }
                return try db.swap(store, ops: ops) ? "" : "conflict"
            } catch { return err(error) }
        }
        // Saves and settings in one transaction (WaitingShares.swift).
        let swapBoth: @convention(block) (String, String) -> String = { itemsJSON, settingsJSON in
            do {
                let items = try JSONSerialization.jsonObject(with: Data(itemsJSON.utf8)) as? [[Any]] ?? []
                let settings = try JSONSerialization.jsonObject(with: Data(settingsJSON.utf8)) as? [[Any]] ?? []
                let itemOps = items.map { (key: $0[0] as? String ?? "", expected: $0[1] as? String, next: $0[2] as? String, fact: $0.count > 3 ? $0[3] as? String : nil) }
                let settingOps = settings.map { (key: $0[0] as? String ?? "", expected: $0[1] as? String, next: $0[2] as? String) }
                return try db.swapBoth(items: itemOps, settings: settingOps) ? "" : "conflict"
            } catch { return err(error) }
        }
        let clear: @convention(block) (String) -> String = { json in
            do { try db.clear(strings(json)); return "" } catch { return err(error) }
        }
        for (k, v) in [("all", all as Any), ("get", get), ("byIndex", byIndex), ("count", count), ("put", put),
                       ("remove", remove), ("swap", swap), ("swapBoth", swapBoth), ("clear", clear), ("liveCounts", liveCounts), ("missingFacts", missingFacts),
                       ("setFacts", setFacts), ("has", has), ("listChanges", listChanges), ("trashedBefore", trashedBefore)] {
            o.setObject(v, forKeyedSubscript: k as NSString)
        }
        return o
    }

    private func settingsBridge(in ctx: JSContext) -> JSValue {
        let db = database
        let o = JSValue(newObjectIn: ctx)!
        let get: @convention(block) (String) -> String = { json in
            let keys = (try? JSONSerialization.jsonObject(with: Data(json.utf8), options: .fragmentsAllowed)) as? [String]
            let out = (try? db.settings(keys)) ?? [:]
            return String(decoding: (try? JSONSerialization.data(withJSONObject: out)) ?? Data("{}".utf8), as: UTF8.self)
        }
        let set: @convention(block) (String) -> String = { json in
            do {
                let obj = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] ?? [:]
                try db.setSettings(obj)
                return ""
            } catch { return "\(error)" }
        }
        let remove: @convention(block) (String) -> String = { json in
            do { try db.removeSettings((try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String]) ?? []); return "" } catch { return "\(error)" }
        }
        let clear: @convention(block) () -> String = {
            do { try db.clearSettings(); return "" } catch { return "\(error)" }
        }
        let text: @convention(block) (String) -> String? = { try? db.settingText($0) }
        let texts: @convention(block) (String) -> String = { prefix in
            String(decoding: (try? JSONSerialization.data(withJSONObject: (try? db.settingTexts(prefix: prefix)) ?? [])) ?? Data("[]".utf8), as: UTF8.self)
        }
        for (k, v) in [("get", get as Any), ("set", set), ("remove", remove), ("clear", clear), ("text", text), ("texts", texts)] {
            o.setObject(v, forKeyedSubscript: k as NSString)
        }
        return o
    }

    /// Calls a shared function by path ("store.init", "KeepsakeCore.kinds.kindOf") with JSON-encodable
    /// arguments, and returns its result as JSON text.
    public func callJSON(_ path: String, argsJSON: String = "[]") async throws -> String {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<String, Error>) in
            queue.async { [self] in
                guard let context else {
                    cont.resume(throwing: loadFailure ?? CoreError.loading("Internet Binder's shared code didn't load."))
                    return
                }
                var finished = false
                let ok: @convention(block) (String) -> Void = { v in
                    guard !finished else { return }
                    finished = true
                    cont.resume(returning: v)
                }
                let fail: @convention(block) (String) -> Void = { m in
                    guard !finished else { return }
                    finished = true
                    let parts = m.components(separatedBy: "|")
                    let message = parts.dropLast(parts.count > 1 ? 1 : 0).joined(separator: "|")
                    cont.resume(throwing: parts.last == "StorageFullError" ? CoreError.storageFull(message) : CoreError.failed(message))
                }
                context.objectForKeyedSubscript("__call").call(withArguments: [path, argsJSON, unsafeBitCast(ok, to: AnyObject.self), unsafeBitCast(fail, to: AnyObject.self)])
            }
        }
    }

    /// Frees what finished calls left behind in JavaScript (parsed settings, a page that was read). For
    /// the Share Extension, which iOS stops when it runs out of its small share of memory.
    public func trim() {
        queue.async { [self] in
            if let context { JSGarbageCollect(context.jsGlobalContextRef) }
        }
    }

    /// `callJSON` with Foundation values in and out.
    @discardableResult
    public func call(_ path: String, _ args: [Any] = []) async throws -> Any {
        let json = String(decoding: try JSONSerialization.data(withJSONObject: args, options: .fragmentsAllowed), as: UTF8.self)
        let out = try await callJSON(path, argsJSON: json)
        return try JSONSerialization.jsonObject(with: Data(out.utf8), options: .fragmentsAllowed)
    }

    /// `callJSON` decoding the result.
    public func call<T: Decodable>(_ path: String, _ args: [Any] = [], as: T.Type) async throws -> T {
        let json = String(decoding: try JSONSerialization.data(withJSONObject: args, options: .fragmentsAllowed), as: UTF8.self)
        return try JSONDecoder().decode(T.self, from: Data(try await callJSON(path, argsJSON: json).utf8))
    }
}

/// A JS value carried across a concurrency boundary; only touched again on the core's serial queue.
final class JSBox: @unchecked Sendable {
    let value: JSValue
    init(_ value: JSValue) { self.value = value }
}
