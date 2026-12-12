// Apple's on-device model for tools/qa/sheet-read.mjs --device, asked as OnDeviceAI.respond asks it on
// the phone (a new session per request, temperature 0.2). One JSON line in ({ system, userText,
// maxTokens }), one out ({ text } or { error }). Nothing leaves this Mac.
//
//   swiftc -O tools/qa/apple-model.swift -o /tmp/apple-model
import Foundation
import FoundationModels

func say(_ o: [String: Any]) {
    let d = (try? JSONSerialization.data(withJSONObject: o)) ?? Data("{\"error\":\"unreadable\"}".utf8)
    FileHandle.standardOutput.write(d + Data("\n".utf8))
}

guard case .available = SystemLanguageModel.default.availability else {
    FileHandle.standardError.write(Data("Apple Intelligence isn't ready on this Mac.\n".utf8))
    exit(2)
}
while let line = readLine(strippingNewline: true) {
    guard let req = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { say(["error": "bad request"]); continue }
    do {
        let session = LanguageModelSession(instructions: req["system"] as? String ?? "")
        let options = GenerationOptions(temperature: 0.2, maximumResponseTokens: max(64, (req["maxTokens"] as? NSNumber)?.intValue ?? 600))
        say(["text": try await session.respond(to: req["userText"] as? String ?? "", options: options).content])
    } catch {
        say(["error": "Apple Intelligence couldn't answer: \(error.localizedDescription)"])
    }
}
