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
  computeAbcClassification,
  getAisleOffsetForRow,
  getDockWorldPos,
  getPalletCargoColorHex,
  getQuarantineZonePos,
  getStagingZonePos,
  locLabel,
  palletStatus,
  palletWorldPos,
  rclToSlotIndex,
  slotIndexToRCL,
} from '../utils/warehouseMath';
import {
  ForkliftRig,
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
  Pause,
  Play,
  RotateCcw,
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
}

// Pre-allocated math helpers outside animation loop (zero GC)
const _v3A = new THREE.Vector3();
const _v3B = new THREE.Vector3();
const _dummy = new THREE.Object3D();
const _color = new THREE.Color();
const _hiColor = new THREE.Color(0xffffff);
const _dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _rayHit = new THREE.Vector3();

interface Waypoint {
  pos: THREE.Vector3;
  yaw: number;
  forkY: number;
  action?: 'attach' | 'detach' | 'none';
}

interface ActiveAnim {
  cmd: PalletMoveCommand;
  waypoints: Waypoint[];
  segIndex: number;
  segProgress: number;
  palletMesh: THREE.Group;
  attached: boolean;
  startPos: THREE.Vector3;
  startYaw: number;
  startForkY: number;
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
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const abcResult = React.useMemo(() => computeAbcClassification(pallets), [pallets]);

  const [interactionMode, setInteractionMode] = useState<InteractionMode>('select');
  const [pickingDestinationFor, setPickingDestinationFor] = useState<string | null>(null);
  const [showRacks, setShowRacks] = useState(true);
  const [simPlaying, setSimPlaying] = useState(false);
  const [simSpeed, setSimSpeed] = useState<1 | 2 | 4>(1);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [hoveredInfo, setHoveredInfo] = useState<{
    label: string;
    palletCode?: string;
    palletName?: string;
  } | null>(null);
  const [activeMotionLabel, setActiveMotionLabel] = useState<string | null>(null);
  const [dragLevelOffset, setDragLevelOffset] = useState<number | null>(null);
  const [colorViewMode, setColorViewMode] = useState<ColorViewMode>('lotStatus');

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
    simPlaying,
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
    simPlaying,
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
    scene.background = new THREE.Color(0x0c0e10);
    scene.fog = new THREE.FogExp2(0x0c0e10, 0.0055);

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

    // 3-Point Studio Lighting Rig
    const hemi = new THREE.HemisphereLight(0x9ec5e6, 0x1a1d22, 0.85);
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
    const dynamicGroup = new THREE.Group();
    scene.add(staticGroup, rackGroup, slotGroup, dynamicGroup);

    // Forklift rig (always ready in warehouse staging area)
    const forklift: ForkliftRig = createForkliftModel(shadowTex);
    dynamicGroup.add(forklift.root);

    // Drag preview helpers
    const dragSnapBox = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
      new THREE.LineBasicMaterial({ color: 0x22d3ee })
    );
    dragSnapBox.visible = false;
    dynamicGroup.add(dragSnapBox);

    // Dynamic slot / instanced references
    let woodInst: THREE.InstancedMesh | null = null;
    let cargoInst: THREE.InstancedMesh | null = null;
    let emptyInst: THREE.InstancedMesh | null = null;
    let slotHitBoxes: THREE.InstancedMesh | null = null;
    let highlightSprite: THREE.Sprite | null = null;
    let occupiedSlotToPallet = new Map<number, PalletRecord>();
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

    function positionForkliftIdle() {
      const { params: p, layout: l } = stateRef.current;
      const dock = getDockWorldPos(p, l);
      forklift.root.position.set(dock.x - 2.4, 0, dock.z);
      forklift.root.rotation.y = 0;
      forklift.carriage.position.y = 0.18;
    }

    function applyCameraPreset(preset: CameraPreset, immediate = false) {
      const { params: p, layout: l } = stateRef.current;
      const cx = p.L / 2;
      const cz = p.W / 2;
      const span = Math.max(p.L, p.W, p.H);

      let nextPos = new THREE.Vector3(cx + span * 0.72, span * 0.58, cz + span * 0.75);
      let nextTarget = new THREE.Vector3(cx, p.H * 0.25, cz);

      if (preset === 'top') {
        nextPos = new THREE.Vector3(cx, span * 1.28, cz + 0.01);
        nextTarget = new THREE.Vector3(cx, 0, cz);
      } else if (preset === 'aisle') {
        const aisleCoord = getAisleOffsetForRow(0, p, l);
        if (l.alongLength) {
          nextPos = new THREE.Vector3(-4, Math.min(4.2, p.H * 0.5), aisleCoord);
          nextTarget = new THREE.Vector3(p.L * 0.55, p.H * 0.3, aisleCoord);
        } else {
          nextPos = new THREE.Vector3(aisleCoord, Math.min(4.2, p.H * 0.5), -4);
          nextTarget = new THREE.Vector3(aisleCoord, p.H * 0.3, p.W * 0.55);
        }
      } else if (preset === 'dock') {
        const dock = getDockWorldPos(p, l);
        nextPos = new THREE.Vector3(dock.x - 9, 6.5, dock.z + 9);
        nextTarget = new THREE.Vector3(dock.x + 4, 1.4, dock.z);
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
      const goalPos = pos.clone().add(new THREE.Vector3(8, 6.5, 9));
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

    function rebuildStaticAndRacks() {
      disposeGroupChildren(staticGroup);
      disposeGroupChildren(rackGroup);

      const { params: p, layout: l, showRacks: racksVisible } = stateRef.current;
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

      // Extended dark ground apron so warehouse isn't floating in void
      const apronGeo = new THREE.PlaneGeometry(L * 4, W * 4);
      const apronMat = new THREE.MeshStandardMaterial({
        color: 0x0f1215,
        roughness: 0.98,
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

      // Loading / Staging Dock pad at entrance
      const dockPos = getDockWorldPos(p, l);
      const dockPadGeo = new THREE.PlaneGeometry(5.5, 5.5);
      const dockPadMat = new THREE.MeshStandardMaterial({
        color: 0x242a32,
        roughness: 0.85,
        metalness: 0.05,
      });
      const dockPad = new THREE.Mesh(dockPadGeo, dockPadMat);
      dockPad.rotation.x = -Math.PI / 2;
      dockPad.position.set(dockPos.x, 0.005, dockPos.z);
      dockPad.receiveShadow = true;
      staticGroup.add(dockPad);

      const dockBorder = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(5.5, 0.02, 5.5)),
        new THREE.LineBasicMaterial({ color: 0xff7a29 })
      );
      dockBorder.position.set(dockPos.x, 0.02, dockPos.z);
      staticGroup.add(dockBorder);

      const dockLabel = createLabelSprite('BÃI XUẤT / NHẬP', '#ff7a29');
      dockLabel.position.set(dockPos.x, 2.3, dockPos.z);
      staticGroup.add(dockLabel);

      // Staging Area (Khu đệm & kiểm tra QC - SOP Bước 2-3)
      const stagingPos = getStagingZonePos(p, l);
      const stagingPad = new THREE.Mesh(
        new THREE.PlaneGeometry(4.4, 4.4),
        new THREE.MeshStandardMaterial({ color: 0x1e2833, roughness: 0.85, metalness: 0.05 })
      );
      stagingPad.rotation.x = -Math.PI / 2;
      stagingPad.position.set(stagingPos.x, 0.005, stagingPos.z);
      staticGroup.add(stagingPad);
      const stagingBorder = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(4.4, 0.02, 4.4)),
        new THREE.LineBasicMaterial({ color: 0x4d8fb5 })
      );
      stagingBorder.position.set(stagingPos.x, 0.02, stagingPos.z);
      staticGroup.add(stagingBorder);
      const stagingLabel = createLabelSprite('STAGING · QC', '#4d8fb5');
      stagingLabel.position.set(stagingPos.x, 2.1, stagingPos.z);
      staticGroup.add(stagingLabel);

      // Quarantine Zone (Khu biệt trữ hàng lỗi - SOP Bước 3)
      const quarPos = getQuarantineZonePos(p, l);
      const quarPad = new THREE.Mesh(
        new THREE.PlaneGeometry(4.4, 4.4),
        new THREE.MeshStandardMaterial({ color: 0x2c1d1d, roughness: 0.85, metalness: 0.05 })
      );
      quarPad.rotation.x = -Math.PI / 2;
      quarPad.position.set(quarPos.x, 0.005, quarPos.z);
      staticGroup.add(quarPad);
      const quarBorder = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(4.4, 0.02, 4.4)),
        new THREE.LineBasicMaterial({ color: 0xc94f4f })
      );
      quarBorder.position.set(quarPos.x, 0.02, quarPos.z);
      staticGroup.add(quarBorder);
      const quarLabel = createLabelSprite('BIỆT TRỮ (QUARANTINE)', '#e07a7a');
      quarLabel.position.set(quarPos.x, 2.1, quarPos.z);
      staticGroup.add(quarLabel);

      // Warehouse grid & wireframe envelope
      const grid = new THREE.GridHelper(
        Math.max(L, W) * 1.1,
        Math.round(Math.max(L, W) / 2),
        0x2e353d,
        0x1d2228
      );
      grid.position.set(L / 2, 0.01, W / 2);
      (grid.material as THREE.Material).polygonOffset = true;
      (grid.material as THREE.Material).polygonOffsetFactor = -1;
      staticGroup.add(grid);

      const wire = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(L, H, W)),
        new THREE.LineBasicMaterial({
          color: 0x4d8fb5,
          transparent: true,
          opacity: 0.45,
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

        const uprightGeo = new THREE.BoxGeometry(0.08, rackHeight, 0.08);
        const uprightMat = new THREE.MeshStandardMaterial({
          color: 0x386688,
          roughness: 0.42,
          metalness: 0.72,
        });
        const uprightInst = new THREE.InstancedMesh(uprightGeo, uprightMat, uprightCount);
        uprightInst.castShadow = !isSoftwareGl;

        const beamLen = p.plL * 0.98;
        const beamGeo = l.alongLength
          ? new THREE.BoxGeometry(beamLen, 0.07, 0.06)
          : new THREE.BoxGeometry(0.06, 0.07, beamLen);
        const beamMat = new THREE.MeshStandardMaterial({
          color: 0xd96822,
          roughness: 0.45,
          metalness: 0.45,
        });
        const beamInst = new THREE.InstancedMesh(beamGeo, beamMat, beamCount);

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

    function rebuildSlots() {
      disposeGroupChildren(slotGroup);
      woodInst = null;
      cargoInst = null;
      emptyInst = null;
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
        if (palletStatus(pal).out) continue;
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

      const cargoGeo = new THREE.BoxGeometry(dims.dx * 0.92, cargoH, dims.dz * 0.92);
      const cargoMat = new THREE.MeshStandardMaterial({
        map: cargoTex,
        roughness: 0.56,
        metalness: 0.08,
      });
      cargoInst = new THREE.InstancedMesh(cargoGeo, cargoMat, instCount);
      cargoInst.castShadow = !isSoftwareGl;
      cargoInst.receiveShadow = true;

      const emptyGeo = new THREE.BoxGeometry(dims.dx * 0.88, dims.dy * 0.86, dims.dz * 0.88);
      const isTargetSelection = !!pickingFor || mode === 'drag';
      const emptyMat = new THREE.MeshBasicMaterial({
        color: isTargetSelection ? 0x22d3ee : 0x3b424b,
        wireframe: true,
        transparent: true,
        opacity: isTargetSelection ? 0.55 : 0.16,
      });
      emptyInst = new THREE.InstancedMesh(emptyGeo, emptyMat, instCount);

      // Invisible unified raycast proxy boxes for reliable hover/click on both occupied & empty slots
      const hitGeo = new THREE.BoxGeometry(dims.dx, dims.dy, dims.dz);
      const hitMat = new THREE.MeshBasicMaterial({ visible: false });
      slotHitBoxes = new THREE.InstancedMesh(hitGeo, hitMat, instCount);
      slotHitBoxes.layers.set(1);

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
        const isHiddenTransit = hiddenSlots.has(idx);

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
            ? `${pal.code} · ${locLabel(row, col, lvl)}`
            : locLabel(row, col, lvl);
        }
      }

      if (targetIdx !== null && targetIdx >= 0 && targetIdx < l.total && labelText) {
        const { row, col, lvl } = slotIndexToRCL(targetIdx, l);
        const pos = palletWorldPos(row, col, lvl, p, l, new THREE.Vector3());
        highlightSprite = createLabelSprite(labelText, '#ff7a29');
        highlightSprite.position.set(pos.x, pos.y + p.plH / 2 + 0.65, pos.z);
        dynamicGroup.add(highlightSprite);
      }
    }

    /**
     * Builds collision-free 3D forklift path waypoints between rack slots and dock.
     */
    function buildMoveWaypoints(cmd: PalletMoveCommand): Waypoint[] {
      const { params: p, layout: l } = stateRef.current;
      const crossCoord = -2.2;
      const dockPos = getDockWorldPos(p, l);
      const travelForkY = 0.2;
      const wps: Waypoint[] = [];

      const slotCoordInfo = (slotIdx: number) => {
        const { row, col, lvl } = slotIndexToRCL(slotIdx, l);
        const slotPos = palletWorldPos(row, col, lvl, p, l, new THREE.Vector3());
        const aisleOffset = getAisleOffsetForRow(row, p, l);
        const rackY = Math.max(0.05, lvl * (p.plH + p.lvlGap));

        // Position in the aisle directly facing the slot
        const aisleStand = l.alongLength
          ? new THREE.Vector3(slotPos.x, 0, aisleOffset)
          : new THREE.Vector3(aisleOffset, 0, slotPos.z);

        // Pull-back distance so forklift forks reach into the slot center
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

        wps.push({ pos: src.aisleEntry.clone(), yaw: src.yawAlongAisle, forkY: travelForkY });
        wps.push({ pos: src.aisleStand.clone(), yaw: src.yawFacingSlot, forkY: src.rackY });
        wps.push({
          pos: src.engageStand.clone(),
          yaw: src.yawFacingSlot,
          forkY: src.rackY,
          action: 'attach',
        });
        wps.push({ pos: src.aisleStand.clone(), yaw: src.yawFacingSlot, forkY: src.rackY + 0.12 });
        wps.push({ pos: src.aisleStand.clone(), yaw: src.yawBackAisle, forkY: travelForkY });

        // If different row/aisle, route via cross-aisle
        const srcR = slotIndexToRCL(cmd.fromSlot, l).row;
        const dstR = slotIndexToRCL(cmd.toSlot, l).row;
        if (Math.abs(src.aisleEntry.distanceTo(dst.aisleEntry)) > 0.25 || srcR !== dstR) {
          wps.push({ pos: src.aisleEntry.clone(), yaw: src.yawBackAisle, forkY: travelForkY });
          wps.push({ pos: dst.aisleEntry.clone(), yaw: dst.yawAlongAisle, forkY: travelForkY });
        }

        wps.push({ pos: dst.aisleStand.clone(), yaw: dst.yawFacingSlot, forkY: dst.rackY + 0.08 });
        wps.push({
          pos: dst.engageStand.clone(),
          yaw: dst.yawFacingSlot,
          forkY: dst.rackY,
          action: 'detach',
        });
        wps.push({ pos: dst.aisleStand.clone(), yaw: dst.yawFacingSlot, forkY: travelForkY });
      } else if (cmd.kind === 'inbound' && cmd.toSlot !== null) {
        const dst = slotCoordInfo(cmd.toSlot);
        const dockStand = new THREE.Vector3(dockPos.x - 1.4, 0, dockPos.z);
        wps.push({ pos: dockStand.clone(), yaw: 0, forkY: 0.05, action: 'attach' });
        wps.push({ pos: dockStand.clone(), yaw: 0, forkY: travelForkY });
        wps.push({ pos: dst.aisleEntry.clone(), yaw: dst.yawAlongAisle, forkY: travelForkY });
        wps.push({ pos: dst.aisleStand.clone(), yaw: dst.yawFacingSlot, forkY: dst.rackY + 0.08 });
        wps.push({
          pos: dst.engageStand.clone(),
          yaw: dst.yawFacingSlot,
          forkY: dst.rackY,
          action: 'detach',
        });
        wps.push({ pos: dst.aisleStand.clone(), yaw: dst.yawFacingSlot, forkY: travelForkY });
      } else if (cmd.kind === 'outbound' && cmd.fromSlot !== null) {
        const src = slotCoordInfo(cmd.fromSlot);
        const dockStand = new THREE.Vector3(dockPos.x - 1.4, 0, dockPos.z);
        wps.push({ pos: src.aisleEntry.clone(), yaw: src.yawAlongAisle, forkY: travelForkY });
        wps.push({ pos: src.aisleStand.clone(), yaw: src.yawFacingSlot, forkY: src.rackY });
        wps.push({
          pos: src.engageStand.clone(),
          yaw: src.yawFacingSlot,
          forkY: src.rackY,
          action: 'attach',
        });
        wps.push({ pos: src.aisleStand.clone(), yaw: src.yawFacingSlot, forkY: src.rackY + 0.12 });
        wps.push({ pos: src.aisleStand.clone(), yaw: src.yawBackAisle, forkY: travelForkY });
        wps.push({ pos: src.aisleEntry.clone(), yaw: src.yawBackAisle, forkY: travelForkY });
        wps.push({ pos: dockStand.clone(), yaw: Math.PI, forkY: travelForkY });
        wps.push({ pos: dockStand.clone(), yaw: Math.PI, forkY: 0.05, action: 'detach' });
      }

      return wps;
    }

    function startNextQueuedAnimation() {
      if (activeAnim || moveQueueRef.current.length === 0) return;
      const cmd = moveQueueRef.current[0];
      const { params: p, layout: l } = stateRef.current;
      const dims = getDimsForPallet(p, l);

      const lvlForColor =
        cmd.fromSlot !== null
          ? slotIndexToRCL(cmd.fromSlot, l).lvl
          : cmd.toSlot !== null
          ? slotIndexToRCL(cmd.toSlot, l).lvl
          : 0;
      const cargoColor = LEVEL_COLORS[lvlForColor % LEVEL_COLORS.length];
      const palletMesh = createCompositePalletMesh(dims.dx, dims.dy, dims.dz, cargoColor, cargoTex);

      if (cmd.fromSlot !== null) {
        const { row, col, lvl } = slotIndexToRCL(cmd.fromSlot, l);
        const pos = palletWorldPos(row, col, lvl, p, l, new THREE.Vector3());
        palletMesh.position.set(pos.x, pos.y - dims.dy / 2, pos.z);
        hiddenSlots.add(cmd.fromSlot);
        rebuildSlots();
      } else {
        const dockPos = getDockWorldPos(p, l);
        palletMesh.position.set(dockPos.x, 0, dockPos.z);
      }
      dynamicGroup.add(palletMesh);

      const waypoints = buildMoveWaypoints(cmd);
      if (waypoints.length === 0) {
        dynamicGroup.remove(palletMesh);
        hiddenSlots.clear();
        callbacksRef.current.onCompleteMove(cmd);
        return;
      }

      activeAnim = {
        cmd,
        waypoints,
        segIndex: 0,
        segProgress: 0,
        palletMesh,
        attached: false,
        startPos: forklift.root.position.clone(),
        startYaw: forklift.root.rotation.y,
        startForkY: forklift.carriage.position.y,
      };

      const actionDesc =
        cmd.kind === 'inbound'
          ? `Đang nhập ${cmd.palletCode} vào kệ`
          : cmd.kind === 'outbound'
          ? `Đang xuất ${cmd.palletCode} ra bãi`
          : `Đang chuyển ${cmd.palletCode}`;
      callbacksRef.current.setActiveMotionLabel(actionDesc);
      requestRender();
    }

    function enqueueRandomSimulationStep() {
      const { pallets: plist, slotAssignments: assigns, layout: l } = stateRef.current;
      if (l.total <= 1) return;
      const inStock = plist.filter((x) => !palletStatus(x).out);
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
              label: `Thả vào: ${locLabel(row, col, lvl)}`,
              palletCode: dragState.pallet.code,
              palletName: isOccupied ? 'Sẽ hoán đổi vị trí' : 'Vị trí trống',
            });
          }
          requestRender();
        }
        return;
      }

      const now = performance.now();
      if (now - lastHoverCheck < 55 || !slotHitBoxes) return;
      lastHoverCheck = now;

      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObject(slotHitBoxes, false);
      if (hits.length > 0 && typeof hits[0].instanceId === 'number') {
        const slotIdx = hits[0].instanceId;
        const { row, col, lvl } = slotIndexToRCL(slotIdx, stateRef.current.layout);
        const pal = occupiedSlotToPallet.get(slotIdx);
        domEl.style.cursor = pal || stateRef.current.pickingDestinationFor ? 'pointer' : 'grab';
        callbacksRef.current.setHoveredInfo({
          label: locLabel(row, col, lvl),
          palletCode: pal?.code,
          palletName: pal?.name,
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
      if (moveDist > 6 || !slotHitBoxes) return;

      updatePointerNdc(e);
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObject(slotHitBoxes, false);
      if (hits.length === 0 || typeof hits[0].instanceId !== 'number') {
        if (!stateRef.current.pickingDestinationFor) {
          callbacksRef.current.onSelectPallet(null, null);
        }
        return;
      }

      const slotIdx = hits[0].instanceId;
      const pickingForId = stateRef.current.pickingDestinationFor;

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

    // ResizeObserver for container
    const resize = () => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w < 10 || h < 10) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      requestRender();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    // Build initial scene
    rebuildStaticAndRacks();
    rebuildSlots();
    positionForkliftIdle();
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
      if (isSimPlaying && !activeAnim && moveQueueRef.current.length === 0) {
        simCooldown -= dt * speedMult;
        if (simCooldown <= 0) {
          enqueueRandomSimulationStep();
          simCooldown = 0.7;
        }
        needsAnotherFrame = true;
      }

      // 4. Start Queued Forklift Animation
      if (!activeAnim && moveQueueRef.current.length > 0) {
        startNextQueuedAnimation();
      }

      // 5. Advance Forklift & Pallet Kinematics
      if (activeAnim) {
        needsAnotherFrame = true;
        const wp = activeAnim.waypoints[activeAnim.segIndex];
        const dist = activeAnim.startPos.distanceTo(wp.pos);
        const liftDelta = Math.abs(activeAnim.startForkY - wp.forkY);
        const travelSpeed = 7.5 * speedMult;
        const liftSpeed = 2.4 * speedMult;
        const duration = Math.max(0.28, dist / travelSpeed, liftDelta / liftSpeed);

        activeAnim.segProgress = Math.min(1, activeAnim.segProgress + dt / duration);
        const ease =
          activeAnim.segProgress < 0.5
            ? 2 * activeAnim.segProgress * activeAnim.segProgress
            : 1 - Math.pow(-2 * activeAnim.segProgress + 2, 2) / 2;

        forklift.root.position.lerpVectors(activeAnim.startPos, wp.pos, ease);

        // Shortest-angle yaw interpolation
        let dYaw = wp.yaw - activeAnim.startYaw;
        while (dYaw > Math.PI) dYaw -= Math.PI * 2;
        while (dYaw < -Math.PI) dYaw += Math.PI * 2;
        forklift.root.rotation.y = activeAnim.startYaw + dYaw * ease;

        forklift.carriage.position.y = THREE.MathUtils.lerp(
          activeAnim.startForkY,
          wp.forkY,
          ease
        );

        // Spin forklift wheels proportional to linear movement
        const wheelSpin = (dist * dt * speedMult) / 0.25;
        for (const w of forklift.wheels) {
          w.rotation.z -= wheelSpin;
        }
        forklift.beacon.rotation.y += dt * 8;

        if (activeAnim.segProgress >= 1) {
          if (wp.action === 'attach' && !activeAnim.attached) {
            activeAnim.attached = true;
            dynamicGroup.remove(activeAnim.palletMesh);
            forklift.cargoAnchor.add(activeAnim.palletMesh);
            activeAnim.palletMesh.position.set(0, 0, 0);
            activeAnim.palletMesh.rotation.set(0, 0, 0);
          } else if (wp.action === 'detach' && activeAnim.attached) {
            activeAnim.attached = false;
            forklift.cargoAnchor.remove(activeAnim.palletMesh);
            dynamicGroup.add(activeAnim.palletMesh);
            if (activeAnim.cmd.toSlot !== null) {
              const { row, col, lvl } = slotIndexToRCL(activeAnim.cmd.toSlot, l);
              const targetPos = palletWorldPos(row, col, lvl, stateRef.current.params, l, _v3A);
              const dims = getDimsForPallet(stateRef.current.params, l);
              activeAnim.palletMesh.position.set(
                targetPos.x,
                targetPos.y - dims.dy / 2,
                targetPos.z
              );
            } else {
              const dockPos = getDockWorldPos(stateRef.current.params, l);
              activeAnim.palletMesh.position.set(dockPos.x, 0, dockPos.z);
            }
          }

          activeAnim.segIndex++;
          activeAnim.segProgress = 0;
          activeAnim.startPos.copy(forklift.root.position);
          activeAnim.startYaw = forklift.root.rotation.y;
          activeAnim.startForkY = forklift.carriage.position.y;

          if (activeAnim.segIndex >= activeAnim.waypoints.length) {
            const finishedCmd = activeAnim.cmd;
            dynamicGroup.remove(activeAnim.palletMesh);
            forklift.cargoAnchor.remove(activeAnim.palletMesh);
            hiddenSlots.clear();
            activeAnim = null;
            callbacksRef.current.setActiveMotionLabel(null);
            callbacksRef.current.onCompleteMove(finishedCmd);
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
        if (!activeAnim) positionForkliftIdle();
        requestRender();
      },
      requestRender,
    };

    resize();
    requestRender();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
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
      disposeGroupChildren(dynamicGroup);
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

  // Fly camera when search highlight changes
  useEffect(() => {
    if (highlightedSlot !== null) {
      engineRef.current?.flyToSlot(highlightedSlot);
    }
  }, [highlightedSlot]);

  // Trigger continuous loop when simulation or queue starts
  useEffect(() => {
    if (simPlaying || moveQueue.length > 0) {
      engineRef.current?.requestRender();
    }
  }, [simPlaying, moveQueue.length]);

  const selectedPallet = selectedPalletId
    ? pallets.find((p) => p.id === selectedPalletId) || null
    : null;
  const selectedSlot = selectedPallet ? slotAssignments.get(selectedPallet.id) ?? null : null;
  const selectedLoc =
    selectedSlot !== null && layout.total > 0
      ? (() => {
          const { row, col, lvl } = slotIndexToRCL(selectedSlot, layout);
          return locLabel(row, col, lvl);
        })()
      : null;

  const triggerSampleOutbound = () => {
    const inStock = pallets.filter((p) => !palletStatus(p).out);
    if (inStock.length === 0) return;
    const target = selectedPallet && !palletStatus(selectedPallet).out ? selectedPallet : inStock[0];
    const fromSlot = slotAssignments.get(target.id);
    if (typeof fromSlot !== 'number') return;
    onEnqueueMove({
      kind: 'outbound',
      palletId: target.id,
      palletCode: target.code,
      palletName: target.name,
      fromSlot,
      toSlot: null,
    });
  };

  const triggerDemoRelocate = () => {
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
    <div className="relative flex-1 min-h-[480px] bg-[#0c0e10] overflow-hidden select-none">
      {/* Dedicated WebGL mount container */}
      <div ref={mountRef} className="w-full h-full min-h-[480px]" />

      {webglError && (
        <div className="absolute inset-0 flex items-center justify-center bg-[#101316]/95 z-20 p-6">
          <div className="max-w-md border border-[#33383e] bg-[#181c20] p-6 text-center">
            <p className="text-sm font-medium text-[#e9e7e0] mb-2">{webglError}</p>
            <p className="text-xs text-[#8b9098]">
              Vui lòng kiểm tra bật tăng tốc phần cứng trình duyệt để hiển thị không gian 3D.
            </p>
          </div>
        </div>
      )}

      {/* Top-Left Minimal Hover / Active Motion Indicator (no pulsing dots, no backdrop-filter) */}
      <div className="pointer-events-none absolute top-3.5 left-3.5 z-10 flex flex-col gap-2 max-w-[320px]">
        {activeMotionLabel && (
          <div className="pointer-events-auto bg-[#161a1e]/95 border border-[#ff7a29] px-3 py-2 text-xs text-[#e9e7e0] flex items-center gap-2">
            <Truck className="w-4 h-4 text-[#ff7a29] shrink-0" />
            <span className="font-mono-tabular truncate">{activeMotionLabel}</span>
          </div>
        )}

        {pickingDestinationFor && (
          <div className="pointer-events-auto bg-[#161a1e]/95 border border-[#22d3ee] px-3 py-2.5 text-xs text-[#e9e7e0] flex items-center justify-between gap-3">
            <span>Nhấp vào ô kệ trống bất kỳ trong 3D để di chuyển pallet tới đó.</span>
            <button
              type="button"
              onClick={() => setPickingDestinationFor(null)}
              className="text-[#8b9098] hover:text-white shrink-0"
              title="Hủy chọn vị trí"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {selectedPallet && !pickingDestinationFor && (
          <div className="pointer-events-auto bg-[#161a1e]/95 border border-[#33383e] p-3 text-xs space-y-2">
            <div className="flex items-center justify-between gap-3">
              <span className="font-mono-tabular font-semibold text-sm text-[#e9e7e0]">
                {selectedPallet.code}
              </span>
              <span className="font-mono-tabular font-semibold text-[#ff7a29]">
                {selectedLoc || 'Ngoài sơ đồ'}
              </span>
              <button
                type="button"
                onClick={() => onSelectPallet(null, null)}
                className="text-[#8b9098] hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="text-[#c8ccd2] font-medium truncate">{selectedPallet.name}</div>
            <div className="text-[#8b9098] font-mono-tabular">
              {selectedPallet.qty} {selectedPallet.unit} ·{' '}
              {(selectedPallet.qty * (selectedPallet.unitWeight || 0)).toLocaleString('vi-VN')} kg ·{' '}
              <span className="text-[#ff7a29]">
                Nhóm {abcResult.classMap.get(selectedPallet.id) || selectedPallet.abcClass || 'C'}
              </span>
            </div>
            {(selectedPallet.lotNumber || selectedPallet.lpnCode) && (
              <div className="text-[11px] font-mono-tabular text-[#9aa0a8] space-y-0.5 pt-1 border-t border-[#262b32]">
                {selectedPallet.lotNumber && (
                  <div>
                    Lô: <span className="text-[#e9e7e0]">{selectedPallet.lotNumber}</span>
                  </div>
                )}
                {selectedPallet.lpnCode && (
                  <div>
                    LPN: <span className="text-[#e9e7e0]">{selectedPallet.lpnCode}</span>
                  </div>
                )}
                <div>
                  QC:{' '}
                  <span
                    className={
                      palletStatus(selectedPallet).effectiveQc === 'available'
                        ? 'text-[#7fae7a]'
                        : palletStatus(selectedPallet).effectiveQc === 'quarantine'
                        ? 'text-[#ff7a29]'
                        : 'text-[#e07a7a]'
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
              <button
                type="button"
                onClick={() => {
                  setInteractionMode('select');
                  setPickingDestinationFor(selectedPallet.id);
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 bg-[#ff7a29] hover:bg-[#ff8f47] text-[#111417] font-medium px-2.5 py-1.5 text-[11px] whitespace-nowrap cursor-pointer"
              >
                <ArrowRightLeft className="w-3.5 h-3.5" />
                Di chuyển 3D
              </button>
              <button
                type="button"
                onClick={() => onOpenPalletDetail(selectedPallet.id)}
                className="inline-flex items-center justify-center gap-1 bg-[#22262b] hover:bg-[#2c3138] border border-[#33383e] text-[#e9e7e0] px-2.5 py-1.5 text-[11px] whitespace-nowrap cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5" />
                Chi tiết
              </button>
            </div>
          </div>
        )}

        {hoveredInfo && (
          <div className="bg-[#14171a]/92 border border-[#2d333b] px-2.5 py-1.5 text-[11px] font-mono-tabular text-[#c8ccd2]">
            <span className="text-[#ff7a29] font-semibold">{hoveredInfo.label}</span>
            {hoveredInfo.palletCode ? (
              <span>
                {' '}
                · {hoveredInfo.palletCode} — {hoveredInfo.palletName}
              </span>
            ) : (
              <span className="text-[#8b9098]"> · Ô trống</span>
            )}
          </div>
        )}
      </div>

      {/* Collapsible Bottom Control Dock (Zero Viewport Occlusion, no backdrop-filter) */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 w-[min(920px,95%)] flex flex-col items-center pointer-events-none">
        <button
          type="button"
          onClick={() => setDockCollapsed((v) => !v)}
          className="pointer-events-auto inline-flex items-center gap-1.5 bg-[#181c20]/95 border border-b-0 border-[#33383e] px-3 py-1 text-[11px] text-[#9aa0a8] hover:text-white cursor-pointer"
        >
          {dockCollapsed ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              Hiện điều khiển 3D
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" />
              Thu gọn điều khiển
            </>
          )}
        </button>

        {!dockCollapsed && (
          <div className="pointer-events-auto w-full bg-[#161a1e]/95 border border-[#33383e] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
            {/* Interaction Mode Switcher */}
            <div className="flex items-center gap-1 bg-[#101316] p-1 border border-[#2a2f36]">
              <button
                type="button"
                onClick={() => {
                  setInteractionMode('select');
                  setSimPlaying(false);
                }}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  interactionMode === 'select'
                    ? 'bg-[#ff7a29] text-[#111417] font-semibold'
                    : 'text-[#9aa0a8] hover:text-white'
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
                }}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  interactionMode === 'drag'
                    ? 'bg-[#ff7a29] text-[#111417] font-semibold'
                    : 'text-[#9aa0a8] hover:text-white'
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
                  setSimPlaying(true);
                }}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  interactionMode === 'simulate'
                    ? 'bg-[#ff7a29] text-[#111417] font-semibold'
                    : 'text-[#9aa0a8] hover:text-white'
                }`}
              >
                <Truck className="w-3.5 h-3.5" />
                Mô phỏng xe nâng
              </button>
            </div>

            {/* Drag tier selector when in Drag 3D mode */}
            {interactionMode === 'drag' && dragLevelOffset !== null && (
              <div className="flex items-center gap-1 text-[11px] font-mono-tabular text-[#22d3ee]">
                <span>Tầng đang kéo: T{dragLevelOffset + 1}</span>
              </div>
            )}

            {/* Motion & Forklift Actions */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSimPlaying((p) => !p)}
                className="inline-flex items-center gap-1.5 bg-[#22262b] hover:bg-[#2c3138] border border-[#33383e] text-[#e9e7e0] px-2.5 py-1 text-xs whitespace-nowrap shrink-0 cursor-pointer"
                title="Chạy hoặc tạm dừng xe nâng tự động luân chuyển pallet"
              >
                {simPlaying ? <Pause className="w-3.5 h-3.5 text-[#ff7a29]" /> : <Play className="w-3.5 h-3.5 text-[#ff7a29]" />}
                {simPlaying ? 'Tạm dừng' : 'Chạy tự động'}
              </button>

              <button
                type="button"
                onClick={triggerDemoRelocate}
                className="inline-flex items-center gap-1 bg-[#22262b] hover:bg-[#2c3138] border border-[#33383e] text-[#e9e7e0] px-2.5 py-1 text-xs whitespace-nowrap shrink-0 cursor-pointer"
                title="Di chuyển một pallet sang ô trống bằng xe nâng 3D"
              >
                <ArrowRightLeft className="w-3.5 h-3.5" />
                Đổi ô 3D
              </button>

              <button
                type="button"
                onClick={triggerSampleOutbound}
                className="inline-flex items-center gap-1 bg-[#22262b] hover:bg-[#2c3138] border border-[#33383e] text-[#e9e7e0] px-2.5 py-1 text-xs whitespace-nowrap shrink-0 cursor-pointer"
                title="Mô phỏng xe nâng xuất pallet ra bãi xuất hàng"
              >
                <Truck className="w-3.5 h-3.5" />
                Xuất bãi 3D
              </button>

              <div className="flex items-center border border-[#33383e] bg-[#101316]">
                {([1, 2, 4] as const).map((sp) => (
                  <button
                    key={sp}
                    type="button"
                    onClick={() => setSimSpeed(sp)}
                    className={`px-2 py-1 text-[11px] font-mono-tabular cursor-pointer ${
                      simSpeed === sp
                        ? 'bg-[#2a3038] text-[#ff7a29] font-semibold'
                        : 'text-[#8b9098] hover:text-white'
                    }`}
                  >
                    {sp}x
                  </button>
                ))}
              </div>
            </div>

            {/* Camera, Color Mode & Rack Visibility */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  setColorViewMode((m) =>
                    m === 'lotStatus' ? 'abc' : m === 'abc' ? 'level' : 'lotStatus'
                  )
                }
                className={`inline-flex items-center gap-1 px-2 py-1 text-xs border whitespace-nowrap shrink-0 cursor-pointer ${
                  colorViewMode !== 'level'
                    ? 'bg-[#22262b] border-[#ff7a29] text-[#e9e7e0]'
                    : 'bg-[#101316] border-[#33383e] text-[#9aa0a8]'
                }`}
                title="Đổi chế độ màu: Trạng thái lô / Nhóm ABC (80/20) / Theo tầng"
              >
                {colorViewMode === 'lotStatus'
                  ? 'Màu: Trạng thái lô'
                  : colorViewMode === 'abc'
                  ? 'Màu: Nhóm ABC'
                  : 'Màu: Theo tầng'}
              </button>
              <button
                type="button"
                onClick={() => setShowRacks((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-1 text-xs border whitespace-nowrap shrink-0 cursor-pointer ${
                  showRacks
                    ? 'bg-[#22262b] border-[#4d8fb5] text-[#e9e7e0]'
                    : 'bg-[#101316] border-[#33383e] text-[#8b9098]'
                }`}
                title="Bật/tắt khung kệ thép"
              >
                <Layers className="w-3.5 h-3.5" />
                Khung kệ
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.applyPreset('overview')}
                className="inline-flex items-center gap-1 bg-[#22262b] hover:bg-[#2c3138] border border-[#33383e] text-[#c8ccd2] px-2 py-1 text-xs whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Tổng quan
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.applyPreset('top')}
                className="bg-[#22262b] hover:bg-[#2c3138] border border-[#33383e] text-[#c8ccd2] px-2 py-1 text-xs whitespace-nowrap shrink-0 cursor-pointer"
              >
                Từ trên
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.applyPreset('aisle')}
                className="bg-[#22262b] hover:bg-[#2c3138] border border-[#33383e] text-[#c8ccd2] px-2 py-1 text-xs whitespace-nowrap shrink-0 cursor-pointer"
              >
                Lối đi
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.applyPreset('dock')}
                className="bg-[#22262b] hover:bg-[#2c3138] border border-[#33383e] text-[#c8ccd2] px-2 py-1 text-xs whitespace-nowrap shrink-0 cursor-pointer"
              >
                Bãi xuất
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
