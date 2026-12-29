/**
 * Production planning is a finite, auditable checklist. It never fabricates art,
 * credits, evidence, sprite frames or an already playable scene.
 *
 * node examples/game-studio/plan-game-assets.mjs manifest.json plan.json
 */
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { reviewGameProduction } from './game-production-qa.mjs'
import { pathToFileURL } from 'node:url'

function entries(value) { return Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : [] }
const profiles = {
  'retro-8bit': ['pixel-art', 'crisp readable sprites, limited palette by scene, original tiles and silhouettes'],
  'retro-16bit': ['pixel-art', 'detailed sprite animation, layered parallax, expressive effects and coherent palette'],
  'stylized-2d': ['illustrated-2d', 'original proportional sprites, consistent shading, expressive motion and distinct collision geometry'],
  'modern-2.5d': ['stylized-3d', 'detailed materials, depth composition, readable silhouettes, separate traversable terrain and lighting'],
  'retro-3d': ['low-poly-3d', 'original low-poly meshes, deliberate texture palette, expressive animation and authentic retro perspective'],
  'classic-3d': ['stylized-3d', 'original rigged characters, textured geometry, baked lighting, expressive animation and coherent scene composition'],
  'cinematic-3d': ['pbr-3d', 'rigged characters, PBR materials, LOD, lighting, camera, navigation and real-time frame-budget checks'],
  'lightweight': ['genre-specific', 'clear typography, readable state, polished original visual feedback'],
}

function qualityProfile(manifest, actors) {
  const production = manifest.production || {}
  const requested = production.qualityProfile
  const normalize = value => String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase()
  const words = normalize([production.targetPlatform, production.visualStyle, manifest.genre].filter(Boolean).join(' '))
  const platformWords = normalize(production.targetPlatform || production.visualStyle || manifest.genre)
  const platforms = [
    [/\b(?:ps5|playstation\s*5)\b/u, 'PlayStation 5', 'cinematic-3d', 'cinematic lighting, PBR materials, polished animation and high-detail environments'],
    [/\b(?:ps2|playstation\s*2)\b/u, 'PlayStation 2', 'classic-3d', 'expressive rigged characters, rich textures and stylized cinematic camera'],
    [/\b(?:ps1|psx|playstation\s*1|playstation)\b/u, 'PlayStation 1', 'retro-3d', 'low-poly silhouettes and original textured environments with deliberate retro perspective'],
    [/\b(?:snes|super nintendo)\b/u, 'SNES', 'retro-16bit', 'rich layered tile art, expressive 16-bit sprite animation and detailed palette'],
    [/\b(?:sega|genesis|mega drive)\b/u, 'Sega Genesis', 'retro-16bit', 'bold contrasted palettes, fast readable motion, distinctive linework and layered parallax'],
    [/\b(?:nes|nintendo entertainment system)\b/u, 'NES', 'retro-8bit', 'crisp pixel-grid sprite animation, limited palettes and readable terrain'],
  ]
  const matched = platforms.find(([pattern]) => pattern.test(platformWords))
  let id = typeof requested === 'string' && Object.hasOwn(profiles,requested) ? requested : undefined
  if (!id) {
    if (matched && ['retro-8bit','retro-16bit'].includes(matched[2]) && /\b(?:remaster|modernizad[oa]|modern[oa])\b/u.test(normalize(production.visualStyle))) id = 'modern-2.5d'
    else if (matched) id = matched[2]
    else if (production.dimension === 3 || /\b(?:3d|aaa|gta 6|gta vi|open world|mundo abierto)\b/u.test(words)) id = 'cinematic-3d'
    else if (/\b(?:2\.5d|remaster|modern|moderno|moderna)\b/u.test(words)) id = 'modern-2.5d'
    else if (/\b16.bit\b/u.test(words)) id = 'retro-16bit'
    else if (/\b8.bit\b/u.test(words)) id = 'retro-8bit'
    else id = actors ? 'stylized-2d' : 'lightweight'
  }
  const [artMode, direction] = profiles[id]
  return { id, ...(matched ? { platform: matched[1] } : {}), artMode, direction: matched && matched[2] === id ? matched[3] : matched ? direction + '; preserve the visual identity and readable mechanics of ' + matched[1] : direction, targetFps: 60, scope: 'quality target, not a certified result' }
}

function item(family, id, animations, owner, media = 'png') {
  return { family, id, media, animations, owner, status: 'pending',
    acceptance: 'original art created; bytes imported; visible in actual gameplay frames; verified against art bible' }
}

/** Return an actionable production plan, not a claim that any resource exists. */
export function planGameAssets(manifest, verifiedAssets = { images: [], audio: [] }) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)
    || typeof manifest.genre !== 'string' || !manifest.genre.trim()) {
    throw new Error('A real game manifest with genre is required before asset production')
  }
  const genre = String(manifest.gameType || manifest.genre).toLowerCase()
  const isShooter = /run.and.gun|shooter|shoot.em.up/u.test(genre)
  const isVersus = /versus.fight|fighting.game|street.fighter|lucha.1v1|combate.1v1|lucha.en.arena|pelea.uno.contra.uno/u.test(genre)
  const isBrawler = !isVersus && /beat.em.up|beat.?em.?up|brawler|double.dragon|street.fight|pelea.{0,9}callej|lucha.{0,9}callej/u.test(genre)
  const isPlatformer = /platform|plataformas|metroidvania/u.test(genre)
  const hasActors = isShooter || isBrawler || isVersus || isPlatformer || /rpg|role.play|top.down.action|open.world|mundo.abierto/u.test(genre)
  const profile = qualityProfile(manifest, hasActors)
  const native = manifest.production?.engine === 'godot'
  const native3D = native && (manifest.production?.dimension === 3 || ['retro-3d','classic-3d','cinematic-3d'].includes(profile.id) || (profile.id === 'modern-2.5d' && manifest.production?.dimension !== 2))
  const nativeProduction = native && manifest.production?.quality !== 'prototype'
  const level = manifest.level && typeof manifest.level === 'object' ? manifest.level : {}
  const authoredLevels = entries(manifest.levels)
  const levels = authoredLevels.length ? authoredLevels : [{ ...level, id: level.id || 'level-1' }]
  const musicAllowed = manifest.audio?.music !== false && manifest.audio?.enabled !== false
  // A production plan names actual engine classes and imported resources; this
  // is a construction contract, never evidence that a scene has been built.
  const runtimeArchitecture = []
  if (nativeProduction && hasActors) {
    const body = native3D ? 'CharacterBody3D' : 'CharacterBody2D'
    const shape = native3D ? 'CollisionShape3D' : 'CollisionShape2D'
    const area = native3D ? 'Area3D' : 'Area2D'
    const ray = native3D ? 'RayCast3D' : 'RayCast2D'
    const animated = native3D ? ['AnimationTree', 'AnimationPlayer'] : ['AnimatedSprite2D', 'AnimationPlayer']
    runtimeArchitecture.push({ role: 'hero', nodeOptions: [[body], animated, [shape], [area]],
      assetRequirements: ['original sprite atlas or rigged mesh', 'idle/run/jump/attack/hurt/death as genre requires', 'authorized original voice and effects .ogg/.wav'],
      checks: ['responsive movement and animation state transitions', 'body collisions separate from damage areas', 'audio triggers during play'] })
    for (const enemy of [...entries(manifest.enemies), ...entries(manifest.bosses)]) {
      runtimeArchitecture.push({ role: 'enemy:' + (enemy.id || 'unnamed'), nodeOptions: [[body, area], animated, [shape], [area, ray]],
        assetRequirements: ['distinct original silhouette and atlas or mesh', 'patrol/detection/attack/hurt/death animations as applicable', 'original or authorized effects'],
        checks: ['behavior state machine', 'predictable ledge/wall detection and counterable attacks', 'distinct visible enemy animations'] })
    }
    for (const [index, world] of levels.entries()) {
      runtimeArchitecture.push({ role: 'world:' + (world.id || 'level-' + (index + 1)),
        nodeOptions: native3D ? [['StaticBody3D','GridMap'],['WorldEnvironment']] : [['TileMapLayer','StaticBody2D'],['Parallax2D']],
        assetRequirements: ['original terrain atlas or 3D environment', 'separate depth/background layers', 'props and clear collision boundaries', ...(musicAllowed ? ['authorized original looping music .ogg/.wav'] : [])],
        checks: ['playable surface distinct from background', 'collision follows visible terrain', 'depth and camera motion', 'level entry, exit and checkpoint'] })
    }
    if (manifest.production?.intro !== false) runtimeArchitecture.push({ role: 'intro',
      nodeOptions: [['VideoStreamPlayer','Control'],['VideoStreamPlayer','AnimationPlayer']],
      assetRequirements: ['rendered .ogv (Ogg Theora) or authored Godot animation; WebM only with verified compatible extension', 'original or authorized music/narration if enabled', 'readable titles and fades'],
      checks: ['plays and advances on target platform', 'skip works', 'transition opens the same playable scene'] })
  }
  const todo = []
  const missing = []
  if (nativeProduction && hasActors && !manifest.production?.artDirection) missing.push('author an original visual art bible before generating assets: palette, silhouette, scene, shading, animation, UI, approved reference')
  const add = (...parts) => { todo.push(item(...parts)) }
  if (hasActors) {
    const locomotion = isVersus ? ['idle','walk','crouch','jump','punch','kick','block','hitstun','knockdown','victory','defeat']
      : isBrawler ? ['idle', 'run', 'jump', 'punch', 'kick', 'grab', 'hurt', 'death']
      : isShooter ? ['idle', 'run', 'jump', 'fall', 'shoot', 'hurt', 'death']
        : isPlatformer ? ['idle', 'run', 'jump', 'fall', 'land', 'hurt', 'death']
          : ['idle', 'move', 'hurt', 'death']
    add('hero', manifest.player?.id || 'hero', [...new Set([...locomotion, ...entries(manifest.player?.motion).map(x=>x.id).filter(Boolean),
      ...(Array.isArray(manifest.player?.states) ? manifest.player.states.filter(x=>typeof x==='string') : [])])], 'art/motion')
    const enemies = entries(manifest.enemies)
    for (const enemy of enemies) add('enemies', enemy.id || 'unnamed-enemy', isVersus ? locomotion : ['move', 'attack', 'hurt', 'death'], 'art/motion')
    if (isVersus && enemies.length === 0) missing.push('define an original versus opponent and full fighting animations')
    if (isVersus) add('fight-hud','round-score',['health','round-timer','round-result','restart'],'ui/qa','godot-scene')
    if (isShooter && enemies.length === 0) missing.push('define enemy types and behaviors')
    if (isBrawler && enemies.length < 3) missing.push('define at least three distinct melee enemy archetypes with behavior and atlases')
    const bosses = entries(manifest.bosses)
    for (const boss of bosses) {
      add('bosses', boss.id || 'unnamed-boss',
        ['idle', 'anticipation', 'attack', 'recover', 'hurt', 'death',
          ...Array.isArray(boss.phases) ? boss.phases : []], 'art/motion')
      for (const attack of entries(boss.attacks)) add('boss-attacks',
        (boss.id || 'boss') + '-' + (attack.id || 'unnamed-attack'),
        ['telegraph', 'emission', 'collision', 'recovery', 'impact-sfx'], 'gameplay/audio')
      if ((isShooter || isBrawler) && entries(boss.attacks).length < 2) missing.push('boss '
        + (boss.id || 'unnamed') + ' needs at least two real attacks with tell and recovery')
    }
    for (const ability of entries(manifest.player?.abilities)) add('abilities',
      ability.id || 'unnamed-ability', ['startup', 'effect', 'cooldown', 'animation', 'audio-trigger'], 'combat/audio')
    if (isShooter && entries(manifest.player?.abilities).length === 0) {
      missing.push('design player abilities with input, damage, cooldown, VFX and sound')
    }
    if ((isShooter || isBrawler) && bosses.length === 0) missing.push('define boss and distinct phases')
    if (isBrawler) {
      for (const combo of entries(manifest.combat?.combos)) add('combat-combos', combo.id || 'unnamed-combo',
        ['input-chain', 'startup', 'active-hitbox', 'hitstop', 'recovery'], 'combat/qa')
      for (const grab of entries(manifest.combat?.grapples)) add('grapples', grab.id || 'unnamed-grapple',
        ['grab', 'hold', 'throw', 'reaction', 'audio-trigger'], 'combat/qa')
      if (entries(manifest.combat?.combos).length < 2 || entries(manifest.combat?.grapples).length < 1)
        missing.push('design two combos and real grab/throw moves with hitboxes and timing')
      if (manifest.combat?.depthAxis !== true || manifest.combat?.knockback !== true)
        missing.push('implement walkable belt depth, knockback and y-sensitive melee collision')
    }
  }
  for (const [index, world] of levels.entries()) {
    const id = world.id || 'level-' + (index + 1)
    const layers = entries(world.layers)
    for (const layer of layers) add('backgrounds', (authoredLevels.length ? id + ':' : '') + (layer.id || 'unnamed-layer'),
      ['parallax', 'lighting'], 'world-design')
    if ((isShooter || isBrawler) && layers.length < 3) missing.push('design at least 3 independently illustrated parallax layers')
    if (nativeProduction && hasActors) {
      const terrainMedia = native3D || profile.id === 'modern-2.5d' ? 'godot-scene' : 'terrain-atlas'
      add('terrain', id, ['walkable-top', 'sides', 'slopes', 'edges', 'hazards'], 'world-art', terrainMedia)
      todo.at(-1).acceptance = 'Visible walkable top and edges clearly distinct from decoration; compare actual level capture at gameplay scale.'
      add('level-geometry', id, ['spawn', 'collision', 'walkable-bounds', 'hazards', 'checkpoint', 'exit'], 'level-design', 'godot-scene')
      todo.at(-1).acceptance = 'Real collision geometry independent of backdrop; prove spawn, traversable boundaries, jumps and exit using native playtest.'
      if (musicAllowed) {
        add('soundtrack', id, ['start', 'loop', 'pause', 'resume', 'transition'], 'audio/qa', 'original-sampled-audio')
        todo.at(-1).acceptance = 'Original or authorized soundtrack assigned to this world; hear it during actual gameplay and check loop and mix.'
      }
    }
  }
  if (isBrawler) {
    for (const zone of entries(level.zones)) add('zones', zone.id || 'unnamed-zone',
      ['backdrop', 'foreground-props', 'lighting', 'camera-transition'], 'world-design')
    if (!Array.isArray(level.zones) || level.zones.length < 2 || !level.belt)
      missing.push('design two distinct street-stage zones and a walkable depth belt')
  }
  if (isShooter) {
    for (const [family, id, animations] of [
      ['weapons', 'primary-weapon', ['idle', 'shoot', 'reload']],
      ['projectiles', 'shot', ['travel', 'impact']],
      ['powers', 'power-up', ['idle', 'activate']],
      ['props', 'interactable-object', ['idle', 'interact']],
      ['effects', 'impact', ['start', 'end']],
      ['effects', 'explosion', ['start', 'end']],
    ]) add(family, id, animations, 'art/motion')
  }
  if (isBrawler) {
    for (const family of ['weapons', 'props', 'effects']) {
      const defaults = family === 'weapons' ? ['bat', 'whip']
        : family === 'props' ? ['breakable-crate', 'pickup'] : ['impact', 'dust', 'knockdown']
      for (const id of defaults) add(family, id, ['idle', 'interact', 'impact'], 'art/motion')
    }
  }
  const cues = Array.isArray(manifest.audio?.cues) ? manifest.audio.cues : []
  for (const cue of cues) add('audio', cue, ['trigger', 'mute', 'mix'], 'audio/qa', 'audio-or-WebAudio')
  if (!cues.length) missing.push('design actual sound effects and runtime cue triggers')
  if ((isShooter || isBrawler) && musicAllowed && !nativeProduction) add('audio', 'music', ['intro', 'loop', 'pause', 'resume'], 'audio/qa', 'audio-or-WebAudio')
  if (todo.length === 0) missing.push('define gameplay and scene assets for the requested genre')
  if (native) {
    const actors = todo.filter(task=>['hero','enemies','bosses'].includes(task.family))
    if (native3D) {
      for (const actor of actors) {
        actor.media='rigged-glb'
        actor.acceptance='Detailed mesh, correct rig and scale, skin weights and animation clips imported; compare rendered gameplay against reference.'
        add('materials', actor.id, ['albedo','normal','roughness','metalness'], '3d-materials','pbr-materials')
        add('animations', actor.id, actor.animations, 'motion/rigging','godot-animation')
      }
      for (const task of todo) {
        if (['backgrounds','zones'].includes(task.family)) task.media='godot-scene'
        if (['props','weapons','projectiles'].includes(task.family)) task.media='glb'
        if (['abilities','powers','effects','boss-attacks'].includes(task.family)) task.media='godot-vfx'
      }
    }
    // A story's explicit intro is a separate playable/timed scene, not a still.
    if (manifest.production.intro !== false && (manifest.production.intro === true || manifest.story?.intro || (nativeProduction && hasActors))) {
      add('cinematics','intro',['storyboard','camera','animation','sound','skip','transition'], 'cinematic-direction','godot-cinematic')
      todo.at(-1).acceptance = 'Play the authored animated intro, permit skipping, and verify it transitions into the same game world.'
      if (musicAllowed) add('soundtrack', 'intro', ['start','mix','transition'], 'audio/qa', 'original-sampled-audio')
    }
    if (nativeProduction && hasActors && musicAllowed) for (const boss of entries(manifest.bosses)) {
      add('soundtrack', 'boss:' + (boss.id || 'unnamed-boss'), ['start','loop','transition'], 'audio/qa', 'original-sampled-audio')
    }
    add('ui','main-menu',['navigation','start','settings','input','responsive-layout'],'ui/ux','godot-scene')
    add('ui','game-hud',['readability','feedback','pause','resume'],'ui/ux','godot-scene')
    for (const task of todo) {
      if (task.media==='audio-or-WebAudio') task.media='original-sampled-audio'
    }
  }
  const art = manifest.art && typeof manifest.art === 'object' ? manifest.art : {}
  const readyImages = new Set(verifiedAssets.images || [])
  const readyAudio = new Set(verifiedAssets.audio || [])
  const reused = new Set()
  for (const task of todo) {
    if (task.media !== 'png' && task.media !== 'audio-or-WebAudio') continue
    let imageId
    if (task.family === 'hero') imageId = art.hero?.imageId
    else {
      const group = art[task.family]
      imageId = Array.isArray(group) ? group.find(entry => entry?.id === task.id)?.imageId : undefined
    }
    const id = task.media === 'png' ? imageId : 'phoenix-audio-' + task.id
    if (typeof id !== 'string' || !(task.media === 'png' ? readyImages : readyAudio).has(id)) continue
    task.status = 'reusable-needs-integration'
    task.acceptance = 'Existing verified media; bind it to gameplay and verify actual drawing or playback'
    reused.add(id)
  }
  return {
    title: manifest.title || 'Untitled game',
    genre,
    qualityProfile: profile,
    runtimeArchitecture,
    stage: 'NOT BUILT — asset production plan',
    tasks: todo,
    existingAssets: { reusable: [...reused], unbound: [...readyImages, ...readyAudio].filter(id => !reused.has(id)) },
    missingDesignDecisions: missing,
    acceptance: ['approved character/art bible used by all roles',
      'every requested hero, enemy, rival or boss animation actually drawn by the engine',
      'required combat moves, powers, objects and level layers have distinct visual identities',
      'animation, collisions, input, audio events and responsive camera exercised in a running game',
      'real browser screenshots at gameplay scale compared with source artwork',
      'publish the real native Godot Web bundle or executable HTML as routed, only after actual gameplay and truthful preflight'],
  }
}

async function main() {
  const [input, output, inventoryPath] = process.argv.slice(2)
  if (!input || !output || (process.argv.length !== 4 && process.argv.length !== 5)) {
    throw new Error('Usage: node examples/game-studio/plan-game-assets.mjs game.json plan.json [assets.json]')
  }
  const raw = await readFile(input, 'utf8')
  const ready = { images: [], audio: [] }
  const invalid = []
  if (inventoryPath) {
    const inventory = JSON.parse(await readFile(inventoryPath, 'utf8'))
    if (!inventory || typeof inventory !== 'object' || Array.isArray(inventory))
      throw new Error('Expected an asset inventory object')
    for (const family of ['images', 'audio']) {
      if (inventory[family] !== undefined && !Array.isArray(inventory[family]))
        throw new Error('Inventory ' + family + ' must be an array')
      for (const item of inventory[family] || []) {
        const id = item?.id, path = item?.path
        if (typeof id !== 'string' || typeof path !== 'string' || !path.trim()
          || /^https?:\/\//iu.test(path) || path.includes('\0')) {
          invalid.push(String(id ?? path ?? 'unnamed'))
          continue
        }
        try {
          const bytes = await readFile(resolve(dirname(resolve(inventoryPath)), path))
          const valid = family === 'images'
            ? bytes.length >= 45 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
              && bytes.includes(Buffer.from('IDAT')) && bytes.includes(Buffer.from('IEND'))
            : bytes.length >= 44 && bytes.length <= 12 * 1024 * 1024
              && ((bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE')
                || bytes.toString('ascii', 0, 4) === 'OggS'
                || bytes.toString('ascii', 0, 3) === 'ID3'
                || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0))
          if (valid) ready[family].push(id)
          else invalid.push(id)
        } catch { invalid.push(id) }
      }
    }
  }
  const manifest = JSON.parse(raw)
  const plan = planGameAssets(manifest, ready)
  plan.productionReview = reviewGameProduction(manifest, plan)
  plan.existingAssets.invalid = invalid
  await writeFile(output, JSON.stringify(plan, null, 2) + '\n', 'utf8')
  process.stdout.write('Game Studio: ' + plan.existingAssets.reusable.length
    + ' reusable assets, ' + plan.existingAssets.unbound.length
    + ' unbound assets, ' + invalid.length + ' invalid; no media generated.\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch(error => { process.stderr.write(String(error) + '\n'); process.exitCode = 1 })
}
