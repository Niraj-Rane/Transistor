# Camera Features System — Master Reference

> **Authority**: This document is the canonical reference for the camera features ontology, schema, and seeding workflow. It supersedes earlier camera-feature design documents for all schema and seeding decisions. The earlier `camera_features_and_new_value_architecture.md` remains relevant for the runtime normalization workflow (scenarios N1–N9 of the extraction pipeline), but the schema and category definitions in this document are authoritative.
>
> **Audience**: Admin (Sanket) and any AI assistant performing camera feature seeding, schema discussion, or related work.
>
> **Purpose**: Self-contained reference that, given a raw list of camera features for any phone, lets an AI assistant produce a correct review table and, on approval, correct INSERT SQL.
>
> **v2.1 amendments (2026-06-26)**: New operational rules added in [Section 16](#16-amendments-v21-multi-brand-seeding-rules) from the 5-flagship seeding pass (Samsung S25 Ultra, Vivo X200 Pro, iPhone 17 Pro Max, Razr 60 Ultra, Pixel 10 Pro XL). Section 16 covers: description-tied-to-canonical rule, the shared-canonical principle across brands, AF technology-vs-feature split, OIS-for-all-brands consistency, resolution formatting standard (commas not slashes), distinct-lens macro canonicals, capture-time-vs-post-capture for AI features, the review-file one-field-per-line format, and the verbatim-per-brand alias rule. **Where Section 16 conflicts with earlier text, Section 16 wins.**

---

## Table of Contents

1. [The Concept](#1-the-concept)
2. [The Three Tables](#2-the-three-tables)
3. [Locked Enumerations](#3-locked-enumerations)
4. [The 9 UI Display Groups](#4-the-9-ui-display-groups)
5. [The 18 Ontology Categories](#5-the-18-ontology-categories)
6. [Mapping: Ontology → UI](#6-mapping-ontology--ui)
7. [Naming Convention Rules](#7-naming-convention-rules)
8. [The Alias Rule (Mandatory)](#8-the-alias-rule-mandatory)
9. [Classification Decision Trees](#9-classification-decision-trees)
10. [Worked Examples](#10-worked-examples)
11. [Common Mistakes (Anti-Patterns)](#11-common-mistakes-anti-patterns)
12. [Validation Rules](#12-validation-rules)
13. [The Seeding Workflow Contract](#13-the-seeding-workflow-contract)
14. [Quick Reference Card](#14-quick-reference-card)
15. [Scope: What This Document Does NOT Cover](#15-scope-what-this-document-does-not-cover)
16. [Amendments (v2.1): Multi-Brand Seeding Rules](#16-amendments-v21-multi-brand-seeding-rules)

---

## 1. The Concept

Every camera feature on every phone in the database is modeled with a **5-layer tree**:

```
Layer 1: UI Display Group        →  user-facing section on product page  (9 fixed values, CHECK constraint)
Layer 2: Ontology Category       →  internal technical taxonomy           (18 fixed values, CHECK constraint)
Layer 3: Subcategory             →  fine-grained grouping cluster         (flexible, groups related canonicals)
Layer 4: Canonical Feature       →  brand-agnostic generic descriptor     (rows in lookup_camera_features)
Layer 5: Brand Alias             →  brand-specific marketing name         (rows in lookup_feature_aliases)
```

Layers 1–4 are columns on the same row in `lookup_camera_features`. Layer 5 lives in `lookup_feature_aliases`.

### 1.1 Concrete example

```
Layer 1 (UI Display Group):  "Core Photography Features"
                                     │
                                     ▼
Layer 2 (Ontology Category): "Shooting Modes (Photography)"
                                     │
                                     ▼
Layer 3 (Subcategory):       "Low Light"     ← groups Night Photography, Long Exposure, Astrophotography
                                     │
                                     ▼
Layer 4 (Canonical Feature): "Night Photography"     ← the umbrella, brand-agnostic
                                     │
                                     ├─ Layer 5 alias: "Night Mode"     (brand: Apple)
                                     ├─ Layer 5 alias: "Nightography"   (brand: Samsung)
                                     ├─ Layer 5 alias: "Night Sight"    (brand: Google)
                                     ├─ Layer 5 alias: "Night Vision"   (brand: Motorola)
                                     └─ Layer 5 alias: "Night Mode"     (brand: Vivo)
```

### 1.2 Key principles

**The canonical is the brand-agnostic technical descriptor (Layer 4).** When five OEMs ship the same capability under five different marketing names, there is ONE canonical row and FIVE alias rows.

**Subcategory (Layer 3) is the grouping cluster within the ontology category.** Multiple canonicals can share the same subcategory label, making them queryable as a group. For example subcategory `"Low Light"` groups Night Photography, Long Exposure, and Astrophotography — three distinct canonicals, one cluster.

**The relationship between Layer 1 and Layer 2 is many-to-many, not parent-child.** Most ontology categories feed into one UI group, but a few span multiple UI groups. See [Section 6](#6-mapping-ontology--ui).

**Capability truth lives in the junction. Presentation vocabulary lives in aliases.** The junction table `phone_camera_features` stores only `(model_id, feature_id)` — never the brand-specific name. The brand name is derived at query time via a `LEFT JOIN` to the alias table using the phone's `brand_id`.

**The capture-time vs post-capture distinction is structural.** Features the camera does at-capture (modes, computational pipelines, real-time helpers) are categorized differently from features that operate on already-captured photos (AI editing, retouching). This is the key line that separates Core Photography Features / Camera Assistance (capture-time) from AI Features (post-capture).

---

## 2. The Three Tables

```sql
-- Table 1: Universal dictionary (one row per concept) — Layers 1–4 of the tree
CREATE TABLE mobile_specs.lookup_camera_features (
    feature_id          SERIAL          PRIMARY KEY,
    canonical           VARCHAR(100)    NOT NULL UNIQUE,
    ontology_category   VARCHAR(60)     NOT NULL,
    subcategory         VARCHAR(60)     NOT NULL,
    ui_display_group    VARCHAR(60)     NOT NULL,
    description         TEXT,
    feature_type        VARCHAR(20)     NOT NULL,
    is_ai_powered       BOOLEAN         NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    CONSTRAINT lookup_camera_features_ontology_category_check
        CHECK (ontology_category IN (
            'Shooting Modes (Photography)', 'Shooting Modes (Videography)',
            'Hardware Features', 'Zoom Capabilities', 'Stabilization',
            'Autofocus System', 'Pro Mode/RAW/Manual', 'HDR & Computational',
            'Audio Features', 'High Resolution', 'AI Powered Features',
            'Special Effects & Filters', 'Multi-Capture', 'Metadata & Geotagging',
            'Document Capture', 'Other Features/Miscellaneous',
            'Video Format Features', 'Camera Gestures'
        )),
    CONSTRAINT lookup_camera_features_ui_display_group_check
        CHECK (ui_display_group IN (
            'Core Photography Features', 'Imaging Controls & Raw / Pro Features',
            'Zoom & Stabilization', 'Location & Metadata', 'Video Features',
            'Camera Assistance', 'AI Features', 'Special Effects & Filters',
            'Hardware Features'
        )),
    CONSTRAINT lookup_camera_features_feature_type_check
        CHECK (feature_type IN ('Photography', 'Videography', 'Both'))
);

CREATE TRIGGER set_lookup_camera_features_timestamp
BEFORE UPDATE ON mobile_specs.lookup_camera_features
FOR EACH ROW EXECUTE FUNCTION trigger_set_timestamp();

-- Table 2: Translation layer (one row per brand×feature) — Layer 5
CREATE TABLE mobile_specs.lookup_feature_aliases (
    alias_id    SERIAL          PRIMARY KEY,
    feature_id  INT             NOT NULL REFERENCES mobile_specs.lookup_camera_features(feature_id) ON DELETE CASCADE,
    brand_alias VARCHAR(100)    NOT NULL,
    brand_id    INT             REFERENCES public.brands(brand_id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    UNIQUE (brand_alias, brand_id)
);

CREATE TRIGGER set_lookup_feature_aliases_timestamp
BEFORE UPDATE ON mobile_specs.lookup_feature_aliases
FOR EACH ROW EXECUTE FUNCTION trigger_set_timestamp();

-- Table 3: Phone inventory (one row per phone×feature)
CREATE TABLE mobile_specs.phone_camera_features (
    model_id    INT         NOT NULL REFERENCES mobile_specs.phones(model_id) ON DELETE CASCADE,
    feature_id  INT         NOT NULL REFERENCES mobile_specs.lookup_camera_features(feature_id) ON DELETE CASCADE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (model_id, feature_id)
);

CREATE TRIGGER set_phone_camera_features_timestamp
BEFORE UPDATE ON mobile_specs.phone_camera_features
FOR EACH ROW EXECUTE FUNCTION trigger_set_timestamp();
```

### 2.1 Column-by-column: `lookup_camera_features`

| Column | Type | Required? | Purpose | Example | Forbidden |
|---|---|---|---|---|---|
| `feature_id` | SERIAL PK | auto | Stable internal primary key. Referenced by aliases and junction. Never reuse a deleted ID. | `3` | — |
| `canonical` | VARCHAR(100) UNIQUE | YES | **Layer 4 of tree. The brand-agnostic technical descriptor — the umbrella concept all aliases point to.** | `Night Photography` | Brand marketing names like `Nightography`, `Night Vision`. Generic single words like `Night` or `Mode`. Trademark symbols. |
| `ontology_category` | VARCHAR(60) | YES | **Layer 2 of tree.** One of **18 fixed ontology categories** enforced by CHECK constraint. Internal taxonomy. | `Shooting Modes (Photography)` | Any string not in the 18 enum values. Past corruption used `"Photo"`, `"Selfie"`, `"Video"` — these are rejected by the CHECK. |
| `subcategory` | VARCHAR(60) | YES | **Layer 3 of tree.** Fine-grained grouping cluster within the ontology category. Groups related canonicals under a shared concept. | `Low Light` (groups Night Photography, Long Exposure, Astrophotography) | NULL. Repeating ontology_category. Copying canonical verbatim. Vague values like "Other". |
| `ui_display_group` | VARCHAR(60) | YES | **Layer 1 of tree (top).** One of **9 fixed UI display groups** enforced by CHECK constraint. The section header shown to users on the product page. | `Core Photography Features` | Any string not in the 9 enum values. |
| `description` | TEXT | recommended | 1–2 sentence brand-agnostic technical definition. Used by admin review and LLM understanding. | `Long-exposure low-light capture mode that combines multiple frames for reduced noise and brighter shadows.` | Marketing copy. Brand-specific language. |
| `feature_type` | VARCHAR(20) | YES | `Photography`, `Videography`, or `Both`. Cross-cutting flag independent of ontology_category. | `Photography` | `Photo`, `Video`, `photo`, `BOTH` — case-sensitive enum. |
| `is_ai_powered` | BOOLEAN | YES | TRUE if the feature uses ML/neural-net inference. FALSE for computational but non-AI features. | `false` for Night Photography; `true` for Photo Unblur | Marking computational features (Deep Fusion, Smart HDR) as TRUE — they are computational, not AI. |
| `created_at` | TIMESTAMPTZ | auto | Audit: insert timestamp. Set by DEFAULT NOW(). | — | — |
| `updated_at` | TIMESTAMPTZ | auto | Audit: last-modified timestamp. Updated automatically by trigger on any row change. | — | — |

### 2.2 Column-by-column: `lookup_feature_aliases`

| Column | Type | Required? | Purpose | Example |
|---|---|---|---|---|
| `alias_id` | SERIAL PK | auto | Stable internal ID. | `1` |
| `feature_id` | INT FK | YES | FK → `lookup_camera_features.feature_id`. Points to the canonical this alias belongs to. ON DELETE CASCADE — alias is deleted if its canonical is deleted. | `3` (= Night Photography) |
| `brand_alias` | VARCHAR(100) | YES | The exact brand marketing name. Include trademark symbols if officially used (`™`, `®`). | `Nightography` |
| `brand_id` | INT FK | optional | FK → `brands.brand_id`. NULL = brand-agnostic alias applicable to any brand. ON DELETE SET NULL. | `2` (= Samsung); NULL for `Slo-Mo` → Slow Motion Video |
| `created_at`, `updated_at` | TIMESTAMPTZ | auto | Audit. Updated by trigger on row change. | — |

**UNIQUE constraint**: `(brand_alias, brand_id)`. Allows two brands to use the same alias string (`Night Mode` for both Apple and Vivo) — different `brand_id`s make them unique.

### 2.3 Column-by-column: `phone_camera_features`

| Column | Type | Required? | Purpose |
|---|---|---|---|
| `model_id` | INT FK | YES | FK → `phones.model_id`. ON DELETE CASCADE. |
| `feature_id` | INT FK | YES | FK → `lookup_camera_features.feature_id`. Always the canonical feature_id, never an alias_id. ON DELETE CASCADE. |
| `created_at`, `updated_at` | TIMESTAMPTZ | auto | Audit. Updated by trigger on row change. |

**PRIMARY KEY**: `(model_id, feature_id)`. A phone has each canonical feature at most once.

---

## 3. Locked Enumerations

Three CHECK constraints on `lookup_camera_features` enforce the locked value sets. Any INSERT or UPDATE that violates these constraints will fail at the database level — this is the safeguard that prevents the kind of ontology corruption that occurred in feature_ids 164–193 (rogue categories like `"Photo"`/`"Selfie"`/`"Video"`).

### 3.1 `ui_display_group` — 9 values

```
'Core Photography Features',
'Imaging Controls & Raw / Pro Features',
'Zoom & Stabilization',
'Location & Metadata',
'Video Features',
'Camera Assistance',
'AI Features',
'Special Effects & Filters',
'Hardware Features'
```

### 3.2 `ontology_category` — 18 values

```
'Shooting Modes (Photography)',
'Shooting Modes (Videography)',
'Hardware Features',
'Zoom Capabilities',
'Stabilization',
'Autofocus System',
'Pro Mode/RAW/Manual',
'HDR & Computational',
'Audio Features',
'High Resolution',
'AI Powered Features',
'Special Effects & Filters',
'Multi-Capture',
'Metadata & Geotagging',
'Document Capture',
'Other Features/Miscellaneous',
'Video Format Features',
'Camera Gestures'
```

### 3.3 `feature_type` — 3 values

```
'Photography'    -- capture/display of still photos only
'Videography'    -- capture/display of video only
'Both'           -- applies to both photos and videos
```

---

## 4. The 9 UI Display Groups

Each section below defines: what the group represents to the user, what kinds of features belong, what kinds DO NOT belong, and concrete examples.

### 4.1 Core Photography Features

**Represents**: The capture-time photo modes and computational processing pipelines. "How the camera captures a photo and what mode the user picks."

**Belongs**: Shooting modes the user toggles in the camera app; computational pipelines that run in-camera at capture time (multi-frame fusion, in-pipeline HDR); high-resolution photo modes; multi-capture photo modes; document scanning; creative shooting modes that change HOW the photo is captured (including tilt-shift, which controls depth-of-field rendering at capture time).

**Does NOT belong**: Video-only modes (→ Video Features); pro/manual controls (→ Imaging Controls); post-capture AI editing (→ AI Features); brand-specific marketing names (those are aliases, not canonicals); capture-time filters and effects applied as a stylization layer (→ Special Effects & Filters).

**Examples**: `Night Photography`, `Portrait Mode`, `Macro Photography`, `Long Exposure`, `Panorama Mode`, `HDR Photography`, `Astrophotography`, `Deep Fusion`, `Smart HDR`, `Ultra-Res`, `Burst Mode`, `Document Scan`, `Tilt-Shift Mode`.

### 4.2 Imaging Controls & Raw / Pro Features

**Represents**: Manual controls and professional-tier formats for users who want fine-grained control over capture.

**Belongs**: Pro/Manual mode, RAW format capture, manual exposure controls (ISO, shutter, white balance), Log video profiles, custom curves/LUTs.

**Does NOT belong**: Auto modes (those are Core Photography); post-capture editing (those are AI Features).

**Examples**: `Pro Mode`, `RAW Capture`, `Manual ISO`, `Manual Shutter Speed`, `Manual White Balance`, `Log Video Recording`, `Histogram`, `Focus Peaking`, `ProRAW`, `Expert RAW`.

### 4.3 Zoom & Stabilization

**Represents**: Zoom capabilities (optical and digital) plus motion compensation (stabilization).

**Belongs**: Optical zoom levels, digital zoom multipliers, hybrid zoom, OIS, EIS, gimbal-style stabilization, horizon lock. Stabilization technologies that apply to both photo and video capture.

**Does NOT belong**: Lens hardware specs like ZEISS Optics (those are Hardware Features); audio zoom (that's Video Features → Audio); video-specific action stabilization modes like Action Mode Video (those are Video Features because they are video-only shooting modes).

**Examples**: `Optical Zoom 5x`, `Digital Zoom 30x`, `Hybrid Zoom`, `OIS (Optical Image Stabilization)`, `EIS (Electronic Image Stabilization)`, `Horizon Lock`, `Super Steady`.

### 4.4 Location & Metadata

**Represents**: Geographical tagging and metadata embedded into the photo file. Also includes utilities that read encoded real-world metadata (barcodes, QR codes).

**Belongs**: Geotagging, GPS metadata, timestamp embedding, watermark, photo metadata controls, barcode/QR code reading (captures encoded data from the world into the photo session).

**Does NOT belong**: EXIF viewers (that's app UX, not a camera capture feature).

**Examples**: `Geotagging`, `GPS Location Tag`, `Photo Watermark`, `Timestamp Watermark`, `EXIF Metadata Control`, `Barcode Scanner`, `QR Code Scanner`.

### 4.5 Video Features

**Represents**: Video-only modes, formats, and audio capabilities related to video capture.

**Belongs**: Video shooting modes, video resolution/framerate options, video codecs, video-specific audio features, cinematic-style modes, video-only stabilization modes (e.g. Action Mode Video — a video shooting mode where EIS is pushed to the max, making it a video mode rather than a stabilization technology).

**Does NOT belong**: Photo modes (Core Photography); underlying stabilization technologies like OIS/EIS themselves (Zoom & Stabilization); post-capture video AI (AI Features).

**Examples**: `Slow Motion Video`, `Time-Lapse Video`, `Hyperlapse Video`, `Cinematic Mode`, `4K 60fps Recording`, `8K Recording`, `Dolby Vision Video`, `ProRes Video`, `HDR Video`, `Audio Zoom`, `Spatial Audio Recording`, `Action Mode Video`.

### 4.6 Camera Assistance

**Represents**: Real-time helpers and utilities that operate **during capture** to assist the user in framing, timing, and triggering shots.

**Belongs**: Composition aids (grids, levels), real-time AI guidance (camera coaching), gesture-triggered capture, scene/subject detection that provides real-time hints.

**Does NOT belong**: Capture modes themselves (Core Photography); post-capture AI editing (AI Features); special effects applied at capture (Special Effects & Filters); barcode/QR scanning (Location & Metadata — reads encoded data); Google Lens (AI Features — performs post-capture or viewfinder subject recognition using ML).

**Examples**: `Assistive Grid`, `Leveler`, `Scene Detection`, `Camera Coach`, `Auto Frame`, `Quick Capture`, `Tap Anywhere to Capture`, `Auto Smile Capture`, `Hand Gestures`, `Gesture Selfie`.

### 4.7 AI Features

**Represents**: AI/ML transformations that operate on **already-captured** photos and videos. Post-capture editing and enhancement.

**Belongs**: Object/element removal, photo restoration (unblur, denoise), face swap across burst, post-capture relighting, AI-powered editing tools, AI-powered scene rebuild.

**Does NOT belong**: In-pipeline computational photography (Core Photography → things like Deep Fusion); real-time AI assistance (Camera Assistance → things like Camera Coach); special-effects filters at capture (Special Effects & Filters).

**THE KEY TEST**: *Does the feature operate on a photo that has already been captured?* If yes → AI Features. If it runs during capture → look elsewhere.

**Examples**: `AI Erase` (Magic Eraser), `Photo Unblur`, `Face Unblur`, `Auto Unblur`, `Best Take` (face swap across burst), `Object Eraser`, `Top Shot`, `AI Photo Enhance`, `Background Removal`, `Add Me Feature` (Pixel AI compositing), `Google Lens` (ML-based subject and scene recognition).

### 4.8 Special Effects & Filters

**Represents**: Stylization, effects, and creative filters applied at capture time.

**Belongs**: Color effects, AR overlays, beauty/retouch filters at capture, artistic mode effects, animated capture modes, miniature mode filters.

**Does NOT belong**: Pure shooting modes without stylization (Core Photography); tilt-shift (Core Photography — it is a distinct shooting mode that changes how depth of field is rendered at capture, not a filter); post-capture filter/style editing tools (AI Features).

**Examples**: `AR Stickers`, `Spot Color`, `Face Beauty`, `Animoji`, `Live Filters`, `Color Effect`, `Selfie Animation`, `Live Photos`.

### 4.9 Hardware Features

**Represents**: Physical and optical hardware properties of the camera system.

**Belongs**: Lens technology partnerships (ZEISS, Leica, Hasselblad), lens coatings, lens cover materials, mechanical aperture, sensor hardware features, hardware-level stabilization mechanisms.

**Does NOT belong**: Software stabilization (Zoom & Stabilization); sensor resolution as a number (that's a chipset/camera-hardware table field, not a feature); ISP chip names (those manifest as image quality features and belong in HDR & Computational ontology even though they're chips).

**Examples**: `ZEISS Optics`, `ZEISS T* Lens Coating`, `Leica Optics`, `Hasselblad Color Calibration`, `Sapphire Crystal Lens Cover`, `Variable Aperture`, `Sensor-Shift OIS Hardware`, `Periscope Telephoto Lens`.

---

## 5. The 18 Ontology Categories

The ontology category is the **internal technical taxonomy** — how the system organizes features for filtering, search, and admin browsing. It is independent of the UI display group (which is for presentation).

| # | Category | What it covers | Examples |
|---|---|---|---|
| 1 | `Shooting Modes (Photography)` | Photo-only capture modes | Night Photography, Portrait Mode, Macro Photography, Long Exposure, Panorama Mode, Astrophotography, Tilt-Shift Mode |
| 2 | `Shooting Modes (Videography)` | Video-only capture modes | Cinematic Mode, Slow Motion Video, Time-Lapse Video, Hyperlapse Video, Action Mode Video |
| 3 | `Hardware Features` | Physical/optical hardware properties | ZEISS Optics, Sapphire Lens Cover, Variable Aperture, Periscope Telephoto Lens |
| 4 | `Zoom Capabilities` | Optical/digital/hybrid zoom | Optical Zoom 5x, Digital Zoom 30x, Hybrid Zoom, Telephoto Range |
| 5 | `Stabilization` | Motion compensation | OIS, EIS, Hybrid Stabilization, Horizon Lock |
| 6 | `Autofocus System` | AF technology | Phase Detection AF, Laser AF, Dual Pixel AF, Eye Tracking AF |
| 7 | `Pro Mode/RAW/Manual` | Manual controls and pro formats | Pro Mode, RAW Capture, Manual ISO, Log Video, ProRAW |
| 8 | `HDR & Computational` | Multi-frame fusion and computational pipelines (in-pipeline at capture; also post-capture restoration) | Smart HDR, Deep Fusion, HDR Video, Photo Unblur, Auto Unblur |
| 9 | `Audio Features` | Audio capture during video | Audio Zoom, Spatial Audio, Wind Noise Reduction, Directional Audio |
| 10 | `High Resolution` | High-megapixel photo modes | 50MP Mode, 200MP Mode, Ultra-Res, Pixel Binning Toggle |
| 11 | `AI Powered Features` | Computer-vision and ML features (any timing) | Photo Unblur, AI Erase, Best Take, Camera Coach, Auto Frame, Video Boost, Face Beauty |
| 12 | `Special Effects & Filters` | Creative stylization at capture | AR Stickers, Spot Color, Live Filters, Animoji |
| 13 | `Multi-Capture` | Multi-shot and burst-related modes | Burst Mode, Active Photos, Video Snapshot, Top Shot |
| 14 | `Metadata & Geotagging` | Metadata embedding and real-world data reading | Geotagging, Photo Watermark, Timestamp Watermark, Barcode Scanner, QR Code Scanner |
| 15 | `Document Capture` | Document/scan modes | Document Scan, OCR Capture |
| 16 | `Other Features/Miscellaneous` | Release valve — anything that doesn't cleanly fit | Quick Capture shortcuts, Tap Anywhere to Capture, Self-Timer |
| 17 | `Video Format Features` | Video codecs, formats, recording specs | 4K 60fps, 8K Recording, 10-bit Video, Dolby Vision Video, ProRes Video |
| 18 | `Camera Gestures` | Gesture-triggered capture features | Hand Gestures, Gesture Selfie, Auto Smile Capture, Quick Capture (twist), Tap Anywhere to Capture |

**Note on `Other Features/Miscellaneous`**: This is the catchall. Use it when a feature genuinely doesn't fit cleanly. If 5+ features accumulate in this category sharing a common theme, that is the trigger to add a new ontology category.

---

## 6. Mapping: Ontology → UI

Most ontology categories map cleanly to one UI group. Three ontology categories deliberately span multiple UI groups.

### 6.1 Single-mapping ontology categories

| Ontology Category | UI Display Group |
|---|---|
| Shooting Modes (Photography) | Core Photography Features |
| Multi-Capture | Core Photography Features |
| High Resolution | Core Photography Features |
| Document Capture | Core Photography Features |
| Shooting Modes (Videography) | Video Features |
| Audio Features | Video Features |
| Video Format Features | Video Features |
| Pro Mode/RAW/Manual | Imaging Controls & Raw / Pro Features |
| Zoom Capabilities | Zoom & Stabilization |
| Autofocus System | Zoom & Stabilization |
| Metadata & Geotagging | Location & Metadata |
| Special Effects & Filters | Special Effects & Filters |
| Hardware Features | Hardware Features |
| Camera Gestures | Camera Assistance |

**Note on `Stabilization`**: Mostly Zoom & Stabilization, but video-only stabilization *modes* (Action Mode Video) go to Video Features. See Section 6.2.

### 6.2 Many-to-many ontology categories (deliberate)

#### `Stabilization` → splits into 2 UI groups

| Feature | UI Display Group | Reason |
|---|---|---|
| OIS | Zoom & Stabilization | Hardware stabilization technology — applies to both photo and video |
| EIS | Zoom & Stabilization | Software stabilization technology — applies to both |
| Horizon Lock | Zoom & Stabilization | Rotational stabilization — applies to both |
| Super Steady | Zoom & Stabilization | Stabilization technology — applies to video |
| Action Mode Video | Video Features | This is a **video shooting mode** where EIS is pushed to its maximum; the mode IS the video feature, not just the technology |

#### `HDR & Computational` → splits into 2 UI groups

| Feature | UI Display Group | Reason |
|---|---|---|
| Smart HDR | Core Photography Features | In-pipeline at capture |
| Deep Fusion | Core Photography Features | In-pipeline at capture |
| HDR Video | Video Features | In-pipeline at capture (video) |
| Photo Unblur | AI Features | Post-capture restoration |
| Auto Unblur | AI Features | Post-capture restoration |
| Face Unblur | AI Features | Post-capture restoration |

#### `AI Powered Features` → splits into 3 UI groups

| Feature | UI Display Group | Reason |
|---|---|---|
| AI Erase / Magic Eraser | AI Features | Post-capture editing |
| Best Take (face swap) | AI Features | Post-capture compositing |
| Add Me Feature | AI Features | Post-capture compositing |
| Object Eraser | AI Features | Post-capture editing |
| Top Shot | AI Features | Post-capture pick |
| Photographic Styles | AI Features (or Core Photography if at-capture) | Depends on implementation |
| Camera Coach | Camera Assistance | Real-time guidance during capture |
| Auto Frame | Camera Assistance | Real-time framing during video |
| Auto Best Take (live indicator) | Camera Assistance | Real-time guidance |
| Auto Smile Capture | Camera Assistance | Real-time trigger |
| Video Boost | Video Features | Video-only AI enhancement |
| Face Beauty | Special Effects & Filters | Capture-time stylization |

#### `Other Features/Miscellaneous` → Camera Assistance (primary)

| Feature | UI Display Group |
|---|---|
| Quick Capture (twist) | Camera Assistance |
| Tap Anywhere to Capture | Camera Assistance |
| Self-Timer | Camera Assistance or Core Photography |

---

## 7. Naming Convention Rules

The `canonical` column in `lookup_camera_features` must follow these rules.

### 7.1 The Generic Descriptor Pattern

**Canonical = generic technical descriptor. Aliases = brand marketing.**

| Bad (brand marketing as canonical) | Good (generic descriptor) |
|---|---|
| `Night Mode` | `Night Photography` |
| `Nightography` | `Night Photography` |
| `Night Sight` | `Night Photography` |
| `Night Vision` | `Night Photography` |
| `ProRAW` | `RAW Capture` |
| `Expert RAW` | `RAW Capture` |
| `Apple Log` | `Log Video Recording` |
| `Cinematic Blur` | `Cinematic Mode` |
| `Nightography Video` | `Night Mode Video` |
| `Super Steady` | `Action Video Stabilization` |
| `Lumière Mode` | `Night Photography` |

### 7.2 Suffix conventions

Use one of these patterns to make the canonical brand-agnostic:

- **`<Concept> Photography`** for photo-mode canonicals: `Night Photography`, `Macro Photography`, `HDR Photography`, `Astrophotography`
- **`<Concept> Video`** for video-mode canonicals: `Slow Motion Video`, `Time-Lapse Video`, `Hyperlapse Video`, `Macro Video`, `Cinematic Video`
- **`<Concept> Mode`** when "Mode" is universally used and "Photography"/"Video" would be awkward: `Portrait Mode`, `Pro Mode`, `Burst Mode`, `Cinematic Mode`
- **`<Hardware Name>`** for hardware features: `ZEISS Optics`, `Sapphire Crystal Lens Cover`, `Variable Aperture`
- **`<Verb-noun>` or `<Capability>`** for utilities and effects: `RAW Capture`, `Audio Zoom`, `Spot Color`, `Tilt-Shift Mode`

### 7.3 Capitalization and formatting

- Use **Title Case** for canonical names: `Night Photography`, not `night photography` or `NIGHT PHOTOGRAPHY`
- No trailing/leading whitespace
- No trademark symbols (`™`, `®`) in canonical names — those go in alias `brand_alias` only
- No version numbers in canonical names (`Nightography 2.0` is an alias of `Night Photography`, not its own canonical)
- Hyphens for compound technical terms: `Tilt-Shift Effect`, `Time-Lapse Video`
- Parentheses only for disambiguation: `Shooting Modes (Photography)` is a category; canonicals rarely need them. `OIS (Optical Image Stabilization)` is acceptable as canonical when the acronym is well-known.

### 7.4 Length and uniqueness

- Keep canonical names under 100 characters
- Each `canonical` is UNIQUE across the entire `lookup_camera_features` table
- If two features feel like they could share a name with disambiguation needed, ask whether they're really separate features or the same feature with different facets (probably the latter — use one canonical)

---

## 8. The Alias Rule (Mandatory)

### 8.1 The rule

**Every junction insert into `phone_camera_features` MUST be accompanied by a corresponding `lookup_feature_aliases` row for that brand × feature pair — even when the brand uses the canonical name verbatim.**

### 8.2 The three cases

| Case | Example | Canonical action | Alias action |
|---|---|---|---|
| **A. Brand uses canonical name as-is** | Apple's marketing says "Night Mode"; canonical is `Night Mode` | None (canonical already exists) | INSERT alias `(brand_alias='Night Mode', brand_id=Apple_id, feature_id=Night_Mode_id)` |
| **B. Brand uses different name for existing canonical** | Samsung says "Nightography"; canonical is `Night Photography` | None (canonical already exists) | INSERT alias `(brand_alias='Nightography', brand_id=Samsung_id, feature_id=Night_Photography_id)` |
| **C. Brand-specific name AND no canonical yet** | Motorola coins "Quantum Bokeh" (no canonical exists) | INSERT new canonical `AI-Adjustable Bokeh` (generic descriptor) | INSERT alias `(brand_alias='Quantum Bokeh', brand_id=Motorola_id, feature_id=AI_Adjustable_Bokeh_id)` |

### 8.3 Why mandatory aliases (3 reasons)

1. **Uniform render queries.** Every junction row has a guaranteed alias for that brand. The frontend `COALESCE(a.brand_alias, f.canonical)` becomes a defensive fallback that never actually fires in steady state.

2. **Brand rename survives gracefully.** Apple ships iOS 27 and rebrands "Night Mode" to "Lumière Mode". You update one alias row. Without a mandatory Apple alias, you'd have nothing to update — every Apple phone's render relied on falling back to the canonical name.

3. **Marketing audit is trivial.** "Show me how Samsung markets every camera feature on the Galaxy S25" = `SELECT brand_alias FROM lookup_feature_aliases WHERE brand_id = samsung_id`. Without forced aliases, the answer splits between alias rows and junction rows using the canonical as-is.

### 8.4 Brand-agnostic aliases (`brand_id IS NULL`)

Optionally, you can insert aliases with `brand_id = NULL` for truly generic synonyms applicable to any brand: `Slo-Mo` → `Slow Motion Video`, `Hyperlapse` → `Hyperlapse Video`. These aren't mandatory but help normalization resolve casual user input.

---

## 9. Classification Decision Trees

When given a new feature, walk through these decisions in order.

### 9.1 Is it really one feature, or several?

If the input is something like `"Timelapse (w/ Hyperlapse)"` — that's TWO features bundled by an OEM. Split into:
- `Time-Lapse Video`
- `Hyperlapse Video`

If the input is something like `"Audio Zoom + Spatial Audio"` — split into two canonicals.

### 9.2 Does the feature exist as a canonical already?

Search `lookup_camera_features` by:
- Exact `canonical` match (case-sensitive)
- Fuzzy match against `canonical`
- Search `lookup_feature_aliases.brand_alias` for any existing alias resolving to a canonical

If a canonical already exists → skip to Case A or B (alias only).

### 9.3 What's the feature_type?

| Question | Answer | feature_type |
|---|---|---|
| Does this feature apply ONLY to photo capture/display? | Yes | `Photography` |
| Does this feature apply ONLY to video capture/display? | Yes | `Videography` |
| Does this feature apply to both, or is it ambiguous/cross-cutting (e.g. OIS, RAW)? | — | `Both` |

### 9.4 What's the ontology category?

Walk in order; pick the first that fits:

1. Is it a hardware/optical property? → `Hardware Features`
2. Is it a gesture-triggered capture? → `Camera Gestures`
3. Is it AI-powered (any timing)? → `AI Powered Features`
4. Is it a video codec or format? → `Video Format Features`
5. Is it audio capture for video? → `Audio Features`
6. Is it stabilization? → `Stabilization`
7. Is it zoom? → `Zoom Capabilities`
8. Is it autofocus? → `Autofocus System`
9. Is it RAW / manual / pro? → `Pro Mode/RAW/Manual`
10. Is it a multi-frame fusion / HDR / computational pipeline? → `HDR & Computational`
11. Is it a creative effect/filter at capture? → `Special Effects & Filters`
12. Is it a high-megapixel mode? → `High Resolution`
13. Is it a multi-shot burst-related mode? → `Multi-Capture`
14. Is it document scanning? → `Document Capture`
15. Is it geotagging / metadata embedding? → `Metadata & Geotagging`
16. Is it a video shooting mode (e.g. Cinematic, Slow Motion)? → `Shooting Modes (Videography)`
17. Is it a photo shooting mode (e.g. Night, Portrait, Macro, Panorama)? → `Shooting Modes (Photography)`
18. None of the above? → `Other Features/Miscellaneous`

### 9.5 What's the UI display group?

Use the mapping in [Section 6](#6-mapping-ontology--ui). For the three many-to-many ontology categories, apply the **capture-time vs post-capture test**:

- `HDR & Computational`:
  - If runs **in-pipeline at capture** (Deep Fusion, Smart HDR, HDR Video) → `Core Photography Features` or `Video Features`
  - If runs **post-capture** (Photo Unblur, Face Unblur) → `AI Features`

- `AI Powered Features`:
  - If runs **in real-time during capture** (Camera Coach, Auto Frame, Auto Smile Capture) → `Camera Assistance`
  - If runs **post-capture** (AI Erase, Best Take face swap, Magic Eraser) → `AI Features`
  - If runs **post-capture on video only** (Video Boost) → `Video Features`
  - If is **special-effect styling at capture** (Face Beauty) → `Special Effects & Filters`

- `Other Features/Miscellaneous`:
  - If composition/capture utility → `Camera Assistance`
  - Otherwise → use best judgment based on the feature's primary user-facing role

### 9.6 Is it AI-powered?

Mark `is_ai_powered = TRUE` only if the feature uses computer vision, neural networks, or ML-driven inference. Common confusions:

| Feature | AI-powered? | Reasoning |
|---|---|---|
| Night Photography | FALSE | Computational (multi-frame fusion), not AI |
| Deep Fusion | FALSE | Computational, not AI |
| Smart HDR | FALSE | Multi-frame HDR, computational |
| Photo Unblur | TRUE | Uses ML model to reconstruct sharp image |
| AI Erase | TRUE | Generative inpainting |
| Camera Coach | TRUE | CV-based scene/subject analysis |
| Portrait Mode | FALSE typically | Uses depth sensor + segmentation; some Pixel implementations are AI — but generally classify as FALSE |
| Best Take (face swap) | TRUE | ML face recognition + compositing |
| Spot Color | FALSE | Color filter, not AI |
| Pro Mode | FALSE | Manual controls only |
| Geotagging | FALSE | GPS, not AI |

When in doubt: prefer `FALSE`. The `is_ai_powered` flag is for unambiguous AI features.

### 9.7 Subcategory

**Required. Not nullable.** Subcategory is the canonical-level grouping that clusters related features under a shared concept within the ontology category. Every row must have one. If a feature genuinely stands alone (no related features share its cluster), the subcategory should describe the feature's capability type — not just restate the `canonical` or `ontology_category`.

Examples:

| Canonical | Ontology Category | Subcategory | Reasoning |
|---|---|---|---|
| `Night Photography` | Shooting Modes (Photography) | `Low Light` | Groups Night Photography, Long Exposure, Astrophotography |
| `Long Exposure` | Shooting Modes (Photography) | `Low Light` | Same cluster as Night Photography |
| `Astrophotography` | Shooting Modes (Photography) | `Low Light` | Same cluster |
| `Macro Photography` | Shooting Modes (Photography) | `Close-up` | Groups Macro, Macro Video |
| `Panorama Mode` | Shooting Modes (Photography) | `Wide Field` | Groups Panorama, Ultra-Wide modes |
| `Tilt-Shift Mode` | Shooting Modes (Photography) | `Creative Mode` | Distinct creative capture mode |
| `Slow Motion Video` | Shooting Modes (Videography) | `Frame Rate` | Groups Slow Motion variants |
| `Cinematic Mode` | Shooting Modes (Videography) | `Cinematic` | Groups Cinematic, Cinematic Video variants |
| `RAW Capture` | Pro Mode/RAW/Manual | `Format` | RAW file format capture |
| `Log Video Recording` | Pro Mode/RAW/Manual | `Video Format` | Log profile video |
| `Manual ISO` | Pro Mode/RAW/Manual | `Exposure Control` | Groups ISO, Shutter, Aperture manual controls |
| `OIS` | Stabilization | `Optical` | Hardware-based stabilization |
| `EIS` | Stabilization | `Electronic` | Software-based stabilization |
| `Horizon Lock` | Stabilization | `Horizon` | Rotational stabilization |
| `AI Erase` | AI Powered Features | `Object Removal` | Groups AI Erase, Magic Eraser, Object Eraser |
| `Photo Unblur` | HDR & Computational | `Restoration` | Groups Photo Unblur, Auto Unblur, Face Unblur |
| `Geotagging` | Metadata & Geotagging | `Location` | GPS-based metadata |
| `Photo Watermark` | Metadata & Geotagging | `Metadata Overlay` | Visual metadata embedded in photo |
| `Barcode Scanner` | Metadata & Geotagging | `Encoded Data` | Reads encoded metadata from the world |
| `ZEISS Optics` | Hardware Features | `Optical Partnership` | Lens co-engineering |
| `Variable Aperture` | Hardware Features | `Aperture` | Mechanical aperture hardware |
| `Quick Capture` | Camera Gestures | `Capture Shortcut` | Shortcut-based trigger |
| `Auto Smile Capture` | Camera Gestures | `Auto Trigger` | Auto-detection trigger |
| `Ultra-Res` | High Resolution | `Pixel Binning` | High-res mode via sensor binning |

When the subcategory is ambiguous, ask: *"What would I call the group of features this belongs to?"* That answer is the subcategory.

### 9.8 Description

1–2 sentences. Brand-agnostic. Technical, not marketing. Examples:

- `Night Photography`: *Long-exposure low-light capture mode that combines multiple frames for reduced noise and brighter shadows.*
- `Photo Unblur`: *AI-powered post-capture tool that uses a neural network to sharpen blurred or out-of-focus photos.*
- `ZEISS Optics`: *Camera lens system co-engineered with ZEISS, featuring proprietary lens elements and coatings for improved sharpness and reduced flare.*

---

## 10. Worked Examples

### 10.1 Example: Apple iPhone 17 with "Night Mode" (Case A — canonical name match)

**Scenario**: Apple iPhone 17 has Night Mode. Canonical `Night Photography` already exists (feature_id = 3). Apple's marketing literally says "Night Mode".

**Actions**:
- `lookup_camera_features`: no action (canonical exists)
- `lookup_feature_aliases`: INSERT `(brand_alias='Night Mode', brand_id=1_for_Apple, feature_id=3)`
- `phone_camera_features`: INSERT `(model_id=Apple_iPhone_17_id, feature_id=3)`

### 10.2 Example: Samsung Galaxy S25 with "Nightography" (Case B — brand variant)

**Scenario**: Samsung Galaxy S25 has Nightography. Canonical `Night Photography` already exists (feature_id = 3).

**Actions**:
- `lookup_camera_features`: no action
- `lookup_feature_aliases`: INSERT `(brand_alias='Nightography', brand_id=2_for_Samsung, feature_id=3)`
- `phone_camera_features`: INSERT `(model_id=Samsung_Galaxy_S25_id, feature_id=3)`

### 10.3 Example: Motorola Edge 50 Fusion with "Night Vision" (Case B)

**Scenario**: Motorola Edge 50 Fusion has Night Vision. Canonical `Night Photography` already exists (feature_id = 3).

**Actions**:
- `lookup_camera_features`: no action
- `lookup_feature_aliases`: INSERT `(brand_alias='Night Vision', brand_id=4_for_Motorola, feature_id=3)`
- `phone_camera_features`: INSERT `(model_id=Motorola_Edge_50_Fusion_id, feature_id=3)`

### 10.4 Example: Motorola Edge 50 Fusion with "Ultra-Res" (Case C — new canonical)

**Scenario**: Motorola Edge 50 Fusion has "Ultra-Res". No canonical exists for this.

**Analysis**:
- Is this brand-specific? "Ultra-Res" is Motorola's naming; the underlying concept is a high-megapixel mode that uses pixel binning to deliver a higher-resolution output.
- Generic descriptor for canonical: `Ultra-Res High-Resolution Mode`? Or just `Ultra-Res` as canonical since it's a fairly generic-sounding term and Motorola may not even hold a trademark on it?
- Reasonable choice: Use `Ultra-Res` as canonical name and add a Motorola alias. If a future brand uses a clearly different name (e.g. Samsung "Detail Enhancer Mode"), that brand gets its own alias also pointing to the same canonical.
- Classification:
  - feature_type: `Photography`
  - ontology_category: `High Resolution`
  - ui_display_group: `Core Photography Features`
  - is_ai_powered: `FALSE`
  - subcategory: `Pixel Binning`
  - description: `High-resolution photo mode that combines pixel-binning techniques to capture more detail than the default photo mode.`

**Actions**:
- `lookup_camera_features`: INSERT new canonical with above metadata → returns feature_id (say 50)
- `lookup_feature_aliases`: INSERT `(brand_alias='Ultra-Res', brand_id=4_for_Motorola, feature_id=50)`
- `phone_camera_features`: INSERT `(model_id=Motorola_Edge_50_Fusion_id, feature_id=50)`

### 10.5 Example: Two brands same alias string (Apple + Vivo both "Night Mode")

**Scenario**: Both Apple iPhone and Vivo X100 use "Night Mode" as marketing name.

**Actions**:
- Canonical `Night Photography` (feature_id = 3) exists
- `lookup_feature_aliases`: TWO rows
  - `(brand_alias='Night Mode', brand_id=1_for_Apple, feature_id=3)`
  - `(brand_alias='Night Mode', brand_id=5_for_Vivo, feature_id=3)`
- Both junctions inserted normally

The UNIQUE constraint `(brand_alias, brand_id)` permits this — different brand_ids make the rows unique.

---

## 11. Common Mistakes (Anti-Patterns)

These mistakes have actually occurred. Do not repeat.

### 11.1 Inserting raw extraction output as canonicals with invalid categories

❌ **The corruption that prompted Migration 52**: Feature_ids 164–193 were inserted with categories like `"Photo"`, `"Selfie"`, `"Video"` — none of which are in the 18-value ontology. `subcategory` and `description` were NULL. This bypassed the entire ontology governance.

✅ **Prevention**: The CHECK constraints on `ontology_category` and `ui_display_group` now reject these inserts at the DB level. But also — when inserting, populate all metadata fields (subcategory required, description strongly recommended).

### 11.2 Treating brand marketing names as canonicals

❌ Inserting `Nightography`, `Night Sight`, `Night Vision` as separate canonical rows.

✅ One canonical `Night Photography` + four alias rows.

### 11.3 Skipping the alias when canonical name matches brand name

❌ Phone has Apple "Night Mode", canonical is "Night Mode", admin says "no alias needed since the name matches."

✅ Always insert the alias. Brand rename survives gracefully and marketing audit becomes trivial.

### 11.4 Confusing "computational" with "AI" for is_ai_powered

❌ Setting `is_ai_powered = TRUE` for Night Photography (it's multi-frame fusion, not AI).

✅ Reserve `is_ai_powered = TRUE` for ML/neural-net features.

### 11.5 Putting post-capture editing in Core Photography Features

❌ Photo Unblur in `Core Photography Features` because it's "computational".

✅ Photo Unblur in `AI Features` (post-capture). The capture-time vs post-capture line is structural.

### 11.6 Bundling multiple features into one canonical

❌ Canonical `Timelapse (w/ Hyperlapse)` — bundles two distinct features.

✅ Two separate canonicals: `Time-Lapse Video` and `Hyperlapse Video`.

### 11.7 Duplicating canonicals with Unicode variations

❌ Both `Google Lens integration` (id=172) and `Google Lens™ integration` (id=192) as separate canonicals.

✅ One canonical (`Google Lens Integration`). The trademark glyph, if officially used by a brand, goes in the alias `brand_alias` only.

### 11.8 Marketing copy in the description field

❌ description: *"Capture stunning low-light shots with breathtaking clarity using Motorola's revolutionary Night Vision technology powered by AI."*

✅ description: *"Long-exposure low-light capture mode that combines multiple frames for reduced noise and brighter shadows."*

### 11.9 Filling subcategory just to fill it

❌ `Night Photography` with subcategory = `Night Photography` (duplicate of canonical) or `Night` (trivial subset of canonical).

✅ A meaningful grouping label that describes the capability cluster — e.g. `Low Light`, which also groups Long Exposure and Astrophotography under the same queryable cluster.

### 11.10 Mass-inserting without manual review

❌ Pipeline emits 30 staging entries for a phone; admin runs SQL inserting all 30 as canonicals without inspection.

✅ Every new canonical is a deliberate ontology decision. Review the classification table BEFORE generating SQL.

---

## 12. Validation Rules

These rules can be run as queries after seeding to verify consistency.

### 12.1 Hard rules (enforced by DB)

- `ontology_category` must be one of 18 ENUM values (CHECK constraint)
- `ui_display_group` must be one of 9 ENUM values (CHECK constraint)
- `feature_type` must be one of `Photography`, `Videography`, `Both` (CHECK constraint)
- `canonical` is UNIQUE across `lookup_camera_features`
- `subcategory` is NOT NULL across `lookup_camera_features`
- `(brand_alias, brand_id)` is UNIQUE across `lookup_feature_aliases`
- `(model_id, feature_id)` is UNIQUE across `phone_camera_features` (PK)

### 12.2 Soft rules (admin enforces)

- Every canonical SHOULD have a non-NULL `description` (recommended for new entries)
- Every `phone_camera_features` row SHOULD have a corresponding `lookup_feature_aliases` row for that brand × feature pair (the alias rule)
- No `canonical` value SHOULD contain trademark glyphs (`™`, `®`)
- No `canonical` value SHOULD obviously be a brand-specific marketing term — these belong in `lookup_feature_aliases`

### 12.3 Verification queries

```sql
-- Find canonicals missing descriptions
SELECT feature_id, canonical
FROM mobile_specs.lookup_camera_features
WHERE description IS NULL OR description = '';

-- Find junctions missing brand-alias coverage
SELECT pcf.model_id, pcf.feature_id, p.brand_id, f.canonical
FROM mobile_specs.phone_camera_features pcf
JOIN mobile_specs.phones p USING (model_id)
JOIN mobile_specs.lookup_camera_features f USING (feature_id)
LEFT JOIN mobile_specs.lookup_feature_aliases a
    ON a.feature_id = f.feature_id AND a.brand_id = p.brand_id
WHERE a.alias_id IS NULL;

-- Find canonicals that look brand-specific (heuristic)
SELECT feature_id, canonical
FROM mobile_specs.lookup_camera_features
WHERE canonical ~ '(Apple|Samsung|Google|Motorola|Vivo|OnePlus|Xiaomi|Sony|ZEISS|Leica|Hasselblad)'
   OR canonical LIKE '%™%'
   OR canonical LIKE '%®%';
```

---

## 13. The Seeding Workflow Contract

### 13.1 The two-stage workflow

```
┌──────────────────────────────────────────────────────────────────────┐
│ STAGE 1: REVIEW                                                       │
│                                                                       │
│  User → Claude:    [This document] + [Raw camera features for phone] │
│  Claude → User:    Classification review table (markdown)            │
│  User:             Reviews each row, signals edits or approval       │
└──────────────────────────────────────────────────────────────────────┘
                                  │
                                  ▼ approval
┌──────────────────────────────────────────────────────────────────────┐
│ STAGE 2: SQL GENERATION                                              │
│                                                                       │
│  User → Claude:    "Approved, generate SQL" (or with edits)          │
│  Claude → User:    INSERT SQL statements (wrapped in BEGIN/COMMIT)   │
│  User:             Reviews SQL, applies to Supabase                  │
└──────────────────────────────────────────────────────────────────────┘
```

### 13.2 Stage 1 input format (what user provides)

The raw camera features list can be in any of these forms:

**Form A — JSON array (e.g. from `final_merged_json.camera_features`):**

```json
[
  "Night Vision",
  "Macro Vision",
  "Portrait",
  "Ultra-Res",
  "Horizon Lock",
  ...
]
```

**Form B — Plain text list:**

```
Phone: Motorola Edge 50 Fusion (brand: Motorola, model_id: 42)

Features:
- Night Vision
- Macro Vision
- Portrait
- Ultra-Res
- Horizon Lock
...
```

**Form C — Pipeline staging dump (rich format):**

```json
[
  {
    "extracted_value": "Night Vision",
    "field_path": "camera_features",
    "staging_id": 313
  },
  ...
]
```

Claude must recognize all three formats. The essential input is: (1) the brand of the phone, (2) the model_id of the phone, (3) the list of brand-specific feature names.

### 13.3 Stage 1 output format (Claude's review table)

Claude returns a single markdown table with these columns, sorted by `ui_display_group`:

| # | Brand Name (Input) | Action | Canonical (Layer 4) | Ontology Category | UI Group | feature_type | is_ai | Subcategory (Layer 3) | Description |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Night Vision | Alias to existing canonical | Night Photography | Shooting Modes (Photography) | Core Photography Features | Photography | false | Low Light | (existing description) |
| 2 | Ultra-Res | NEW canonical + alias | Ultra-Res | High Resolution | Core Photography Features | Photography | false | Pixel Binning | High-resolution photo mode using pixel binning... |
| 3 | Macro Vision | Alias to existing canonical | Macro Photography | Shooting Modes (Photography) | Core Photography Features | Photography | false | Macro | (existing description) |
| ... | ... | ... | ... | ... | ... | ... | ... | ... | ... |

**The `Action` column** must be one of:
- `Alias to existing canonical` (Case A or B — canonical already exists, only alias INSERT needed)
- `NEW canonical + alias` (Case C — both canonical and alias INSERTs needed)
- `Skip — already aliased for this brand` (alias row already exists, only junction needed)
- `Discard — not a feature` (feature should not be inserted, e.g. wasn't actually a camera feature)
- `Flag for human decision: <reason>` (Claude is uncertain — give reasoning)

**Below the table**, Claude provides:
- Summary counts: X new canonicals, Y new aliases, Z junction inserts
- List of flagged rows requiring human decision
- Any concerns or anomalies

### 13.4 Stage 1 user response

User either:
- Approves: "approved, generate SQL"
- Provides edits: "approved with changes — row 2 category should be X, row 5 description should be Y, ..."
- Rejects specific rows: "discard row 7"

### 13.5 Stage 2 output format (Claude's SQL)

Claude returns SQL in a single transaction:

```sql
BEGIN;

-- =============================================
-- 1. NEW CANONICALS
-- =============================================

INSERT INTO mobile_specs.lookup_camera_features
  (canonical, ontology_category, subcategory, ui_display_group, feature_type, is_ai_powered, description)
VALUES
  ('Ultra-Res', 'High Resolution', 'Pixel Binning', 'Core Photography Features',
   'Photography', false,
   'High-resolution photo mode using pixel binning to capture more detail than the default mode.'),
  -- ... more canonicals
;

-- =============================================
-- 2. ALIASES (brand-specific name → canonical feature_id)
-- =============================================

INSERT INTO mobile_specs.lookup_feature_aliases (feature_id, brand_alias, brand_id)
VALUES
  -- For Motorola (brand_id = 4)
  ((SELECT feature_id FROM mobile_specs.lookup_camera_features WHERE canonical = 'Night Photography'),
   'Night Vision', 4),
  ((SELECT feature_id FROM mobile_specs.lookup_camera_features WHERE canonical = 'Macro Photography'),
   'Macro Vision', 4),
  ((SELECT feature_id FROM mobile_specs.lookup_camera_features WHERE canonical = 'Ultra-Res'),
   'Ultra-Res', 4),
  -- ... more aliases
;

-- =============================================
-- 3. JUNCTION (phone has feature)
-- =============================================

INSERT INTO mobile_specs.phone_camera_features (model_id, feature_id)
VALUES
  -- Motorola Edge 50 Fusion (model_id = 42)
  (42, (SELECT feature_id FROM mobile_specs.lookup_camera_features WHERE canonical = 'Night Photography')),
  (42, (SELECT feature_id FROM mobile_specs.lookup_camera_features WHERE canonical = 'Macro Photography')),
  (42, (SELECT feature_id FROM mobile_specs.lookup_camera_features WHERE canonical = 'Ultra-Res')),
  -- ... more junctions
;

-- =============================================
-- 4. VERIFICATION
-- =============================================

-- Count new rows
SELECT 'Canonicals' AS tbl, COUNT(*) FROM mobile_specs.lookup_camera_features WHERE created_at > NOW() - INTERVAL '1 minute'
UNION ALL
SELECT 'Aliases', COUNT(*) FROM mobile_specs.lookup_feature_aliases WHERE created_at > NOW() - INTERVAL '1 minute'
UNION ALL
SELECT 'Junctions', COUNT(*) FROM mobile_specs.phone_camera_features WHERE created_at > NOW() - INTERVAL '1 minute';

-- Verify no orphan junctions (every junction should have alias for that brand)
SELECT pcf.model_id, pcf.feature_id
FROM mobile_specs.phone_camera_features pcf
JOIN mobile_specs.phones p USING (model_id)
LEFT JOIN mobile_specs.lookup_feature_aliases a
  ON a.feature_id = pcf.feature_id AND a.brand_id = p.brand_id
WHERE p.model_id = 42 AND a.alias_id IS NULL;
-- Expected: 0 rows (every junction has matching alias)

COMMIT;
```

The SQL uses subselects (`SELECT feature_id FROM ... WHERE canonical = '...'`) rather than hardcoded IDs so that the script remains valid regardless of what auto-incremented IDs the new canonicals receive.

---

## 14. Quick Reference Card

```
5 LAYERS:        UI Group (1) → Ontology Category (2) → Subcategory (3) → Canonical (4) → Brand Alias (5)
3 TABLES:        lookup_camera_features | lookup_feature_aliases | phone_camera_features
9 UI GROUPS:     Core Photography Features | Imaging Controls & Raw / Pro Features |
                 Zoom & Stabilization | Location & Metadata | Video Features |
                 Camera Assistance | AI Features | Special Effects & Filters | Hardware Features
18 ONTOLOGY:     (see Section 5)
3 FEATURE_TYPES: Photography | Videography | Both

COLUMN NAMES:    canonical (not feature_name) | ontology_category (not category)

CANONICAL NAMING:   Generic technical descriptor (e.g. "Night Photography").
                    Brand marketing names belong in aliases.

ALIAS RULE:         Always insert (brand_alias, brand_id, → feature_id) for every
                    junction row — even when brand name matches canonical.

CAPTURE-VS-POST:    Decides Core Photography Features vs AI Features for ambiguous features.

WORKFLOW:           Input features → Review table → Approve → SQL → Apply

SAFEGUARDS:         CHECK on ontology_category (18 values), ui_display_group (9 values), feature_type (3 values)
                    UNIQUE on canonical | UNIQUE on (brand_alias, brand_id) | PK on (model_id, feature_id)
```

---

## 15. Scope: What This Document Does NOT Cover

This document covers ONLY the camera features ontology and seeding workflow. Out of scope:

- **`phones` table schema**: model_id, model_name, brand_id, release dates, etc.
- **`phone_cameras` table**: per-lens hardware (sensor size, focal length, aperture as numeric, OIS hardware presence). Cameras as hardware components live there.
- **`chipsets` table**: ISP names, model numbers. Apple Photonic Engine and Snapdragon Sight are chipset features, not in `lookup_camera_features`.
- **`video_capabilities`**: structured video specs (resolution × framerate × HDR). These are numeric capabilities, not boolean features.
- **Pipeline normalization**: How extracted raw text gets matched to canonicals (LOOKUP_CACHE, fuzzy matching, staging queue). Covered by `camera_features_and_new_value_architecture.md`.
- **`lookup_value_staging`**: The HITL queue for normalization mismatches. Covered by pipeline docs.
- **Final commit orchestration**: How `final_merged_json` becomes the actual phone_* tables. Covered by `commit_orchestrator.py` documentation.

For anything in the above list, refer to the relevant pipeline or schema documentation.

---

## 16. Amendments (v2.1): Multi-Brand Seeding Rules

These rules were established during the first multi-brand seeding pass (5 flagship phones across Samsung, Vivo, Apple, Motorola, Google). They refine and, where noted, **override** earlier sections. They are mandatory for all future seeding.

### 16.1 Description is tied to the canonical, never the alias

The `description` lives on the **canonical row only** (`lookup_camera_features.description`). Aliases (`lookup_feature_aliases`) carry **no description**. The product-page hover / "ⓘ" tooltip resolves a phone's brand-specific feature name to its canonical and shows the **canonical's single description**.

Consequence: when Samsung "Nightography", Vivo "Night Mode", Google "Night Sight", and Motorola "Night Vision" all resolve to canonical `Night Photography`, the **same one description** is shown on all four phones — only the displayed name differs. Never write or store a per-brand description. When generating a review file, mark inherited descriptions explicitly (e.g. `description: (inherits Night Photography description)`) so it is obvious no new description text is being introduced.

### 16.2 The shared-canonical principle (the whole point of the ontology)

Different brand names for the **same capability** share **one canonical**; the difference lives only in `brand_alias`. This is the core reason the alias layer exists.

- Same capability, different names → **one canonical, many aliases.** (Nightography / Night Mode / Night Sight / Night Vision → `Night Photography`.)
- **Genuinely different capability → different canonical**, even if the names are similar. Example: `Night Photography` (standard low-light) and a hypothetical `Ultra Night Mode` (extended, stronger low-light) are **two canonicals**, because the capability differs — but they may share the **same subcategory** (`Low Light`) so they cluster together for querying.

Rule of thumb: *names cluster by `subcategory`; capabilities are distinguished by `canonical`.* If two inputs do the same thing, collapse to one canonical regardless of marketing name. If they do measurably different things, split the canonical but keep the shared subcategory where the theme is the same.

### 16.3 Autofocus: technology vs feature (overrides any earlier ambiguity)

Autofocus splits into two homes:

- **AF technologies** — `Phase Detection Autofocus (PDAF)`, `Laser Autofocus (LAF)`, `Dual Pixel AF`, plain `Autofocus`, "Autofocus with Focus Pixels", etc. These describe the **lens/sensor hardware** and belong in the **camera-lenses / hardware table**, NOT in `lookup_camera_features`. **Discard them from camera-feature seeding.**
- **AF features** — `Object Tracking AF` (a.k.a. Auto Focus Tracking, Object-tracking AF) and `Continuous Autofocus` (a.k.a. Continuous AF, Continuous Autofocus Video). These are user-facing **capabilities**, so they ARE camera features. Ontology `Autofocus System`, UI group `Camera Assistance`, `is_ai_powered = false` (unless explicitly ML-driven subject tracking).

When a brand bundles several AF terms in one cell (e.g. "Object-tracking AF / Continuous Autofocus / Super Quad-Pixel AF"), keep only the AF **features** (Object Tracking, Continuous AF) and drop the technology tokens.

### 16.4 OIS / stabilization consistency across brands

If a stabilization capability is seeded for one phone, seed it for **all** phones that have it — do not arbitrarily include it for some brands and omit it for others.

- `OIS` (canonical) — ontology `Stabilization`, subcategory `Optical`, UI `Zoom & Stabilization`, type `Both`, non-AI. Every brand that lists optical stabilization gets an OIS alias. "Auto Image Stabilisation" (Apple) and "Optical Image Stabilisation" (Google) both alias to `OIS`.
- `EIS` (canonical) — subcategory `Electronic`, same UI group.
- `Video Stabilization` (canonical, id 34) — the catch-all for software/marketing-named video stabilization (Super Steady, Ultra-Stabilised Video, Fused/Locked/Active/Cinematic-Pan Video Stabilisation, Advanced Stabilization). Multiple such marketing names from one brand each become a **distinct verbatim alias** on `Video Stabilization`.

### 16.5 Resolution formatting standard

When a brand alias retains resolution qualifiers, **use commas, never slashes**, between multiple resolutions.

- ✅ `Cinematic Video Stabilisation (4K, 1080p, 720p)`
- ❌ `Cinematic Video Stabilisation (4K/1080p/720p)`

A single resolution stays as-is (`Active Video Stabilisation (1080p)`). This applies to alias strings only; canonicals never carry resolutions.

### 16.6 Macro: distinct lenses → distinct canonicals

Macro capture differs by the **lens** that performs it. These are different capabilities and therefore different canonicals, but they **share the subcategory `Macro`**:

| Brand alias example | Canonical | Subcategory | Reasoning |
|---|---|---|---|
| Macro / Macro Mode / Macro Focus / Macro Vision | `Macro Photography` | Macro | Standard macro on the main/dedicated macro path |
| Super Macro | `Super Macro Mode` | Macro | Extreme close-up macro, shorter focusing distance |
| Tele Macro | `Optical Macro` | Macro | Macro performed through the telephoto lens for working distance |
| 48MP Macro (Apple) | `Highres Macro` | Macro | High-resolution macro capture |

Do not collapse these into one canonical. Do keep them in the same subcategory cluster.

### 16.7 Capture-time vs post-capture for AI (reaffirmed, with the editing list)

Per the existing capture-vs-post test (§4.6/§4.7/§9.5), **post-capture AI photo/video editing is always `AI Features`**, never a camera capture group. The following are post-capture and must land in `AI Features` even when a spreadsheet lists them under a "camera" row:

Magic Eraser, Magic Editor, Shadow Eraser, Object Reposition, Sketch-to-Image, AI Remaster, AI Gallery Search, AI Clean Up, AI Object Eraser, Reimagine, Sky Styles, Resize and Move Subjects, Conversational Edits, Photo/Face/Auto Unblur, Best Take, Add Me, Top Shot, Zoom Enhance, Video Boost, Audio Magic Eraser, AI Memory Movie.

Conversely, AI helpers that run **in real time during capture** are `Camera Assistance` (Camera Coach, Auto Frame, Auto Best Take, Center Stage, Frequent Faces, Scene Detection), and AI that runs **in-pipeline at capture** stays in the capture group (`Core Photography Features` / `Video Features`).

Note on **"Auto Enhance"-type features**: an automatic enhancement applied at or immediately after capture with no manual step is treated as a camera/AI feature mapping to canonical `AI Photo Enhance` (ontology `AI Powered Features`). Vague umbrella tokens that merely restate this (e.g. "AI Image processing") are **discarded as duplicates** of the concrete feature.

Note on **gen-image apps**: standalone generative-image applications (Pixel Studio, Image Playground, AI Image Studio, Genmoji) are device-level creative tools. Seed them only if the admin explicitly wants them, mapped to a generic canonical such as `AI Image Generation` under `AI Features`; otherwise discard. Always flag for the admin.

### 16.8 ISP / computational engines

Per §15, ISP and computational-engine names are generally out of scope (they manifest as image-quality features). **Exception by admin decision:** an engine the admin explicitly wants surfaced as a feature (e.g. Apple **Photonic Engine**) may be seeded under `Hardware Features` with `is_ai_powered = true` when it is an ML-driven imaging pipeline the brand markets as a feature. This is an explicit opt-in, not the default — always flag it.

### 16.9 Device-level (non-camera) AI is out of scope

AI features unrelated to camera capture/editing — writing assistants, translation, summarization, battery/thermal/performance AI, system search, voice assistants — are **not** camera features and are **not** seeded into the camera tables. They belong to a separate (future) `ai_features` subsystem. Skip them during camera seeding.

### 16.10 Verbatim per-brand aliases; never merge across brands

Each brand's marketing string is stored **verbatim** as its own alias row, scoped by `brand_id`. Never merge two brands' names into one alias, and never overwrite one brand's alias with another's. Two brands may legitimately share an identical alias string (the `(brand_alias, brand_id)` UNIQUE constraint keeps them distinct by brand). Within a single brand, if the same capability appears under two different marketing strings, each distinct string is its own alias on the shared canonical; exact duplicate strings within a brand are deduplicated.

### 16.11 Review-file format (one field per line)

For admin review, in addition to (or instead of) the §13.3 table, the review may be rendered as **one feature block per value, one field per line**, which is easier to scan on a phone without horizontal scrolling:

```
"<verbatim brand cell value>"
brand alias: <verbatim string stored in lookup_feature_aliases>
canonical: <Layer 4>
subcategory: <Layer 3>
ontology category: <Layer 2>
UI display category: <Layer 1>
description: <canonical description, or "(inherits <Canonical> description)">
is ai powered: Yes | No
action: ALIAS ONLY (id N) | NEW canonical + alias | SKIP (already aliased) | DISCARD | FLAG: <reason>
```

Group blocks by UI display group within each phone. Every input value must appear exactly once; removed values are deleted from the file (not shown) once the admin has confirmed their removal, but during the first review pass discarded values should be shown with `action: DISCARD` and a reason so the admin can confirm.

### 16.12 Junction timing

`phone_camera_features` junction rows require the phone to exist in `mobile_specs.phones` (FK). When seeding canonicals/aliases for phones not yet committed, perform the canonical + alias inserts first (they are model-independent), and defer the junction inserts until the phones are committed. The alias rule (§8) is still satisfied at junction time because the brand aliases already exist.

---

*Document version: 2.1 — Last updated: 2026-06-26 — v2.0 base (Migration 52: 5-layer tree, column renames, 9 UI groups, 18 ontology categories, CASCADE FKs, triggers on all three tables) plus Section 16 multi-brand seeding rules: description-on-canonical, shared-canonical principle, AF technology-vs-feature split, OIS-for-all consistency, comma resolution format, distinct-lens macro canonicals, capture-vs-post AI placement, device-level-AI exclusion, verbatim per-brand aliases, one-field-per-line review format, and junction timing.*
