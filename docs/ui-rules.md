# UI Rules Registry

Rules this app enforces. Each id is referenced by a test under `src/__tests__/` or `e2e/`. They repeat the kit rules; app rules go at the end.

## Radius

- **UI-RADIUS-1** Floating single-line bars and content-width controls use capsule shape (border-radius = height / 2); never use capsule on multi-line blocks.
- **UI-RADIUS-2** Non-capsule blocks use squircle height bands (< 56px control 14px, 56-119px tile 20px, 120-239px card 24px, >= 240px or full sheet 32px) and never exceed 30% of rendered height.
- **UI-RADIUS-3** Nested rounded children use concentric radius = parent radius - inset (minimum 8px).
- **UI-RADIUS-4** Peer blocks stacked in one column or row share the radius band of the tallest peer.
- **UI-RADIUS-5** Peer sections in one column or row (same parent, same kind, including sheet sections) share the radius band of the tallest peer.

## Entrance

- **UI-ENTER-3** Supersedes UI-ENTER-1 and UI-ENTER-2: Shared app-kit page entrance (`pageEntranceCore.ts` + `pageEntrance.css`) uses opacity 0->1 plus translateY 10px->0 over 360ms `cubic-bezier(0.22, 1, 0.36, 1)` (blur-safe: glass only pans via outermost surface targeting), staggered deliberately by group (header + at most 3 content groups = max 4 starts, 90ms apart: 0, 90, 180, 270ms; total <= 650ms, settles <= 730ms, no per-row micro-stagger); Lite and `prefers-reduced-motion` use opacity only over 180ms with all groups at 0ms; `[data-page-entrance-pending]` prevents pre-entrance flash before first paint; revisiting a tab re-runs once while data refreshes never re-run; phone bottom sheets keep a single 100%->0 360ms slide-up and desktop dialogs use the V1 pop-up (scale 0.97 + translateY 24px -> none, 360ms), with inner sheet content never staggering separately; CLS < 0.01 and post-settle rect drift <= 1px.
- **UI-ENTER-4** Sequential tab/page hand-off via shared `app-kit` `pageSwitchCore.ts`: outgoing page fades opacity `1->0` over `120ms` (`80ms` Lite/reduced) with `--apple-ease-overlay-exit`, zero translate/lift, zero scale (blur-safe via `[data-page-fade]`); incoming page stays hidden (`data-page-switch-holding`, `data-page-entrance-pending`, `[data-page-entrance-group]` at opacity `0` + start transform) until outgoing reaches `0`, then runs UI-ENTER-3 within 1 frame; never both pages visible (`> 0.02`) on any frame; rapid taps cancel in-flight motion from current opacity with no queued animations or middle-page flash; tab bar/chrome/background never fade; total tap-to-settle `<= 750ms` declared (`<= 790ms` measured), `CLS < 0.01`.

## Navigation

- **UI-NAV-1** One kit `TabBar` is the only nav bar in every app: tap switches tabs, press-and-drag scrubs a sliding glass lens and the release commits the tab under the finger, the lens springs to the active tab on tap, the bar is a capsule (UI-RADIUS-1), and app tabs and icons are props.
