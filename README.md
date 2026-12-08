# DearSkin

**Your skin, measured. Your routine, adapted. Your shelf, protected.**

DearSkin is an iOS skincare companion built as a Final Year Project (CSP650, UiTM). It has three features:

- **Measure:** measures facial skin from a selfie. It reads skin tone (ITA in CIE-Lab\*), redness, acne and lesions, and pores in face-scaled regions placed by Face-API.js landmarks. A capture check flags poor lighting, and a change is reported only when it exceeds normal photo-to-photo variation.
- **Adapt:** adjusts the morning and evening routine to live UV, temperature, humidity and air quality from Open-Meteo. Each adjustment comes from one rule tied to a published source.
- **Protect:** the Digital Shelf checks active-ingredient conflicts across brands, tracks expiry from the Period After Opening (PAO), and warns about ingredients banned under the ASEAN Cosmetic Directive.

> DearSkin is a self-monitoring tool, not a medical diagnosis.

## Tech stack

- Vanilla JavaScript, HTML and CSS, wrapped for iOS with **Capacitor**
- **Face-API.js** (tiny face detector + 68-point landmarks) for on-device face regions
- **Open-Meteo** weather and air-quality APIs
- **Firebase** Authentication, Firestore and Storage (sync), with offline-first local storage
- Native Swift plugin for scanning ingredient lists from packs (`ios/App/App/IngredientScanPlugin.swift`)

## Project structure

```
index.html, auth.html, onboarding.html   app pages
main-app.js                              app shell, tabs, dashboard
js/                                      feature modules (progress, routine, products, weather, shelf ...)
*.css                                    styles (see DESIGN_STYLE_GUIDE.md); popup-unify.css loads last
assets/                                  icons, images, face-api models
data/                                    ingredient database, INCI names, product list
test/                                    automated tests (node)
tools/                                   data-building scripts
ios/                                     Capacitor iOS project
```

## Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Add your keys (Firebase web config and the Groq key used by the AI assistant):
   ```bash
   cp js/firebase-config.example.js js/firebase-config.js   # then fill in your Firebase config
   cp js/app-secrets.example.js js/app-secrets.js           # then fill in your Groq API key
   ```
   Both files are git-ignored, so keys stay off GitHub.
3. Build the web files and sync them to iOS:
   ```bash
   npm run build
   npx cap sync ios
   ```
4. Open the project in Xcode and run it on an iPhone:
   ```bash
   npx cap open ios
   ```

## Tests

```bash
for t in test/*.test.js; do node "$t"; done
```

There are 14 suites: weather rules, routine weather, Digital Shelf, banned ingredients, pack scan, skin measurement gates, pores, composite score, evidence, summaries, predictions, save warnings and toast routing.

## Design

Colours, type, spacing and the shared pop-up pattern are documented in [`DESIGN_STYLE_GUIDE.md`](DESIGN_STYLE_GUIDE.md).

---

Final Year Project by **Muhammad Naufal bin Mohd Nizam**, Universiti Teknologi MARA. Supervisor: Ts. Salehuddin bin Shuib.
