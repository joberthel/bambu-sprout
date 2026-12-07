<script setup lang="ts">
import type { PlateObject } from './types'
import {
  AlertTriangle,
  Box,
  LayoutGrid,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
} from '@lucide/vue'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Label } from '@/components/ui/label'
import {
  NumberField,
  NumberFieldContent,
  NumberFieldDecrement,
  NumberFieldIncrement,
  NumberFieldInput,
} from '@/components/ui/number-field'
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover'

const props = withDefaults(defineProps<{
  objects: PlateObject[]
  selectedObjectId: string | null
  buildVolume?: { x: number, y: number, z: number }
}>(), {
  buildVolume: () => ({ x: 256, y: 256, z: 256 }),
})

const emit = defineEmits<{
  'update:selectedObjectId': [id: string | null]
  'updateRotation': [payload: { id: string, rotationX: number, rotationY: number, rotationZ: number }]
}>()

const containerRef = ref<HTMLDivElement | null>(null)
const { t } = useI18n()
const webglError = ref<string | null>(null)
const loadingModels = ref(false)
const outOfBoundsWarning = ref(false)

const selectedObject = computed(() =>
  props.objects.find(obj => obj.id === props.selectedObjectId) ?? null,
)

const hasStepObject = computed(() =>
  props.objects.some(obj => /\.(?:step|stp)$/i.test(obj.name)),
)

const totalInstanceCount = computed(() =>
  props.objects.reduce((sum, obj) => sum + Math.max(1, obj.copies), 0),
)

let scene: THREE.Scene | null = null
let camera: THREE.PerspectiveCamera | null = null
let renderer: THREE.WebGLRenderer | null = null
let controls: OrbitControls | null = null
let plateGroup: THREE.Group | null = null
let selectionBoxHelper: THREE.BoxHelper | null = null
let resizeObserver: ResizeObserver | null = null
let animationFrameId: number | null = null
let pointerDownPos: { x: number, y: number } | null = null

const parsedTemplateCache = new Map<File, THREE.Object3D>()
const stlLoader = new STLLoader()
const threeMfLoader = new ThreeMFLoader()
const objLoader = new OBJLoader()
const raycaster = new THREE.Raycaster()

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments || child instanceof THREE.Line) {
      child.geometry?.dispose()
      if (Array.isArray(child.material)) {
        for (const mat of child.material)
          mat.dispose()
      }
      else if (child.material) {
        child.material.dispose()
      }
    }
  })
}

function createStepPlaceholder(): THREE.Object3D {
  const group = new THREE.Group()
  const geometry = new THREE.BoxGeometry(40, 40, 28)
  const material = new THREE.MeshStandardMaterial({
    color: 0x38BDF8,
    roughness: 0.45,
    metalness: 0.1,
    transparent: true,
    opacity: 0.72,
  })
  const mesh = new THREE.Mesh(geometry, material)
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(geometry),
    new THREE.LineBasicMaterial({ color: 0xBAE6FD }),
  )
  group.add(mesh, edges)
  return group
}

async function parseFileToTemplate(file: File): Promise<THREE.Object3D> {
  const cached = parsedTemplateCache.get(file)
  if (cached)
    return cached

  const lower = file.name.toLowerCase()
  let template: THREE.Object3D

  if (lower.endsWith('.step') || lower.endsWith('.stp')) {
    template = createStepPlaceholder()
  }
  else if (lower.endsWith('.stl')) {
    const buffer = await file.arrayBuffer()
    const geometry = stlLoader.parse(buffer)
    geometry.computeVertexNormals()
    const material = new THREE.MeshStandardMaterial({
      color: 0x10B981,
      roughness: 0.45,
      metalness: 0.12,
    })
    template = new THREE.Mesh(geometry, material)
  }
  else if (lower.endsWith('.obj')) {
    const text = await file.text()
    const obj = objLoader.parse(text)
    obj.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.material = new THREE.MeshStandardMaterial({
          color: 0x10B981,
          roughness: 0.45,
          metalness: 0.12,
        })
      }
    })
    template = obj
  }
  else if (lower.endsWith('.3mf')) {
    const buffer = await file.arrayBuffer()
    const loaded = threeMfLoader.parse(buffer)
    loaded.traverse((child) => {
      if (child instanceof THREE.Mesh && !child.material) {
        child.material = new THREE.MeshStandardMaterial({
          color: 0x10B981,
          roughness: 0.45,
          metalness: 0.12,
        })
      }
    })
    template = loaded
  }
  else {
    template = createStepPlaceholder()
  }

  parsedTemplateCache.set(file, template)
  return template
}

function cloneWithOwnMaterials(source: THREE.Object3D, isSelected: boolean, isStep: boolean): THREE.Object3D {
  const cloned = source.clone(true)
  cloned.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      const baseColor = isStep
        ? 0x38BDF8
        : isSelected
          ? 0x34D399
          : 0x10B981
      const mat = new THREE.MeshStandardMaterial({
        color: baseColor,
        emissive: isSelected ? 0x065F46 : 0x000000,
        emissiveIntensity: isSelected ? 0.35 : 0,
        roughness: 0.42,
        metalness: 0.12,
        transparent: isStep,
        opacity: isStep ? 0.72 : 1,
      })
      child.material = mat
      child.castShadow = true
      child.receiveShadow = true
    }
  })
  return cloned
}

function clearPlateGroup(): void {
  if (!plateGroup || !scene)
    return
  if (selectionBoxHelper) {
    scene.remove(selectionBoxHelper)
    selectionBoxHelper.dispose()
    selectionBoxHelper = null
  }
  for (const child of [...plateGroup.children]) {
    plateGroup.remove(child)
    disposeObject3D(child)
  }
}

let rebuildToken = 0

async function rebuildPlateObjects(): Promise<void> {
  const token = ++rebuildToken
  if (!plateGroup || !scene)
    return

  clearPlateGroup()
  outOfBoundsWarning.value = false

  if (props.objects.length === 0)
    return

  loadingModels.value = true
  try {
    interface PreparedInstance {
      objectId: string
      group: THREE.Group
      width: number
      depth: number
      height: number
    }

    const instances: PreparedInstance[] = []

    for (const obj of props.objects) {
      const template = await parseFileToTemplate(obj.file)
      if (token !== rebuildToken)
        return

      const isStep = /\.(?:step|stp)$/i.test(obj.name)
      const isSelected = obj.id === props.selectedObjectId
      const copies = Math.max(1, Math.min(50, Math.round(obj.copies || 1)))

      for (let copyIdx = 0; copyIdx < copies; copyIdx += 1) {
        const wrapper = new THREE.Group()
        wrapper.userData.plateObjectId = obj.id

        const meshClone = cloneWithOwnMaterials(template, isSelected, isStep)
        meshClone.rotation.set(
          THREE.MathUtils.degToRad(obj.rotationX),
          THREE.MathUtils.degToRad(obj.rotationY),
          THREE.MathUtils.degToRad(obj.rotationZ),
        )
        meshClone.updateMatrixWorld(true)

        const box = new THREE.Box3().setFromObject(meshClone)
        const size = new THREE.Vector3()
        const center = new THREE.Vector3()
        box.getSize(size)
        box.getCenter(center)

        // Center horizontally at (0, 0) and rest bottom on Z = 0
        meshClone.position.x -= center.x
        meshClone.position.y -= center.y
        meshClone.position.z -= box.min.z

        wrapper.add(meshClone)
        instances.push({
          objectId: obj.id,
          group: wrapper,
          width: Math.max(1, size.x),
          depth: Math.max(1, size.y),
          height: Math.max(1, size.z),
        })
      }
    }

    if (token !== rebuildToken || !plateGroup || !scene)
      return

    // Shelf / grid packing centered on the 256 x 256 mm bed
    const gap = 8
    const maxRowWidth = Math.max(80, props.buildVolume.x - 16)
    let cursorX = 0
    let cursorY = 0
    let rowDepth = 0

    const placements: Array<{ inst: PreparedInstance, x: number, y: number }> = []
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity

    for (const inst of instances) {
      if (cursorX > 0 && cursorX + inst.width > maxRowWidth) {
        cursorX = 0
        cursorY += rowDepth + gap
        rowDepth = 0
      }

      const cx = cursorX + inst.width / 2
      const cy = cursorY + inst.depth / 2
      placements.push({ inst, x: cx, y: cy })

      minX = Math.min(minX, cx - inst.width / 2)
      maxX = Math.max(maxX, cx + inst.width / 2)
      minY = Math.min(minY, cy - inst.depth / 2)
      maxY = Math.max(maxY, cy + inst.depth / 2)

      cursorX += inst.width + gap
      rowDepth = Math.max(rowDepth, inst.depth)
    }

    const offsetX = Number.isFinite(minX)
      ? (minX + maxX) / 2
      : 0
    const offsetY = Number.isFinite(minY)
      ? (minY + maxY) / 2
      : 0
    const halfBedX = props.buildVolume.x / 2
    const halfBedY = props.buildVolume.y / 2

    let anyOutOfBounds = false
    let firstSelectedGroup: THREE.Group | null = null

    for (const { inst, x, y } of placements) {
      const finalX = x - offsetX
      const finalY = y - offsetY
      inst.group.position.set(finalX, finalY, 0)
      plateGroup.add(inst.group)

      if (
        finalX - inst.width / 2 < -halfBedX
        || finalX + inst.width / 2 > halfBedX
        || finalY - inst.depth / 2 < -halfBedY
        || finalY + inst.depth / 2 > halfBedY
        || inst.height > props.buildVolume.z
      ) {
        anyOutOfBounds = true
      }

      if (inst.objectId === props.selectedObjectId && !firstSelectedGroup)
        firstSelectedGroup = inst.group
    }

    outOfBoundsWarning.value = anyOutOfBounds

    if (firstSelectedGroup) {
      firstSelectedGroup.updateMatrixWorld(true)
      selectionBoxHelper = new THREE.BoxHelper(firstSelectedGroup, 0xF59E0B)
      scene.add(selectionBoxHelper)
    }
  }
  catch (err) {
    webglError.value = err instanceof Error
      ? err.message
      : 'Failed to parse 3D model'
  }
  finally {
    if (token === rebuildToken)
      loadingModels.value = false
  }
}

function initThree(): void {
  const container = containerRef.value
  if (!container)
    return

  try {
    scene = new THREE.Scene()
    scene.background = new THREE.Color(0x0B0F14)

    const width = Math.max(240, container.clientWidth)
    const height = Math.max(220, container.clientHeight)

    camera = new THREE.PerspectiveCamera(42, width / height, 0.5, 2500)
    camera.up.set(0, 0, 1)
    camera.position.set(190, -210, 165)

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setSize(width, height)
    container.appendChild(renderer.domElement)

    controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.08
    controls.target.set(0, 0, 12)
    controls.minDistance = 40
    controls.maxDistance = 650
    controls.maxPolarAngle = Math.PI / 2 - 0.03
    controls.update()

    // Lighting
    const ambient = new THREE.AmbientLight(0xFFFFFF, 0.7)
    const keyLight = new THREE.DirectionalLight(0xFFFFFF, 1.05)
    keyLight.position.set(160, -140, 260)
    const fillLight = new THREE.DirectionalLight(0x93C5FD, 0.45)
    fillLight.position.set(-180, 180, 140)
    scene.add(ambient, keyLight, fillLight)

    // 256 x 256 mm build plate
    const bedGeo = new THREE.PlaneGeometry(props.buildVolume.x, props.buildVolume.y)
    const bedMat = new THREE.MeshStandardMaterial({
      color: 0x151B24,
      roughness: 0.85,
      metalness: 0.1,
    })
    const bedMesh = new THREE.Mesh(bedGeo, bedMat)
    bedMesh.position.z = -0.15
    scene.add(bedMesh)

    const grid = new THREE.GridHelper(props.buildVolume.x, 16, 0x334155, 0x1E293B)
    grid.rotation.x = Math.PI / 2
    scene.add(grid)

    const borderPoints = [
      new THREE.Vector3(-props.buildVolume.x / 2, -props.buildVolume.y / 2, 0.05),
      new THREE.Vector3(props.buildVolume.x / 2, -props.buildVolume.y / 2, 0.05),
      new THREE.Vector3(props.buildVolume.x / 2, props.buildVolume.y / 2, 0.05),
      new THREE.Vector3(-props.buildVolume.x / 2, props.buildVolume.y / 2, 0.05),
    ]
    const borderGeo = new THREE.BufferGeometry().setFromPoints(borderPoints)
    const borderLine = new THREE.LineLoop(
      borderGeo,
      new THREE.LineBasicMaterial({ color: 0x10B981 }),
    )
    scene.add(borderLine)

    plateGroup = new THREE.Group()
    scene.add(plateGroup)

    const canvas = renderer.domElement
    canvas.addEventListener('pointerdown', onCanvasPointerDown)
    canvas.addEventListener('pointerup', onCanvasPointerUp)

    resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry || !renderer || !camera)
        return
      const w = Math.max(200, Math.floor(entry.contentRect.width))
      const h = Math.max(200, Math.floor(entry.contentRect.height))
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setSize(w, h)
    })
    resizeObserver.observe(container)

    const animate = (): void => {
      animationFrameId = requestAnimationFrame(animate)
      controls?.update()
      if (renderer && scene && camera)
        renderer.render(scene, camera)
    }
    animate()
  }
  catch (err) {
    webglError.value = err instanceof Error
      ? err.message
      : t('slicer.plate3d.webglInitFailed')
  }
}

function onCanvasPointerDown(event: PointerEvent): void {
  pointerDownPos = { x: event.clientX, y: event.clientY }
}

function onCanvasPointerUp(event: PointerEvent): void {
  if (!pointerDownPos || !renderer || !camera || !plateGroup)
    return
  const dx = event.clientX - pointerDownPos.x
  const dy = event.clientY - pointerDownPos.y
  pointerDownPos = null
  if (Math.hypot(dx, dy) > 5)
    return

  const rect = renderer.domElement.getBoundingClientRect()
  const ndc = new THREE.Vector2(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  )
  raycaster.setFromCamera(ndc, camera)
  const hits = raycaster.intersectObjects(plateGroup.children, true)
  if (hits.length === 0) {
    emit('update:selectedObjectId', null)
    return
  }

  let current: THREE.Object3D | null = hits[0]!.object
  while (current && !current.userData.plateObjectId)
    current = current.parent

  if (current?.userData.plateObjectId)
    emit('update:selectedObjectId', String(current.userData.plateObjectId))
}

function rotateSelected(axis: 'x' | 'y' | 'z', deltaDeg: number): void {
  const obj = selectedObject.value
  if (!obj)
    return
  const next = {
    id: obj.id,
    rotationX: obj.rotationX,
    rotationY: obj.rotationY,
    rotationZ: obj.rotationZ,
  }
  if (axis === 'x')
    next.rotationX = (next.rotationX + deltaDeg) % 360
  else if (axis === 'y')
    next.rotationY = (next.rotationY + deltaDeg) % 360
  else
    next.rotationZ = (next.rotationZ + deltaDeg) % 360
  emit('updateRotation', next)
}

function resetSelectedRotation(): void {
  const obj = selectedObject.value
  if (!obj)
    return
  emit('updateRotation', {
    id: obj.id,
    rotationX: 0,
    rotationY: 0,
    rotationZ: 0,
  })
}

function setAxisRotation(axis: 'x' | 'y' | 'z', value: number): void {
  const obj = selectedObject.value
  if (!obj || !Number.isFinite(value))
    return
  emit('updateRotation', {
    id: obj.id,
    rotationX: axis === 'x'
      ? value
      : obj.rotationX,
    rotationY: axis === 'y'
      ? value
      : obj.rotationY,
    rotationZ: axis === 'z'
      ? value
      : obj.rotationZ,
  })
}

async function arrangePlate(): Promise<void> {
  if (props.objects.length === 0)
    return
  await rebuildPlateObjects()
  if (camera && controls) {
    camera.position.set(190, -210, 165)
    controls.target.set(0, 0, 12)
    controls.update()
  }
  toast.success(totalInstanceCount.value > 1
    ? 'Build plate arranged'
    : 'Object centered on build plate')
}

watch(
  () => [
    props.objects.map(o => `${o.id}:${o.copies}:${o.rotationX}:${o.rotationY}:${o.rotationZ}:${o.name}`).join('|'),
    props.selectedObjectId,
  ],
  () => {
    void rebuildPlateObjects()
  },
  { immediate: false },
)

onMounted(() => {
  initThree()
  void rebuildPlateObjects()
})

onBeforeUnmount(() => {
  if (animationFrameId !== null)
    cancelAnimationFrame(animationFrameId)
  resizeObserver?.disconnect()
  if (renderer?.domElement) {
    renderer.domElement.removeEventListener('pointerdown', onCanvasPointerDown)
    renderer.domElement.removeEventListener('pointerup', onCanvasPointerUp)
  }
  clearPlateGroup()
  for (const template of parsedTemplateCache.values())
    disposeObject3D(template)
  parsedTemplateCache.clear()
  if (scene)
    disposeObject3D(scene)
  controls?.dispose()
  renderer?.dispose()
  scene = null
  camera = null
  renderer = null
  controls = null
  plateGroup = null
})
</script>

<template>
  <div class="space-y-2.5">
    <div class="relative overflow-hidden rounded-xl border border-border bg-[#0B0F14]">
      <div
        ref="containerRef"
        class="h-64 w-full sm:h-80"
      />

      <!-- Top-left info overlay -->
      <div class="pointer-events-none absolute top-2.5 left-2.5 flex flex-wrap items-center gap-1.5">
        <Badge variant="secondary" class="bg-background/80 text-[10px] backdrop-blur-sm">
          {{ t('slicer.plate3d.buildPlateBadge', { x: buildVolume.x, y: buildVolume.y }) }}
        </Badge>
        <Badge
          v-if="objects.length > 0"
          variant="outline"
          class="border-emerald-500/40 bg-emerald-500/15 text-[10px] text-emerald-300 backdrop-blur-sm"
        >
          {{ totalInstanceCount === 1 ? t('slicer.plate3d.instanceOne') : t('slicer.plate3d.instanceMany', { count: totalInstanceCount }) }}
        </Badge>
        <Badge
          v-if="hasStepObject"
          variant="outline"
          class="border-sky-500/40 bg-sky-500/15 text-[10px] text-sky-200 backdrop-blur-sm"
        >
          {{ t('slicer.plate3d.stepPreviewHint') }}
        </Badge>
      </div>

      <!-- Top-right quick arrange button -->
      <div
        v-if="objects.length > 0 && !webglError"
        class="absolute top-2.5 right-2.5"
      >
        <Button
          type="button"
          variant="secondary"
          size="xs"
          :disabled="loadingModels"
          class="h-7 gap-1.5 border border-border/70 bg-background/85 px-2.5 text-[11px] backdrop-blur-sm hover:bg-background"
          @click="arrangePlate"
        >
          <LayoutGrid class="h-3.5 w-3.5 text-primary" />
          <span>{{ totalInstanceCount > 1 ? t('slicer.plate3d.arrange') : t('slicer.plate3d.center') }}</span>
        </Button>
      </div>

      <!-- Empty plate overlay -->
      <div
        v-if="objects.length === 0 && !webglError"
        class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center"
      >
        <Box class="h-8 w-8 text-muted-foreground/60" />
        <p class="mt-2 text-xs font-medium text-muted-foreground">
          {{ t('slicer.plate3d.emptyHint') }}
        </p>
      </div>

      <!-- Loading overlay -->
      <div
        v-if="loadingModels"
        class="pointer-events-none absolute right-2.5 bottom-2.5 rounded-md bg-background/80 px-2 py-1 text-[11px] text-muted-foreground backdrop-blur-sm"
      >
        {{ t('slicer.plate3d.arranging') }}
      </div>

      <!-- WebGL fallback -->
      <div
        v-if="webglError"
        class="absolute inset-0 flex items-center justify-center bg-background/90 p-4 text-center text-xs text-destructive"
      >
        {{ webglError }}
      </div>
    </div>

    <!-- Out of bounds warning -->
    <Alert
      v-if="outOfBoundsWarning"
      class="border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200"
    >
      <AlertTriangle class="h-4 w-4 text-amber-500" />
      <AlertDescription class="text-xs">
        {{ t('slicer.plate3d.outOfBounds', { x: buildVolume.x, y: buildVolume.y }) }}
      </AlertDescription>
    </Alert>

    <!-- Orientation controls for selected object -->
    <div
      v-if="selectedObject"
      class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card/60 px-3 py-2"
    >
      <div class="min-w-0">
        <p class="truncate text-xs font-medium text-foreground">
          {{ selectedObject.name }}
        </p>
        <p class="text-[11px] tabular-nums text-muted-foreground">
          {{ t('slicer.plate3d.rotationSummary', { x: selectedObject.rotationX, y: selectedObject.rotationY, z: selectedObject.rotationZ }) }}
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-1.5">
        <ButtonGroup>
          <Button
            type="button"
            variant="outline"
            size="xs"
            class="gap-1 text-[11px]"
            @click="rotateSelected('x', 90)"
          >
            <RotateCw class="h-3 w-3" />
            <span>{{ t('slicer.plate3d.rotate90X') }}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            class="gap-1 text-[11px]"
            @click="rotateSelected('y', 90)"
          >
            <RotateCw class="h-3 w-3" />
            <span>{{ t('slicer.plate3d.rotate90Y') }}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            class="gap-1 text-[11px]"
            @click="rotateSelected('z', 90)"
          >
            <RotateCw class="h-3 w-3" />
            <span>{{ t('slicer.plate3d.rotate90Z') }}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            class="gap-1 text-[11px]"
            @click="resetSelectedRotation"
          >
            <RotateCcw class="h-3 w-3" />
            <span>{{ t('common.actions.reset') }}</span>
          </Button>
        </ButtonGroup>

        <Popover>
          <PopoverTrigger as-child>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              class="gap-1 text-[11px]"
            >
              <SlidersHorizontal class="h-3 w-3" />
              <span>{{ t('slicer.plate3d.fine') }}</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent class="w-64 space-y-3" align="end">
            <PopoverHeader>
              <PopoverTitle class="text-xs">
                {{ t('slicer.plate3d.fineRotationTitle') }}
              </PopoverTitle>
            </PopoverHeader>
            <div class="space-y-2">
              <div class="flex items-center justify-between gap-2">
                <Label class="w-10 text-xs">{{ t('slicer.plate3d.xAxis') }}</Label>
                <NumberField
                  :model-value="selectedObject.rotationX"
                  :min="-360"
                  :max="360"
                  :step="5"
                  class="flex-1"
                  @update:model-value="(val) => { if (typeof val === 'number') setAxisRotation('x', val) }"
                >
                  <NumberFieldContent>
                    <NumberFieldDecrement />
                    <NumberFieldInput />
                    <NumberFieldIncrement />
                  </NumberFieldContent>
                </NumberField>
              </div>
              <div class="flex items-center justify-between gap-2">
                <Label class="w-10 text-xs">{{ t('slicer.plate3d.yAxis') }}</Label>
                <NumberField
                  :model-value="selectedObject.rotationY"
                  :min="-360"
                  :max="360"
                  :step="5"
                  class="flex-1"
                  @update:model-value="(val) => { if (typeof val === 'number') setAxisRotation('y', val) }"
                >
                  <NumberFieldContent>
                    <NumberFieldDecrement />
                    <NumberFieldInput />
                    <NumberFieldIncrement />
                  </NumberFieldContent>
                </NumberField>
              </div>
              <div class="flex items-center justify-between gap-2">
                <Label class="w-10 text-xs">{{ t('slicer.plate3d.zAxis') }}</Label>
                <NumberField
                  :model-value="selectedObject.rotationZ"
                  :min="-360"
                  :max="360"
                  :step="5"
                  class="flex-1"
                  @update:model-value="(val) => { if (typeof val === 'number') setAxisRotation('z', val) }"
                >
                  <NumberFieldContent>
                    <NumberFieldDecrement />
                    <NumberFieldInput />
                    <NumberFieldIncrement />
                  </NumberFieldContent>
                </NumberField>
              </div>
            </div>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  </div>
</template>
