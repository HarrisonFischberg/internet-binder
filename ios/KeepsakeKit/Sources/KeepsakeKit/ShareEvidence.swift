import Foundation

/// Providers can advertise URL and text representations simultaneously. Resolve the URL
/// after inspecting all of them, so a link in a caption cannot override an explicit URL.
public struct ShareEvidence: Sendable {
    public let url: String?
    public let title: String?
    public let text: String?

    /// Only shorten the optional metadata wait when a social caption already
    /// supplies a method and ingredients, or multiple explicit exercise counts.
    public var hasStructuredCaption: Bool {
        guard InstagramPage.isPost(url) || XPost.isPost(url), let text else { return false }
        let sample = String(text.prefix(8000))
        if sample.range(of: #"(?is)\bingredients\b.{8,}\b(?:instructions|directions|steps|method)\b.{8,}"#, options: .regularExpression) != nil { return true }
        return sample.range(of: #"(?is)\b\d{1,2}\s*[x×]\s*\d{1,3}\b.+?\b\d{1,2}\s*[x×]\s*\d{1,3}\b"#, options: .regularExpression) != nil
    }

    public init(explicitURL: String?, title: String?, fragments: [String]) {
        let trim = CharacterSet.whitespacesAndNewlines
        let parts = ([title].compactMap { $0 } + fragments)
            .map { $0.trimmingCharacters(in: trim) }.filter { !$0.isEmpty }
        let web = { (s: String) -> Bool in
            guard let u = URL(string: s), let scheme = u.scheme?.lowercased() else { return false }
            return ["http", "https"].contains(scheme) && u.host != nil
        }
        var link = explicitURL.flatMap { web($0) ? $0 : nil }
        if link == nil, let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) {
            let links = parts.flatMap { part in
                detector.matches(in: part, range: NSRange(part.startIndex..., in: part))
                    .compactMap { $0.url?.absoluteString }.filter(web)
            }
            link = links.first { InstagramPage.isPost($0) || XPost.isPost($0) } ?? links.first
        }
        url = link
        let social = InstagramPage.isPost(link) || XPost.isPost(link)
        let lines = parts.compactMap { part -> String? in
            let cleaned = link.map { part.replacingOccurrences(of: $0, with: "") } ?? part
            let value = cleaned.trimmingCharacters(in: trim)
            if value.isEmpty || (social && ["instagram", "instagram reel", "instagram post", "x", "twitter"].contains(value.lowercased())) { return nil }
            return value
        }
        let originalTitle = title?.trimmingCharacters(in: trim)
        let caption = lines.filter { social || $0 != originalTitle }.max { $0.count < $1.count }
        text = caption
        if social {
            self.title = caption?.split(whereSeparator: \.isNewline).first.map { String($0.prefix(100)) }
        } else {
            self.title = originalTitle.flatMap { value in value == link || value.isEmpty ? nil : value }
        }
    }
}
