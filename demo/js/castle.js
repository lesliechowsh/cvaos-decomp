import * as THREE from 'three';
import { makeRadialTexture } from './textures.js';

/*
 * Builds the castle as a handful of InstancedMeshes (floors, stone base,
 * walls, doors, breakables, save/warp markers) so the whole map costs well
 * under 150 draw calls.  Every instance keeps the area it belongs to, which
 * lets the legend dim everything outside the selected area without touching
 * geometry.
 */

const SLAB_H = 0.32;
const PLATE_H = 0.06;
const PLATE_SIZE = 0.94;
const PLATE_TOP = 0.045;
const WALL_H = 0.55;
const OUTER_WALL_H = 0.82;
const BEAM_H = 2.7;

const WALL_COLOR = new THREE.Color(0x4d5779);
const OUTER_WALL_COLOR = new THREE.Color(0x2f3752);
const ROCK_COLOR = new THREE.Color(0x2c3349);
const DOOR_COLOR = new THREE.Color(0xffc75f);
const BREAK_COLOR = new THREE.Color(0xd97a2f);

const dummy = new THREE.Object3D();
const tmpColor = new THREE.Color();
const tmpColorB = new THREE.Color();

function hash2(x, y, salt = 0) {
  const value = Math.sin((x + salt * 17.13) * 127.1 + (y - salt * 7.31) * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

function createInstanced(geometry, material, count, { cast = false, receive = false } = {}) {
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, count));
  mesh.count = count;
  mesh.visible = count > 0;
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  mesh.frustumCulled = false;
  return mesh;
}

function placeInstance(mesh, index, x, y, z, sx = 1, sy = 1, sz = 1) {
  dummy.position.set(x, y, z);
  dummy.rotation.set(0, 0, 0);
  dummy.scale.set(sx, sy, sz);
  dummy.updateMatrix();
  mesh.setMatrixAt(index, dummy.matrix);
}

function makeMarker(color) {
  const group = new THREE.Group();
  const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.03, 0.42, 1.03));
  const line = new THREE.LineSegments(
    edges,
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95, toneMapped: false }),
  );
  line.position.y = 0.21;
  const planeMaterial = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.2,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(0.94, 0.94), planeMaterial);
  plane.rotation.x = -Math.PI / 2;
  plane.position.y = 0.052;
  plane.renderOrder = 3;
  group.add(line, plane);
  group.visible = false;
  group.renderOrder = 20;
  group.userData.planeMaterial = planeMaterial;
  return group;
}

export function buildCastle(data) {
  const { meta, cells } = data;
  const group = new THREE.Group();
  group.name = 'castle';

  const offsetX = (meta.mapWidth - 1) / 2;
  const offsetZ = (meta.mapHeight - 1) / 2;
  const worldX = (cell) => cell.x - offsetX;
  const worldZ = (cell) => cell.y - offsetZ;

  const areaColors = new Map();
  for (const area of data.areas) {
    areaColors.set(area.id, new THREE.Color(area.color || '#8a93a8'));
  }
  const fallbackAreaColor = new THREE.Color('#8a93a8');
  const colorFor = (areaId) => areaColors.get(areaId) || fallbackAreaColor;

  const tints = [];
  const glowTexture = makeRadialTexture(128);

  function registerInstanceColors(mesh, areas, baseColors, options = {}) {
    if (!mesh.count) return;
    for (let i = 0; i < mesh.count; i += 1) {
      tmpColor.fromArray(baseColors, i * 3);
      mesh.setColorAt(i, tmpColor);
    }
    mesh.instanceColor.needsUpdate = true;
    tints.push({
      kind: 'instances',
      mesh,
      areas,
      base: baseColors,
      dim: options.dim ?? 0.08,
      boost: options.boost ?? 1.3,
    });
  }

  function registerPointColors(points, areas, baseColors, options = {}) {
    const attribute = points.geometry.getAttribute('color');
    for (let i = 0; i < baseColors.length / 3; i += 1) {
      attribute.setXYZ(i, baseColors[i * 3], baseColors[i * 3 + 1], baseColors[i * 3 + 2]);
    }
    attribute.needsUpdate = true;
    tints.push({
      kind: 'points',
      mesh: points,
      areas,
      base: baseColors,
      dim: options.dim ?? 0.05,
      boost: options.boost ?? 1.25,
    });
  }

  /* ------------------------------------------------------------------ */
  /* Floors: a full slab per cell plus an inset, brighter top plate.     */
  /* ------------------------------------------------------------------ */

  const cellCount = cells.length;
  const slabMesh = createInstanced(
    new THREE.BoxGeometry(1, SLAB_H, 1),
    new THREE.MeshStandardMaterial({ roughness: 0.94, metalness: 0.05 }),
    cellCount,
    { cast: true, receive: true },
  );
  const plateMesh = createInstanced(
    new THREE.BoxGeometry(PLATE_SIZE, PLATE_H, PLATE_SIZE),
    new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.18 }),
    cellCount,
    { cast: true, receive: true },
  );
  const baseMesh = createInstanced(
    new THREE.BoxGeometry(1, 0.95, 1),
    new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 }),
    cellCount,
    { cast: true, receive: true },
  );

  const slabAreas = new Int16Array(cellCount);
  const plateAreas = new Int16Array(cellCount);
  const slabColors = new Float32Array(cellCount * 3);
  const plateColors = new Float32Array(cellCount * 3);
  const baseColors = new Float32Array(cellCount * 3);

  for (let i = 0; i < cellCount; i += 1) {
    const cell = cells[i];
    const x = worldX(cell);
    const z = worldZ(cell);
    const variation = hash2(cell.x, cell.y, 1);

    placeInstance(slabMesh, i, x, -SLAB_H / 2, z);
    placeInstance(plateMesh, i, x, PLATE_TOP - PLATE_H / 2, z);
    placeInstance(baseMesh, i, x, -SLAB_H - 0.475, z, 0.985, 1, 0.985);

    slabAreas[i] = cell.area;
    plateAreas[i] = cell.area;

    const areaColor = colorFor(cell.area);

    tmpColor.copy(areaColor).multiplyScalar(0.48 + variation * 0.12);
    tmpColor.toArray(slabColors, i * 3);

    tmpColor.copy(areaColor).multiplyScalar(1.02 + variation * 0.16);
    tmpColor.toArray(plateColors, i * 3);

    tmpColor.copy(ROCK_COLOR).lerp(areaColor, 0.16).multiplyScalar(0.78 + hash2(cell.x, cell.y, 2) * 0.32);
    tmpColor.toArray(baseColors, i * 3);
  }

  for (const mesh of [slabMesh, plateMesh, baseMesh]) {
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }

  registerInstanceColors(slabMesh, slabAreas, slabColors, { dim: 0.09, boost: 1.25 });
  registerInstanceColors(plateMesh, plateAreas, plateColors, { dim: 0.09, boost: 1.35 });
  // The rocky underside keeps its colour so the silhouette survives isolation.
  if (baseMesh.count) {
    for (let i = 0; i < baseMesh.count; i += 1) {
      tmpColor.fromArray(baseColors, i * 3);
      baseMesh.setColorAt(i, tmpColor);
    }
    baseMesh.instanceColor.needsUpdate = true;
  }

  /* ------------------------------------------------------------------ */
  /* Walls, doors and breakables.                                       */
  /* ------------------------------------------------------------------ */

  const breakableSet = new Set(
    (data.breakableWalls || []).map((wall) => `${wall.x},${wall.y},${wall.side}`),
  );
  const hasCell = (x, y) => data.cellGrid.has(`${x},${y}`);

  const walls = [];
  const doors = [];
  const breakables = [];

  function edgeGeometry(cell, side) {
    const x = worldX(cell);
    const z = worldZ(cell);
    if (side === 'top') return { x, z: z - 0.5, sx: 1.06, sz: 0.12 };
    if (side === 'left') return { x: x - 0.5, z, sx: 0.12, sz: 1.06 };
    if (side === 'right') return { x: x + 0.5, z, sx: 0.12, sz: 1.06 };
    return { x, z: z + 0.5, sx: 1.06, sz: 0.12 }; // bottom
  }

  function pushEdge(cell, side, kind) {
    const geometry = edgeGeometry(cell, side);
    if (kind === 'breakable') {
      breakables.push({ ...geometry, area: cell.area });
      return;
    }
    if (kind === 'door') {
      doors.push({ ...geometry, area: cell.area, side });
      return;
    }
    walls.push({ ...geometry, area: cell.area, outer: kind === 'outer', side });
  }

  for (const cell of cells) {
    const { x, y } = cell;
    const topIsBreakable = breakableSet.has(`${x},${y},top`);
    const leftIsBreakable = breakableSet.has(`${x},${y},left`);

    // North / west edges are owned by this cell; the south / east edges of the
    // neighbouring cell are the same boundary, so they are only added at the
    // outer rim (keeps door and wall counts free of duplicates).
    if (!hasCell(x, y - 1)) {
      pushEdge(cell, 'top', topIsBreakable ? 'breakable' : 'outer');
    } else if (topIsBreakable || cell.edges.top === 'breakable') {
      pushEdge(cell, 'top', 'breakable');
    } else if (cell.edges.top === 'door') {
      pushEdge(cell, 'top', 'door');
    } else if (cell.edges.top === 'wall') {
      pushEdge(cell, 'top', 'wall');
    }

    if (!hasCell(x - 1, y)) {
      pushEdge(cell, 'left', leftIsBreakable ? 'breakable' : 'outer');
    } else if (leftIsBreakable || cell.edges.left === 'breakable') {
      pushEdge(cell, 'left', 'breakable');
    } else if (cell.edges.left === 'door') {
      pushEdge(cell, 'left', 'door');
    } else if (cell.edges.left === 'wall') {
      pushEdge(cell, 'left', 'wall');
    }

    if (!hasCell(x + 1, y)) pushEdge(cell, 'right', 'outer');
    if (!hasCell(x, y + 1)) pushEdge(cell, 'bottom', 'outer');
  }

  const wallMesh = createInstanced(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ roughness: 0.74, metalness: 0.12 }),
    walls.length,
    { cast: true, receive: true },
  );
  const wallAreas = new Int16Array(walls.length);
  const wallColors = new Float32Array(walls.length * 3);
  for (let i = 0; i < walls.length; i += 1) {
    const wall = walls[i];
    const height = wall.outer ? OUTER_WALL_H : WALL_H;
    placeInstance(wallMesh, i, wall.x, 0.03 + height / 2, wall.z, wall.sx, height, wall.sz);
    wallAreas[i] = wall.area;
    const variation = 0.9 + hash2(wall.x * 13, wall.z * 7, 3) * 0.22;
    if (wall.outer) {
      tmpColor.copy(OUTER_WALL_COLOR).lerp(colorFor(wall.area), 0.12).multiplyScalar(variation);
    } else {
      tmpColor.copy(WALL_COLOR).lerp(colorFor(wall.area), 0.1).multiplyScalar(variation);
    }
    tmpColor.toArray(wallColors, i * 3);
  }
  wallMesh.instanceMatrix.needsUpdate = true;
  wallMesh.computeBoundingSphere();
  group.add(wallMesh);
  registerInstanceColors(wallMesh, wallAreas, wallColors, { dim: 0.1, boost: 1.5 });

  // Doors: a pair of low gold posts plus a lit threshold.  There are >300
  // door edges in the data (most are room gateways), so keeping them low and
  // open reads as doorways instead of fencing off every room.
  const doorMesh = createInstanced(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
    doors.length * 3,
    { cast: false, receive: false },
  );
  const doorAreas = new Int16Array(doors.length * 3);
  const doorColors = new Float32Array(doors.length * 3 * 3);
  for (let i = 0; i < doors.length; i += 1) {
    const door = doors[i];
    const postY = 0.03 + 0.31;
    const thresholdY = 0.045 + 0.012;
    let offsets;
    if (door.side === 'top' || door.side === 'bottom') {
      offsets = [
        { x: door.x - 0.38, z: door.z, sx: 0.085, sy: 0.62, sz: 0.095 },
        { x: door.x + 0.38, z: door.z, sx: 0.085, sy: 0.62, sz: 0.095 },
        { x: door.x, z: door.z, sx: 0.84, sy: 0.024, sz: 0.105 },
      ];
    } else {
      offsets = [
        { x: door.x, z: door.z - 0.38, sx: 0.095, sy: 0.62, sz: 0.085 },
        { x: door.x, z: door.z + 0.38, sx: 0.095, sy: 0.62, sz: 0.085 },
        { x: door.x, z: door.z, sx: 0.105, sy: 0.024, sz: 0.84 },
      ];
    }
    for (let j = 0; j < 3; j += 1) {
      const part = offsets[j];
      const index = i * 3 + j;
      placeInstance(doorMesh, index, part.x, j === 2 ? thresholdY : postY, part.z, part.sx, part.sy, part.sz);
      doorAreas[index] = door.area;
      tmpColor.copy(DOOR_COLOR).multiplyScalar(0.94 + hash2(i, j, 4) * 0.14);
      tmpColor.toArray(doorColors, index * 3);
    }
  }
  doorMesh.instanceMatrix.needsUpdate = true;
  doorMesh.computeBoundingSphere();
  group.add(doorMesh);
  registerInstanceColors(doorMesh, doorAreas, doorColors, { dim: 0.08, boost: 1.15 });

  const breakableMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xb84c10,
    emissiveIntensity: 0.65,
    roughness: 0.86,
    metalness: 0.05,
  });
  const breakMesh = createInstanced(
    new THREE.BoxGeometry(1, 1, 1),
    breakableMaterial,
    breakables.length,
    { cast: true, receive: true },
  );
  const breakAreas = new Int16Array(breakables.length);
  const breakColors = new Float32Array(breakables.length * 3);
  for (let i = 0; i < breakables.length; i += 1) {
    const wall = breakables[i];
    placeInstance(breakMesh, i, wall.x, 0.03 + WALL_H / 2, wall.z, wall.sx, WALL_H, wall.sz);
    breakAreas[i] = wall.area;
    tmpColor.copy(BREAK_COLOR).multiplyScalar(0.9 + hash2(i, 1, 5) * 0.2);
    tmpColor.toArray(breakColors, i * 3);
  }
  breakMesh.instanceMatrix.needsUpdate = true;
  breakMesh.computeBoundingSphere();
  group.add(breakMesh);
  registerInstanceColors(breakMesh, breakAreas, breakColors, { dim: 0.12, boost: 1.3 });

  /* ------------------------------------------------------------------ */
  /* Save and warp beacons.                                             */
  /* ------------------------------------------------------------------ */

  const siteLayers = [];

  function buildBeaconLayer(sites, baseColor, kind) {
    if (!sites.length) return null;

    const count = sites.length;
    const enriched = sites.map((cell, index) => ({
      cell,
      x: worldX(cell),
      z: worldZ(cell),
      phase: hash2(cell.x, cell.y, 6) * Math.PI * 2,
      index,
    }));

    const beamMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.24,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
    });
    const beamMesh = createInstanced(
      new THREE.CylinderGeometry(0.16, 0.34, BEAM_H, 12, 1, true),
      beamMaterial,
      count,
    );
    const beamAreas = new Int16Array(count);
    const beamColors = new Float32Array(count * 3);
    const crystalMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, fog: false });
    const crystalMesh = createInstanced(
      new THREE.OctahedronGeometry(0.2, 0),
      crystalMaterial,
      count,
    );
    crystalMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const crystalAreas = new Int16Array(count);
    const crystalColors = new Float32Array(count * 3);

    const pointPositions = new Float32Array(count * 3 * 3);
    const pointAreas = new Int16Array(count * 3);
    const pointColors = new Float32Array(count * 3 * 3);
    const pointHeights = [0.16, 1.05, 2.28];
    const pointStrength = [0.7, 0.95, 1.1];

    for (let i = 0; i < count; i += 1) {
      const site = enriched[i];
      const area = site.cell.area;
      beamAreas[i] = area;
      crystalAreas[i] = area;

      placeInstance(beamMesh, i, site.x, 0.045 + BEAM_H / 2, site.z);

      tmpColor.copy(baseColor).multiplyScalar(0.8);
      tmpColor.toArray(beamColors, i * 3);

      tmpColor.copy(baseColor).lerp(tmpColorB.set(0xffffff), 0.55);
      tmpColor.toArray(crystalColors, i * 3);

      for (let p = 0; p < 3; p += 1) {
        const pointIndex = i * 3 + p;
        pointAreas[pointIndex] = area;
        pointPositions[pointIndex * 3] = site.x;
        pointPositions[pointIndex * 3 + 1] = pointHeights[p];
        pointPositions[pointIndex * 3 + 2] = site.z;
        tmpColor.copy(baseColor).multiplyScalar(pointStrength[p]);
        tmpColor.toArray(pointColors, pointIndex * 3);
      }
    }

    beamMesh.instanceMatrix.needsUpdate = true;
    beamMesh.computeBoundingSphere();
    group.add(beamMesh);
    registerInstanceColors(beamMesh, beamAreas, beamColors, { dim: 0.035, boost: 1.1 });

    for (let i = 0; i < count; i += 1) {
      const site = enriched[i];
      placeInstance(crystalMesh, i, site.x, 1.72, site.z);
    }
    crystalMesh.instanceMatrix.needsUpdate = true;
    crystalMesh.computeBoundingSphere();
    group.add(crystalMesh);
    registerInstanceColors(crystalMesh, crystalAreas, crystalColors, { dim: 0.05, boost: 1.2 });

    const pointGeometry = new THREE.BufferGeometry();
    pointGeometry.setAttribute('position', new THREE.BufferAttribute(pointPositions, 3));
    pointGeometry.setAttribute('color', new THREE.BufferAttribute(pointColors, 3));
    const pointMaterial = new THREE.PointsMaterial({
      size: 1.55,
      map: glowTexture,
      transparent: true,
      opacity: 0.8,
      alphaTest: 0.01,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexColors: true,
      sizeAttenuation: true,
      toneMapped: false,
      fog: false,
    });
    const points = new THREE.Points(pointGeometry, pointMaterial);
    points.frustumCulled = false;
    points.renderOrder = 2;
    points.name = `${kind}-points`;
    group.add(points);
    registerPointColors(points, pointAreas, pointColors, { dim: 0.04, boost: 1.2 });

    const layer = {
      kind,
      sites: enriched,
      beamMesh,
      beamMaterial,
      crystalMesh,
      points,
      pointMaterial,
      baseOpacity: kind === 'save' ? 0.24 : 0.27,
      phase: kind === 'save' ? 0 : 1.7,
    };
    siteLayers.push(layer);
    return layer;
  }

  const saveCells = cells.filter((cell) => cell.save);
  const warpCells = cells.filter((cell) => cell.warp);
  buildBeaconLayer(saveCells, new THREE.Color(0x49fff0), 'save');
  buildBeaconLayer(warpCells, new THREE.Color(0xba7cff), 'warp');

  /* ------------------------------------------------------------------ */
  /* Hover / selection markers.                                         */
  /* ------------------------------------------------------------------ */

  const hoverMarker = makeMarker(0xffd98a);
  const selectMarker = makeMarker(0x7df4ff);
  group.add(hoverMarker, selectMarker);

  let selectedCell = null;
  let hoveredCell = null;

  function sameCell(a, b) {
    return !!a && !!b && a.x === b.x && a.y === b.y;
  }

  function placeMarker(marker, cell) {
    marker.position.set(worldX(cell), 0, worldZ(cell));
    marker.visible = true;
  }

  function showHover(cell) {
    hoveredCell = cell;
    if (sameCell(selectedCell, cell)) {
      hoverMarker.visible = false;
      return;
    }
    placeMarker(hoverMarker, cell);
  }

  function hideHover() {
    hoveredCell = null;
    hoverMarker.visible = false;
  }

  function select(cell) {
    selectedCell = cell;
    if (cell) {
      placeMarker(selectMarker, cell);
      if (sameCell(hoveredCell, cell)) hoverMarker.visible = false;
    } else {
      selectMarker.visible = false;
    }
  }

  function clearSelection() {
    selectedCell = null;
    selectMarker.visible = false;
  }

  /* ------------------------------------------------------------------ */
  /* Area isolation.                                                    */
  /* ------------------------------------------------------------------ */

  let activeFilter = null;

  function setAreaFilter(areaId) {
    const next = areaId === null || areaId === undefined ? null : areaId;
    if (next === activeFilter) return;
    activeFilter = next;
    for (const tint of tints) {
      const { areas, base, dim, boost } = tint;
      const factorFor = (area) => {
        if (next === null) return 1;
        return area === next ? boost : dim;
      };
      if (tint.kind === 'instances') {
        const { mesh } = tint;
        if (!mesh.instanceColor) continue;
        for (let i = 0; i < mesh.count; i += 1) {
          const factor = factorFor(areas[i]);
          tmpColor.setRGB(base[i * 3] * factor, base[i * 3 + 1] * factor, base[i * 3 + 2] * factor);
          mesh.setColorAt(i, tmpColor);
        }
        mesh.instanceColor.needsUpdate = true;
      } else {
        const attribute = tint.mesh.geometry.getAttribute('color');
        for (let i = 0; i < areas.length; i += 1) {
          const factor = factorFor(areas[i]);
          attribute.setXYZ(
            i,
            base[i * 3] * factor,
            base[i * 3 + 1] * factor,
            base[i * 3 + 2] * factor,
          );
        }
        attribute.needsUpdate = true;
      }
    }
  }

  function getAreaFilter() {
    return activeFilter;
  }

  /* ------------------------------------------------------------------ */
  /* Frame updates.                                                     */
  /* ------------------------------------------------------------------ */

  function update(time) {
    for (const layer of siteLayers) {
      layer.beamMaterial.opacity = layer.baseOpacity + Math.sin(time * 1.7 + layer.phase) * 0.055;
      layer.pointMaterial.opacity = 0.7 + Math.sin(time * 2.1 + layer.phase) * 0.12;

      for (let i = 0; i < layer.sites.length; i += 1) {
        const site = layer.sites[i];
        dummy.position.set(
          site.x,
          1.72 + Math.sin(time * 1.15 + site.phase) * 0.1,
          site.z,
        );
        dummy.rotation.set(
          Math.sin(time * 0.6 + site.phase) * 0.18,
          time * 0.85 + site.phase,
          0,
        );
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        layer.crystalMesh.setMatrixAt(i, dummy.matrix);
      }
      layer.crystalMesh.instanceMatrix.needsUpdate = true;
    }

    breakableMaterial.emissiveIntensity = 0.58 + Math.sin(time * 2.2) * 0.14;

    if (selectMarker.visible) {
      selectMarker.userData.planeMaterial.opacity = 0.17 + Math.sin(time * 2.5) * 0.06;
    }
    if (hoverMarker.visible) {
      hoverMarker.userData.planeMaterial.opacity = 0.16 + Math.sin(time * 3.2) * 0.05;
    }
  }

  return {
    group,
    pickTargets: [slabMesh, plateMesh],
    worldX,
    worldZ,
    bounds: {
      minX: -offsetX - 0.5,
      maxX: meta.mapWidth - offsetX - 0.5,
      minZ: -offsetZ - 0.5,
      maxZ: meta.mapHeight - offsetZ - 0.5,
    },
    stats: {
      cells: cellCount,
      walls: walls.length,
      doors: doors.length,
      breakables: breakables.length,
      saves: saveCells.length,
      warps: warpCells.length,
    },
    getCellAt(instanceId) {
      if (instanceId === undefined || instanceId === null) return null;
      return cells[instanceId] || null;
    },
    showHover,
    hideHover,
    select,
    clearSelection,
    getSelected() {
      return selectedCell;
    },
    setAreaFilter,
    getAreaFilter,
    update,
  };
}
