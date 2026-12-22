import Foundation

/// Describe stored fields, never infer that the source was read in full.
public struct CaptureSummary: Equatable, Sendable {
    public let text: String
    public let missing: Bool
    public let needsReview: Bool
}

extension Save {
    public var captureSummary: CaptureSummary {
        var parts = [String]()
        var missing = false
        func present(_ value: String?) -> Bool {
            value?.contains { $0.isLetter || $0.isNumber } == true
        }
        func field(_ exists: Bool, _ name: String) {
            parts.append(exists ? name : "No " + name.lowercased())
            if !exists { missing = true }
        }
        func count(_ key: String, _ singular: String) {
            let n = details?[key]?.array?.filter { present($0.string ?? $0["name"]?.string) }.count ?? 0
            if n == 0 { field(false, key.capitalized) }
            else { parts.append("\(n) \(n == 1 ? singular : key)") }
        }
        switch kind {
        case "recipe":
            count("ingredients", "ingredient")
            count("steps", "step")
        case "workout":
            count("exercises", "exercise")
        case "product":
            field(price != nil, "Price")
            field(present(details?["shopUrl"]?.string), "Shop link")
        case "place":
            if let lat = details?["lat"]?.number, let lng = details?["lng"]?.number,
               (-90...90).contains(lat), (-180...180).contains(lng) { parts.append("Map pin") }
            field(present(details?["address"]?.string), "Street address")
        case "book", "article":
            field(present(details?["author"]?.string), "Author")
            field(present(details?[kind == "book" ? "year" : "publishedOn"]?.string)
                  || details?["year"]?.number != nil, "Publication date")
        case "video":
            field(present(details?["channel"]?.string), "Channel")
            field((details?["durationSeconds"]?.number ?? 0) > 0, "Duration")
        case "media":
            field(details?["year"]?.number != nil || present(details?["year"]?.string), "Release year")
            field(present(details?["director"]?.string), "Director")
        default:
            if present(url) { parts.append("Link") }
            if hasImage { parts.append("Image") }
            if present(instagram?.caption) { parts.append("Caption") }
            else if present(description) { parts.append("Description") }
            else if parts.isEmpty { parts.append("Title only") }
            else if !hasImage { field(false, "Description") }
        }
        let source = details?["source"]?.string
        let screenshot = source == "screenshot" || !(details?["screenshotFields"]?.array ?? []).isEmpty
        let draft = source == "ai-draft" || !(details?["drafted"]?.array ?? []).isEmpty
        if screenshot { parts.append("Check screenshot text") }
        if draft { parts.append("Check AI draft") }
        if source == "web" { parts.append("Similar recipe") }
        return CaptureSummary(text: parts.joined(separator: " · "), missing: missing,
                              needsReview: missing || draft || screenshot || source == "web")
    }
}
