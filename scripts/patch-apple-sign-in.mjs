import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// The community plugin presents the Apple sheet without a window anchor, so iOS
// rejects the request. Re-apply this after npm install. Safe to run more than once.
const file = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../node_modules/@capacitor-community/apple-sign-in/ios/Sources/SignInWithApple/Plugin.swift',
)

if (!fs.existsSync(file)) process.exit(0)

let source = fs.readFileSync(file, 'utf8')
if (source.includes('presentationContextProvider')) process.exit(0)
if (!source.includes('authorizationController.delegate = self')) {
  console.warn('Apple sign-in plugin layout changed; presentation anchor was not added.')
  process.exit(0)
}

if (!source.includes('import UIKit')) {
  source = source.replace('import Foundation', 'import Foundation\nimport UIKit')
}

source = source.replace(
  'authorizationController.delegate = self',
  'authorizationController.delegate = self\n        authorizationController.presentationContextProvider = self',
)

source += `
extension SignInWithApple: ASAuthorizationControllerPresentationContextProviding {
    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        _ = controller
        if let window = self.bridge?.webView?.window {
            return window
        }
        let scene = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive }
        return scene?.windows.first { $0.isKeyWindow } ?? scene?.windows.first ?? ASPresentationAnchor()
    }
}
`

fs.writeFileSync(file, source)
