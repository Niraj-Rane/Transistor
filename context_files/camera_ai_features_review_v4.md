# Camera & AI Features — Classification Review v4 (5 Phones)

**Stage 1. Nothing written to DB yet.** Reconciled against the **live DB** (35 existing canonicals + Motorola Edge 50 Fusion aliases). Removed items from your instructions are deleted, not shown. Each value is one-field-per-line. Descriptions are tied to the **canonical** only (shown once per canonical; aliases inherit it — no per-alias descriptions).

## Reconciliation notes (live DB wins, to avoid inconsistency)
- **Night Photography** = canonical id 14, subcategory **"Low Light"**, type Photography, is_ai **false**. All of Nightography / Night Mode / Night Sight / Night Vision map here. ⚠️ You asked that Samsung "Nightography" be AI-powered + Both — but is_ai and feature_type live on the *shared canonical*, which is already false/Photography for Motorola. I cannot make it AI/Both for Samsung only without forking the canonical. **FLAG N**: keep shared (false/Photography), or fork a separate "AI Night Photography" canonical for Samsung? (recommend keep shared.)
- **Burst Mode** = canonical id 5 (subcat "Continuous Capture"). The DB canonical is **"Burst Mode"**; "Burst Shot" is the Motorola *alias*. So I keep canonical **Burst Mode** and add Samsung alias "Burst Shot", Vivo alias "Continuous Shooting". (Your "canonical = Burst Shot" can't apply without renaming the live canonical — flagging as **FLAG B**.)
- **Macro Photography** = id 9, subcategory **"Macro"** (live DB value; master-ref's "Close-up" is not what's in the DB, so I use "Macro").
- **Barcode Scanner** = id 27, ontology "Metadata & Geotagging", UI **Location & Metadata**. QR/Barcode maps here (not Camera Assistance).
- **AF technologies** (PDAF, LAF, plain Autofocus) → **out of scope** (they live in the camera-lenses/hardware table per master-ref §15). Only AF **features** (Object Tracking AF, Continuous AF) stay here, ontology "Autofocus System", UI "Camera Assistance".
- **OIS rule (your consistency instruction):** OIS kept for **all five** phones as aliases of one canonical **OIS** (new), subcat "Optical", UI Zoom & Stabilization.
- **Resolution format standard (your instruction):** multiple resolutions use **commas, never slashes** → "4K, 1080p, 720p".
- **Post-capture AI editing** (Magic Eraser, Magic Editor, Shadow Eraser, Object reposition, Sketch Image, AI remaster, AI Gallery Search, etc.) → **AI Features**, never camera features.

Brand IDs: Samsung=1, Vivo=2, Apple=3, Motorola=4, Google=5.

═══════════════════════════════════════════════
# 📱 SAMSUNG S25 ULTRA (brand_id = 1)
═══════════════════════════════════════════════

## Core Photography Features

"Ultra-wide Macro"
brand alias: Ultra-wide Macro
canonical: Macro Photography
subcategory: Macro
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: Captures sharp close-up images of small subjects at short focusing distances.
is ai powered: No
action: ALIAS ONLY (id 9)

"Portrait Mode"
brand alias: Portrait Mode
canonical: Portrait Mode
subcategory: Depth Effects
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: Produces a shallow depth-of-field effect that blurs the background behind a subject.
is ai powered: No
action: ALIAS ONLY (id 10)

"Nightography Mode"
brand alias: Nightography Mode
canonical: Night Photography
subcategory: Low Light
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: Combines multiple frames over a longer capture window to brighten low-light scenes and reduce noise.
is ai powered: No
action: ALIAS ONLY (id 14)   ⚠️ see FLAG N

"Panorama"
brand alias: Panorama
canonical: Panorama Mode
subcategory: Wide Field
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: Stitches a sequence of frames captured during a sweep into a single wide image.
is ai powered: No
action: ALIAS ONLY (id 2)

"Long Exposure"
brand alias: Long Exposure
canonical: Long Exposure
subcategory: Low Light
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: Uses an extended shutter duration to capture motion trails and low-light detail.
is ai powered: No
action: ALIAS ONLY (id 22)

"Burst Shot"
brand alias: Burst Shot
canonical: Burst Mode
subcategory: Continuous Capture
ontology category: Multi-Capture
UI display category: Core Photography Features
description: Captures a rapid sequence of frames from a single shutter press for fast-action selection.
is ai powered: No
action: ALIAS ONLY (id 5)   ⚠️ see FLAG B

"Dual Recording"
brand alias: Dual Recording
canonical: Dual Capture
subcategory: Multi-Camera Capture
ontology category: Multi-Capture
UI display category: Core Photography Features
description: Captures from the front and rear cameras simultaneously into a single composition.
is ai powered: No
action: ALIAS ONLY (id 13)

## Camera Assistance

"Self-Timer"
brand alias: Self-Timer
canonical: Self-Timer
subcategory: Capture Shortcuts
ontology category: Other Features/Miscellaneous
UI display category: Camera Assistance
description: Delays the shutter by a set interval after activation.
is ai powered: No
action: ALIAS ONLY (id 4)

"Scene Modes"
brand alias: Scene Modes
canonical: Scene Detection
subcategory: Scene Detection
ontology category: Other Features/Miscellaneous
UI display category: Camera Assistance
description: Detects the scene type in real time and adjusts capture settings to suit it.
is ai powered: Yes
action: NEW canonical + alias  (FLAG: approve Scene Detection?)

"Object-tracking AF"
brand alias: Object-tracking AF
canonical: Object Tracking AF
subcategory: Subject Tracking
ontology category: Autofocus System
UI display category: Camera Assistance
description: Continuously locks focus onto a selected subject and follows it as it moves through the frame.
is ai powered: No
action: NEW canonical + alias

"Continuous AF"
brand alias: Continuous AF
canonical: Continuous Autofocus
subcategory: Continuous Focus
ontology category: Autofocus System
UI display category: Camera Assistance
description: Continuously refocuses to keep a moving subject sharp during capture.
is ai powered: No
action: NEW canonical + alias

## Imaging Controls & Raw / Pro Features

"White Balance Settings"
brand alias: White Balance Settings
canonical: Manual White Balance
subcategory: Exposure Control
ontology category: Pro Mode/RAW/Manual
UI display category: Imaging Controls & Raw / Pro Features
description: Manual control over color temperature (white balance) at capture.
is ai powered: No
action: NEW canonical + alias

"ISO Settings"
brand alias: ISO Settings
canonical: Manual ISO
subcategory: Exposure Control
ontology category: Pro Mode/RAW/Manual
UI display category: Imaging Controls & Raw / Pro Features
description: Manual control over sensor sensitivity (ISO) at capture.
is ai powered: No
action: NEW canonical + alias

"Exposure Compensation"
brand alias: Exposure Compensation
canonical: Manual Exposure Compensation
subcategory: Exposure Control
ontology category: Pro Mode/RAW/Manual
UI display category: Imaging Controls & Raw / Pro Features
description: Manual EV adjustment to brighten or darken exposure relative to the meter.
is ai powered: No
action: NEW canonical + alias

"Expert RAW"
brand alias: Expert RAW
canonical: RAW Capture
subcategory: RAW Formats
ontology category: Pro Mode/RAW/Manual
UI display category: Imaging Controls & Raw / Pro Features
description: Saves images in an unprocessed raw format that retains full sensor data for editing.
is ai powered: No
action: ALIAS ONLY (id 18)

"Pro Mode"
brand alias: Pro Mode
canonical: Pro Mode
subcategory: Manual Controls
ontology category: Pro Mode/RAW/Manual
UI display category: Imaging Controls & Raw / Pro Features
description: Provides manual control over capture parameters such as ISO, shutter speed, focus, and white balance.
is ai powered: No
action: ALIAS ONLY (id 17)

## Zoom & Stabilization

"Optical Zoom"
brand alias: Optical Zoom
canonical: Optical Zoom
subcategory: Optical Zoom
ontology category: Zoom Capabilities
UI display category: Zoom & Stabilization
description: Magnifies the subject using a dedicated telephoto/periscope lens without loss of resolution.
is ai powered: No
action: NEW canonical + alias  (merged 3× and 5× into one, per your edit)

"Super Steady"
brand alias: Super Steady
canonical: Video Stabilization
subcategory: Stabilization
ontology category: Stabilization
UI display category: Zoom & Stabilization
description: Reduces motion blur and shake in video by digitally and optically compensating for device movement.
is ai powered: No
action: ALIAS ONLY (id 34)

## Location & Metadata

"Geo Tagging"
brand alias: Geo Tagging
canonical: Geotagging
subcategory: Location
ontology category: Metadata & Geotagging
UI display category: Location & Metadata
description: Embeds GPS coordinates into the photo or video file's metadata.
is ai powered: No
action: NEW canonical + alias

## Video Features

"Slow Motion video"
brand alias: Slow Motion video
canonical: Slow Motion Video
subcategory: Frame Rate
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: Records at a high frame rate for smooth slowed-down playback.
is ai powered: No
action: NEW canonical + alias

"Portrait Video Mode"
brand alias: Portrait Video Mode
canonical: Portrait Video
subcategory: Depth Effects
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: Applies a real-time shallow depth-of-field background blur during video recording.
is ai powered: No
action: NEW canonical + alias

"Hyperlapse"
brand alias: Hyperlapse
canonical: Hyperlapse Video
subcategory: Time Manipulation
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: Records a moving, stabilized time-lapse for travelling shots.
is ai powered: No
action: NEW canonical + alias

"Astro-Hyperlapse"
brand alias: Astro-Hyperlapse
canonical: Astro Hyperlapse Video
subcategory: Time Manipulation
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: A hyperlapse mode tuned for night skies that captures the motion of stars over time.
is ai powered: No
action: NEW canonical + alias

"Timelapse"
brand alias: Timelapse
canonical: Time-Lapse Video
subcategory: Time Manipulation
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: Compresses a long event into a short sped-up clip.
is ai powered: No
action: NEW canonical + alias

"Log Video"
brand alias: Log Video
canonical: Log Video Recording
subcategory: Video Format
ontology category: Pro Mode/RAW/Manual
UI display category: Video Features
description: Records using a flat log gamma profile that preserves dynamic range for color grading.
is ai powered: No
action: NEW canonical + alias

## AI Features  (post-capture editing + capture-time AI camera)

"AI Zoom"
brand alias: AI Zoom
canonical: Super Resolution Zoom
subcategory: Hybrid Zoom
ontology category: AI Powered Features
UI display category: AI Features
description: Uses machine learning to reconstruct detail when magnifying beyond the optical range.
is ai powered: Yes
action: NEW canonical + alias

"AI scene detection"
brand alias: AI scene detection
canonical: Scene Detection
subcategory: Scene Detection
ontology category: AI Powered Features
UI display category: AI Features
description: Detects the scene type in real time and adjusts capture settings to suit it.
is ai powered: Yes
action: ALIAS ONLY (Scene Detection)  ⚠️ FLAG: Scene Detection appears both as a Camera-Assistance canonical and referenced here; one canonical, two brand aliases. UI group is fixed on the canonical (Camera Assistance). So this alias resolves to that canonical. Confirm OK.

"AI nightography"
brand alias: AI nightography
canonical: Night Photography
subcategory: Low Light
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: Combines multiple frames over a longer capture window to brighten low-light scenes and reduce noise.
is ai powered: No
action: ALIAS ONLY (id 14)  ⚠️ see FLAG N (Samsung treats this as AI + both photo/video)

"AI Stabilization"
brand alias: AI Stabilization
canonical: Video Stabilization
subcategory: Stabilization
ontology category: Stabilization
UI display category: Zoom & Stabilization
description: Reduces motion blur and shake in video by digitally and optically compensating for device movement.
is ai powered: No
action: ALIAS ONLY (id 34)  (note: canonical is non-AI; alias name says AI)

"AI Gen-Edit"
brand alias: AI Gen-Edit
canonical: Generative Edit
subcategory: Generative Edit
ontology category: AI Powered Features
UI display category: AI Features
description: Generative AI tool that reimagines or fills regions of an already-captured photo.
is ai powered: Yes
action: NEW canonical + alias

"Magic Eraser"
brand alias: Magic Eraser
canonical: AI Erase
subcategory: Object Removal
ontology category: AI Powered Features
UI display category: AI Features
description: Removes unwanted objects or people from a captured photo using generative inpainting.
is ai powered: Yes
action: NEW canonical + alias

"Magic Editor"
brand alias: Magic Editor
canonical: Generative Edit
subcategory: Generative Edit
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits Generative Edit description)
is ai powered: Yes
action: ALIAS ONLY (Generative Edit)

"Shadow Eraser"
brand alias: Shadow Eraser
canonical: AI Erase
subcategory: Object Removal
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits AI Erase description)
is ai powered: Yes
action: ALIAS ONLY (AI Erase)

"Object reposition"
brand alias: Object reposition
canonical: Generative Edit
subcategory: Generative Edit
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits Generative Edit description)
is ai powered: Yes
action: ALIAS ONLY (Generative Edit)

"Sketch Image"
brand alias: Sketch Image
canonical: Generative Edit
subcategory: Generative Edit
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits Generative Edit description)
is ai powered: Yes
action: ALIAS ONLY (Generative Edit)

"AI remaster"
brand alias: AI remaster
canonical: AI Photo Enhance
subcategory: Enhancement
ontology category: AI Powered Features
UI display category: AI Features
description: Post-capture machine-learning enhancement that improves detail, color, and clarity of a photo.
is ai powered: Yes
action: NEW canonical + alias

"AI Gallery Search"
brand alias: AI Gallery Search
canonical: Visual Search
subcategory: Subject Recognition
ontology category: AI Powered Features
UI display category: AI Features
description: Identifies objects, text, and scenes in an image using machine-learning recognition.
is ai powered: Yes
action: ALIAS ONLY (id 26)

"AI Audio Erase"
brand alias: AI Audio Erase
canonical: Audio Mix
subcategory: Audio Editing
ontology category: Audio Features
UI display category: Video Features
description: Isolates or removes individual sound sources in recorded video audio.
is ai powered: Yes
action: NEW canonical + alias   (FLAG F: alias to Audio Mix or discard?)

═══════════════════════════════════════════════
# 📱 VIVO X200 PRO (brand_id = 2)
═══════════════════════════════════════════════

## Hardware Features

"ZEISS Optics"
brand alias: ZEISS Optics
canonical: ZEISS Optics
subcategory: Optical Partnership
ontology category: Hardware Features
UI display category: Hardware Features
description: Camera lens system co-engineered with ZEISS, featuring proprietary lens elements and coatings.
is ai powered: No
action: NEW canonical + alias

"ZEISS T* Lens Coating"
brand alias: ZEISS T* Lens Coating
canonical: ZEISS T* Lens Coating
subcategory: Lens Coating
ontology category: Hardware Features
UI display category: Hardware Features
description: Anti-reflective lens coating that reduces flare and ghosting.
is ai powered: No
action: NEW canonical + alias

"Dedicate V3+ chip for videography"
brand alias: Dedicate V3+ chip for videography
canonical: Dedicated Imaging Chip
subcategory: Imaging Coprocessor
ontology category: Hardware Features
UI display category: Hardware Features
description: A dedicated imaging coprocessor that accelerates video capture and processing.
is ai powered: No
action: NEW canonical + alias

## Core Photography Features

"ZEISS Multifocal Portrait"
brand alias: ZEISS Multifocal Portrait
canonical: Portrait Mode
subcategory: Depth Effects
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Portrait Mode description)
is ai powered: No
action: ALIAS ONLY (id 10)

"Portrait"
brand alias: Portrait
canonical: Portrait Mode
subcategory: Depth Effects
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Portrait Mode description)
is ai powered: No
action: ALIAS ONLY (id 10, distinct string)

"Panorama"
brand alias: Panorama
canonical: Panorama Mode
subcategory: Wide Field
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Panorama Mode description)
is ai powered: No
action: ALIAS ONLY (id 2)

"Smart HDR 5"
brand alias: Smart HDR 5
canonical: HDR Photography
subcategory: HDR
ontology category: HDR & Computational
UI display category: Core Photography Features
description: Combines multiple exposures into one frame to expand dynamic range in high-contrast scenes.
is ai powered: No
action: ALIAS ONLY (id 6)

"Deep Fusion"
brand alias: Deep Fusion
canonical: Deep Fusion
subcategory: Multi-Frame Fusion
ontology category: HDR & Computational
UI display category: Core Photography Features
description: In-pipeline computational process that merges multiple exposures pixel-by-pixel for detail and low noise.
is ai powered: No
action: NEW canonical + alias

"High Resolution"
brand alias: High Resolution
canonical: High-Resolution Mode
subcategory: Full-Res Capture
ontology category: High Resolution
UI display category: Core Photography Features
description: Captures at the sensor's full megapixel count instead of the binned default.
is ai powered: No
action: NEW canonical + alias

"Ultra HD Document"
brand alias: Ultra HD Document
canonical: Document Scan
subcategory: Document
ontology category: Document Capture
UI display category: Core Photography Features
description: Detects, crops, and flattens documents into a clean high-resolution scan.
is ai powered: No
action: NEW canonical + alias

"Supermoon"
brand alias: Supermoon
canonical: Supermoon Mode
subcategory: Telephoto Scene
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: Computational telephoto mode optimized for capturing the moon with detail and correct exposure.
is ai powered: Yes
action: NEW canonical + alias

"Astro"
brand alias: Astro
canonical: Astrophotography
subcategory: Low Light
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: Long-exposure mode for capturing stars and night skies.
is ai powered: No
action: NEW canonical + alias

"Night Mode"
brand alias: Night Mode
canonical: Night Photography
subcategory: Low Light
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Night Photography description)
is ai powered: No
action: ALIAS ONLY (id 14)

"Super Macro"   (per your edit: distinct canonical, different lens)
brand alias: Super Macro
canonical: Super Macro Mode
subcategory: Macro
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: Extreme close-up macro mode for very short focusing distances.
is ai powered: No
action: NEW canonical + alias

"Macro Mode"   (per your edit: maps to standard Macro Photography)
brand alias: Macro Mode
canonical: Macro Photography
subcategory: Macro
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Macro Photography description)
is ai powered: No
action: ALIAS ONLY (id 9)

"Tele Macro"   (per your edit: distinct canonical, telephoto lens)
brand alias: Tele Macro
canonical: Optical Macro
subcategory: Macro
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: Macro capture using the telephoto lens for greater working distance from the subject.
is ai powered: No
action: NEW canonical + alias

"Stage"
brand alias: Stage
canonical: Stage Mode
subcategory: Concert/Stage
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: Capture mode optimized for high-contrast concert and stage lighting.
is ai powered: No
action: NEW canonical + alias

## Camera Assistance

"Scene Mode"
brand alias: Scene Mode
canonical: Scene Detection
subcategory: Scene Detection
ontology category: Other Features/Miscellaneous
UI display category: Camera Assistance
description: (inherits Scene Detection description)
is ai powered: Yes
action: ALIAS ONLY (Scene Detection)

"Face Detection"
brand alias: Face Detection
canonical: Face Detection
subcategory: Subject Detection
ontology category: Autofocus System
UI display category: Camera Assistance
description: Detects faces in the frame to prioritize focus and exposure.
is ai powered: Yes
action: NEW canonical + alias

"Touch Focus"
brand alias: Touch Focus
canonical: Touch Focus
subcategory: Focus Control
ontology category: Autofocus System
UI display category: Camera Assistance
description: Sets the focus point where the user taps on the screen.
is ai powered: No
action: NEW canonical + alias

"Continuous Shooting"   (per your edit: same as Burst Mode, shared canonical)
brand alias: Continuous Shooting
canonical: Burst Mode
subcategory: Continuous Capture
ontology category: Multi-Capture
UI display category: Core Photography Features
description: (inherits Burst Mode description)
is ai powered: No
action: ALIAS ONLY (id 5)

"Self-Timer"
brand alias: Self-Timer
canonical: Self-Timer
subcategory: Capture Shortcuts
ontology category: Other Features/Miscellaneous
UI display category: Camera Assistance
description: (inherits Self-Timer description)
is ai powered: No
action: ALIAS ONLY (id 4)

## Imaging Controls & Raw / Pro Features

"White Balance Settings"
brand alias: White Balance Settings
canonical: Manual White Balance
subcategory: Exposure Control
ontology category: Pro Mode/RAW/Manual
UI display category: Imaging Controls & Raw / Pro Features
description: (inherits Manual White Balance description)
is ai powered: No
action: ALIAS ONLY (new)

"ISO Settings"
brand alias: ISO Settings
canonical: Manual ISO
subcategory: Exposure Control
ontology category: Pro Mode/RAW/Manual
UI display category: Imaging Controls & Raw / Pro Features
description: (inherits Manual ISO description)
is ai powered: No
action: ALIAS ONLY (new)

"Exposure Compensation"
brand alias: Exposure Compensation
canonical: Manual Exposure Compensation
subcategory: Exposure Control
ontology category: Pro Mode/RAW/Manual
UI display category: Imaging Controls & Raw / Pro Features
description: (inherits Manual Exposure Compensation description)
is ai powered: No
action: ALIAS ONLY (new)

"Focus & Depth Control"
brand alias: Focus & Depth Control
canonical: Manual Focus
subcategory: Focus Control
ontology category: Pro Mode/RAW/Manual
UI display category: Imaging Controls & Raw / Pro Features
description: Manual control over the focus distance and depth of field at capture.
is ai powered: No
action: NEW canonical + alias

"RAW"
brand alias: RAW
canonical: RAW Capture
subcategory: RAW Formats
ontology category: Pro Mode/RAW/Manual
UI display category: Imaging Controls & Raw / Pro Features
description: (inherits RAW Capture description)
is ai powered: No
action: ALIAS ONLY (id 18)

## Special Effects & Filters

"Photographic Styles"
brand alias: Photographic Styles
canonical: Photographic Styles
subcategory: Tone Profiles
ontology category: Special Effects & Filters
UI display category: Special Effects & Filters
description: Capture-time tone and color profiles applied selectively to the image.
is ai powered: No
action: NEW canonical + alias

"3D LUT Import"
brand alias: 3D LUT Import
canonical: 3D LUT Import
subcategory: Color Grading
ontology category: Special Effects & Filters
UI display category: Special Effects & Filters
description: Imports custom 3D LUT color-grading profiles for capture and preview.
is ai powered: No
action: NEW canonical + alias

## Zoom & Stabilization

"Optical Zoom"   (Vivo 3.7×; canonical shared)
brand alias: Optical Zoom
canonical: Optical Zoom
subcategory: Optical Zoom
ontology category: Zoom Capabilities
UI display category: Zoom & Stabilization
description: (inherits Optical Zoom description)
is ai powered: No
action: ALIAS ONLY (Optical Zoom, new) — FLAG: Vivo cell says "3.7× Optical Zoom"; alias string "Optical Zoom" or keep "3.7× Optical Zoom"?

"Optical Image Stabilization (OIS)"
brand alias: OIS
canonical: OIS
subcategory: Optical
ontology category: Stabilization
UI display category: Zoom & Stabilization
description: Hardware optical image stabilization that compensates for hand-shake using lens or sensor movement.
is ai powered: No
action: ALIAS ONLY (OIS, new)  (OIS kept for all phones per your rule)

"Digital Image Stabilization (EIS)"
brand alias: EIS
canonical: EIS
subcategory: Electronic
ontology category: Stabilization
UI display category: Zoom & Stabilization
description: Electronic image stabilization that crops and warps frames to reduce shake.
is ai powered: No
action: NEW canonical + alias

## Location & Metadata

"Geotagging"
brand alias: Geotagging
canonical: Geotagging
subcategory: Location
ontology category: Metadata & Geotagging
UI display category: Location & Metadata
description: (inherits Geotagging description)
is ai powered: No
action: ALIAS ONLY (new)

## Video Features

"Slow Motion Video"
brand alias: Slow Motion Video
canonical: Slow Motion Video
subcategory: Frame Rate
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: (inherits Slow Motion Video description)
is ai powered: No
action: ALIAS ONLY (new)

"Portrait Video"
brand alias: Portrait Video
canonical: Portrait Video
subcategory: Depth Effects
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: (inherits Portrait Video description)
is ai powered: No
action: ALIAS ONLY (new)

"Cinematic Mode"
brand alias: Cinematic Mode
canonical: Cinematic Mode
subcategory: Cinematic
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: Video mode with shallow depth-of-field and smooth focus transitions for a filmic look.
is ai powered: No
action: NEW canonical + alias

"Timelapse"
brand alias: Timelapse
canonical: Time-Lapse Video
subcategory: Time Manipulation
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: (inherits Time-Lapse Video description)
is ai powered: No
action: ALIAS ONLY (new)

"Dolby Vision HDR Video Recording"
brand alias: Dolby Vision HDR Video Recording
canonical: Dolby Vision Video
subcategory: HDR Video
ontology category: Video Format Features
UI display category: Video Features
description: Records HDR video in the Dolby Vision format with dynamic metadata.
is ai powered: No
action: NEW canonical + alias

"Spatial Capture"
brand alias: Spatial Capture
canonical: Spatial Video
subcategory: Spatial/3D
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: Captures stereoscopic 3D video for immersive spatial playback.
is ai powered: No
action: NEW canonical + alias

"Log Video"   (per your edit: keep Log Video, removed the RAW duplicate)
brand alias: Log Video
canonical: Log Video Recording
subcategory: Video Format
ontology category: Pro Mode/RAW/Manual
UI display category: Video Features
description: (inherits Log Video Recording description)
is ai powered: No
action: ALIAS ONLY (new)

"Low-light videography"   (per your edit: kept this, removed Nightography duplicate)
brand alias: Low-light videography
canonical: Night Mode Video
subcategory: Low Light
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: Low-light video mode that brightens and denoises footage shot in dark scenes.
is ai powered: No
action: NEW canonical + alias

## AI Features

"AI scene detection"
brand alias: AI scene detection
canonical: Scene Detection
subcategory: Scene Detection
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits Scene Detection description)
is ai powered: Yes
action: ALIAS ONLY (Scene Detection)

"AI Object Eraser"
brand alias: AI Object Eraser
canonical: AI Erase
subcategory: Object Removal
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits AI Erase description)
is ai powered: Yes
action: ALIAS ONLY (AI Erase)

"AI Photo enhancement"
brand alias: AI Photo enhancement
canonical: AI Photo Enhance
subcategory: Enhancement
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits AI Photo Enhance description)
is ai powered: Yes
action: ALIAS ONLY (AI Photo Enhance)

"AI Erase"   (moved to AI features per your edit)
brand alias: AI Erase
canonical: AI Erase
subcategory: Object Removal
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits AI Erase description)
is ai powered: Yes
action: ALIAS ONLY (AI Erase, distinct string)

"AI Photo Enhance"   (moved to AI features per your edit)
brand alias: AI Photo Enhance
canonical: AI Photo Enhance
subcategory: Enhancement
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits AI Photo Enhance description)
is ai powered: Yes
action: ALIAS ONLY (AI Photo Enhance, distinct string)

"Live cutout"
brand alias: Live cutout
canonical: Background Removal
subcategory: Object Removal
ontology category: AI Powered Features
UI display category: AI Features
description: Separates the subject from the background as a cut-out layer or sticker.
is ai powered: Yes
action: NEW canonical + alias

"AI Photo search and organization"
brand alias: AI Photo search and organization
canonical: Visual Search
subcategory: Subject Recognition
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits Visual Search description)
is ai powered: Yes
action: ALIAS ONLY (id 26)

═══════════════════════════════════════════════
# 📱 APPLE iPHONE 17 PRO MAX (brand_id = 3)
═══════════════════════════════════════════════

## Hardware Features

"Sapphire Crystal Lens Cover"
brand alias: Sapphire Crystal Lens Cover
canonical: Sapphire Crystal Lens Cover
subcategory: Lens Cover
ontology category: Hardware Features
UI display category: Hardware Features
description: Scratch-resistant sapphire crystal cover protecting the camera lenses.
is ai powered: No
action: NEW canonical + alias

"Photonic Engine"   (per your edit: keep as hardware + AI feature)
brand alias: Photonic Engine
canonical: Photonic Engine
subcategory: Imaging Coprocessor
ontology category: Hardware Features
UI display category: Hardware Features
description: Apple's computational imaging pipeline that improves detail and low-light quality early in processing.
is ai powered: Yes
action: NEW canonical + alias
NOTE: master ref §15 normally routes ISP engines out; you explicitly kept this as a hardware+AI feature. FLAG: ontology Hardware Features with is_ai=Yes (allowed), confirm.

## Core Photography Features

"Deep Fusion"
brand alias: Deep Fusion
canonical: Deep Fusion
subcategory: Multi-Frame Fusion
ontology category: HDR & Computational
UI display category: Core Photography Features
description: (inherits Deep Fusion description)
is ai powered: No
action: ALIAS ONLY (Deep Fusion, new)

"Dual Capture"
brand alias: Dual Capture
canonical: Dual Capture
subcategory: Multi-Camera Capture
ontology category: Multi-Capture
UI display category: Core Photography Features
description: (inherits Dual Capture description)
is ai powered: No
action: ALIAS ONLY (id 13)

"Smart HDR 5"
brand alias: Smart HDR 5
canonical: HDR Photography
subcategory: HDR
ontology category: HDR & Computational
UI display category: Core Photography Features
description: (inherits HDR Photography description)
is ai powered: No
action: ALIAS ONLY (id 6)

"Night Mode"
brand alias: Night Mode
canonical: Night Photography
subcategory: Low Light
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Night Photography description)
is ai powered: No
action: ALIAS ONLY (id 14)

"Panorama"   (removed "up to 63MP" per your edit)
brand alias: Panorama
canonical: Panorama Mode
subcategory: Wide Field
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Panorama Mode description)
is ai powered: No
action: ALIAS ONLY (id 2)

"Spatial Photos"
brand alias: Spatial Photos
canonical: Spatial Photo
subcategory: Spatial/3D
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: Captures stereoscopic 3D still images for immersive spatial viewing.
is ai powered: No
action: NEW canonical + alias

"48MP Macro Photography"   (per your edit: canonical = Highres Macro)
brand alias: 48MP Macro Photography
canonical: Highres Macro
subcategory: Macro
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: High-resolution macro capture that records close-up subjects at full sensor detail.
is ai powered: No
action: NEW canonical + alias

"Wide Color Capture"   (removed "(Photos & Live Photos)" per your edit — keep only Wide color capture)
brand alias: Wide Color Capture
canonical: Wide Color Capture
subcategory: Color
ontology category: HDR & Computational
UI display category: Core Photography Features
description: Captures a wide (P3) color gamut for richer, more accurate colors.
is ai powered: No
action: NEW canonical + alias

"Lens Correction (Fusion Ultra Wide)"   (kept as-is per your edit)
brand alias: Lens Correction (Fusion Ultra Wide)
canonical: Lens Correction
subcategory: Geometric Correction
ontology category: HDR & Computational
UI display category: Core Photography Features
description: Automatically corrects geometric distortion at the edges of the ultra-wide frame.
is ai powered: No
action: NEW canonical + alias

"Advanced Red-Eye Correction"
brand alias: Advanced Red-Eye Correction
canonical: Red-Eye Correction
subcategory: Auto Correction
ontology category: HDR & Computational
UI display category: Core Photography Features
description: Automatically detects and corrects flash-induced red-eye in photos.
is ai powered: No
action: NEW canonical + alias

"Burst Mode"
brand alias: Burst Mode
canonical: Burst Mode
subcategory: Continuous Capture
ontology category: Multi-Capture
UI display category: Core Photography Features
description: (inherits Burst Mode description)
is ai powered: No
action: ALIAS ONLY (id 5)

## Camera Assistance

"Centre Stage for Photos"
brand alias: Centre Stage for Photos
canonical: Center Stage
subcategory: Auto Framing
ontology category: AI Powered Features
UI display category: Camera Assistance
description: Automatically keeps subjects centered in frame, adjusting the crop as people move.
is ai powered: Yes
action: NEW canonical + alias

"Centre Stage for Video Calls"
brand alias: Centre Stage for Video Calls
canonical: Center Stage
subcategory: Auto Framing
ontology category: AI Powered Features
UI display category: Camera Assistance
description: (inherits Center Stage description)
is ai powered: Yes
action: ALIAS ONLY (Center Stage, distinct string)

"Tap to Zoom and Rotate"   (per your edit: keep as camera gesture)
brand alias: Tap to Zoom and Rotate
canonical: Tap to Zoom and Rotate
subcategory: Touch Gestures
ontology category: Camera Gestures
UI display category: Camera Assistance
description: Touch gestures to zoom and rotate the frame during capture or preview.
is ai powered: No
action: NEW canonical + alias

"Continuous Autofocus Video"   (per your edit: AF feature, kept)
brand alias: Continuous Autofocus Video
canonical: Continuous Autofocus
subcategory: Continuous Focus
ontology category: Autofocus System
UI display category: Camera Assistance
description: (inherits Continuous Autofocus description)
is ai powered: No
action: ALIAS ONLY (Continuous Autofocus, distinct string)

## Imaging Controls & Raw / Pro Features

"ProRAW"
brand alias: ProRAW
canonical: RAW Capture
subcategory: RAW Formats
ontology category: Pro Mode/RAW/Manual
UI display category: Imaging Controls & Raw / Pro Features
description: (inherits RAW Capture description)
is ai powered: No
action: ALIAS ONLY (id 18)

## Special Effects & Filters

"Portrait Lighting (6 Effects)"   (kept as-is per your edit)
brand alias: Portrait Lighting (6 Effects)
canonical: Portrait Lighting
subcategory: Studio Lighting
ontology category: Special Effects & Filters
UI display category: Special Effects & Filters
description: Studio-style lighting effects applied to portrait subjects using depth segmentation.
is ai powered: Yes
action: NEW canonical + alias

"Latest-Generation Photographic Styles"
brand alias: Latest-Generation Photographic Styles
canonical: Photographic Styles
subcategory: Tone Profiles
ontology category: Special Effects & Filters
UI display category: Special Effects & Filters
description: (inherits Photographic Styles description)
is ai powered: No
action: ALIAS ONLY (Photographic Styles)

"Animoji & Memoji"   (kept together per your edit)
brand alias: Animoji & Memoji
canonical: Selfie Animation
subcategory: Selfie Effects
ontology category: Special Effects & Filters
UI display category: Special Effects & Filters
description: (inherits Selfie Animation description)
is ai powered: No
action: ALIAS ONLY (id 24)

## Zoom & Stabilization

"Digital Zoom up to 15×"
brand alias: Digital Zoom up to 15×
canonical: Digital Zoom
subcategory: Digital Zoom
ontology category: Zoom Capabilities
UI display category: Zoom & Stabilization
description: (inherits Digital Zoom description)
is ai powered: No
action: ALIAS ONLY (id 16)

"Ultra-stabilised video"   (removed "(front)" per your edit; same as Super Steady concept)
brand alias: Ultra-stabilised video
canonical: Video Stabilization
subcategory: Stabilization
ontology category: Stabilization
UI display category: Zoom & Stabilization
description: (inherits Video Stabilization description)
is ai powered: No
action: ALIAS ONLY (id 34)

"Auto Image Stabilisation"   (FLAG H: alias to OIS, per your OIS-for-all rule)
brand alias: Auto Image Stabilisation
canonical: OIS
subcategory: Optical
ontology category: Stabilization
UI display category: Zoom & Stabilization
description: (inherits OIS description)
is ai powered: No
action: ALIAS ONLY (OIS, new)

## Location & Metadata

"Geotagging"
brand alias: Geotagging
canonical: Geotagging
subcategory: Location
ontology category: Metadata & Geotagging
UI display category: Location & Metadata
description: (inherits Geotagging description)
is ai powered: No
action: ALIAS ONLY (new)

## Video Features

"Audio Zoom"
brand alias: Audio Zoom
canonical: Audio Zoom
subcategory: Directional Audio
ontology category: Audio Features
UI display category: Video Features
description: Focuses audio capture toward the zoomed subject so sound direction matches the framing.
is ai powered: No
action: NEW canonical + alias

"Spatial Video up to 1080p"
brand alias: Spatial Video up to 1080p
canonical: Spatial Video
subcategory: Spatial/3D
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: (inherits Spatial Video description)
is ai powered: No
action: ALIAS ONLY (Spatial Video, new)

"Action Mode up to 2.8K"
brand alias: Action Mode up to 2.8K
canonical: Action Mode Video
subcategory: Action Stabilization
ontology category: Stabilization
UI display category: Video Features
description: Video mode that pushes electronic stabilization to its maximum for smooth handheld action footage.
is ai powered: No
action: NEW canonical + alias

"Cinematic Mode up to 4K"
brand alias: Cinematic Mode up to 4K
canonical: Cinematic Mode
subcategory: Cinematic
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: (inherits Cinematic Mode description)
is ai powered: No
action: ALIAS ONLY (Cinematic Mode, new)

"ProRes Video Recording"   (per your edit: keep only this, removed the bracketed detail)
brand alias: ProRes Video Recording
canonical: ProRes Video
subcategory: Pro Codecs
ontology category: Video Format Features
UI display category: Video Features
description: Records video using Apple's high-bitrate ProRes codec for professional workflows.
is ai powered: No
action: NEW canonical + alias

"Academy Color Encoding System (ACES)"   (kept, ACES is an abbreviation, per your edit)
brand alias: Academy Color Encoding System (ACES)
canonical: ACES Color Encoding
subcategory: Color Pipeline
ontology category: Video Format Features
UI display category: Video Features
description: Supports the ACES color-management standard for consistent cinema color workflows.
is ai powered: No
action: NEW canonical + alias

"Apple Log 2"
brand alias: Apple Log 2
canonical: Log Video Recording
subcategory: Video Format
ontology category: Pro Mode/RAW/Manual
UI display category: Video Features
description: (inherits Log Video Recording description)
is ai powered: No
action: ALIAS ONLY (Log Video Recording, new)

"Macro Video Recording"   (per your edit: keep only this)
brand alias: Macro Video Recording
canonical: Macro Video
subcategory: Close-up
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: Records video at very close focusing distances for macro subjects.
is ai powered: No
action: NEW canonical + alias

"Take 8MP Still Photos While Recording 4K Video"   (per your edit: video capture)
brand alias: Take 8MP Still Photos While Recording 4K Video
canonical: Video Snapshot
subcategory: Video Capture
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: (inherits Video Snapshot description)
is ai powered: No
action: ALIAS ONLY (id 21)

"Cinematic Video Stabilisation (4K, 1080p, 720p)"   (kept resolutions; converted slashes→commas per your standard)
brand alias: Cinematic Video Stabilisation (4K, 1080p, 720p)
canonical: Video Stabilization
subcategory: Stabilization
ontology category: Stabilization
UI display category: Video Features
description: (inherits Video Stabilization description)
is ai powered: No
action: ALIAS ONLY (id 34, distinct string)

"Spatial Audio"   (per your edit: keep only Spatial Audio)
brand alias: Spatial Audio
canonical: Spatial Audio Recording
subcategory: Spatial Audio
ontology category: Audio Features
UI display category: Video Features
description: Records immersive spatial audio aligned to the video scene.
is ai powered: No
action: NEW canonical + alias

"Audio Mix"
brand alias: Audio Mix
canonical: Audio Mix
subcategory: Audio Editing
ontology category: Audio Features
UI display category: Video Features
description: Studio audio modes that isolate voice or adjust the balance of captured sound.
is ai powered: Yes
action: NEW canonical + alias  (or ALIAS ONLY if Samsung's AI Audio Erase created it first)

## AI Features

"AI Clean up"
brand alias: AI Clean up
canonical: AI Erase
subcategory: Object Removal
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits AI Erase description)
is ai powered: Yes
action: ALIAS ONLY (AI Erase)

"AI Photo search"
brand alias: AI Photo search
canonical: Visual Search
subcategory: Subject Recognition
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits Visual Search description)
is ai powered: Yes
action: ALIAS ONLY (id 26)

"AI Memory movie"   (per your edit: post-capture, move to AI features)
brand alias: AI Memory movie
canonical: AI Memory Movie
subcategory: Auto Compilation
ontology category: AI Powered Features
UI display category: AI Features
description: Automatically compiles captured photos and videos into a themed highlight movie.
is ai powered: Yes
action: NEW canonical + alias

═══════════════════════════════════════════════
# 📱 MOTOROLA RAZR 60 ULTRA (brand_id = 4)
═══════════════════════════════════════════════

> Motorola already has 35 aliases (Edge 50 Fusion). Same brand string → SKIP (alias already exists; only a junction is needed later).

## Core Photography Features

"Action Shot"
brand alias: Action Shot
canonical: Action Shot
subcategory: Motion Capture
ontology category: Multi-Capture
UI display category: Core Photography Features
description: Burst-style mode that freezes fast-moving subjects with reduced motion blur.
is ai powered: No
action: NEW canonical + alias

"Long Exposure"
brand alias: Long Exposure
canonical: Long Exposure
subcategory: Low Light
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Long Exposure description)
is ai powered: No
action: SKIP (Motorola alias id 22 exists)

"Ultra HDR"
brand alias: Ultra HDR
canonical: HDR Photography
subcategory: HDR
ontology category: HDR & Computational
UI display category: Core Photography Features
description: (inherits HDR Photography description)
is ai powered: No
action: ALIAS ONLY (id 6, distinct string)

"Auto Night Vision"
brand alias: Auto Night Vision
canonical: Night Photography
subcategory: Low Light
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Night Photography description)
is ai powered: No
action: ALIAS ONLY (id 14, distinct string)

"Scan (Powered By Adobe Scan)"   (kept as-is per your edit)
brand alias: Scan (Powered By Adobe Scan)
canonical: Document Scan
subcategory: Document
ontology category: Document Capture
UI display category: Core Photography Features
description: (inherits Document Scan description)
is ai powered: No
action: ALIAS ONLY (Document Scan, new)

"Photo Booth"   (per your edit: simple camera feature, NOT AI)
brand alias: Photo Booth
canonical: Photo Booth
subcategory: Multi-Shot
ontology category: Multi-Capture
UI display category: Core Photography Features
description: Captures a sequence of photos automatically at short timed intervals.
is ai powered: No
action: NEW canonical + alias

"Portrait Mode"
brand alias: Portrait Mode
canonical: Portrait Mode
subcategory: Depth Effects
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Portrait Mode description)
is ai powered: No
action: SKIP (Motorola alias 'Portrait' id 10 exists)

"Night Vision"
brand alias: Night Vision
canonical: Night Photography
subcategory: Low Light
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Night Photography description)
is ai powered: No
action: SKIP (Motorola alias id 14 exists)

"Macro"
brand alias: Macro
canonical: Macro Photography
subcategory: Macro
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Macro Photography description)
is ai powered: No
action: SKIP (Motorola alias 'Macro Vision' id 9 exists)

"HDR"
brand alias: HDR
canonical: HDR Photography
subcategory: HDR
ontology category: HDR & Computational
UI display category: Core Photography Features
description: (inherits HDR Photography description)
is ai powered: No
action: SKIP (Motorola alias id 6 exists)

"Panorama"
brand alias: Panorama
canonical: Panorama Mode
subcategory: Wide Field
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Panorama Mode description)
is ai powered: No
action: SKIP (Motorola alias id 2 exists)

"Tilt-Shift"
brand alias: Tilt-Shift
canonical: Tilt-Shift mode
subcategory: Miniature Effect
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Tilt-Shift mode description)
is ai powered: No
action: SKIP (Motorola alias id 35 exists)

## Camera Assistance

"Auto Smile Capture"
brand alias: Auto Smile Capture
canonical: Auto Smile Capture
subcategory: Smart Triggers
ontology category: Camera Gestures
UI display category: Camera Assistance
description: (inherits Auto Smile Capture description)
is ai powered: Yes
action: SKIP (Motorola alias id 30 exists)

"Gesture Selfie"
brand alias: Gesture Selfie
canonical: Gesture Selfie
subcategory: Gesture Trigger
ontology category: Camera Gestures
UI display category: Camera Assistance
description: Triggers a selfie when the camera detects a hand gesture.
is ai powered: Yes
action: NEW canonical + alias

"External Display Preview"
brand alias: External Display Preview
canonical: External Display Preview
subcategory: Framing Aids
ontology category: Other Features/Miscellaneous
UI display category: Camera Assistance
description: Uses the cover or external display as a live preview so subjects can frame themselves.
is ai powered: No
action: NEW canonical + alias

"Instant Review"
brand alias: Instant Review
canonical: Instant Review
subcategory: Review
ontology category: Other Features/Miscellaneous
UI display category: Camera Assistance
description: Shows a quick preview of the shot immediately after capture.
is ai powered: No
action: NEW canonical + alias

"Auto Focus Tracking"   (object tracking AF — the AF feature you kept)
brand alias: Auto Focus Tracking
canonical: Object Tracking AF
subcategory: Subject Tracking
ontology category: Autofocus System
UI display category: Camera Assistance
description: (inherits Object Tracking AF description)
is ai powered: No
action: ALIAS ONLY (Object Tracking AF, new)

## Special Effects & Filters

"Signature Style"
brand alias: Signature Style
canonical: Photographic Styles
subcategory: Tone Profiles
ontology category: Special Effects & Filters
UI display category: Special Effects & Filters
description: (inherits Photographic Styles description)
is ai powered: No
action: ALIAS ONLY (Photographic Styles)

"Live Filters"
brand alias: Live Filters
canonical: Live Filter
subcategory: Creative Filters
ontology category: Special Effects & Filters
UI display category: Special Effects & Filters
description: (inherits Live Filter description)
is ai powered: No
action: SKIP (Motorola alias 'Live Filter' id 11 exists)

"Camera Cartoon"
brand alias: Camera Cartoon
canonical: Camera Cartoon
subcategory: Artistic Effects
ontology category: Special Effects & Filters
UI display category: Special Effects & Filters
description: Real-time effect that renders the camera feed in a cartoon/stylized look.
is ai powered: Yes
action: NEW canonical + alias

"Face Retouch"
brand alias: Face Retouch
canonical: Face Beauty
subcategory: Beautification
ontology category: Special Effects & Filters
UI display category: Special Effects & Filters
description: (inherits Face Beauty description)
is ai powered: Yes
action: ALIAS ONLY (id 29)

## Imaging Controls & Raw / Pro Features

"Pro Mode"   (kept per your edit)
brand alias: Pro Mode
canonical: Pro Mode
subcategory: Manual Controls
ontology category: Pro Mode/RAW/Manual
UI display category: Imaging Controls & Raw / Pro Features
description: (inherits Pro Mode description)
is ai powered: No
action: SKIP (Motorola alias id 17 exists)

"White Balance Settings"
brand alias: White Balance Settings
canonical: Manual White Balance
subcategory: Exposure Control
ontology category: Pro Mode/RAW/Manual
UI display category: Imaging Controls & Raw / Pro Features
description: (inherits Manual White Balance description)
is ai powered: No
action: ALIAS ONLY (new)

"ISO Settings"
brand alias: ISO Settings
canonical: Manual ISO
subcategory: Exposure Control
ontology category: Pro Mode/RAW/Manual
UI display category: Imaging Controls & Raw / Pro Features
description: (inherits Manual ISO description)
is ai powered: No
action: ALIAS ONLY (new)

"Exposure Compensation"
brand alias: Exposure Compensation
canonical: Manual Exposure Compensation
subcategory: Exposure Control
ontology category: Pro Mode/RAW/Manual
UI display category: Imaging Controls & Raw / Pro Features
description: (inherits Manual Exposure Compensation description)
is ai powered: No
action: ALIAS ONLY (new)

"Shutter speed control"
brand alias: Shutter speed control
canonical: Manual Shutter Speed
subcategory: Exposure Control
ontology category: Pro Mode/RAW/Manual
UI display category: Imaging Controls & Raw / Pro Features
description: Manual control over the shutter/exposure time at capture.
is ai powered: No
action: NEW canonical + alias

## Zoom & Stabilization

"Optical Zoom"
brand alias: Optical Zoom
canonical: Optical Zoom
subcategory: Optical Zoom
ontology category: Zoom Capabilities
UI display category: Zoom & Stabilization
description: (inherits Optical Zoom description)
is ai powered: No
action: ALIAS ONLY (Optical Zoom, new)

"Super Zoom"
brand alias: Super Zoom
canonical: Digital Zoom
subcategory: Digital Zoom
ontology category: Zoom Capabilities
UI display category: Zoom & Stabilization
description: (inherits Digital Zoom description)
is ai powered: No
action: ALIAS ONLY (id 16, distinct string)

"Super Resolution Zoom"
brand alias: Super Resolution Zoom
canonical: Super Resolution Zoom
subcategory: Hybrid Zoom
ontology category: Zoom Capabilities
UI display category: Zoom & Stabilization
description: Computational zoom that reconstructs detail beyond the optical range using ML upscaling.
is ai powered: Yes
action: NEW canonical + alias

"Optical Image Stabilization (OIS)"
brand alias: OIS
canonical: OIS
subcategory: Optical
ontology category: Stabilization
UI display category: Zoom & Stabilization
description: (inherits OIS description)
is ai powered: No
action: ALIAS ONLY (OIS, new)

"Video Stabilization"
brand alias: Video Stabilization
canonical: Video Stabilization
subcategory: Stabilization
ontology category: Stabilization
UI display category: Zoom & Stabilization
description: (inherits Video Stabilization description)
is ai powered: No
action: SKIP (Motorola alias id 34 exists)

"Advanced Stabilization"
brand alias: Advanced Stabilization
canonical: Video Stabilization
subcategory: Stabilization
ontology category: Stabilization
UI display category: Zoom & Stabilization
description: (inherits Video Stabilization description)
is ai powered: No
action: ALIAS ONLY (id 34, distinct string)

## Location & Metadata

"Geotagging"
brand alias: Geotagging
canonical: Geotagging
subcategory: Location
ontology category: Metadata & Geotagging
UI display category: Location & Metadata
description: (inherits Geotagging description)
is ai powered: No
action: ALIAS ONLY (new)

"QR / Barcode Scanner"   (kept as-is per your edit)
brand alias: QR / Barcode Scanner
canonical: Barcode Scanner
subcategory: Code Scanning
ontology category: Metadata & Geotagging
UI display category: Location & Metadata
description: (inherits Barcode Scanner description)
is ai powered: No
action: ALIAS ONLY (id 27, distinct string)

## Video Features

"Dolby Vision"
brand alias: Dolby Vision
canonical: Dolby Vision Video
subcategory: HDR Video
ontology category: Video Format Features
UI display category: Video Features
description: (inherits Dolby Vision Video description)
is ai powered: No
action: ALIAS ONLY (Dolby Vision Video, new)

"Dual Capture"
brand alias: Dual Capture
canonical: Dual Capture
subcategory: Multi-Camera Capture
ontology category: Multi-Capture
UI display category: Video Features
description: (inherits Dual Capture description)
is ai powered: No
action: SKIP (Motorola alias id 13 exists)

"Horizon Lock"
brand alias: Horizon Lock
canonical: Horizon Lock
subcategory: Stabilization
ontology category: Stabilization
UI display category: Zoom & Stabilization
description: (inherits Horizon Lock description)
is ai powered: No
action: SKIP (Motorola alias id 7 exists)

"Hyperlapse Stabilization"
brand alias: Hyperlapse Stabilization
canonical: Hyperlapse Video
subcategory: Time Manipulation
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: (inherits Hyperlapse Video description)
is ai powered: No
action: ALIAS ONLY (Hyperlapse Video, new)

"Slow-Motion"
brand alias: Slow-Motion
canonical: Slow Motion Video
subcategory: Frame Rate
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: (inherits Slow Motion Video description)
is ai powered: No
action: ALIAS ONLY (Slow Motion Video, new)

"Timelapse"
brand alias: Timelapse
canonical: Time-Lapse Video
subcategory: Time Manipulation
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: (inherits Time-Lapse Video description)
is ai powered: No
action: ALIAS ONLY (Time-Lapse Video, new)

"Video HDR"
brand alias: Video HDR
canonical: HDR Video
subcategory: HDR Video
ontology category: Video Format Features
UI display category: Video Features
description: Records video with expanded dynamic range in high-contrast scenes.
is ai powered: No
action: NEW canonical + alias

"Audio Zoom"
brand alias: Audio Zoom
canonical: Audio Zoom
subcategory: Directional Audio
ontology category: Audio Features
UI display category: Video Features
description: (inherits Audio Zoom description)
is ai powered: No
action: ALIAS ONLY (Audio Zoom, new)

## AI Features

"AI Night Vision"
brand alias: AI Night Vision
canonical: Night Photography
subcategory: Low Light
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits Night Photography description)
is ai powered: Yes
action: SKIP (Motorola alias 'Night Vision' id 14 exists)  — FLAG: add distinct AI alias?

"AI scene optimization"
brand alias: AI scene optimization
canonical: Scene Detection
subcategory: Scene Detection
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits Scene Detection description)
is ai powered: Yes
action: ALIAS ONLY (Scene Detection)

"Auto Enhance"   (per your edit: it IS a camera feature — automatic, at/just-after capture; AI Image processing == this, removed the duplicate)
brand alias: Auto Enhance
canonical: AI Photo Enhance
subcategory: Enhancement
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits AI Photo Enhance description)
is ai powered: Yes
action: ALIAS ONLY (AI Photo Enhance)
NOTE: you said "Auto enhance is a camera feature." It maps to AI Photo Enhance (AI Features group). If you want it in a capture-time group instead, tell me. AI Image processing removed as a duplicate of Auto Enhance.

"Reimagine"
brand alias: Reimagine
canonical: Generative Edit
subcategory: Generative Edit
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits Generative Edit description)
is ai powered: Yes
action: ALIAS ONLY (Generative Edit)

"Auto Frame"
brand alias: Auto Frame
canonical: Auto Frame
subcategory: Auto Framing
ontology category: AI Powered Features
UI display category: Camera Assistance
description: Real-time automatic framing that keeps the subject centered during video.
is ai powered: Yes
action: NEW canonical + alias

"Magic Eraser"
brand alias: Magic Eraser
canonical: AI Erase
subcategory: Object Removal
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits AI Erase description)
is ai powered: Yes
action: ALIAS ONLY (AI Erase)

"Magic Editor"
brand alias: Magic Editor
canonical: Generative Edit
subcategory: Generative Edit
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits Generative Edit description)
is ai powered: Yes
action: ALIAS ONLY (Generative Edit)

"Photo Unblur"
brand alias: Photo Unblur
canonical: Photo Unblur
subcategory: Restoration
ontology category: HDR & Computational
UI display category: AI Features
description: AI-powered post-capture tool that uses a neural network to sharpen blurred or out-of-focus photos.
is ai powered: Yes
action: NEW canonical + alias

"Portrait Blur"
brand alias: Portrait Blur
canonical: Portrait Mode
subcategory: Depth Effects
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits Portrait Mode description)
is ai powered: Yes
action: ALIAS ONLY (id 10, distinct string)

"Portrait Light"
brand alias: Portrait Light
canonical: Portrait Lighting
subcategory: Studio Lighting
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits Portrait Lighting description)
is ai powered: Yes
action: ALIAS ONLY (Portrait Lighting, new)

"Sky Styles"
brand alias: Sky Styles
canonical: Sky Replacement
subcategory: Generative Edit
ontology category: AI Powered Features
UI display category: AI Features
description: Replaces or restyles the sky in a captured photo using AI.
is ai powered: Yes
action: NEW canonical + alias

═══════════════════════════════════════════════
# 📱 GOOGLE PIXEL 10 PRO XL (brand_id = 5)
═══════════════════════════════════════════════

## Core Photography Features

"High-Res Photos (up to 50MP)"   (kept as-is per your edit)
brand alias: High-Res Photos (up to 50MP)
canonical: High-Resolution Mode
subcategory: Full-Res Capture
ontology category: High Resolution
UI display category: Core Photography Features
description: (inherits High-Resolution Mode description)
is ai powered: No
action: ALIAS ONLY (High-Resolution Mode, new)

"High-Res Portrait Mode (50MP)"   (kept as-is per your edit)
brand alias: High-Res Portrait Mode (50MP)
canonical: Portrait Mode
subcategory: Depth Effects
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Portrait Mode description)
is ai powered: No
action: ALIAS ONLY (id 10)

"Night Sight"
brand alias: Night Sight
canonical: Night Photography
subcategory: Low Light
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Night Photography description)
is ai powered: No
action: ALIAS ONLY (id 14)

"Astrophotography"
brand alias: Astrophotography
canonical: Astrophotography
subcategory: Low Light
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Astrophotography description)
is ai powered: No
action: ALIAS ONLY (Astrophotography, new)

"Long Exposure"
brand alias: Long Exposure
canonical: Long Exposure
subcategory: Low Light
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Long Exposure description)
is ai powered: No
action: ALIAS ONLY (id 22)

"Action Pan"
brand alias: Action Pan
canonical: Action Pan
subcategory: Motion Effects
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: Blurs the background behind a moving subject to convey a sense of motion.
is ai powered: No
action: NEW canonical + alias

"Macro Focus"
brand alias: Macro Focus
canonical: Macro Photography
subcategory: Macro
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Macro Photography description)
is ai powered: No
action: ALIAS ONLY (id 9)

"Panorama"
brand alias: Panorama
canonical: Panorama Mode
subcategory: Wide Field
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Panorama Mode description)
is ai powered: No
action: ALIAS ONLY (id 2)

"Real Tone"
brand alias: Real Tone
canonical: Real Tone
subcategory: Color
ontology category: HDR & Computational
UI display category: Core Photography Features
description: Tuning that renders a wide range of skin tones accurately and naturally.
is ai powered: No
action: NEW canonical + alias

## Special Effects & Filters

"Portrait Light"
brand alias: Portrait Light
canonical: Portrait Lighting
subcategory: Studio Lighting
ontology category: Special Effects & Filters
UI display category: Special Effects & Filters
description: (inherits Portrait Lighting description)
is ai powered: Yes
action: ALIAS ONLY (Portrait Lighting, new)

"Portrait Blur"
brand alias: Portrait Blur
canonical: Portrait Mode
subcategory: Depth Effects
ontology category: Shooting Modes (Photography)
UI display category: Core Photography Features
description: (inherits Portrait Mode description)
is ai powered: No
action: ALIAS ONLY (id 10, distinct string)

## Camera Assistance

"Auto Best Take"
brand alias: Auto Best Take
canonical: Auto Best Take
subcategory: Real-Time Guidance
ontology category: AI Powered Features
UI display category: Camera Assistance
description: Real-time indicator that helps capture a frame where everyone looks their best.
is ai powered: Yes
action: NEW canonical + alias

"Frequent Faces"
brand alias: Frequent Faces
canonical: Frequent Faces
subcategory: Subject Recognition
ontology category: AI Powered Features
UI display category: Camera Assistance
description: Learns frequently photographed faces to prioritize focus and exposure on them.
is ai powered: Yes
action: NEW canonical + alias

"Camera Coach"
brand alias: Camera Coach
canonical: Camera Coach
subcategory: Real-Time Guidance
ontology category: AI Powered Features
UI display category: Camera Assistance
description: Real-time AI guidance that suggests framing and composition while shooting.
is ai powered: Yes
action: NEW canonical + alias

## Zoom & Stabilization

"Pro-Res Zoom up to 100×"
brand alias: Pro-Res Zoom up to 100×
canonical: Super Resolution Zoom
subcategory: Hybrid Zoom
ontology category: Zoom Capabilities
UI display category: Zoom & Stabilization
description: (inherits Super Resolution Zoom description)
is ai powered: Yes
action: ALIAS ONLY (Super Resolution Zoom, new)

"Optical Image Stabilisation"   (removed "(shared with video)" per your edit)
brand alias: Optical Image Stabilisation
canonical: OIS
subcategory: Optical
ontology category: Stabilization
UI display category: Zoom & Stabilization
description: (inherits OIS description)
is ai powered: No
action: ALIAS ONLY (OIS, new)

"Fused Video Stabilisation"
brand alias: Fused Video Stabilisation
canonical: Video Stabilization
subcategory: Stabilization
ontology category: Stabilization
UI display category: Zoom & Stabilization
description: (inherits Video Stabilization description)
is ai powered: No
action: ALIAS ONLY (id 34)

"Cinematic Pan Video Stabilisation (4K, 1080p)"   (kept resolutions per your edit)
brand alias: Cinematic Pan Video Stabilisation (4K, 1080p)
canonical: Video Stabilization
subcategory: Stabilization
ontology category: Stabilization
UI display category: Zoom & Stabilization
description: (inherits Video Stabilization description)
is ai powered: No
action: ALIAS ONLY (id 34, distinct string)

"Locked Video Stabilisation (4K, 1080p)"   (kept resolutions per your edit)
brand alias: Locked Video Stabilisation (4K, 1080p)
canonical: Video Stabilization
subcategory: Stabilization
ontology category: Stabilization
UI display category: Zoom & Stabilization
description: (inherits Video Stabilization description)
is ai powered: No
action: ALIAS ONLY (id 34, distinct string)

"Active Video Stabilisation (1080p)"   (kept resolution per your edit)
brand alias: Active Video Stabilisation (1080p)
canonical: Video Stabilization
subcategory: Stabilization
ontology category: Stabilization
UI display category: Zoom & Stabilization
description: (inherits Video Stabilization description)
is ai powered: No
action: ALIAS ONLY (id 34, distinct string)

## Location & Metadata

"Geotagging"
brand alias: Geotagging
canonical: Geotagging
subcategory: Location
ontology category: Metadata & Geotagging
UI display category: Location & Metadata
description: (inherits Geotagging description)
is ai powered: No
action: ALIAS ONLY (new)

"QR / Barcode Scanner"   (kept as-is per your edit)
brand alias: QR / Barcode Scanner
canonical: Barcode Scanner
subcategory: Code Scanning
ontology category: Metadata & Geotagging
UI display category: Location & Metadata
description: (inherits Barcode Scanner description)
is ai powered: No
action: ALIAS ONLY (id 27, distinct string)

## Video Features

"Night Sight Video"
brand alias: Night Sight Video
canonical: Night Mode Video
subcategory: Low Light
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: (inherits Night Mode Video description)
is ai powered: No
action: ALIAS ONLY (Night Mode Video, new)

"10-bit HDR Video"
brand alias: 10-bit HDR Video
canonical: HDR Video
subcategory: HDR Video
ontology category: Video Format Features
UI display category: Video Features
description: (inherits HDR Video description)
is ai powered: No
action: ALIAS ONLY (HDR Video, new)

"Cinematic Blur"
brand alias: Cinematic Blur
canonical: Cinematic Mode
subcategory: Cinematic
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: (inherits Cinematic Mode description)
is ai powered: No
action: ALIAS ONLY (Cinematic Mode, new)

"Cinematic Pan"
brand alias: Cinematic Pan
canonical: Cinematic Pan
subcategory: Cinematic
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: A smooth, slow panning video effect for cinematic shots.
is ai powered: No
action: NEW canonical + alias

"Slo-mo"   (removed fps per your edit)
brand alias: Slo-mo
canonical: Slow Motion Video
subcategory: Frame Rate
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: (inherits Slow Motion Video description)
is ai powered: No
action: ALIAS ONLY (Slow Motion Video, new)

"4K Timelapse with Stabilisation"
brand alias: 4K Timelapse with Stabilisation
canonical: Time-Lapse Video
subcategory: Time Manipulation
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: (inherits Time-Lapse Video description)
is ai powered: No
action: ALIAS ONLY (Time-Lapse Video, new)

"Astrophotography Timelapse"
brand alias: Astrophotography Timelapse
canonical: Astro Time-Lapse
subcategory: Low Light
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: A time-lapse mode that captures the movement of stars across the night sky.
is ai powered: No
action: NEW canonical + alias

"Night Sight Timelapse"
brand alias: Night Sight Timelapse
canonical: Night Mode Time-Lapse
subcategory: Low Light
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: A time-lapse mode optimized for low-light and night scenes.
is ai powered: No
action: NEW canonical + alias

"Macro Focus Video"
brand alias: Macro Focus Video
canonical: Macro Video
subcategory: Close-up
ontology category: Shooting Modes (Videography)
UI display category: Video Features
description: (inherits Macro Video description)
is ai powered: No
action: ALIAS ONLY (Macro Video, new)

"Auto Frame"
brand alias: Auto Frame
canonical: Auto Frame
subcategory: Auto Framing
ontology category: AI Powered Features
UI display category: Camera Assistance
description: (inherits Auto Frame description)
is ai powered: Yes
action: ALIAS ONLY (Auto Frame, new)

## AI Features

"Face Unblur"
brand alias: Face Unblur
canonical: Face Unblur
subcategory: Restoration
ontology category: HDR & Computational
UI display category: AI Features
description: Post-capture tool that sharpens blurred faces using machine learning.
is ai powered: Yes
action: NEW canonical + alias

"Auto Unblur"
brand alias: Auto Unblur
canonical: Auto Unblur
subcategory: Restoration
ontology category: HDR & Computational
UI display category: AI Features
description: Automatically sharpens blurred subjects in captured photos using machine learning.
is ai powered: Yes
action: NEW canonical + alias

"Top Shot"
brand alias: Top Shot
canonical: Top Shot
subcategory: Frame Selection
ontology category: Multi-Capture
UI display category: AI Features
description: Captures frames around the shutter press and recommends the best shot.
is ai powered: Yes
action: NEW canonical + alias

"Add Me"
brand alias: Add Me
canonical: Add Me
subcategory: Compositing
ontology category: AI Powered Features
UI display category: AI Features
description: Composites the photographer into a group photo by merging two captures.
is ai powered: Yes
action: NEW canonical + alias

"Best Take"
brand alias: Best Take
canonical: Best Take
subcategory: Compositing
ontology category: AI Powered Features
UI display category: AI Features
description: Swaps faces across a burst so everyone shows their best expression.
is ai powered: Yes
action: NEW canonical + alias

"Photo Unblur"
brand alias: Photo Unblur
canonical: Photo Unblur
subcategory: Restoration
ontology category: HDR & Computational
UI display category: AI Features
description: (inherits Photo Unblur description)
is ai powered: Yes
action: ALIAS ONLY (Photo Unblur, new)

"Zoom Enhance"
brand alias: Zoom Enhance
canonical: Zoom Enhance
subcategory: Enhancement
ontology category: AI Powered Features
UI display category: AI Features
description: Post-capture ML upscaling that sharpens detail in zoomed or cropped photos.
is ai powered: Yes
action: NEW canonical + alias

"Pixel Studio"   (per your edit: AI feature)
brand alias: Pixel Studio
canonical: AI Image Generation
subcategory: Image Generation
ontology category: AI Powered Features
UI display category: AI Features
description: Generates new images from text or prompts using on-device generative AI.
is ai powered: Yes
action: NEW canonical + alias  (FLAG G: keep or discard gen-image apps?)

"Conversational AI photo edits"
brand alias: Conversational AI photo edits
canonical: Generative Edit
subcategory: Generative Edit
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits Generative Edit description)
is ai powered: Yes
action: ALIAS ONLY (Generative Edit)

"AI Image Enhance"
brand alias: AI Image Enhance
canonical: AI Photo Enhance
subcategory: Enhancement
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits AI Photo Enhance description)
is ai powered: Yes
action: ALIAS ONLY (AI Photo Enhance)

"Magic Eraser"
brand alias: Magic Eraser
canonical: AI Erase
subcategory: Object Removal
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits AI Erase description)
is ai powered: Yes
action: ALIAS ONLY (AI Erase)

"Reimagine"
brand alias: Reimagine
canonical: Generative Edit
subcategory: Generative Edit
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits Generative Edit description)
is ai powered: Yes
action: ALIAS ONLY (Generative Edit)

"Sky Styles"
brand alias: Sky Styles
canonical: Sky Replacement
subcategory: Generative Edit
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits Sky Replacement description)
is ai powered: Yes
action: ALIAS ONLY (Sky Replacement, new)

"Resize and Move Subjects"
brand alias: Resize and Move Subjects
canonical: Generative Edit
subcategory: Generative Edit
ontology category: AI Powered Features
UI display category: AI Features
description: (inherits Generative Edit description)
is ai powered: Yes
action: ALIAS ONLY (Generative Edit)

"Video Boost"
brand alias: Video Boost
canonical: Video Boost
subcategory: Enhancement
ontology category: AI Powered Features
UI display category: Video Features
description: Cloud machine-learning processing that enhances video detail, color, and low-light quality after capture.
is ai powered: Yes
action: NEW canonical + alias

"Audio Magic Eraser"
brand alias: Audio Magic Eraser
canonical: Audio Mix
subcategory: Audio Editing
ontology category: Audio Features
UI display category: Video Features
description: (inherits Audio Mix description)
is ai powered: Yes
action: ALIAS ONLY (Audio Mix, new)  (FLAG F)

═══════════════════════════════════════════════
# SUMMARY & OPEN FLAGS
═══════════════════════════════════════════════

New canonicals to create (~60): Scene Detection, Object Tracking AF, Continuous Autofocus, Manual White Balance, Manual ISO, Manual Exposure Compensation, Optical Zoom, Geotagging, Slow Motion Video, Portrait Video, Hyperlapse Video, Astro Hyperlapse Video, Time-Lapse Video, Log Video Recording, Super Resolution Zoom, Generative Edit, AI Erase, AI Photo Enhance, Visual-search alias (exists id 26), Audio Mix, ZEISS Optics, ZEISS T* Lens Coating, Dedicated Imaging Chip, Deep Fusion, High-Resolution Mode, Document Scan, Supermoon Mode, Astrophotography, Super Macro Mode, Optical Macro, Stage Mode, Face Detection, Touch Focus, Manual Focus, Photographic Styles, 3D LUT Import, EIS, OIS, Cinematic Mode, Dolby Vision Video, Spatial Video, Night Mode Video, Background Removal, Sapphire Crystal Lens Cover, Photonic Engine, Spatial Photo, Highres Macro, Wide Color Capture, Lens Correction, Red-Eye Correction, Center Stage, Tap to Zoom and Rotate, Portrait Lighting, Audio Zoom, Action Mode Video, ProRes Video, ACES Color Encoding, Macro Video, Spatial Audio Recording, AI Memory Movie, Action Shot, Photo Booth, Gesture Selfie, External Display Preview, Instant Review, Camera Cartoon, Manual Shutter Speed, HDR Video, Auto Frame, Sky Replacement, Real Tone, Action Pan, Auto Best Take, Frequent Faces, Camera Coach, Cinematic Pan, Astro Time-Lapse, Night Mode Time-Lapse, Face Unblur, Auto Unblur, Top Shot, Add Me, Best Take, Photo Unblur, Zoom Enhance, AI Image Generation, Video Boost.

FLAGS:
- **FLAG N** — Samsung Nightography: you want it AI + Both, but canonical Night Photography (id 14) is shared and is false/Photography. Keep shared, or fork "AI Night Photography"? (recommend keep shared; per-phone nuance isn't representable on a shared canonical.)
- **FLAG B** — "Burst Mode" stays the canonical (DB already uses it; "Burst Shot" is Motorola's alias). OK?
- **FLAG F** — Audio-erase (Samsung AI Audio Erase, Google Audio Magic Eraser): alias to Audio Mix or discard?
- **FLAG G** — Pixel Studio kept as "AI Image Generation". Keep, or discard gen-image apps?
- **Photonic Engine** — kept as Hardware Features + is_ai=Yes per your instruction. Confirm.
- **Macro subcategory** — using live DB value "Macro" (not master-ref "Close-up") for the three Vivo macro canonicals + others. OK?
- **Vivo "3.7× Optical Zoom"** — alias string "Optical Zoom" or keep "3.7× Optical Zoom"?
- **Junction blocker** — the 5 phones aren't in `phones` yet; I'll insert canonicals + aliases now and junctions once they're committed. OK?

Answer the flags + any edits, then say **approved** and I'll generate the transactional SQL.
