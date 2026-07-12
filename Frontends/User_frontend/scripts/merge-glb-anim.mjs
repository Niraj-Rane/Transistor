// Merge a GLB's multiple single-channel animations into ONE clip so model-viewer
// (which plays one clip at a time) animates all targets together.
//
// Why: Blender exports the mascot's eye-blink as two separate per-eye actions
// (Mascot_Eye_LAction / Mascot_Eye_RAction). model-viewer autoplay only plays the
// first, so only one eye blinks. This combines every animation's channels+samplers
// into a single "Blink" clip. The BIN chunk is untouched (samplers are reused).
//
// Run after EVERY re-export of the mascot, then hard-refresh (GLBs cache by URL):
//   node Frontends/User_frontend/scripts/merge-glb-anim.mjs Frontends/User_frontend/public/models/mascot.glb
//   cp Frontends/User_frontend/public/models/mascot.glb Frontends/User_frontend/src/assets/models/Mascot.glb

import { readFileSync, writeFileSync } from 'fs'

const path = process.argv[2]
if (!path) { console.error('usage: node merge-glb-anim.mjs <file.glb>'); process.exit(1) }

const buf = readFileSync(path)
if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('not a GLB')
const total = buf.readUInt32LE(8)
const jsonLen = buf.readUInt32LE(12)
if (buf.readUInt32LE(16) !== 0x4e4f534a) throw new Error('chunk0 not JSON')
const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'))
const binChunk = buf.subarray(20 + jsonLen) // includes its own 8-byte header

if (Array.isArray(json.animations) && json.animations.length >= 2) {
  const channels = [], samplers = []
  for (const anim of json.animations) {
    const base = samplers.length
    for (const s of anim.samplers) samplers.push(s)
    for (const c of anim.channels) channels.push({ ...c, sampler: c.sampler + base })
  }
  json.animations = [{ name: 'Blink', channels, samplers }]
  console.log('merged', '->', JSON.stringify(json.animations))
} else {
  console.log('nothing to merge (', json.animations?.length ?? 0, 'animations )')
}

let newJson = Buffer.from(JSON.stringify(json), 'utf8')
const pad = (4 - (newJson.length % 4)) % 4
if (pad) newJson = Buffer.concat([newJson, Buffer.from(' '.repeat(pad))])

const header = Buffer.alloc(12)
header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4)
const c0 = Buffer.alloc(8)
c0.writeUInt32LE(newJson.length, 0); c0.writeUInt32LE(0x4e4f534a, 4)
const out = Buffer.concat([header, c0, newJson, binChunk])
out.writeUInt32LE(out.length, 8)
writeFileSync(path, out)
console.log('wrote', path, out.length, 'bytes (was', total, ')')
