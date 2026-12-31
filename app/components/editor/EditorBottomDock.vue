<script setup lang="ts">
import {
  type AnnotationItem,
  type AnnotationTool,
  BACKDROP_GRADIENTS,
  BACKDROP_SOLID_SWATCHES,
  type BackdropConfig,
  type BackdropShadow,
  CROP_ASPECT_PRESETS,
  type CropAspectId,
  EDITOR_COLOR_PRESETS,
  EDITOR_REDACT_MODES,
  EDITOR_REDACT_STRENGTHS,
  EDITOR_STEP_STYLES,
  EDITOR_STROKE_SIZES,
  EDITOR_TEXT_STYLES,
  MAX_BACKDROP_PADDING,
  MAX_TEXT_FONT_SIZE,
  MIN_BACKDROP_PADDING,
  MIN_TEXT_FONT_SIZE,
  type MagnifierZoom,
  type RedactMode,
  type SpotlightShape,
  type StepStyleId,
  type TextStyleId,
  isArrowCurved,
} from '~/utils/imageEditor'

const props = defineProps<{
  activeTool: AnnotationTool
  lastFocusTool: 'spotlight' | 'magnifier'
  activeColor: string
  activeOpacity: number
  previousColor: string
  recentColors: string[]
  activeStrokeSize: number
  activeTextSize: number
  activeTextStyle: TextStyleId
  activeStepStyle: StepStyleId
  activeRedactMode: RedactMode
  activeRedactStrength: number
  activeShapeFillTint: boolean
  activeShapeDashed: boolean
  activeShapeCornerRadius: 0 | 6 | 12
  activeSpotlightShape: SpotlightShape
  activeMagnifierZoom: MagnifierZoom
  cropAspect: CropAspectId
  hasCrop: boolean
  canDecreaseStepStart: boolean
  nextStepBadge: number
  backdrop: BackdropConfig
  hasBackdrop: boolean
  backdropPopoverOpen: boolean
  colorPopoverOpen: boolean
  eyedropperActive: boolean
  selectedCount: number
  primarySelectedItem: AnnotationItem | null
}>()

const emit = defineEmits<{
  'select-tool': [tool: AnnotationTool]
  'set-color': [hex: string]
  'set-color-live': [hex: string]
  'commit-recent-color': [hex: string]
  'restore-previous-color': []
  'set-opacity': [opacity: number]
  'set-opacity-live': [opacity: number]
  'toggle-eyedropper': []
  'set-stroke-size': [size: number]
  'set-text-size': [size: number]
  'set-text-style': [style: TextStyleId]
  'set-step-style': [style: StepStyleId]
  'step-next-badge': [delta: 1 | -1]
  'set-redact-mode': [mode: RedactMode]
  'set-redact-strength': [strength: number]
  'toggle-fill-tint': []
  'toggle-dashed': []
  'set-corner-radius': [radius: 0 | 6 | 12]
  'straighten-arrow': []
  'set-spotlight-shape': [shape: SpotlightShape]
  'set-magnifier-zoom': [zoom: MagnifierZoom]
  'apply-crop-aspect': [aspect: CropAspectId]
  'clear-crop': []
  'update-backdrop': [patch: Partial<BackdropConfig>]
  'update-backdrop-live': [patch: Partial<BackdropConfig>]
  'update:backdropPopoverOpen': [open: boolean]
  'update:colorPopoverOpen': [open: boolean]
  'duplicate-selected': []
  'delete-selected': []
}>()

const backdropOpen = computed({
  get: () => props.backdropPopoverOpen,
  set: (v: boolean) => emit('update:backdropPopoverOpen', v),
})

const colorOpen = computed({
  get: () => props.colorPopoverOpen,
  set: (v: boolean) => emit('update:colorPopoverOpen', v),
})

const colorPickerModel = computed({
  get: () => props.activeColor,
  set: (v: string) => emit('set-color-live', v),
})

const hexInputDraft = ref(props.activeColor)
watch(() => props.activeColor, (next) => {
  hexInputDraft.value = next
})

function commitHexInput() {
  let raw = hexInputDraft.value.trim()
  if (raw && !raw.startsWith('#')) raw = `#${raw}`
  if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
    raw = `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`
  }
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) {
    emit('set-color', raw.toLowerCase())
  }
  else {
    hexInputDraft.value = props.activeColor
  }
}

const opacityPercent = computed(() => Math.round(props.activeOpacity * 100))

function handleOpacityInput(event: Event) {
  const val = Number((event.target as HTMLInputElement).value)
  if (Number.isFinite(val)) {
    emit('set-opacity-live', val / 100)
  }
}

function handleOpacityChange(event: Event) {
  const val = Number((event.target as HTMLInputElement).value)
  if (Number.isFinite(val)) {
    emit('set-opacity', val / 100)
  }
}

watch(colorOpen, (isOpen, wasOpen) => {
  if (wasOpen && !isOpen) {
    emit('commit-recent-color', props.activeColor)
  }
})

// UColorPicker caches getBoundingClientRect() via useElementBounding on mount, which
// stays stale after a top-anchored popover finishes animating or shifts height.
function syncColorPickerBounds() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('resize'))
  }
}

const solidBackdropColor = computed({
  get: () => props.backdrop.solidColor,
  set: (v: string) => emit('update-backdrop-live', { solidColor: v }),
})

const backdropPaddingModel = computed({
  get: () => props.backdrop.padding,
  set: (v: number) => emit('update-backdrop-live', { padding: v }),
})

const isFocusTool = computed(() => props.activeTool === 'spotlight' || props.activeTool === 'magnifier')

const focusIcon = computed(() =>
  (isFocusTool.value ? props.activeTool : props.lastFocusTool) === 'magnifier'
    ? 'i-coolicons-zoom-in-round'
    : 'i-coolicons-sun-dim-round',
)

const contextKind = computed<string>(() => {
  if (props.activeTool === 'crop') return 'crop'
  if (props.primarySelectedItem) return props.primarySelectedItem.kind
  if (props.activeTool === 'select') return props.selectedCount > 0 ? 'multi' : 'none'
  return props.activeTool
})

const showContextPill = computed(() => contextKind.value !== 'none')

const showColorControl = computed(() => {
  const k = contextKind.value
  if (k === 'crop' || k === 'spotlight' || k === 'multi') return false
  if (k === 'redact') return props.activeRedactMode === 'solid'
  return true
})

const showOpacityControl = computed(() => {
  const k = contextKind.value
  return ['rect', 'ellipse', 'arrow', 'line', 'pen', 'highlighter', 'step', 'text'].includes(k)
})

const showStrokeSizes = computed(() =>
  ['rect', 'ellipse', 'arrow', 'line', 'pen', 'highlighter', 'step'].includes(contextKind.value),
)

const selectedIsCurvedArrow = computed(() =>
  props.primarySelectedItem
  && (props.primarySelectedItem.kind === 'arrow' || props.primarySelectedItem.kind === 'line')
  && isArrowCurved(props.primarySelectedItem),
)

const BACKDROP_RADII: Array<{ label: string, value: 0 | 12 | 20 }> = [
  { label: 'Sharp', value: 0 },
  { label: 'Soft', value: 12 },
  { label: 'Round', value: 20 },
]

const BACKDROP_SHADOWS: Array<{ label: string, value: BackdropShadow }> = [
  { label: 'Off', value: 'none' },
  { label: 'Soft', value: 'soft' },
  { label: 'Deep', value: 'deep' },
]

const CORNER_RADII: Array<{ label: string, value: 0 | 6 | 12 }> = [
  { label: '0', value: 0 },
  { label: '6', value: 6 },
  { label: '12', value: 12 },
]

const MAGNIFIER_ZOOMS: MagnifierZoom[] = [2, 2.5, 3]
</script>

<template>
  <div class="pointer-events-none fixed inset-x-0 bottom-3.5 z-30 flex flex-col items-center gap-2 px-3">
    <!-- Floating Contextual Options Pill -->
    <div
      v-if="showContextPill"
      class="pointer-events-auto flex max-w-full items-center gap-1.5 overflow-x-auto rounded-lg border border-[var(--tote-border-strong)] bg-[var(--tote-surface)] px-2.5 py-1.5 text-xs"
    >
      <!-- Color Swatch + Artist Color Picker + Eyedropper -->
      <template v-if="showColorControl">
        <UPopover v-model:open="colorOpen" :content="{ side: 'top', align: 'center', sideOffset: 8 }">
          <UTooltip text="Color & eyedropper (I)">
            <button
              type="button"
              class="tote-checker inline-flex size-6 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-sm border border-[var(--tote-border-strong)] p-0.5 transition-opacity hover:opacity-90"
              aria-label="Pick tool color"
              @pointerdown.prevent
            >
              <span
                class="block h-full w-full rounded-[2px] border border-black/15"
                :style="{ backgroundColor: activeColor, opacity: showOpacityControl ? activeOpacity : 1 }"
              />
            </button>
          </UTooltip>

          <template #content>
            <div class="flex w-[224px] flex-col gap-2.5 p-2.5">
              <div @pointerdown.capture="syncColorPickerBounds">
                <UColorPicker
                  v-model="colorPickerModel"
                  format="hex"
                  size="xs"
                  :throttle="30"
                  :ui="{ picker: 'gap-2.5', selector: 'w-[178px] h-[132px]', track: 'h-[132px]' }"
                />
              </div>

              <!-- Slim Checkerboard Opacity Slider -->
              <div v-if="showOpacityControl" class="flex items-center gap-2">
                <div class="tote-checker relative flex h-3.5 flex-1 items-center overflow-hidden rounded-full border border-[var(--tote-border-strong)]">
                  <div
                    class="pointer-events-none absolute inset-0"
                    :style="{ background: `linear-gradient(90deg, transparent 0%, ${activeColor} 100%)` }"
                  />
                  <input
                    type="range"
                    min="10"
                    max="100"
                    step="5"
                    :value="opacityPercent"
                    aria-label="Annotation opacity"
                    class="tote-opacity-range relative z-10 h-3.5 w-full cursor-pointer appearance-none bg-transparent"
                    @input="handleOpacityInput"
                    @change="handleOpacityChange"
                  >
                </div>
                <span class="w-8 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]">
                  {{ opacityPercent }}%
                </span>
              </div>

              <!-- Split New/Previous Swatch + Hex Input + Eyedropper -->
              <div class="flex items-center gap-1.5">
                <div class="tote-checker flex h-6 w-10 shrink-0 overflow-hidden rounded-sm border border-[var(--tote-border-strong)]">
                  <span
                    class="block h-full w-1/2"
                    :style="{ backgroundColor: activeColor, opacity: showOpacityControl ? activeOpacity : 1 }"
                    title="Current color"
                  />
                  <button
                    type="button"
                    class="block h-full w-1/2 cursor-pointer"
                    :style="{ backgroundColor: previousColor }"
                    title="Restore previous color"
                    aria-label="Restore previous color"
                    @click="emit('restore-previous-color')"
                  />
                </div>
                <UInput
                  v-model="hexInputDraft"
                  size="xs"
                  maxlength="7"
                  aria-label="Hex color code"
                  class="min-w-0 flex-1"
                  :ui="{ base: 'font-mono text-[11px] uppercase' }"
                  @keydown.enter.prevent="commitHexInput"
                  @blur="commitHexInput"
                />
                <UTooltip text="Pick color from screenshot (I)">
                  <UButton
                    size="xs"
                    :color="eyedropperActive ? 'primary' : 'neutral'"
                    :variant="eyedropperActive ? 'soft' : 'ghost'"
                    icon="i-coolicons-eyedropper-round"
                    aria-label="Sample color from screenshot"
                    @click="emit('toggle-eyedropper')"
                  />
                </UTooltip>
              </div>

              <!-- Curated Swatches -->
              <div class="flex items-center justify-between gap-1">
                <button
                  v-for="preset in EDITOR_COLOR_PRESETS"
                  :key="preset"
                  type="button"
                  class="size-5 cursor-pointer rounded-xs border transition-transform hover:scale-105"
                  :class="activeColor.toLowerCase() === preset ? 'border-[var(--tote-accent)] ring-1 ring-[var(--tote-accent)]' : 'border-[var(--tote-border-strong)]'"
                  :style="{ backgroundColor: preset }"
                  :aria-label="`Color ${preset}`"
                  @click="emit('set-color', preset)"
                />
              </div>

              <!-- Recent Custom Swatches (shown only when custom colors have been picked) -->
              <div v-if="recentColors.length > 0" class="flex items-center gap-1.5 border-t border-[var(--tote-border)] pt-2">
                <span class="text-[11px] text-[var(--tote-text-muted)]">Recent</span>
                <div class="flex items-center gap-1.5">
                  <button
                    v-for="recentHex in recentColors"
                    :key="recentHex"
                    type="button"
                    class="size-4 cursor-pointer rounded-full border transition-transform hover:scale-110"
                    :class="activeColor.toLowerCase() === recentHex.toLowerCase() ? 'border-[var(--tote-accent)] ring-1 ring-[var(--tote-accent)]' : 'border-[var(--tote-border-strong)]'"
                    :style="{ backgroundColor: recentHex }"
                    :aria-label="`Recent color ${recentHex}`"
                    @click="emit('set-color', recentHex)"
                  />
                </div>
              </div>
            </div>
          </template>
        </UPopover>

        <span
          v-if="eyedropperActive"
          class="rounded-xs bg-[var(--tote-accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--tote-accent-text)]"
        >
          Pick color
        </span>

        <div class="h-3.5 w-px shrink-0 bg-[var(--tote-border)]" />
      </template>

      <!-- Stroke Sizes (S/M/L) -->
      <div v-if="showStrokeSizes" class="flex items-center gap-0.5">
        <UButton
          v-for="sz in EDITOR_STROKE_SIZES"
          :key="sz.id"
          size="xs"
          :color="activeStrokeSize === sz.value ? 'primary' : 'neutral'"
          :variant="activeStrokeSize === sz.value ? 'soft' : 'ghost'"
          class="px-1.5 font-mono text-[11px]"
          @click="emit('set-stroke-size', sz.value)"
        >
          {{ sz.label }}
        </UButton>
      </div>

      <!-- Rect / Ellipse options -->
      <template v-if="contextKind === 'rect' || contextKind === 'ellipse'">
        <div class="h-3.5 w-px shrink-0 bg-[var(--tote-border)]" />
        <UButton
          size="xs"
          :color="activeShapeFillTint ? 'primary' : 'neutral'"
          :variant="activeShapeFillTint ? 'soft' : 'ghost'"
          class="px-2 text-[11px]"
          @click="emit('toggle-fill-tint')"
        >
          Tint
        </UButton>
        <UButton
          size="xs"
          :color="activeShapeDashed ? 'primary' : 'neutral'"
          :variant="activeShapeDashed ? 'soft' : 'ghost'"
          class="px-2 text-[11px]"
          @click="emit('toggle-dashed')"
        >
          Dashed
        </UButton>
        <template v-if="contextKind === 'rect'">
          <div class="h-3.5 w-px shrink-0 bg-[var(--tote-border)]" />
          <span class="text-[11px] text-[var(--tote-text-muted)]">Radius</span>
          <div class="flex items-center gap-0.5">
            <UButton
              v-for="r in CORNER_RADII"
              :key="r.value"
              size="xs"
              :color="activeShapeCornerRadius === r.value ? 'primary' : 'neutral'"
              :variant="activeShapeCornerRadius === r.value ? 'soft' : 'ghost'"
              class="px-1.5 font-mono text-[11px] tabular-nums"
              @click="emit('set-corner-radius', r.value)"
            >
              {{ r.label }}
            </UButton>
          </div>
        </template>
      </template>

      <!-- Arrow / Line options -->
      <template v-if="contextKind === 'arrow' || contextKind === 'line'">
        <div class="h-3.5 w-px shrink-0 bg-[var(--tote-border)]" />
        <UButton
          size="xs"
          :color="activeShapeDashed ? 'primary' : 'neutral'"
          :variant="activeShapeDashed ? 'soft' : 'ghost'"
          class="px-2 text-[11px]"
          @click="emit('toggle-dashed')"
        >
          Dashed
        </UButton>
        <UButton
          v-if="selectedIsCurvedArrow"
          size="xs"
          color="neutral"
          variant="ghost"
          class="px-2 text-[11px]"
          @click="emit('straighten-arrow')"
        >
          Straighten
        </UButton>
      </template>

      <!-- Step Badge styles & start number -->
      <template v-if="contextKind === 'step'">
        <div class="h-3.5 w-px shrink-0 bg-[var(--tote-border)]" />
        <div class="flex items-center gap-0.5">
          <UButton
            v-for="st in EDITOR_STEP_STYLES"
            :key="st.id"
            size="xs"
            :color="activeStepStyle === st.id ? 'primary' : 'neutral'"
            :variant="activeStepStyle === st.id ? 'soft' : 'ghost'"
            class="px-2 text-[11px]"
            @click="emit('set-step-style', st.id)"
          >
            {{ st.label }}
          </UButton>
        </div>
        <div class="h-3.5 w-px shrink-0 bg-[var(--tote-border)]" />
        <span class="text-[11px] text-[var(--tote-text-muted)]">Next</span>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-coolicons-minus-round"
          :disabled="!canDecreaseStepStart"
          aria-label="Decrease step start"
          @click="emit('step-next-badge', -1)"
        />
        <span class="min-w-[20px] text-center font-mono text-[11px] tabular-nums text-[var(--tote-text)]">
          {{ nextStepBadge }}
        </span>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-coolicons-plus-round"
          aria-label="Increase step start"
          @click="emit('step-next-badge', 1)"
        />
      </template>

      <!-- Text controls -->
      <template v-if="contextKind === 'text'">
        <div class="flex items-center gap-0.5">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-minus-round"
            :disabled="activeTextSize <= MIN_TEXT_FONT_SIZE"
            aria-label="Smaller text"
            @pointerdown.prevent
            @click="emit('set-text-size', activeTextSize - 4)"
          />
          <span class="min-w-[34px] text-center font-mono text-[11px] tabular-nums text-[var(--tote-text)]">
            {{ activeTextSize }}px
          </span>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-plus-round"
            :disabled="activeTextSize >= MAX_TEXT_FONT_SIZE"
            aria-label="Larger text"
            @pointerdown.prevent
            @click="emit('set-text-size', activeTextSize + 4)"
          />
        </div>
        <div class="h-3.5 w-px shrink-0 bg-[var(--tote-border)]" />
        <div class="flex items-center gap-0.5">
          <UButton
            v-for="style in EDITOR_TEXT_STYLES"
            :key="style.id"
            size="xs"
            :color="activeTextStyle === style.id ? 'primary' : 'neutral'"
            :variant="activeTextStyle === style.id ? 'soft' : 'ghost'"
            class="px-2 text-[11px]"
            :style="{ fontFamily: style.fontFamily }"
            @pointerdown.prevent
            @click="emit('set-text-style', style.id)"
          >
            {{ style.label }}
          </UButton>
        </div>
      </template>

      <!-- Unified Redact modes -->
      <template v-if="contextKind === 'redact'">
        <div class="flex items-center gap-0.5">
          <UButton
            v-for="mode in EDITOR_REDACT_MODES"
            :key="mode.id"
            size="xs"
            :color="activeRedactMode === mode.id ? 'primary' : 'neutral'"
            :variant="activeRedactMode === mode.id ? 'soft' : 'ghost'"
            class="px-2 text-[11px]"
            @click="emit('set-redact-mode', mode.id)"
          >
            {{ mode.label }}
          </UButton>
        </div>
        <template v-if="activeRedactMode !== 'solid'">
          <div class="h-3.5 w-px shrink-0 bg-[var(--tote-border)]" />
          <span class="text-[11px] text-[var(--tote-text-muted)]">Strength</span>
          <div class="flex items-center gap-0.5">
            <UButton
              v-for="str in EDITOR_REDACT_STRENGTHS"
              :key="str.id"
              size="xs"
              :color="activeRedactStrength === str.value ? 'primary' : 'neutral'"
              :variant="activeRedactStrength === str.value ? 'soft' : 'ghost'"
              class="px-1.5 font-mono text-[11px]"
              @click="emit('set-redact-strength', str.value)"
            >
              {{ str.label }}
            </UButton>
          </div>
        </template>
      </template>

      <!-- Focus modes (Spotlight / Magnifier) -->
      <template v-if="contextKind === 'spotlight' || contextKind === 'magnifier'">
        <div class="flex items-center gap-0.5">
          <UButton
            size="xs"
            :color="contextKind === 'spotlight' ? 'primary' : 'neutral'"
            :variant="contextKind === 'spotlight' ? 'soft' : 'ghost'"
            icon="i-coolicons-sun-dim-round"
            class="px-2 text-[11px]"
            @click="emit('select-tool', 'spotlight')"
          >
            Spotlight
          </UButton>
          <UButton
            size="xs"
            :color="contextKind === 'magnifier' ? 'primary' : 'neutral'"
            :variant="contextKind === 'magnifier' ? 'soft' : 'ghost'"
            icon="i-coolicons-zoom-in-round"
            class="px-2 text-[11px]"
            @click="emit('select-tool', 'magnifier')"
          >
            Magnifier
          </UButton>
        </div>
        <div class="h-3.5 w-px shrink-0 bg-[var(--tote-border)]" />
        <template v-if="contextKind === 'spotlight'">
          <UButton
            size="xs"
            :color="activeSpotlightShape === 'rect' ? 'primary' : 'neutral'"
            :variant="activeSpotlightShape === 'rect' ? 'soft' : 'ghost'"
            class="px-2 text-[11px]"
            @click="emit('set-spotlight-shape', 'rect')"
          >
            Rect
          </UButton>
          <UButton
            size="xs"
            :color="activeSpotlightShape === 'ellipse' ? 'primary' : 'neutral'"
            :variant="activeSpotlightShape === 'ellipse' ? 'soft' : 'ghost'"
            class="px-2 text-[11px]"
            @click="emit('set-spotlight-shape', 'ellipse')"
          >
            Oval
          </UButton>
        </template>
        <template v-else>
          <span class="text-[11px] text-[var(--tote-text-muted)]">Zoom</span>
          <UButton
            v-for="z in MAGNIFIER_ZOOMS"
            :key="z"
            size="xs"
            :color="activeMagnifierZoom === z ? 'primary' : 'neutral'"
            :variant="activeMagnifierZoom === z ? 'soft' : 'ghost'"
            class="px-1.5 font-mono text-[11px] tabular-nums"
            @click="emit('set-magnifier-zoom', z)"
          >
            {{ z }}×
          </UButton>
        </template>
      </template>

      <!-- Interactive Crop controls -->
      <template v-if="contextKind === 'crop'">
        <div class="flex items-center gap-0.5">
          <UButton
            v-for="preset in CROP_ASPECT_PRESETS"
            :key="preset.id"
            size="xs"
            :color="cropAspect === preset.id ? 'primary' : 'neutral'"
            :variant="cropAspect === preset.id ? 'soft' : 'ghost'"
            class="px-2 font-mono text-[11px] tabular-nums"
            @click="emit('apply-crop-aspect', preset.id)"
          >
            {{ preset.label }}
          </UButton>
        </div>
        <div class="h-3.5 w-px shrink-0 bg-[var(--tote-border)]" />
        <UButton
          v-if="hasCrop"
          size="xs"
          color="neutral"
          variant="ghost"
          class="px-2 text-[11px]"
          @click="emit('clear-crop')"
        >
          Reset
        </UButton>
        <UButton
          size="xs"
          color="primary"
          variant="soft"
          class="px-2 text-[11px]"
          @click="emit('select-tool', 'select')"
        >
          Done
        </UButton>
      </template>

      <!-- Selection actions (Duplicate / Delete) -->
      <template v-if="selectedCount > 0 && contextKind !== 'crop'">
        <div class="h-3.5 w-px shrink-0 bg-[var(--tote-border)]" />
        <span v-if="selectedCount > 1" class="font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]">
          {{ selectedCount }} selected
        </span>
        <UTooltip text="Duplicate (Ctrl+D)">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-copy-round"
            aria-label="Duplicate selected"
            @click="emit('duplicate-selected')"
          />
        </UTooltip>
        <UTooltip text="Delete (Del)">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-trash-round"
            aria-label="Delete selected"
            @click="emit('delete-selected')"
          />
        </UTooltip>
      </template>
    </div>

    <!-- Floating Primary Bottom Tool Dock -->
    <nav
      aria-label="Screenshot editor tools"
      class="pointer-events-auto flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-[var(--tote-border-strong)] bg-[var(--tote-surface)] p-1"
    >
      <UTooltip text="Select & move (V)">
        <UButton
          size="xs"
          :color="activeTool === 'select' ? 'primary' : 'neutral'"
          :variant="activeTool === 'select' ? 'soft' : 'ghost'"
          icon="i-coolicons-cursor-round"
          aria-label="Select & move"
          :aria-pressed="activeTool === 'select'"
          @click="emit('select-tool', 'select')"
        />
      </UTooltip>

      <div class="mx-0.5 h-4 w-px shrink-0 bg-[var(--tote-border)]" />

      <UTooltip text="Rectangle (R)">
        <UButton
          size="xs"
          :color="activeTool === 'rect' ? 'primary' : 'neutral'"
          :variant="activeTool === 'rect' ? 'soft' : 'ghost'"
          icon="i-coolicons-square-round"
          aria-label="Rectangle"
          :aria-pressed="activeTool === 'rect'"
          @click="emit('select-tool', 'rect')"
        />
      </UTooltip>
      <UTooltip text="Circle / ellipse (O)">
        <UButton
          size="xs"
          :color="activeTool === 'ellipse' ? 'primary' : 'neutral'"
          :variant="activeTool === 'ellipse' ? 'soft' : 'ghost'"
          icon="i-coolicons-circle-round"
          aria-label="Circle or ellipse"
          :aria-pressed="activeTool === 'ellipse'"
          @click="emit('select-tool', 'ellipse')"
        />
      </UTooltip>
      <UTooltip text="Arrow (A), drag midpoint to curve">
        <UButton
          size="xs"
          :color="activeTool === 'arrow' ? 'primary' : 'neutral'"
          :variant="activeTool === 'arrow' ? 'soft' : 'ghost'"
          icon="i-coolicons-arrow-up-right-round"
          aria-label="Arrow"
          :aria-pressed="activeTool === 'arrow'"
          @click="emit('select-tool', 'arrow')"
        />
      </UTooltip>
      <UTooltip text="Line (L)">
        <UButton
          size="xs"
          :color="activeTool === 'line' ? 'primary' : 'neutral'"
          :variant="activeTool === 'line' ? 'soft' : 'ghost'"
          icon="i-coolicons-minus-round"
          aria-label="Line"
          :aria-pressed="activeTool === 'line'"
          @click="emit('select-tool', 'line')"
        />
      </UTooltip>

      <div class="mx-0.5 h-4 w-px shrink-0 bg-[var(--tote-border)]" />

      <UTooltip text="Freehand pen (P)">
        <UButton
          size="xs"
          :color="activeTool === 'pen' ? 'primary' : 'neutral'"
          :variant="activeTool === 'pen' ? 'soft' : 'ghost'"
          icon="i-coolicons-pencil-round"
          aria-label="Freehand pen"
          :aria-pressed="activeTool === 'pen'"
          @click="emit('select-tool', 'pen')"
        />
      </UTooltip>
      <UTooltip text="Highlighter (H)">
        <UButton
          size="xs"
          :color="activeTool === 'highlighter' ? 'primary' : 'neutral'"
          :variant="activeTool === 'highlighter' ? 'soft' : 'ghost'"
          icon="i-coolicons-highlighter-round"
          aria-label="Highlighter"
          :aria-pressed="activeTool === 'highlighter'"
          @click="emit('select-tool', 'highlighter')"
        />
      </UTooltip>

      <div class="mx-0.5 h-4 w-px shrink-0 bg-[var(--tote-border)]" />

      <UTooltip text="Step badge (N)">
        <UButton
          size="xs"
          :color="activeTool === 'step' ? 'primary' : 'neutral'"
          :variant="activeTool === 'step' ? 'soft' : 'ghost'"
          icon="i-coolicons-circle-dot-round"
          aria-label="Step badge"
          :aria-pressed="activeTool === 'step'"
          @click="emit('select-tool', 'step')"
        >
          <span class="font-mono text-[11px] tabular-nums">{{ nextStepBadge }}</span>
        </UButton>
      </UTooltip>
      <UTooltip text="Text label (T)">
        <UButton
          size="xs"
          :color="activeTool === 'text' ? 'primary' : 'neutral'"
          :variant="activeTool === 'text' ? 'soft' : 'ghost'"
          icon="i-coolicons-text-round"
          aria-label="Text label"
          :aria-pressed="activeTool === 'text'"
          @click="emit('select-tool', 'text')"
        />
      </UTooltip>

      <div class="mx-0.5 h-4 w-px shrink-0 bg-[var(--tote-border)]" />

      <UTooltip text="Redact: blur / pixelate / solid (X)">
        <UButton
          size="xs"
          :color="activeTool === 'redact' ? 'primary' : 'neutral'"
          :variant="activeTool === 'redact' ? 'soft' : 'ghost'"
          icon="i-coolicons-eye-off-round"
          aria-label="Redact"
          :aria-pressed="activeTool === 'redact'"
          @click="emit('select-tool', 'redact')"
        />
      </UTooltip>
      <UTooltip text="Focus: spotlight (S) & magnifier (M)">
        <UButton
          size="xs"
          :color="isFocusTool ? 'primary' : 'neutral'"
          :variant="isFocusTool ? 'soft' : 'ghost'"
          :icon="focusIcon"
          aria-label="Focus tools"
          :aria-pressed="isFocusTool"
          @click="emit('select-tool', isFocusTool ? activeTool : lastFocusTool)"
        />
      </UTooltip>

      <div class="mx-0.5 h-4 w-px shrink-0 bg-[var(--tote-border)]" />

      <UTooltip text="Crop (C)">
        <UButton
          size="xs"
          :color="activeTool === 'crop' || hasCrop ? 'primary' : 'neutral'"
          :variant="activeTool === 'crop' ? 'soft' : 'ghost'"
          icon="i-coolicons-crop-round"
          aria-label="Crop"
          :aria-pressed="activeTool === 'crop'"
          @click="emit('select-tool', 'crop')"
        />
      </UTooltip>

      <UPopover v-model:open="backdropOpen" :content="{ side: 'top', align: 'center', sideOffset: 8 }">
        <UTooltip text="Backdrop & framing (B)">
          <UButton
            size="xs"
            :color="hasBackdrop ? 'primary' : 'neutral'"
            :variant="hasBackdrop ? 'soft' : 'ghost'"
            icon="i-coolicons-frame-round"
            aria-label="Screenshot backdrop"
            :aria-pressed="hasBackdrop"
          />
        </UTooltip>

        <template #content>
          <div class="flex w-[276px] flex-col gap-3 p-3 text-xs">
            <div class="flex items-center justify-between">
              <span class="font-semibold text-[var(--tote-text)]">Backdrop</span>
              <button
                v-if="hasBackdrop"
                type="button"
                class="cursor-pointer text-[11px] text-[var(--tote-text-muted)] hover:text-[var(--tote-text)]"
                @click="emit('update-backdrop', { kind: 'none' })"
              >
                Remove
              </button>
            </div>

            <div class="grid grid-cols-4 gap-1">
              <UButton
                size="xs"
                :color="backdrop.kind === 'none' ? 'primary' : 'neutral'"
                :variant="backdrop.kind === 'none' ? 'soft' : 'outline'"
                class="justify-center"
                @click="emit('update-backdrop', { kind: 'none' })"
              >
                None
              </UButton>
              <UButton
                size="xs"
                :color="backdrop.kind === 'blur' ? 'primary' : 'neutral'"
                :variant="backdrop.kind === 'blur' ? 'soft' : 'outline'"
                class="justify-center"
                @click="emit('update-backdrop', { kind: 'blur' })"
              >
                Blur
              </UButton>
              <UButton
                size="xs"
                :color="backdrop.kind === 'auto' ? 'primary' : 'neutral'"
                :variant="backdrop.kind === 'auto' ? 'soft' : 'outline'"
                class="justify-center"
                @click="emit('update-backdrop', { kind: 'auto' })"
              >
                Auto
              </UButton>
              <UButton
                size="xs"
                :color="backdrop.kind === 'solid' ? 'primary' : 'neutral'"
                :variant="backdrop.kind === 'solid' ? 'soft' : 'outline'"
                class="justify-center"
                @click="emit('update-backdrop', { kind: 'solid' })"
              >
                Solid
              </UButton>
            </div>

            <div class="grid grid-cols-4 gap-1.5">
              <UTooltip v-for="grad in BACKDROP_GRADIENTS" :key="grad.id" :text="grad.label">
                <button
                  type="button"
                  class="h-8 w-full cursor-pointer rounded-sm border transition-transform hover:scale-[1.03]"
                  :class="backdrop.kind === 'gradient' && backdrop.gradientId === grad.id
                    ? 'border-[var(--tote-accent)] ring-1 ring-[var(--tote-accent)]'
                    : 'border-[var(--tote-border-strong)]'"
                  :style="{ background: grad.css }"
                  :aria-label="grad.label"
                  @click="emit('update-backdrop', { kind: 'gradient', gradientId: grad.id })"
                />
              </UTooltip>
            </div>

            <div v-if="backdrop.kind === 'solid'" class="flex flex-col gap-2 pt-0.5" @pointerdown.capture="syncColorPickerBounds">
              <div class="grid grid-cols-6 gap-1.5">
                <UTooltip v-for="swatch in BACKDROP_SOLID_SWATCHES" :key="swatch.hex" :text="swatch.label">
                  <button
                    type="button"
                    class="h-6 w-full cursor-pointer rounded-sm border transition-transform hover:scale-[1.04]"
                    :class="backdrop.solidColor.toLowerCase() === swatch.hex.toLowerCase()
                      ? 'border-[var(--tote-accent)] ring-1 ring-[var(--tote-accent)]'
                      : 'border-[var(--tote-border-strong)]'"
                    :style="{ backgroundColor: swatch.hex }"
                    :aria-label="swatch.label"
                    @click="emit('update-backdrop', { kind: 'solid', solidColor: swatch.hex })"
                  />
                </UTooltip>
              </div>
              <UColorPicker v-model="solidBackdropColor" format="hex" size="xs" :throttle="30" />
            </div>

            <template v-if="hasBackdrop">
              <div class="flex flex-col gap-1.5 border-t border-[var(--tote-border)] pt-2.5">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-[11px] text-[var(--tote-text-muted)]">Frame width</span>
                  <span class="font-mono text-[11px] tabular-nums text-[var(--tote-text)]">
                    {{ backdrop.padding }}px
                  </span>
                </div>
                <USlider
                  v-model="backdropPaddingModel"
                  size="xs"
                  :min="MIN_BACKDROP_PADDING"
                  :max="MAX_BACKDROP_PADDING"
                  :step="4"
                  aria-label="Backdrop frame width"
                />
              </div>

              <div class="flex items-center justify-between gap-2">
                <span class="text-[11px] text-[var(--tote-text-muted)]">Corners</span>
                <div class="flex items-center gap-0.5">
                  <UButton
                    v-for="r in BACKDROP_RADII"
                    :key="r.value"
                    size="xs"
                    :color="backdrop.radius === r.value ? 'primary' : 'neutral'"
                    :variant="backdrop.radius === r.value ? 'soft' : 'ghost'"
                    class="px-1.5 text-[11px]"
                    @click="emit('update-backdrop', { radius: r.value })"
                  >
                    {{ r.label }}
                  </UButton>
                </div>
              </div>

              <div class="flex items-center justify-between gap-2">
                <span class="text-[11px] text-[var(--tote-text-muted)]">Shadow</span>
                <div class="flex items-center gap-0.5">
                  <UButton
                    v-for="s in BACKDROP_SHADOWS"
                    :key="s.value"
                    size="xs"
                    :color="backdrop.shadow === s.value ? 'primary' : 'neutral'"
                    :variant="backdrop.shadow === s.value ? 'soft' : 'ghost'"
                    class="px-1.5 text-[11px]"
                    @click="emit('update-backdrop', { shadow: s.value })"
                  >
                    {{ s.label }}
                  </UButton>
                </div>
              </div>

              <div class="flex items-center justify-between gap-2">
                <span class="text-[11px] text-[var(--tote-text-muted)]">Ratio</span>
                <div class="flex items-center gap-0.5">
                  <UButton
                    size="xs"
                    :color="(backdrop.frameRatio ?? 'auto') === 'auto' ? 'primary' : 'neutral'"
                    :variant="(backdrop.frameRatio ?? 'auto') === 'auto' ? 'soft' : 'ghost'"
                    class="px-1.5 text-[11px]"
                    @click="emit('update-backdrop', { frameRatio: 'auto' })"
                  >
                    Auto
                  </UButton>
                  <UButton
                    size="xs"
                    :color="backdrop.frameRatio === '16:9' ? 'primary' : 'neutral'"
                    :variant="backdrop.frameRatio === '16:9' ? 'soft' : 'ghost'"
                    class="px-1.5 font-mono text-[11px] tabular-nums"
                    @click="emit('update-backdrop', { frameRatio: '16:9' })"
                  >
                    16:9
                  </UButton>
                  <UButton
                    size="xs"
                    :color="backdrop.frameRatio === '4:3' ? 'primary' : 'neutral'"
                    :variant="backdrop.frameRatio === '4:3' ? 'soft' : 'ghost'"
                    class="px-1.5 font-mono text-[11px] tabular-nums"
                    @click="emit('update-backdrop', { frameRatio: '4:3' })"
                  >
                    4:3
                  </UButton>
                </div>
              </div>

              <div class="flex items-center justify-between gap-2">
                <span class="text-[11px] text-[var(--tote-text-muted)]">Inner border</span>
                <USwitch
                  size="xs"
                  :model-value="backdrop.innerBorder !== false"
                  @update:model-value="val => emit('update-backdrop', { innerBorder: Boolean(val) })"
                />
              </div>

              <div class="flex items-center justify-between gap-2">
                <span class="text-[11px] text-[var(--tote-text-muted)]">Subtle grain</span>
                <USwitch
                  size="xs"
                  :model-value="backdrop.grain !== false"
                  @update:model-value="val => emit('update-backdrop', { grain: Boolean(val) })"
                />
              </div>
            </template>
          </div>
        </template>
      </UPopover>
    </nav>
  </div>
</template>

<style scoped>
.tote-checker {
  background-image:
    linear-gradient(45deg, rgba(128, 128, 128, 0.22) 25%, transparent 25%),
    linear-gradient(-45deg, rgba(128, 128, 128, 0.22) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, rgba(128, 128, 128, 0.22) 75%),
    linear-gradient(-45deg, transparent 75%, rgba(128, 128, 128, 0.22) 75%);
  background-size: 8px 8px;
  background-position: 0 0, 0 4px, 4px -4px, -4px 0;
}

.tote-opacity-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 12px;
  height: 12px;
  border-radius: 9999px;
  background: #ffffff;
  border: 2px solid #18191b;
}

.tote-opacity-range::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border-radius: 9999px;
  background: #ffffff;
  border: 2px solid #18191b;
}
</style>
