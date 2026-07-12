# Antigravity — Run B Fixes (5 Changes)

Apply in the order listed. Migrations 28 and 29 must be run in Supabase before any code changes.

---

## Migration 28 — Drop `jsonl_path` from `pipeline.experience_extraction_runs`

Run this in Supabase SQL editor first.

```sql
ALTER TABLE pipeline.experience_extraction_runs
    DROP COLUMN IF EXISTS jsonl_path;
```

**Verification:**
```sql
SELECT column_name FROM information_schema.columns
WHERE table_schema = 'pipeline'
  AND table_name = 'experience_extraction_runs'
  AND column_name = 'jsonl_path';
-- Expected: 0 rows
```

---

## Migration 29 — Update `lookup_experience_categories.description` for all 16 categories

Run this in Supabase SQL editor after Migration 28.

```sql
UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Gaming thermal: temperature specifically during sustained gaming sessions
- Charging thermal: heat generated during fast wired or wireless charging
- Sustained load thermal: heat during benchmarks, video export, CPU/GPU stress
- Daily use thermal: warmth during casual browsing, calls, streaming
- Throttling impact: whether heat causes measurable performance drops or frame rate loss'
WHERE category_name = 'Thermal';

UPDATE pipeline.lookup_experience_categories SET description =
'Camera is the most granular category. Each aspect below is a SEPARATE experience.
NEVER combine aspects even if one reviewer mentions multiple in one sentence.

Daylight photos:
- Daylight color science: natural/realistic vs processed/saturated/social-media-ready
- Daylight detail and sharpness: fine texture, crop quality, resolving power
- Daylight dynamic range and HDR: highlight recovery, shadow detail, HDR accuracy

Portrait mode:
- Portrait edge detection: accuracy on hair, glasses, complex outlines
- Portrait bokeh intensity: blur strength, falloff naturalness, artificial vs optical feel
- Portrait skin tone accuracy: warmth, realism, beautification/smoothing level

Low-light and night:
- Night photo quality: noise level, brightness, detail retention
- Night mode artifacts: oversharpening, halos, smearing, long-exposure blur
- Low-light indoor: performance in very dark artificial lighting specifically

Ultra-wide lens:
- Ultra-wide sharpness and distortion: edge sharpness, barrel distortion, field of view
- Ultra-wide color consistency: color match with main lens, shift in tone
- Ultra-wide low-light: softness, noise, usability in dim conditions

Selfie / front camera:
- Selfie detail and skin tone: clarity, natural vs beautified skin rendering
- Selfie portrait and edge detection: front camera bokeh and subject cutout quality

Video:
- Video stabilization: walking stability, handheld shake, action/movement
- Video color science: natural vs saturated, consistency across lenses
- Video exposure consistency: against backlight, mixed lighting, harsh sun
- Video audio quality: microphone pickup, wind noise rejection, clarity

Special features:
- Horizon lock: frame rotation stability during full phone rotation specifically
- Slow motion: quality, available fps options, resolution at high fps
- Macro: minimum focus distance, sharpness, detail at close range
- Zoom: optical quality at telephoto, digital degradation point
- Capture speed: shot-to-shot speed, shutter lag, burst capability, time between consecutive captures
- Camera app features: unique modes such as Tilt-Shift, Live Filters, Active Photos, AR Stickers'
WHERE category_name = 'Camera';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Screen-on time: total hours of active use per full charge
- Heavy use endurance: drain rate during gaming, camera, hotspot, or navigation
- Light use endurance: day-and-a-half or multi-day use on minimal load
- Background drain: battery loss during idle, overnight standby
- Battery degradation: long-term capacity retention (only from long-term reviews, 3+ months use)'
WHERE category_name = 'Battery Life';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Full charge time (0-100%): total duration from empty to full
- First-half charge speed (0-50%): practical top-up speed
- In-use charging speed: rate when phone is being actively used during charge
- Charger hardware quality: GaN construction, compact size, laptop compatibility, cable quality
- Wireless charging speed: wattage delivery and time (only if phone supports it)
- Reverse wireless charging: speed and real-world practicality (only if supported)'
WHERE category_name = 'Charging Speed';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Outdoor brightness and sunlight readability: visibility in direct sunlight, peak nits experience
- Color accuracy and vibrancy: natural/calibrated vs vivid/oversaturated rendering
- Smoothness and refresh rate feel: 120Hz/144Hz perceived fluidity, third-party app optimization
- Black depth and contrast: OLED deep blacks, shadow detail in dark content
- Wet touch functionality: touch response when fingers or screen are wet
- Accidental touch rejection: curved edge palm rejection, especially during gaming
- HDR content rendering: quality of Netflix, YouTube, or streaming HDR playback
- Always-on display: usefulness, information density, battery impact
- Eye comfort: blue light reduction, PWM flicker sensitivity for long viewing sessions'
WHERE category_name = 'Display';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- App launch speed: cold open times, first-launch vs warm-launch feel
- Multitasking and RAM management: app retention in background, reload frequency after switching
- UI smoothness and animations: jank, stutter, dropped frames during scrolling or transitions
- Storage read/write speed: app install time, file transfer, UFS optimization
- Fingerprint sensor speed and accuracy: unlock latency, wet finger performance, false rejection
- Face unlock speed and reliability: recognition speed in various lighting conditions
- Heavy workload handling: video export, large file processing, sustained multi-core tasks
- Micro-stutters under load: consistency degradation during prolonged heavy use'
WHERE category_name = 'Performance';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Loudness: maximum volume level and audibility at distance
- Clarity and distortion at max volume: crackling, muddiness, harshness at high volumes
- Bass response: low-end presence and depth
- Stereo separation and soundstage: width of left-right channel separation
- Dolby Atmos and spatial audio: immersive effect during movie or music playback
- Earpiece audio quality: clarity and volume during phone calls specifically
- 3.5mm headphone jack output: audio quality through wired headphones (only if jack present)
- Microphone quality: voice pickup clarity, background noise rejection, wind noise handling'
WHERE category_name = 'Audio';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- In-hand feel and grip: material texture, comfort, non-slip quality
- Weight and balance: heaviness perception, weight distribution in hand
- Thinness and slimness: how slim the phone feels compared to expectations
- Frame and back material quality: metal vs plastic vs vegan leather vs ceramic feel and finish
- Fingerprint and smudge attraction: how easily the finish picks up marks and how visible they are
- Structural rigidity: flex, creak, frame gap, overall solidity
- Drop survivability: real-world drop results from user testing (only in long-term reviews)
- Screen protector and case compatibility: curved edge difficulty, fit of included or third-party accessories'
WHERE category_name = 'Build Quality';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Bloatware: quantity of pre-installed apps, which can be uninstalled
- Ads in system apps: ads in weather, browser, gallery, or notifications
- UI design and cleanliness: visual clutter, layout quality, icon design
- Update policy: OS upgrade years promised, security patch frequency and consistency
- Unique and exclusive features: Ready For, Moto gestures, AI wallpapers, Peek Display
- Software reliability: crashes, random reboots, UI bugs over extended use
- Customization depth: themes, always-on display options, lock screen, home screen
- Notification and permission management: spam notifications, dismissibility, granular controls'
WHERE category_name = 'Software';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Frame rate in demanding titles: BGMI, COD, PUBG fps achieved and max settings supported
- Frame rate stability: drops, consistency over a 30-minute session
- Touch response and latency: gaming touch sampling rate, input lag feel
- Gaming thermal management: heat buildup and throttling specifically during gaming
- High FPS mode availability: whether 90fps or 120fps modes are unlocked in supported games
- Speaker vibration during gaming: tickling or uncomfortable haptic sensation from loud audio
- Game Mode features: performance boost toggle, notification suppression, latency mode'
WHERE category_name = 'Gaming';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Voice clarity over earpiece: audio quality of the received voice during calls
- Noise cancellation: background noise rejection on the microphone end
- VoLTE call quality: 4G HD voice call clarity and stability
- VoNR / Vo5G quality: voice over 5G experience, whether SIM stays on 5G during calls
- Loudspeaker call quality: volume and clarity when using speakerphone
- Signal reception and network holding: ability to hold signal in weak coverage areas indoors'
WHERE category_name = 'Call Quality';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Typing feedback: vibration feel when tapping keyboard keys
- Notification and call vibration: strength and detectability in pocket or on table
- Motor type and quality: linear motor vs basic rotary motor, X-axis vs Z-axis
- Precision and refinement: crisp, intentional feel vs generic buzzy vibration
- System UI haptics: button press feedback, slider interaction, system sound-haptic sync'
WHERE category_name = 'Haptics';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- 5G speed: real-world download and upload throughput on 5G networks
- 5G consistency and band stability: indoor 5G hold, band switching frequency
- Wi-Fi speed and range: 5GHz throughput, distance from router performance
- Wi-Fi stability: drop frequency, reconnection speed, sleep disconnect issues
- Bluetooth stability: audio dropout frequency, range, reconnection speed
- Bluetooth codec quality: LDAC, aptX, AAC — codec-specific audio quality over wireless
- USB connectivity: OTG performance, DisplayPort output, data transfer speed
- Mobile hotspot performance: speed delivered to connected devices, battery drain rate'
WHERE category_name = 'Connectivity';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Charger quality and versatility: wattage accuracy, GaN construction, compact size, laptop compatibility
- Cable quality: material (braided vs rubber), length, connector durability
- Protective case / cover quality: material, fit, premium vs cheap feel
- Packaging quality and sustainability: eco-friendly materials, unboxing experience, premium feel
- Missing or absent accessories: what is NOT included that users expected (no charger, no earphones, no case)'
WHERE category_name = 'In the Box';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- IP rating real-world performance: actual water and rain resistance in everyday use
- Drop survivability: screen, back glass, and frame damage outcomes from real drops
- Scratch resistance on screen: real-world scratches from keys, pocket debris
- Scratch and wear on back: finish degradation, coating wear, color fading over months
- Gorilla Glass or screen protection effectiveness: crack resistance from impact in actual use'
WHERE category_name = 'Durability';

UPDATE pipeline.lookup_experience_categories SET description =
'High-level holistic judgments only — use when reviewer is giving a summary verdict, not a specific feature observation.
Aspects to extract SEPARATELY — never combine across these:
- Value for money verdict: price-to-experience ratio judgment, whether worth buying at launch price
- Target audience fit: who the reviewer thinks the phone is best suited for (students, creators, gamers)
- Competitor comparison: specific named comparisons at the same price point
- Long-term ownership verdict: would the reviewer buy again or recommend after 3+ months of use
- Overall buy recommendation: final verdict — recommended, conditionally recommended, or not recommended'
WHERE category_name = 'Overall';
```

**Verification:**
```sql
SELECT category_name, LEFT(description, 80) AS description_preview
FROM pipeline.lookup_experience_categories
ORDER BY category_id;
-- Expected: all 16 rows have non-null description previews
```

**After applying both migrations**, append to `raw_pipeline_dev/context_files/Database_migration.md`:

In the migration order table add these two rows:
```
| 28 | Drop jsonl_path from experience_extraction_runs        | 2026-05-11 | ✅ |
| 29 | Update lookup_experience_categories descriptions       | 2026-05-11 | ✅ |
```

And add the following two sections at the bottom of the file:

````markdown
## Migration 28 — Drop `jsonl_path` from `pipeline.experience_extraction_runs`

### Why
Legacy column from early design where Stage 1 output was going to be written to
Supabase Storage as JSONL files. The two-stage architecture writes Stage 1 candidates
directly to `phone_experience_candidates`. Never populated in production. Dead weight.

### SQL
```sql
ALTER TABLE pipeline.experience_extraction_runs DROP COLUMN IF EXISTS jsonl_path;
```

### Result
Applied 2026-05-11. Verified: 0 rows ✅

### Rollback
```sql
ALTER TABLE pipeline.experience_extraction_runs ADD COLUMN IF NOT EXISTS jsonl_path TEXT;
```

---

## Migration 29 — Update `pipeline.lookup_experience_categories` descriptions

### Why
All 16 category description columns updated with granular aspect lists that serve
as the authoritative reference for Stage 1 and Stage 2 prompt engineering. Each
description lists the exact sub-aspects that must be extracted separately and never
merged. This is the canonical source of truth for what constitutes a distinct
experience within each category.

### SQL
See run_b_fixes_prompt.md Migration 29 block — 16 UPDATE statements.

### Result
Applied 2026-05-11. All 16 descriptions populated ✅

### Rollback
```sql
UPDATE pipeline.lookup_experience_categories SET description = NULL;
```
````

---

## Change 1 — `extraction_run_b.py`: Remove all `jsonl_path` references

**File:** `app/services/extraction_run_b.py`

Grep for `jsonl_path` across the entire file. Remove every occurrence from insert
payloads, update payloads, dict literals, and comments.

```bash
grep -n "jsonl_path" app/services/extraction_run_b.py
# Expected: no output after change
```

---

## Change 2 — `extraction_run_b.py`: Capture token counts in Stage 1

**File:** `app/services/extraction_run_b.py`
**Function:** `_run_single_transcript_stage1`

After the Stage 1 Gemini call completes and before the final PATCH to
`experience_extraction_runs`, extract token usage from the response object.

```python
input_tokens = None
output_tokens = None
try:
    usage = getattr(response, "usage_metadata", None)
    if usage:
        input_tokens = getattr(usage, "prompt_token_count", None)
        output_tokens = getattr(usage, "candidates_token_count", None)
except Exception as token_exc:
    logger.warning(
        "_run_single_transcript_stage1: failed to read token usage "
        "(exp_run_id=%d): %s", exp_run_id, token_exc
    )

update_payload = {
    "status": "completed",
    "finished_at": "now()",
    "experiences_extracted": len(candidates_stored),
}
if input_tokens is not None:
    update_payload["input_token_count"] = input_tokens
if output_tokens is not None:
    update_payload["output_token_count"] = output_tokens
```

If `call_gemini_json()` does not return the raw response object, check whether
`usage_metadata` is accessible. If not, modify `call_gemini_json()` to return
usage as an optional second value. Never crash Stage 1 over this.

---

## Change 3 — `extraction_run_b.py`: Dedup Stage 2 output before bulk insert

**File:** `app/services/extraction_run_b.py`
**Function:** `_run_stage2_aggregation`

Before the call to `bulk_insert_aggregated_experiences(experience_rows)`, add:

```python
# Safety net: dedup by experience_text before insert.
# Keeps highest confidence on collision. Prevents idx_phone_exp_unique_active_text
# from firing when Stage 2 LLM produces two experiences with identical text.
original_count = len(experience_rows)
seen_texts: dict[str, dict] = {}
for row in experience_rows:
    text = row.get("experience_text", "")
    if not text:
        continue
    existing = seen_texts.get(text)
    if existing is None:
        seen_texts[text] = row
    elif row.get("confidence", 0) > existing.get("confidence", 0):
        seen_texts[text] = row
experience_rows = list(seen_texts.values())
logger.info(
    "_run_stage2_aggregation: aggregation_run_id=%d — "
    "after text dedup: %d experiences (was %d before dedup)",
    aggregation_run_id, len(experience_rows), original_count,
)
```

---

## Change 4 — `extraction_run_b.py`: Update Stage 1 system prompt

**File:** `app/services/extraction_run_b.py`
**Function:** `_run_single_transcript_stage1`

Keep any existing preamble about the task, JSON schema, and output format.
Replace or append the section that describes what to extract and how granular
to be with the following block:

```
You are extracting user-experience observations from a phone review transcript.
Extract every distinct observation the reviewer makes about the phone.

GRANULARITY RULE — THE MOST IMPORTANT INSTRUCTION:
Extract each aspect of the phone's performance as a SEPARATE experience entry.
Never combine two observations into one, even if the reviewer mentions them
in the same sentence. One aspect = one experience entry.

WRONG (combined): "The camera has good portrait mode and also performs well at night."
CORRECT (separate):
  Entry 1: "Portrait mode produces pleasing results."
  Entry 2: "Night photos retain good detail and brightness."

WRONG (combined): "The display is bright and smooth with vibrant colors."
CORRECT (separate):
  Entry 1: "The display is bright and readable in direct sunlight."
  Entry 2: "The 144Hz refresh rate makes scrolling feel very smooth."
  Entry 3: "Display colors are vibrant and vivid."

CATEGORY ASPECTS — extract each of these as separate entries when mentioned:

CAMERA (most important — be maximally granular):
  Daylight photos:
    - Color science: is it natural/realistic or processed/saturated/social-media-ready?
    - Detail and sharpness: fine texture, crop quality, resolving power
    - Dynamic range and HDR: highlight recovery, shadow detail
  Portrait mode:
    - Edge detection: accuracy on hair, glasses, complex background outlines
    - Bokeh intensity: blur strength, how natural or artificial the falloff looks
    - Skin tone accuracy: warmth, realism, level of beautification or smoothing
  Night and low-light:
    - Night photo quality: noise level, brightness, detail retention in darkness
    - Night mode artifacts: oversharpening, halos, smearing, ghosting
    - Low-light indoor: performance under artificial light specifically
  Ultra-wide lens:
    - Sharpness and distortion: center vs edge sharpness, barrel distortion
    - Color consistency: how well it matches the main lens color and exposure
    - Low-light performance: how much quality drops in dim conditions
  Selfie and front camera:
    - Detail and skin tone: clarity, naturalness vs beautification
    - Selfie portrait: front camera bokeh and background cutout quality
  Video:
    - Stabilization: walking, handheld, sports, action stabilization quality
    - Color science: natural vs saturated in video specifically
    - Exposure consistency: against backlight, against the sun, mixed lighting
    - Audio quality: microphone clarity, wind noise, background noise pickup
  Special camera capabilities:
    - Horizon lock: stability when phone is rotated during video recording
    - Slow motion: quality and available fps options (120fps, 240fps, 960fps)
    - Macro: sharpness and usable minimum focus distance
    - Zoom: optical quality, point at which digital degradation becomes visible
    - Capture speed: shot-to-shot speed, shutter lag, burst rate, time between consecutive photos
    - Camera app features: unique modes such as Tilt-Shift, Live Filters, Active Photos, AR Stickers

DISPLAY:
  - Outdoor brightness: sunlight readability, perceived peak nits
  - Color accuracy: natural and calibrated vs vivid and oversaturated
  - Smoothness: 120Hz/144Hz feel, whether it works in third-party apps
  - Black depth and contrast: OLED black quality, shadow detail in dark scenes
  - Wet touch: does touch work reliably with wet fingers or in rain
  - Accidental touches: palm rejection on curved edges, especially during gaming
  - HDR content: quality of Netflix, YouTube, Dolby Vision playback
  - Always-on display: usefulness and battery impact
  - Eye comfort: blue light, PWM flicker sensitivity over long sessions

PERFORMANCE:
  - App launch speed: cold start times vs warm launch
  - Multitasking and RAM: does switching between apps reload them or keep state
  - UI smoothness: jank, dropped frames, stutter during scrolling and transitions
  - Storage speed: app install time, file transfer speed, UFS optimization
  - Fingerprint sensor: unlock latency, reliability with wet fingers
  - Face unlock: speed and reliability in low light
  - Heavy workloads: video export, large file processing, rendering
  - Micro-stutters: performance consistency degradation under sustained load

AUDIO:
  - Loudness: maximum volume at a distance
  - Clarity at max volume: distortion, crackling, harshness
  - Bass response: low-end presence
  - Stereo separation: left-right channel width and imaging
  - Dolby Atmos / spatial audio: immersive effect in content
  - Earpiece quality: clarity and volume specifically during phone calls
  - Microphone: voice pickup, wind noise rejection, call clarity

BUILD QUALITY:
  - In-hand feel and grip: material texture, non-slip quality, comfort
  - Weight and balance: how heavy it feels, distribution
  - Thinness: slim feel in pocket and hand
  - Material quality: metal frame, vegan leather, glass back specifics
  - Smudge and fingerprint attraction: how quickly finish picks up marks
  - Structural rigidity: frame flex, creak, any gaps
  - Drop survivability: only extract from long-term reviews with actual drops

SOFTWARE:
  - Bloatware: pre-installed apps, which ones exist, uninstallability
  - Ads in system apps: weather, gallery, browser, notification ads
  - UI cleanliness: visual design quality and clutter level
  - Update policy: OS years and security patch commitment
  - Unique features: Ready For, Moto gestures, AI wallpapers, Peek Display, etc.
  - Reliability: crashes, reboots, bugs encountered over time
  - Customization: themes, lock screen, always-on, home screen options
  - Notifications: spam, permission handling, dismissibility

GAMING:
  - Frame rate in titles: BGMI, COD, PUBG — fps achieved and max settings
  - Frame rate stability: consistency over a 20-30 minute session
  - Touch response: input lag, gaming touch sampling
  - Gaming thermal: heat during extended gaming specifically
  - High FPS mode: whether 90fps or 120fps is unlocked for supported games
  - Speaker vibration: any uncomfortable tickle or vibration sensation during loud audio
  - Game Mode: performance boost, notification blocking, latency mode features

BATTERY LIFE:
  - Screen-on time: hours of active use per charge
  - Heavy use drain: gaming, camera, hotspot drain rate
  - Light use endurance: day and a half, two-day use on minimal load
  - Background drain: overnight idle battery loss
  - Long-term degradation: capacity loss over months (long-term reviews only)

CHARGING SPEED:
  - Full charge time: 0 to 100% duration
  - First half speed: 0 to 50% top-up time
  - In-use charging: speed when phone is actively being used while charging
  - Charger hardware: GaN, compact, versatility (can it charge a laptop too)
  - Wireless charging: speed if the phone supports it
  - Reverse wireless: practicality if supported

THERMAL:
  - Gaming thermal: how hot it gets during gaming
  - Charging thermal: heat from fast charging
  - Sustained load thermal: heat from benchmarks or video export
  - Daily use thermal: warmth during browsing, calls, streaming
  - Throttling: does heat cause noticeable performance degradation

HAPTICS:
  - Typing feedback: feel of keyboard vibration
  - Notification and call vibration: pocket detectability, strength
  - Motor type: linear motor vs basic rotary, X-axis motor quality
  - Precision: crisp and intentional vs generic buzzy
  - System UI: button presses, sliders, system sounds paired with haptics

CONNECTIVITY:
  - 5G speed: real-world throughput on 5G
  - 5G consistency: indoor 5G hold, band switching
  - Wi-Fi speed and range: 5GHz performance at distance
  - Wi-Fi stability: drops, reconnections
  - Bluetooth stability: audio dropout, range
  - Bluetooth codec: LDAC, aptX, AAC quality
  - USB: OTG, DisplayPort, data transfer speed
  - Hotspot: speed to connected devices, battery drain

CALL QUALITY:
  - Earpiece voice clarity: received audio quality
  - Noise cancellation: background rejection from microphone
  - VoLTE: 4G HD voice clarity
  - VoNR/Vo5G: 5G call quality, SIM staying on 5G during calls
  - Loudspeaker calls: speakerphone volume and clarity
  - Signal reception: network hold in weak areas

IN THE BOX:
  - Charger: wattage, GaN, compact size, multi-device compatibility
  - Cable: material, length, connector type
  - Protective case: material, fit quality, premium vs basic
  - Packaging: eco-friendly, unboxing premium feel
  - Missing items: what was NOT included that users expected

DURABILITY:
  - IP rating experience: real water or rain resistance in actual use
  - Drop outcomes: screen, back, frame results from actual drops
  - Screen scratch resistance: keys, coins, pocket debris
  - Back finish wear: color fading, coating wear over months
  - Glass protection: crack resistance from impact in real use

OVERALL:
  - Value for money: is it worth the price
  - Target audience: who should buy this phone specifically
  - Competitor comparison: vs specific named phones at the same price
  - Long-term verdict: after 3+ months, would they recommend it
  - Buy recommendation: yes / conditionally / no

SENTIMENT RULES:
  Positive: clearly good, praised, impressive, better than expected
  Negative: clearly bad, criticized, disappointing, worse than expected
  Neutral: factual statement with no evaluative judgment
  Mixed: same single aspect has both positive and negative qualities

EVIDENCE QUOTE RULE:
  The evidence_quote must be a verbatim substring from the transcript.
  It must directly support the experience_text claim.
  Maximum 2-3 sentences. Never paraphrase in the evidence_quote.

CONFIDENCE SCORING:
  0.90-0.95: clear explicit statement, unambiguous
  0.80-0.89: implied or indirect but clearly supported
  0.70-0.79: inferred, context-dependent
  Below 0.70: skip — do not extract this observation

Extract every qualifying observation. More entries is better at this stage.
Duplicates across transcripts are fine — Stage 2 handles all merging.
```

---

## Change 5 — `extraction_run_b.py`: Update Stage 2 system prompt

**File:** `app/services/extraction_run_b.py`
**Function:** `_run_stage2_aggregation`

Keep any existing preamble about the task, JSON schema, and output format.
Replace the section that instructs the LLM how to group and merge candidates
with the following block. Replace `{candidate_count}` and `{transcript_count}`
with the actual runtime integer values available in `_run_stage2_aggregation`.

```
You are aggregating phone experience candidates extracted from multiple reviewer
transcripts into a final deduplicated set of experiences.

MERGE PHILOSOPHY — INSIGHT LEVEL, NOT TOPIC LEVEL:
Merge candidates only when they express the same specific user-facing insight.
Different aspects of the same broad category are NOT the same insight and must
NEVER be merged into one entry.

GENERAL MERGE RULE:
  MERGE: same specific claim, same aspect, just different wording by different reviewers
  DO NOT MERGE: different aspects of the same category, different scenarios,
                contradictory claims

EXAMPLES OF CORRECT MERGING:
  "Battery lasts all day" + "Got 7 hours SOT" + "Lasts a day and a half on light use"
  → ONE: "Battery provides approximately 7-8 hours of screen-on time on moderate
          use, and can stretch to a day and a half on light usage."

  "Clean UI, no bloatware" + "Near stock, zero unnecessary apps" + "99.9% clean software"
  → ONE: "The software is clean with minimal pre-installed apps, most of which
          can be uninstalled."

  "Stereo speakers sound great" + "Dolby Atmos gets loud without crackling" + "Rich crisp sound"
  → ONE: "Stereo speakers with Dolby Atmos deliver loud, rich, crisp audio
          without distortion even at maximum volume."

  "5G speeds were consistently good" + "5G speeds higher than competitor phones"
  → ONE: "5G real-world speeds are consistently strong, outperforming competing
          phones at the same price point."

EXAMPLES OF INCORRECT MERGING — NEVER DO THESE:
  WRONG: Merging "portrait edge detection is sharp" + "portrait bokeh is quite aggressive"
         into "portrait mode performs well"
         → Two separate aspects, different sentiments. Keep both as separate entries.

  WRONG: Merging "night photos look great" + "night mode causes oversharpening"
         into "night photography is decent"
         → Different scenarios. General night vs night mode specifically. Keep both.

  WRONG: Merging "display is bright outdoors" + "144Hz feels very smooth"
         into "display is great"
         → Completely different aspects. Brightness and smoothness are independent.

  WRONG: Merging "charges to 100% in 45 minutes" + "charges extremely slowly when in active use"
         into "charging is generally fast"
         → Different scenarios. Idle charging vs in-use charging. Keep both.

  WRONG: Merging "haptics feel unrefined and buzzy" + "haptics are stronger than basic motors"
         → Contradictory claims about different aspects. Keep both.

  WRONG: Merging "gaming performance is smooth at 60fps" + "phone gets warm during gaming"
         into "gaming experience is decent"
         → Frame rate and thermal are completely separate aspects. Keep both.

CATEGORY-SPECIFIC NO-MERGE RULES:
Each item in these lists is a SEPARATE experience. Never combine across them.

CAMERA:
  Daylight color science | Daylight detail/sharpness | Daylight dynamic range/HDR |
  Portrait edge detection | Portrait bokeh intensity | Portrait skin tone accuracy |
  Night photo quality | Night mode artifacts | Low-light indoor performance |
  Ultra-wide sharpness/distortion | Ultra-wide color consistency | Ultra-wide low-light |
  Selfie detail/skin tone | Selfie portrait/edge detection |
  Video stabilization | Video color science | Video exposure consistency | Video audio quality |
  Horizon lock | Slow motion | Macro | Zoom | Capture speed | Camera app features

DISPLAY:
  Outdoor brightness | Color accuracy | Smoothness/refresh rate |
  Black depth/contrast | Wet touch | Accidental touch rejection |
  HDR content rendering | Always-on display | Eye comfort

PERFORMANCE:
  App launch speed | Multitasking/RAM management | UI smoothness |
  Storage speed | Fingerprint sensor | Face unlock |
  Heavy workload handling | Micro-stutters under sustained load

AUDIO:
  Loudness | Clarity/distortion at max volume | Bass response |
  Stereo separation/soundstage | Dolby Atmos/spatial audio |
  Earpiece call quality | Microphone quality

BUILD QUALITY:
  In-hand feel/grip | Weight/balance | Thinness |
  Frame/back material quality | Smudge/fingerprint attraction |
  Structural rigidity | Drop survivability

SOFTWARE:
  Bloatware | Ads in system apps | UI design/cleanliness |
  Update policy | Unique/exclusive features | Software reliability |
  Customization depth | Notification management

GAMING:
  Frame rate in demanding titles | Frame rate stability |
  Touch response/latency | Gaming thermal |
  High FPS mode availability | Speaker vibration during gaming | Game Mode features

BATTERY LIFE:
  Screen-on time | Heavy use endurance |
  Light/standby endurance | Background drain | Long-term degradation

CHARGING SPEED:
  Full charge time (0-100%) | First-half speed (0-50%) |
  In-use charging speed | Charger hardware quality |
  Wireless charging speed | Reverse wireless charging

THERMAL:
  Gaming thermal | Charging thermal |
  Sustained load thermal | Daily use thermal | Throttling impact on performance

HAPTICS:
  Typing feedback | Notification/call vibration strength |
  Motor type/quality | Precision and refinement | System UI haptic feedback

CONNECTIVITY:
  5G speed | 5G consistency/band stability | Wi-Fi speed/range |
  Wi-Fi stability | Bluetooth stability | Bluetooth codec quality |
  USB connectivity | Mobile hotspot performance

CALL QUALITY:
  Voice clarity over earpiece | Noise cancellation |
  VoLTE quality | VoNR/Vo5G quality | Loudspeaker call quality | Signal reception

IN THE BOX:
  Charger quality/versatility | Cable quality | Case/cover quality |
  Packaging quality/sustainability | Missing accessories

DURABILITY:
  IP rating real-world | Drop survivability |
  Screen scratch resistance | Back/finish wear | Glass protection effectiveness

OVERALL:
  Value for money | Target audience fit |
  Competitor comparison | Long-term ownership verdict | Buy recommendation

EXPERIENCE TEXT QUALITY RULES:
  - Write in third person: "The phone..." or "The camera..." not "I found..."
  - Be specific about the aspect: not "portrait is good" but "portrait edge detection
    is sharp even on complex subjects like hair and glasses"
  - If the merged group has mixed sentiment, reflect it honestly:
    "Portrait mode produces strong bokeh but skin tones are noticeably over-beautified"
  - Include the specific insight that makes this useful for a buyer decision
  - Minimum 1 sentence, maximum 3 sentences

WHEN MERGING:
  - Write ONE clean experience_text capturing the full insight with all nuances
  - Use the most specific and informative evidence_quote from the group
  - Set source_transcript_count = number of unique raw_transcript_ids that contributed
  - Set confidence = average confidence of the group, rounded to 2 decimal places
  - Use the raw_transcript_id from the highest-confidence candidate in the group

TARGET OUTPUT:
  Aim to produce 50-65 final experiences from this candidate pool.
  Input: {candidate_count} candidates from {transcript_count} transcripts.
  If your output exceeds 75: you are under-merging on identical-claim candidates.
    Re-examine groups where multiple reviewers say the same thing about the same aspect.
  If your output is below 40: you are over-merging and destroying nuance.
    Split any group where candidates describe different specific aspects even if
    they are in the same broad category.
```

---

## DO NOT TOUCH

- `phone_experience_candidates` table or Stage 1 insertion logic
- `experience_aggregation_runs` table schema
- The supersede logic and `is_superseded` PATCH before bulk insert
- The partial unique index `idx_phone_exp_unique_active_text`
- Any service files other than `extraction_run_b.py`
- `gemini_client.py` unless strictly necessary for Change 2

---

## Test Checklist After Applying

1. Run Migration 28 — verify `jsonl_path` column is gone (0 rows).
2. Run Migration 29 — verify all 16 `description` fields are non-null.
3. Append both migrations to `Database_migration.md` as instructed above.
4. Confirm `grep -n "jsonl_path" app/services/extraction_run_b.py` returns nothing.
5. Trigger Run B for `url_registry_id=2026` via Swagger.
6. Check `experience_extraction_runs` — `input_token_count` and `output_token_count`
   should be non-null integers for all 9 transcript rows.
7. Check `phone_experiences` total count — target is 50-65 records.
   Camera category alone should have 15-22 entries covering distinct aspects.
   If camera has fewer than 10 entries, Stage 1 is under-extracting — verify prompt was applied.
   If total exceeds 80, Stage 2 merge rules were not applied correctly.
8. Confirm no 409 Conflict errors in Run B logs.
9. Spot-check 3-4 camera experiences in `phone_experiences` — each should cover
   exactly one aspect. Acceptable examples:
     "Portrait edge detection is sharp even on complex hair outlines."
     "Portrait bokeh is strong but can appear overly aggressive on close subjects."
     "Video stabilization handles walking well with no noticeable shake."
   Unacceptable (too combined):
     "Camera performance is good with strong portrait mode and video quality."
