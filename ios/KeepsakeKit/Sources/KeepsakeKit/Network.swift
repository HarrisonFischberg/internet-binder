import Foundation

/// The only network Internet Binder's shared code can reach on Apple devices (replica/m3/decisions.md D22).
/// Every request is checked against an allowlist built from the person's settings at that moment:
/// their AI provider's host while Optional AI is on and a key is set, and each Lookup they turned on.
/// Nothing else is reachable: no Internet Binder server, no analytics. Requests carry no cookies and nothing is cached.
public enum NetworkPolicy {
    /// Lookups (lookups.js LOOKUP_SOURCES) and the hosts their requests go to.
    public static let lookupHosts: [String: String] = [
        "places": "nominatim.openstreetmap.org",
        "media": "www.wikidata.org",
        "books": "openlibrary.org",
    ]
    static let providerHosts = ["openai": "api.openai.com", "anthropic": "api.anthropic.com"]

    public static func allowedHosts(settings: [String: Any], hasAIKey: Bool) -> Set<String> {
        var hosts = Set<String>()
        let ai = settings["ai"] as? [String: Any] ?? [:]
        if ai["on"] as? Bool == true, hasAIKey {
            let base = (ai["baseUrl"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            if let base, let url = URL(string: base), url.scheme == "https", let host = url.host() { hosts.insert(host) }
            else if base == nil, let host = providerHosts[ai["provider"] as? String ?? "anthropic"] { hosts.insert(host) }
        }
        let lookups = settings["lookups"] as? [String: Any] ?? [:]
        for (key, host) in lookupHosts where lookups[key] as? Bool == true { hosts.insert(host) }
        return hosts
    }
}

/// How a request leaves the device. Tests swap in a fake.
public protocol NetworkTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (status: Int, body: Data)
    /// Like `send`, but nil once the body passes `limit` bytes, without reading the rest.
    func send(_ request: URLRequest, limit: Int) async throws -> (status: Int, body: Data)?
}

extension NetworkTransport {
    public func send(_ request: URLRequest, limit: Int) async throws -> (status: Int, body: Data)? {
        let r = try await send(request)
        return r.body.count <= limit ? r : nil
    }
}

/// URLSession follows HTTP redirects. A short map link often names the pin only in the final URL.
protocol PageTransport: NetworkTransport {
    func page(_ request: URLRequest, limit: Int) async throws -> (status: Int, body: Data, url: URL?)?
}

public struct URLSessionTransport: PageTransport {
    /// One for the whole process: a second share a moment later (or a short link's second round) goes out on
    /// the connection the first one opened, instead of making a new one. No cookies, nothing kept on disk.
    private static let shared: (session: URLSession, bodies: BodyReader) = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.timeoutIntervalForRequest = 45
        let bodies = BodyReader()
        return (URLSession(configuration: config, delegate: bodies, delegateQueue: nil), bodies)
    }()
    public init() {}
    public func send(_ request: URLRequest) async throws -> (status: Int, body: Data) {
        let (data, response) = try await Self.shared.session.data(for: request)
        return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
    }
    public func send(_ request: URLRequest, limit: Int) async throws -> (status: Int, body: Data)? {
        guard let result = try await page(request, limit: limit) else { return nil }
        return (result.status, result.body)
    }
    func page(_ request: URLRequest, limit: Int) async throws -> (status: Int, body: Data, url: URL?)? {
        try await Self.shared.bodies.read(Self.shared.session.dataTask(with: request), limit: limit)
    }
}

/// Collects a response in the pieces it arrives in, and stops as soon as it passes a limit: a big file (a
/// video the AI's search found) is never downloaded just to be thrown away. `URLSession.bytes` can stop too,
/// but hands over one byte at a time, which cost 10 ms or more for each page. Requests made any other way
/// on the same session (`URLSession.data`) aren't in `reads`, and are left alone.
final class BodyReader: NSObject, URLSessionDataDelegate, @unchecked Sendable {   // `reads` only under `lock`
    typealias Answer = (status: Int, body: Data, url: URL?)

    private final class Read {
        let limit: Int
        var body = Data()
        var waiter: CheckedContinuation<Answer?, Error>?
        init(limit: Int, waiter: CheckedContinuation<Answer?, Error>) {
            self.limit = limit
            self.waiter = waiter
        }
    }
    private let lock = NSLock()
    private var reads: [Int: Read] = [:]

    /// Runs `task` (not started yet). nil: the body is bigger than `limit`.
    func read(_ task: URLSessionDataTask, limit: Int) async throws -> Answer? {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (waiter: CheckedContinuation<Answer?, Error>) in
                lock.withLock { reads[task.taskIdentifier] = Read(limit: limit, waiter: waiter) }
                task.resume()
                // Cancelled before it was listed here: the handler below found nothing to end.
                if Task.isCancelled { stop(task) }
            }
        } onCancel: {
            self.stop(task)
        }
    }

    private func stop(_ task: URLSessionTask) {
        task.cancel()
        end(task, .failure(URLError(.cancelled)))
    }

    /// Answers whoever waits for this task, once.
    private func end(_ task: URLSessionTask, _ result: Result<Answer?, Error>) {
        let waiter = lock.withLock { reads.removeValue(forKey: task.taskIdentifier)?.waiter }
        waiter?.resume(with: result)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let tooBig = lock.withLock { () -> Bool in
            guard let read = reads[dataTask.taskIdentifier] else { return false }
            let announced = dataTask.response?.expectedContentLength ?? -1
            guard announced <= Int64(read.limit), read.body.count + data.count <= read.limit else { return true }
            read.body.append(data)
            return false
        }
        if tooBig {
            dataTask.cancel()
            end(dataTask, .success(nil))
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let error { return end(task, .failure(error)) }
        let body = lock.withLock { reads[task.taskIdentifier]?.body } ?? Data()
        // The response's own address: where any redirects led (LinkReader.mapDestination).
        let answer: Answer = (status: (task.response as? HTTPURLResponse)?.statusCode ?? 0, body: body, url: task.response?.url)
        end(task, .success(answer))
    }
}
