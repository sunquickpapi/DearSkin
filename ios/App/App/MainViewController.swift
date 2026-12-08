import UIKit
import Capacitor

/// The app's web view controller. It exists only to register DearSkin's own native
/// plugins, which live in this target rather than in an npm package (Part 62).
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(IngredientScanPlugin())
    }
}
