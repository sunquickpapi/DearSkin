# DearSkin App: CSS Style Guide

A study of how the DearSkin app is styled, written so new screens and pop-ups can match it. Everything here comes from the stylesheets in this folder (December 2026).

---

## 1. Where the styles live

| File | Lines | What it covers |
|---|---|---|
| `styles.css` | ~1,200 | **Design tokens** (`:root`), base elements, `.btn`, `.card`, the generic `.modal` |
| `app-styles.css` | ~3,100 | App shell: header, notifications, tab bar, iOS-style alerts |
| `main-dashboard.css` | ~2,700 | Home dashboard cards, **Score Breakdown modal** (the reference pop-up) |
| `routine-styles.css` | ~3,000 | Routine screens |
| `routine-timer.css` | ~440 | Step timer |
| `product-styles.css` | ~2,400 | Products / Digital Shelf, Add to Routine and Ingredients sheets |
| `progress-timeline.css` | ~4,700 | Progress, photo logging, comparison, results |
| `profile-styles.css` | ~1,900 | Profile, settings, reminders, stats breakdowns |
| `onboarding-styles.css` | ~550 | Onboarding |

They load in this order in `index.html`, so a later file overrides an earlier one at equal specificity:

```
styles.css → app-styles.css → main-dashboard.css → routine-styles.css → product-styles.css
→ progress-timeline.css → routine-timer.css → profile-styles.css
```

**Cache-busting:** each link carries `?v=…`. Bump that number whenever a file changes, or the phone may keep the old copy.

**Shipping a change:** edit the root files, then copy them into `www/` and `ios/App/App/public/` (or run `npm run build` and `npx cap sync`), then **Clean Build Folder → Run** in Xcode.

---

## 2. Colour tokens ("Earthy Luxury")

Defined in `styles.css :root`. Always use the variable, never the hex.

| Token | Value | Hex (approx.) | Used for |
|---|---|---|---|
| `--color-primary` | `hsl(7, 28%, 19%)` | `#3E2623` | Dark espresso brown: main buttons, active tab, icons |
| `--color-primary-light` | `hsl(7, 28%, 30%)` | `#623C37` | Lighter brown accents |
| `--color-primary-dark` | `hsl(7, 20%, 12%)` | `#251A18` | Pressed states |
| `--color-secondary` | `hsl(16, 17%, 47%)` | `#8C6E63` | Taupe: evening items, gradient end |
| `--color-secondary-light` | `hsl(16, 17%, 57%)` | `#A4897F` | |
| `--color-accent` | `hsl(30, 52%, 65%)` | `#D4A677` | Warm tan: highlights, focus ring |
| `--color-accent-light` | `hsl(30, 52%, 75%)` | `#E0BF9E` | |
| `--color-success` | `hsl(140, 40%, 45%)` | `#45A163` | |
| `--color-warning` | `hsl(35, 90%, 55%)` | `#F49D25` | |
| `--color-danger` | `hsl(0, 60%, 50%)` | `#CC3333` | |
| `--color-bg` | `hsl(0, 0%, 98%)` | `#FAFAFA` | Page background |
| `--color-surface` | white | `#FFFFFF` | Cards, modals |
| `--color-surface-elevated` | `hsl(0, 0%, 99%)` | `#FCFCFC` | Rows inside cards |
| `--color-text` | `hsl(7, 25%, 12%)` | `#261917` | Headings, body |
| `--color-text-secondary` | `hsl(16, 15%, 40%)` | `#755F57` | Descriptions, sub-labels |
| `--color-text-tertiary` | `hsl(16, 10%, 65%)` | `#AFA29D` | Hints, empty states |
| `--color-border` | `hsla(7, 28%, 19%, 0.1)` | 10% brown | All hairlines and card borders |
| `--top-gradient-bg` | `#F3E5DC` | | Warm blush behind the status bar |

**Gradients**

- `--gradient-primary`: `135deg, primary → secondary` (brown to taupe). Used on `.btn-primary`, for example the **Got it** button.
- `--gradient-secondary`: `135deg, secondary → accent`.
- `--gradient-surface`: almost-white card fill.

**Themes:** `[data-theme="dark"]` swaps the neutrals to a **cool blue-grey** (`hsl(220, …)`), and `[data-theme="high-contrast"]` uses pink, blue and green. Neither keeps the earthy palette (see §8).

---

## 3. Typography

| Role | Font | Token |
|---|---|---|
| Headings, titles, card titles | **Outfit** 600/700 | `--font-display` |
| Body, buttons, labels | **Inter** 400–700 | `--font-sans` |

Both load from Google Fonts in `index.html`, falling back to the system font.

| Token | Size |
|---|---|
| `--font-size-xs` | 0.75rem (12px) |
| `--font-size-sm` | 0.875rem (14px) |
| `--font-size-base` | 1rem (16px) |
| `--font-size-lg` | 1.125rem (18px) |
| `--font-size-xl` | 1.25rem (20px) |
| `--font-size-2xl` | 1.5rem (24px) |
| `--font-size-3xl` | 2rem |
| `--font-size-4xl` | 2.5rem |

On small screens a media query shrinks 2xl–4xl. Line heights are `--line-height-tight` 1.2, `normal` 1.5 and `relaxed` 1.75.

Inside pop-up rows the reference uses **14px / 700** titles and **12px** secondary lines (see §6).

---

## 4. Spacing, radius, shadow, motion

**Spacing** (`--space-*`): xs 4px · sm 8px · md 16px · lg 24px · xl 32px · 2xl 48px · 3xl 64px

**Radius** (`--radius-*`): sm 6px · md 8px · lg 12px · xl 16px · full 9999px

- Dashboard cards use a larger, hard-coded **28px**.
- Buttons in pop-ups are fully rounded or `--radius-md`.

**Shadows** are soft, Apple-like and very low opacity:

- `--shadow-sm` `0 2px 8px /4%` · `--shadow-md` `0 8px 24px /6%` · `--shadow-lg` `0 16px 40px /8%` · `--shadow-xl` `0 24px 60px /12%`
- `--shadow-glow`: a brown glow.

**Motion:** `--transition-fast` 150ms, `base` 250ms, `slow` 350ms, all `cubic-bezier(0.4, 0, 0.2, 1)`. Dashboard cards use a slower `0.5s cubic-bezier(0.19, 1, 0.22, 1)`.

---

## 5. Layering (z-index)

| Layer | Value |
|---|---|
| Base / dropdown / sticky | 1 / 100 / 200 |
| Generic `.modal-overlay` | `--z-modal` 300 |
| Score Breakdown, Add to Routine, Ingredients overlays | **10000** (above the tab bar) |
| Photo instructions overlay | 10002 |
| Product sheet | 20000 |
| Results and comparison modals | 30000 |
| Capture-quality pop-up | 100000 |
| Confirm dialogs (`showConfirm`) | 200000 |
| Toasts | `--z-toast` 250000 |

**Rule:** any pop-up shown while the tab bar is visible needs z-index ≥ 10000, or the tab bar covers its bottom.

---

## 6. The reference pop-up: Score Breakdown card

This is the pattern every pop-up should follow. The CSS is in `main-dashboard.css`.

```html
<div class="modal-overlay" id="myOverlay">            <!-- add .active to show -->
  <div class="score-info-modal" role="dialog" aria-modal="true" aria-labelledby="myTitle">
    <div class="modal-header-simple">
      <h3 id="myTitle">Title</h3>
      <button class="modal-close-btn" aria-label="Close">&times;</button>
    </div>
    <p class="score-info-desc">One-line description.</p>

    <div class="breakdown-list">
      <div class="breakdown-item item-morning">         <!-- or a <button> for tappable rows -->
        <div class="breakdown-icon">☀️</div>
        <div class="breakdown-text">
          <h4>Row title</h4>
          <p>Row sub-label</p>
        </div>
        <div class="breakdown-points">+25</div>        <!-- or a chevron -->
      </div>
    </div>

    <button class="btn btn-primary modal-action-btn">Got it</button>
  </div>
</div>
```

| Part | Style |
|---|---|
| Overlay | `.modal-overlay`: fixed, centred, dark tint `hsla(220,20%,15%,.7)` + 4px blur, fades in on `.active` |
| Card | `.score-info-modal`: white surface, `--radius-xl`, padding `--space-xl`, `--shadow-xl`, 1px border, max 420px wide, max 85vh tall, scrolls |
| Header | `.modal-header-simple`: title in **Outfit bold**, plain **×** in secondary text colour (no circle, no blue) |
| Description | `.score-info-desc`: `--font-size-sm`, secondary colour |
| Row | `.breakdown-item`: elevated surface, `--radius-lg`, 1px border, padding `--space-md`, tiny shadow |
| Row icon | `.breakdown-icon`: **32px circle**, white emoji/icon. `.item-morning` = primary, `.item-evening` = secondary, `.item-activity` = accent, `.item-mood` = primary-light |
| Row text | `h4` 14px/700 · `p` 12px secondary |
| Right side | `.breakdown-points`: 14px/700 in primary |
| Action | `.btn.btn-primary.modal-action-btn`: full width, brown→taupe gradient |

**Pop-ups already on this pattern:** Score Breakdown, Add to Routine (`.routine-select-sheet`), Ingredients Breakdown (`.ingredients-sheet`) and Photo Instructions (`#photoInstructionsOverlay`, copied with `!important`).

**When a row is a `<button>`**, reset the browser's button styling, or iOS shows blue text and a heavy border:

```css
appearance: none; font: inherit; color: var(--color-text);
text-align: left; width: 100%;
```

---

## 7. Other components

- **Buttons** (`styles.css`):
  - `.btn` is inline-flex, Inter 500, `--radius-md`, at least 44px tall on mobile.
  - `.btn-primary` uses the brown gradient, white text and `--shadow-md`, and lifts 2px on hover.
  - `.btn-secondary` is white with a hairline border.
  - `.btn-ghost` is transparent.
  - `.btn-icon` is round.
- **Cards:** `.card` uses the surface gradient, a hairline border, `--radius-lg` and `--shadow-sm`. `.dashboard-card` uses a 28px radius, no border, no shadow and 24px padding.
- **Chips/tags:** `.ingredient-tag` is a pill (`--radius-full`) with a 1px border. In the sheet version it uses 12px text on the elevated surface.
- **Tab bar:** a floating white rounded bar (Routine · Products · Home · Progress · Profile), with Home as a raised circle in the middle. The active tab is in dark brown and inactive tabs are in grey-blue.
- **Status-bar area:** the warm blush `--top-gradient-bg` fades into the page.
- **Emoji are used as icons** throughout (☀️ 🌙 📸 😊 🧬). Keep them inside a coloured circle, as `.breakdown-icon` does.

---

## 8. Inconsistencies found

| Where | Problem | Suggested fix |
|---|---|---|
| **Confirm dialogs** (`showConfirm` in `js/utils.js`) | Styled inline with hard-coded rose colours (`#FFE4…` cancel, `#881337` OK), a 32px radius and 22px title, outside the palette | Move to a CSS class built on `.score-info-modal`: secondary button for Cancel, `.btn-primary` for OK |
| **Routine product picker** (`#routineProductSelectionModal`, `routine-manager.js`) | Generic `.modal` with the old header and round icon close button (the one that showed blue on Add to Routine) | Convert to the Score Breakdown pattern |
| **Stats breakdowns** (`#routineBreakdownModal`, `#productBreakdownModal`, `#sessionsBreakdownModal`) | Generic `.modal` + `.stats-breakdown-modal` | Convert |
| **Settings / Reminder / Skin profile / Product forms** | Full-height sheets with their own rules (`profile-styles.css`, `product-styles.css`) | Acceptable as forms, but align the header (Outfit title, plain ×) |
| **Log Progress / Comparison** | Their own `.close-modal` buttons and headers | Align the header and close button |
| **Biometric / TOTP modals** | `class="modal"` with inline `style=` | Move to classes |
| **`.ios-alert`** | iOS system look (270px, 14px radius, frosted) | Fine for system-style alerts; keep it separate |
| **Dark theme** | Neutrals become cool blue-grey, and the glow is pink | Use dark browns, e.g. `hsl(7, 15%, 10%)`, to stay on brand |
| **Hard-coded colours** | iOS system colours (`#FF3B30`, `#34C759`, `#FF9500`), indigo `#6366f1`, amber `#f59e0b` | Map to `--color-danger`, `--color-success`, `--color-warning` |
| **`!important`** | About 4,100 uses across the CSS, most in `progress-timeline.css` (≈1,350) | New rules should avoid it; use a scoped class (as `.routine-select-sheet` does) |
| **Font in presentation material** | The slides and canvas use **Montserrat**, but the app uses **Outfit + Inter** | Fine to differ, but don't describe Montserrat as the app font |

---

## 9. Checklist for a new pop-up

1. Use `.modal-overlay` > `.score-info-modal` > `.modal-header-simple` with a plain `×`.
2. Put a one-line description in `.score-info-desc`.
3. Build rows from `.breakdown-item` with a 32px `.breakdown-icon` circle in a palette colour.
4. Finish with a full-width `.btn.btn-primary.modal-action-btn`.
5. Give the overlay z-index ≥ 10000, and let long content scroll inside the card.
6. Use colour **variables only**: no hex, no blue, no inline `style=`.
7. Add scoped rules at the end of the feature's CSS file, then bump its `?v=`.
8. Copy into `www/` and `ios/App/App/public/`, then **Clean Build Folder → Run**.
