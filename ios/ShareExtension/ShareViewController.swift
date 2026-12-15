import UIKit
import SwiftUI
import UniformTypeIdentifiers
import KeepsakeKit
import KeepsakeUI
import os

/// The Share Sheet way in. Saves first (one tap, no waiting), then a card shows where it went: flick
/// the slip to put it somewhere else, add a note, or undo. Stays open until you tap Done (or Undo).
///
/// iOS presents it as its own sheet. It used to ask for `.overFullScreen` with a clear background,
/// which iOS 27 shows for a moment and then drops; and a swipe down no longer closes it either, so
/// the save is only finished (and its "Saved to …" notification sent) from Done.
final class ShareViewController: UIViewController {
    private let state = ShareState()
    private var watching: [NSObjectProtocol] = []

    deinit {
        watching.forEach(NotificationCenter.default.removeObserver)
        ShareTrace.note(state.session, "let go")
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        ShareTrace.note(state.session, state.closing ? "going" : "going without Done or Undo")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        isModalInPresentation = true
        view.backgroundColor = .systemBackground
        state.finish = { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) }
        // Start compact. Some hosts keep their own height, so the SwiftUI
        // layout also keeps the confirmation and footer together independently.
        preferredContentSize = CGSize(width: 390, height: 408)
        state.requestHeight = { [weak self] height in
            guard let self, abs(preferredContentSize.height - height) > 1 else { return }
            preferredContentSize = CGSize(width: preferredContentSize.width, height: height)
        }
        let look = Appearance.load()
        let host = UIHostingController(rootView: ShareCard(state: state).keepsakeAppearance(look))
        // Light or dark, as the chosen appearance is.
        host.overrideUserInterfaceStyle = look.colorScheme == .dark ? .dark : .light
        host.view.backgroundColor = .clear
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
        ShareTrace.opens += 1
        ShareTrace.note(state.session, "opened (share \(ShareTrace.opens) in this process, running \(Int(ProcessInfo.processInfo.systemUptime - ShareTrace.began)) s)")
        // What the app it was shared from did just before a sheet went: stepped back, or left the screen.
        for (name, word) in [(NSNotification.Name.NSExtensionHostWillResignActive, "host stepped back"), (.NSExtensionHostDidBecomeActive, "host active"),
                             (.NSExtensionHostDidEnterBackground, "host left the screen"), (.NSExtensionHostWillEnterForeground, "host coming back")] {
            watching.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [session = state.session] _ in ShareTrace.note(session, word) })
        }
        // From the first moment: if iOS takes the sheet away before Done, a notice still says what happened.
        state.retry = { [weak self] in
            // One save at a time: a second tap on Try again does nothing while the first is still going.
            guard let self, !state.running else { return }
            state.running = true
            let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
            state.phase = .saving
            state.keepNoticeReady()
            state.readingNote = nil
            state.readSkipped = false
            state.capture = Task { [state] in await state.save(items: items) }
        }
        state.retry()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        state.onScreen = true
        ShareTrace.note(state.session, "appeared")
    }

    /// The sheet went without Done or Undo (the app it was shared from took it down): the standby
    /// notice is no longer pushed back, so "Saved to …" arrives in a few seconds.
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        state.onScreen = false
        ShareTrace.note(state.session, state.closing ? "gone" : "gone without Done or Undo")
    }

    override func didReceiveMemoryWarning() {
        super.didReceiveMemoryWarning()
        ShareTrace.note(state.session, "memory warning")
        ShareLibrary.trim()
    }
}

/// A short diary of what each opening of the share sheet did (opened, saved, gone, and how much memory
/// was left), kept beside the library. The sheet sometimes closes by itself and leaves no crash report,
/// so this is what says whether iOS stopped it or the app it was shared from took it down. Only these
/// words and times: never a link, a title or anything else from a save. The newest ~300 lines are kept.
enum ShareTrace {
    private static let queue = DispatchQueue(label: "com.harrisonfischberg.keepsake.share.trace", qos: .utility)
    private static let file = (try? RecordDatabase.defaultPath()).map {
        URL(fileURLWithPath: $0).deletingLastPathComponent().appendingPathComponent("share-trace.log")
    }
    /// How many times the sheet has opened in this process (iOS keeps the extension around between shares),
    /// and when the process started.
    static var opens = 0
    static let began = ProcessInfo.processInfo.systemUptime
    private static let logger = Logger(subsystem: "com.harrisonfischberg.keepsake.share", category: "sheet")

    static func note(_ session: String, _ event: String) {
        let line = "\(Date().formatted(.iso8601.time(includingFractionalSeconds: true))) \(session.prefix(6)) \(event) (\(used()) MB used, \(os_proc_available_memory() >> 20) left)"
        logger.notice("\(line, privacy: .public)")
        queue.async {
            guard let file else { return }
            var text = (try? String(contentsOf: file, encoding: .utf8)) ?? ""
            text += line + "\n"
            let lines = text.split(separator: "\n", omittingEmptySubsequences: true)
            if lines.count > 300 { text = lines.suffix(200).joined(separator: "\n") + "\n" }
            try? Data(text.utf8).write(to: file, options: .atomic)
        }
    }
}

extension ShareTrace {
    /// What this process holds now, in MB, as iOS counts it against the extension's limit.
    static func used() -> Int {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        let ok = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
        }
        return ok == KERN_SUCCESS ? Int(info.phys_footprint >> 20) : 0
    }
}

/// The one library this process reads and writes through. iOS keeps the extension running between
/// shares, and each share used to open its own: the shared code (JavaScript, tens of MB once loaded)
/// was then in memory twice while the last share's was still held, which left a share made soon after
/// another with too little room, and iOS stopped it the moment it saved (the sheet blinked away).
@MainActor
enum ShareLibrary {
    private static var kept: Library?

    static func open() throws -> Library {
        if let kept { return kept }
        let library = try Library(tidy: false)
        ThumbnailStore.shared.use(library)
        kept = library
        return library
    }

    /// It failed: the next share opens a new one.
    static func drop() { kept = nil }

    /// Gives back what finished work left behind: after a save, and when iOS says memory is short.
    static func trim() {
        kept?.trim()
        URLCache.shared.removeAllCachedResponses()
    }
}

@MainActor @Observable
final class ShareState {
    enum Phase { case saving, saved, duplicate, failed(String) }
    /// The two libraries a save can live in.
    enum Shelf: Hashable { case collections, lifestyle }
    static let review = "review"
    var phase: Phase = .saving
    var save: Save?
    var destinations: [Destination] = []
    /// A few saves from each group for its cover, and how many each holds (never the whole library).
    var shelfPreview = Library.Shelf()
    var destination: String?          // Destination.value, or `review`
    var destinationLabel = ""
    /// The library being looked through; nil shows the confirmation.
    var shelf: Shelf?
    var readingNote: String?
    /// It wasn't sure where this goes (it's waiting in Review): the three likeliest homes, shown as
    /// tiles in place of the two library cards. Empty when it filed the save by itself.
    private(set) var picks: [Destination] = []
    /// Whether the sorter ranked any of them; if not, they're the places you file to most, and the sheet says so.
    private(set) var picksSorted = false
    /// Wait for the filing destination and suggestions before showing the controls.
    private(set) var ready = false
    var note = ""
    var requestHeight: (CGFloat) -> Void = { _ in }
    private(set) var previewHost: String?
    private(set) var previewTitle: String?
    var finish: () -> Void = {}
    var retry: () -> Void = {}
    /// Reading and saving what was shared; Done waits on it if it's still going.
    var capture: Task<Void, Never>?
    var running = false
    var errorMessage: String?
    private(set) var filing = false
    private var read: Task<[String: Any], Never>?
    var canSkip: Bool { read != nil && read?.isCancelled == false }
    var readSkipped = false
    func skipRead() {
        guard let read, !read.isCancelled else { return }
        readSkipped = true
        read.cancel()
    }
    /// Done or Undo was tapped: the sheet is on its way out, so a second tap does nothing.
    private(set) var closing = false
    private var library: Library?
    /// The sheet is showing. Off it (and not closing by Done or Undo), the standby notice is left to arrive.
    var onScreen = true
    /// This opening of the sheet, for its standby notice (SaveNotice.standby).
    let session = UUID().uuidString
    private var standby: Task<Void, Never>?
    private var noticeAllowed = false

    /// What the standby notice should say now; nil when there's nothing to say (a duplicate, a failure).
    private var standbyNow: SaveNotice.Standby? {
        switch phase {
        case .saving: .notSavedYet
        case .saved: save.map { .saved(id: $0.id, title: $0.title, destination: destinationLabel) }
        case .duplicate, .failed: nil
        }
    }

    /// Keeps one notice a few seconds ahead for as long as the sheet is open (SaveNotice.standby): if
    /// iOS closes the sheet by itself, the notice is what tells you the save went through.
    func keepNoticeReady() {
        guard standby == nil else { return }
        standby = Task { [weak self] in
            guard await SaveNotice.allowed(), !Task.isCancelled else { return }
            self?.noticeAllowed = true
            while !Task.isCancelled, let self {
                await self.pushNoticeBack()
                try? await Task.sleep(for: SaveNotice.standbyBeat)
            }
        }
    }

    private func pushNoticeBack() async {
        guard noticeAllowed, onScreen || closing, standby?.isCancelled == false, let what = standbyNow else { return }
        await SaveNotice.standby(session, what)
    }

    /// Done, Undo, a duplicate or a failure: no standby notice any more.
    private func endNotice() async {
        standby?.cancel()
        // Before permission is granted there is no notice to cancel. Do not hold
        // the host open waiting for a permission query or an unscheduled request.
        if noticeAllowed {
            await standby?.value
            SaveNotice.endStandby(session)
        }
        standby = nil
        noticeAllowed = false
    }

    func save(items: [NSExtensionItem]) async {
        running = true
        defer { running = false }
        let shared = await SharedContent.read(from: items)
        previewHost = (shared.url ?? shared.page?["url"] as? String).flatMap { URL(string: $0)?.host }
        previewTitle = shared.title ?? shared.page?["title"] as? String
        ShareTrace.note(session, "read what was shared")
        do {
            let library = try ShareLibrary.open()
            self.library = library
            guard shared.page != nil || shared.url != nil || shared.image != nil || shared.title != nil || shared.text != nil else {
                phase = .failed("No readable link, text or image came through.")
                await endNotice()
                return
            }
            var product: [String: Any]
            // A post on X opened in Safari: X's page has no text until its script runs, so its embed data is read too.
            if let page = shared.page {
                product = await library.withXPost(page)
                // A page whose own tags said little (a TikTok or Reddit post in Safari): its site's public data too.
                if product["xBundle"] == nil, ((product["description"] as? String) ?? "").count < 40 { product = await library.withLinkRead(product) }
            } else if shared.url != nil {
                let lookup = Task { await library.sharedProduct(evidence: shared.evidence) }
                read = lookup
                // Preserve quick metadata responses without holding a usable
                // caption behind the full public-page timeout on a slow connection.
                let deadline = shared.evidence.hasStructuredCaption ? Task {
                    try await Task.sleep(for: .milliseconds(750))
                    lookup.cancel()
                } : nil
                product = await lookup.value
                deadline?.cancel()
                read = nil
            } else {
                product = Library.sharedProduct(url: nil, title: shared.title, text: shared.text)
            }
            // A screenshot or photo with no link: its picture and the text read from it, on this device.
            if shared.page == nil, shared.url == nil, let image = shared.image {
                product = await ImageCapture.product(from: image)
            }
            let status = (product["igRead"] ?? product["xRead"] ?? product["linkRead"]) as? String
            if status == "off" {
                readingNote = "Public lookup is off. Saved what the app shared."
            } else if status == "none" || (readSkipped && product["igBundle"] == nil && product["xBundle"] == nil && product["linkBundle"] == nil) {
                readingNote = shared.text == nil ? "No public details came through. You can add a note or choose a destination." : "Filed using the shared text. No extra details came through."
            }
            let result = try await library.capture(product: product)
            if let dup = result.duplicateOf {
                save = dup
                // Where it lives: its Lifestyle view, its collection, or Review while it has no home yet.
                // (capture.js sends an empty collection name for those last two, so it can't be used as is.)
                let here = dup.hasOwnView ? "kind:\(dup.kind)" : dup.collectionId
                let homes = (try? await library.destinations()) ?? []
                destinationLabel = homes.first(where: { $0.value == here })?.label
                    ?? result.destination.flatMap { $0.isEmpty ? nil : $0 }
                    ?? (dup.hasOwnView ? KindStyle(dup.kind).plural : "Review")
                phase = .duplicate
                ShareTrace.note(session, "already saved")
                await endNotice()
                return
            }
            guard let s = result.save else {
                phase = .failed("Internet Binder couldn't read what was shared.")
                await endNotice()
                return
            }
            save = s
            // Where it went, as far as the save itself says (the exact name follows below).
            destinationLabel = s.hasOwnView ? KindStyle(s.kind).plural
                : (s.collectionId ?? "").isEmpty ? "Review" : (result.destination ?? "")
            // Wait for destination IDs before allowing a move.
            ready = false
            phase = .saved
            ShareTrace.note(session, "saved")
            // It's in the library: from here the standby notice says so, before anything else is read or
            // drawn. iOS has stopped the sheet for memory right after a save; the notice must not say "Not saved yet".
            await pushNoticeBack()
            Haptic.saved()
            Haptic.readyFiled()
            destinations = (try? await library.destinations()) ?? []
            shelfPreview = (try? library.shelf(excluding: s.id)) ?? Library.Shelf()
            let here = s.hasOwnView ? "kind:\(s.kind)" : s.collectionId
            if let d = destinations.first(where: { $0.value == here }) {
                destination = d.value
                destinationLabel = d.label
            } else if let here, !here.isEmpty {
                // If the list read failed, don't claim a persisted save moved to Review.
                destination = here
                if destinationLabel.isEmpty { destinationLabel = "Collections" }
            } else {
                destination = Self.review
                destinationLabel = "Review"
                picks = Library.picks(likely: result.likely, destinations: destinations, counts: shelfPreview.counts, recent: shelfPreview.recent)
                picksSorted = picks.contains { result.likely.contains($0.value) }
            }
            ready = true
            library.trim()
            UIAccessibility.post(notification: .announcement, argument: "Saved to \(destinationLabel)")
            await pushNoticeBack()
        } catch {
            phase = .failed(error.localizedDescription)
            ShareTrace.note(session, "failed")
            ShareLibrary.drop()
            Haptic.refused()
            await endNotice()
        }
    }

    /// Which library it's in now, so that card wears the check.
    var shelfNow: Shelf? {
        guard let d = destinations.first(where: { $0.value == destination }) else { return nil }
        return d.group == "lifestyle" ? .lifestyle : .collections
    }

    /// One library's groups, most saves first (a tie A–Z), as in the app.
    func groups(_ shelf: Shelf) -> [Destination] {
        destinations.filter { $0.group == (shelf == .lifestyle ? "lifestyle" : "collection") }
            .mostFirst(count: count, name: \.label)
    }

    /// How many saves a group already holds (not counting this one).
    func count(_ d: Destination) -> Int { shelfPreview.counts[d.value] ?? 0 }

    /// A few saves already in a group (not this one), pictures first, for its tile.
    func members(_ d: Destination) -> [Save] {
        shelfPreview.saves.filter { s in d.kind.map { s.kind == $0 } ?? (s.collectionId == d.value) }
    }

    func open(_ shelf: Shelf?) {
        Haptic.pageTurned()
        self.shelf = shelf
    }

    /// A choice appears as selected only after the write completes. The sheet
    /// stays open on errors so the user can retry without losing their save.
    func put(_ d: Destination) { file(destination: d.value) }

    func toReview() {
        guard destination != Self.review else { shelf = nil; return }
        file(destination: Self.review)
    }

    func createCollection(_ name: String) {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if !name.isEmpty { file(destination: "", creating: name) }
    }

    private func file(destination value: String, creating name: String? = nil) {
        guard !filing, !closing, ready, let save, let library else { return }
        filing = true
        Task {
            defer { filing = false }
            do {
                var target = value
                if let name {
                    let collection = try await library.createCollection(named: name)
                    target = collection.id
                    destinations = try await library.destinations()
                }
                let label: String
                if target == Self.review {
                    try await library.toReview([save.id])
                    label = "Review"
                } else {
                    label = try await library.put([save.id], in: target)
                }
                destination = target
                destinationLabel = label
                self.save = (try? library.save(save.id)) ?? save
                shelf = nil
                Haptic.dropped()
                UIAccessibility.post(notification: .announcement, argument: "Saved to \(label)")
                await pushNoticeBack()
            } catch {
                errorMessage = "Couldn’t move this save. Check its destination and try again."
                Haptic.refused()
            }
        }
    }

    func undo() {
        guard !filing, !closing, let save, let library else { return }
        closing = true
        ShareTrace.note(session, "Undo")
        Task {
            // The notice goes first: if iOS stops the sheet in between, a kept save with no notice is the
            // safer end than "Saved to …" for a save that is gone.
            await endNotice()
            do {
                try await library.undoSave(save.id)
                Haptic.undo()
                closeThen { [self] in await sendToICloud(save.id) }
            } catch {
                closing = false
                keepNoticeReady()
                errorMessage = "Couldn’t undo this save. Try again."
                Haptic.refused()
            }
        }
    }

    /// With iCloud sync on, the save (and what the sorter learned from it) goes up before the sheet
    /// closes, so it's on the Mac in seconds. Capped at a few seconds; what doesn't make it, the app sends.
    private func sendToICloud(_ id: String) async {
        guard SyncPreference.isOn, let library, let item = SyncID(store: "items", key: id) else { return }
        let ids = [item, SyncID(store: "kv", key: "prefs"), SyncID(store: "kv", key: "importHistory")].compactMap { $0 }
        let db = library.database
        let keys = LibraryKeys(store: KeychainLibraryKeys(accessGroup: CloudSync.keychainGroup))
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await CloudSync.push(ids, database: db, keys: keys) }
            group.addTask { try? await Task.sleep(for: .seconds(4)) }
            await group.next()
            group.cancelAll()
        }
    }

    /// Done: the save stays where it is now, and a notification says so (tap it to open the save).
    /// The tap answers at once (a tap you feel, the sheet goes); the note, the sorter's lesson, the
    /// notification and iCloud finish in the moment after, while iOS keeps the extension alive for them.
    func done() {
        guard !filing, !closing else { return }
        closing = true
        ShareTrace.note(session, "Done")
        // Nothing was saved and nothing is on its way: just close.
        if case .failed = phase { finish(); return }
        if case .duplicate = phase { finish(); return }
        Haptic.filed()
        let note = note.trimmingCharacters(in: .whitespacesAndNewlines), capture = capture
        closeThen { [self] in
            // Done while it is still saving: let the save land first instead of dropping it.
            await capture?.value
            // The real notice comes next, so the standby one goes.
            await endNotice()
            guard case .saved = phase, let save, let library else { return }
            if !note.isEmpty { try? await library.update(save.id, ["note": note]) }
            await SaveNotice.post(id: save.id, title: save.title, destination: destinationLabel)
            // Kept where it went: that's a choice the sorter learns from (a save you moved already taught it).
            try? await library.confirmFiling(save.id)
            await sendToICloud(save.id)
        }
    }

    /// Closes the sheet once the press has buzzed (a tenth of a second) and lets `work` carry on after it. The time is asked for before the sheet
    /// goes, so iOS keeps the extension running a few seconds more instead of stopping it with the sheet.
    /// If iOS says no, it does the work first and closes after, as before.
    private func closeThen(_ work: @escaping @MainActor () async -> Void) {
        let close = finish, began = Began()
        ProcessInfo.processInfo.performExpiringActivity(withReason: "Finishing a save") { expired in
            if expired {
                // Refused outright: finish here, then close. (Out of time later: nothing to do.)
                if !began.value { began.value = true; Task { @MainActor in await work(); close() } }   // work outlasts the buzz
                return
            }
            began.value = true
            let finished = DispatchSemaphore(value: 0)
            Task { @MainActor in await work(); finished.signal() }
            Task { @MainActor in try? await Task.sleep(for: Haptic.filedLength); close() }
            _ = finished.wait(timeout: .now() + 8)
        }
    }
    private final class Began: @unchecked Sendable { var value = false }
}

/// What the host app shared: Safari's page reading (ShareExtract.js, Chrome's extract.js), or a URL,
/// a title and any text from another app.
struct SharedContent {
    var page: [String: Any]?
    var image: UIImage?
    var evidence = ShareEvidence(explicitURL: nil, title: nil, fragments: [])
    var url: String? { evidence.url }
    var title: String? { evidence.title }
    var text: String? { evidence.text }

    static func read(from items: [NSExtensionItem]) async -> SharedContent {
        var out = SharedContent()
        var url: String?
        var title: String?
        var fragments: [String] = []
        var imageProvider: NSItemProvider?
        for item in items {
            if let t = item.attributedContentText?.string, !t.isEmpty {
                if title == nil { title = t } else { fragments.append(t) }
            }
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(UTType.propertyList.identifier),
                   let dict = try? await provider.loadItem(forTypeIdentifier: UTType.propertyList.identifier) as? NSDictionary,
                   let results = dict[NSExtensionJavaScriptPreprocessingResultsKey] as? [String: Any] {
                    if let json = results["product"] as? String, !json.isEmpty,
                       let product = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] {
                        out.page = product
                        return out
                    }
                    url = url ?? (results["url"] as? String)
                    title = title ?? (results["title"] as? String)
                }
                if url == nil, provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                   let link = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL,
                   ["http", "https"].contains(link.scheme?.lowercased() ?? "") {
                    url = link.absoluteString
                }
                if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                   let text = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
                    fragments.append(text)
                }
                if imageProvider == nil, provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                    imageProvider = provider
                }
            }
        }
        out.evidence = ShareEvidence(explicitURL: url, title: title, fragments: fragments)
        // Avoid decoding a full image when a usable link already came through.
        if out.url == nil, let provider = imageProvider,
           let item = try? await provider.loadItem(forTypeIdentifier: UTType.image.identifier) {
            if let img = item as? UIImage { out.image = img }
            else if let u = item as? URL { out.image = ImageCapture.load(u) }
            else if let data = item as? Data { out.image = ImageCapture.load(data) }
        }
        return out
    }
}

struct ShareCard: View {
    let state: ShareState
    @Environment(\.ks) private var t
    @Environment(\.accessibilityReduceMotion) private var reduce
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var expanded = false
    @State private var showProgress = false
    @State private var contentHeight: CGFloat?
    @State private var actionHeight: CGFloat = 68

    private var requestedHeight: CGFloat {
        // The host may constrain the scroll view. Measure its contents independently.
        if state.shelf != nil { return 680 }
        return (contentHeight ?? 304) + actionHeight + 36 // two insets and one gap
    }
    @State private var writing = false
    @State private var naming = false
    @State private var newName = ""
    @State private var query = ""
    @FocusState private var noteFocused: Bool
    // Finding a collection: the keyboard takes half the sheet, so the save card, Review and Done step aside.
    @FocusState private var searching: Bool

    var body: some View {
        @Bindable var state = state
        ZStack {
            t.table.ignoresSafeArea()
            VStack(alignment: .leading, spacing: 12) {
                if let shelf = state.shelf, !noteFocused {
                    if !searching && !typeSize.isAccessibilitySize {
                        status
                        if let save = state.save { compact(save) }
                    }
                    groups(shelf)
                } else {
                    // The scroll view grows only to its contents. Large text, a small
                    // host or the keyboard can still compress it above the actions.
                    ScrollView {
                        VStack(alignment: .leading, spacing: 12) {
                            status
                            if !noteFocused {
                                switch state.phase {
                                case .saving, .saved:
                                    compact(state.save)
                                    if let note = state.readingNote, state.ready {
                                        Label(note, systemImage: "info.circle")
                                            .font(.footnote).foregroundStyle(t.inkMuted)
                                    }
                                    if state.ready && !state.picks.isEmpty && state.destination == ShareState.review {
                                        picksStack
                                    } else {
                                        destinationRows.disabled(!state.ready).opacity(state.ready ? 1 : 0.55)
                                    }
                                case .duplicate:
                                    if let save = state.save { compact(save) }
                                case .failed:
                                    PrimarySlab("Try again", symbol: "arrow.clockwise") { state.retry() }
                                }
                            }
                        }
                        .padding(.horizontal, 2).padding(.vertical, 2)
                        .onGeometryChange(for: CGFloat.self) { ceil($0.size.height) } action: { contentHeight = $0 }
                    }
                    .scrollBounceBehavior(.basedOnSize)
                    .scrollDismissesKeyboard(.immediately)
                    .frame(maxHeight: contentHeight)
                }
                if writing {
                    TextField("Add a note", text: $state.note, axis: .vertical)
                        .focused($noteFocused)
                        .lineLimit(1...4)
                        .font(KSFont.note)
                        .padding(12).ksSurface(radius: min(t.radius, 12), scale: 0)
                }
                if !searching {
                    let buttons = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 10))
                    buttons {
                        if !writing && canWrite {
                            secondary("Add a note", "square.and.pencil") {
                                writing = true
                                noteFocused = true
                            }
                        }
                        // Done is always there, so the sheet can always be closed; tapped while it is still
                        // saving, the save finishes after the sheet has gone.
                        if case .failed = state.phase {
                            Button("Close") { state.done() }.frame(maxWidth: .infinity, minHeight: 44)
                        } else {
                            PrimarySlab("Done", symbol: "checkmark") { state.done() }
                        }
                    }
                    .onGeometryChange(for: CGFloat.self) { ceil($0.size.height) } action: { actionHeight = $0 }
                }
            }
            .padding(.horizontal, 20).padding(.top, 12).padding(.bottom, 12)
            .animation(KSMotion.or(KSMotion.sheet, reduce: reduce), value: state.shelf)
            .animation(KSMotion.or(KSMotion.settle, reduce: reduce), value: state.destination)
            .animation(KSMotion.or(KSMotion.settle, reduce: reduce), value: searching)
        }
        .disabled(state.filing || state.closing)
        .alert("Couldn’t finish", isPresented: Binding(get: { state.errorMessage != nil }, set: { if !$0 { state.errorMessage = nil } })) {
            Button("OK") { state.errorMessage = nil }
        } message: { Text(state.errorMessage ?? "") }
        .onChange(of: state.shelf) { query = "" }
        .onChange(of: state.destination) { expanded = false }
        .onChange(of: requestedHeight) { _, height in
            if !writing && !searching { state.requestHeight(height) }
        }
        .alert("New collection", isPresented: $naming) {
            TextField("Name", text: $newName)
            Button("Cancel", role: .cancel) { newName = "" }
            Button("Create") { state.createCollection(newName); newName = "" }
                .disabled(newName.trimmingCharacters(in: .whitespaces).isEmpty)
        } message: { Text("It goes straight in.") }
    }

    private var canWrite: Bool {
        switch state.phase {
        case .saving, .saved: true
        case .failed, .duplicate: false
        }
    }

    @ViewBuilder private var status: some View {
        HStack(spacing: 8) {
            switch state.phase {
            case .saving:
                HStack(spacing: 8) {
                    if showProgress {
                        ProgressView().controlSize(.small).accessibilityHidden(true)
                        Text(state.canSkip ? "Reading details…" : "Saving…")
                            .font(.headline).foregroundStyle(t.ink)
                        if state.canSkip {
                            Spacer(minLength: 0)
                            Button("Save now") { state.skipRead() }
                                .font(.subheadline.weight(.semibold)).foregroundStyle(t.accent)
                                .frame(minHeight: 44)
                                .accessibilityHint("Saves without waiting for more details.")
                        }
                    } else {
                        Label("Internet Binder", systemImage: "books.vertical")
                            .font(.headline).foregroundStyle(t.ink)
                    }
                }
                .task(id: state.running) {
                    showProgress = false
                    try? await Task.sleep(for: .milliseconds(450))
                    guard !Task.isCancelled, case .saving = state.phase else { return }
                    showProgress = true
                }
            case .saved:
                if state.filing {
                    ProgressView().controlSize(.small)
                    Text("Moving save").font(.headline).foregroundStyle(t.ink)
                } else {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(KindStyle("recipe").color)
                    Text(state.destinationLabel.isEmpty ? "Saved" : "Saved to \(state.destinationLabel)")
                        .font(KSFont.name(.title3)).foregroundStyle(t.ink).lineLimit(2).accessibilityAddTraits(.isHeader)
                }
            case .duplicate:
                Image(systemName: "bookmark.fill").foregroundStyle(t.accent)
                Text("Already saved in \(state.destinationLabel)").font(.subheadline.weight(.semibold)).foregroundStyle(t.ink)
            case .failed(let message):
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(t.stamp)
                Text(message).font(.subheadline).foregroundStyle(t.ink)
            }
            Spacer()
            if case .saved = state.phase, state.ready {
                Button("Undo") { state.undo() }
                    .font(.subheadline.weight(.semibold)).foregroundStyle(t.accent)
                    .frame(minWidth: 44, minHeight: 44)
            }
        }
        .frame(minHeight: 44)
    }

    private func compact(_ save: Save?) -> some View {
        HStack(spacing: 12) {
            if !typeSize.isAccessibilitySize {
                let width: CGFloat = state.shelf == nil ? 70 : 48
                Group {
                    if let save {
                        SaveImage(save, symbolSize: 24)
                    } else {
                        Image(systemName: "link").foregroundStyle(t.inkMuted)
                            .frame(maxWidth: .infinity, maxHeight: .infinity).background(t.well)
                    }
                }
                .frame(width: width, height: width)
                .clipShape(RoundedRectangle(cornerRadius: min(t.radius, 12))).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(save?.host ?? state.previewHost ?? "Shared item")
                    .font(.caption.weight(.semibold)).foregroundStyle(t.inkMuted).lineLimit(1)
                Text(save?.title ?? state.previewTitle ?? "Shared content")
                    .font(KSFont.name(.headline)).foregroundStyle(t.ink)
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                    .redacted(reason: save == nil && state.previewTitle == nil ? .placeholder : [])
                if let fact = save?.fact, !fact.isEmpty {
                    Text(fact).font(.footnote).foregroundStyle(t.inkMuted).lineLimit(2)
                }
                if save?.isFinishing == true { Text("Finishing details…").font(.caption).foregroundStyle(t.inkMuted) }
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }

    private var destinationRows: some View {
        let review = state.destination == ShareState.review
        return VStack(spacing: 0) {
            if expanded || review {
                if !review {
                    row("Change destination", "arrow.up.arrow.down", detail: "Hide", accessory: "chevron.up") { expanded = false }
                    Divider()
                }
                row("Lifestyle", "square.grid.2x2", detail: state.shelfNow == .lifestyle ? state.destinationLabel : nil) {
                    state.open(.lifestyle)
                }
                Divider()
                row("Collections", "folder", detail: state.shelfNow == .collections ? state.destinationLabel : nil) {
                    state.open(.collections)
                }
            } else {
                row("Change destination", "arrow.left.arrow.right",
                    detail: state.shelfNow.map { $0 == .lifestyle ? "Lifestyle" : "Collections" },
                    accessory: "chevron.down") { expanded = true }
            }
            Divider()
            row(review ? "Waiting in Review" : "Move to Review", "tray", accessory: review ? "checkmark" : nil) {
                state.toReview()
            }
            .accessibilityLabel("Review")
            .accessibilityAddTraits(review ? .isSelected : [])
        }
        .padding(.horizontal, 14).ksSurface()
    }

    private func row(_ title: String, _ symbol: String, detail: String? = nil,
                     accessory: String? = "chevron.right", action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: symbol).foregroundStyle(t.accent).frame(width: 22)
                let labels = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 3))
                    : AnyLayout(HStackLayout(spacing: 6))
                labels {
                    Text(title).font(.body.weight(.medium)).foregroundStyle(t.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                    if let detail {
                        Text(detail).font(.subheadline).foregroundStyle(t.inkMuted).lineLimit(2)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if let accessory {
                    Image(systemName: accessory).font(.footnote.weight(.semibold)).foregroundStyle(t.inkMuted)
                }
            }
            .multilineTextAlignment(.leading).padding(.vertical, 6).frame(minHeight: 54).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(title))
        .accessibilityValue(Text(detail ?? ""))
    }

    // MARK: not sure: the three likeliest homes

    /// It couldn't decide, so the three likeliest homes are one tap away, with the two libraries and
    /// Review as a small row underneath. When it filed the save by itself, the sheet is as it always was.
    private var picksStack: some View {
        let waiting = state.destination == ShareState.review
        let large = typeSize.isAccessibilitySize
        return VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(state.picksSorted ? "Suggested destinations" : state.shelfPreview.recent.isEmpty ? "Frequently used" : "Recently used")
                    .font(KSFont.name(.title3)).foregroundStyle(t.ink).accessibilityAddTraits(.isHeader)
                if waiting {
                    Text("Choose a destination or keep it in Review.")
                        .font(.subheadline).foregroundStyle(t.inkMuted)
                }
            }
            let tiles = large ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(alignment: .top, spacing: 10))
            tiles {
                ForEach(state.picks) { d in
                    Button { state.put(d) } label: { large ? AnyView(pickRow(d)) : AnyView(pickTile(d)) }
                        .buttonStyle(PressStyle())
                        .accessibilityHint("Puts it here.")
                }
            }
            Text("Somewhere else").font(.footnote.weight(.medium)).foregroundStyle(t.inkMuted).accessibilityAddTraits(.isHeader)
            let chips = large ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
            chips {
                elsewhere(.collections, "Collections", symbol: "bag")
                elsewhere(.lifestyle, "Lifestyle", symbol: "sparkles")
                chip(waiting ? "In Review" : "Review", symbol: waiting ? "checkmark" : "tray", on: waiting) { state.toReview() }
                    .accessibilityLabel("Review")
                    .accessibilityValue(waiting ? "It's waiting in Review" : "")
                    .accessibilityHint("Puts it here until you pick a home.")
                    .accessibilityAddTraits(waiting ? [.isButton, .isSelected] : .isButton)
            }
        }
    }

    private func pickTile(_ d: Destination) -> some View {
        let items = state.members(d), n = state.count(d)
        let k = d.kind.map(KindStyle.init)
        let here = state.destination == d.value
        return GroupTile(d.label, subtitle: n == 0 ? "Empty" : (n == 1 ? "1 save" : "\(n) saves"),
                         cover: items.first(where: \.hasImage) ?? items.first, symbol: k?.symbol ?? "bag",
                         tint: k?.color ?? KindStyle("product").color, kind: d.kind, selected: here, compact: true)
            .overlay(alignment: .topLeading) {
                if here {
                    Image(systemName: "checkmark.circle.fill").font(.title3)
                        .foregroundStyle(k?.color ?? KindStyle("product").color, t.paper)
                        .padding(12)
                        .transition(.scale.combined(with: .opacity))
                }
            }
            .frame(maxWidth: .infinity)
    }

    /// Large text: a pick as a row, its name taking the width.
    private func pickRow(_ d: Destination) -> some View {
        let n = state.count(d), k = d.kind.map(KindStyle.init)
        let here = state.destination == d.value
        return HStack(spacing: 12) {
            Image(systemName: k?.symbol ?? "bag").foregroundStyle(k?.color ?? KindStyle("product").color)
            VStack(alignment: .leading, spacing: 1) {
                Text(d.label).font(KSFont.name(.headline)).foregroundStyle(t.ink)
                Text(n == 1 ? "1 save" : "\(n) saves").font(.footnote).foregroundStyle(t.inkMuted)
            }
            Spacer(minLength: 0)
            if here { Image(systemName: "checkmark.circle.fill").font(.title3).foregroundStyle(k?.color ?? KindStyle("product").color) }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .ksSurface(stroke: here ? t.ink : nil)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(d.label)
        .accessibilityValue(n == 1 ? "1 save" : "\(n) saves")
        .accessibilityAddTraits(here ? [.isButton, .isSelected] : .isButton)
    }

    /// One of the two libraries, small: opens its groups. It wears the mark when the save is in one of
    /// its groups that isn't among the three tiles.
    private func elsewhere(_ shelf: ShareState.Shelf, _ title: String, symbol: String) -> some View {
        let here = state.shelfNow == shelf && !state.picks.contains { $0.value == state.destination }
        return chip(title, symbol: here ? "checkmark" : symbol, on: here) { state.open(shelf) }
            .accessibilityLabel(title)
            .accessibilityValue(here ? "It's in \(state.destinationLabel)" : "")
            .accessibilityHint("Shows its groups.")
            .accessibilityAddTraits(here ? [.isButton, .isSelected] : .isButton)
    }

    private func chip(_ title: String, symbol: String, on: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: symbol).imageScale(.small).foregroundStyle(on ? t.accent : t.inkMuted)
                Text(title).font(.subheadline.weight(on ? .semibold : .medium)).foregroundStyle(t.ink).lineLimit(1).minimumScaleFactor(0.8)
            }
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity, minHeight: 46)
            .background(on ? t.highlight.opacity(0.25) : t.well, in: Capsule())
            .overlay { Capsule().strokeBorder(on ? t.ink : t.line, lineWidth: 1) }
            .contentShape(Capsule())
        }
        .buttonStyle(PressStyle())
        .accessibilityElement(children: .ignore)
    }

    /// Always there: not sure yet, so it waits in Review.
    private var reviewRow: some View {
        let here = state.destination == ShareState.review
        return Button { state.toReview() } label: {
            HStack(spacing: 12) {
                Image(systemName: here ? "tray.full.fill" : "tray").font(.body.weight(.medium)).foregroundStyle(t.accent)
                VStack(alignment: .leading, spacing: 1) {
                    Text(here ? "Waiting in Review" : "Not sure? Put it in Review").font(.subheadline.weight(.semibold)).foregroundStyle(t.ink)
                    Text("Choose a destination later.").font(.caption).foregroundStyle(t.inkMuted)
                }
                Spacer(minLength: 0)
                if here { Image(systemName: "checkmark").font(.subheadline.weight(.bold)).foregroundStyle(t.accent) }
            }
            .padding(.horizontal, 14).frame(minHeight: 56)
            .background(RoundedRectangle(cornerRadius: t.radius, style: .continuous).strokeBorder(here ? t.ink : t.ink.opacity(0.4), style: StrokeStyle(lineWidth: 1, dash: here ? [] : [4, 3])))
            .background(here ? t.highlight.opacity(0.25) : .clear, in: RoundedRectangle(cornerRadius: t.radius, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(here ? "Waiting in Review" : "Put it in Review")
        .accessibilityAddTraits(here ? [.isButton, .isSelected] : .isButton)
    }

    // MARK: one library's groups

    private func groups(_ shelf: ShareState.Shelf) -> some View {
        let lifestyle = shelf == .lifestyle
        return VStack(alignment: .leading, spacing: 12) {
            pageHeader(lifestyle ? "Lifestyle" : "Collections", lifestyle ? "Pick the view it belongs in" : "Pick a collection, or start one")
            // Collections only (Lifestyle's views are few): find one by name; nothing found names a new one.
            if !lifestyle {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(t.inkMuted)
                    TextField("Find a collection", text: $query)
                        .focused($searching)
                        .textInputAutocapitalization(.words).autocorrectionDisabled().submitLabel(.search)
                        // Search with nothing found starts the collection it names.
                        .onSubmit {
                            let q = query.trimmingCharacters(in: .whitespaces)
                            if !q.isEmpty, !state.groups(shelf).contains(where: { $0.label.localizedStandardContains(q) }) { newName = q; naming = true }
                        }
                    if !query.isEmpty {
                        Button { query = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(t.inkMuted) }
                            .accessibilityLabel("Clear")
                    }
                }
                .font(.subheadline).foregroundStyle(t.ink)
                .padding(.horizontal, 12).frame(minHeight: 44)
                .ksSurface(radius: min(t.radius, 12), scale: 0)
            }
            let q = query.trimmingCharacters(in: .whitespaces)
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 100), spacing: 14)], spacing: 16) {
                    if !lifestyle {
                        Button { newName = q; naming = true } label: { NewGroupTile(q.isEmpty ? "New collection" : "New “\(q)”") }
                            .buttonStyle(PressStyle())
                    }
                    ForEach(state.groups(shelf).filter { lifestyle || q.isEmpty || $0.label.localizedStandardContains(q) }) { d in
                        let items = state.members(d), n = state.count(d)
                        let k = d.kind.map(KindStyle.init)
                        let here = state.destination == d.value
                        Button { state.put(d) } label: {
                            GroupTile(d.label, subtitle: n == 0 ? "Empty" : (n == 1 ? "1 save" : "\(n) saves"),
                                      cover: items.first(where: \.hasImage) ?? items.first, symbol: k?.symbol ?? "bag",
                                      tint: k?.color ?? KindStyle("product").color, kind: d.kind, selected: here, compact: true)
                                .overlay(alignment: .topLeading) {
                                    if here {
                                        Image(systemName: "checkmark.circle.fill").font(.title3)
                                            .foregroundStyle(k?.color ?? KindStyle("product").color, t.paper)
                                            .padding(12)
                                    }
                                }
                        }
                        .buttonStyle(PressStyle())
                    }
                }
                .padding(.horizontal, 4).padding(.top, 8).padding(.bottom, 28)
            }
            .scrollIndicatorsFlash(onAppear: true)
            // The last row fades under the Review row, so it reads as "scroll for more".
            .mask {
                VStack(spacing: 0) {
                    Color.black
                    LinearGradient(colors: [.black, .black.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: 28)
                }
            }
            .scrollDismissesKeyboard(.immediately)
            .frame(maxHeight: .infinity)
            if !searching { reviewRow }
        }
    }

    private func pageHeader(_ title: String, _ subtitle: String) -> some View {
        HStack(spacing: 6) {
            Button { state.open(nil) } label: { GlassIcon("chevron.left", font: .headline) }
                .buttonStyle(.plain)
                .accessibilityLabel("Back")
            VStack(alignment: .leading, spacing: 0) {
                Text(title).font(KSFont.name(.title3)).foregroundStyle(t.ink).accessibilityAddTraits(.isHeader)
                Text(subtitle).font(.footnote).foregroundStyle(t.inkMuted)
            }
            .padding(.leading, 4)
            Spacer()
        }
    }

    private func secondary(_ title: String, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: symbol).font(.subheadline.weight(.medium)).foregroundStyle(t.ink)
                .frame(maxWidth: .infinity, minHeight: 48)
                .ksSurface(radius: t.controlRadius.isInfinite ? 24 : t.controlRadius, scale: 0.75)
        }
        .buttonStyle(PressStyle())
    }
}
