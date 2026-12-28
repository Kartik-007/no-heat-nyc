# Accessibility plan

Fixes for the December 2026 audit, against WCAG 2.2 AA. The site language selector is separate work and is not covered here.

**Status:** all five phases are built. A menu with larger text, high contrast, reduced motion and hiding the map is on the `accessibility-menu` branch. The [screen reader checks](#screen-reader-checks) are still to do.

Where the build differs from the plan below:

- Field labels start where the placeholder was and shrink to the top of the field once it is in use.
- The site, not the map library, checks the reduced-motion setting and jumps instead of flying.
- "Copied" is announced by a status element next to the Copy button, not by the shared one.
- The results panel is a labelled `<section>` inside `<main>`, not an `<aside>`.

**Rules for every phase**

- New or changed user-facing strings, including `aria-label`s and screen reader announcements, go through the i18n dictionary in all six languages.
- Contrast ratios below are computed on solid backgrounds. Recheck translucent surfaces and text over the map by eye.
- Start each phase after the language selector change lands, since it edits the same components.

| Phase | Covers | Size |
|---|---|---|
| 1. Color and focus | Audit items 3, 4; link underlines | Small, mostly CSS |
| 2. Results flow | Items 1, 2; status icons; Copy button | Medium |
| 3. Structure and controls | Items 5, 7, 8; logo button | Medium |
| 4. Motion and map | Items 6, 9 | Medium |
| 5. Links and small text | Remaining lower-priority items | Small |

## Phase 1: Color and focus

### Text contrast (1.4.3)

Add two tokens to `app/globals.css`. Keep `--red` (`#ff4a3d`) for red text and map dots on dark backgrounds, where it passes (5.58 on `--bg`).

| Token | Value | Use | Before | After |
|---|---|---|---|---|
| `--red-solid` | `#c8281c` | Background behind white text | 3.33 | 5.56 |
| `--dim` | `#8497b0` | Faint text and placeholders | 3.45 to 4.15 | 5.27 on `--card`, 6.24 on `--bg` |

- `App.tsx`, submit button: use `--red-solid`. `hover:brightness-110` still passes at 4.75. Replace `disabled:opacity-70` with a style that keeps full text contrast.
- `Panel.tsx`, `VerdictCard`: use `--red-solid` for the "YES" card, and remove `opacity-80` and `opacity-90` from its text. Use `--red-solid` for the "Violation" text on white (5.56).
- `Panel.tsx`, `ActionCard`: use `--red-solid` for the numbered step badges.
- `Panel.tsx`, `ProgressCard` tool names (`#5f7896`) and `Row` source lines (`#6f85a1`): use `--dim`.
- `App.tsx`, all three placeholders: use `--dim`.

**Verify:** run axe on the landing page, and on a report with a "YES" verdict and an indoor reading below the minimum. The recorded demo is "not required", so the "YES" card needs a live run or a temporary fixture.

### Visible focus (2.4.7, 1.4.11)

- `globals.css`: add a global `:focus-visible` rule: `outline: 2px solid var(--ice); outline-offset: 2px`. `--ice` is 9.92 on `--bg` and 8.38 on `--card`.
- `App.tsx`, form fields: remove `outline-none`. Use an inset outline (`outline-offset: -2px`), because the desktop wrapper has `overflow-hidden` and would clip an outer one.
- `App.tsx`, submit button: it is in the same clipped wrapper, and `--ice` on `--red-solid` is only 2.97. Use an inset white outline there (5.56).
- `App.tsx`, field borders: change `--line` (1.52 on `--bg`) to `#5f7896` (4.09), so the field edges are visible.

**Verify:** Tab through the page at desktop and 320px widths. Exactly one control should show a ring at each stop, with no clipped edges.

### Links marked only by color (1.4.1)

- `About.tsx`, `A`: underline by default. The link color is only 1.4:1 against the surrounding text.
- `Panel.tsx`: do the same for links inside sentences (`NychaNotice`, `NychaUnknownNotice`, the DHS link, the heat rules footer).

**Verify:** axe `link-in-text-block` reports nothing with the About sheet open.

## Phase 2: Results flow

### Announce results (4.1.3)

- `App.tsx`: add one visually hidden `role="status"` element that is always mounted, including before the first search. A region added together with its text is often not read.
- Announce only these moments: check started, verdict (heading plus the minimum temperature), report complete, and run cut short. Do not announce each progress step.
- `Panel.tsx`, `ReplayBanner` and web errors: remove their own `role="status"`, and send the replay notice through the shared element so messages don't compete.
- `Panel.tsx`, `CopyBtn`: remove `aria-live` from the button, and announce "Copied" or the manual-copy instruction through the shared element.

**Verify:** screen reader check required. Each message is read once, in order, in the site language.

### Keep keyboard focus (2.4.3)

- `App.tsx`, submit button: replace `disabled` with `aria-disabled` while a check runs, and ignore submits in the form handler during that time. Focus stays on the button and the status message reports the result.
- `App.tsx`, building chooser: when it opens, move focus to its heading (`tabIndex={-1}`). In `choose`, move focus to the submit button before the chooser is removed.

**Verify:** after submitting and after choosing a building, `document.activeElement` is never `body`. Pressing Enter twice starts one run.

### Status icons (1.1.1)

- `Panel.tsx`, `ProgressCard`: mark `Spinner`, `Check` and the "!" as `aria-hidden`, and add hidden text for each step: "In progress" or "Done". Lane cards already state their status in words, except the running state when a custom message is shown; add it there.
- `Panel.tsx`, `FreezeDial` and other decorative SVGs: add `aria-hidden="true"`.
- `Panel.tsx`, `Shimmer`: add `aria-hidden="true"`.

**Verify:** in the accessibility tree, a running step and a finished step read differently.

## Phase 3: Structure and controls

### Selected action (4.1.2)

- `Panel.tsx`, `ActionCard`: use the ARIA tabs pattern: `tablist` with a label, `tab` with `aria-selected` and `aria-controls`, and one `tabpanel`. Add arrow, Home and End keys with a roving `tabIndex`. Add `type="button"`.

**Verify:** keyboard test, then a screen reader check that it reads "selected" and the position, such as "2 of 4".

### Visible field labels (3.3.2)

- `App.tsx`: add a visible `<label>` above the address, apartment and indoor temperature fields, and drop the matching `aria-label`s. Mark the last two as optional. Keep the placeholder only as an address example.
- The desktop bar gets taller, so adjust the fixed offsets that depend on it: the results `aside` (`lg:top-[84px]`) and the map notice (`lg:top-[104px]`).

**Verify:** labels stay visible after typing. Check 320px and 200% zoom in the longest language.

### Headings and landmarks (1.3.1)

- `App.tsx`: wrap the content below the header in `<main>`, including the map key. Keep an `<h1>` once results load; a visually hidden one is enough.
- `Panel.tsx`, `H`: change `h4` to `h2`, level with the verdict. Make the subsection titles ("From city records", "From the live web", "HPD registration states" and similar) `h3`.
- `App.tsx`: give the results `aside` a label.

**Verify:** axe `heading-order` and `region` report nothing on the landing page or the report.

### Logo button (4.1.2)

- `App.tsx`: change the "No Heat NYC" button to plain text or a link to `/`. `/?demo=1` already gives access to the demo, so the hidden double-click can go.

**Verify:** the first Tab stop does something, or is the address field.

## Phase 4: Motion and map

### Motion (2.2.2)

2.2.2 applies to everyone when motion lasts more than five seconds, so reduced-motion support alone is not enough.

- `globals.css`, `.nh-marker span`: run `nh-pulse` twice, not forever. With the one-second delay it ends at five seconds. Hide the rings afterwards.
- `App.tsx`, citywide counter dot: limit `animate-ping` to four cycles.
- `globals.css`: under `prefers-reduced-motion: reduce`, turn off `nh-in`, the shimmers, the pulse, `animate-ping` and `animate-pulse`. Slow or replace the spinner; the status text already carries the meaning.
- `Map.tsx`: remove `essential: true` from both `flyTo` calls. The map library then jumps to the building when reduced motion is on.
- `Panel.tsx`, `FreezeDial`: turn off the inline transition under reduced motion.

**Verify:** emulate `prefers-reduced-motion`. The map jumps, and `document.getAnimations()` shows nothing running except loading indicators.

### Map text equivalent (1.1.1)

- `Map.tsx`: once the map exists, set a specific label on its canvas, such as "Map of heat complaints near 2265 Olinville Avenue", and update it when the target changes.
- `App.tsx`: add a hidden summary tied to the map with `aria-describedby`: the number of nearby complaints in the last 7 days, the owner's other buildings shown, or the citywide count on the landing page. This data is already in state.
- `Panel.tsx`, `OwnerCard`: "gold on map" relies on color. Add the text "shown on the map", and show every building or say how many are not listed; the card lists only six.

**Verify:** screen reader check that the map stop announces the label and summary. Check with WebGL off that the summary still makes sense.

## Phase 5: Links and small text

### Result links (2.4.4, advisory)

- `Panel.tsx`, `Row`: make only the title or finding the link, and keep the quote, detail and source line as plain text beside it. Use a stretched link if the whole row should stay clickable.
- `Panel.tsx` and `About.tsx`: use one shared external-link component that hides "↗" from screen readers and adds hidden "opens in a new tab" text.

**Verify:** in a screen reader's links list, each name is short and unique.

### Small and cut-off text (1.4.4, 1.4.10, advisory)

- `Panel.tsx`, `App.tsx`, `MapKey.tsx`, `About.tsx`: raise 10 to 11.5px text to 12px, and body-style 12 to 12.5px text to 13px. Use `rem`, so the browser's text size setting works.
- `Panel.tsx`, `ProgressCard` lane status: replace `truncate` with wrapping. Four of the five are cut off at 320px in the demo. Use one column below 360px if needed.

**Verify:** no cut-off text at 320px, at 200% zoom, or in Russian.

## Screen reader checks

Automated tools can't confirm these. Test with VoiceOver on Safari (macOS and iOS), and NVDA on Firefox or Chrome:

1. Verdict and completion announcements, in English and one other language.
2. Submitting, choosing a building, and copying the letter.
3. Action tabs.
4. The map label and summary.
5. The heading and link lists on a finished report.

## Decisions made

1. **Red behind white text:** `#c8281c`. The brighter red stays for the logo, headline and map.
2. **Focus after submitting:** stays on the button; the verdict is announced.
3. **Logo:** a link to the home page. The recorded demo is at `/?demo=1`.
4. **Pulsing:** stops after five seconds.
