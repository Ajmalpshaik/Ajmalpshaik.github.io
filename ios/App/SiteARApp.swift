// Site AR, the full app. Opens from a Site AR QR link (universal link) or by
// itself, when it shows the sample until a QR code is scanned in the Camera app.

import SwiftUI

@main
struct SiteARApp: App {
    var body: some Scene {
        WindowGroup { SiteRoot() }
    }
}
