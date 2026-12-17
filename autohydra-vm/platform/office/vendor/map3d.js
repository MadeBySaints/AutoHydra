/**
 * The map builder's 3D view.
 *
 * The map data still stores a piece id and a cell. This module turns each item
 * into its real GLB model, places it on the same 30°/30° grid as the 2D click
 * layer, and draws the result on the canvas behind that layer. The 2D canvas
 * stays transparent and draws only the cell highlight and the replace label.
 *
 * The camera is driven by the 2D builder's pan and zoom, so the click layer and
 * the 3D view can never disagree about which cell is under the pointer.
 */
import * as THREE from 'three';
import { GLTFLoader } from './loaders/GLTFLoader.js';
// Vendored from the matching three r180 examples; do not inline a partial copy.
import { clone as cloneSkeleton } from './utils/SkeletonUtils.js';

const canvas = document.getElementById('mb-canvas-3d');
if (canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 500);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 1.0));
  const sun = new THREE.DirectionalLight(0xffffff, 1.8);
  sun.position.set(6, 12, 8);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0x99bbff, 0.35);
  fill.position.set(-8, 6, -4);
  scene.add(fill);

  const group = new THREE.Group();
  scene.add(group);
  const loader = new GLTFLoader();
  const models = new Map();
  const pending = new Set();
  const activeMixers = new Set();
  let grid = null;
  let gridSize = 0;
  let ghost = null;
  let ghostKey = '';
  let lastSignature = '';
  let catalogueRef = null;
  let pieceById = new Map();
  let refreshFrame = 0;
  let animationFrame = 0;
  let lastAnimationTime = 0;

  const animatePlacedModels = (timestamp) => {
    animationFrame = 0;
    const delta = lastAnimationTime
      ? Math.min(Math.max(0, (timestamp - lastAnimationTime) / 1000), 0.1)
      : 0;
    lastAnimationTime = timestamp;
    const visible = canvas.offsetParent !== null;
    if (visible) for (const mixer of activeMixers) mixer.update(delta);
    if (activeMixers.size) {
      if (visible) renderer.render(scene, camera);
      animationFrame = requestAnimationFrame(animatePlacedModels);
    } else {
      lastAnimationTime = 0;
    }
  };

  const scheduleAnimations = () => {
    if (activeMixers.size && !animationFrame) {
      animationFrame = requestAnimationFrame(animatePlacedModels);
    } else if (!activeMixers.size && animationFrame) {
      cancelAnimationFrame(animationFrame);
      animationFrame = 0;
      lastAnimationTime = 0;
    }
  };

  const clearPlacedModels = () => {
    for (const mixer of activeMixers) {
      mixer.stopAllAction();
      mixer.uncacheRoot(mixer.getRoot());
    }
    activeMixers.clear();
    const skeletons = new Set();
    group.traverse((node) => {
      if (node.isSkinnedMesh && node.skeleton) skeletons.add(node.skeleton);
    });
    for (const skeleton of skeletons) skeleton.dispose();
    if (animationFrame) cancelAnimationFrame(animationFrame);
    animationFrame = 0;
    lastAnimationTime = 0;
    group.clear();
  };

  const scheduleRefresh = () => {
    if (refreshFrame) return;
    refreshFrame = requestAnimationFrame(() => {
      refreshFrame = 0;
      lastSignature = '';
      ghostKey = '';
      window.dispatchEvent(new Event('mb3d-update'));
    });
  };

  const layerId = (item, layers) => {
    if (typeof item?.layer === 'string' && layers.some((layer) => layer.id === item.layer)) return item.layer;
    if (Number.isInteger(item?.layer) && layers[item.layer]) return layers[item.layer].id;
    return layers[0]?.id || 'ground';
  };

  const ensureModel = (piece) => {
    if (!piece?.model || models.has(piece.id) || pending.has(piece.id)) return;
    pending.add(piece.id);
    loader.load(encodeURI(`/office/${piece.model}`), (gltf) => {
      const root = gltf.scene;
      const box = new THREE.Box3().setFromObject(root);
      models.set(piece.id, { root, box, animations: gltf.animations || [] });
      pending.delete(piece.id);
      // A loaded model changes what the next sync can place. Coalesce a burst of
      // loads into one repaint instead of rebuilding the scene for each model.
      scheduleRefresh();
    }, undefined, (error) => {
      pending.delete(piece.id);
      console.warn('3D model failed:', piece.model, error);
    });
  };

  // Packs name their clips differently; `piece.clips` maps the roles (idle,
  // walk, sit, interact) to them. A character with no match stands in idle
  // rather than in its bind pose.
  const clipFor = (piece, animations, name) => {
    const roles = piece.clips || {};
    for (const candidate of [name, roles[name], roles[name.split('-')[0]], roles.idle]) {
      const clip = candidate && animations.find((entry) => entry.name === candidate);
      if (clip) return clip;
    }
    return null;
  };

  const place = (piece, item, opacity = 1) => {
    const model = models.get(piece.id);
    if (!model) return null;
    const scale = (1 / (Number(piece.cellUnits) || 1)) * (Number(item.scale) || 1);
    // The grid is the support plane, so every piece rests on it by its bottom.
    // Floors can have real thickness in the GLB: top-aligning them put that
    // thickness below the grid and made the grid appear to run along their top.
    const y = -model.box.min.y * scale + (Number(item.height) || 0);
    const pivot = new THREE.Group();
    pivot.position.set(item.u, y, item.v);
    pivot.rotation.y = (Number(item.rot) || 0) * Math.PI / 2;
    // A skinned model needs its own skeleton. Object3D.clone shares the source
    // bones, which leaves a character invisible; SkeletonUtils rewires them.
    const obj = cloneSkeleton(model.root);
    const flip = item.flip ? -1 : 1;
    const offset = Array.isArray(piece.modelOffset) ? piece.modelOffset : [0, 0];
    // Manifest offsets are measured in map-cell units, while `scale` also
    // includes the GLB's model-unit conversion. Keep the offset in cells and
    // only apply the user's extra item scale; multiplying by `scale` shrinks
    // edge-mounted walls and doors back toward the cell centre.
    const itemScale = Number(item.scale) || 1;
    obj.position.x = (Number(offset[0]) || 0) * itemScale * flip;
    obj.position.z = (Number(offset[1]) || 0) * itemScale;
    // Keep each GLB's authored origin except for an explicit manifest offset:
    // edge-mounted or side-mounted models rely on that authored pivot.
    obj.scale.set(scale * flip, scale, scale);
    if (opacity < 1) {
      const faded = (material) => {
        const copy = material.clone();
        // A translucent silhouette is clearer than the atlas at low opacity, and
        // it avoids the atlas alpha that an opaque piece ignores.
        copy.map = null;
        copy.color = new THREE.Color('#9fe8ff');
        copy.transparent = true;
        copy.opacity = opacity;
        copy.depthWrite = false;
        copy.needsUpdate = true;
        return copy;
      };
      obj.traverse((node) => {
        if (!node.isMesh) return;
        // Keep a single material single: a one-item array does not draw on a
        // geometry without groups, which made every ghost invisible.
        node.material = Array.isArray(node.material)
          ? node.material.map(faded)
          : faded(node.material);
      });
    }
    pivot.add(obj);
    const animationName = typeof item.animation === 'string' ? item.animation.trim() : '';
    if (animationName || piece.clips) {
      const clip = clipFor(piece, model.animations, animationName);
      if (clip) {
        const mixer = new THREE.AnimationMixer(obj);
        mixer.clipAction(clip).play();
        // The ghost holds the first frame; only placed models keep playing.
        if (opacity < 1) mixer.update(0);
        else {
          activeMixers.add(mixer);
          scheduleAnimations();
        }
      }
    }
    return pivot;
  };

  const pieceFor = (state, id) => {
    if (state.catalogue !== catalogueRef) {
      catalogueRef = state.catalogue;
      pieceById = new Map((state.catalogue?.pieces || []).map((piece) => [piece.id, piece]));
    }
    return pieceById.get(id) || null;
  };

  // Model bases are resolved from measured GLB bounds in layer order. A snapped
  // item rests on the highest item in a lower layer at the same map cell.
  const resolvedBases = (state) => {
    const layers = state.layers || [];
    const order = new Map(layers.map((layer, index) => [layer.id, index]));
    const items = [...(state.items || [])].sort((a, b) =>
      (order.get(layerId(a, layers)) ?? 0) - (order.get(layerId(b, layers)) ?? 0));
    const bases = new Map();
    const tops = new Map();
    for (const item of items) {
      const cell = `${item.u}:${item.v}`;
      let base = Number(item.height) || 0;
      if (item.snap !== false) base += tops.get(cell) || 0;
      bases.set(item.id, base);
      const piece = pieceFor(state, item.asset);
      const model = piece && models.get(piece.id);
      if (!model) continue;
      const scale = (1 / (Number(piece.cellUnits) || 1)) * (Number(item.scale) || 1);
      tops.set(cell, Math.max(tops.get(cell) || 0, base + (model.box.max.y - model.box.min.y) * scale));
    }
    return bases;
  };

  const sync = (state) => {
    // `version` changes only when the map changes. Hover and pan repaint often
    // and must not reserialize a large item list; the 2D builder bumps version
    // on every place, move, rotate, scale, layer and size change. `mapKey`
    // separates two maps that both start at version 0.
    const animationIdentity = JSON.stringify((state.items || []).map((item) => [
      item.id,
      typeof item.animation === 'string' ? item.animation : '',
    ]));
    const signature = `${state.mapKey || ''}|${state.version}|${state.size}|${(state.hidden || []).join(',')}|${(state.layers || []).map((layer) => `${layer.id}:${layer.flat ? 1 : 0}`).join(',')}|${animationIdentity}`;
    if (signature === lastSignature) return;
    lastSignature = signature;
    clearPlacedModels();
    const visible = (state.items || []).filter((item) => !state.hidden.includes(layerId(item, state.layers)));
    for (const item of state.items || []) {
      const piece = pieceFor(state, item.asset);
      if (!piece) continue;
      ensureModel(piece);
    }
    const bases = resolvedBases(state);
    for (const item of visible) {
      const piece = pieceFor(state, item.asset);
      if (!piece) continue;
      const pivot = place(piece, item);
      if (pivot) {
        pivot.position.y += (bases.get(item.id) || 0) - (Number(item.height) || 0);
        group.add(pivot);
      }
    }
  };

  const disposeGhost = () => {
    if (!ghost) return;
    ghost.traverse((node) => {
      if (!node.isMesh) return;
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      for (const material of materials) material.dispose();
    });
    scene.remove(ghost);
    ghost = null;
  };

  const updateGhost = (state) => {
    const key = state.held && state.hover ? `${state.held.id}:${state.heldLayer}:${state.heldRot}:${state.version}:${state.hover.u}:${state.hover.v}` : '';
    if (key === ghostKey) return;
    ghostKey = key;
    disposeGhost();
    if (!state.held || !state.hover) return;
    ensureModel(state.held);
    let height = 0;
    const layers = state.layers || [];
    const heldLayer = layers.findIndex((layer) => layer.id === state.heldLayer);
    const bases = resolvedBases(state);
    for (const item of state.items || []) {
      const layer = layers.findIndex((row) => row.id === layerId(item, layers));
      if (item.u !== state.hover.u || item.v !== state.hover.v || layer >= heldLayer) continue;
      const piece = pieceFor(state, item.asset);
      const model = piece && models.get(piece.id);
      if (!model) continue;
      const scale = (1 / (Number(piece.cellUnits) || 1)) * (Number(item.scale) || 1);
      height = Math.max(height, (bases.get(item.id) || 0) + (model.box.max.y - model.box.min.y) * scale);
    }
    const pivot = place(state.held, { u: state.hover.u, v: state.hover.v, scale: 1, flip: false, rot: Number(state.heldRot) || 0, height, snap: false }, 0.45);
    if (pivot) {
      ghost = pivot;
      scene.add(ghost);
    }
  };

  const removeGrid = () => {
    if (!grid) return;
    scene.remove(grid);
    grid.geometry.dispose();
    grid.material.dispose();
    grid = null;
    gridSize = 0;
  };

  const updateGrid = (state) => {
    removeGrid();
    grid = new THREE.GridHelper(state.size, state.size, 0x2a3446, 0x1a2230);
    grid.position.set(state.size / 2 - 0.5, -0.002, state.size / 2 - 0.5);
    scene.add(grid);
    gridSize = state.size;
  };

  const updateCamera = (state) => {
    const scale = Number(state.scale) || 46.85;
    const halfW = state.width / (2 * scale * state.zoom);
    const halfH = state.height / (2 * scale * state.zoom);
    camera.left = -halfW;
    camera.right = halfW;
    camera.top = halfH;
    camera.bottom = -halfH;
    camera.near = 0.1;
    camera.far = 500;
    const target = new THREE.Vector3(state.target.u, 0, state.target.v);
    const direction = new THREE.Vector3(
      Math.sin(Math.PI / 6) * Math.cos(Math.PI / 6),
      Math.sin(Math.PI / 6),
      Math.cos(Math.PI / 6) * Math.cos(Math.PI / 6),
    ).normalize();
    camera.position.copy(target).addScaledVector(direction, 100);
    camera.lookAt(target);
    camera.updateProjectionMatrix();
  };

  const render = (state) => {
    if (!state || !state.width || !state.height) return;
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(state.width, state.height, false);
    updateCamera(state);
    if (state.grid === false) removeGrid();
    else if (state.size !== gridSize) updateGrid(state);
    sync(state);
    updateGhost(state);
    renderer.render(scene, camera);
  };

  // One piece at a given turn, from the builder's own camera angle, for the
  // autotile dialog. `mask` (N1 E2 S4 W8) tints the neighboring cells it joins.
  let studio = null;
  const previews = new Map();
  const piecePreview = (piece, rot, mask = 0) => {
    if (!piece?.model) return null;
    // pieceEdges must know this piece even when the map has nothing placed yet.
    if (!pieceById.has(piece.id)) pieceById.set(piece.id, piece);
    if (!models.has(piece.id)) { ensureModel(piece); return null; }
    const key = `${piece.id}|${rot}|${mask}`;
    if (previews.has(key)) return previews.get(key);
    if (!studio) {
      const view = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      view.setSize(352, 312, false);
      view.outputColorSpace = THREE.SRGBColorSpace;
      view.toneMapping = THREE.ACESFilmicToneMapping;
      studio = { view };
    }
    const stage = new THREE.Scene();
    stage.add(new THREE.HemisphereLight(0xffffff, 0x334455, 1.0), sun.clone(), fill.clone());
    const floor = new THREE.GridHelper(3, 3, 0x4a5b76, 0x34425a);
    stage.add(floor);
    const tile = new THREE.PlaneGeometry(0.94, 0.94).rotateX(-Math.PI / 2);
    const tint = new THREE.MeshBasicMaterial({ color: 0x3fb8d6, transparent: true, opacity: 0.55, depthWrite: false });
    [[0, -1], [1, 0], [0, 1], [-1, 0]].forEach(([x, z], side) => {
      if (!(mask & (1 << side))) return;
      const cell = new THREE.Mesh(tile, tint);
      cell.position.set(x, 0.001, z);
      stage.add(cell);
    });
    const pivot = place(piece, { u: 0, v: 0, rot, scale: 1 });
    stage.add(pivot);
    const bounds = new THREE.Box3().setFromObject(pivot);
    const top = Math.max(0, bounds.max.y);
    const half = Math.max(1.75, top * 0.62 + 0.9);
    const eye = new THREE.OrthographicCamera(-half, half, half * 312 / 352, -half * 312 / 352, 0.1, 500);
    const target = new THREE.Vector3(0, top * 0.4, 0);
    eye.position.copy(target).add(new THREE.Vector3(Math.sin(Math.PI / 6) * Math.cos(Math.PI / 6), Math.sin(Math.PI / 6), Math.cos(Math.PI / 6) ** 2).normalize().multiplyScalar(100));
    eye.lookAt(target);
    studio.view.render(stage, eye);
    const url = studio.view.domElement.toDataURL();
    floor.geometry.dispose(); floor.material.dispose(); tile.dispose(); tint.dispose();
    previews.set(key, url);
    return url;
  };

  // `stats` is a small read-only probe for the browser check: it proves that a
  // placed item became a model in the scene, not just an entry in the map file.
  window.mb3d = {
    ready: true,
    render,
    piecePreview,
    pieceHeight: (asset, itemScale = 1) => {
      const piece = pieceById.get(asset);
      const model = piece && models.get(piece.id);
      if (!model) return 0;
      const scale = (1 / (Number(piece.cellUnits) || 1)) * (Number(itemScale) || 1);
      return Math.max(0, (model.box.max.y - model.box.min.y) * scale);
    },
    // Which cell edges a model reaches, as N1 E2 S4 W8. Autotiling uses it to
    // tell which way a corner or end piece faces before any rotation.
    pieceEdges: (asset) => {
      const piece = pieceById.get(asset);
      const model = piece && models.get(piece.id);
      if (!model) return null;
      const unit = 1 / (Number(piece.cellUnits) || 1);
      const { min, max } = model.box;
      const edge = 0.44;
      return (min.z * unit <= -edge ? 1 : 0) | (max.x * unit >= edge ? 2 : 0)
        | (max.z * unit >= edge ? 4 : 0) | (min.x * unit <= -edge ? 8 : 0);
    },
    stats: () => ({ models: models.size, placed: group.children.length, ghost: Boolean(ghost) }),
  };
  window.dispatchEvent(new Event('mb3d-ready'));
}
