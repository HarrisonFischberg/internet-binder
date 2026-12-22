import Foundation
import Testing
@testable import KeepsakeKit

extension CaptureTests {
    private struct PageFixture: PageTransport {
        let html: String
        var destination: URL? = nil
        func send(_ request: URLRequest) async throws -> (status: Int, body: Data) {
            (200, Data(html.utf8))
        }
        func page(_ request: URLRequest, limit: Int) async throws -> (status: Int, body: Data, url: URL?)? {
            (200, Data(html.utf8), destination)
        }
    }

    @Test func productFactsSurviveReviewAndSearch() async throws {
        let lib = try library()
        let url = "https://shop.example/arc?variant=42"
        let page = PageFixture(html: """
          <link rel="canonical" href="https://shop.example/arc">
          <script type="application/ld+json">
          {"@type":"Product","name":"Arc","brand":"Kestrel","sku":"ZX-501","material":"Titanium",
           "offers":{"availability":"https://schema.org/OutOfStock"}}
          </script>
          """)
        let product = await lib.sharedProduct(url: url, title: nil, text: nil, transport: page)
        let result = try await lib.capture(product: product)
        let id = try #require(result.save?.id)
        let saved = try #require(try lib.save(id))
        #expect(saved.price == nil)
        #expect(saved.details?["shopUrl"] == .string(url))
        #expect(saved.details?["availability"] == .string("out_of_stock"))
        let matches = try await lib.search("Kestrel ZX-501 titanium")
        #expect(matches.items.map(\.id) == [id])
    }

    @Test func cafeFactsPersistAndFindTheRightBranch() async throws {
        let lib = try library()
        let page = PageFixture(html: """
          <script type="application/ld+json">
          {"@graph":[{"@type":"CafeOrCoffeeShop","name":"Pine Mug","address":{"@id":"#address"},
          "telephone":"303-555-0123","hasMenu":"/menu","url":"https://pine.example/denver"},
          {"@type":"PostalAddress","@id":"#address","streetAddress":"19 Pine St","addressLocality":"Denver",
          "addressRegion":"CO","postalCode":"80202"}]}
          </script>
          """)
        let product = await lib.sharedProduct(url: "https://pine.example/denver", title: nil, text: nil, transport: page)
        let result = try await lib.capture(product: product)
        let id = try #require(result.save?.id)
        let saved = try #require(try lib.save(id))
        #expect(saved.kind == "place")
        #expect(saved.title == "Pine Mug")
        #expect(saved.details?["menuUrl"] == .string("https://pine.example/menu"))
        let matches = try await lib.search("pine coffee 80202", within: [id])
        #expect(matches.items.map(\.id) == [id])
    }

    @Test func mapRedirectPreservesThePinDespiteGenericCanonical() async throws {
        let lib = try library()
        let destination = "https://www.google.com/maps/place/Pine+Mug/@39,-105,12z/data=!3d39.75!4d-104.99"
        let page = PageFixture(html: """
          <title>Google Maps</title><link rel="canonical" href="https://www.google.com/maps">
          """, destination: URL(string: destination))
        let product = await lib.sharedProduct(url: "https://maps.app.goo.gl/ABCxyz", title: nil, text: nil, transport: page)
        let result = try await lib.capture(product: product)
        let id = try #require(result.save?.id)
        let saved = try #require(try lib.save(id))
        #expect(saved.kind == "place")
        #expect(saved.title == "Pine Mug")
        #expect(saved.details?["lat"] == .number(39.75))
        #expect(saved.details?["lng"] == .number(-104.99))
        #expect(LinkReader.mapDestination(URL(string: "https://example.com/maps/place/Foo")) == nil)
    }
}
