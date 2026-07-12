'use client'

import {
  Monitor, Cpu, Battery, Gauge, Camera, Wifi, Smartphone, Volume2,
  Settings2, MemoryStick, Video, Sparkles, Radio, Fingerprint,
  ShieldCheck, Brain, Plus, Box, Tag,
} from 'lucide-react'
import type { PhoneBlob, CameraBlock } from '@/lib/types'
import { Section, Row, Divider, CAMERA_UI_GROUPS } from './specPrimitives'

function leadingInt(s: unknown): number {
  if (typeof s !== 'string') return 0
  const m = s.match(/\d+/)
  return m ? parseInt(m[0], 10) : 0
}

function CameraSubBlock({ title, block, kind }: {
  title: string
  block: CameraBlock | undefined
  kind: 'main' | 'uw' | 'tele' | 'periscope' | 'front'
}) {
  const b = block ?? ({} as CameraBlock)

  // Optional lenses (telephoto, periscope, ultra-wide) are hidden entirely when
  // the phone doesn't have them — no point showing a block of dashes. Main and
  // front cameras always render (every phone has them). This is different from
  // fixed sections like AI capabilities, which always show even when empty.
  const OPTIONAL: typeof kind[] = ['uw', 'tele', 'periscope']
  if (OPTIONAL.includes(kind)) {
    const hasAnyData = [
      b.sensor_model, b.sensor_type, b.megapixels, b.sensor_size, b.pixel_size,
      b.aperture, b.focal_length, b.fov, b.autofocus_type, b.ois, b.optical_zoom,
    ].some((v) => v !== null && v !== undefined && v !== '')
    if (!hasAnyData) return null
  }

  return (
    <div>
      <Divider />
      <p className="text-[11px] font-medium text-[var(--color-text-muted)] mb-1 uppercase tracking-wide">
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

export function PhoneSpecView({
  spec,
  selectedVariantIndex,
}: {
  spec: PhoneBlob
  selectedVariantIndex?: number
}) {
  const display = spec.display ?? {}
  const proc    = spec.processor_details ?? {}
  const bench   = spec.performance_and_benchmarks ?? {}
  const memoryVariants = spec.memory_variants ?? []
  const body    = spec.body ?? {}
  const cameras = spec.cameras
  const video   = spec.video ?? {}
  const camFeat = spec.camera_features ?? {}
  const battery = spec.battery_and_charging ?? {}
  const audio   = spec.audio ?? {}
  const conn    = spec.connectivity ?? {}
  const network = spec.network ?? {}
  const sensors = spec.sensors ?? {}
  const osSec   = spec.os_and_security ?? {}
  const certs   = spec.certifications ?? {}
  const ai      = spec.ai_features ?? {}
  const extra   = spec.extra_features ?? {}
  const box     = spec.in_the_box ?? {}

  // Resolve the selected variant (ordered base-first, then price — same order
  // as the detail-page selector) and build its ram+storage key so we can show
  // ONLY that variant's memory block.
  const orderedVariants = [...spec.variants].sort((a, b) => {
    if (a.base_variant !== b.base_variant) return a.base_variant ? -1 : 1
    return (a.price_inr ?? 0) - (b.price_inr ?? 0)
  })
  const selVar = selectedVariantIndex !== undefined ? orderedVariants[selectedVariantIndex] : undefined
  const selKey = selVar ? `${leadingInt(selVar.ram)}+${leadingInt(selVar.storage)}` : null

  // Memory section shows only the selected variant. If we can't resolve a
  // selection (e.g. no index passed), fall back to the first memory block.
  const shownMemory = (() => {
    if (memoryVariants.length === 0) return []
    if (selKey !== null) {
      const match = memoryVariants.filter(
        (m) => `${leadingInt(m.ram_capacity)}+${leadingInt(m.storage_capacity)}` === selKey,
      )
      if (match.length > 0) return match
    }
    return [memoryVariants[0]]
  })()

  return (
    <div className="flex flex-col gap-3">
      <Section icon={Tag} title="Brand & Model">
        <Row label="Brand & Model" value={spec.brand_and_model} />
        <Row label="Launch date"   value={spec.launch_date} />
      </Section>

      <Section icon={Smartphone} title="Body">
        <Row label="Dimensions"     value={body.dimensions} />
        <Row label="Weight"         value={body.weight} />
        <Row label="Build"          value={body.build} />
        <Row label="Buttons"        value={body.buttons} />
        <Row label="Colors"         value={body.colors} />
        <Row label="Stylus support" value={body.stylus_support} />
      </Section>

      <Section icon={Monitor} title="Display">
        <Row label="Type"                   value={display.type} />
        <Row label="Color depth"            value={display.color_depth} />
        <Row label="Size"                   value={display.size} />
        <Row label="Aspect Ratio"           value={display.aspect_ratio} />
        <Row label="Resolution"             value={display.resolution} />
        <Row label="ppi"                    value={display.ppi} />
        <Row label="Refresh rate"           value={display.refresh_rate} />
        <Row label="Brightness"             value={display.brightness} />
        <Row label="PWM frequency"          value={display.pwm_frequency} />
        <Row label="Screen to Body Ratio"   value={display.screen_to_body_ratio} />
        <Row label="Screen Shape"           value={display.screen_shape} />
        <Row label="Glass Protection"       value={display.glass_protection} />
        <Row label="Other Display Features" value={display.other_display_features} />
      </Section>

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

      <Section icon={Gauge} title="Performance and Benchmarks">
        <Row label="AnTuTu score"    value={bench.antutu_score} />
        <Row label="Geekbench score" value={bench.geekbench_score} />
        <Row label="3DMark"          value={bench.three_d_mark} />
        <Row label="Cooling System"  value={bench.cooling_system} />
      </Section>

      <Section icon={MemoryStick} title="Memory">
        {shownMemory.length === 0 && <Row label="Memory" value={null} />}
        {shownMemory.map((m, i) => (
          <div key={i}>
            {m.label && (
              <p className="text-[11px] font-medium text-[var(--color-blue-primary)] mb-1 uppercase tracking-wide">
                {String(m.label)}
              </p>
            )}
            <Row label="RAM Capacity"       value={m.ram_capacity} />
            <Row label="RAM type"           value={m.ram_type} />
            <Row label="Virtual RAM"        value={m.virtual_ram} />
            <Row label="RAM frequency"      value={m.ram_frequency} />
            <Row label="Storage Capacity"   value={m.storage_capacity} />
            <Row label="Storage type"       value={m.storage_type} />
            <Row label="Expandable storage" value={m.expandable_storage} />
          </div>
        ))}
      </Section>

      <Section icon={Camera} title="Cameras">
        <Row label="Rear Camera setup"        value={cameras?.rear_camera_setup ?? null} />
        <Row label="Rear Camera Island Shape" value={cameras?.rear_camera_island_shape ?? null} />
        <Row label="Front Camera setup"       value={cameras?.front_camera_setup ?? null} />
        <Row label="Flash"                    value={cameras?.flash ?? null} />
        <CameraSubBlock title="Main Camera"       block={cameras?.main_camera}       kind="main" />
        <CameraSubBlock title="Ultra-wide Camera" block={cameras?.ultra_wide_camera} kind="uw" />
        <CameraSubBlock title="Telephoto Camera"  block={cameras?.telephoto_camera}  kind="tele" />
        <CameraSubBlock title="Periscope Camera"  block={cameras?.periscope_camera}  kind="periscope" />
        <CameraSubBlock title="Front Camera"      block={cameras?.front_camera}      kind="front" />
      </Section>

      <Section icon={Video} title="Video Capabilities">
        <Row label="Rear Camera Video"  value={video.rear_camera_video} />
        <Row label="Slow motion Video"  value={video.slow_motion_video} />
        <Row label="Front Camera Video" value={video.front_camera_video} />
      </Section>

      <Section icon={Sparkles} title="Camera Features">
        {CAMERA_UI_GROUPS.map((g) => (
          <Row key={g} label={g} value={camFeat[g] ?? null} />
        ))}
      </Section>

      <Section icon={Battery} title="Battery and Charging">
        <Row label="Battery Capacity"                value={battery.battery_capacity} />
        <Row label="Type"                            value={battery.type} />
        <Row label="Charger output power"            value={battery.charger_output_power} />
        <Row label="Charging Cable"                  value={battery.charging_cable} />
        <Row label="Wireless charging"               value={battery.wireless_charging} />
        <Row label="Reverse Wired Charging"          value={battery.reverse_wired_charging} />
        <Row label="Reverse Wireless Charging"       value={battery.reverse_wireless_charging} />
        <Row label="Proprietary Charging Technology" value={battery.proprietary_charging_technology} />
        <Row label="Charger Technology"              value={battery.charger_technology} />
        <Row label="Battery and Charging features"   value={battery.battery_and_charging_features} />
      </Section>

      <Section icon={Volume2} title="Audio">
        <Row label="Speakers"              value={audio.speakers} />
        <Row label="Microphones"           value={audio.microphones} />
        <Row label="3.5 mm Headphone jack" value={audio.headphone_jack} />
        <Row label="Audio Codecs"          value={audio.audio_codecs} />
      </Section>

      <Section icon={Wifi} title="Connectivity">
        <Row label="Wi-Fi"                value={conn.wifi} />
        <Row label="Bluetooth Technology" value={conn.bluetooth} />
        <Row label="Location services"    value={conn.location_services} />
        <Row label="NFC"                  value={conn.nfc} />
        <Row label="UWB (Ultra-wideband)" value={conn.uwb} />
        <Row label="IR Blaster"           value={conn.ir_blaster} />
        <Row label="USB"                  value={conn.usb} />
        <Row label="USB features"         value={conn.usb_features} />
      </Section>

      <Section icon={Radio} title="Network">
        <Row label="Number of SIM"     value={network.number_of_sim} />
        <Row label="SIM configuration" value={network.sim_configuration} />
        <Row label="SIM tray Position" value={network.sim_tray_position} />
        <Row label="2G Bands"          value={network.bands_2g} />
        <Row label="3G Bands"          value={network.bands_3g} />
        <Row label="4G Bands"          value={network.bands_4g} />
        <Row label="5G Bands"          value={network.bands_5g} />
        <Row label="Satellite Bands"   value={network.satellite_bands} />
        <Row label="VoLTE"             value={network.volte} />
        <Row label="Vo5G"              value={network.vo5g} />
      </Section>

      <Section icon={Fingerprint} title="Sensors">
        <Row label="Fingerprint Sensor" value={sensors.fingerprint_sensor} />
        <Row label="Other Sensors"      value={sensors.other_sensors} />
      </Section>

      <Section icon={Settings2} title="OS and Security">
        <Row label="Operating System version" value={osSec.operating_system_version} />
        <Row label="UI skin"                   value={osSec.ui_skin} />
        <Row label="Software upgrade policy"   value={osSec.software_upgrade_policy} />
        <Row label="Biometric Security"        value={osSec.biometric_security} />
        <Row label="Device unlock methods"     value={osSec.device_unlock_methods} />
        <Row label="Security features"         value={osSec.security_features} />
      </Section>

      <Section icon={ShieldCheck} title="Certifications">
        <Row label="IP rating"                 value={certs.ip_rating} />
        <Row label="SAR value"                 value={certs.sar_value} />
        <Row label="Widevine support"          value={certs.widevine_support} />
        <Row label="Video certification"       value={certs.video_certification} />
        <Row label="Audio certification"       value={certs.audio_certification} />
        <Row label="BIS certification (India)" value={certs.bis_certification} />
        <Row label="Other certifications"      value={certs.other_certifications} />
      </Section>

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

      <Section icon={Plus} title="Extra Features">
        <Row label="Other features" value={extra.other_features} />
      </Section>

      <Section icon={Box} title="In the Box">
        <Row label="In the box" value={box.in_the_box} />
      </Section>
    </div>
  )
}
