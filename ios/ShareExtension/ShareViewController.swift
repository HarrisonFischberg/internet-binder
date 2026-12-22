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
            state.sharedOnly = false
            state.startOver()
            Task { [state] in await state.save(items: items) }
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
    var sharedOnly = false
    /// It wasn't sure where this goes (it's waiting in Review): the three likeliest homes, shown as
    /// tiles in place of the two library cards. Empty when it filed the save by itself.
    private(set) var picks: [Destination] = []
    /// Whether the sorter ranked any of them; if not, they're the places you file to most, and the sheet says so.
    private(set) var picksSorted = false
    /// Wait for the filing destination and suggestions before showing the controls.
    private(set) var ready = false
    var note = ""
    var waiting = Library.Waiting()
    private(set) var previewHost: String?
    private(set) var previewTitle: String?
    var finish: () -> Void = {}
    var retry: () -> Void = {}
    var running = false
    var errorMessage: String?
    private(set) var filing = false
    private(set) var savingNote = false
    private var read: Task<ReadShare, Never>?
    var canSkip: Bool { read != nil && read?.isCancelled == false }
    /// Stops the read: the save is completed with what was shared.
    func skipRead() { read?.cancel() }
    /// The bare link, in the library while its page is still being read. The sheet doesn't show it yet, but
    /// if iOS takes the sheet away now the save is safe and the app finishes it (WaitingShares.swift).
    private var written: Library.CaptureResult?
    /// Completing that save, for as long as its page is being read.
    private var completing: Task<Completion, Never>?
    /// How completing it went.
    enum Completion: Sendable {
        /// The save as it is now, or the post you already had that the link led to.
        case done(Library.CaptureResult, sharedOnly: Bool)
        /// Still the bare link: nobody answered (the app tries again), or it couldn't be written.
        case asItStands
        /// Undone or deleted meanwhile.
        case gone
    }
    /// How long the sheet says "Saving…" for the page before it shows the save as it stands. A post usually
    /// answers in well under a second (165 to 300 ms measured), so by 6 s it is a bad connection, which can
    /// go on for 15 to 20 s before the read gives up; that is long past the point where people swipe away.
    /// Six seconds still lets a slow phone network, or a short link's two rounds, finish on the card.
    private static let longestWait: Duration = .seconds(6)
    /// You put it somewhere yourself, so a read that lands late leaves the card's choice alone.
    private var moved = false
    /// The card shows the bare link, and its page may still land.
    private var stillReading = false
    /// Try again: nothing was saved the last time.
    func startOver() {
        written = nil
        completing = nil
        moved = false
        stillReading = false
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
        case .saving:
            // In the library already, with its page still being read: saved, as far as you're concerned.
            guard let written, let link = written.save else { return .notSavedYet }
            return .saved(id: link.id, title: link.title, destination: Self.label(written))
        case .saved:
            guard let save else { return nil }
            return .saved(id: save.id, title: save.title, destination: destinationLabel)
        case .duplicate, .failed: return nil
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
            let share: SharedLink? = shared.page.map { SharedLink(page: $0) } ?? (shared.url == nil ? nil : SharedLink(shared.evidence))
            if let share, library.readsPage(share) {
                try await saveThenRead(share, attachment: shared.attachment, in: library)
                return
            }
            var product: [String: Any]
            if let share {
                // Nothing to read, or Settings says not to: this only notes why.
                product = await library.readShared(share).product
            } else {
                product = Library.sharedProduct(url: nil, title: shared.title, text: shared.text)
            }
            // A screenshot or photo with no link: its picture and the text read from it, on this device.
            if share == nil, let image = shared.image {
                product = await ImageCapture.product(from: image)
            } else if let provider = shared.attachment, let image = await SharedContent.loadImage(provider) {
                // Only the local capture rules see the OCR.
                product["attachedOCR"] = await ImageCapture.ocr(from: image)
            }
            let status = (product["igRead"] ?? product["xRead"] ?? product["linkRead"]) as? String
            sharedOnly = status == "off" || status == "none"
            await show(try await library.capture(product: product), in: library)
        } catch {
            phase = .failed(error.localizedDescription)
            ShareTrace.note(session, "failed")
            ShareLibrary.drop()
            Haptic.refused()
            await endNotice()
        }
    }

    /// A link whose page is read: the bare link is in the library before that, and the same save is completed
    /// when the page lands. Throws only while nothing is saved yet.
    private func saveThenRead(_ share: SharedLink, attachment: NSItemProvider?, in library: Library) async throws {
        // An Instagram post is asked for while the shared code is still loading.
        let early = library.canReadAtOnce(share) ? library.startReading(share) : nil
        let first: Library.CaptureResult
        do {
            first = try await library.begin(share)
        } catch {
            early?.cancel()
            throw error
        }
        guard let bare = first.save else {
            // Already saved: nothing is read for it.
            early?.cancel()
            await show(first, in: library)
            return
        }
        written = first
        ShareTrace.note(session, "link saved")
        let lookup = early ?? library.startReading(share)
        read = lookup
        // Preserve quick metadata responses without holding a usable
        // caption behind the full public-page timeout on a slow connection.
        let deadline = share.evidence.hasStructuredCaption ? Task {
            try await Task.sleep(for: .milliseconds(750))
            lookup.cancel()
        } : nil
        let work = Task { () -> Completion in
            var page = await lookup.value
            deadline?.cancel()
            read = nil
            // Read after the optional public lookup. Only the local capture rules see the OCR.
            if let attachment, let image = await SharedContent.loadImage(attachment) {
                page.product["attachedOCR"] = await ImageCapture.ocr(from: image)
            } else if page.unanswered, await library.readLater(bare.id) {
                return .asItStands
            }
            do {
                guard let result = try await library.finish(bare.id, with: page) else { return .gone }
                return .done(result, sharedOnly: page.sharedOnly)
            } catch {
                ShareTrace.note(session, "details not saved")
                return .asItStands
            }
        }
        completing = work
        // It's in the library: from here the standby notice says so.
        await pushNoticeBack()
        let news = await Self.value(of: work, within: Self.longestWait)
        switch news {
        case .done(let result, sharedOnly: let only)?:
            sharedOnly = only
            await show(result, in: library)
            return
        case .asItStands?:
            sharedOnly = true
            await show(first, in: library)
            return
        case .gone?:
            // Removed in the app beside this sheet (iPad): nothing left to show.
            closing = true
            await endNotice()
            finish()
            return
        case nil: break
        }
        ShareTrace.note(session, "still reading")
        stillReading = true
        sharedOnly = true
        await show(first, in: library)
        await landed(await work.value, in: library)
    }

    /// The page landed after the sheet had stopped waiting for it: the card catches up, unless you are on
    /// your way out. What you chose or typed meanwhile stays (capture.js finishCapture kept it as well).
    private func landed(_ news: Completion, in library: Library) async {
        stillReading = false
        guard !closing, case .done(let result, sharedOnly: let only) = news else { return }
        ShareTrace.note(session, "details landed")
        if let kept = result.duplicateOf {
            // The bare link gave way to the post you already had, so what you typed goes on that one.
            let typed = note.trimmingCharacters(in: .whitespacesAndNewlines)
            // Unless Done had already put it there.
            if !typed.isEmpty, !(kept.note ?? "").contains(typed) { try? await library.saveShareNote([kept.note ?? "", typed].filter { !$0.isEmpty }.joined(separator: " "), for: kept.id) }
            shelf = nil
            await show(result, in: library)
            return
        }
        guard let s = result.save else { return }
        sharedOnly = only
        save = s
        guard !moved, !filing, !savingNote, shelf == nil else { return }
        let homes = (try? await library.destinations()) ?? destinations
        guard !moved, !filing, !savingNote, !closing else { return }
        destinations = homes
        place(result, s)
        UIAccessibility.post(notification: .announcement, argument: "Saved to \(destinationLabel)")
        await pushNoticeBack()
        library.trim()
    }

    /// What `task` gives, or nil when it takes longer than `limit`. The task itself carries on.
    private static func value(of task: Task<Completion, Never>, within limit: Duration) async -> Completion? {
        let (news, post) = AsyncStream.makeStream(of: Completion?.self)
        let waiting = Task {
            post.yield(await task.value)
            post.finish()
        }
        let timer = Task {
            do { try await Task.sleep(for: limit) } catch { return }
            post.yield(nil)
            post.finish()
        }
        defer {
            timer.cancel()
            waiting.cancel()
        }
        for await first in news { return first }
        return nil
    }

    /// Where a save went, as far as the save itself says.
    private static func label(_ result: Library.CaptureResult) -> String {
        guard let s = result.save else { return "" }
        return s.hasOwnView ? KindStyle(s.kind).plural
            : (s.collectionId ?? "").isEmpty ? "Review" : (result.destination ?? "")
    }

    /// Puts what was saved on the sheet: the save and where it went, or the one it duplicates.
    private func show(_ result: Library.CaptureResult, in library: Library) async {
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
        destinationLabel = Self.label(result)
        // Wait for destination IDs before allowing a move.
        ready = false
        phase = .saved
        ShareTrace.note(session, "saved")
        // It's in the library: from here the standby notice says so, before anything else is read or
        // drawn. iOS has stopped the sheet for memory right after a save; the notice must not say "Not saved yet".
        Haptic.saved()
        await pushNoticeBack()
        // Done is available now. Skip destination artwork if already closing.
        guard !closing else { return }
        Haptic.readyFiled()
        // Rank shelf covers off the main thread while destination IDs load.
        // A large library should never block the preview or Done button.
        let covers = Task.detached(priority: .userInitiated) {
            (try? library.shelf(excluding: s.id)) ?? Library.Shelf()
        }
        destinations = (try? await library.destinations()) ?? []
        guard !closing else { return }
        let needsSuggestions = !s.hasOwnView && (s.collectionId ?? "").isEmpty
        if needsSuggestions { shelfPreview = await covers.value }
        guard !closing else { return }
        place(result, s)
        ready = true
        UIAccessibility.post(notification: .announcement, argument: "Saved to \(destinationLabel)")
        await pushNoticeBack()
        if !needsSuggestions { shelfPreview = await covers.value }
        if picks.isEmpty && !closing {
            waiting = await Task.detached(priority: .userInitiated) {
                (try? library.waiting(excluding: s.id)) ?? Library.Waiting()
            }.value
        }
        library.trim()
    }

    /// The card's destination for a save, and the likeliest homes when it is waiting in Review.
    private func place(_ result: Library.CaptureResult, _ s: Save) {
        let here = s.hasOwnView ? "kind:\(s.kind)" : s.collectionId
        destinationLabel = Self.label(result)
        picks = []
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

    func members(_ shelf: Shelf) -> [Save] {
        shelfPreview.saves.filter { shelf == .lifestyle ? $0.hasOwnView : !($0.collectionId ?? "").isEmpty }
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
        guard !filing, !savingNote, !closing, ready, let save, let library else { return }
        filing = true
        moved = true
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
        guard !filing, !savingNote, !closing, let save, let library else { return }
        closing = true
        ShareTrace.note(session, "Undo")
        Task {
            // The notice goes first: if iOS stops the sheet in between, a kept save with no notice is the
            // safer end than "Saved to …" for a save that is gone.
            await endNotice()
            do {
                try await library.undoSave(save.id)
                read?.cancel()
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

    /// Only optional work can outlive the sheet. Keep a failed note editable
    /// on the original save so retrying never creates a second item.
    func done() {
        guard !filing, !savingNote, !closing else { return }
        switch phase {
        case .saving: return
        case .failed, .duplicate:
            closing = true
            finish()
            return
        case .saved: break
        }
        guard let save, let library else { return }
        savingNote = true
        ShareTrace.note(session, "Done")
        Task {
            do {
                try await library.saveShareNote(note, for: save.id)
            } catch {
                savingNote = false
                errorMessage = "Your item was saved, but the note couldn’t be confirmed. " + error.localizedDescription
                Haptic.refused()
                return
            }
            closing = true
            savingNote = false
            Haptic.filed()
            // Its page is still being read: a little longer, so what goes to iCloud is the finished save. If
            // that isn't enough (or iOS stops the extension first), the app finishes it.
            let reading = stillReading ? completing : nil
            closeThen { [self] in
                var id = save.id, title = save.title, place = destinationLabel
                if let reading, case .done(let result, sharedOnly: _)? = await Self.value(of: reading, within: .milliseconds(2500)),
                   let now = result.save ?? result.duplicateOf {
                    id = now.id
                    title = now.title
                    // Where the finished save is, unless you chose a place: the card only knew the link.
                    if result.duplicateOf != nil {
                        let home = now.hasOwnView ? KindStyle(now.kind).plural : (result.destination ?? "")
                        place = home.isEmpty ? "Review" : home
                    } else if !moved { place = Self.label(result) }
                }
                await endNotice()
                await SaveNotice.post(id: id, title: title, destination: place)
                // Only a place you were shown for the finished save is one you agreed to.
                if reading == nil { try? await library.confirmFiling(id) }
                await sendToICloud(id)
            }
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
    var attachment: NSItemProvider?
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
                // Prefer a separate picture to a link provider's optional preview.
                if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier),
                   imageProvider == nil || imageProvider?.registeredTypeIdentifiers.contains(UTType.url.identifier) == true {
                    imageProvider = provider
                }
            }
        }
        out.evidence = ShareEvidence(explicitURL: url, title: title, fragments: fragments)
        if let provider = imageProvider {
            if out.url == nil && out.page == nil {
                out.image = await loadImage(provider)
            } else if !out.evidence.hasStructuredCaption {
                out.attachment = provider
            }
        }
        return out
    }

    static func loadImage(_ provider: NSItemProvider) async -> UIImage? {
        guard let item = try? await provider.loadItem(forTypeIdentifier: UTType.image.identifier) else { return nil }
        if let img = item as? UIImage { return img }
        if let url = item as? URL, url.isFileURL { return ImageCapture.load(url) }
        if let data = item as? Data { return ImageCapture.load(data) }
        return nil
    }
}

struct ShareCard: View {
    let state: ShareState
    @Environment(\.ks) private var t
    @Environment(\.accessibilityReduceMotion) private var reduce
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var slowRead = false
    @State private var writing = false
    @State private var naming = false
    @State private var newName = ""
    @State private var query = ""
    @FocusState private var noteFocused: Bool
    // Finding a collection: the keyboard takes half the sheet, so the save card, Review and Done step aside.
    @FocusState private var searching: Bool

    // iOS presents a share extension as a full-height sheet, so the whole sheet is the table: the save
    // drawn as its object, and under the thumb the two libraries it can live in (Collections and
    // Lifestyle). Tap one to look through its groups and tap a group to put it there; Review is always
    // one tap away for when you're not sure.
    var body: some View {
        @Bindable var state = state
        ZStack {
            // The page's plain colour, not the app's moving table (TableBackground): that one is redrawn 24
            // times a second into full-screen buffers, tens of MB on a phone, and with the shared code loaded
            // it left a save so little room that iOS sometimes stopped the sheet as it saved. OrbitLines
            // (still, drawn once) carries the look here.
            t.table.ignoresSafeArea().onTapGesture { noteFocused = false }
            OrbitLines()
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 0) {
                    status
                    if let save = state.save, state.shelf == nil, !noteFocused, !searching {
                        let summary = save.captureSummary
                        Label(summary.text, systemImage: summary.needsReview ? "info.circle" : "list.bullet")
                            .font(.footnote).foregroundStyle(summary.needsReview ? t.ink : t.inkMuted)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel(summary.text)
                            .accessibilityIdentifier("capture.summary")
                    }
                }
                if let save = state.save {
                    // Accessibility text sizes: the save as its small card, so the three choices and Done fit.
                    if state.shelf == nil && !typeSize.isAccessibilitySize && !noteFocused {
                        Spacer(minLength: 4)
                        SaveObject(save)
                            .frame(maxWidth: 210)
                            .frame(maxWidth: .infinity)
                            // Set down a touch askew, like the card in Chrome's popup.
                            .rotationEffect(.degrees(-2))
                            .transition(reduce ? .opacity : .scale(scale: 0.94).combined(with: .opacity))
                        Spacer(minLength: 12)
                    } else if !searching {
                        compact(save).transition(.opacity)
                    }
                } else if case .saving = state.phase {
                    Spacer()
                    VStack(spacing: 12) {
                        ProgressView()
                        if slowRead, let hint = state.previewTitle ?? state.previewHost {
                            Text(hint).font(.headline).foregroundStyle(t.ink).lineLimit(2)
                                .multilineTextAlignment(.center)
                        }
                        if slowRead && state.canSkip {
                            Button("Save without waiting for details") { state.skipRead() }
                                .font(.subheadline.weight(.semibold)).foregroundStyle(t.accent)
                                .frame(minHeight: 44)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .task {
                        slowRead = false
                        do { try await Task.sleep(for: .seconds(1)) } catch { return }
                        slowRead = true
                    }
                    Spacer()
                } else {
                    Spacer()
                }
                if case .failed = state.phase {
                    Button("Try again") { state.retry() }.frame(minHeight: 44)
                }
                if case .saved = state.phase, state.ready, !noteFocused {
                    Group {
                        if let shelf = state.shelf { groups(shelf) } else { libraries }
                    }
                    .transition(reduce ? .opacity : .asymmetric(insertion: .move(edge: .trailing).combined(with: .opacity),
                                                                 removal: .move(edge: .leading).combined(with: .opacity)))
                }
                if writing {
                    TextField("Add a note", text: $state.note, axis: .vertical)
                        .focused($noteFocused)
                        .font(KSFont.note)
                        .padding(12).ksSurface(radius: min(t.radius, 12), scale: 0)
                }
                if !searching { HStack(spacing: 10) {
                    if case .saved = state.phase, !writing {
                        secondary("Add a note", "square.and.pencil") {
                            writing = true
                            noteFocused = true
                        }
                    }
                    switch state.phase {
                    case .saving:
                        PrimarySlab("Saving…", symbol: "hourglass") {}.disabled(true)
                    case .failed:
                        PrimarySlab("Close", symbol: "xmark") { state.done() }
                    case .saved, .duplicate:
                        PrimarySlab("Done", symbol: "checkmark") { state.done() }
                    }
                } }
            }
            .padding(.horizontal, 20).padding(.top, 20).padding(.bottom, 12)
            .animation(KSMotion.or(KSMotion.sheet, reduce: reduce), value: state.shelf)
            .animation(KSMotion.or(KSMotion.settle, reduce: reduce), value: state.destination)
            .animation(KSMotion.or(KSMotion.settle, reduce: reduce), value: searching)
        }
        .disabled(state.filing || state.savingNote || state.closing)
        .alert("Couldn’t finish", isPresented: Binding(get: { state.errorMessage != nil }, set: { if !$0 { state.errorMessage = nil } })) {
            Button("OK") { state.errorMessage = nil }
        } message: { Text(state.errorMessage ?? "") }
        .animation(KSMotion.or(KSMotion.settle, reduce: reduce), value: state.save?.id)
        .onChange(of: state.shelf) { query = "" }
        .alert("New collection", isPresented: $naming) {
            TextField("Name", text: $newName)
            Button("Cancel", role: .cancel) { newName = "" }
            Button("Create") { state.createCollection(newName); newName = "" }
                .disabled(newName.trimmingCharacters(in: .whitespaces).isEmpty)
        } message: { Text("It goes straight in.") }
    }

    @ViewBuilder private var status: some View {
        HStack(spacing: 8) {
            switch state.phase {
            case .saving:
                ProgressView().controlSize(.small)
                Text("Saving").font(.subheadline.weight(.semibold)).foregroundStyle(t.ink)
            case .saved:
                Image(systemName: "checkmark.circle.fill").foregroundStyle(KindStyle("recipe").color)
                Text(state.filing ? "Moving…" : "Saved").font(.subheadline.weight(.semibold)).foregroundStyle(t.ink)
                if state.sharedOnly { Text("· shared details only").font(.footnote).foregroundStyle(t.inkMuted) }
                else if state.save?.isFinishing == true { Text("· finishing details").font(.subheadline).foregroundStyle(t.inkMuted) }
            case .duplicate:
                Image(systemName: "bookmark.fill").foregroundStyle(t.accent)
                Text("Already saved in \(state.destinationLabel)").font(.subheadline.weight(.semibold)).foregroundStyle(t.ink)
            case .failed(let message):
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(t.stamp)
                Text(message).font(.subheadline).foregroundStyle(t.ink)
            }
            Spacer()
            if case .saved = state.phase {
                Button("Undo") { state.undo() }
                    .font(.subheadline.weight(.semibold)).foregroundStyle(t.accent)
                    .frame(minWidth: 44, minHeight: 44)
            }
        }
        .frame(minHeight: 30)
    }

    /// While looking through a library: the save as a small card, so the groups get the room.
    private func compact(_ save: Save) -> some View {
        HStack(spacing: 12) {
            SaveImage(save, symbolSize: 18).frame(width: 52, height: 52).clipShape(RoundedRectangle(cornerRadius: 3))
            VStack(alignment: .leading, spacing: 2) {
                Text(save.title).font(KSFont.name(.headline)).foregroundStyle(t.ink).lineLimit(2)
                HStack(spacing: 5) {
                    Image(systemName: icon(state.destination)).imageScale(.small)
                    Text("In \(state.destinationLabel)").contentTransition(.opacity)
                }
                .font(.subheadline.weight(.medium)).foregroundStyle(tint(state.destination))
            }
            Spacer(minLength: 0)
        }
        .padding(10).ksSurface()
    }

    private func icon(_ value: String?) -> String {
        if value == ShareState.review { return "tray" }
        if let d = state.destinations.first(where: { $0.value == value }), let k = d.kind { return KindStyle(k).symbol }
        return "bag"
    }

    private func tint(_ value: String?) -> Color {
        if value == ShareState.review { return t.accent }
        if let d = state.destinations.first(where: { $0.value == value }), let k = d.kind { return KindStyle(k).color }
        return KindStyle("product").color
    }

    // MARK: the two libraries

    @ViewBuilder private var libraries: some View {
        if typeSize.isAccessibilitySize {
            // One card per row, scrolling above Done, so nothing is pushed off the sheet.
            ScrollView { librariesStack.padding(.horizontal, 2).padding(.bottom, 8) }
                .scrollBounceBehavior(.basedOnSize)
        } else {
            librariesStack
        }
    }

    @ViewBuilder private var librariesStack: some View {
        if state.picks.isEmpty { cardsStack } else { picksStack }
    }

    // MARK: not sure: the three likeliest homes

    /// It couldn't decide, so the three likeliest homes are one tap away, with the two libraries and
    /// Review as a small row underneath. When it filed the save by itself, the sheet is as it always was.
    private var picksStack: some View {
        let waiting = state.destination == ShareState.review
        let large = typeSize.isAccessibilitySize
        return VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text("Where does it live?").font(KSFont.name(.title3)).foregroundStyle(t.ink).accessibilityAddTraits(.isHeader)
                Group {
                    if waiting {
                        Text("Not sure about this one. ").foregroundStyle(t.inkMuted)
                        + Text(state.picksSorted ? "Tap where it goes." : state.shelfPreview.recent.isEmpty ? "Your most used:" : "Used lately:").foregroundStyle(t.ink).fontWeight(.semibold)
                    } else {
                        Text("It's in ").foregroundStyle(t.inkMuted)
                        + Text(state.destinationLabel).foregroundStyle(tint(state.destination)).fontWeight(.semibold)
                    }
                }
                .font(.subheadline)
                .contentTransition(.opacity)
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

    // MARK: sure: the two libraries

    private var cardsStack: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text("Where does it live?").font(KSFont.name(.title3)).foregroundStyle(t.ink).accessibilityAddTraits(.isHeader)
                (Text(state.destination == ShareState.review ? "For now it's waiting in " : "Internet Binder put it in ").foregroundStyle(t.inkMuted)
                 + Text(state.destinationLabel).foregroundStyle(tint(state.destination)).fontWeight(.semibold))
                    .font(.subheadline)
                    .contentTransition(.opacity)
            }
            let rows = typeSize.isAccessibilitySize
            let stack = rows ? AnyLayout(VStackLayout(spacing: 12)) : AnyLayout(HStackLayout(spacing: 12))
            stack {
                libraryCard(.collections, "Collections", "Your saves, sorted", symbol: "bag", tint: KindStyle("product").color, row: rows)
                libraryCard(.lifestyle, "Lifestyle", "Recipes, places & more", symbol: "sparkles", tint: KindStyle("recipe").color, row: rows)
            }
            reviewCard
        }
    }

    private func libraryCard(_ shelf: ShareState.Shelf, _ title: String, _ caption: String, symbol: String, tint: Color, row: Bool = false) -> some View {
        let here = state.shelfNow == shelf
        let count = state.groups(shelf).count
        let words = VStack(alignment: .leading, spacing: 2) {
            Text(title).font(KSFont.name(.title3)).foregroundStyle(t.ink)
            Text(here ? state.destinationLabel : caption).font(.footnote).foregroundStyle(here ? tint : t.inkMuted).lineLimit(row ? 3 : 1)
        }
        let tally = HStack(spacing: 4) {
            Text(shelf == .lifestyle ? (count == 1 ? "1 kind" : "\(count) kinds") : (count == 1 ? "1 collection" : "\(count) collections"))
            Image(systemName: "chevron.right").imageScale(.small)
        }
        .font(.caption.weight(.medium)).foregroundStyle(t.inkMuted)
        let check = Image(systemName: "checkmark.circle.fill").font(.title3).foregroundStyle(tint)
            .transition(.scale.combined(with: .opacity))
        return Button { state.open(shelf) } label: {
            Group {
                if row {
                    // Large text: a row like the Review card, the words taking the width.
                    HStack(alignment: .top, spacing: 14) {
                        VStack(alignment: .leading, spacing: 8) { words; tally }
                        Spacer(minLength: 0)
                        if here { check }
                    }
                } else {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(alignment: .top) {
                            CoverFan(state.members(shelf), symbol: symbol, tint: tint, size: 58)
                            Spacer(minLength: 0)
                            if here { check }
                        }
                        words
                        tally
                    }
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .topLeading)
            .fixedSize(horizontal: false, vertical: true)
            .ksSurface(stroke: here ? t.ink : nil)
            .overlay { if here && t.outline == 0 { RoundedRectangle(cornerRadius: t.radius, style: .continuous).strokeBorder(t.ink, lineWidth: 2) } }
        }
        .buttonStyle(PressStyle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue(here ? "It's in \(state.destinationLabel)" : caption)
        .accessibilityHint("Shows its groups.")
        .accessibilityAddTraits(here ? [.isButton, .isSelected] : .isButton)
    }

    /// Always there: not sure yet, so it waits in Review.
    private var reviewRow: some View {
        let here = state.destination == ShareState.review
        return Button { state.toReview() } label: {
            HStack(spacing: 12) {
                Image(systemName: here ? "tray.full.fill" : "tray").font(.body.weight(.medium)).foregroundStyle(t.accent)
                VStack(alignment: .leading, spacing: 1) {
                    Text(here ? "Waiting in Review" : "Not sure? Put it in Review").font(.subheadline.weight(.semibold)).foregroundStyle(t.ink)
                    Text("Internet Binder suggests a home for it later.").font(.caption).foregroundStyle(t.inkMuted)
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

    // MARK: Review

    /// Not sure yet: Review as a third card, drawn like the two libraries, with a fan of what's already
    /// waiting there. One tap files it; Internet Binder suggests a home for it later.
    private var reviewCard: some View {
        let here = state.destination == ShareState.review
        let n = state.waiting.count
        let others = n == 0 ? "Waiting here" : (n == 1 ? "Waiting here with 1 other" : "Waiting here with \(n) others")
        let caption = here ? others : (n == 0 ? "Internet Binder suggests a home later" : "\(n) waiting · Internet Binder suggests a home later")
        return Button { state.toReview() } label: {
            HStack(alignment: typeSize.isAccessibilitySize ? .top : .center, spacing: 14) {
                if !typeSize.isAccessibilitySize { CoverFan(state.waiting.saves, symbol: "tray", tint: t.accent, size: 46) }
                VStack(alignment: .leading, spacing: 2) {
                    Text("Review").font(KSFont.name(.title3)).foregroundStyle(t.ink)
                    Text(caption).font(.footnote).foregroundStyle(here ? t.ink : t.inkMuted).lineLimit(typeSize.isAccessibilitySize ? 4 : 2)
                }
                Spacer(minLength: 0)
                if here {
                    Image(systemName: "checkmark.circle.fill").font(.title3).foregroundStyle(t.accent)
                        .transition(.scale.combined(with: .opacity))
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .ksSurface(stroke: here ? t.ink : nil)
            .overlay { if here && t.outline == 0 { RoundedRectangle(cornerRadius: t.radius, style: .continuous).strokeBorder(t.ink, lineWidth: 2) } }
        }
        .buttonStyle(PressStyle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Review")
        .accessibilityValue(here ? "It's in Review. \(others)" : caption)
        .accessibilityHint("Puts it here until you pick a home.")
        .accessibilityAddTraits(here ? [.isButton, .isSelected] : .isButton)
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

/// The page behind Chrome's save popup (looks.css), in every look: faint orbit rings around a point low
/// on the right, and a few stars that thin out toward the top. Still and drawn in one pass, no images
/// (an extension has little memory); nothing for VoiceOver; plain with Increase Contrast.
private struct OrbitLines: View {
    @Environment(\.ks) private var t
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast

    var body: some View {
        if contrast != .increased {
            Canvas { ctx, size in
                let w = size.width, h = size.height
                // Rings 140 pt apart, one point wide, in the ink at 5%: wider than tall, as the popup's are.
                let centre = CGPoint(x: w * 0.78, y: h * 0.78), squash = (0.7 * h) / (1.2 * w)
                var rings = Path()
                var rx: CGFloat = 140
                while rx < (w + h) * 2 {
                    rings.addEllipse(in: CGRect(x: centre.x - rx, y: centre.y - rx * squash, width: rx * 2, height: rx * 2 * squash))
                    rx += 140
                }
                ctx.stroke(rings, with: .color(t.ink.opacity(0.05)), lineWidth: 1)
                // Two grids of dots, out of step with each other, fading in down the sheet.
                let dark = scheme == .dark
                for (step, start, r, color) in [(CGSize(width: 173, height: 151), CGPoint(x: 86, y: 75), 0.8, dark ? Color.white.opacity(0.55) : t.ink.opacity(0.3)),
                                                (CGSize(width: 229, height: 197), CGPoint(x: 175, y: 187), 0.9, t.detail.opacity(0.5))] {
                    var y = start.y
                    while y < h {
                        let fade = min(1, max(0, (y / h - 0.15) / 0.55))
                        var dots = Path(), x = start.x
                        while x < w {
                            dots.addEllipse(in: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2))
                            x += step.width
                        }
                        ctx.fill(dots, with: .color(color.opacity(fade)))
                        y += step.height
                    }
                }
            }
            .ignoresSafeArea()
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }
}
