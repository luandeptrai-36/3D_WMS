import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  CameraPreset,
  ColorViewMode,
  InteractionMode,
  PalletMoveCommand,
  PalletRecord,
  WarehouseLayout,
  WarehouseParams,
  WarehouseZoneId,
} from '../types/warehouse';
import {
  LEVEL_COLORS,
  WAREHOUSE_ZONES,
  computeAbcClassification,
  getAisleOffsetForRow,
  getDockWorldPos,
  getPalletCargoColorHex,
  locLabel,
  palletStatus,
  palletWorldPos,
  rclToSlotIndex,
  slotIndexToRCL,
} from '../utils/warehouseMath';
import {
  CargoTruckRig,
  ForkliftRig,
  createCargoTruckModel,
  createCompositePalletMesh,
  createConcreteFloorTexture,
  createCargoTexture,
  createContactShadowTexture,
  createForkliftModel,
  createLabelSprite,
} from '../three/proceduralAssets';
import {
  ArrowRightLeft,
  ChevronDown,
  ChevronUp,
  Eye,
  Hand,
  Layers,
  Move,
  PackageMinus,
  PackagePlus,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  Truck,
  X,
} from 'lucide-react';

interface Warehouse3DViewportProps {
  zoneId: WarehouseZoneId;
  params: WarehouseParams;
  layout: WarehouseLayout;
  pallets: PalletRecord[];
  slotAssignments: Map<string, number>;
  highlightedSlot: number | null;
  highlightedLabel: string | null;
  selectedPalletId: string | null;
  moveQueue: PalletMoveCommand[];
  onCompleteMove: (cmd: PalletMoveCommand) => void;
  onSelectPallet: (palletId: string | null, slotIndex: number | null) => void;
  onEnqueueMove: (cmd: Omit<PalletMoveCommand, 'id'>) => void;
  onOpenPalletDetail: (palletId: string) => void;
  onInstantRelocate: (palletId: string, toSlot: number) => void;
  onQuickInbound3D: () => void;
  onQuickOutbound3D: () => void;
  onClearRacks3D: () => void;
  focusSlotRequest?: { slotIndex: number; nonce: number } | null;
}

// Pre-allocated math helpers outside animation loop (zero GC)
const _v3A = new THREE.Vector3();
const _v3B = new THREE.Vector3();
const _dummy = new THREE.Object3D();
const _color = new THREE.Color();
const _hiColor = new THREE.Color(0xffffff);
const _dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _rayHit = new THREE.Vector3();

const TRUCK_BED_Y = 0.78;
const RACK_OPACITY_STORAGE_KEY = 'khovand3d_rack_opacity_v3';
const DEFAULT_RACK_OPACITY = 0.15;
const STAGED_PALLET_COLOR_HEX = 0xf59e0b;

function loadInitialRackOpacity(): number {
  try {
    const raw = localStorage.getItem(RACK_OPACITY_STORAGE_KEY);
    if (raw !== null) {
      const parsed = parseFloat(raw);
      if (Number.isFinite(parsed)) {
        return Math.min(1, Math.max(0.05, parsed));
      }
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_RACK_OPACITY;
}

function computeEmptyMatOpacity(effectiveOpacity: number, isTargetSelection: boolean): number {
  const baseOpacity = isTargetSelection ? 0.55 : 0.16;
  const scaled = Math.min(1, baseOpacity * (effectiveOpacity / DEFAULT_RACK_OPACITY));
  return isTargetSelection ? Math.max(0.35, scaled) : Math.max(0.02, scaled);
}

function computeEffectiveRackOpacity(userOpacity: number): number {
  return Math.min(1, Math.max(0.05, userOpacity));
}

interface Waypoint {
  pos: THREE.Vector3;
  yaw: number;
  forkY: number;
  truckPos?: THREE.Vector3;
  action?: 'attach' | 'detach' | 'detach_to_truck' | 'detach_to_dock' | 'none';
  phaseLabel?: string;
  actorFork?: ForkliftRig;
}

interface ActiveAnim {
  cmd: PalletMoveCommand;
  fork: ForkliftRig;
  truck: CargoTruckRig | null;
  waypoints: Waypoint[];
  segIndex: number;
  segProgress: number;
  palletMesh: THREE.Group;
  attached: boolean;
  onTruck: boolean;
  startPos: THREE.Vector3;
  startYaw: number;
  startForkY: number;
  startTruckPos: THREE.Vector3;
  slotBeaconMat?: THREE.MeshBasicMaterial | null;
}

export const Warehouse3DViewport: React.FC<Warehouse3DViewportProps> = ({
  zoneId,
  params,
  layout,
  pallets,
  slotAssignments,
  highlightedSlot,
  highlightedLabel,
  selectedPalletId,
  moveQueue,
  onCompleteMove,
  onSelectPallet,
  onEnqueueMove,
  onOpenPalletDetail,
  onInstantRelocate,
  onQuickInbound3D,
  onQuickOutbound3D,
  onClearRacks3D,
  focusSlotRequest,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const abcResult = React.useMemo(() => computeAbcClassification(pallets), [pallets]);

  const [interactionMode, setInteractionMode] = useState<InteractionMode>('select');
  const [pickingDestinationFor, setPickingDestinationFor] = useState<string | null>(null);
  const [showRacks, setShowRacks] = useState(true);
  const [rackOpacity, setRackOpacity] = useState<number>(loadInitialRackOpacity);
  const [simPlaying, setSimPlaying] = useState(false);
  const [simPaused, setSimPaused] = useState(false);
  const [simSpeed, setSimSpeed] = useState<1 | 2 | 4>(1);
  const [dockCollapsed, setDockCollapsed] = useState(true);
  const [dockHidden, setDockHidden] = useState(false);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const viewMenuRef = useRef<HTMLDivElement | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [hoveredInfo, setHoveredInfo] = useState<{
    label: string;
    palletCode?: string;
    palletName?: string;
    palletQtyText?: string;
    statusBadge?: string;
  } | null>(null);
  const [activeMotionLabel, setActiveMotionLabel] = useState<string | null>(null);
  const [dragLevelOffset, setDragLevelOffset] = useState<number | null>(null);
  const [colorViewMode, setColorViewMode] = useState<ColorViewMode>('lotStatus');

  // Keyboard shortcut: H to hide/show the entire bottom control dock
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'h' || e.key === 'H') {
        setDockHidden((prev) => {
          const next = !prev;
          if (next) setViewMenuOpen(false);
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Close View menu popover when clicking outside
  useEffect(() => {
    if (!viewMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (viewMenuRef.current && !viewMenuRef.current.contains(e.target as Node)) {
        setViewMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [viewMenuOpen]);

  // Refs synced with React state for zero-teardown 3D engine access
  const stateRef = useRef({
    zoneId,
    params,
    layout,
    pallets,
    abcClassMap: abcResult.classMap,
    slotAssignments,
    highlightedSlot,
    highlightedLabel,
    selectedPalletId,
    interactionMode,
    pickingDestinationFor,
    showRacks,
    rackOpacity,
    simPlaying,
    simPaused,
    simSpeed,
    dragLevelOffset,
    colorViewMode,
  });
  stateRef.current = {
    zoneId,
    params,
    layout,
    pallets,
    abcClassMap: abcResult.classMap,
    slotAssignments,
    highlightedSlot,
    highlightedLabel,
    selectedPalletId,
    interactionMode,
    pickingDestinationFor,
    showRacks,
    rackOpacity,
    simPlaying,
    simPaused,
    simSpeed,
    dragLevelOffset,
    colorViewMode,
  };

  const callbacksRef = useRef({
    onCompleteMove,
    onSelectPallet,
    onEnqueueMove,
    onInstantRelocate,
    setPickingDestinationFor,
    setHoveredInfo,
    setActiveMotionLabel,
    setDragLevelOffset,
  });
  callbacksRef.current = {
    onCompleteMove,
    onSelectPallet,
    onEnqueueMove,
    onInstantRelocate,
    setPickingDestinationFor,
    setHoveredInfo,
    setActiveMotionLabel,
    setDragLevelOffset,
  };

  const moveQueueRef = useRef<PalletMoveCommand[]>([]);
  moveQueueRef.current = moveQueue;

  // Imperative bridge for camera presets & rebuilds
  const engineRef = useRef<{
    applyPreset: (preset: CameraPreset) => void;
    flyToSlot: (slotIdx: number) => void;
    rebuildScene: () => void;
    updateRackOpacity: (nextOpacity: number) => void;
    resetAnimations: () => void;
    requestRender: () => void;
  } | null>(null);

  // Initialize Three.js WebGL engine once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = (() => {
      try {
        const probe = document.createElement('canvas').getContext('webgl2');
        if (!probe) return true;
        const ext = probe.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
        const gpu = String(probe.getParameter(param));
        probe.getExtension('WEBGL_lose_context')?.loseContext();
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
      } catch {
        return true;
      }
    })();

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglError('Trình duyệt không hỗ trợ WebGL.');
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const domEl = renderer.domElement;
    domEl.style.display = 'block';
    domEl.style.width = '100%';
    domEl.style.height = '100%';
    container.appendChild(domEl);

    // Frame loop state declared early so callbacks and initial setup can safely call requestRender()
    const clock = new THREE.Clock();
    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let disposed = false;

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setWebglError('Kết nối WebGL tạm gián đoạn. Đang khôi phục...');
    };
    const onContextRestored = () => {
      setWebglError(null);
      requestRender();
    };
    domEl.addEventListener('webglcontextlost', onContextLost);
    domEl.addEventListener('webglcontextrestored', onContextRestored);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xdce6f0);
    scene.fog = new THREE.FogExp2(0xdce6f0, 0.004);

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1500);
    const controls = new OrbitControls(camera, domEl);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.maxPolarAngle = Math.PI / 2 - 0.03;
    controls.minDistance = 5;
    controls.maxDistance = 260;

    // 3-Point Daylight Studio Lighting Rig
    const hemi = new THREE.HemisphereLight(0xf8fafc, 0x94a3b8, 1.05);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff1dc, 1.35);
    keyLight.position.set(35, 55, 30);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 180;
    keyLight.shadow.camera.left = -45;
    keyLight.shadow.camera.right = 45;
    keyLight.shadow.camera.top = 45;
    keyLight.shadow.camera.bottom = -45;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x4d8fb5, 0.45);
    rimLight.position.set(-40, 25, -35);
    scene.add(rimLight);

    // Procedural Textures
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const floorTex = createConcreteFloorTexture(maxAniso);
    const cargoTex = createCargoTexture(maxAniso);
    const shadowTex = createContactShadowTexture();

    // Persistent Scene Groups
    const staticGroup = new THREE.Group();
    const rackGroup = new THREE.Group();
    const slotGroup = new THREE.Group();
    const stagedGroup = new THREE.Group();
    const dynamicGroup = new THREE.Group();
    const motionVisualGroup = new THREE.Group();
    scene.add(staticGroup, rackGroup, slotGroup, stagedGroup, dynamicGroup, motionVisualGroup);

    // Dual Forklifts (Inbound & Outbound) & separate Cargo Truck rigs at dock
    const forkliftIn: ForkliftRig = createForkliftModel(shadowTex, 0x0f766e);
    const forkInTag = createLabelSprite('XE NHẬP', '#0f766e');
    forkInTag.scale.multiplyScalar(0.68);
    forkInTag.position.set(-0.2, 2.65, 0);
    forkliftIn.root.add(forkInTag);

    const forkliftOut: ForkliftRig = createForkliftModel(shadowTex, 0xea580c);
    const forkOutTag = createLabelSprite('XE XUẤT', '#ea580c');
    forkOutTag.scale.multiplyScalar(0.68);
    forkOutTag.position.set(-0.2, 2.65, 0);
    forkliftOut.root.add(forkOutTag);

    const cargoTruckIn: CargoTruckRig = createCargoTruckModel(shadowTex);
    const cargoTruckOut: CargoTruckRig = createCargoTruckModel(shadowTex);

    // Tint inbound truck rails teal (0x0f766e) and outbound truck cab/rails orange (0xea580c)
    const visitedInMats = new Set<THREE.Material>();
    cargoTruckIn.root.traverse((obj) => {
      const mat = (obj as THREE.Mesh).material;
      if (mat instanceof THREE.MeshStandardMaterial && !visitedInMats.has(mat)) {
        visitedInMats.add(mat);
        if (mat.color.getHex() === 0xd96822) mat.color.setHex(0x0f766e);
      }
    });
    const visitedOutMats = new Set<THREE.Material>();
    cargoTruckOut.root.traverse((obj) => {
      const mat = (obj as THREE.Mesh).material;
      if (mat instanceof THREE.MeshStandardMaterial && !visitedOutMats.has(mat)) {
        visitedOutMats.add(mat);
        const hex = mat.color.getHex();
        if (hex === 0x2b4c6b) mat.color.setHex(0xea580c);
        else if (hex === 0xd96822) mat.color.setHex(0xf97316);
        else if (hex === 0x3b424c) mat.color.setHex(0x7c2d12);
      }
    });

    dynamicGroup.add(forkliftIn.root, forkliftOut.root, cargoTruckIn.root, cargoTruckOut.root);

    // Drag preview helpers
    const dragSnapBox = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
      new THREE.LineBasicMaterial({ color: 0x22d3ee, depthWrite: false })
    );
    dragSnapBox.renderOrder = 6;
    dragSnapBox.visible = false;
    dynamicGroup.add(dragSnapBox);

    // Dynamic slot / instanced references
    let woodInst: THREE.InstancedMesh | null = null;
    let cargoInst: THREE.InstancedMesh | null = null;
    let emptyInst: THREE.InstancedMesh | null = null;
    let uprightInstRef: THREE.InstancedMesh | null = null;
    let uprightMatRef: THREE.MeshStandardMaterial | null = null;
    let beamMatRef: THREE.MeshStandardMaterial | null = null;
    let emptyMatRef: THREE.MeshBasicMaterial | null = null;
    let slotHitBoxes: THREE.InstancedMesh | null = null;
    let highlightSprite: THREE.Sprite | null = null;
    let occupiedSlotToPallet = new Map<number, PalletRecord>();
    let stagedHitMeshes: THREE.Mesh[] = [];
    let stagedHitToPallet = new Map<THREE.Object3D, PalletRecord>();
    let stagedPalletToPos = new Map<string, THREE.Vector3>();
    let hiddenSlots = new Set<number>();

    // Smooth camera preset / fly-to target
    let camGoalPos: THREE.Vector3 | null = null;
    let camGoalTarget: THREE.Vector3 | null = null;

    controls.addEventListener('start', () => {
      camGoalPos = null;
      camGoalTarget = null;
    });

    // Active kinematic animation state
    let activeAnim: ActiveAnim | null = null;
    let simCooldown = 0.8;

    // Active drag state
    let dragState: {
      pallet: PalletRecord;
      fromSlot: number;
      mesh: THREE.Group;
      targetSlot: number | null;
      baseY: number;
    } | null = null;

    function getDimsForPallet(p: WarehouseParams, layout: WarehouseLayout) {
      return layout.alongLength
        ? { dx: p.plL * 0.9, dy: p.plH * 0.92, dz: p.plW * 0.9 }
        : { dx: p.plW * 0.9, dy: p.plH * 0.92, dz: p.plL * 0.9 };
    }

    const DOCK_BAY_WIDTH = 4.6;
    const MIN_DOCK_EDGE_GAP = 3.0;

    function getDockGeometryInfo(
      p: WarehouseParams,
      l: WarehouseLayout,
      kind: 'in' | 'out'
    ) {
      const baseDock = getDockWorldPos(p, l);
      const wallSpan = l.alongLength ? p.W : p.L;
      const rawLateral = Math.min(14, Math.max(5, wallSpan * 0.22));
      const minGapHalf = DOCK_BAY_WIDTH / 2 + MIN_DOCK_EDGE_GAP / 2;
      const maxInsideHalf = Math.max(minGapHalf, wallSpan * 0.5 - DOCK_BAY_WIDTH * 0.5);
      const lateral =
        wallSpan >= DOCK_BAY_WIDTH * 2 + MIN_DOCK_EDGE_GAP
          ? Math.min(rawLateral, maxInsideHalf)
          : Math.max(DOCK_BAY_WIDTH / 2 + 0.25, Math.min(rawLateral, wallSpan * 0.42));
      const lateralSign = kind === 'in' ? -1 : 1;

      const dockPos = baseDock.clone();
      if (l.alongLength) {
        dockPos.z += lateralSign * lateral;
      } else {
        dockPos.x += lateralSign * lateral;
      }

      const dirOut = l.alongLength
        ? new THREE.Vector3(-1, 0, 0)
        : new THREE.Vector3(0, 0, -1);
      const yawToTruck = Math.atan2(-dirOut.z, dirOut.x);
      const bedCenter = new THREE.Vector3(
        dockPos.x + dirOut.x * 1.4,
        0,
        dockPos.z + dirOut.z * 1.4
      );
      const truckParkedPos = new THREE.Vector3(
        bedCenter.x + dirOut.x * 1.95,
        0,
        bedCenter.z + dirOut.z * 1.95
      );
      const truckAwayPos = new THREE.Vector3(
        truckParkedPos.x + dirOut.x * 7.2,
        0,
        truckParkedPos.z + dirOut.z * 7.2
      );
      const dockStand = new THREE.Vector3(
        bedCenter.x - dirOut.x * 1.4,
        0,
        bedCenter.z - dirOut.z * 1.4
      );
      const dockTurnStand = new THREE.Vector3(
        dockStand.x - dirOut.x * 1.2,
        0,
        dockStand.z - dirOut.z * 1.2
      );
      const crossCoord = -2.2;
      const crossDockPos = l.alongLength
        ? new THREE.Vector3(crossCoord, 0, dockTurnStand.z)
        : new THREE.Vector3(dockTurnStand.x, 0, crossCoord);
      return {
        dockPos,
        dirOut,
        yawToTruck,
        bedCenter,
        truckParkedPos,
        truckAwayPos,
        dockStand,
        dockTurnStand,
        crossDockPos,
      };
    }

    let lastLayoutGeometryKey = '';

    function computeLayoutGeometryKey() {
      const { zoneId: zId, params: p, layout: l } = stateRef.current;
      return `${zId}|${p.L}|${p.W}|${p.H}|${l.alongLength}|${l.numRows}|${l.perRow}|${l.levels}`;
    }

    function positionTrucksIdle() {
      const { params: p, layout: l } = stateRef.current;
      const dInfoIn = getDockGeometryInfo(p, l, 'in');
      const dInfoOut = getDockGeometryInfo(p, l, 'out');

      cargoTruckIn.root.position.copy(dInfoIn.truckParkedPos);
      cargoTruckIn.root.rotation.y = dInfoIn.yawToTruck;

      cargoTruckOut.root.position.copy(dInfoOut.truckParkedPos);
      cargoTruckOut.root.rotation.y = dInfoOut.yawToTruck;
    }

    function positionVehiclesIdle() {
      const { params: p, layout: l } = stateRef.current;
      const dInfoIn = getDockGeometryInfo(p, l, 'in');
      const dInfoOut = getDockGeometryInfo(p, l, 'out');

      forkliftIn.root.position.copy(dInfoIn.dockTurnStand);
      forkliftIn.root.rotation.y = dInfoIn.yawToTruck;
      forkliftIn.carriage.position.y = 0.18;

      forkliftOut.root.position.copy(dInfoOut.dockTurnStand);
      forkliftOut.root.rotation.y = dInfoOut.yawToTruck;
      forkliftOut.carriage.position.y = 0.18;

      positionTrucksIdle();
    }

    function applyCameraPreset(preset: CameraPreset, immediate = false) {
      const { params: p, layout: l } = stateRef.current;
      const cx = p.L / 2;
      const cz = p.W / 2;
      const span = Math.max(p.L, p.W, p.H);

      // Overview sits on the open dock/front-3/4 corner so cargo truck, dock, cross-aisle & rack bays are unobstructed
      let nextPos = l.alongLength
        ? new THREE.Vector3(-span * 0.42, span * 0.54, cz + span * 0.72)
        : new THREE.Vector3(cx + span * 0.72, span * 0.54, -span * 0.42);
      let nextTarget = l.alongLength
        ? new THREE.Vector3(cx * 0.65, p.H * 0.16, cz)
        : new THREE.Vector3(cx, p.H * 0.16, cz * 0.65);

      if (preset === 'top') {
        nextPos = new THREE.Vector3(cx, span * 1.28, cz + 0.01);
        nextTarget = new THREE.Vector3(cx, 0, cz);
      } else if (preset === 'aisle') {
        const aisleCoord = getAisleOffsetForRow(0, p, l);
        if (l.alongLength) {
          nextPos = new THREE.Vector3(-5.5, Math.min(4.8, p.H * 0.56), aisleCoord);
          nextTarget = new THREE.Vector3(p.L * 0.55, p.H * 0.28, aisleCoord);
        } else {
          nextPos = new THREE.Vector3(aisleCoord, Math.min(4.8, p.H * 0.56), -5.5);
          nextTarget = new THREE.Vector3(aisleCoord, p.H * 0.28, p.W * 0.55);
        }
      } else if (preset === 'dock') {
        const dockCenter = getDockWorldPos(p, l);
        const dInfoIn = getDockGeometryInfo(p, l, 'in');
        const dInfoOut = getDockGeometryInfo(p, l, 'out');
        const lateralSpan = dInfoIn.dockPos.distanceTo(dInfoOut.dockPos);
        const dist = Math.max(22, lateralSpan * 1.15);
        if (l.alongLength) {
          nextPos = new THREE.Vector3(
            dockCenter.x - dist * 0.85,
            Math.max(13.5, dist * 0.55),
            dockCenter.z + dist * 0.72
          );
          nextTarget = new THREE.Vector3(dockCenter.x + 2.5, 1.0, dockCenter.z);
        } else {
          nextPos = new THREE.Vector3(
            dockCenter.x + dist * 0.72,
            Math.max(13.5, dist * 0.55),
            dockCenter.z - dist * 0.85
          );
          nextTarget = new THREE.Vector3(dockCenter.x, 1.0, dockCenter.z + 2.5);
        }
      }

      if (immediate || isSoftwareGl) {
        camera.position.copy(nextPos);
        controls.target.copy(nextTarget);
        controls.update();
        camGoalPos = null;
        camGoalTarget = null;
      } else {
        camGoalPos = nextPos;
        camGoalTarget = nextTarget;
      }
      requestRender();
    }

    function flyToSlot(slotIdx: number) {
      const { params: p, layout: l } = stateRef.current;
      if (slotIdx < 0 || slotIdx >= l.total) return;
      const { row, col, lvl } = slotIndexToRCL(slotIdx, l);
      const pos = palletWorldPos(row, col, lvl, p, l, new THREE.Vector3());
      const goalTarget = pos.clone();
      const offset = l.alongLength
        ? new THREE.Vector3(-11.5, 9.5, 14)
        : new THREE.Vector3(14, 9.5, -11.5);
      const goalPos = pos.clone().add(offset);
      if (isSoftwareGl) {
        camera.position.copy(goalPos);
        controls.target.copy(goalTarget);
        controls.update();
      } else {
        camGoalTarget = goalTarget;
        camGoalPos = goalPos;
      }
      requestRender();
    }

    function disposeGroupChildren(grp: THREE.Group) {
      while (grp.children.length) {
        const ch = grp.children[0];
        grp.remove(ch);
        ch.traverse((obj) => {
          if (obj instanceof THREE.Sprite && obj.material.map) {
            obj.material.map.dispose();
          }
          const mesh = obj as THREE.Mesh;
          if (mesh.geometry) mesh.geometry.dispose();
          if (mesh.material) {
            if (Array.isArray(mesh.material)) {
              mesh.material.forEach((m) => m.dispose());
            } else {
              mesh.material.dispose();
            }
          }
        });
      }
    }

    function applyRackOpacity(opacity: number) {
      const clamped = computeEffectiveRackOpacity(opacity);
      stateRef.current.rackOpacity = clamped;
      const {
        pickingDestinationFor: pickingFor,
        interactionMode: mode,
      } = stateRef.current;
      const effOpacity = computeEffectiveRackOpacity(clamped);
      const isTargetSelection = !!pickingFor || mode === 'drag';
      const emptyOpacity = computeEmptyMatOpacity(effOpacity, isTargetSelection);

      if (uprightMatRef) {
        uprightMatRef.transparent = true;
        uprightMatRef.depthWrite = false;
        uprightMatRef.opacity = effOpacity;
        uprightMatRef.needsUpdate = true;
      }
      if (uprightInstRef) {
        uprightInstRef.castShadow = !isSoftwareGl && effOpacity >= 0.75;
      }
      if (beamMatRef) {
        beamMatRef.transparent = true;
        beamMatRef.depthWrite = false;
        beamMatRef.opacity = effOpacity;
        beamMatRef.needsUpdate = true;
      }
      if (emptyMatRef) {
        emptyMatRef.transparent = true;
        emptyMatRef.depthWrite = false;
        emptyMatRef.opacity = emptyOpacity;
        emptyMatRef.needsUpdate = true;
      }
    }

    function rebuildStaticAndRacks() {
      disposeGroupChildren(staticGroup);
      disposeGroupChildren(rackGroup);
      uprightInstRef = null;
      uprightMatRef = null;
      beamMatRef = null;

      const {
        zoneId: curZoneId,
        params: p,
        layout: l,
        showRacks: racksVisible,
        rackOpacity: curRackOpacity,
      } = stateRef.current;
      const curEffectiveOpacity = computeEffectiveRackOpacity(curRackOpacity);
      console.debug('[Warehouse3DViewport] Rebuild scene rack opacity:', {
        zone: WAREHOUSE_ZONES[curZoneId].label,
        rackOpacity: curRackOpacity,
        effectiveOpacity: Number(curEffectiveOpacity.toFixed(4)),
      });
      const L = Math.max(2, p.L);
      const W = Math.max(2, p.W);
      const H = Math.max(2, p.H);

      // Update key light shadow bounds to match warehouse footprint
      const halfSpan = Math.max(L, W) * 0.7;
      keyLight.position.set(L * 0.75, Math.max(30, H * 4), W * 0.75);
      keyLight.target.position.set(L / 2, 0, W / 2);
      keyLight.target.updateMatrixWorld();
      keyLight.shadow.camera.left = -halfSpan;
      keyLight.shadow.camera.right = halfSpan;
      keyLight.shadow.camera.top = halfSpan;
      keyLight.shadow.camera.bottom = -halfSpan;
      keyLight.shadow.camera.updateProjectionMatrix();

      // Extended soft slate ground apron so warehouse sits in clean daylight studio
      const apronGeo = new THREE.PlaneGeometry(L * 4, W * 4);
      const apronMat = new THREE.MeshStandardMaterial({
        color: 0xd3dde8,
        roughness: 0.96,
        metalness: 0.0,
      });
      const apron = new THREE.Mesh(apronGeo, apronMat);
      apron.rotation.x = -Math.PI / 2;
      apron.position.set(L / 2, -0.02, W / 2);
      apron.receiveShadow = true;
      staticGroup.add(apron);

      // Warehouse concrete floor slab
      floorTex.repeat.set(Math.max(1, L / 4), Math.max(1, W / 4));
      const floorGeo = new THREE.PlaneGeometry(L, W);
      const floorMat = new THREE.MeshStandardMaterial({
        map: floorTex,
        roughness: 0.9,
        metalness: 0.04,
      });
      const floor = new THREE.Mesh(floorGeo, floorMat);
      floor.rotation.x = -Math.PI / 2;
      floor.position.set(L / 2, 0, W / 2);
      floor.receiveShadow = true;
      staticGroup.add(floor);

      // Separate Loading Dock bays: BÃI NHẬP (IN) and BÃI XUẤT (OUT)
      const buildDockBay = (
        kind: 'in' | 'out',
        colorHex: number,
        labelText: string,
        labelCss: string
      ) => {
        const dInfo = getDockGeometryInfo(p, l, kind);
        const dockPos = dInfo.dockPos;
        const bayLen = Math.abs(l.alongLength ? dockPos.x : dockPos.z) + 8.5;
        const bayCenterX = l.alongLength ? -bayLen / 2 : dockPos.x;
        const bayCenterZ = l.alongLength ? dockPos.z : -bayLen / 2;

        const dockPadGeo = l.alongLength
          ? new THREE.PlaneGeometry(bayLen, DOCK_BAY_WIDTH)
          : new THREE.PlaneGeometry(DOCK_BAY_WIDTH, bayLen);
        const dockPadMat = new THREE.MeshStandardMaterial({
          color: 0x94a3b8,
          roughness: 0.85,
          metalness: 0.05,
        });
        const dockPad = new THREE.Mesh(dockPadGeo, dockPadMat);
        dockPad.rotation.x = -Math.PI / 2;
        dockPad.position.set(bayCenterX, 0.005, bayCenterZ);
        dockPad.receiveShadow = true;
        staticGroup.add(dockPad);

        const dockBorderGeo = l.alongLength
          ? new THREE.BoxGeometry(bayLen, 0.02, DOCK_BAY_WIDTH)
          : new THREE.BoxGeometry(DOCK_BAY_WIDTH, 0.02, bayLen);
        const dockBorder = new THREE.LineSegments(
          new THREE.EdgesGeometry(dockBorderGeo),
          new THREE.LineBasicMaterial({ color: colorHex })
        );
        dockBorder.position.set(bayCenterX, 0.02, bayCenterZ);
        staticGroup.add(dockBorder);

        const guideLen = bayLen - 1.2;
        const guideGeo = l.alongLength
          ? new THREE.PlaneGeometry(guideLen, 0.14)
          : new THREE.PlaneGeometry(0.14, guideLen);
        const guideMesh = new THREE.Mesh(
          guideGeo,
          new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.65 })
        );
        guideMesh.rotation.x = -Math.PI / 2;
        guideMesh.position.set(bayCenterX, 0.012, bayCenterZ);
        staticGroup.add(guideMesh);

        const dockLabel = createLabelSprite(labelText, labelCss);
        dockLabel.position.set(
          dInfo.truckParkedPos.x,
          3.25,
          dInfo.truckParkedPos.z
        );
        staticGroup.add(dockLabel);
      };

      buildDockBay('in', 0x0f766e, 'BÃI NHẬP (IN)', '#0f766e');
      buildDockBay('out', 0xea580c, 'BÃI XUẤT (OUT)', '#ea580c');

      // Warehouse grid & wireframe envelope
      const grid = new THREE.GridHelper(
        Math.max(L, W) * 1.1,
        Math.round(Math.max(L, W) / 2),
        0x94a3b8,
        0xb8c4d0
      );
      grid.position.set(L / 2, 0.01, W / 2);
      (grid.material as THREE.Material).polygonOffset = true;
      (grid.material as THREE.Material).polygonOffsetFactor = -1;
      staticGroup.add(grid);

      const wire = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(L, H, W)),
        new THREE.LineBasicMaterial({
          color: 0x0284c7,
          transparent: true,
          opacity: 0.4,
        })
      );
      wire.position.set(L / 2, H / 2, W / 2);
      staticGroup.add(wire);

      // Instanced Steel Pallet Racks
      if (
        racksVisible &&
        l.perRow > 0 &&
        l.numRows > 0 &&
        l.levels > 0 &&
        p.plL > 0 &&
        p.plW > 0
      ) {
        const rackHeight = l.levels * (p.plH + p.lvlGap);
        const uprightCount = l.numRows * (l.perRow + 1) * 2;
        const beamCount = l.numRows * l.perRow * l.levels * 2;

        const initialEffOpacity = computeEffectiveRackOpacity(curRackOpacity);
        const uprightGeo = new THREE.BoxGeometry(0.08, rackHeight, 0.08);
        const uprightMat = new THREE.MeshStandardMaterial({
          color: 0x334155,
          roughness: 0.42,
          metalness: 0.72,
          transparent: true,
          opacity: initialEffOpacity,
          depthWrite: false,
        });
        const uprightInst = new THREE.InstancedMesh(uprightGeo, uprightMat, uprightCount);
        uprightInst.castShadow = !isSoftwareGl && initialEffOpacity >= 0.75;
        uprightInst.renderOrder = 0;
        uprightInstRef = uprightInst;
        uprightMatRef = uprightMat;

        const beamLen = p.plL * 0.98;
        const beamGeo = l.alongLength
          ? new THREE.BoxGeometry(beamLen, 0.07, 0.06)
          : new THREE.BoxGeometry(0.06, 0.07, beamLen);
        const beamMat = new THREE.MeshStandardMaterial({
          color: 0x0f766e,
          roughness: 0.45,
          metalness: 0.45,
          transparent: true,
          opacity: initialEffOpacity,
          depthWrite: false,
        });
        const beamInst = new THREE.InstancedMesh(beamGeo, beamMat, beamCount);
        beamInst.renderOrder = 0;
        beamMatRef = beamMat;

        applyRackOpacity(curRackOpacity);

        let uIdx = 0;
        let bIdx = 0;

        for (let r = 0; r < l.numRows; r++) {
          const rOff = l.rowOffsets[r];
          for (let c = 0; c <= l.perRow; c++) {
            for (const side of [0, 1]) {
              const alongCoord = p.wallGap + c * p.plL;
              const acrossCoord = p.wallGap + rOff + (side === 0 ? 0.04 : p.plW - 0.04);
              const ux = l.alongLength ? alongCoord : acrossCoord;
              const uz = l.alongLength ? acrossCoord : alongCoord;
              _dummy.position.set(ux, rackHeight / 2, uz);
              _dummy.rotation.set(0, 0, 0);
              _dummy.scale.set(1, 1, 1);
              _dummy.updateMatrix();
              uprightInst.setMatrixAt(uIdx++, _dummy.matrix);
            }
          }

          for (let lvl = 0; lvl < l.levels; lvl++) {
            const beamY = lvl * (p.plH + p.lvlGap) - 0.035;
            if (beamY < 0.05 && lvl === 0) {
              // Ground level floor beam subtle offset
            }
            const effectiveY = Math.max(0.04, beamY);
            for (let c = 0; c < l.perRow; c++) {
              for (const side of [0, 1]) {
                const alongCoord = p.wallGap + c * p.plL + p.plL / 2;
                const acrossCoord = p.wallGap + rOff + (side === 0 ? 0.04 : p.plW - 0.04);
                const bx = l.alongLength ? alongCoord : acrossCoord;
                const bz = l.alongLength ? acrossCoord : alongCoord;
                _dummy.position.set(bx, effectiveY, bz);
                _dummy.rotation.set(0, 0, 0);
                _dummy.scale.set(1, 1, 1);
                _dummy.updateMatrix();
                beamInst.setMatrixAt(bIdx++, _dummy.matrix);
              }
            }
          }
        }

        uprightInst.instanceMatrix.needsUpdate = true;
        beamInst.instanceMatrix.needsUpdate = true;
        uprightInst.computeBoundingSphere();
        beamInst.computeBoundingSphere();
        rackGroup.add(uprightInst, beamInst);
      }
    }

    function getStagedPalletWorldPos(
      index: number,
      p: WarehouseParams,
      l: WarehouseLayout,
      dims: { dx: number; dy: number; dz: number }
    ): THREE.Vector3 {
      const dInfoOut = getDockGeometryInfo(p, l, 'out');
      const dockPos = dInfoOut.dockPos;
      const perLine = 4;
      const col = Math.floor(index / perLine);
      const rowInCol = index % perLine;
      const lateralStep = (l.alongLength ? dims.dz : dims.dx) + 0.35;
      const outwardStep = (l.alongLength ? dims.dx : dims.dz) + 0.35;
      const sideStart = DOCK_BAY_WIDTH / 2 + 0.85 + (l.alongLength ? dims.dz : dims.dx) / 2;
      const outwardStart = -1.1 - (l.alongLength ? dims.dx : dims.dz) / 2;

      if (l.alongLength) {
        return new THREE.Vector3(
          outwardStart - rowInCol * outwardStep,
          0,
          dockPos.z + sideStart + col * lateralStep
        );
      }
      return new THREE.Vector3(
        dockPos.x + sideStart + col * lateralStep,
        0,
        outwardStart - rowInCol * outwardStep
      );
    }

    function rebuildStagedPallets() {
      disposeGroupChildren(stagedGroup);
      stagedHitMeshes = [];
      stagedHitToPallet.clear();
      stagedPalletToPos.clear();

      const { params: p, layout: l, pallets: plist } = stateRef.current;
      if (p.plL <= 0 || p.plW <= 0 || p.plH <= 0) return;

      const stagedPallets = plist.filter((pal) => !palletStatus(pal).out && Boolean(pal.staged));
      if (stagedPallets.length === 0) return;

      const dims = getDimsForPallet(p, l);
      const positions = stagedPallets.map((_, idx) => getStagedPalletWorldPos(idx, p, l, dims));

      // Ground staging zone highlight pad beneath staged pallets
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const pos of positions) {
        minX = Math.min(minX, pos.x - dims.dx / 2);
        maxX = Math.max(maxX, pos.x + dims.dx / 2);
        minZ = Math.min(minZ, pos.z - dims.dz / 2);
        maxZ = Math.max(maxZ, pos.z + dims.dz / 2);
      }
      const padW = Math.max(dims.dx + 0.5, maxX - minX + 0.6);
      const padD = Math.max(dims.dz + 0.5, maxZ - minZ + 0.6);
      const padCenterX = (minX + maxX) / 2;
      const padCenterZ = (minZ + maxZ) / 2;

      const stagingPad = new THREE.Mesh(
        new THREE.PlaneGeometry(padW, padD),
        new THREE.MeshBasicMaterial({
          color: STAGED_PALLET_COLOR_HEX,
          transparent: true,
          opacity: 0.14,
          depthWrite: false,
        })
      );
      stagingPad.rotation.x = -Math.PI / 2;
      stagingPad.position.set(padCenterX, 0.008, padCenterZ);
      stagedGroup.add(stagingPad);

      const stagingBorder = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(padW, 0.02, padD)),
        new THREE.LineBasicMaterial({ color: STAGED_PALLET_COLOR_HEX })
      );
      stagingBorder.position.set(padCenterX, 0.015, padCenterZ);
      stagedGroup.add(stagingBorder);

      stagedPallets.forEach((pal, idx) => {
        const pos = positions[idx];
        const mesh = createCompositePalletMesh(
          dims.dx,
          dims.dy,
          dims.dz,
          STAGED_PALLET_COLOR_HEX,
          cargoTex
        );
        mesh.position.set(pos.x, 0, pos.z);
        stagedGroup.add(mesh);

        const hitBox = new THREE.Mesh(
          new THREE.BoxGeometry(dims.dx * 1.04, dims.dy * 1.04, dims.dz * 1.04),
          new THREE.MeshBasicMaterial({ visible: false })
        );
        hitBox.position.set(pos.x, dims.dy / 2, pos.z);
        hitBox.layers.set(1);
        stagedGroup.add(hitBox);

        stagedHitMeshes.push(hitBox);
        stagedHitToPallet.set(hitBox, pal);
        stagedPalletToPos.set(pal.id, pos);
      });
    }

    function rebuildSlots() {
      disposeGroupChildren(slotGroup);
      woodInst = null;
      cargoInst = null;
      emptyInst = null;
      emptyMatRef = null;
      slotHitBoxes = null;
      if (highlightSprite) {
        dynamicGroup.remove(highlightSprite);
        highlightSprite.material.map?.dispose();
        highlightSprite.material.dispose();
        highlightSprite = null;
      }

      const {
        params: p,
        layout: l,
        pallets: plist,
        slotAssignments: assigns,
        pickingDestinationFor: pickingFor,
        interactionMode: mode,
        colorViewMode: cMode,
        rackOpacity: curRackOpacity,
      } = stateRef.current;

      if (
        p.plL <= 0 ||
        p.plW <= 0 ||
        p.plH <= 0 ||
        l.perRow <= 0 ||
        l.numRows <= 0 ||
        l.levels <= 0
      ) {
        return;
      }

      const instCount = l.total;
      const dims = getDimsForPallet(p, l);
      const baseH = Math.min(0.15, dims.dy * 0.14);
      const cargoH = Math.max(0.08, dims.dy - baseH);

      // Build reverse map slotIndex -> PalletRecord
      occupiedSlotToPallet = new Map<number, PalletRecord>();
      for (const pal of plist) {
        if (palletStatus(pal).out || pal.staged) continue;
        const sIdx = assigns.get(pal.id);
        if (typeof sIdx === 'number' && sIdx >= 0 && sIdx < instCount) {
          occupiedSlotToPallet.set(sIdx, pal);
        }
      }

      const woodGeo = new THREE.BoxGeometry(dims.dx * 0.98, baseH, dims.dz * 0.98);
      const woodMat = new THREE.MeshStandardMaterial({
        color: 0xb98b56,
        roughness: 0.86,
        metalness: 0.02,
      });
      woodInst = new THREE.InstancedMesh(woodGeo, woodMat, instCount);
      woodInst.renderOrder = 3;

      const cargoGeo = new THREE.BoxGeometry(dims.dx * 0.92, cargoH, dims.dz * 0.92);
      const cargoMat = new THREE.MeshStandardMaterial({
        map: cargoTex,
        roughness: 0.56,
        metalness: 0.08,
      });
      cargoInst = new THREE.InstancedMesh(cargoGeo, cargoMat, instCount);
      cargoInst.castShadow = !isSoftwareGl;
      cargoInst.receiveShadow = true;
      cargoInst.renderOrder = 4;

      const emptyGeo = new THREE.BoxGeometry(dims.dx * 0.88, dims.dy * 0.86, dims.dz * 0.88);
      const isTargetSelection = !!pickingFor || mode === 'drag';
      const initialEmptyEffOpacity = computeEffectiveRackOpacity(curRackOpacity);
      const emptyMat = new THREE.MeshBasicMaterial({
        color: isTargetSelection ? 0x22d3ee : 0x3b424b,
        wireframe: true,
        transparent: true,
        opacity: computeEmptyMatOpacity(initialEmptyEffOpacity, isTargetSelection),
        depthWrite: false,
      });
      emptyInst = new THREE.InstancedMesh(emptyGeo, emptyMat, instCount);
      emptyInst.renderOrder = 1;
      emptyMatRef = emptyMat;
      applyRackOpacity(curRackOpacity);

      // Invisible unified raycast proxy boxes for reliable hover/click on both occupied & empty slots
      const hitGeo = new THREE.BoxGeometry(dims.dx, dims.dy, dims.dz);
      const hitMat = new THREE.MeshBasicMaterial({ visible: false });
      slotHitBoxes = new THREE.InstancedMesh(hitGeo, hitMat, instCount);
      slotHitBoxes.layers.set(1);

      const inboundPendingSlots = new Set<number>();
      for (const qCmd of moveQueueRef.current) {
        if (qCmd.kind === 'inbound' && qCmd.toSlot !== null) {
          inboundPendingSlots.add(qCmd.toSlot);
        }
      }

      for (let idx = 0; idx < instCount; idx++) {
        const { row, col, lvl } = slotIndexToRCL(idx, l);
        const pos = palletWorldPos(row, col, lvl, p, l, _v3A);

        // Hit box always sits at full slot center
        _dummy.position.copy(pos);
        _dummy.rotation.set(0, 0, 0);
        _dummy.scale.set(1, 1, 1);
        _dummy.updateMatrix();
        slotHitBoxes.setMatrixAt(idx, _dummy.matrix);

        const occupied = occupiedSlotToPallet.get(idx);
        const isHiddenTransit = hiddenSlots.has(idx) || inboundPendingSlots.has(idx);

        if (occupied && !isHiddenTransit) {
          // Wood base
          _dummy.position.set(pos.x, pos.y - dims.dy / 2 + baseH / 2, pos.z);
          _dummy.scale.set(1, 1, 1);
          _dummy.updateMatrix();
          woodInst.setMatrixAt(idx, _dummy.matrix);

          // Cargo block
          _dummy.position.set(pos.x, pos.y - dims.dy / 2 + baseH + cargoH / 2, pos.z);
          _dummy.updateMatrix();
          cargoInst.setMatrixAt(idx, _dummy.matrix);
          const abcCls = stateRef.current.abcClassMap.get(occupied.id);
          _color.setHex(getPalletCargoColorHex(occupied, lvl, cMode, abcCls));
          cargoInst.setColorAt(idx, _color);

          // Hide empty frame for occupied slot
          _dummy.scale.set(0, 0, 0);
          _dummy.updateMatrix();
          emptyInst.setMatrixAt(idx, _dummy.matrix);
        } else {
          // Empty slot
          _dummy.scale.set(0, 0, 0);
          _dummy.updateMatrix();
          woodInst.setMatrixAt(idx, _dummy.matrix);
          cargoInst.setMatrixAt(idx, _dummy.matrix);
          _color.setHex(0x2b2f34);
          cargoInst.setColorAt(idx, _color);

          _dummy.position.copy(pos);
          _dummy.scale.set(1, 1, 1);
          _dummy.updateMatrix();
          emptyInst.setMatrixAt(idx, _dummy.matrix);
        }
      }

      woodInst.instanceMatrix.needsUpdate = true;
      cargoInst.instanceMatrix.needsUpdate = true;
      if (cargoInst.instanceColor) cargoInst.instanceColor.needsUpdate = true;
      emptyInst.instanceMatrix.needsUpdate = true;
      slotHitBoxes.instanceMatrix.needsUpdate = true;

      woodInst.computeBoundingSphere();
      cargoInst.computeBoundingSphere();
      emptyInst.computeBoundingSphere();
      slotHitBoxes.computeBoundingSphere();

      slotGroup.add(woodInst, cargoInst, emptyInst, slotHitBoxes);
      rebuildStagedPallets();
      updateHighlightSprite();
    }

    function updateHighlightSprite() {
      if (highlightSprite) {
        dynamicGroup.remove(highlightSprite);
        highlightSprite.material.map?.dispose();
        highlightSprite.material.dispose();
        highlightSprite = null;
      }

      const {
        params: p,
        layout: l,
        highlightedSlot: hiSlot,
        highlightedLabel: hiLabel,
        selectedPalletId: selId,
        slotAssignments: assigns,
      } = stateRef.current;

      let targetIdx = hiSlot;
      let labelText = hiLabel;

      if (targetIdx === null && selId) {
        const s = assigns.get(selId);
        if (typeof s === 'number') {
          targetIdx = s;
          const pal = stateRef.current.pallets.find((x) => x.id === selId);
          const { row, col, lvl } = slotIndexToRCL(s, l);
          labelText = pal
            ? `${pal.code} · ${locLabel(row, col, lvl, stateRef.current.zoneId)}`
            : locLabel(row, col, lvl, stateRef.current.zoneId);
        }
      }

      if (targetIdx !== null && targetIdx >= 0 && targetIdx < l.total && labelText) {
        const { row, col, lvl } = slotIndexToRCL(targetIdx, l);
        const pos = palletWorldPos(row, col, lvl, p, l, new THREE.Vector3());
        highlightSprite = createLabelSprite(labelText, '#0f766e');
        highlightSprite.position.set(pos.x, pos.y + p.plH / 2 + 0.65, pos.z);
        dynamicGroup.add(highlightSprite);
      } else if (selId && stagedPalletToPos.has(selId)) {
        const pos = stagedPalletToPos.get(selId)!;
        const pal = stateRef.current.pallets.find((x) => x.id === selId);
        const dims = getDimsForPallet(p, l);
        const txt = pal?.staged?.doCode
          ? `${pal.code} · Chờ duyệt (${pal.staged.doCode})`
          : `${pal?.code || ''} · Chờ duyệt`;
        highlightSprite = createLabelSprite(txt, '#d97706');
        highlightSprite.position.set(pos.x, dims.dy + 0.65, pos.z);
        dynamicGroup.add(highlightSprite);
      }
    }

    /**
     * Builds collision-free 3D cargo truck + forklift path waypoints between rack slots and dock.
     * Forklift always drives nose-first along aisles and rotates in place before engaging racks.
     */
    function buildMoveWaypoints(cmd: PalletMoveCommand, activeFork: ForkliftRig): Waypoint[] {
      const { params: p, layout: l } = stateRef.current;
      const crossCoord = -2.2;
      const dInfo = getDockGeometryInfo(p, l, cmd.kind === 'outbound' ? 'out' : 'in');
      const forkLabel = activeFork === forkliftIn ? 'Xe nhập' : 'Xe xuất';
      const travelForkY = 0.22;
      const wps: Waypoint[] = [];

      const yawAlongCross = (fromV: THREE.Vector3, toV: THREE.Vector3) =>
        Math.atan2(-(toV.z - fromV.z), toV.x - fromV.x);

      const slotCoordInfo = (slotIdx: number) => {
        const { row, col, lvl } = slotIndexToRCL(slotIdx, l);
        const slotPos = palletWorldPos(row, col, lvl, p, l, new THREE.Vector3());
        const aisleOffset = getAisleOffsetForRow(row, p, l);
        const rackY = Math.max(0.05, lvl * (p.plH + p.lvlGap));

        // Position in the aisle directly facing the slot
        const aisleStand = l.alongLength
          ? new THREE.Vector3(slotPos.x, 0, aisleOffset)
          : new THREE.Vector3(aisleOffset, 0, slotPos.z);

        // Direction into rack bay
        const dirToSlot = new THREE.Vector3(
          slotPos.x - aisleStand.x,
          0,
          slotPos.z - aisleStand.z
        ).normalize();
        const yawFacingSlot = Math.atan2(-dirToSlot.z, dirToSlot.x);

        // Forklift stop point so cargoAnchor (+1.4m along +X) lands at slotPos
        const engageStand = new THREE.Vector3(
          slotPos.x - dirToSlot.x * 1.4,
          0,
          slotPos.z - dirToSlot.z * 1.4
        );

        // Cross-aisle entry for this row's aisle
        const aisleEntry = l.alongLength
          ? new THREE.Vector3(crossCoord, 0, aisleOffset)
          : new THREE.Vector3(aisleOffset, 0, crossCoord);

        const yawAlongAisle = l.alongLength ? 0 : -Math.PI / 2;
        const yawBackAisle = l.alongLength ? Math.PI : Math.PI / 2;

        return {
          row,
          col,
          lvl,
          label: locLabel(row, col, lvl, stateRef.current.zoneId),
          slotPos,
          aisleStand,
          engageStand,
          aisleEntry,
          rackY,
          yawFacingSlot,
          yawAlongAisle,
          yawBackAisle,
        };
      };

      if (cmd.kind === 'relocate' && cmd.fromSlot !== null && cmd.toSlot !== null) {
        const src = slotCoordInfo(cmd.fromSlot);
        const dst = slotCoordInfo(cmd.toSlot);

        // Drive into source aisle nose-first, then turn to face slot
        wps.push({
          pos: src.aisleEntry.clone(),
          yaw: src.yawAlongAisle,
          forkY: travelForkY,
          phaseLabel: `${forkLabel} tới ${src.label} lấy ${cmd.palletCode}`,
        });
        wps.push({ pos: src.aisleStand.clone(), yaw: src.yawAlongAisle, forkY: travelForkY });
        wps.push({ pos: src.aisleStand.clone(), yaw: src.yawFacingSlot, forkY: src.rackY });
        wps.push({
          pos: src.engageStand.clone(),
          yaw: src.yawFacingSlot,
          forkY: src.rackY,
          action: 'attach',
        });
        wps.push({ pos: src.aisleStand.clone(), yaw: src.yawFacingSlot, forkY: src.rackY + 0.16 });
        wps.push({ pos: src.aisleStand.clone(), yaw: src.yawBackAisle, forkY: travelForkY });

        // Route via cross-aisle if changing row
        if (Math.abs(src.aisleEntry.distanceTo(dst.aisleEntry)) > 0.25 || src.row !== dst.row) {
          wps.push({
            pos: src.aisleEntry.clone(),
            yaw: src.yawBackAisle,
            forkY: travelForkY,
            phaseLabel: `${forkLabel} chuyển ${cmd.palletCode} sang ${dst.label}`,
          });
          wps.push({
            pos: dst.aisleEntry.clone(),
            yaw: yawAlongCross(src.aisleEntry, dst.aisleEntry),
            forkY: travelForkY,
          });
          wps.push({ pos: dst.aisleEntry.clone(), yaw: dst.yawAlongAisle, forkY: travelForkY });
        } else {
          wps.push({
            pos: dst.aisleStand.clone(),
            yaw: dst.slotPos.x >= src.slotPos.x ? dst.yawAlongAisle : dst.yawBackAisle,
            forkY: travelForkY,
            phaseLabel: `${forkLabel} chuyển ${cmd.palletCode} sang ${dst.label}`,
          });
        }

        wps.push({ pos: dst.aisleStand.clone(), yaw: dst.yawAlongAisle, forkY: travelForkY });
        wps.push({ pos: dst.aisleStand.clone(), yaw: dst.yawFacingSlot, forkY: dst.rackY + 0.12 });
        wps.push({
          pos: dst.engageStand.clone(),
          yaw: dst.yawFacingSlot,
          forkY: dst.rackY,
          action: 'detach',
        });
        wps.push({ pos: dst.aisleStand.clone(), yaw: dst.yawFacingSlot, forkY: travelForkY });
      } else if (cmd.kind === 'inbound' && cmd.toSlot !== null) {
        const dst = slotCoordInfo(cmd.toSlot);
        // 1. Cargo truck drives into loading bay with pallet on bed; inbound forklift stands ready facing truck
        wps.push({
          pos: dInfo.dockTurnStand.clone(),
          yaw: dInfo.yawToTruck,
          forkY: TRUCK_BED_Y,
          truckPos: dInfo.truckParkedPos.clone(),
          phaseLabel: `1/3 · Xe tải chở ${cmd.palletCode} vào bãi (${forkLabel})`,
        });
        // 2. Forklift slides forks under pallet on truck bed and picks it up
        wps.push({
          pos: dInfo.dockStand.clone(),
          yaw: dInfo.yawToTruck,
          forkY: TRUCK_BED_Y,
          truckPos: dInfo.truckParkedPos.clone(),
          action: 'attach',
          phaseLabel: `2/3 · ${forkLabel} lấy ${cmd.palletCode} từ xe tải`,
        });
        // 3. Lift pallet off truck bed and back out cleanly
        wps.push({
          pos: dInfo.dockTurnStand.clone(),
          yaw: dInfo.yawToTruck,
          forkY: TRUCK_BED_Y + 0.24,
        });
        // 4. Turn into cross-aisle and travel to target row aisle
        wps.push({
          pos: dInfo.crossDockPos.clone(),
          yaw: dst.yawAlongAisle,
          forkY: travelForkY,
          phaseLabel: `3/3 · ${forkLabel} đưa ${cmd.palletCode} vào ${dst.label}`,
        });
        if (dInfo.crossDockPos.distanceTo(dst.aisleEntry) > 0.25) {
          wps.push({
            pos: dst.aisleEntry.clone(),
            yaw: yawAlongCross(dInfo.crossDockPos, dst.aisleEntry),
            forkY: travelForkY,
          });
        }
        wps.push({ pos: dst.aisleEntry.clone(), yaw: dst.yawAlongAisle, forkY: travelForkY });
        // 5. Drive nose-first down aisle to target bay, then turn 90deg and place pallet into rack
        wps.push({ pos: dst.aisleStand.clone(), yaw: dst.yawAlongAisle, forkY: travelForkY });
        wps.push({ pos: dst.aisleStand.clone(), yaw: dst.yawFacingSlot, forkY: dst.rackY + 0.14 });
        wps.push({
          pos: dst.engageStand.clone(),
          yaw: dst.yawFacingSlot,
          forkY: dst.rackY,
          action: 'detach',
        });
        wps.push({ pos: dst.aisleStand.clone(), yaw: dst.yawFacingSlot, forkY: travelForkY });
      } else if (cmd.kind === 'outbound' && cmd.fromSlot !== null) {
        const src = slotCoordInfo(cmd.fromSlot);
        // 1. Outbound forklift drives along cross-aisle & nose-first down rack aisle to source slot
        if (dInfo.crossDockPos.distanceTo(src.aisleEntry) > 0.25) {
          wps.push({
            pos: dInfo.crossDockPos.clone(),
            yaw: yawAlongCross(dInfo.dockTurnStand, dInfo.crossDockPos),
            forkY: travelForkY,
            phaseLabel: `1/3 · ${forkLabel} tới ${src.label} lấy ${cmd.palletCode}`,
          });
          wps.push({
            pos: src.aisleEntry.clone(),
            yaw: yawAlongCross(dInfo.crossDockPos, src.aisleEntry),
            forkY: travelForkY,
          });
        }
        wps.push({
          pos: src.aisleEntry.clone(),
          yaw: src.yawAlongAisle,
          forkY: travelForkY,
          phaseLabel: `1/3 · ${forkLabel} tới ${src.label} lấy ${cmd.palletCode}`,
        });
        wps.push({ pos: src.aisleStand.clone(), yaw: src.yawAlongAisle, forkY: travelForkY });
        wps.push({ pos: src.aisleStand.clone(), yaw: src.yawFacingSlot, forkY: src.rackY });
        wps.push({
          pos: src.engageStand.clone(),
          yaw: src.yawFacingSlot,
          forkY: src.rackY,
          action: 'attach',
        });
        const palForPick = stateRef.current.pallets.find((x) => x.id === cmd.palletId);
        const isPartialPick =
          cmd.source === 'outbound_pick' &&
          typeof cmd.pickQty === 'number' &&
          !!palForPick &&
          cmd.pickQty > 0 &&
          cmd.pickQty < palForPick.qty;

        if (cmd.source === 'outbound_pick') {
          // Stage pallet at outbound dock without driving cargo truck away
          wps.push({ pos: src.aisleStand.clone(), yaw: src.yawFacingSlot, forkY: src.rackY + 0.16 });
          wps.push({
            pos: src.aisleStand.clone(),
            yaw: src.yawBackAisle,
            forkY: travelForkY,
            phaseLabel: `2/3 · ${forkLabel} đưa ${cmd.palletCode} ra bãi xuất`,
          });
          wps.push({ pos: src.aisleEntry.clone(), yaw: src.yawBackAisle, forkY: travelForkY });
          if (src.aisleEntry.distanceTo(dInfo.crossDockPos) > 0.25) {
            wps.push({
              pos: dInfo.crossDockPos.clone(),
              yaw: yawAlongCross(src.aisleEntry, dInfo.crossDockPos),
              forkY: travelForkY,
            });
          }

          if (isPartialPick && palForPick) {
            const remQty = palForPick.qty - cmd.pickQty!;
            wps.push({
              pos: dInfo.dockTurnStand.clone(),
              yaw: dInfo.yawToTruck,
              forkY: 0.26,
              phaseLabel: `2/3 · ${forkLabel} tách ${cmd.pickQty}/${palForPick.qty} ${palForPick.unit} tại bãi xuất`,
            });
            wps.push({
              pos: dInfo.dockStand.clone(),
              yaw: dInfo.yawToTruck,
              forkY: 0.18,
            });
            wps.push({
              pos: dInfo.dockTurnStand.clone(),
              yaw: dInfo.yawToTruck,
              forkY: travelForkY,
              phaseLabel: `3/3 · ${forkLabel} trả phần dư ${remQty} ${palForPick.unit} về ${src.label}`,
            });
            if (dInfo.crossDockPos.distanceTo(src.aisleEntry) > 0.25) {
              wps.push({
                pos: dInfo.crossDockPos.clone(),
                yaw: yawAlongCross(dInfo.dockTurnStand, dInfo.crossDockPos),
                forkY: travelForkY,
              });
              wps.push({
                pos: src.aisleEntry.clone(),
                yaw: yawAlongCross(dInfo.crossDockPos, src.aisleEntry),
                forkY: travelForkY,
              });
            }
            wps.push({ pos: src.aisleEntry.clone(), yaw: src.yawAlongAisle, forkY: travelForkY });
            wps.push({ pos: src.aisleStand.clone(), yaw: src.yawAlongAisle, forkY: travelForkY });
            wps.push({ pos: src.aisleStand.clone(), yaw: src.yawFacingSlot, forkY: src.rackY + 0.14 });
            wps.push({
              pos: src.engageStand.clone(),
              yaw: src.yawFacingSlot,
              forkY: src.rackY,
              action: 'detach',
            });
            wps.push({ pos: src.aisleStand.clone(), yaw: src.yawFacingSlot, forkY: travelForkY });
          } else {
            wps.push({
              pos: dInfo.dockTurnStand.clone(),
              yaw: dInfo.yawToTruck,
              forkY: 0.24,
              phaseLabel: `3/3 · Đặt ${cmd.palletCode} tại bãi xuất chờ đóng gói`,
            });
            wps.push({
              pos: dInfo.dockStand.clone(),
              yaw: dInfo.yawToTruck,
              forkY: 0.14,
              action: 'detach_to_dock',
            });
            wps.push({
              pos: dInfo.dockTurnStand.clone(),
              yaw: dInfo.yawToTruck,
              forkY: travelForkY,
            });
          }
        } else {
          // 2. Lift pallet off rack, back out, and return to loading bay
          wps.push({ pos: src.aisleStand.clone(), yaw: src.yawFacingSlot, forkY: src.rackY + 0.16 });
          wps.push({
            pos: src.aisleStand.clone(),
            yaw: src.yawBackAisle,
            forkY: travelForkY,
            phaseLabel: `2/3 · ${forkLabel} đưa ${cmd.palletCode} ra bãi chất lên xe tải`,
          });
          wps.push({ pos: src.aisleEntry.clone(), yaw: src.yawBackAisle, forkY: travelForkY });
          if (src.aisleEntry.distanceTo(dInfo.crossDockPos) > 0.25) {
            wps.push({
              pos: dInfo.crossDockPos.clone(),
              yaw: yawAlongCross(src.aisleEntry, dInfo.crossDockPos),
              forkY: travelForkY,
            });
          }
          // 3. Face cargo truck & lift pallet to flatbed height
          wps.push({
            pos: dInfo.dockTurnStand.clone(),
            yaw: dInfo.yawToTruck,
            forkY: TRUCK_BED_Y + 0.18,
            truckPos: dInfo.truckParkedPos.clone(),
          });
          wps.push({
            pos: dInfo.dockStand.clone(),
            yaw: dInfo.yawToTruck,
            forkY: TRUCK_BED_Y,
            truckPos: dInfo.truckParkedPos.clone(),
            action: 'detach_to_truck',
          });
          // 4. Forklift backs clear & cargo truck drives out with pallet
          wps.push({
            pos: dInfo.dockTurnStand.clone(),
            yaw: dInfo.yawToTruck,
            forkY: travelForkY,
            phaseLabel: `3/3 · Xe tải chở ${cmd.palletCode} xuất kho (${forkLabel})`,
          });
          wps.push({
            pos: dInfo.dockTurnStand.clone(),
            yaw: dInfo.yawToTruck,
            forkY: travelForkY,
            truckPos: dInfo.truckAwayPos.clone(),
          });
        }
      }

      return wps;
    }

    function buildMotionVisuals(
      cmd: PalletMoveCommand,
      waypoints: Waypoint[],
      dims: { dx: number; dy: number; dz: number }
    ): THREE.MeshBasicMaterial | null {
      disposeGroupChildren(motionVisualGroup);
      const { params: p, layout: l } = stateRef.current;

      const accentHex =
        cmd.kind === 'inbound' ? 0x0284c7 : cmd.kind === 'outbound' ? 0x0f766e : 0xd97706;
      const accentCss =
        cmd.kind === 'inbound' ? '#0284c7' : cmd.kind === 'outbound' ? '#0f766e' : '#d97706';

      // 1. Floor route line tracing forklift movement path
      const routePts: THREE.Vector3[] = [];
      for (const wp of waypoints) {
        const pt = new THREE.Vector3(wp.pos.x, 0.08, wp.pos.z);
        if (routePts.length === 0 || routePts[routePts.length - 1].distanceTo(pt) > 0.15) {
          routePts.push(pt);
        }
      }
      if (routePts.length >= 2) {
        const lineGeo = new THREE.BufferGeometry().setFromPoints(routePts);
        const lineMat = new THREE.LineBasicMaterial({
          color: accentHex,
          transparent: true,
          opacity: 0.9,
        });
        const routeLine = new THREE.Line(lineGeo, lineMat);
        motionVisualGroup.add(routeLine);

        // Glowing waypoint beads along floor path for crisp readability
        const nodeGeo = new THREE.SphereGeometry(0.14, 10, 10);
        const nodeMat = new THREE.MeshBasicMaterial({ color: accentHex });
        for (let i = 0; i < routePts.length - 1; i++) {
          const a = routePts[i];
          const b = routePts[i + 1];
          const segLen = a.distanceTo(b);
          const steps = Math.max(1, Math.floor(segLen / 2.6));
          for (let s = 0; s < steps; s++) {
            const pLerp = new THREE.Vector3().lerpVectors(a, b, s / steps);
            const dot = new THREE.Mesh(nodeGeo, nodeMat);
            dot.position.copy(pLerp);
            motionVisualGroup.add(dot);
          }
        }
      }

      // 2. Highlighted target/source rack slot wireframe & translucent glow box + label
      let slotBeaconMat: THREE.MeshBasicMaterial | null = null;
      const focusSlot = cmd.kind === 'inbound' ? cmd.toSlot : cmd.fromSlot;
      if (focusSlot !== null && focusSlot >= 0 && focusSlot < l.total) {
        const { row, col, lvl } = slotIndexToRCL(focusSlot, l);
        const pos = palletWorldPos(row, col, lvl, p, l, new THREE.Vector3());
        const slotLbl = locLabel(row, col, lvl, stateRef.current.zoneId);

        const boxGeo = new THREE.BoxGeometry(dims.dx * 1.04, dims.dy * 1.04, dims.dz * 1.04);
        slotBeaconMat = new THREE.MeshBasicMaterial({
          color: accentHex,
          transparent: true,
          opacity: 0.24,
          depthWrite: false,
        });
        const beaconBox = new THREE.Mesh(boxGeo, slotBeaconMat);
        beaconBox.position.copy(pos);
        beaconBox.renderOrder = 5;
        motionVisualGroup.add(beaconBox);

        const beaconEdges = new THREE.LineSegments(
          new THREE.EdgesGeometry(boxGeo),
          new THREE.LineBasicMaterial({ color: accentHex, depthWrite: false })
        );
        beaconEdges.position.copy(pos);
        beaconEdges.renderOrder = 6;
        motionVisualGroup.add(beaconEdges);

        const badgeText =
          cmd.kind === 'inbound'
            ? `NHẬP VÀO ĐÂY · ${slotLbl}`
            : cmd.kind === 'outbound'
            ? `LẤY TẠI ĐÂY · ${slotLbl}`
            : `LẤY · ${slotLbl}`;
        const slotSpr = createLabelSprite(badgeText, accentCss);
        slotSpr.position.set(pos.x, pos.y + dims.dy / 2 + 0.85, pos.z);
        motionVisualGroup.add(slotSpr);
      }

      if (cmd.kind === 'relocate' && cmd.toSlot !== null && cmd.toSlot >= 0 && cmd.toSlot < l.total) {
        const { row, col, lvl } = slotIndexToRCL(cmd.toSlot, l);
        const pos = palletWorldPos(row, col, lvl, p, l, new THREE.Vector3());
        const dstGeo = new THREE.BoxGeometry(dims.dx * 1.04, dims.dy * 1.04, dims.dz * 1.04);
        const dstEdges = new THREE.LineSegments(
          new THREE.EdgesGeometry(dstGeo),
          new THREE.LineBasicMaterial({ color: 0x22d3ee, depthWrite: false })
        );
        dstEdges.position.copy(pos);
        dstEdges.renderOrder = 6;
        motionVisualGroup.add(dstEdges);
        const dstSpr = createLabelSprite(
          `ĐẶT VÀO · ${locLabel(row, col, lvl, stateRef.current.zoneId)}`,
          '#22d3ee'
        );
        dstSpr.position.set(pos.x, pos.y + dims.dy / 2 + 0.85, pos.z);
        motionVisualGroup.add(dstSpr);
      }

      return slotBeaconMat;
    }

    function distPointToSeg2DSq(
      px: number,
      pz: number,
      ax: number,
      az: number,
      bx: number,
      bz: number
    ): number {
      const abx = bx - ax;
      const abz = bz - az;
      const lenSq = abx * abx + abz * abz;
      if (lenSq < 1e-6) {
        const dx = px - ax;
        const dz = pz - az;
        return dx * dx + dz * dz;
      }
      const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / lenSq));
      const cx = ax + t * abx;
      const cz = az + t * abz;
      const dx = px - cx;
      const dz = pz - cz;
      return dx * dx + dz * dz;
    }

    function buildSafeAisleExitIfInsideRacks(
      fork: ForkliftRig,
      p: WarehouseParams,
      l: WarehouseLayout,
      phaseLabel?: string
    ): Waypoint[] {
      const crossCoord = -2.2;
      const pos = fork.root.position;
      const insideCoord = l.alongLength ? pos.x : pos.z;
      if (insideCoord <= -0.5) return [];

      const exitPos = l.alongLength
        ? new THREE.Vector3(crossCoord, 0, pos.z)
        : new THREE.Vector3(pos.x, 0, crossCoord);
      const exitYaw = l.alongLength ? Math.PI : Math.PI / 2;
      return [
        {
          pos: exitPos,
          yaw: exitYaw,
          forkY: 0.22,
          actorFork: fork,
          phaseLabel,
        },
      ];
    }

    function startNextQueuedAnimation() {
      if (activeAnim || moveQueueRef.current.length === 0) return;
      const cmd = moveQueueRef.current[0];
      const { params: p, layout: l } = stateRef.current;
      const dims = getDimsForPallet(p, l);
      const dInfoIn = getDockGeometryInfo(p, l, 'in');
      const dInfoOut = getDockGeometryInfo(p, l, 'out');
      const dInfo = cmd.kind === 'outbound' ? dInfoOut : dInfoIn;
      const activeTruck: CargoTruckRig | null =
        cmd.kind === 'inbound'
          ? cargoTruckIn
          : cmd.kind === 'outbound' && cmd.source !== 'outbound_pick'
          ? cargoTruckOut
          : null;

      // Assign forklift by command kind: inbound -> forkliftIn, outbound -> forkliftOut, relocate -> nearest to source slot
      let activeFork: ForkliftRig = forkliftIn;
      if (cmd.kind === 'outbound') {
        activeFork = forkliftOut;
      } else if (cmd.kind === 'relocate' && cmd.fromSlot !== null && cmd.fromSlot >= 0 && cmd.fromSlot < l.total) {
        const { row, col, lvl } = slotIndexToRCL(cmd.fromSlot, l);
        const srcPos = palletWorldPos(row, col, lvl, p, l, _v3A);
        const distInSq = forkliftIn.root.position.distanceToSquared(srcPos);
        const distOutSq = forkliftOut.root.position.distanceToSquared(srcPos);
        activeFork = distInSq <= distOutSq ? forkliftIn : forkliftOut;
      }
      const otherFork: ForkliftRig = activeFork === forkliftIn ? forkliftOut : forkliftIn;
      const activeForkLabel = activeFork === forkliftIn ? 'Xe nhập' : 'Xe xuất';
      const otherForkLabel = otherFork === forkliftIn ? 'Xe nhập' : 'Xe xuất';

      // Ensure trucks stay parked in their own bays before starting
      positionTrucksIdle();

      const lvlForColor =
        cmd.fromSlot !== null
          ? slotIndexToRCL(cmd.fromSlot, l).lvl
          : cmd.toSlot !== null
          ? slotIndexToRCL(cmd.toSlot, l).lvl
          : 0;
      const palForColor = stateRef.current.pallets.find((x) => x.id === cmd.palletId);
      const abcCls = palForColor ? stateRef.current.abcClassMap.get(palForColor.id) : undefined;
      const cargoColor = palForColor
        ? getPalletCargoColorHex(palForColor, lvlForColor, stateRef.current.colorViewMode, abcCls)
        : LEVEL_COLORS[lvlForColor % LEVEL_COLORS.length];
      const palletMesh = createCompositePalletMesh(dims.dx, dims.dy, dims.dz, cargoColor, cargoTex);

      // Attach floating tracking badge directly above moving pallet
      const badgeColor =
        cmd.kind === 'inbound' ? '#0284c7' : cmd.kind === 'outbound' ? '#0f766e' : '#d97706';
      const badgePrefix =
        cmd.kind === 'inbound' ? 'NHẬP' : cmd.kind === 'outbound' ? 'XUẤT' : 'CHUYỂN';
      const palletTag = createLabelSprite(`${badgePrefix}: ${cmd.palletCode}`, badgeColor);
      palletTag.position.set(0, dims.dy + 0.65, 0);
      palletMesh.add(palletTag);

      let onTruck = false;
      if (cmd.kind === 'inbound' && cmd.toSlot !== null) {
        hiddenSlots.add(cmd.toSlot);
        rebuildSlots();
        // Start inbound truck outside inbound bay carrying the pallet on its flatbed
        cargoTruckIn.root.position.copy(dInfo.truckAwayPos);
        cargoTruckIn.root.rotation.y = dInfo.yawToTruck;
        cargoTruckIn.cargoAnchor.add(palletMesh);
        palletMesh.position.set(0, 0, 0);
        palletMesh.rotation.set(0, 0, 0);
        onTruck = true;
      } else if (cmd.fromSlot !== null) {
        const { row, col, lvl } = slotIndexToRCL(cmd.fromSlot, l);
        const pos = palletWorldPos(row, col, lvl, p, l, new THREE.Vector3());
        palletMesh.position.set(pos.x, pos.y - dims.dy / 2, pos.z);
        hiddenSlots.add(cmd.fromSlot);
        rebuildSlots();
        dynamicGroup.add(palletMesh);
        if (activeTruck) {
          activeTruck.root.position.copy(dInfo.truckParkedPos);
          activeTruck.root.rotation.y = dInfo.yawToTruck;
        }
      } else {
        palletMesh.position.set(dInfo.dockPos.x, 0, dInfo.dockPos.z);
        dynamicGroup.add(palletMesh);
      }

      const baseWaypoints = buildMoveWaypoints(cmd, activeFork);
      if (baseWaypoints.length === 0) {
        dynamicGroup.remove(palletMesh);
        cargoTruckIn.cargoAnchor.remove(palletMesh);
        cargoTruckOut.cargoAnchor.remove(palletMesh);
        disposeGroupChildren(motionVisualGroup);
        hiddenSlots.clear();
        callbacksRef.current.onCompleteMove(cmd);
        return;
      }

      // If activeFork finished its previous move inside a rack aisle, exit smoothly to cross-aisle first
      const activeExitWaypoints = buildSafeAisleExitIfInsideRacks(activeFork, p, l);

      // Prevent the two forklifts from ever driving through each other:
      // check if otherFork stands within 2.5m of crossDockPos or any segment along activeFork's route
      const ox = otherFork.root.position.x;
      const oz = otherFork.root.position.z;
      const clearRadiusSq = 2.5 * 2.5;
      let isObstructing =
        (ox - dInfo.crossDockPos.x) * (ox - dInfo.crossDockPos.x) +
          (oz - dInfo.crossDockPos.z) * (oz - dInfo.crossDockPos.z) <
        clearRadiusSq;

      const checkPts = [
        activeFork.root.position,
        ...activeExitWaypoints.map((w) => w.pos),
        ...baseWaypoints.map((w) => w.pos),
      ];
      if (!isObstructing) {
        for (let i = 0; i < checkPts.length; i++) {
          const pt = checkPts[i];
          if ((ox - pt.x) * (ox - pt.x) + (oz - pt.z) * (oz - pt.z) < clearRadiusSq) {
            isObstructing = true;
            break;
          }
          if (i > 0) {
            const prev = checkPts[i - 1];
            if (distPointToSeg2DSq(ox, oz, prev.x, prev.z, pt.x, pt.z) < clearRadiusSq) {
              isObstructing = true;
              break;
            }
          }
        }
      }

      const yieldWaypoints: Waypoint[] = [];
      if (isObstructing) {
        const otherDockInfo = otherFork === forkliftIn ? dInfoIn : dInfoOut;
        const yieldLabel = `${otherForkLabel} lùi nhường đường cho ${activeForkLabel}`;
        const otherExit = buildSafeAisleExitIfInsideRacks(otherFork, p, l, yieldLabel);
        yieldWaypoints.push(...otherExit);
        if (otherFork.root.position.distanceTo(otherDockInfo.dockTurnStand) > 0.35 || otherExit.length > 0) {
          yieldWaypoints.push({
            pos: otherDockInfo.dockTurnStand.clone(),
            yaw: otherDockInfo.yawToTruck,
            forkY: 0.18,
            actorFork: otherFork,
            phaseLabel: yieldLabel,
          });
        }
      }

      const waypoints: Waypoint[] = [...yieldWaypoints, ...activeExitWaypoints, ...baseWaypoints];
      const slotBeaconMat = buildMotionVisuals(cmd, baseWaypoints, dims);
      const firstActorFork = waypoints[0]?.actorFork ?? activeFork;

      activeAnim = {
        cmd,
        fork: activeFork,
        truck: activeTruck,
        waypoints,
        segIndex: 0,
        segProgress: 0,
        palletMesh,
        attached: false,
        onTruck,
        startPos: firstActorFork.root.position.clone(),
        startYaw: firstActorFork.root.rotation.y,
        startForkY: firstActorFork.carriage.position.y,
        startTruckPos: activeTruck ? activeTruck.root.position.clone() : new THREE.Vector3(),
        slotBeaconMat,
      };

      const initialLabel =
        waypoints[0]?.phaseLabel ||
        (cmd.kind === 'inbound'
          ? `${activeForkLabel} đang nhập ${cmd.palletCode}`
          : cmd.kind === 'outbound'
          ? `${activeForkLabel} đang xuất ${cmd.palletCode}`
          : `${activeForkLabel} đang chuyển ${cmd.palletCode}`);
      callbacksRef.current.setActiveMotionLabel(initialLabel);
      requestRender();
    }

    function enqueueRandomSimulationStep() {
      const { pallets: plist, slotAssignments: assigns, layout: l } = stateRef.current;
      if (l.total <= 1) return;
      const inStock = plist.filter((x) => !palletStatus(x).out && !x.staged);
      if (inStock.length === 0) return;

      const occupiedSet = new Set<number>(assigns.values());
      const freeSlots: number[] = [];
      for (let i = 0; i < l.total; i++) {
        if (!occupiedSet.has(i)) freeSlots.push(i);
      }
      if (freeSlots.length === 0) return;

      const randPallet = inStock[Math.floor(Math.random() * inStock.length)];
      const fromSlot = assigns.get(randPallet.id);
      if (typeof fromSlot !== 'number') return;

      const toSlot = freeSlots[Math.floor(Math.random() * freeSlots.length)];
      callbacksRef.current.onEnqueueMove({
        kind: 'relocate',
        palletId: randPallet.id,
        palletCode: randPallet.code,
        palletName: randPallet.name,
        fromSlot,
        toSlot,
      });
    }

    // Raycasting & Pointer Interactions
    const raycaster = new THREE.Raycaster();
    raycaster.layers.set(1);
    const pointerNdc = new THREE.Vector2();
    let pointerDownXY = { x: 0, y: 0 };
    let lastHoverCheck = 0;

    function updatePointerNdc(e: PointerEvent) {
      const rect = domEl.getBoundingClientRect();
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    }

    function findNearestSlotToWorldPos(worldPos: THREE.Vector3, forcedLvl?: number | null): number | null {
      const { params: p, layout: l } = stateRef.current;
      if (l.total <= 0) return null;
      let bestSlot: number | null = null;
      let bestDist = Infinity;

      const minLvl = forcedLvl !== null && forcedLvl !== undefined ? Math.max(0, Math.min(l.levels - 1, forcedLvl)) : 0;
      const maxLvl = forcedLvl !== null && forcedLvl !== undefined ? minLvl : l.levels - 1;

      for (let lvl = minLvl; lvl <= maxLvl; lvl++) {
        for (let r = 0; r < l.numRows; r++) {
          for (let c = 0; c < l.perRow; c++) {
            const pos = palletWorldPos(r, c, lvl, p, l, _v3B);
            const d = pos.distanceToSquared(worldPos);
            if (d < bestDist) {
              bestDist = d;
              bestSlot = rclToSlotIndex(r, c, lvl, l);
            }
          }
        }
      }
      return bestSlot;
    }

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      pointerDownXY = { x: e.clientX, y: e.clientY };

      const {
        interactionMode: mode,
        params: p,
        layout: l,
        pickingDestinationFor: pickingFor,
      } = stateRef.current;

      if (mode !== 'drag' || pickingFor || !slotHitBoxes) return;

      updatePointerNdc(e);
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObject(slotHitBoxes, false);
      if (hits.length > 0 && typeof hits[0].instanceId === 'number') {
        const slotIdx = hits[0].instanceId;
        const pal = occupiedSlotToPallet.get(slotIdx);
        if (pal) {
          controls.enabled = false;
          domEl.setPointerCapture(e.pointerId);

          const { row, col, lvl } = slotIndexToRCL(slotIdx, l);
          const pos = palletWorldPos(row, col, lvl, p, l, new THREE.Vector3());
          const dims = getDimsForPallet(p, l);
          const mesh = createCompositePalletMesh(
            dims.dx,
            dims.dy,
            dims.dz,
            LEVEL_COLORS[lvl % LEVEL_COLORS.length],
            cargoTex
          );
          mesh.position.set(pos.x, pos.y - dims.dy / 2 + 0.15, pos.z);
          dynamicGroup.add(mesh);

          hiddenSlots.add(slotIdx);
          rebuildSlots();

          _dragPlane.set(new THREE.Vector3(0, 1, 0), -(pos.y - dims.dy / 2));
          dragSnapBox.scale.set(dims.dx * 1.04, dims.dy * 1.04, dims.dz * 1.04);
          dragSnapBox.position.copy(pos);
          dragSnapBox.visible = true;

          dragState = {
            pallet: pal,
            fromSlot: slotIdx,
            mesh,
            targetSlot: slotIdx,
            baseY: pos.y - dims.dy / 2,
          };
          callbacksRef.current.setDragLevelOffset(lvl);
          callbacksRef.current.onSelectPallet(pal.id, slotIdx);
          requestRender();
        }
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      updatePointerNdc(e);

      if (dragState) {
        const { params: p, layout: l, dragLevelOffset: forcedLvl } = stateRef.current;
        raycaster.setFromCamera(pointerNdc, camera);
        if (raycaster.ray.intersectPlane(_dragPlane, _rayHit)) {
          const clampedX = THREE.MathUtils.clamp(_rayHit.x, 0.5, p.L - 0.5);
          const clampedZ = THREE.MathUtils.clamp(_rayHit.z, 0.5, p.W - 0.5);
          const liftLvl = forcedLvl ?? slotIndexToRCL(dragState.fromSlot, l).lvl;
          const targetY = liftLvl * (p.plH + p.lvlGap);

          dragState.mesh.position.set(clampedX, targetY + 0.18, clampedZ);
          _v3A.set(clampedX, targetY + p.plH / 2, clampedZ);
          const snapSlot = findNearestSlotToWorldPos(_v3A, liftLvl);
          dragState.targetSlot = snapSlot;

          if (snapSlot !== null) {
            const { row, col, lvl } = slotIndexToRCL(snapSlot, l);
            const snapPos = palletWorldPos(row, col, lvl, p, l, _v3B);
            dragSnapBox.position.copy(snapPos);
            const isOccupied =
              occupiedSlotToPallet.has(snapSlot) && snapSlot !== dragState.fromSlot;
            (dragSnapBox.material as THREE.LineBasicMaterial).color.setHex(
              isOccupied ? 0xf59e0b : 0x22d3ee
            );
            callbacksRef.current.setHoveredInfo({
              label: `Thả vào: ${locLabel(row, col, lvl, stateRef.current.zoneId)}`,
              palletCode: dragState.pallet.code,
              palletName: isOccupied ? 'Sẽ hoán đổi vị trí' : 'Vị trí trống',
            });
          }
          requestRender();
        }
        return;
      }

      const now = performance.now();
      if (now - lastHoverCheck < 55 || (!slotHitBoxes && stagedHitMeshes.length === 0)) return;
      lastHoverCheck = now;

      raycaster.setFromCamera(pointerNdc, camera);
      const slotHits = slotHitBoxes ? raycaster.intersectObject(slotHitBoxes, false) : [];
      const stagedHits =
        stagedHitMeshes.length > 0 ? raycaster.intersectObjects(stagedHitMeshes, false) : [];
      const nearestStaged = stagedHits[0];
      const nearestSlot = slotHits[0];
      const useStaged =
        !stateRef.current.pickingDestinationFor &&
        Boolean(nearestStaged) &&
        (!nearestSlot || nearestStaged.distance <= nearestSlot.distance);

      if (useStaged && nearestStaged) {
        const stagedPal = stagedHitToPallet.get(nearestStaged.object);
        if (stagedPal) {
          const doCode = stagedPal.staged?.doCode || '';
          domEl.style.cursor = 'pointer';
          callbacksRef.current.setHoveredInfo({
            label: 'Bãi xuất (OUT)',
            palletCode: stagedPal.code,
            palletName: stagedPal.name,
            palletQtyText: `${stagedPal.qty} ${stagedPal.unit}`,
            statusBadge: doCode
              ? `Chờ duyệt (chờ kế toán) · ${doCode}`
              : 'Chờ duyệt (chờ kế toán)',
          });
          return;
        }
      }

      if (nearestSlot && typeof nearestSlot.instanceId === 'number') {
        const slotIdx = nearestSlot.instanceId;
        const { row, col, lvl } = slotIndexToRCL(slotIdx, stateRef.current.layout);
        const pal = occupiedSlotToPallet.get(slotIdx);
        domEl.style.cursor = pal || stateRef.current.pickingDestinationFor ? 'pointer' : 'grab';
        callbacksRef.current.setHoveredInfo({
          label: locLabel(row, col, lvl, stateRef.current.zoneId),
          palletCode: pal?.code,
          palletName: pal?.name,
          palletQtyText: pal ? `${pal.qty} ${pal.unit}` : undefined,
        });
      } else {
        domEl.style.cursor = 'grab';
        callbacksRef.current.setHoveredInfo(null);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (dragState) {
        controls.enabled = true;
        if (domEl.hasPointerCapture(e.pointerId)) {
          domEl.releasePointerCapture(e.pointerId);
        }
        dragSnapBox.visible = false;
        dynamicGroup.remove(dragState.mesh);
        hiddenSlots.delete(dragState.fromSlot);

        const targetSlot = dragState.targetSlot;
        const palId = dragState.pallet.id;
        const fromSlot = dragState.fromSlot;
        dragState = null;
        callbacksRef.current.setDragLevelOffset(null);

        if (targetSlot !== null && targetSlot !== fromSlot) {
          callbacksRef.current.onInstantRelocate(palId, targetSlot);
        } else {
          rebuildSlots();
        }
        requestRender();
        return;
      }

      // Click detection (< 6px drag threshold)
      const moveDist = Math.hypot(e.clientX - pointerDownXY.x, e.clientY - pointerDownXY.y);
      if (moveDist > 6 || (!slotHitBoxes && stagedHitMeshes.length === 0)) return;

      updatePointerNdc(e);
      raycaster.setFromCamera(pointerNdc, camera);
      const slotHits = slotHitBoxes ? raycaster.intersectObject(slotHitBoxes, false) : [];
      const stagedHits =
        stagedHitMeshes.length > 0 ? raycaster.intersectObjects(stagedHitMeshes, false) : [];
      const nearestStaged = stagedHits[0];
      const nearestSlot = slotHits[0];
      const useStaged =
        Boolean(nearestStaged) &&
        (!nearestSlot || nearestStaged.distance <= nearestSlot.distance);

      const pickingForId = stateRef.current.pickingDestinationFor;

      if (!pickingForId && useStaged && nearestStaged) {
        const stagedPal = stagedHitToPallet.get(nearestStaged.object);
        if (stagedPal) {
          callbacksRef.current.onSelectPallet(stagedPal.id, null);
          return;
        }
      }

      if (!nearestSlot || typeof nearestSlot.instanceId !== 'number') {
        if (!pickingForId) {
          callbacksRef.current.onSelectPallet(null, null);
        }
        return;
      }

      const slotIdx = nearestSlot.instanceId;

      if (pickingForId) {
        const pal = stateRef.current.pallets.find((x) => x.id === pickingForId);
        const fromSlot = stateRef.current.slotAssignments.get(pickingForId) ?? null;
        callbacksRef.current.setPickingDestinationFor(null);
        if (pal && fromSlot !== slotIdx) {
          callbacksRef.current.onEnqueueMove({
            kind: 'relocate',
            palletId: pal.id,
            palletCode: pal.code,
            palletName: pal.name,
            fromSlot,
            toSlot: slotIdx,
          });
        }
        return;
      }

      const pal = occupiedSlotToPallet.get(slotIdx);
      if (pal) {
        callbacksRef.current.onSelectPallet(pal.id, slotIdx);
      } else {
        callbacksRef.current.onSelectPallet(null, slotIdx);
      }
    };

    domEl.addEventListener('pointerdown', onPointerDown);
    domEl.addEventListener('pointermove', onPointerMove);
    domEl.addEventListener('pointerup', onPointerUp);

    // ResizeObserver for container (deferred via rAF to avoid ResizeObserver loop notifications)
    let resizeRafId = 0;
    let lastW = 0;
    let lastH = 0;
    const resize = () => {
      resizeRafId = 0;
      if (disposed) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w < 10 || h < 10 || (w === lastW && h === lastH)) return;
      lastW = w;
      lastH = h;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      requestRender();
    };
    const ro = new ResizeObserver(() => {
      if (resizeRafId) return;
      resizeRafId = window.requestAnimationFrame(resize);
    });
    ro.observe(container);

    // Build initial scene
    rebuildStaticAndRacks();
    rebuildSlots();
    positionVehiclesIdle();
    applyCameraPreset('overview', true);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    // Frame Loop with Software-WebGL afterDraw Pacing
    function afterDraw(cb: () => void) {
      if (disposed) return;
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (!gl || typeof gl.fenceSync !== 'function') {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function stepSimulationAndRender() {
      if (disposed) return;
      const dt = Math.min(clock.getDelta(), 0.08);
      const elapsed = clock.elapsedTime;
      let needsAnotherFrame = false;

      // 1. Smooth Camera Preset / Fly-to Damping
      if (camGoalPos && camGoalTarget) {
        const lambda = 6.5;
        camera.position.x = THREE.MathUtils.damp(camera.position.x, camGoalPos.x, lambda, dt);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, camGoalPos.y, lambda, dt);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, camGoalPos.z, lambda, dt);
        controls.target.x = THREE.MathUtils.damp(controls.target.x, camGoalTarget.x, lambda, dt);
        controls.target.y = THREE.MathUtils.damp(controls.target.y, camGoalTarget.y, lambda, dt);
        controls.target.z = THREE.MathUtils.damp(controls.target.z, camGoalTarget.z, lambda, dt);

        if (
          camera.position.distanceTo(camGoalPos) < 0.08 &&
          controls.target.distanceTo(camGoalTarget) < 0.08
        ) {
          camGoalPos = null;
          camGoalTarget = null;
        } else {
          needsAnotherFrame = true;
        }
      }

      if (controls.update()) {
        needsAnotherFrame = true;
      }

      // 2. Highlight Pulse on Selected / Searched Pallet
      const {
        highlightedSlot: hiSlot,
        selectedPalletId: selId,
        slotAssignments: assigns,
        layout: l,
        simPlaying: isSimPlaying,
        simPaused: isSimPaused,
        simSpeed: speedMult,
      } = stateRef.current;

      const activeHiSlot =
        hiSlot !== null ? hiSlot : selId ? assigns.get(selId) ?? null : null;

      if (
        activeHiSlot !== null &&
        cargoInst &&
        activeHiSlot >= 0 &&
        activeHiSlot < l.total &&
        occupiedSlotToPallet.has(activeHiSlot) &&
        !hiddenSlots.has(activeHiSlot)
      ) {
        const pulse = (Math.sin(elapsed * 5.2) + 1) * 0.5;
        const { lvl } = slotIndexToRCL(activeHiSlot, l);
        const hiPal = occupiedSlotToPallet.get(activeHiSlot)!;
        const hiAbc = stateRef.current.abcClassMap.get(hiPal.id);
        _color
          .setHex(getPalletCargoColorHex(hiPal, lvl, stateRef.current.colorViewMode, hiAbc))
          .lerp(_hiColor, 0.25 + 0.55 * pulse);
        cargoInst.setColorAt(activeHiSlot, _color);
        if (cargoInst.instanceColor) cargoInst.instanceColor.needsUpdate = true;
        needsAnotherFrame = true;
      }

      // 3. Auto Simulation Queue Feeder
      if (!isSimPaused && isSimPlaying && !activeAnim && moveQueueRef.current.length === 0) {
        simCooldown -= dt * speedMult;
        if (simCooldown <= 0) {
          enqueueRandomSimulationStep();
          simCooldown = 0.7;
        }
        needsAnotherFrame = true;
      }

      // 4. Start Queued Forklift Animation
      if (!isSimPaused && !activeAnim && moveQueueRef.current.length > 0) {
        startNextQueuedAnimation();
      }

      // 5. Advance Cargo Truck + Forklift & Pallet Kinematics
      if (activeAnim && !isSimPaused) {
        needsAnotherFrame = true;
        const wp = activeAnim.waypoints[activeAnim.segIndex];
        const stepFork = wp.actorFork ?? activeAnim.fork;
        const dist = activeAnim.startPos.distanceTo(wp.pos);
        const truckDist = wp.truckPos ? activeAnim.startTruckPos.distanceTo(wp.truckPos) : 0;
        const liftDelta = Math.abs(activeAnim.startForkY - wp.forkY);
        let dYawTotal = wp.yaw - activeAnim.startYaw;
        while (dYawTotal > Math.PI) dYawTotal -= Math.PI * 2;
        while (dYawTotal < -Math.PI) dYawTotal += Math.PI * 2;

        const travelSpeed = 5.8 * speedMult;
        const truckSpeed = 4.6 * speedMult;
        const liftSpeed = 2.0 * speedMult;
        const turnTime = Math.abs(dYawTotal) / (2.8 * speedMult);
        const duration = Math.max(
          0.32,
          dist / travelSpeed,
          truckDist / truckSpeed,
          liftDelta / liftSpeed,
          turnTime
        );

        activeAnim.segProgress = Math.min(1, activeAnim.segProgress + dt / duration);
        const ease =
          activeAnim.segProgress < 0.5
            ? 2 * activeAnim.segProgress * activeAnim.segProgress
            : 1 - Math.pow(-2 * activeAnim.segProgress + 2, 2) / 2;

        stepFork.root.position.lerpVectors(activeAnim.startPos, wp.pos, ease);
        stepFork.root.rotation.y = activeAnim.startYaw + dYawTotal * ease;

        stepFork.carriage.position.y = THREE.MathUtils.lerp(
          activeAnim.startForkY,
          wp.forkY,
          ease
        );

        if (activeAnim.slotBeaconMat) {
          activeAnim.slotBeaconMat.opacity = 0.16 + 0.18 * ((Math.sin(elapsed * 6.0) + 1) * 0.5);
        }

        // Move active cargo truck when segment specifies truckPos
        if (wp.truckPos && activeAnim.truck) {
          activeAnim.truck.root.position.lerpVectors(activeAnim.startTruckPos, wp.truckPos, ease);
          const truckSpin = (truckDist * dt * speedMult) / 0.36;
          for (const tw of activeAnim.truck.wheels) {
            tw.rotation.z -= truckSpin;
          }
        }
        if (activeAnim.truck) {
          activeAnim.truck.beacon.rotation.y += dt * 6;
        }

        // Spin moving forklift wheels proportional to linear movement
        const wheelSpin = (dist * dt * speedMult) / 0.25;
        for (const w of stepFork.wheels) {
          w.rotation.z -= wheelSpin;
        }
        stepFork.beacon.rotation.y += dt * 8;
        if (stepFork !== activeAnim.fork) {
          activeAnim.fork.beacon.rotation.y += dt * 4;
        }

        if (activeAnim.segProgress >= 1) {
          if (wp.action === 'attach' && !activeAnim.attached) {
            activeAnim.attached = true;
            if (activeAnim.onTruck && activeAnim.truck) {
              activeAnim.truck.cargoAnchor.remove(activeAnim.palletMesh);
              activeAnim.onTruck = false;
            } else {
              dynamicGroup.remove(activeAnim.palletMesh);
            }
            activeAnim.fork.cargoAnchor.add(activeAnim.palletMesh);
            activeAnim.palletMesh.position.set(0, 0, 0);
            activeAnim.palletMesh.rotation.set(0, 0, 0);
          } else if (wp.action === 'detach_to_truck' && activeAnim.attached && activeAnim.truck) {
            activeAnim.attached = false;
            activeAnim.fork.cargoAnchor.remove(activeAnim.palletMesh);
            activeAnim.truck.cargoAnchor.add(activeAnim.palletMesh);
            activeAnim.palletMesh.position.set(0, 0, 0);
            activeAnim.palletMesh.rotation.set(0, 0, 0);
            activeAnim.onTruck = true;
          } else if (wp.action === 'detach_to_dock' && activeAnim.attached) {
            activeAnim.attached = false;
            activeAnim.fork.cargoAnchor.remove(activeAnim.palletMesh);
            dynamicGroup.add(activeAnim.palletMesh);
            const dockPos = getDockGeometryInfo(
              stateRef.current.params,
              l,
              activeAnim.cmd.kind === 'outbound' ? 'out' : 'in'
            ).dockPos;
            activeAnim.palletMesh.position.set(dockPos.x, 0, dockPos.z);
          } else if (wp.action === 'detach' && activeAnim.attached) {
            activeAnim.attached = false;
            activeAnim.fork.cargoAnchor.remove(activeAnim.palletMesh);
            dynamicGroup.add(activeAnim.palletMesh);
            const restoreSlot =
              activeAnim.cmd.toSlot !== null
                ? activeAnim.cmd.toSlot
                : activeAnim.cmd.source === 'outbound_pick'
                ? activeAnim.cmd.fromSlot
                : null;
            if (restoreSlot !== null) {
              const { row, col, lvl } = slotIndexToRCL(restoreSlot, l);
              const targetPos = palletWorldPos(row, col, lvl, stateRef.current.params, l, _v3A);
              const dims = getDimsForPallet(stateRef.current.params, l);
              activeAnim.palletMesh.position.set(
                targetPos.x,
                targetPos.y - dims.dy / 2,
                targetPos.z
              );
            } else {
              const dockPos = getDockGeometryInfo(
                stateRef.current.params,
                l,
                activeAnim.cmd.kind === 'outbound' ? 'out' : 'in'
              ).dockPos;
              activeAnim.palletMesh.position.set(dockPos.x, 0, dockPos.z);
            }
          }

          activeAnim.segIndex++;
          activeAnim.segProgress = 0;

          if (activeAnim.segIndex >= activeAnim.waypoints.length) {
            const finishedCmd = activeAnim.cmd;
            dynamicGroup.remove(activeAnim.palletMesh);
            forkliftIn.cargoAnchor.remove(activeAnim.palletMesh);
            forkliftOut.cargoAnchor.remove(activeAnim.palletMesh);
            cargoTruckIn.cargoAnchor.remove(activeAnim.palletMesh);
            cargoTruckOut.cargoAnchor.remove(activeAnim.palletMesh);
            disposeGroupChildren(motionVisualGroup);
            hiddenSlots.clear();
            activeAnim = null;
            // Re-park trucks only; completed forklift remains where it stopped (no teleport)
            positionTrucksIdle();
            callbacksRef.current.setActiveMotionLabel(null);
            callbacksRef.current.onCompleteMove(finishedCmd);
          } else {
            const nextWp = activeAnim.waypoints[activeAnim.segIndex];
            const nextFork = nextWp.actorFork ?? activeAnim.fork;
            activeAnim.startPos.copy(nextFork.root.position);
            activeAnim.startYaw = nextFork.root.rotation.y;
            activeAnim.startForkY = nextFork.carriage.position.y;
            if (activeAnim.truck) {
              activeAnim.startTruckPos.copy(activeAnim.truck.root.position);
            }
            if (nextWp?.phaseLabel) {
              callbacksRef.current.setActiveMotionLabel(nextWp.phaseLabel);
            }
          }
        }
      }

      renderer.render(scene, camera);

      const done = () => {
        renderBusy = false;
        if (needsAnotherFrame || renderDirty) {
          renderDirty = false;
          scheduleFrame();
        }
      };

      if (isSoftwareGl) {
        afterDraw(done);
      } else {
        done();
      }
    }

    function scheduleFrame() {
      if (disposed || renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame(stepSimulationAndRender);
    }

    function requestRender() {
      if (disposed) return;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      clock.getDelta(); // reset delta spike after idle
      scheduleFrame();
    }

    controls.addEventListener('change', requestRender);

    engineRef.current = {
      applyPreset: (preset) => applyCameraPreset(preset, false),
      flyToSlot,
      rebuildScene: () => {
        rebuildStaticAndRacks();
        rebuildSlots();
        const nextLayoutKey = computeLayoutGeometryKey();
        if (!activeAnim) {
          if (nextLayoutKey !== lastLayoutGeometryKey) {
            positionVehiclesIdle();
          } else {
            positionTrucksIdle();
          }
        }
        lastLayoutGeometryKey = nextLayoutKey;
        requestRender();
      },
      updateRackOpacity: (nextOpacity: number) => {
        applyRackOpacity(nextOpacity);
        requestRender();
      },
      resetAnimations: () => {
        if (activeAnim) {
          dynamicGroup.remove(activeAnim.palletMesh);
          forkliftIn.cargoAnchor.remove(activeAnim.palletMesh);
          forkliftOut.cargoAnchor.remove(activeAnim.palletMesh);
          cargoTruckIn.cargoAnchor.remove(activeAnim.palletMesh);
          cargoTruckOut.cargoAnchor.remove(activeAnim.palletMesh);
          activeAnim = null;
        }
        disposeGroupChildren(motionVisualGroup);
        hiddenSlots.clear();
        positionVehiclesIdle();
        lastLayoutGeometryKey = computeLayoutGeometryKey();
        callbacksRef.current.setActiveMotionLabel(null);
        rebuildSlots();
        requestRender();
      },
      requestRender,
    };

    resize();
    requestRender();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      if (resizeRafId) cancelAnimationFrame(resizeRafId);
      clearTimeout(frameId);
      ro.disconnect();
      domEl.removeEventListener('pointerdown', onPointerDown);
      domEl.removeEventListener('pointermove', onPointerMove);
      domEl.removeEventListener('pointerup', onPointerUp);
      domEl.removeEventListener('webglcontextlost', onContextLost);
      domEl.removeEventListener('webglcontextrestored', onContextRestored);
      controls.dispose();
      disposeGroupChildren(staticGroup);
      disposeGroupChildren(rackGroup);
      disposeGroupChildren(slotGroup);
      disposeGroupChildren(stagedGroup);
      disposeGroupChildren(dynamicGroup);
      disposeGroupChildren(motionVisualGroup);
      floorTex.dispose();
      cargoTex.dispose();
      shadowTex.dispose();
      renderer.dispose();
      if (domEl.parentNode === container) {
        container.removeChild(domEl);
      }
      engineRef.current = null;
    };
  }, []);

  // Trigger scene updates whenever warehouse layout, pallets, mode, or highlight changes
  useEffect(() => {
    engineRef.current?.rebuildScene();
  }, [
    zoneId,
    params,
    layout,
    pallets,
    slotAssignments,
    showRacks,
    pickingDestinationFor,
    interactionMode,
    highlightedSlot,
    selectedPalletId,
    colorViewMode,
  ]);

  // Persist & apply rack opacity directly to existing materials without rebuilding the scene
  useEffect(() => {
    try {
      localStorage.setItem(RACK_OPACITY_STORAGE_KEY, String(rackOpacity));
    } catch {
      // ignore storage errors
    }
    engineRef.current?.updateRackOpacity(rackOpacity);
  }, [rackOpacity]);

  // Fly camera ONLY on explicit locate requests (never auto-zoom during inbound/outbound or 3D clicks)
  useEffect(() => {
    if (focusSlotRequest) {
      engineRef.current?.flyToSlot(focusSlotRequest.slotIndex);
    }
  }, [focusSlotRequest]);

  useEffect(() => {
    setSimPaused(false);
    engineRef.current?.resetAnimations();
  }, [zoneId]);

  const prevQueueLenRef = useRef(moveQueue.length);
  useEffect(() => {
    if (moveQueue.length > prevQueueLenRef.current) {
      setSimPaused(false);
    }
    prevQueueLenRef.current = moveQueue.length;
  }, [moveQueue.length]);

  // Trigger continuous loop when simulation or queue starts, or when resuming from pause
  useEffect(() => {
    if (!simPaused && (simPlaying || moveQueue.length > 0)) {
      engineRef.current?.requestRender();
    }
  }, [simPlaying, simPaused, moveQueue.length]);

  const selectedPallet = selectedPalletId
    ? pallets.find((p) => p.id === selectedPalletId) || null
    : null;
  const selectedSlot = selectedPallet ? slotAssignments.get(selectedPallet.id) ?? null : null;
  const selectedLoc =
    selectedSlot !== null && layout.total > 0
      ? (() => {
          const { row, col, lvl } = slotIndexToRCL(selectedSlot, layout);
          return locLabel(row, col, lvl, zoneId);
        })()
      : null;

  const triggerDemoRelocate = () => {
    setSimPaused(false);
    engineRef.current?.requestRender();
    const inStock = pallets.filter((p) => !palletStatus(p).out);
    if (inStock.length === 0 || layout.total <= 1) return;
    const target = selectedPallet && !palletStatus(selectedPallet).out ? selectedPallet : inStock[0];
    const fromSlot = slotAssignments.get(target.id);
    if (typeof fromSlot !== 'number') return;

    const used = new Set(slotAssignments.values());
    const free: number[] = [];
    for (let i = 0; i < layout.total; i++) {
      if (!used.has(i)) free.push(i);
    }
    if (free.length === 0) return;
    const toSlot = free[Math.floor(Math.random() * free.length)];
    onEnqueueMove({
      kind: 'relocate',
      palletId: target.id,
      palletCode: target.code,
      palletName: target.name,
      fromSlot,
      toSlot,
    });
  };

  return (
    <div className="relative flex-1 min-h-[520px] bg-[#dce6f0] overflow-hidden select-none">
      {/* Dedicated WebGL mount container */}
      <div ref={mountRef} className="w-full h-full min-h-[520px]" />

      {webglError && (
        <div className="absolute inset-0 flex items-center justify-center bg-[#f1f5f9]/95 z-20 p-6">
          <div className="max-w-md border border-[#cbd5e1] rounded-xl bg-white p-6 text-center shadow-sm">
            <p className="text-sm font-semibold text-[#0f172a] mb-2">{webglError}</p>
            <p className="text-xs text-[#64748b]">
              Vui lòng kiểm tra bật tăng tốc phần cứng trình duyệt để hiển thị không gian 3D.
            </p>
          </div>
        </div>
      )}

      {/* Top-Left Minimal Hover / Active Motion Indicator */}
      <div className="pointer-events-none absolute top-3.5 left-3.5 z-10 flex flex-col gap-2 max-w-[320px]">
        {activeMotionLabel && (
          <div className="pointer-events-auto bg-white/95 border border-[#0f766e] rounded-lg shadow-sm px-3 py-2 text-xs text-[#0f172a] flex items-center gap-2">
            <Truck className="w-4 h-4 text-[#0f766e] shrink-0" />
            <span className="font-mono-tabular font-medium truncate">{activeMotionLabel}</span>
            {simPaused && (
              <span className="text-[10px] font-semibold text-[#b45309] shrink-0">
                (Đã tạm dừng)
              </span>
            )}
          </div>
        )}

        {pickingDestinationFor && (
          <div className="pointer-events-auto bg-white/95 border border-[#0284c7] rounded-lg shadow-sm px-3 py-2.5 text-xs text-[#0f172a] flex items-center justify-between gap-3">
            <span>Nhấp vào ô kệ trống bất kỳ trong 3D để di chuyển pallet tới đó.</span>
            <button
              type="button"
              onClick={() => setPickingDestinationFor(null)}
              className="text-[#64748b] hover:text-[#0f172a] shrink-0 cursor-pointer"
              title="Hủy chọn vị trí"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {selectedPallet && !pickingDestinationFor && (
          <div className="pointer-events-auto bg-white/95 border border-[#cbd5e1] rounded-xl shadow-md p-3.5 text-xs space-y-2">
            <div className="flex items-center justify-between gap-3">
              <span className="font-mono-tabular font-bold text-sm text-[#0f172a]">
                {selectedPallet.code}
              </span>
              <span
                className={`font-mono-tabular font-bold ${
                  selectedPallet.staged ? 'text-[#b45309]' : 'text-[#0f766e]'
                }`}
              >
                {selectedPallet.staged ? 'Bãi xuất (OUT)' : selectedLoc || 'Ngoài sơ đồ'}
              </span>
              <button
                type="button"
                onClick={() => onSelectPallet(null, null)}
                className="text-[#64748b] hover:text-[#0f172a] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="text-[#334155] font-semibold truncate">{selectedPallet.name}</div>
            {selectedPallet.staged && (
              <div className="bg-[#fffbeb] border border-[#fde68a] rounded-md px-2 py-1 text-[11px] font-medium text-[#b45309]">
                Chờ duyệt (chờ kế toán)
                {selectedPallet.staged.doCode ? ` · ${selectedPallet.staged.doCode}` : ''}
              </div>
            )}
            <div className="text-[#64748b] font-mono-tabular">
              {selectedPallet.qty} {selectedPallet.unit} ·{' '}
              {(selectedPallet.qty * (selectedPallet.unitWeight || 0)).toLocaleString('vi-VN')} kg ·{' '}
              <span className="text-[#0f766e] font-semibold">
                Nhóm {abcResult.classMap.get(selectedPallet.id) || 'C'}
              </span>
            </div>
            {(() => {
              const lotVal = abcResult.lotValueMap?.get(selectedPallet.id);
              const lotPct = abcResult.lotValuePctMap?.get(selectedPallet.id);
              if (typeof lotVal !== 'number' || typeof lotPct !== 'number') return null;
              return (
                <div className="text-[11px] font-mono-tabular text-[#475569]">
                  Giá trị lô: {lotVal.toLocaleString('vi-VN')} VNĐ ({lotPct.toFixed(1)}% tổng)
                </div>
              );
            })()}
            {(selectedPallet.lotNumber || selectedPallet.lpnCode) && (
              <div className="text-[11px] font-mono-tabular text-[#64748b] space-y-0.5 pt-1.5 border-t border-[#e2e8f0]">
                {selectedPallet.lotNumber && (
                  <div>
                    Lô: <span className="text-[#0f172a] font-medium">{selectedPallet.lotNumber}</span>
                  </div>
                )}
                {selectedPallet.lpnCode && (
                  <div>
                    LPN: <span className="text-[#0f172a] font-medium">{selectedPallet.lpnCode}</span>
                  </div>
                )}
                <div>
                  QC:{' '}
                  <span
                    className={
                      palletStatus(selectedPallet).effectiveQc === 'available'
                        ? 'text-[#15803d] font-medium'
                        : palletStatus(selectedPallet).effectiveQc === 'quarantine'
                        ? 'text-[#b45309] font-medium'
                        : 'text-[#b91c1c] font-medium'
                    }
                  >
                    {palletStatus(selectedPallet).effectiveQc === 'available'
                      ? 'Available (Sẵn sàng)'
                      : palletStatus(selectedPallet).effectiveQc === 'quarantine'
                      ? 'Quarantine (Biệt trữ)'
                      : 'Locked (Hết hạn / Khóa)'}
                  </span>
                </div>
              </div>
            )}
            <div className="flex items-center gap-1.5 pt-1">
              {!selectedPallet.staged && (
                <button
                  type="button"
                  onClick={() => {
                    setInteractionMode('select');
                    setPickingDestinationFor(selectedPallet.id);
                  }}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-2.5 py-1.5 rounded-lg text-[11px] whitespace-nowrap cursor-pointer transition-colors"
                >
                  <ArrowRightLeft className="w-3.5 h-3.5" />
                  Di chuyển 3D
                </button>
              )}
              <button
                type="button"
                onClick={() => onOpenPalletDetail(selectedPallet.id)}
                className={`${
                  selectedPallet.staged ? 'flex-1' : ''
                } inline-flex items-center justify-center gap-1 bg-[#f8fafc] hover:bg-[#f1f5f9] border border-[#cbd5e1] text-[#0f172a] px-2.5 py-1.5 rounded-lg text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors`}
              >
                <Eye className="w-3.5 h-3.5" />
                Chi tiết
              </button>
            </div>
          </div>
        )}

        {hoveredInfo && (
          <div className="bg-white/95 border border-[#cbd5e1] rounded-lg shadow-xs px-2.5 py-1.5 text-[11px] font-mono-tabular text-[#334155]">
            <div>
              <span className="text-[#0f766e] font-semibold">{hoveredInfo.label}</span>
              {hoveredInfo.palletCode ? (
                <span>
                  {' '}
                  · {hoveredInfo.palletCode} — {hoveredInfo.palletName}
                  {hoveredInfo.palletQtyText ? ` · ${hoveredInfo.palletQtyText}` : ''}
                </span>
              ) : (
                <span className="text-[#64748b]"> · Ô trống</span>
              )}
            </div>
            {hoveredInfo.statusBadge && (
              <div className="text-[#b45309] font-semibold mt-0.5">{hoveredInfo.statusBadge}</div>
            )}
          </div>
        )}
      </div>

      {/* Top-Right Compact View Mode Popover (separated from bottom action dock) */}
      {!dockHidden && (
        <div
          ref={viewMenuRef}
          className="pointer-events-none absolute top-3.5 right-3.5 z-10 flex flex-col items-end gap-1.5"
        >
          <button
            type="button"
            onClick={() => setViewMenuOpen((v) => !v)}
            className={`pointer-events-auto inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium border backdrop-blur-md shadow-sm cursor-pointer transition-colors ${
              viewMenuOpen
                ? 'bg-[#0f766e] border-[#0f766e] text-white'
                : 'bg-white/80 hover:bg-white/95 border-[#cbd5e1]/80 text-[#334155]'
            }`}
            title="Chế độ xem, màu sắc, khung kệ và góc camera"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>Chế độ xem</span>
            {viewMenuOpen ? (
              <ChevronUp className="w-3 h-3 opacity-80" />
            ) : (
              <ChevronDown className="w-3 h-3 opacity-80" />
            )}
          </button>

          {viewMenuOpen && (
            <div className="pointer-events-auto w-48 bg-white/85 backdrop-blur-md border border-[#cbd5e1]/80 rounded-xl shadow-sm p-2 space-y-2 text-xs">
              <div className="space-y-1">
                <div className="px-1.5 text-[10px] font-medium uppercase tracking-wide text-[#64748b]">
                  Hiển thị
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setColorViewMode((m) =>
                      m === 'lotStatus' ? 'abc' : m === 'abc' ? 'level' : 'lotStatus'
                    )
                  }
                  className={`w-full inline-flex items-center justify-between h-7 px-2 rounded-md border text-xs whitespace-nowrap cursor-pointer transition-colors ${
                    colorViewMode !== 'level'
                      ? 'bg-[#f0fdfa] border-[#0f766e]/50 text-[#0f766e] font-medium'
                      : 'bg-white/70 hover:bg-[#f1f5f9] border-[#cbd5e1]/80 text-[#334155]'
                  }`}
                  title="Đổi chế độ màu: Trạng thái lô / Nhóm ABC (80/20) / Theo tầng"
                >
                  <span>
                    {colorViewMode === 'lotStatus'
                      ? 'Màu: Trạng thái lô'
                      : colorViewMode === 'abc'
                      ? 'Màu: Nhóm ABC'
                      : 'Màu: Theo tầng'}
                  </span>
                </button>
                {colorViewMode === 'lotStatus' && (
                  <div className="px-2 py-1.5 rounded-md border border-[#cbd5e1]/80 bg-white/70 space-y-1 text-[10px] text-[#475569]">
                    <div className="flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-xs bg-[#5ca46c] shrink-0" />
                      <span>Đạt chuẩn</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-xs bg-[#e8b84b] shrink-0" />
                      <span>Sắp hết hạn</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-xs bg-[#ff7a29] shrink-0" />
                      <span>Biệt trữ QC</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-xs bg-[#c94f4f] shrink-0" />
                      <span>Khóa / Hết hạn</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-xs bg-[#f59e0b] shrink-0" />
                      <span className="font-medium text-[#b45309]">Chờ duyệt (bãi xuất)</span>
                    </div>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setShowRacks((v) => !v)}
                  className={`w-full inline-flex items-center gap-1.5 h-7 px-2 rounded-md border text-xs whitespace-nowrap cursor-pointer transition-colors ${
                    showRacks
                      ? 'bg-[#f0fdfa] border-[#0f766e]/50 text-[#0f766e] font-medium'
                      : 'bg-white/70 hover:bg-[#f1f5f9] border-[#cbd5e1]/80 text-[#64748b]'
                  }`}
                  title="Bật/tắt khung kệ thép"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Khung kệ</span>
                </button>
                {showRacks && (
                  <div className="px-2 py-1.5 rounded-md border border-[#cbd5e1]/80 bg-white/70 space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-[#334155]">
                      <span>Độ mờ kệ</span>
                      <span className="font-mono-tabular font-semibold text-[#0f766e]">
                        {Math.round(rackOpacity * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.05}
                      max={1}
                      step={0.01}
                      value={rackOpacity}
                      onChange={(e) => setRackOpacity(Number(e.target.value))}
                      aria-label="Độ mờ kệ"
                      className="w-full h-1.5 accent-[#0f766e] cursor-pointer"
                    />
                  </div>
                )}
              </div>

              <div className="h-px bg-[#cbd5e1]/70" />

              <div className="space-y-1">
                <div className="px-1.5 text-[10px] font-medium uppercase tracking-wide text-[#64748b]">
                  Góc nhìn
                </div>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    onClick={() => engineRef.current?.applyPreset('overview')}
                    className="inline-flex items-center justify-center gap-1 h-7 px-2 rounded-md border border-[#cbd5e1]/80 bg-white/70 hover:bg-[#f1f5f9] text-[#334155] text-xs whitespace-nowrap cursor-pointer transition-colors"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Tổng quan
                  </button>
                  <button
                    type="button"
                    onClick={() => engineRef.current?.applyPreset('top')}
                    className="inline-flex items-center justify-center h-7 px-2 rounded-md border border-[#cbd5e1]/80 bg-white/70 hover:bg-[#f1f5f9] text-[#334155] text-xs whitespace-nowrap cursor-pointer transition-colors"
                  >
                    Từ trên
                  </button>
                  <button
                    type="button"
                    onClick={() => engineRef.current?.applyPreset('aisle')}
                    className="inline-flex items-center justify-center h-7 px-2 rounded-md border border-[#cbd5e1]/80 bg-white/70 hover:bg-[#f1f5f9] text-[#334155] text-xs whitespace-nowrap cursor-pointer transition-colors"
                  >
                    Lối đi
                  </button>
                  <button
                    type="button"
                    onClick={() => engineRef.current?.applyPreset('dock')}
                    className="inline-flex items-center justify-center h-7 px-2 rounded-md border border-[#cbd5e1]/80 bg-white/70 hover:bg-[#f1f5f9] text-[#334155] text-xs whitespace-nowrap cursor-pointer transition-colors"
                  >
                    Bãi nhập / xuất
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Collapsible Bottom Control Dock (Collapsed by default, press H to toggle) */}
      {!dockHidden && (
        <div className="pointer-events-none absolute bottom-2.5 inset-x-3 z-10 flex flex-col items-center gap-1">
          {/* Drag tier badge when dragging in 3D */}
          {interactionMode === 'drag' && dragLevelOffset !== null && (
            <div className="pointer-events-none bg-white/80 backdrop-blur-md border border-[#cbd5e1]/70 rounded-md px-2 py-0.5 text-[11px] font-mono-tabular font-semibold text-[#0284c7] shadow-xs">
              Tầng đang kéo: Tầng {String(dragLevelOffset + 1).padStart(2, '0')}
            </div>
          )}

          {dockCollapsed ? (
            /* Slim Collapsed Bar (<= 44px) */
            <div className="pointer-events-auto max-w-full overflow-x-auto h-10 bg-white/80 backdrop-blur-md border border-[#cbd5e1]/80 rounded-xl shadow-sm px-2 flex items-center gap-1.5 flex-nowrap">
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setInteractionMode('select');
                    setSimPlaying(false);
                    setSimPaused(false);
                    engineRef.current?.requestRender();
                  }}
                  className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-md text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors border ${
                    interactionMode === 'select'
                      ? 'bg-[#0f766e] border-[#0f766e] text-white font-semibold'
                      : 'bg-transparent border-transparent text-[#475569] hover:bg-[#f1f5f9]/80 hover:text-[#0f172a]'
                  }`}
                >
                  <Move className="w-3.5 h-3.5" />
                  Chọn &amp; Chuyển
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInteractionMode('drag');
                    setPickingDestinationFor(null);
                    setSimPlaying(false);
                    setSimPaused(false);
                    engineRef.current?.requestRender();
                  }}
                  className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-md text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors border ${
                    interactionMode === 'drag'
                      ? 'bg-[#0f766e] border-[#0f766e] text-white font-semibold'
                      : 'bg-transparent border-transparent text-[#475569] hover:bg-[#f1f5f9]/80 hover:text-[#0f172a]'
                  }`}
                >
                  <Hand className="w-3.5 h-3.5" />
                  Kéo thả 3D
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInteractionMode('simulate');
                    setPickingDestinationFor(null);
                    setSimPaused(false);
                    setSimPlaying(true);
                    engineRef.current?.requestRender();
                  }}
                  className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-md text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors border ${
                    interactionMode === 'simulate'
                      ? 'bg-[#0f766e] border-[#0f766e] text-white font-semibold'
                      : 'bg-transparent border-transparent text-[#475569] hover:bg-[#f1f5f9]/80 hover:text-[#0f172a]'
                  }`}
                >
                  <Truck className="w-3.5 h-3.5" />
                  Mô phỏng xe nâng
                </button>
              </div>

              <div className="w-px h-5 bg-[#cbd5e1]/80 shrink-0 mx-0.5" />

              <button
                type="button"
                onClick={() => setDockCollapsed(false)}
                className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md text-xs font-medium border border-[#cbd5e1]/80 bg-white/70 hover:bg-[#f1f5f9] text-[#334155] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                title="Mở rộng thanh điều khiển (nhấn H để ẩn/hiện)"
              >
                <ChevronUp className="w-3.5 h-3.5" />
                Mở rộng
              </button>
            </div>
          ) : (
            /* Expanded Single-Row Bar (3 labeled groups + Collapse button) */
            <div className="pointer-events-auto max-w-full overflow-x-auto bg-white/80 backdrop-blur-md border border-[#cbd5e1]/80 rounded-xl shadow-sm px-2.5 py-1.5 flex items-center gap-2.5 flex-nowrap">
              {/* Group 1: Chế độ */}
              <div className="flex items-center gap-1 shrink-0">
                <span className="text-[10px] font-medium text-[#64748b] uppercase tracking-wide mr-1 hidden xl:inline select-none">
                  Chế độ
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setInteractionMode('select');
                    setSimPlaying(false);
                    setSimPaused(false);
                    engineRef.current?.requestRender();
                  }}
                  className={`inline-flex items-center gap-1 h-7 px-2 rounded-md text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors border ${
                    interactionMode === 'select'
                      ? 'bg-[#0f766e] border-[#0f766e] text-white font-semibold'
                      : 'bg-white/60 border-[#cbd5e1]/70 text-[#475569] hover:bg-[#f1f5f9] hover:text-[#0f172a]'
                  }`}
                >
                  <Move className="w-3.5 h-3.5" />
                  Chọn &amp; Chuyển
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInteractionMode('drag');
                    setPickingDestinationFor(null);
                    setSimPlaying(false);
                    setSimPaused(false);
                    engineRef.current?.requestRender();
                  }}
                  className={`inline-flex items-center gap-1 h-7 px-2 rounded-md text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors border ${
                    interactionMode === 'drag'
                      ? 'bg-[#0f766e] border-[#0f766e] text-white font-semibold'
                      : 'bg-white/60 border-[#cbd5e1]/70 text-[#475569] hover:bg-[#f1f5f9] hover:text-[#0f172a]'
                  }`}
                >
                  <Hand className="w-3.5 h-3.5" />
                  Kéo thả 3D
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInteractionMode('simulate');
                    setPickingDestinationFor(null);
                    setSimPaused(false);
                    setSimPlaying(true);
                    engineRef.current?.requestRender();
                  }}
                  className={`inline-flex items-center gap-1 h-7 px-2 rounded-md text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors border ${
                    interactionMode === 'simulate'
                      ? 'bg-[#0f766e] border-[#0f766e] text-white font-semibold'
                      : 'bg-white/60 border-[#cbd5e1]/70 text-[#475569] hover:bg-[#f1f5f9] hover:text-[#0f172a]'
                  }`}
                >
                  <Truck className="w-3.5 h-3.5" />
                  Mô phỏng xe nâng
                </button>
              </div>

              <div className="w-px h-5 bg-[#cbd5e1]/80 shrink-0" />

              {/* Group 2: Thao tác kho */}
              <div className="flex items-center gap-1 shrink-0">
                <span className="text-[10px] font-medium text-[#64748b] uppercase tracking-wide mr-1 hidden xl:inline select-none">
                  Thao tác kho
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSimPaused(false);
                    engineRef.current?.requestRender();
                    onQuickInbound3D();
                  }}
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-[#0284c7] hover:bg-[#0369a1] border border-[#0284c7] text-white font-semibold text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  title="Xe tải chở pallet mới tới bãi nhập và xe nâng 3D tự động nhập vào vị trí tối ưu"
                >
                  <PackagePlus className="w-3.5 h-3.5" />
                  Nhập hàng
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSimPaused(false);
                    engineRef.current?.requestRender();
                    onQuickOutbound3D();
                  }}
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-[#0f766e] hover:bg-[#0d9488] border border-[#0f766e] text-white font-semibold text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  title="Xe nâng 3D tự tới vị trí lấy pallet theo đúng nguyên tắc FIFO/LIFO/FEFO bỏ lên xe tải tại bãi xuất"
                >
                  <PackageMinus className="w-3.5 h-3.5" />
                  Xuất hàng
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSimPlaying(false);
                    setSimPaused(false);
                    setPickingDestinationFor(null);
                    engineRef.current?.resetAnimations();
                    onClearRacks3D();
                  }}
                  className="ml-2.5 inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-[#fef2f2]/85 hover:bg-[#fee2e2] border border-[#fecaca] text-[#b91c1c] font-medium text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  title="Xóa sạch toàn bộ các cục hàng đang xếp trên kệ 3D trong khu vực này"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear kệ
                </button>
              </div>

              <div className="w-px h-5 bg-[#cbd5e1]/80 shrink-0" />

              {/* Group 3: Mô phỏng */}
              <div className="flex items-center gap-1 shrink-0">
                <span className="text-[10px] font-medium text-[#64748b] uppercase tracking-wide mr-1 hidden xl:inline select-none">
                  Mô phỏng
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (simPlaying) {
                      setSimPlaying(false);
                      setSimPaused(true);
                    } else {
                      setSimPaused(false);
                      setSimPlaying(true);
                      engineRef.current?.requestRender();
                    }
                  }}
                  className="inline-flex items-center gap-1 h-7 px-2 rounded-md bg-white/60 hover:bg-[#f1f5f9] border border-[#cbd5e1]/70 text-[#334155] font-medium text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  title="Chạy hoặc tạm dừng xe nâng tự động luân chuyển pallet"
                >
                  {simPlaying ? (
                    <Pause className="w-3.5 h-3.5 text-[#0f766e]" />
                  ) : (
                    <Play className="w-3.5 h-3.5 text-[#0f766e]" />
                  )}
                  {simPlaying ? 'Tạm dừng' : 'Tự chạy'}
                </button>
                <button
                  type="button"
                  onClick={triggerDemoRelocate}
                  className="inline-flex items-center gap-1 h-7 px-2 rounded-md bg-white/60 hover:bg-[#f1f5f9] border border-[#cbd5e1]/70 text-[#334155] font-medium text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  title="Di chuyển một pallet sang ô trống bằng xe nâng 3D"
                >
                  <ArrowRightLeft className="w-3.5 h-3.5" />
                  Đổi ô 3D
                </button>
                <div className="flex items-center h-7 border border-[#cbd5e1]/70 rounded-md bg-white/60 overflow-hidden shrink-0">
                  {([1, 2, 4] as const).map((sp) => (
                    <button
                      key={sp}
                      type="button"
                      onClick={() => setSimSpeed(sp)}
                      className={`h-full px-1.5 text-[11px] font-mono-tabular cursor-pointer transition-colors ${
                        simSpeed === sp
                          ? 'bg-[#0f766e] text-white font-semibold'
                          : 'text-[#64748b] hover:text-[#0f172a]'
                      }`}
                    >
                      {sp}x
                    </button>
                  ))}
                </div>
              </div>

              <div className="w-px h-5 bg-[#cbd5e1]/80 shrink-0" />

              <button
                type="button"
                onClick={() => setDockCollapsed(true)}
                className="inline-flex items-center gap-1 h-7 px-2 rounded-md text-xs font-medium border border-[#cbd5e1]/70 bg-white/60 hover:bg-[#f1f5f9] text-[#64748b] hover:text-[#0f172a] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                title="Thu gọn thanh điều khiển (nhấn H để ẩn/hiện)"
              >
                <ChevronDown className="w-3.5 h-3.5" />
                Thu gọn
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
