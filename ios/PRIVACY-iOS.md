# Internet Binder for iPhone and iPad: privacy (draft for review)

Status: **draft**, to be merged into `keepsake/PRIVACY.md` (or published beside it) when the app ships.
Everything here matches the Chrome extension's promises; the differences are the platform's, chiefly that iCloud sync
(on for a new install, Settings → iCloud) stores a copy of the library in the user's own iCloud.

## What Internet Binder stores, and where
- Your saves, collections, goals, check-ins, learned sorting and settings: in Internet Binder's storage on this
  device (an App Group shared by the app, its Share Extension and its widgets). The same fields as
  Chrome's (`PRIVACY.md`, "What Internet Binder stores").
- Your AI key: in this device's Keychain, available after first unlock, never synced, never exported.
- With iCloud sync on (Settings → iCloud; on for a new install, asked once for a library with saves): a
  copy of your library in your own iCloud, as in `PRIVACY.md`, "iCloud sync": record text end-to-end
  encrypted by CloudKit, pictures sealed on the device with a key in your iCloud Keychain, never the AI
  key or the AI change log. The Share Extension sends the save you just made; the app sends the rest.
- The AI change log: on this device, excluded from exports (as in Chrome).
- A snapshot for widgets (active goals, your latest save's title): in the App Group.
- Small copies (≤ 640 px) of your saves' pictures, made when a picture is first shown, so it stays if
  the site removes it: in the App Group. Not exported; erased with everything else.

## When Internet Binder uses the network
Internet Binder has no server, no account, no analytics and no advertising. It contacts:
- **Your iCloud** (Apple's CloudKit), only while iCloud sync is on, for your own library.
- **The sites your saves came from**, to show their pictures, as a web page would.
- **Apple Maps** to draw maps of your places; **Directions** opens Apple Maps with the place's name and
  address (built from what's saved; nothing is looked up).
- **Apple Intelligence** (no network): where the device has it turned on, Apple's on-device model reads
  each save's text (title, caption, description, hashtags, location tag, site) on the device, after a save
  and a few unread saves each time the app opens, to work out what it is, fill in its card, tidy the title
  and pick a collection. Nothing is sent anywhere. Every change can be undone.
- **Your own AI key** ("Optional AI", off until you turn it on and add your own key). Where Apple
  Intelligence is on, it is used only when you ask (Fix with AI, Run AI on imported saves): your chosen provider only, with the
  same payloads as Chrome (`PRIVACY.md`, "Optional AI"), except that the app reads no pages a post links
  to: *Understanding a save* sends the save's own text and its picture (the copy stored on the device, or
  a small copy of the picture its card shows, made on the device). *Understanding a product* also lets
  the provider search the web for the product, then reads the one shop page it found (a page its search
  returned), without cookies, for that page's structured product data.
  *Understanding a book, film or show* lets the provider search the web for the title (with your country,
  for where it streams), then reads one page about it (the save's own page, else one the search returned),
  without cookies, for its cover or poster.
  *Picking a collection in the share sheet*: when a save you share lands in Review, the share sheet asks
  where it fits while its three choices are on screen, so the likeliest one can come first. It is read by
  whoever reads your new saves: with Prefer my key on, your provider (the save's title, caption, creator,
  hashtags, description, note and site, your collections' names and a few titles you filed in each, as in Fix with
  AI), or Apple Intelligence on the device when your provider can't answer within a few seconds; with
  Prefer my key off, Apple Intelligence alone where it's on (your provider only where it isn't, as for
  every new save). Nothing is filed by it, and the tidy after the save reuses the answer instead of
  asking again, unless you've changed the save's note or title since. It is asked as soon as the
  choices appear, so with Prefer my key on a save you then Undo has already been read by your provider.
- **Wish List: Find deals**, only when you tap Find deals on a save or Check all, and only with your own AI
  key (Anthropic or OpenAI; Apple Intelligence can't search the web, so without a key nothing is sent):
  the product's name, brand, model, colour or size, the price and shop it was saved from, its shop link,
  the currency and your country go to your chosen provider, which searches the web for current prices.
  If you named the exact product, your words go instead of the model and colour read from the page, and the
  stores you marked "Not the same item" are listed so they are left out.
  Each store page its search returned (five at most) is then fetched once over https without cookies, for
  the price in that page's structured product data. The stores, prices and links found are kept on the
  save, on your devices and in your own iCloud if sync is on. Nothing runs by itself. What the lookups
  have cost on your key this month is worked out on the device from the provider's own usage figures and
  kept there; it is sent nowhere.
- **Import recipe from a link**, only when you paste a link into it on a recipe: that one page, fetched once over
  https without cookies, for its recipe card (schema.org Recipe). When the page has none, its visible text
  (up to 12,000 characters) and the dish's name are read by Apple Intelligence on the device, or, with no
  Apple Intelligence, by your own AI key's provider. The ingredients, steps and link are stored on the save;
  one Undo puts it back.
- **A product's link** (Add Product Link, or a link typed where you say which product a save is), only when
  you paste one: that one page, fetched once over https without cookies, for its product details
  (schema.org Product). The link, the page's product name and its visible text (up to 3,000 characters) are
  then read by your own AI key's provider, or by Apple Intelligence on the device when you have no key.
  When the page can't be read, your provider is given the link and the save's title and searches the web
  for that page instead. The post's caption and picture are not sent. The name,
  price, picture, details and link are stored on the save; one Undo puts it back.
- **A product's own store page**, for a product you save from a store's page (not a social post): after
  the save, that one page is fetched once over https without cookies, for its product details (schema.org
  Product), and the card's name, price, picture and details are rebuilt from it. The page's product name
  and its visible text (up to 3,000 characters) are read for the summary and specs by Apple Intelligence
  on the device; with Prefer my key on, by your own AI key's provider instead; with neither, by nothing.
  What you typed yourself stays, and one Undo in the AI change log puts the save back. Settings → Links →
  Read links you share turns it off. Update from its page (in Play) does the same when you tap it, read by
  your own AI key's provider, or by Apple Intelligence when you have no key.
- **Lookups** (each off until turned on): `nominatim.openstreetmap.org` (a place's name and city),
  `www.wikidata.org` (a film's title and year), `openlibrary.org` (a book's title and author); posters and
  covers load from Wikimedia Commons and `covers.openlibrary.org`.
- **Instagram**, only when you share an Instagram post or reel into Internet Binder: that post's public page
  on `www.instagram.com`, fetched once without cookies or your account, to save its caption, creator,
  date and picture (Chrome's "Read post details"). Settings → Instagram → Read posts you share turns it off.
- **X**, only when you share a post on X into Internet Binder: that post's public embed data on
  `cdn.syndication.twimg.com` (and `publish.twitter.com` if that doesn't answer), fetched without cookies or
  your account, to save its text, creator, date, pictures and the post it quotes or answers.
  Settings → X → Read posts you share turns it off.
- **The website of a link you share or save**, so that site sees your IP address. When you share a link into
  Internet Binder (TikTok, YouTube, Reddit, a web page and so on), the app asks that link's site, without cookies,
  for the public details it shows in link previews, to save its caption, creator and picture. Settings → Links →
  Read links you share turns it off. Pictures on a save load from whatever site the save came from. With Optional
  AI on, the shop or reference page the provider's search found, and a link you paste into Import recipe, are
  read from their own sites too.

The app has no list of every site it may contact. Only the requests for your AI provider (the provider's own
address, or the https address you entered as a custom base URL) and for Lookups are checked against a list built
from your settings. Reading a shared link, showing a save's picture, the Optional AI and Import recipe page
reads, and the Instagram and X reads above each go to the site named by the link or picture concerned (or the
fixed address above), under the setting named for them. These requests carry no cookies and no account or
Internet Binder identifier.

## Sharing into Internet Binder
When you share a screenshot or photo, its text is read on this device (Apple's Vision) and a small copy
of the picture is kept with the save. Nothing is sent anywhere.

When you share a page from Safari, Internet Binder reads that page in Safari to save its title, picture and
details (the same reader as Chrome's toolbar button). Usually nothing is sent anywhere. Two exceptions: a post
on X is also read from X's public embed data, and when the page's own details say little (a TikTok or Reddit
post, for example) the app also asks that link's site for its public details. Both are the link reads described
above, under the same settings.

## App Store privacy label (proposed)
**Data Not Collected.** Internet Binder's developer receives nothing; iCloud sync goes to the person's own iCloud, which the developer can't read. AI and Lookups requests go from your
device to services you turn on, under their policies; to confirm against Apple's definitions before
submission.

## Your controls
Export your library (the same file as Chrome's export), import a Chrome export, Undo any AI change in
the change log, turn any feature off at once, or erase everything (typed confirmation).
