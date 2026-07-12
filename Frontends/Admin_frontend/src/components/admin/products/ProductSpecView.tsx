'use client'

import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { adminApi } from '@/lib/adminApi'
import { reportError } from '@/store/errorStore'
import {
  Package, Loader2, AlertTriangle, Monitor, Cpu, Battery, Gauge,
  Camera, Wifi, Smartphone, Volume2, Settings2, Layers, MemoryStick,
  Video, Sparkles, Radio, Fingerprint, ShieldCheck, Brain, Plus, Box, Tag,
} from 'lucide-react'
import type { ProductItem } from './ProductCard'

// ── Types ──────────────────────────────────────────────────────────────────
// The backend returns every section and every field, with null for empties.
// We render null as "—". Most values arrive pre-formatted (units, Yes/No,
// newline-joined lists). We treat the whole spec loosely as records of
// string|null so we never crash on a missing key.

type Val = string | number | boolean | null

interface CameraBlock {
  front_camera_design?: Val
  sensor_model: Val; sensor_type: Val; megapixels: Val; sensor_size: Val
  pixel_size: Val; aperture: Val; focal_length: Val; fov: Val
  autofocus_type: Val; ois: Val
  zoom_capacity?: Val; optical_zoom?: Val
}

interface ProductSpec {
  model_id: number
  brand_and_model: string | null
  brand: string | null
  model_name: string
  photo: string | null
  launch_date: string | null
  variants: Array<{ ram: Val; storage: Val; price_inr: number | null; base_variant: boolean }>
  body: Record<string, Val>
  display: Record<string, Val>
  processor_details: Record<string, Val>
  performance_and_benchmarks: Record<string, Val>
  memory_variants: Array<Record<string, Val>>
  cameras: {
    rear_camera_setup: Val; rear_camera_island_shape: Val
    front_camera_setup: Val; flash: Val
    main_camera: CameraBlock; ultra_wide_camera: CameraBlock
    telephoto_camera: CameraBlock; periscope_camera: CameraBlock
    front_camera: CameraBlock
  }
  video: Record<string, Val>
  camera_features: Record<string, Val>   // keyed by the 9 UI groups
  battery_and_charging: Record<string, Val>
  audio: Record<string, Val>
  connectivity: Record<string, Val>
  network: Record<string, Val>
  sensors: Record<string, Val>
  os_and_security: Record<string, Val>
  certifications: Record<string, Val>
  ai_features: Record<string, Val>
  extra_features: Record<string, Val>
  in_the_box: Record<string, Val>
}

interface ProductSpecViewProps {
  modelId: number
  product?: ProductItem | null
}

// ── Helpers ────────────────────────────────────────────────────────────────

const DASH = '—'

function fmt(val: Val): string {
  if (val === null || val === undefined || val === '') return DASH
  if (typeof val === 'boolean') return val ? 'Yes' : 'No'
  return String(val)
}

function fmtPrice(inr: number | null): string {
  if (!inr) return DASH
  return `₹${inr.toLocaleString('en-IN')}`
}

// ── Sub-components ─────────────────────────────────────────────────────────

function Section({ icon: Icon, title, children }: {
  icon: React.ElementType; title: string; children: React.ReactNode
}) {
  return (
    <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-xl px-4 py-3.5">
      <div className="flex items-center gap-2 mb-3">
        <Icon className="w-3.5 h-3.5 text-[var(--color-blue-primary)]" />
        <p className="text-[10px] uppercase tracking-widest text-[var(--color-text-disabled)] font-medium">
          {title}
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        {children}
      </div>
    </div>
  )
}

// Row ALWAYS renders, even when empty (value shown as "—"), per requirement:
// the full spec template must always be visible.
function Row({ label, value }: { label: string; value: Val }) {
  const display = fmt(value)
  const isEmpty = display === DASH
  // Multi-line values (newline-joined lists from the backend) render stacked.
  const lines = !isEmpty && display.includes('\n') ? display.split('\n') : null
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-[11px] text-[var(--color-text-muted)] flex-shrink-0">
        {label}
      </span>
      <span className={cn(
        'text-[12px] text-right',
        isEmpty ? 'text-[var(--color-text-disabled)]' : 'text-[var(--color-text-body)]',
      )}>
        {lines
          ? lines.map((ln, i) => <div key={i}>{ln}</div>)
          : display}
      </span>
    </div>
  )
}

function Divider() {
  return <div className="h-px bg-[var(--color-border-subtle)] my-1" />
}

// Render one camera sub-block. Always rendered (so future Telephoto/Periscope
// show as "—" placeholders for phones that lack them), matching the spec sheet.
function CameraSubBlock({ title, block, kind }: {
  title: string
  block: CameraBlock | undefined
  kind: 'main' | 'uw' | 'tele' | 'periscope' | 'front'
}) {
  const b = block ?? ({} as CameraBlock)
  return (
    <div>
      <Divider />
      <p className="text-[10px] font-medium text-[var(--color-text-muted)] mb-1 uppercase tracking-wide">
        {title}
      </p>
      {kind === 'front' && <Row label="Front Camera Design" value={b.front_camera_design ?? null} />}
      <Row label="Sensor Model"   value={b.sensor_model ?? null} />
      <Row label="Sensor type"    value={b.sensor_type ?? null} />
      <Row label="Megapixels"     value={b.megapixels ?? null} />
      <Row label="Sensor size"    value={b.sensor_size ?? null} />
      <Row label="Pixel size"     value={b.pixel_size ?? null} />
      <Row label="Aperture"       value={b.aperture ?? null} />
      <Row label="Focal length"   value={b.focal_length ?? null} />
      <Row label="FOV"            value={b.fov ?? null} />
      {kind === 'main' && <Row label="Zoom Capacity" value={b.zoom_capacity ?? null} />}
      {(kind === 'tele' || kind === 'periscope') && <Row label="Optical Zoom" value={b.optical_zoom ?? null} />}
      <Row label="Autofocus Type" value={b.autofocus_type ?? null} />
      <Row label="OIS"            value={b.ois ?? null} />
    </div>
  )
}

// ── ProductSpecView ────────────────────────────────────────────────────────

export function ProductSpecView({ modelId, product }: ProductSpecViewProps) {
  const [spec, setSpec]       = useState<ProductSpec | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError]     = useState<string | null>(null)

  useEffect(() => {
    setLoading(true)
    setError(null)
    setSpec(null)
    adminApi<ProductSpec>(`/admin/products/${modelId}`)
      .then(setSpec)
      .catch((e) => {
        const parsed = reportError(e, `/admin/products/${modelId}`, { context: 'Products' })
        setError(parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title)
      })
      .finally(() => setLoading(false))
  }, [modelId])

  const headerBrand = spec?.brand ?? product?.brand ?? DASH
  const headerName  = spec?.model_name ?? product?.model_name ?? `Product #${modelId}`

  // Defensive accessors — every section is an object even if backend omitted it.
  const s = spec
  const display  = s?.display ?? {}
  const proc     = s?.processor_details ?? {}
  const bench    = s?.performance_and_benchmarks ?? {}
  const memoryVariants = s?.memory_variants ?? []
  const body     = s?.body ?? {}
  const cameras  = s?.cameras
  const video    = s?.video ?? {}
  const camFeat  = s?.camera_features ?? {}
  const battery  = s?.battery_and_charging ?? {}
  const audio    = s?.audio ?? {}
  const conn     = s?.connectivity ?? {}
  const network  = s?.network ?? {}
  const sensors  = s?.sensors ?? {}
  const osSec    = s?.os_and_security ?? {}
  const certs    = s?.certifications ?? {}
  const ai       = s?.ai_features ?? {}
  const extra    = s?.extra_features ?? {}
  const box      = s?.in_the_box ?? {}

  // The 9 camera-feature UI groups, in spec-sheet order.
  const UI_GROUPS = [
    'Core Photography Features',
    'Imaging Controls & Raw / Pro Features',
    'Zoom & Stabilization',
    'Location & Metadata',
    'Video Features',
    'Camera Assistance',
    'AI Features',
    'Special Effects & Filters',
    'Hardware Features',
  ]

  return (
    <div className="flex flex-col gap-4 h-full">

      {/* Model header */}
      <div className="flex items-center gap-3 flex-shrink-0">
        <div className="w-10 h-10 rounded-xl bg-[var(--color-bg-elevated)] border border-[var(--color-border)] flex items-center justify-center overflow-hidden">
          {spec?.photo
            ? <img src={spec.photo} alt={headerName} className="w-full h-full object-contain" />
            : <Package className="w-5 h-5 text-[var(--color-text-disabled)]" />}
        </div>
        <div>
          <p className="text-base font-semibold text-[var(--color-text-primary)]">
            {spec?.brand_and_model ?? headerName}
          </p>
          <p className="text-xs text-[var(--color-text-disabled)]">
            {headerBrand} · model_id: {modelId}
            {spec?.launch_date ? ` · ${spec.launch_date}` : ''}
          </p>
        </div>
      </div>

      {/* Loading */}
      {loading && (
        <div className="flex-1 flex items-center justify-center gap-2 text-[var(--color-text-muted)]">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span className="text-sm">Loading specs…</span>
        </div>
      )}

      {/* Error */}
      {!loading && error && (
        <div className={cn(
          'flex items-start gap-3 px-4 py-3 rounded-xl',
          'bg-[var(--color-error)]/6 border border-[var(--color-error)]/20',
        )}>
          <AlertTriangle className="w-4 h-4 text-[var(--color-error)] flex-shrink-0 mt-0.5" />
          <p className="text-xs text-[var(--color-error)]">{error}</p>
        </div>
      )}

      {/* Spec sections — full template, every field, in spec-sheet order */}
      {!loading && spec && (
        <div className="flex-1 overflow-y-auto panel-scroll-light flex flex-col gap-3 pr-0.5">

          {/* ── Brand & Model / Launch ──────────────────────────────── */}
          <Section icon={Tag} title="Brand & Model">
            <Row label="Brand & Model" value={spec.brand_and_model} />
            <Row label="Launch date"   value={spec.launch_date} />
          </Section>

          {/* ── Variants & Pricing ──────────────────────────────────── */}
          <Section icon={Layers} title="Variants & Pricing">
            {spec.variants.length === 0 && <Row label="Variants" value={null} />}
            {spec.variants.map((v, i) => (
              <div key={i} className="flex items-baseline justify-between gap-3">
                <span className="text-[11px] text-[var(--color-text-muted)] flex-shrink-0">
                  {fmt(v.ram)} / {fmt(v.storage)}
                  {v.base_variant && (
                    <span className="ml-1.5 text-[10px] text-[var(--color-blue-primary)]">base</span>
                  )}
                </span>
                <span className="text-[12px] text-[var(--color-text-body)]">
                  {fmtPrice(v.price_inr)}
                </span>
              </div>
            ))}
          </Section>

          {/* ── Body ────────────────────────────────────────────────── */}
          <Section icon={Smartphone} title="Body">
            <Row label="Dimensions"     value={body.dimensions} />
            <Row label="Weight"         value={body.weight} />
            <Row label="Build"          value={body.build} />
            <Row label="Buttons"        value={body.buttons} />
            <Row label="Colors"         value={body.colors} />
            <Row label="Stylus support" value={body.stylus_support} />
          </Section>

          {/* ── Display ─────────────────────────────────────────────── */}
          <Section icon={Monitor} title="Display">
            <Row label="Type"                  value={display.type} />
            <Row label="Color depth"           value={display.color_depth} />
            <Row label="Size"                  value={display.size} />
            <Row label="Aspect Ratio"          value={display.aspect_ratio} />
            <Row label="Resolution"            value={display.resolution} />
            <Row label="ppi"                   value={display.ppi} />
            <Row label="Refresh rate"          value={display.refresh_rate} />
            <Row label="Brightness"            value={display.brightness} />
            <Row label="PWM frequency"         value={display.pwm_frequency} />
            <Row label="Screen to Body Ratio"  value={display.screen_to_body_ratio} />
            <Row label="Screen Shape"          value={display.screen_shape} />
            <Row label="Glass Protection"      value={display.glass_protection} />
            <Row label="Other Display Features" value={display.other_display_features} />
          </Section>

          {/* ── Processor details ───────────────────────────────────── */}
          <Section icon={Cpu} title="Processor Details">
            <Row label="CPU chipset"                value={proc.cpu_chipset} />
            <Row label="CPU architecture"           value={proc.cpu_architecture} />
            <Row label="Fabrication node"           value={proc.fabrication_node} />
            <Row label="Number of CPU cores"        value={proc.number_of_cpu_cores} />
            <Row label="Core details"               value={proc.core_details} />
            <Row label="CPU Ultra High performance cores" value={proc.cpu_ultra_high_performance_cores} />
            <Row label="CPU High performance cores" value={proc.cpu_high_performance_cores} />
            <Row label="CPU efficiency cores"       value={proc.cpu_efficiency_cores} />
            <Row label="CPU clock speed"            value={proc.cpu_clock_speed} />
            <Row label="GPU chipset"                value={proc.gpu_chipset} />
            <Row label="GPU cores"                  value={proc.gpu_cores} />
            <Row label="GPU clock speed"            value={proc.gpu_clock_speed} />
            <Row label="NPU details"                value={proc.npu_details} />
            <Row label="NPU TOPS"                   value={proc.npu_tops} />
          </Section>

          {/* ── Performance & Benchmarks ────────────────────────────── */}
          <Section icon={Gauge} title="Performance and Benchmarks">
            <Row label="AnTuTu score"    value={bench.antutu_score} />
            <Row label="Geekbench score" value={bench.geekbench_score} />
            <Row label="3DMark"          value={bench.three_d_mark} />
            <Row label="Cooling System"  value={bench.cooling_system} />
          </Section>

          {/* ── Memory (all variants, stacked, divider between) ──────── */}
          <Section icon={MemoryStick} title="Memory">
            {memoryVariants.length === 0 && <Row label="Memory" value={null} />}
            {memoryVariants.map((m, i) => (
              <div key={i}>
                {i > 0 && <Divider />}
                {m.label && (
                  <p className="text-[10px] font-medium text-[var(--color-blue-primary)] mb-1 uppercase tracking-wide">
                    {String(m.label)}
                  </p>
                )}
                <Row label="RAM Capacity"        value={m.ram_capacity} />
                <Row label="RAM type"            value={m.ram_type} />
                <Row label="Virtual RAM"         value={m.virtual_ram} />
                <Row label="RAM frequency"       value={m.ram_frequency} />
                <Row label="Storage Capacity"    value={m.storage_capacity} />
                <Row label="Storage type"        value={m.storage_type} />
                <Row label="Expandable storage"  value={m.expandable_storage} />
              </div>
            ))}
          </Section>

          {/* ── Cameras ─────────────────────────────────────────────── */}
          <Section icon={Camera} title="Cameras">
            <Row label="Rear Camera setup"        value={cameras?.rear_camera_setup ?? null} />
            <Row label="Rear Camera Island Shape" value={cameras?.rear_camera_island_shape ?? null} />
            <Row label="Front Camera setup"       value={cameras?.front_camera_setup ?? null} />
            <Row label="Flash"                    value={cameras?.flash ?? null} />
            <CameraSubBlock title="Main Camera"        block={cameras?.main_camera}       kind="main" />
            <CameraSubBlock title="Ultra-wide Camera"  block={cameras?.ultra_wide_camera} kind="uw" />
            <CameraSubBlock title="Telephoto Camera"   block={cameras?.telephoto_camera}  kind="tele" />
            <CameraSubBlock title="Periscope Camera"   block={cameras?.periscope_camera}  kind="periscope" />
            <CameraSubBlock title="Front Camera"       block={cameras?.front_camera}      kind="front" />
          </Section>

          {/* ── Video ───────────────────────────────────────────────── */}
          <Section icon={Video} title="Video Capabilities">
            <Row label="Rear Camera Video"  value={video.rear_camera_video} />
            <Row label="Slow motion Video"  value={video.slow_motion_video} />
            <Row label="Front Camera Video" value={video.front_camera_video} />
          </Section>

          {/* ── Camera Features (9 UI groups) ───────────────────────── */}
          <Section icon={Sparkles} title="Camera Features">
            {UI_GROUPS.map((g) => (
              <Row key={g} label={g} value={camFeat[g] ?? null} />
            ))}
          </Section>

          {/* ── Battery and Charging ────────────────────────────────── */}
          <Section icon={Battery} title="Battery and Charging">
            <Row label="Battery Capacity"               value={battery.battery_capacity} />
            <Row label="Type"                           value={battery.type} />
            <Row label="Charger output power"           value={battery.charger_output_power} />
            <Row label="Charging Cable"                 value={battery.charging_cable} />
            <Row label="Wireless charging"              value={battery.wireless_charging} />
            <Row label="Reverse Wired Charging"         value={battery.reverse_wired_charging} />
            <Row label="Reverse Wireless Charging"      value={battery.reverse_wireless_charging} />
            <Row label="Proprietary Charging Technology" value={battery.proprietary_charging_technology} />
            <Row label="Charger Technology"             value={battery.charger_technology} />
            <Row label="Battery and Charging features"  value={battery.battery_and_charging_features} />
          </Section>

          {/* ── Audio ───────────────────────────────────────────────── */}
          <Section icon={Volume2} title="Audio">
            <Row label="Speakers"            value={audio.speakers} />
            <Row label="Microphones"         value={audio.microphones} />
            <Row label="3.5 mm Headphone jack" value={audio.headphone_jack} />
            <Row label="Audio Codecs"        value={audio.audio_codecs} />
          </Section>

          {/* ── Connectivity ────────────────────────────────────────── */}
          <Section icon={Wifi} title="Connectivity">
            <Row label="Wi-Fi"             value={conn.wifi} />
            <Row label="Bluetooth Technology" value={conn.bluetooth} />
            <Row label="Location services" value={conn.location_services} />
            <Row label="NFC"               value={conn.nfc} />
            <Row label="UWB (Ultra-wideband)" value={conn.uwb} />
            <Row label="IR Blaster"        value={conn.ir_blaster} />
            <Row label="USB"               value={conn.usb} />
            <Row label="USB features"      value={conn.usb_features} />
          </Section>

          {/* ── Network ─────────────────────────────────────────────── */}
          <Section icon={Radio} title="Network">
            <Row label="Number of SIM"    value={network.number_of_sim} />
            <Row label="SIM configuration" value={network.sim_configuration} />
            <Row label="SIM tray Position" value={network.sim_tray_position} />
            <Row label="2G Bands"         value={network.bands_2g} />
            <Row label="3G Bands"         value={network.bands_3g} />
            <Row label="4G Bands"         value={network.bands_4g} />
            <Row label="5G Bands"         value={network.bands_5g} />
            <Row label="Satellite Bands"  value={network.satellite_bands} />
            <Row label="VoLTE"            value={network.volte} />
            <Row label="Vo5G"             value={network.vo5g} />
          </Section>

          {/* ── Sensors ─────────────────────────────────────────────── */}
          <Section icon={Fingerprint} title="Sensors">
            <Row label="Fingerprint Sensor" value={sensors.fingerprint_sensor} />
            <Row label="Other Sensors"      value={sensors.other_sensors} />
          </Section>

          {/* ── OS and Security ─────────────────────────────────────── */}
          <Section icon={Settings2} title="OS and Security">
            <Row label="Operating System version" value={osSec.operating_system_version} />
            <Row label="UI skin"                   value={osSec.ui_skin} />
            <Row label="Software upgrade policy"   value={osSec.software_upgrade_policy} />
            <Row label="Biometric Security"        value={osSec.biometric_security} />
            <Row label="Device unlock methods"     value={osSec.device_unlock_methods} />
            <Row label="Security features"         value={osSec.security_features} />
          </Section>

          {/* ── Certifications ──────────────────────────────────────── */}
          <Section icon={ShieldCheck} title="Certifications">
            <Row label="IP rating"            value={certs.ip_rating} />
            <Row label="SAR value"            value={certs.sar_value} />
            <Row label="Widevine support"     value={certs.widevine_support} />
            <Row label="Video certification"  value={certs.video_certification} />
            <Row label="Audio certification"  value={certs.audio_certification} />
            <Row label="BIS certification (India)" value={certs.bis_certification} />
            <Row label="Other certifications" value={certs.other_certifications} />
          </Section>

          {/* ── AI & Smart Features ─────────────────────────────────── */}
          <Section icon={Brain} title="AI & Smart Features">
            <Row label="Proprietary AI Name"     value={ai.proprietary_ai_name} />
            <Row label="AI Processing Type"      value={ai.ai_processing_type} />
            <Row label="AI Core Features"        value={ai.ai_core_features} />
            <Row label="AI Camera Features"      value={ai.ai_camera_features} />
            <Row label="AI Photo Features"       value={ai.ai_photo_features} />
            <Row label="AI Display Features"     value={ai.ai_display_features} />
            <Row label="AI Battery features"     value={ai.ai_battery_features} />
            <Row label="AI Performance Features" value={ai.ai_performance_features} />
            <Row label="AI Audio Features"       value={ai.ai_audio_features} />
            <Row label="AI System Features"      value={ai.ai_system_features} />
          </Section>

          {/* ── Extra Features ──────────────────────────────────────── */}
          <Section icon={Plus} title="Extra Features">
            <Row label="Other features" value={extra.other_features} />
          </Section>

          {/* ── In the box ──────────────────────────────────────────── */}
          <Section icon={Box} title="In the Box">
            <Row label="In the box" value={box.in_the_box} />
          </Section>

        </div>
      )}
    </div>
  )
}
