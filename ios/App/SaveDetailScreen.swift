import SwiftUI
import MapKit
import KeepsakeKit
import KeepsakeUI

/// One save, opened from its card. The kind decides the panel and the one primary action:
/// a place → Directions, a recipe → its checklist and steps, anything else → Open.
struct SaveDetailScreen: View {
    let save: Save
    @Environment(LibraryModel.self) private var model
    @Environment(\.ks) private var t
    @Environment(\.openURL) private var openURL
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.dismiss) private var dismiss
    @State private var detail: SaveDetail?
    @State private var checked: Set<Int> = []
    @State private var cooking = false
    @State private var goalSheet = false
    @State private var editing = false
    @State private var fixingPlace = false
    @State private var destinations: [Destination] = []
    /// A place choice being saved (its index; -1 for None of these): its button shows progress, the rest wait.
    @State private var choosing: Int?
    /// Import recipe from a link: the sheet where you paste the page with the real recipe.
    @State private var linkSheet = false

    /// The latest copy (a stamp or an edit updates it in place).
    private var current: Save { model.index.byId[save.id] ?? save }
    private var d: JSONValue? { current.details }
    private var isDone: Bool { current.status == "done" }
    private var isPurchased: Bool { current.purchased == true }
    /// Things to buy: products, and anything filed in a collection.
    private var canBuy: Bool { current.kind == "product" || !(current.collectionId ?? "").isEmpty }
    private var isInstagram: Bool { (current.host ?? "").hasSuffix("instagram.com") }
    private var isXPost: Bool { XPost.isPost(current.url) }
    /// The recipe's steps, without wordless lines (older saves kept Instagram's "." spacers).
    private var steps: [String] { (d?["steps"]?.array?.compactMap(\.string) ?? []).filter { $0.contains(where: { $0.isLetter || $0.isNumber }) } }

    /// Body text: serif in Paper & Ink, SF Pro everywhere else.
    private var reading: Font { t.style == .paper ? .system(.body, design: .serif) : .body }

    var body: some View {
        ZStack(alignment: .bottom) {
            TableBackground()
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    hero
                    titleBlock
                    marks
                    // The lowest prices found for it, and the button that finds them (also on the Wish List).
                    if canBuy && !isPurchased { DealPanel(save: current) }
                    if current.needsCollection && current.purchased != true { FilingPanel(save: current) }
                    panel
                    if let note = current.note, !note.isEmpty {
                        Text("“\(note)”").font(KSFont.note).foregroundStyle(t.inkMuted)
                    }
                    source
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 24)
            }
        }
        // One layer at the bottom: the save's primary action, docked. The tabs step aside on a save (the
        // stack hides them: RootView's Stack).
        .safeAreaInset(edge: .bottom, spacing: 0) { dock }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if canBuy && !isPurchased {
                // Something to buy: one button for every way to give it more to go on (a store link, the
                // exact product, prices, another read by AI).
                ToolbarItem(placement: .primaryAction) { ProductHelpMenu(save: current) }
            } else if model.aiReady {
                ToolbarItem(placement: .primaryAction) { FixWithAIButton(saves: [current], what: "it") }
            }
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button("Edit", systemImage: "pencil") { editing = true }
                    if current.kind == "recipe" {
                        Button("Import Recipe from Link", systemImage: "link") { linkSheet = true }
                    }
                    if current.autoFiled {
                        Button("Not this kind", systemImage: "arrow.uturn.backward.circle") { model.notThisKind(current) }
                            .disabled(model.notThisKindBusy.contains(current.id))
                    }
                    Menu("Move to…", systemImage: "folder") {
                        Button("New collection…", systemImage: "plus") { model.newCollectionFor = [current.id] }
                        ForEach(destinations) { d in
                            Button(d.label) {
                                Task {
                                    guard let name = try? await model.library?.put([current.id], in: d.value, learn: "strong") else {
                                        return model.failed("Couldn't move to \(d.label). Try again.")
                                    }
                                    Haptic.dropped()
                                    model.refresh()
                                    model.show("Moved to \(name)")
                                }
                            }
                        }
                    }
                    if canBuy {
                        Button(isPurchased ? "Not purchased" : "Mark purchased", systemImage: "bag.badge.checkmark") { togglePurchased() }
                    }
                    if current.url != nil {
                        Button("Share", systemImage: "square.and.arrow.up") { SaveSharing.present(current) }
                    }
                    Button("Move to Trash", systemImage: "trash", role: .destructive) {
                        Task { await model.trash(current); dismiss() }
                    }
                } label: { Image(systemName: "ellipsis") }
                .accessibilityLabel("More")
            }
        }
        .task {
            try? await model.library?.core.call("store.markOpened", [save.id])
            destinations = (try? await model.library?.destinations()) ?? []
        }
        .sheet(isPresented: $fixingPlace) {
            PlaceFixSheet(save: current) { Task { await reload() } }
        }
        .onChange(of: current.details?["ingredients"]?.array) { before, after in
            // Match each occurrence once, even when the same ingredient appears twice.
            var remaining = Set((before ?? []).indices)
            var next = Set<Int>()
            for (index, line) in (after ?? []).enumerated() {
                if let old = remaining.filter({ before?[$0] == line }).min() {
                    remaining.remove(old)
                    if checked.contains(old) { next.insert(index) }
                }
            }
            checked = next
        }
        .onChange(of: current.details) { Task { await reload() } }
        .sheet(isPresented: $editing) { EditSaveSheet(save: current) }
        .sheet(isPresented: $linkSheet) {
            RecipeLinkSheet(save: current) { Task { await reload() } }
        }
        .task(id: "\(current.status ?? "")\(current.title)") { await reload() }
        .fullScreenCover(isPresented: $cooking) {
            CookingView(save: current, steps: steps,
                        ingredients: d?["ingredients"]?.array?.compactMap(\.string) ?? []) {
                Task { await model.setDone(current, true) }
                model.celebrate("Cooked!")
            }
        }
        .sheet(isPresented: $goalSheet) {
            GoalSheet { perWeek, weeks in
                Task {
                    _ = try? await model.library?.createGoal(itemId: current.id, perWeek: perWeek, weeks: weeks)
                    Haptic.settled()
                    await reload()
                }
            }
        }
    }

    private func reload() async {
        detail = try? await model.library?.detail(save.id)
        if current.kind == "workout" { model.widgetsChanged() }
    }

    private var goal: GoalView? { detail?.goals.first { $0.progress.status == "active" } ?? detail?.goals.last }

    // MARK: hero

    @ViewBuilder private var hero: some View {
        if current.kind == "place", let pin = current.placePin {
            VStack(spacing: 0) {
                Map(initialPosition: .region(MKCoordinateRegion(center: pin, latitudinalMeters: 800, longitudinalMeters: 800))) {
                    Marker(current.title, coordinate: pin).tint(KindStyle("place").color)
                }
                .id([pin.latitude, pin.longitude])
                .mapStyle(.standard(elevation: .flat, emphasis: .muted, pointsOfInterest: .excludingAll))
                .frame(height: 280)
                .overlay(alignment: .topTrailing) { Stamp(kind: "place", size: 44).padding(12) }
                .accessibilityElement(children: .ignore)   // the map's street names aren't for VoiceOver
                .accessibilityLabel("Map of \(current.title)")
                .accessibilityHint("Use Directions below to go there.")
            }
            .ksSurface()
            .padding(.top, 8)
        } else if current.hasImage && (current.kind == "book" || current.kind == "media") {
            // A cover or poster stands upright, like the thing itself.
            Button {
                if let url = current.url.flatMap(URL.init(string:)) { openURL(url) }
            } label: {
                SaveImage(current, symbolSize: 48)
                    .frame(width: 200, height: 300)
                    .ksSurface()
            }
            .buttonStyle(PressStyle())
            .disabled(current.url == nil)
            .accessibilityLabel(current.kind == "book" ? "Cover of \(current.title)" : "Poster for \(current.title)")
            .accessibilityHint(current.url == nil ? "" : "Opens \(current.host ?? "the page")")
            .frame(maxWidth: .infinity)
            .padding(.top, 8)
        } else if current.hasImage {
            // The picture opens where it came from: an Instagram reel's thumbnail (with its play
            // button) plays the reel.
            Button {
                if let url = current.url.flatMap(URL.init(string:)) { openURL(url) }
            } label: {
                SaveImage(current, symbolSize: 48)
                    .frame(height: 300).frame(maxWidth: .infinity).clipped()
                    .ksSurface()
            }
            .buttonStyle(PressStyle())
            .disabled(current.url == nil)
            .accessibilityLabel(isInstagram ? "Open the post on Instagram" : isXPost ? "Open the post on X" : "Open \(current.host ?? "the page")")
            .padding(.top, 8)
        } else {
            // No picture: the kind chip and title below lead (a card here would say the title twice).
            Color.clear.frame(height: 8)
        }
    }

    private var titleBlock: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                KindLabel(kind: current.kind)
                Spacer()
                if current.autoFiled {
                    Button { model.notThisKind(current) } label: {
                        Text("Not this kind").font(.subheadline.weight(.semibold)).foregroundStyle(t.accent).frame(minHeight: 44)
                    }
                    .accessibilityLabel("Not this kind")
                    .disabled(model.notThisKindBusy.contains(current.id))
                    .accessibilityHint("Moves it out of \(KindStyle(current.kind).label) to Review. You can undo it.")
                }
            }
            Text(current.title).font(KSFont.display()).foregroundStyle(t.ink).accessibilityAddTraits(.isHeader)
                .fixedSize(horizontal: false, vertical: true)
            if let fact = current.fact, !fact.isEmpty { Text(fact).font(.subheadline).foregroundStyle(t.inkMuted) }
            let summary = current.captureSummary
            let editable = current.kind == "recipe" || current.kind == "workout"
            if editable || summary.needsReview {
                HStack(spacing: 12) {
                    Label(summary.text, systemImage: summary.needsReview ? "info.circle" : "list.bullet")
                        .font(.subheadline).foregroundStyle(t.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(summary.text)
                        .accessibilityIdentifier("capture.summary")
                    if editable {
                        Spacer(minLength: 0)
                        Button("Edit") { editing = true }
                            .font(.subheadline.weight(.semibold)).foregroundStyle(t.accent)
                            .frame(minWidth: 44, minHeight: 44)
                            .accessibilityLabel("Edit details")
                            .accessibilityIdentifier("edit.details")
                    }
                }
            }
            if current.kind == "article" || current.kind == "video" {
                let author = d?["author"]?.string
                let byline = [author == d?["siteName"]?.string || (d?["siteName"]?.string ?? "").isEmpty ? nil : author,
                              d?["publishedOn"]?.string].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                if !byline.isEmpty { Text(byline).font(.subheadline).foregroundStyle(t.inkMuted) }
            }
        }
    }

    // MARK: kind panels

    @ViewBuilder private var panel: some View {
        switch current.kind {
        case "place": VStack(alignment: .leading, spacing: 12) { sourceNote; placeChoicesCard; placePanel }
        case "recipe": VStack(alignment: .leading, spacing: 12) { sourceNote; basedOnNote; swapRecipeLink; recipePanel }
        case "workout": VStack(alignment: .leading, spacing: 12) { sourceNote; workoutPanel }
        case "product": productPanel
        case "book", "media": shelfPanel
        default:
            if let text = [current.description, current.instagram?.caption].compactMap({ $0 }).first(where: { !$0.isEmpty }) {
                Text(text).font(reading).foregroundStyle(t.ink).lineSpacing(4)
            }
        }
    }

    /// Where the card's details came from ("Recipe read by AI"), worked out by Chrome's labels.
    @ViewBuilder private var sourceNote: some View {
        if let label = detail?.sourceLabel, !label.isEmpty {
            Text(label).font(KSFont.note).foregroundStyle(t.inkMuted)
        }
    }

    /// A recipe found online because the post never wrote one down (understand.js readRecipe): where it's
    /// from, with its link, so nobody takes it for the creator's own.
    @ViewBuilder private var basedOnNote: some View {
        if let based = detail?.basedOn, let link = URL(string: based.url) {
            let site = based.site.flatMap { $0.isEmpty ? nil : $0 } ?? link.host() ?? "another site"
            // A page you pointed it to yourself, or a close one AI found because the post never shared its recipe.
            let mine = based.linked == true
            let lead = mine ? "Recipe from " : "Based on a recipe from "
            let note = !mine ? "The post didn't share its recipe, so AI found a close one. It may differ from the video."
                : based.readByAI == true ? "The link you added. AI read the recipe from the page; check it before you cook." : "The link you added."
            Button { openURL(link) } label: {
                // Accessibility sizes: the icon sits above the words so they get the card's full width.
                (typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(alignment: .top, spacing: 12))) {
                    Image(systemName: "link").font(.subheadline.weight(.semibold)).foregroundStyle(KindStyle("recipe").color)
                        .padding(.top, 2).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 4) {
                        (Text(lead) + Text(site).fontWeight(.semibold).underline())
                            .font(.subheadline).foregroundStyle(t.ink)
                        Text(note)
                            .font(.footnote).foregroundStyle(t.inkMuted)
                    }
                    .multilineTextAlignment(.leading)
                    if !typeSize.isAccessibilitySize {
                        Spacer(minLength: 0)
                        Image(systemName: "arrow.up.right").font(.subheadline.weight(.semibold)).foregroundStyle(t.inkMuted).accessibilityHidden(true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(14)
                .frame(minHeight: 44)
                .ksSurface()
                .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .accessibilityLabel(mine ? "Recipe from \(site), the link you added." : "Based on a recipe from \(site). It may differ from the video.")
            .accessibilityHint("Opens \(site)")
            .accessibilityIdentifier("recipe.basedOn")
        }
    }

    /// What your AI provider found the thing to be (understand.js understandProduct): the shop page's own
    /// facts first, then the provider's summary, labelled as its own words, then what the post said.
    @ViewBuilder private var productPanel: some View {
        let brand = [d?["brand"]?.string, d?["model"]?.string, d?["category"]?.string].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        let shopText = d?["shopDescription"]?.string ?? ""
        let specs = d?["specs"]?.array ?? []
        let features = d?["features"]?.array?.compactMap(\.string) ?? []
        let summary = d?["summary"]?.string ?? ""
        let shop = d?["shopName"]?.string ?? ""
        let stock = d?["availability"]?.string ?? ""
        let caption = [current.instagram?.caption, current.description].compactMap { $0 }.first(where: { !$0.isEmpty })
        VStack(alignment: .leading, spacing: 18) {
            if !brand.isEmpty || !shopText.isEmpty || !specs.isEmpty || !features.isEmpty || !stock.isEmpty {
                card(shop.isEmpty ? "About it" : "From \(shop)") {
                    VStack(alignment: .leading, spacing: 10) {
                        if !brand.isEmpty { Text(brand).font(.subheadline.weight(.semibold)).foregroundStyle(t.inkMuted) }
                        if !shopText.isEmpty { Text(shopText).font(reading).foregroundStyle(t.ink).lineSpacing(3) }
                        ForEach(Array(specs.enumerated()), id: \.offset) { _, s in
                            if let label = s["label"]?.string, let value = s["value"]?.string {
                                HStack(alignment: .firstTextBaseline, spacing: 12) {
                                    Text(label).font(.subheadline).foregroundStyle(t.inkMuted).frame(minWidth: 90, alignment: .leading)
                                    Text(value).font(reading).foregroundStyle(t.ink)
                                    Spacer(minLength: 0)
                                }
                                .padding(.vertical, 4)
                                .overlay(alignment: .bottom) { rule }
                            }
                        }
                        ForEach(features, id: \.self) { f in
                            Label(f, systemImage: "checkmark").font(reading).foregroundStyle(t.ink)
                        }
                        if !stock.isEmpty {
                            Text(stock == "in_stock" ? "In stock when checked" : "Out of stock when checked").font(.subheadline.weight(.semibold))
                                .foregroundStyle(stock == "in_stock" ? KindStyle("product").color : t.inkMuted)
                        }
                    }
                }
                .textSelection(.enabled)
            }
            if !summary.isEmpty { aiSummary(summary) }
            if let caption, caption != shopText {
                VStack(alignment: .leading, spacing: 6) {
                    if !summary.isEmpty || !shopText.isEmpty {
                        Text(isInstagram || isXPost ? "The post said" : "Saved with it").font(.caption.weight(.semibold)).foregroundStyle(t.inkMuted)
                    }
                    Text(caption).font(reading).foregroundStyle(summary.isEmpty && shopText.isEmpty ? t.ink : t.inkMuted).lineSpacing(4)
                }
            }
        }
    }

    /// Your AI provider's own words, labelled as such.
    private func aiSummary(_ summary: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("AI summary").font(.caption.weight(.semibold)).foregroundStyle(t.ink)
                .padding(.horizontal, 8).padding(.vertical, 2)
                .background(Capsule().fill(t.stamp.opacity(0.18)))
            Text(summary).font(reading).foregroundStyle(t.ink).lineSpacing(3)
        }
        .accessibilityElement(children: .combine)
    }

    /// A book, film or show (Chrome's shelfFacts): what it's about, its facts, and for a film or show where
    /// it streams, as your provider's web search found it (understand.js readTitle).
    @ViewBuilder private var shelfPanel: some View {
        let summary = d?["summary"]?.string ?? ""
        let caption = [current.description, current.instagram?.caption].compactMap { $0 }.first(where: { !$0.isEmpty })
        let facts = shelfFacts
        let watch = d?["watch"]?.array ?? []
        VStack(alignment: .leading, spacing: 18) {
            if !summary.isEmpty { aiSummary(summary) }
            else if let caption { Text(caption).font(reading).foregroundStyle(t.ink).lineSpacing(4) }
            if !watch.isEmpty { watchCard(watch) }
            if !facts.isEmpty {
                card("About it") {
                    ForEach(facts, id: \.0) { label, value in
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            Text(label).font(.subheadline).foregroundStyle(t.inkMuted).frame(minWidth: 96, alignment: .leading)
                            Text(value).font(reading).foregroundStyle(t.ink)
                            Spacer(minLength: 0)
                        }
                        .padding(.vertical, 8)
                        .overlay(alignment: .bottom) { if label != facts.last?.0 { rule } }   // the card's edge closes the last
                        .accessibilityElement(children: .combine)
                    }
                }
            }
        }
    }

    private var shelfFacts: [(String, String)] {
        func s(_ k: String) -> String { d?[k]?.string ?? "" }
        func n(_ k: String) -> Int? { d?[k]?.number.map { Int($0) } }
        let genres = d?["genres"]?.array?.compactMap(\.string).joined(separator: ", ") ?? ""
        // What the line under the title already says ("Henry David Thoreau · 1854") isn't repeated here.
        let said = Set((current.fact ?? "").components(separatedBy: " · "))
        var out: [(String, String)] = []
        if current.kind == "book" {
            if !s("author").isEmpty { out.append(("By", s("author"))) }
            if let y = n("year") { out.append(("Published", String(y))) }
            if let p = n("pages") { out.append(("Pages", String(p))) }
            if !genres.isEmpty { out.append(("Genre", genres)) }
            return out.filter { !said.contains($0.1) }
        }
        let series = s("format") == "series"
        if let y = n("year") { out.append((series ? "Aired" : "Year", series && n("endYear") != nil && n("endYear") != y ? "\(y)–\(n("endYear")!)" : String(y))) }
        if !s("director").isEmpty { out.append((series ? "Created by" : "Directed by", s("director"))) }
        if let cast = d?["cast"]?.array?.compactMap(\.string), !cast.isEmpty { out.append(("Starring", cast.joined(separator: ", "))) }
        if series, let seasons = n("seasons") {
            let eps = n("episodes").map { " · \($0) episode\($0 == 1 ? "" : "s")" } ?? ""
            out.append(("Seasons", "\(seasons)\(eps)"))
        }
        if !series, let m = n("runtimeMinutes") { out.append(("Runtime", m >= 60 ? "\(m / 60) h \(m % 60) min" : "\(m) min")) }
        if !genres.isEmpty { out.append(("Genre", genres)) }
        return out.filter { !said.contains($0.1) }
    }

    /// Where to watch: each service opens its page for the title when the search found one.
    private func watchCard(_ watch: [JSONValue]) -> some View {
        let code = d?["watchRegion"]?.string ?? ""
        let region = code.isEmpty ? "" : Locale.current.localizedString(forRegionCode: code) ?? code
        let checked = (d?["watchCheckedOn"]?.string).flatMap { day -> String? in
            let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"
            return f.date(from: day)?.formatted(.dateTime.month(.abbreviated).day().year())
        }
        let how = ["subscription": "Subscription", "free": "Free", "rent": "Rent", "buy": "Buy"]
        return card("Where to watch") {
            ForEach(Array(watch.enumerated()), id: \.offset) { _, w in
                let service = w["service"]?.string ?? ""
                let kind = how[w["how"]?.string ?? ""] ?? ""
                let link = (w["url"]?.string).flatMap(URL.init(string:))
                Button {
                    if let link { openURL(link) }
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(service).font(KSFont.name(.body)).foregroundStyle(t.ink)
                        if !kind.isEmpty { Text(kind).font(.subheadline).foregroundStyle(t.inkMuted) }
                        Spacer(minLength: 0)
                        if link != nil { Image(systemName: "arrow.up.right").font(.subheadline.weight(.semibold)).foregroundStyle(KindStyle("media").color).accessibilityHidden(true) }
                    }
                    .frame(minHeight: 44)
                    .overlay(alignment: .bottom) { rule }
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .disabled(link == nil)
                .accessibilityLabel([service, kind].filter { !$0.isEmpty }.joined(separator: ", "))
                .accessibilityHint(link == nil ? "" : "Opens \(service)")
            }
            Text(["Found by AI", region.isEmpty ? nil : code == "US" || code == "GB" ? "in the \(region)" : "in \(region)", checked.map { "on \($0)" }].compactMap { $0 }.joined(separator: " ") + ". Run AI again to check.")
                .font(.footnote).foregroundStyle(t.inkMuted).padding(.top, 8)
        }
    }

    private func isDrafted(_ field: String) -> Bool { detail?.drafted?.contains(field) ?? false }

    /// Fix with AI found more than one place it couldn't tell apart (or one it couldn't confirm): each with
    /// where it came from, to pick or dismiss. Nothing was written to the save until you pick.
    @ViewBuilder private var placeChoicesCard: some View {
        if let choices = current.placeChoices, !choices.isEmpty {
            card(choices.count == 1 ? "Is this the place?" : "Which place is it?") {
                Text(choices.count == 1 ? "Fix with AI found this but couldn't confirm it. Nothing changes until you choose." : "Fix with AI found \(choices.count) places that match the post. Nothing changes until you choose.")
                    .font(.footnote).foregroundStyle(t.inkMuted).padding(.bottom, 4)
                ForEach(Array(choices.enumerated()), id: \.offset) { i, c in placeChoiceRow(c, index: i) }
                Button { Task { await act(-1, done: "Choices cleared. The place is as it was.") { try await $0.dismissPlaceChoices(current.id) } } } label: {
                    if choosing == -1 { ProgressView() } else { Text("None of these") }
                }
                .font(.subheadline.weight(.semibold)).foregroundStyle(t.inkMuted)
                .frame(minHeight: 44)
                .disabled(choosing != nil)
                .accessibilityHint("Clears these choices. The save stays as it is.")
            }
        }
    }

    private func placeChoiceRow(_ c: Save.PlaceChoice, index: Int) -> some View {
        let address = [c.address, c.locality, c.region].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
        let from = Self.placeSource(c)
        // Accessibility sizes: the button goes under the words so they get the full width.
        return (typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(alignment: .center, spacing: 12))) {
            VStack(alignment: .leading, spacing: 3) {
                Text(c.name).font(.body.weight(.semibold)).foregroundStyle(t.ink)
                Text(address.isEmpty ? "No address confirmed" : address).font(.subheadline).foregroundStyle(address.isEmpty ? t.inkMuted : t.ink)
                Text(from).font(.caption).foregroundStyle(t.inkMuted)
            }
            if !typeSize.isAccessibilitySize { Spacer(minLength: 8) }
            Button { Task { await act(index, done: "Saved as \(c.name)") { try await $0.choosePlace(current.id, index: index) } } } label: {
                if choosing == index { ProgressView() } else { Text("This one") }
            }
                .buttonStyle(.bordered).tint(KindStyle("place").color)
                .frame(minHeight: 44)
                .disabled(choosing != nil)
                .accessibilityLabel(address.isEmpty ? "Choose \(c.name)" : "Choose \(c.name), \(address)")
        }
        .padding(.vertical, 10)
        .overlay(alignment: .bottom) { rule }
        .accessibilityElement(children: .contain)
    }

    /// "OpenStreetMap · confirmed by a linked page": where a choice came from and what agreed with it.
    static func placeSource(_ c: Save.PlaceChoice) -> String {
        var host = ""
        if let u = c.url, let h = URL(string: u)?.host() { host = h.replacingOccurrences(of: "www.", with: "") }
        let origin = c.source == "openstreetmap" ? "OpenStreetMap" : host.isEmpty ? "Web search" : "Web search · \(host)"
        let checks = (c.confirmedBy ?? []).filter { $0 != "openstreetmap" || c.source != "openstreetmap" }.map { ["openstreetmap": "OpenStreetMap", "cited-page": "a linked page", "post": "the post"][$0] ?? $0 }
        return checks.isEmpty ? origin : "\(origin) · confirmed by \(checks.joined(separator: " and "))"
    }

    /// Picks or dismisses, then says so with Undo (a look-alike branch is easy to mis-tap); a failure says so too.
    private func act(_ which: Int, done: String, _ run: @escaping (Library) async throws -> Save) async {
        guard let lib = model.library, choosing == nil else { return }
        choosing = which
        defer { choosing = nil }
        let id = current.id
        do {
            _ = try await run(lib)
            Haptic.settled()
            await model.reload()
            model.show(done) { [model] in
                try? await lib.undoPlace(id)
                Haptic.undo()
                await model.reload()
            }
        } catch {
            Haptic.refused()
            model.show("Couldn't save that. Try again.")
        }
    }

    private var placePanel: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !current.placeAddress.isEmpty {
                ruled("mappin", current.placeAddress).textSelection(.enabled)
            }
            let what = [d?["category"]?.string, d?["cuisine"]?.string, d?["priceRange"]?.string]
                .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
            if !what.isEmpty, what != current.fact { ruled("tag", what) }
            if let phone = d?["phone"]?.string, !phone.isEmpty {
                if let call = current.callURL {
                    Button { openURL(call) } label: { ruled("phone", phone) }
                        .accessibilityLabel("Call \(phone)")
                } else {
                    ruled("phone", phone).textSelection(.enabled)
                }
            }
            if let website = current.webLink("website") {
                Link(destination: website) { ruled("globe", website.host() ?? "Website") }
            }
            if let menu = current.webLink("menuUrl") {
                Link(destination: menu) { ruled("menucard", "View menu") }
            }
            if let hours = d?["hours"]?.array?.compactMap(\.string), !hours.isEmpty {
                ruled("clock", hours.joined(separator: "\n"))
            }
            Button { fixingPlace = true } label: {
                Label("Fix place", systemImage: "mappin.and.ellipse")
                    .font(.subheadline.weight(.semibold)).foregroundStyle(t.accent).frame(minHeight: 44)
            }
            if let text = [current.instagram?.caption, current.description].compactMap({ $0 }).first(where: { !$0.isEmpty }) {
                Text(text).font(reading).foregroundStyle(t.ink).lineSpacing(4).textSelection(.enabled)
            }
        }
    }

    private var recipePanel: some View {
        VStack(alignment: .leading, spacing: 18) {
            let ingredients = d?["ingredients"]?.array?.compactMap(\.string) ?? []
            if !ingredients.isEmpty {
                card("Ingredients", drafted: isDrafted("ingredients")) {
                    // Shown once something is checked: at 0% it was an empty hairline.
                    if !checked.isEmpty {
                        ProgressView(value: Double(checked.intersection(ingredients.indices).count), total: Double(ingredients.count))
                            .tint(t.kind("recipe")).padding(.bottom, 8)
                            .accessibilityLabel("Ingredients checked")
                    }
                    ForEach(Array(ingredients.enumerated()), id: \.offset) { i, line in
                        let on = checked.contains(i)
                        Button {
                            Haptic.checked()
                            if on { checked.remove(i) } else { checked.insert(i) }
                        } label: {
                            HStack(spacing: 12) {
                                Image(systemName: on ? "checkmark.circle.fill" : "circle")
                                    .font(.title3).foregroundStyle(on ? KindStyle("recipe").color : t.inkMuted)
                                Text(line).font(reading).foregroundStyle(on ? t.inkMuted : t.ink)
                                    .strikethrough(on, color: t.inkMuted)
                                Spacer(minLength: 0)
                            }
                            .frame(minHeight: 44)
                            .overlay(alignment: .bottom) { rule }
                        }
                        .buttonStyle(PressStyle())
                        .accessibilityAddTraits(on ? .isSelected : [])
                    }
                }
            }
            if !steps.isEmpty {
                card("Method", drafted: isDrafted("steps")) {
                    ForEach(Array(steps.enumerated()), id: \.offset) { i, step in
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            Text("\(i + 1)").font(KSFont.name(.headline)).foregroundStyle(t.stamp)
                            Text(step).font(reading).foregroundStyle(t.ink).lineSpacing(3)
                        }
                        .padding(.vertical, 6)
                    }
                }
            }
            if ingredients.isEmpty && steps.isEmpty {
                // No recipe yet: paste the page that has it.
                VStack(alignment: .leading, spacing: 12) {
                    Text("No written recipe was found for this save.").font(reading).foregroundStyle(t.ink)
                    Text("Know where the recipe is? Paste its link and the ingredients and steps fill in here.")
                        .font(.subheadline).foregroundStyle(t.inkMuted)
                    Button { linkSheet = true } label: {
                        Label("Import Recipe from Link", systemImage: "link").font(.headline).frame(maxWidth: .infinity, minHeight: 36)
                    }
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.capsule)
                    .controlSize(.large)
                    .tint(KindStyle("recipe").color)
                    .accessibilityIdentifier("recipe.importLink")
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .ksSurface()
            }
        }
    }

    /// Not the one: a quiet way to swap in the right page, next to the note that says where the recipe came from.
    @ViewBuilder private var swapRecipeLink: some View {
        if !(d?["ingredients"]?.array ?? []).isEmpty || !steps.isEmpty {
            Button { linkSheet = true } label: {
                Label("Not the right recipe? Import from a link", systemImage: "link")
                    .font(.subheadline.weight(.medium)).foregroundStyle(t.inkMuted)
                    .frame(minHeight: 44)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("recipe.importLink")
        }
    }

    private var workoutPanel: some View {
        VStack(alignment: .leading, spacing: 18) {
            if let goal { GoalCard(goal: goal) { removeGoal(goal) } }
            let exercises = detail?.exercises ?? []
            if !exercises.isEmpty {
                card("Exercises", drafted: isDrafted("exercises")) {
                    ForEach(Array(exercises.enumerated()), id: \.offset) { _, line in
                        Text(line).font(reading).foregroundStyle(t.ink)
                            .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
                            .overlay(alignment: .bottom) { rule }
                    }
                }
            } else if detail != nil {
                Text("No exercises were found in this post.").font(KSFont.note).foregroundStyle(t.inkMuted)
            }
        }
    }

    /// One tap checks in for today; another takes today's check-in back off the goal.
    private func toggleCheckIn(today: [String]) {
        if today.isEmpty {
            Task { await checkIn() }
            model.celebrate("Done today!")
        } else {
            Task {
                guard let lib = model.library else { return }
                for id in today { try? await lib.undoCheckIn(id) }
                await reload()
            }
        }
    }

    /// Takes the goal off the workout (made by accident, say), with Undo to bring it back.
    private func removeGoal(_ goal: GoalView) {
        Task {
            guard let lib = model.library else { return }
            let id = goal.goal.id
            try? await lib.removeGoal(id)
            await reload()
            model.show("Goal removed") {
                try? await lib.restoreGoal(id)
                await reload()
            }
        }
    }

    private func checkIn() async {
        guard let goal, let lib = model.library, let id = try? await lib.checkIn(goalId: goal.goal.id) else { return }
        await reload()
        model.show("Checked in for today") {
            try? await lib.undoCheckIn(id)
            await reload()
        }
    }

    private func card<C: View>(_ title: String, drafted: Bool = false, @ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(title).font(KSFont.name(.title3)).foregroundStyle(t.ink).accessibilityAddTraits(.isHeader)
                // What your AI provider wrote because the post doesn't say it.
                if drafted {
                    Text("AI draft").font(.caption.weight(.semibold)).foregroundStyle(t.ink)
                        .padding(.horizontal, 8).padding(.vertical, 2)
                        .background(Capsule().fill(t.stamp.opacity(0.18)))
                        .accessibilityLabel("Drafted by AI: check it before you use it")
                }
            }
            .padding(.bottom, 8)
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .ksSurface()
    }

    /// A row's hairline.
    private var rule: some View {
        Rectangle().fill(.clear).frame(height: 1)
            .overlay { Line().stroke(t.rule, style: StrokeStyle(lineWidth: 1)) }
    }

    private func ruled(_ symbol: String, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: symbol).foregroundStyle(KindStyle("place").color).frame(width: 22).accessibilityHidden(true)
            Text(text).font(reading).foregroundStyle(t.ink)
            Spacer(minLength: 0)
        }
        .padding(.vertical, 12)
        .overlay(alignment: .bottom) { rule }
    }

    @ViewBuilder private var source: some View {
        if let host = current.host, !host.isEmpty {
            let ig = current.instagram
            let by = [ig?.creator.flatMap { $0.isEmpty ? nil : "@\($0)" }, ig?.postedAt.flatMap { $0.isEmpty ? nil : Self.postDate($0) }].compactMap { $0 }
            let saved = (["Saved from \(host)"] + by).joined(separator: " · ")
            if let link = current.sourceLink {
                Link(destination: link) {
                    Label(saved, systemImage: "arrow.up.right.square")
                        .font(.footnote).foregroundStyle(t.accent).frame(minHeight: 44)
                }
            } else {
                Text(saved).font(.footnote).foregroundStyle(t.inkMuted)
            }
        }
    }

    /// A post's date as people read it ("Dec 10, 2020"); a date already in words stays as it is.
    static func postDate(_ raw: String) -> String {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let date = iso.date(from: raw) ?? ISO8601DateFormatter().date(from: raw)
        return date?.formatted(date: .abbreviated, time: .omitted) ?? raw
    }

    // MARK: actions

    /// The save's mark (Been, Cooked, Purchased, Done today) and Share, as pills under the title.
    @ViewBuilder private var marks: some View {
        let stamp = stampButton
        if stamp != nil || current.url != nil {
            HStack(spacing: 10) {
                stamp
                if current.url != nil { ShareStamp { SaveSharing.present(current) } }
            }
            .dynamicTypeSize(...DynamicTypeSize.large)
            .accessibilityShowsLargeContentViewer()
        }
    }

    private var stampButton: StampButton? {
        switch current.kind {
        case "place": StampButton("Been", done: isDone) { toggleDone("Cool!") }
        case "recipe": StampButton("Cooked", done: isDone) { toggleDone("Cooked!") }
        case "workout":
            if let goal, goal.progress.status == "active" {
                StampButton("Done today", done: !(goal.today ?? []).isEmpty, symbol: "calendar.badge.checkmark") { toggleCheckIn(today: goal.today ?? []) }
            } else { nil }
        default:
            canBuy ? StampButton("Purchased", done: isPurchased, symbol: "bag") { togglePurchased() } : nil
        }
    }

    /// The one primary action, floating on glass at the bottom edge; the page scrolls under it.
    @ViewBuilder private var dock: some View {
        if let primary = primaryAction {
            primary
                // The action row keeps its usual size at every text size, so it never crowds the page;
                // with big text, a long press shows the label large (the Large Content Viewer).
                .dynamicTypeSize(...DynamicTypeSize.large)
                .accessibilityShowsLargeContentViewer()
                .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 8)
                .frame(maxWidth: .infinity)
                .background(t.table)
        }
    }

    private var primaryAction: PrimarySlab? {
        let url = current.url.flatMap(URL.init(string:))
        switch current.kind {
        case "place":
            if let action = current.placeAction {
                return PrimarySlab(action.title, symbol: action.symbol, kind: "place") { openURL(action.url) }
            }
            return url.map { u in PrimarySlab("Open", symbol: "safari", kind: "place") { openURL(u) } }
        case "recipe":
            if !steps.isEmpty { return PrimarySlab("Start cooking", symbol: "flame.fill", kind: "recipe") { cooking = true } }
            return url.map { u in PrimarySlab("Open recipe", symbol: "safari", kind: "recipe") { openURL(u) } }
        case "workout":
            if let goal, goal.progress.status == "active" {
                return url.map { u in PrimarySlab("Open workout", symbol: "safari", kind: "workout") { openURL(u) } }
            }
            return PrimarySlab("Make it a goal", symbol: "target", kind: "workout") { goalSheet = true }
        default:
            // A product your AI provider found the shop page for: that's where the dock goes; the picture
            // still opens the post.
            if current.kind == "product", let shop = current.webLink("shopUrl") {
                let name = d?["shopName"]?.string ?? ""
                return PrimarySlab(name.isEmpty ? "Visit shop" : "Visit \(name)", symbol: "bag", kind: current.kind) { openURL(shop) }
            }
            return url.map { u in PrimarySlab(openTitle, symbol: "safari", kind: current.kind) { openURL(u) } }
        }
    }

    /// One tap stamps it (and says so in the middle of the screen); another takes the stamp off.
    private func toggleDone(_ cheer: String) {
        let on = !isDone
        Task { await model.setDone(current, on) }
        if on { model.celebrate(cheer) }
    }

    private func togglePurchased() {
        let on = !isPurchased
        Task {
            try? await model.library?.update(current.id, ["purchased": on])
            model.refresh()
        }
        if on { model.celebrate("Purchased!") }
    }

    private var openTitle: String {
        switch current.kind {
        case "video": "Watch"; case "article": "Read"; case "product": "Open source"; default: "Open"
        }
    }
}

/// Keep a snapshot while editing. A background refresh must never mark untouched fields as user edits.
private struct SaveDraft: Equatable {
    var title, note, ingredients, steps: String
    var exercises: [ExerciseDraft]

    init(_ save: Save) {
        title = save.title
        note = save.note ?? ""
        ingredients = save.details?["ingredients"]?.array?.compactMap(\.string).joined(separator: "\n") ?? ""
        steps = save.details?["steps"]?.array?.compactMap(\.string).joined(separator: "\n") ?? ""
        exercises = save.details?["exercises"]?.array?.map(ExerciseDraft.init) ?? []
    }

    static func lines(_ text: String) -> [String] {
        text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    func patch(from original: Self) -> [String: Any] {
        var patch: [String: Any] = [:]
        if title != original.title { patch["title"] = title }
        if note != original.note { patch["note"] = note }
        if ingredients != original.ingredients { patch["ingredients"] = Self.lines(ingredients) }
        if steps != original.steps { patch["steps"] = Self.lines(steps) }
        if exercises != original.exercises { patch["exercises"] = exercises.map(\.record) }
        return patch
    }
}

private struct ExerciseDraft: Identifiable, Equatable {
    let id = UUID()
    var name, sets, reps, duration, rest, note: String

    init(_ row: JSONValue) {
        func value(_ key: String) -> String {
            guard let number = row[key]?.number, let count = Int(exactly: number) else { return "" }
            return String(count)
        }
        func range(_ key: String, _ upper: String) -> String {
            [value(key), value(upper)].filter { !$0.isEmpty }.joined(separator: "–")
        }
        name = row["name"]?.string ?? row.string ?? ""
        note = row["note"]?.string ?? ""
        sets = value("sets")
        reps = range("reps", "repsMax")
        duration = value("durationSeconds")
        rest = range("restSeconds", "restMaxSeconds")
    }

    private func amounts(_ text: String) -> [Int]? {
        if text.isEmpty { return [] }
        let parts = text.components(separatedBy: CharacterSet(charactersIn: "-–"))
        let numbers = parts.compactMap { Int($0.trimmingCharacters(in: .whitespaces)) }
        guard numbers.count == parts.count, numbers.allSatisfy({ $0 > 0 }) else { return nil }
        return numbers
    }

    var error: String? {
        if name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "Enter an exercise name." }
        if name.utf16.count > 60 || note.utf16.count > 60 { return "Keep the name and note to 60 characters each." }
        if !reps.isEmpty && !duration.isEmpty { return "Choose either reps or time." }
        for (text, label, limit, range) in [(sets, "Sets", 20, false), (reps, "Reps", 500, true),
                                           (duration, "Time", 36000, false), (rest, "Rest", 3600, true)] {
            guard let values = amounts(text), values.allSatisfy({ $0 <= limit }),
                  values.count <= 1 || (range && values.count == 2 && values[0] < values[1]) else {
                return "\(label) must be a whole number from 1 to \(limit)" + (range ? " or a range like 8–12." : ".")
            }
        }
        return nil
    }

    var record: [String: Any] {
        var row: [String: Any] = ["name": name, "note": note]
        row["sets"] = amounts(sets)?.first
        row["durationSeconds"] = amounts(duration)?.first
        for (text, key, upper) in [(reps, "reps", "repsMax"), (rest, "restSeconds", "restMaxSeconds")] {
            guard let values = amounts(text), let first = values.first else { continue }
            row[key] = first
            if values.count == 2 { row[upper] = values[1] }
        }
        return row
    }
}

struct EditSaveSheet: View {
    let save: Save
    @Environment(LibraryModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var original: SaveDraft
    @State private var draft: SaveDraft
    @State private var failed = false
    @State private var saving = false

    init(save: Save) {
        self.save = save
        let initial = SaveDraft(save)
        _original = State(initialValue: initial)
        _draft = State(initialValue: initial)
    }

    private var structured: Bool { save.kind == "recipe" || save.kind == "workout" }
    private var valid: Bool {
        !draft.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
        (draft.title == original.title || draft.title.utf16.count <= 200) &&
        (draft.note == original.note || draft.note.utf16.count <= 1000) &&
        (draft.ingredients == original.ingredients || lineError(draft.ingredients, 80, 200) == nil) &&
        (draft.steps == original.steps || lineError(draft.steps, 60, 600) == nil) &&
        (draft.exercises == original.exercises || (draft.exercises.count <= 40 && draft.exercises.allSatisfy { $0.error == nil }))
    }

    private func lineError(_ text: String, _ count: Int, _ length: Int) -> String? {
        let lines = SaveDraft.lines(text)
        if lines.count > count { return "Use up to \(count) lines." }
        if let index = lines.firstIndex(where: { $0.utf16.count > length }) {
            return "Shorten line \(index + 1) to \(length) characters."
        }
        return nil
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Title") {
                    TextField("Title", text: $draft.title, axis: .vertical)
                    if draft.title.utf16.count > 200 { Text("Shorten the title to 200 characters.").foregroundStyle(.red) }
                }
                if save.kind == "recipe" {
                    Section("Ingredients") {
                        TextField("One ingredient per line", text: $draft.ingredients, axis: .vertical)
                            .lineLimit(3...10).accessibilityIdentifier("edit.ingredients")
                        if let message = lineError(draft.ingredients, 80, 200) { Text(message).foregroundStyle(.red) }
                    }
                    Section("Steps") {
                        TextField("One step per line", text: $draft.steps, axis: .vertical)
                            .lineLimit(3...12).accessibilityIdentifier("edit.steps")
                        if let message = lineError(draft.steps, 60, 600) { Text(message).foregroundStyle(.red) }
                    }
                } else if save.kind == "workout" {
                    workout
                }
                Section("Note") {
                    TextField("A note for yourself", text: $draft.note, axis: .vertical).lineLimit(3...8)
                    if draft.note.utf16.count > 1000 { Text("Shorten the note to 1,000 characters.").foregroundStyle(.red) }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .disabled(saving)
            .navigationTitle(structured ? (save.kind == "recipe" ? "Edit recipe" : "Edit workout") : "Edit")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { commit() }.disabled(!valid || saving).accessibilityIdentifier("edit.save")
                }
            }
            .alert("Couldn't save. Try again.", isPresented: $failed) {}
        }
        .presentationDetents(structured ? [.large] : [.medium, .large])
        .interactiveDismissDisabled(saving || draft != original)
    }

    @ViewBuilder private var workout: some View {
        ForEach($draft.exercises) { $row in
            Section("Exercise") {
                TextField("Exercise name", text: $row.name).accessibilityIdentifier("edit.exercise")
                LabeledContent("Sets") { TextField("Optional", text: $row.sets).keyboardType(.numberPad) }
                LabeledContent("Reps") { TextField("8 or 8–12", text: $row.reps).keyboardType(.numbersAndPunctuation) }
                LabeledContent("Time (sec)") { TextField("Optional", text: $row.duration).keyboardType(.numberPad) }
                LabeledContent("Rest (sec)") { TextField("30 or 30–60", text: $row.rest).keyboardType(.numbersAndPunctuation) }
                TextField("Exercise note", text: $row.note)
                if let message = row.error { Text(message).foregroundStyle(.red) }
                Button("Remove exercise", role: .destructive) {
                    let id = row.id
                    draft.exercises.removeAll { $0.id == id }
                }
            }
        }
        Button("Add exercise", systemImage: "plus") { draft.exercises.append(ExerciseDraft(.null)) }
            .disabled(draft.exercises.count >= 40)
    }

    private func commit() {
        guard !saving, valid else { return }
        guard draft != original else { dismiss(); return }
        guard let library = model.library else { failed = true; return }
        saving = true
        Task {
            do {
                try await library.editSave(save.id, patch: draft.patch(from: original))
                await model.reload()
                Haptic.settled()
                dismiss()
            } catch {
                saving = false
                Haptic.refused()
                failed = true
            }
        }
    }
}

/// Import recipe from a link: you paste the page with the real recipe, and this save gets its ingredients and
/// steps (understand.js importRecipeFromLink): the page's own recipe card, or AI reads it from the page. The
/// same save is filled in, not a new one; one Undo puts it back.
struct RecipeLinkSheet: View {
    let save: Save
    let done: () -> Void
    /// Play keeps what's typed here, so it is still there after a trip to the browser.
    var draft: Binding<String>?
    @Environment(LibraryModel.self) private var model
    @Environment(\.ks) private var t
    @Environment(\.dismiss) private var dismiss
    @State private var link = ""
    @State private var working = false
    @State private var problem = ""
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                Text("Paste the page with the full recipe, like a food blog or recipe site. Its ingredients and steps replace what's on this card. You can undo it.")
                    .font(.subheadline).foregroundStyle(t.inkMuted)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 10) {
                    TextField("https://", text: $link)
                        .keyboardType(.URL).textContentType(.URL)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .submitLabel(.go)
                        .focused($focused)
                        .onSubmit { start() }
                        .disabled(working)
                        .foregroundStyle(t.ink)
                        .padding(.horizontal, 16).frame(minHeight: 52)
                        .background(t.well, in: Capsule())
                        .overlay(Capsule().strokeBorder(focused ? t.accent : t.rule, lineWidth: focused ? 1.5 : 1))
                        .accessibilityLabel("Recipe link")
                        .accessibilityIdentifier("recipeLink.field")
                    // The system Paste button reads the clipboard only when tapped, so iOS never asks to allow it.
                    PasteButton(payloadType: URL.self) { urls in
                        if let url = urls.first { link = url.absoluteString; start() }
                    }
                    .labelStyle(.iconOnly)
                    .buttonBorderShape(.circle)
                    .controlSize(.large)
                    .tint(t.accentForWhiteGlyph)
                    .disabled(working)
                    .accessibilityLabel("Paste the link you copied")
                }
                if !problem.isEmpty {
                    Label(problem, systemImage: "exclamationmark.circle")
                        .font(.subheadline).foregroundStyle(t.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("recipeLink.problem")
                }
                Spacer(minLength: 0)
                // While it reads, the slab stays lit with a spinner (start() ignores taps), so a slow page doesn't look stuck.
                PrimarySlab(working ? "Reading the page…" : "Import Recipe", symbol: "arrow.down.doc", kind: "recipe") { start() }
                    .overlay(alignment: .leading) {
                        if working { ProgressView().tint(t.onPrimary).padding(.leading, 24).accessibilityHidden(true) }
                    }
                    .disabled(!working && link.trimmingCharacters(in: .whitespaces).isEmpty)
                    .accessibilityIdentifier("recipeLink.import")
            }
            .padding(20)
            .background(TableBackground())
            .navigationTitle("Import Recipe from Link")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(working) } }
        }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(working)
        .onAppear {
            if let draft, link.isEmpty { link = draft.wrappedValue }
            focused = true
        }
        .onChange(of: link) { draft?.wrappedValue = link }
    }

    private func start() {
        guard !working, let lib = model.library else { return }
        let text = link.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        working = true
        problem = ""
        Task {
            defer { working = false }
            do {
                let r = try await lib.importRecipe(save.id, link: text)
                guard r.ok else {
                    problem = r.error ?? "Couldn't read that page."
                    Haptic.warning()
                    return
                }
                Haptic.settled()
                model.refresh()
                done()
                dismiss()
                let counts = [r.ingredients.map { $0 == 1 ? "1 ingredient" : "\($0) ingredients" }, (r.steps ?? 0) > 0 ? r.steps.map { $0 == 1 ? "1 step" : "\($0) steps" } : nil].compactMap { $0 }.joined(separator: ", ")
                model.show("Recipe added from \(r.site ?? "the page")\(counts.isEmpty ? "" : ": \(counts)")") {
                    if let id = r.logId { try? await lib.undoAI([id]) }
                    model.refresh()
                    done()
                }
            } catch {
                problem = error.localizedDescription
            }
        }
    }
}

// Shared by the detail dock and the quick actions on Library cards.
extension Save {
    private static func webURL(_ raw: String?) -> URL? {
        guard let raw, let url = URL(string: raw), ["https", "http"].contains(url.scheme?.lowercased() ?? ""),
              url.user == nil, url.password == nil, !(url.host() ?? "").isEmpty else { return nil }
        return url
    }

    var sourceLink: URL? { Self.webURL(url) }
    func webLink(_ key: String) -> URL? { Self.webURL(details?[key]?.string) }

    var callURL: URL? {
        guard let phone = details?["phone"]?.string?.trimmingCharacters(in: .whitespaces),
              phone.allSatisfy({ "0123456789 +().-".contains($0) }) else { return nil }
        let number = phone.filter { !" ().-".contains($0) }
        guard number.range(of: #"^\+?[0-9]{7,15}$"#, options: .regularExpression) != nil else { return nil }
        return URL(string: "tel:" + number)
    }

    var placePin: CLLocationCoordinate2D? {
        guard let lat = details?["lat"]?.number, let lng = details?["lng"]?.number,
              (-90...90).contains(lat), (-180...180).contains(lng) else { return nil }
        return CLLocationCoordinate2D(latitude: lat, longitude: lng)
    }

    var placeAddress: String {
        let region = [details?["region"]?.string, details?["postalCode"]?.string]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
        return [details?["address"]?.string, details?["locality"]?.string, region, details?["country"]?.string]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
    }

    var placeAction: (title: String, symbol: String, url: URL)? {
        guard kind == "place", var components = URLComponents(string: "https://maps.apple.com/") else { return nil }
        // Only route to a pin or street address. A name and area are a search, possibly with several branches.
        let destination = placePin.map { "\($0.latitude),\($0.longitude)" } ??
            ((details?["address"]?.string ?? "").isEmpty ? "" : placeAddress)
        let search = destination.isEmpty
        let query = search ? [title, placeAddress].filter { !$0.isEmpty }.joined(separator: ", ") : destination
        components.queryItems = [URLQueryItem(name: search ? "q" : "daddr", value: query)]
        guard !query.isEmpty, let url = components.url else { return nil }
        return search ? ("Find in Maps", "map", url) : ("Directions", "arrow.triangle.turn.up.right.diamond.fill", url)
    }
}
