import * as THREE from 'three';

/**
 * Generates a subtle industrial concrete floor texture with expansion joints.
 */
export function createConcreteFloorTexture(maxAnisotropy = 4): THREE.CanvasTexture {
  const size = 512;
  const cvs = document.createElement('canvas');
  cvs.width = size;
  cvs.height = size;
  const ctx = cvs.getContext('2d')!;

  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(0, 0, size, size);

  // Subtle architectural concrete grain
  for (let i = 0; i < 3600; i++) {
    const x = (i * 73) % size;
    const y = (i * 137) % size;
    const v = 192 + ((i * 19) % 20);
    ctx.fillStyle = `rgb(${v},${v + 4},${v + 9})`;
    ctx.fillRect(x, y, 2, 2);
  }

  // Expansion joint lines
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.08)';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, size - 2, size - 2);
  ctx.beginPath();
  ctx.moveTo(size / 2, 0);
  ctx.lineTo(size / 2, size);
  ctx.moveTo(0, size / 2);
  ctx.lineTo(size, size / 2);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(cvs);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Generates a corrugated cardboard / wrapped cargo texture for pallet loads.
 */
export function createCargoTexture(maxAnisotropy = 4): THREE.CanvasTexture {
  const size = 256;
  const cvs = document.createElement('canvas');
  cvs.width = size;
  cvs.height = size;
  const ctx = cvs.getContext('2d')!;

  ctx.fillStyle = '#d4d4d8';
  ctx.fillRect(0, 0, size, size);

  // Stacked carton grid lines
  ctx.strokeStyle = 'rgba(0,0,0,0.18)';
  ctx.lineWidth = 3;
  for (let i = 1; i < 4; i++) {
    const p = (size / 4) * i;
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(size / 2, 0);
  ctx.lineTo(size / 2, size);
  ctx.stroke();

  // Subtle stretch-wrap sheen bands
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(0, size * 0.2, size, size * 0.14);
  ctx.fillRect(0, size * 0.65, size, size * 0.12);

  const tex = new THREE.CanvasTexture(cvs);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Generates a radial soft contact shadow texture.
 */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const cvs = document.createElement('canvas');
  cvs.width = size;
  cvs.height = size;
  const ctx = cvs.getContext('2d')!;
  const grad = ctx.createRadialGradient(
    size / 2,
    size / 2,
    size * 0.1,
    size / 2,
    size / 2,
    size * 0.5
  );
  grad.addColorStop(0, 'rgba(0,0,0,0.65)');
  grad.addColorStop(0.55, 'rgba(0,0,0,0.25)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(cvs);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Generates a floating crisp label sprite for pallet codes or rack locations.
 */
export function createLabelSprite(text: string, accentColor = '#0f766e'): THREE.Sprite {
  const cvs = document.createElement('canvas');
  const ctx = cvs.getContext('2d')!;
  const fontSize = 42;
  ctx.font = `600 ${fontSize}px "IBM Plex Mono", monospace`;
  const w = Math.ceil(ctx.measureText(text).width + 32);
  const h = Math.ceil(fontSize * 1.48);
  cvs.width = w;
  cvs.height = h;

  ctx.font = `600 ${fontSize}px "IBM Plex Mono", monospace`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, w - 4, h - 4);

  ctx.fillStyle = '#0f172a';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 16, h / 2 + 1);

  const tex = new THREE.CanvasTexture(cvs);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false });
  const spr = new THREE.Sprite(mat);
  const scale = 0.0125;
  spr.scale.set(w * scale, h * scale, 1);
  spr.renderOrder = 20;
  return spr;
}

export interface ForkliftRig {
  root: THREE.Group;
  carriage: THREE.Group;
  beacon: THREE.Mesh;
  cargoAnchor: THREE.Group;
  wheels: THREE.Mesh[];
}

/**
 * Builds a composite 10-part procedural 3D counterbalance forklift grounded at y = 0.
 * Forward direction is +X.
 */
export function createForkliftModel(
  shadowTex: THREE.CanvasTexture,
  bodyColor = 0xff7a29
): ForkliftRig {
  const root = new THREE.Group();

  const bodyMat = new THREE.MeshStandardMaterial({
    color: bodyColor,
    roughness: 0.42,
    metalness: 0.25,
  });
  const counterweightMat = new THREE.MeshStandardMaterial({
    color: 0x262b31,
    roughness: 0.72,
    metalness: 0.3,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x525b66,
    roughness: 0.28,
    metalness: 0.85,
  });
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x15181c,
    roughness: 0.9,
    metalness: 0.05,
  });
  const rimMat = new THREE.MeshStandardMaterial({
    color: 0xb0b7c0,
    roughness: 0.3,
    metalness: 0.85,
  });
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    emissive: 0xff7a00,
    emissiveIntensity: 0.8,
    roughness: 0.2,
    metalness: 0.1,
  });

  // Soft grounded contact shadow
  const shadowGeo = new THREE.PlaneGeometry(2.6, 1.8);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.5,
  });
  const shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
  shadowPlane.rotation.x = -Math.PI / 2;
  shadowPlane.position.set(-0.2, 0.015, 0);
  root.add(shadowPlane);

  // 1. Primary chassis body
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.55, 1.05), bodyMat);
  chassis.position.set(-0.25, 0.48, 0);
  chassis.castShadow = true;
  root.add(chassis);

  // 2. Rear counterweight
  const counterweight = new THREE.Mesh(
    new THREE.BoxGeometry(0.55, 0.72, 1.04),
    counterweightMat
  );
  counterweight.position.set(-1.12, 0.56, 0);
  counterweight.castShadow = true;
  root.add(counterweight);

  // 3. Operator seat & floorboard
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.45, 0.48), counterweightMat);
  seat.position.set(-0.32, 0.96, 0);
  root.add(seat);

  // 4. Overhead safety cage (4 posts + roof bars)
  const postGeo = new THREE.CylinderGeometry(0.032, 0.032, 1.28, 8);
  const postPositions: [number, number, number][] = [
    [0.42, 1.38, 0.44],
    [0.42, 1.38, -0.44],
    [-0.86, 1.38, 0.44],
    [-0.86, 1.38, -0.44],
  ];
  for (const [px, py, pz] of postPositions) {
    const post = new THREE.Mesh(postGeo, counterweightMat);
    post.position.set(px, py, pz);
    post.castShadow = true;
    root.add(post);
  }
  const roof = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.06, 0.96), counterweightMat);
  roof.position.set(-0.22, 2.04, 0);
  roof.castShadow = true;
  root.add(roof);

  // 5. Amber warning beacon on roof
  const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 0.14, 12), beaconMat);
  beacon.position.set(-0.78, 2.14, 0);
  root.add(beacon);

  // 6. Four wheels + metallic hub rims
  const wheels: THREE.Mesh[] = [];
  const frontWheelGeo = new THREE.CylinderGeometry(0.27, 0.27, 0.18, 16);
  const rearWheelGeo = new THREE.CylinderGeometry(0.21, 0.21, 0.16, 16);
  const wheelConfigs: [number, number, number, boolean][] = [
    [0.36, 0.27, 0.52, true],
    [0.36, 0.27, -0.52, true],
    [-0.95, 0.21, 0.48, false],
    [-0.95, 0.21, -0.48, false],
  ];
  for (const [wx, wy, wz, isFront] of wheelConfigs) {
    const wMesh = new THREE.Mesh(isFront ? frontWheelGeo : rearWheelGeo, tireMat);
    wMesh.rotation.x = Math.PI / 2;
    wMesh.position.set(wx, wy, wz);
    wMesh.castShadow = true;
    const rim = new THREE.Mesh(
      new THREE.CylinderGeometry(isFront ? 0.13 : 0.1, isFront ? 0.13 : 0.1, 0.19, 12),
      rimMat
    );
    wMesh.add(rim);
    root.add(wMesh);
    wheels.push(wMesh);
  }

  // 7. Twin vertical steel mast rails
  const mastGeo = new THREE.BoxGeometry(0.11, 2.75, 0.1);
  const mastL = new THREE.Mesh(mastGeo, steelMat);
  mastL.position.set(0.7, 1.48, 0.34);
  mastL.castShadow = true;
  const mastR = new THREE.Mesh(mastGeo, steelMat);
  mastR.position.set(0.7, 1.48, -0.34);
  mastR.castShadow = true;
  const mastTop = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.09, 0.78), steelMat);
  mastTop.position.set(0.7, 2.86, 0);
  root.add(mastL, mastR, mastTop);

  // 8. Movable fork carriage + twin steel forks + cargo anchor
  const carriage = new THREE.Group();
  carriage.position.set(0.78, 0.18, 0);

  const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.72, 0.84), counterweightMat);
  backrest.position.set(0, 0.36, 0);
  carriage.add(backrest);

  const forkGeo = new THREE.BoxGeometry(1.12, 0.045, 0.12);
  const forkL = new THREE.Mesh(forkGeo, steelMat);
  forkL.position.set(0.56, 0.025, 0.24);
  forkL.castShadow = true;
  const forkR = new THREE.Mesh(forkGeo, steelMat);
  forkR.position.set(0.56, 0.025, -0.24);
  forkR.castShadow = true;
  carriage.add(forkL, forkR);

  const cargoAnchor = new THREE.Group();
  cargoAnchor.position.set(0.62, 0.05, 0);
  carriage.add(cargoAnchor);

  root.add(carriage);

  return { root, carriage, beacon, cargoAnchor, wheels };
}

/**
 * Builds a composite multi-part 3D pallet with wooden stringer base + wrapped cargo stack.
 * Bottom-center is at y = 0.
 */
export function createCompositePalletMesh(
  dimX: number,
  dimY: number,
  dimZ: number,
  cargoColorHex: number,
  cargoTexture: THREE.Texture
): THREE.Group {
  const group = new THREE.Group();
  const baseH = Math.min(0.15, dimY * 0.14);
  const cargoH = Math.max(0.1, dimY - baseH);

  const woodMat = new THREE.MeshStandardMaterial({
    color: 0xb98b56,
    roughness: 0.85,
    metalness: 0.02,
  });

  // 3 wooden stringers
  const runnerGeo = new THREE.BoxGeometry(dimX * 0.96, baseH * 0.65, dimZ * 0.12);
  for (const zFrac of [-0.38, 0, 0.38]) {
    const runner = new THREE.Mesh(runnerGeo, woodMat);
    runner.position.set(0, baseH * 0.325, dimZ * zFrac);
    runner.castShadow = true;
    group.add(runner);
  }

  // Top deck plank slab
  const deck = new THREE.Mesh(
    new THREE.BoxGeometry(dimX * 0.98, baseH * 0.35, dimZ * 0.98),
    woodMat
  );
  deck.position.set(0, baseH * 0.825, 0);
  deck.castShadow = true;
  deck.receiveShadow = true;
  group.add(deck);

  // Cargo load block with textured wrap
  const cargoMat = new THREE.MeshStandardMaterial({
    color: cargoColorHex,
    map: cargoTexture,
    roughness: 0.55,
    metalness: 0.08,
  });
  const cargo = new THREE.Mesh(
    new THREE.BoxGeometry(dimX * 0.92, cargoH * 0.96, dimZ * 0.92),
    cargoMat
  );
  cargo.position.set(0, baseH + (cargoH * 0.96) / 2, 0);
  cargo.castShadow = true;
  cargo.receiveShadow = true;
  group.add(cargo);

  // Strapping bands
  const strapMat = new THREE.MeshStandardMaterial({
    color: 0x1e2228,
    roughness: 0.4,
    metalness: 0.4,
  });
  const strap1 = new THREE.Mesh(
    new THREE.BoxGeometry(dimX * 0.935, cargoH * 0.97, 0.03),
    strapMat
  );
  strap1.position.copy(cargo.position);
  strap1.position.z = dimZ * 0.22;
  const strap2 = new THREE.Mesh(
    new THREE.BoxGeometry(dimX * 0.935, cargoH * 0.97, 0.03),
    strapMat
  );
  strap2.position.copy(cargo.position);
  strap2.position.z = -dimZ * 0.22;
  group.add(strap1, strap2);

  return group;
}

export interface CargoTruckRig {
  root: THREE.Group;
  cargoAnchor: THREE.Group;
  beacon: THREE.Mesh;
  wheels: THREE.Mesh[];
}

/**
 * Builds a composite multi-part 3D flatbed cargo truck grounded at y = 0.
 * Forward (cab) direction is +X; rear open cargo bed is at -X (cargoAnchor at local x = -1.95, y = 0.78).
 */
export function createCargoTruckModel(shadowTex: THREE.CanvasTexture): CargoTruckRig {
  const root = new THREE.Group();

  const cabMat = new THREE.MeshStandardMaterial({
    color: 0x2b4c6b,
    roughness: 0.36,
    metalness: 0.48,
  });
  const chassisMat = new THREE.MeshStandardMaterial({
    color: 0x1e2329,
    roughness: 0.72,
    metalness: 0.35,
  });
  const bedMat = new THREE.MeshStandardMaterial({
    color: 0x3b424c,
    roughness: 0.68,
    metalness: 0.22,
  });
  const railMat = new THREE.MeshStandardMaterial({
    color: 0xd96822,
    roughness: 0.45,
    metalness: 0.35,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x182530,
    roughness: 0.12,
    metalness: 0.35,
  });
  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xc2c8d0,
    roughness: 0.25,
    metalness: 0.85,
  });
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x13161a,
    roughness: 0.9,
    metalness: 0.05,
  });
  const headLightMat = new THREE.MeshStandardMaterial({
    color: 0xfff3d1,
    emissive: 0xffe4a0,
    emissiveIntensity: 0.65,
    roughness: 0.2,
  });
  const tailLightMat = new THREE.MeshStandardMaterial({
    color: 0xc94f4f,
    emissive: 0xb93838,
    emissiveIntensity: 0.55,
    roughness: 0.25,
  });
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    emissive: 0xff7a00,
    emissiveIntensity: 0.85,
    roughness: 0.2,
  });

  // Soft grounded contact shadow
  const shadowPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(5.6, 2.5),
    new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.55,
    })
  );
  shadowPlane.rotation.x = -Math.PI / 2;
  shadowPlane.position.set(-0.2, 0.015, 0);
  root.add(shadowPlane);

  // 1. Ladder chassis frame
  const frame = new THREE.Mesh(new THREE.BoxGeometry(4.85, 0.22, 1.45), chassisMat);
  frame.position.set(-0.15, 0.52, 0);
  frame.castShadow = true;
  root.add(frame);

  // 2. Fuel tank & side step
  const tank = new THREE.Mesh(
    new THREE.CylinderGeometry(0.18, 0.18, 0.85, 12),
    chromeMat
  );
  tank.rotation.z = Math.PI / 2;
  tank.position.set(0.25, 0.42, 0.82);
  root.add(tank);

  // 3. Forward Cab body (+X)
  const cabBody = new THREE.Mesh(new THREE.BoxGeometry(1.55, 1.42, 1.98), cabMat);
  cabBody.position.set(1.55, 1.32, 0);
  cabBody.castShadow = true;
  cabBody.receiveShadow = true;
  root.add(cabBody);

  const cabNose = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.78, 1.96), cabMat);
  cabNose.position.set(2.38, 1.0, 0);
  cabNose.castShadow = true;
  root.add(cabNose);

  // Windshield & side windows
  const windshield = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.62, 1.76), glassMat);
  windshield.position.set(2.34, 1.62, 0);
  windshield.rotation.z = -0.14;
  root.add(windshield);

  const sideWinGeo = new THREE.BoxGeometry(0.82, 0.52, 2.02);
  const sideWin = new THREE.Mesh(sideWinGeo, glassMat);
  sideWin.position.set(1.62, 1.62, 0);
  root.add(sideWin);

  // Grille, bumper & headlights
  const grille = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.44, 1.32), chromeMat);
  grille.position.set(2.6, 0.96, 0);
  root.add(grille);

  const frontBumper = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.22, 2.08), chassisMat);
  frontBumper.position.set(2.56, 0.52, 0);
  root.add(frontBumper);

  for (const zSign of [-1, 1]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.14, 0.26), headLightMat);
    hl.position.set(2.6, 0.78, zSign * 0.78);
    root.add(hl);

    // Side mirrors
    const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.28, 0.14), chassisMat);
    mirror.position.set(2.1, 1.56, zSign * 1.1);
    root.add(mirror);
  }

  // Roof beacon
  const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 0.14, 12), beaconMat);
  beacon.position.set(1.5, 2.1, 0);
  root.add(beacon);

  // 4. Flatbed cargo deck (-X) with low industrial side rails & headboard
  const deck = new THREE.Mesh(new THREE.BoxGeometry(3.25, 0.16, 2.08), bedMat);
  deck.position.set(-1.05, 0.7, 0);
  deck.castShadow = true;
  deck.receiveShadow = true;
  root.add(deck);

  const headboard = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.05, 2.04), railMat);
  headboard.position.set(0.54, 1.28, 0);
  headboard.castShadow = true;
  root.add(headboard);

  for (const zSign of [-1, 1]) {
    const sideRail = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.22, 0.08), railMat);
    sideRail.position.set(-1.05, 0.89, zSign * 1.0);
    root.add(sideRail);

    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.14, 0.24), tailLightMat);
    tl.position.set(-2.68, 0.56, zSign * 0.76);
    root.add(tl);
  }

  // Rear bumper / dock stop
  const rearBumper = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.18, 2.02), chassisMat);
  rearBumper.position.set(-2.64, 0.44, 0);
  root.add(rearBumper);

  // 5. Six heavy-duty wheels + metallic rims (grounded flush at y = 0)
  const wheels: THREE.Mesh[] = [];
  const wheelRadius = 0.36;
  const wheelGeo = new THREE.CylinderGeometry(wheelRadius, wheelRadius, 0.24, 16);
  const rimGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.25, 12);
  const wheelXCoords = [1.62, -0.78, -1.88];
  for (const wx of wheelXCoords) {
    for (const zSign of [-1, 1]) {
      const w = new THREE.Mesh(wheelGeo, tireMat);
      w.rotation.x = Math.PI / 2;
      w.position.set(wx, wheelRadius, zSign * 0.92);
      w.castShadow = true;
      const rim = new THREE.Mesh(rimGeo, chromeMat);
      w.add(rim);
      root.add(w);
      wheels.push(w);
    }
  }

  // 6. Cargo anchor on rear of flatbed (y = 0.78 sits flush on deck top 0.7 + 0.08)
  const cargoAnchor = new THREE.Group();
  cargoAnchor.position.set(-1.95, 0.78, 0);
  root.add(cargoAnchor);

  return { root, cargoAnchor, beacon, wheels };
}

