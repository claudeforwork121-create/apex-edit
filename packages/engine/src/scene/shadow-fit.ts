/**
 * Fit directional (sun) shadows to what the camera sees.
 *
 * three.js leaves a directional light's shadow camera at a fixed 10 m box, so on a 400 m map
 * almost nothing gets a shadow. Before each render we fit the shadow camera to the part of the
 * view frustum within `maxDistance`, clipped to the scene's shadow-casting/receiving geometry,
 * extend it back towards the sun so off-screen casters still cast, and snap it to whole shadow-map
 * texels so shadows don't shimmer as the camera moves.
 */
import * as THREE from "three";

const _box = new THREE.Box3();
const _v = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _tgt = new THREE.Vector3();
const _view = new THREE.Matrix4();
const _orient = new THREE.Object3D();

/** World bounds of visible meshes that cast or receive shadows (helpers and huge infinite planes excluded). */
function shadowBounds(scene: THREE.Scene): THREE.Box3 {
  const out = new THREE.Box3();
  scene.traverseVisible((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !(m.castShadow || m.receiveShadow) || m.userData.noShadowFit) return;
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    _box.copy(m.geometry.boundingBox!).applyMatrix4(m.matrixWorld);
    if (_box.isEmpty() || _box.getSize(_v).length() > 1e5) return;
    out.union(_box);
  });
  return out;
}

/** Frustum corners of `cam` between `near` and `far` (world space). */
function frustumCorners(cam: THREE.Camera, near: number, far: number): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  if ((cam as THREE.PerspectiveCamera).isPerspectiveCamera) {
    const p = cam as THREE.PerspectiveCamera;
    const t = Math.tan((p.fov * Math.PI) / 360) / p.zoom;
    for (const d of [near, far]) for (const sx of [-1, 1]) for (const sy of [-1, 1])
      pts.push(new THREE.Vector3(sx * t * p.aspect * d, sy * t * d, -d).applyMatrix4(cam.matrixWorld));
  } else {
    const o = cam as THREE.OrthographicCamera;
    for (const d of [near, far]) for (const x of [o.left, o.right]) for (const y of [o.bottom, o.top])
      pts.push(new THREE.Vector3(x / o.zoom, y / o.zoom, -d).applyMatrix4(cam.matrixWorld));
  }
  return pts;
}

export interface ShadowFitOptions { maxDistance?: number }

/** Fit every shadow-casting directional light in `scene` to `cam`'s view. Call after matrices are updated. */
export function fitShadowsToView(scene: THREE.Scene, cam: THREE.Camera, opts: ShadowFitOptions = {}): void {
  const lights: THREE.DirectionalLight[] = [];
  scene.traverseVisible((o) => { const l = o as THREE.DirectionalLight; if (l.isDirectionalLight && l.castShadow) lights.push(l); });
  if (!lights.length) return;
  cam.updateMatrixWorld();
  const bounds = shadowBounds(scene);
  if (bounds.isEmpty()) return;
  const persp = cam as THREE.PerspectiveCamera;
  const near = Math.max(0.01, persp.near ?? 0.1);
  // Shadows reach this far from the camera, but never past the scene.
  const toScene = bounds.distanceToPoint(_v.setFromMatrixPosition(cam.matrixWorld));
  const sceneSpan = bounds.getSize(_v).length();
  const far = Math.min(persp.far ?? 1000, opts.maxDistance ?? Math.max(60, toScene + Math.min(sceneSpan, 250)));
  const corners = frustumCorners(cam, near, far);
  const bCorners = [0, 1].flatMap((i) => [0, 1].flatMap((j) => [0, 1].map((k) => new THREE.Vector3(i ? bounds.max.x : bounds.min.x, j ? bounds.max.y : bounds.min.y, k ? bounds.max.z : bounds.min.z))));

  for (const light of lights) {
    const sh = light.shadow, sc = sh.camera as THREE.OrthographicCamera;
    // The same orientation three gives the shadow camera: at the light, looking at its target.
    light.updateMatrixWorld();
    light.target.updateMatrixWorld();
    _pos.setFromMatrixPosition(light.matrixWorld);
    _tgt.setFromMatrixPosition(light.target.matrixWorld);
    _orient.position.copy(_pos);
    _orient.up.copy(sc.up);
    (_orient as unknown as { isCamera: boolean }).isCamera = true; // look down -Z like a camera
    _orient.lookAt(_tgt);
    _orient.updateMatrixWorld(true);
    _view.copy(_orient.matrixWorld).invert();

    const view = new THREE.Box3(), scn = new THREE.Box3();
    for (const p of corners) view.expandByPoint(_v.copy(p).applyMatrix4(_view));
    for (const p of bCorners) scn.expandByPoint(_v.copy(p).applyMatrix4(_view));
    // Sideways: the view slice, but no wider than the scene.
    const minX = Math.max(view.min.x, scn.min.x), maxX = Math.min(view.max.x, scn.max.x);
    const minY = Math.max(view.min.y, scn.min.y), maxY = Math.min(view.max.y, scn.max.y);
    if (!(maxX > minX && maxY > minY)) continue;
    // Snap to texels (size rounded up to a power-of-two step so the snap grid is stable).
    let size = Math.max(maxX - minX, maxY - minY) * 1.04;
    size = 2 ** Math.ceil(Math.log2(size * 8)) / 8;
    const res = size > 80 ? 4096 : 2048;
    if (sh.mapSize.x !== res) { sh.mapSize.set(res, res); sh.map?.dispose(); sh.map = null as unknown as THREE.WebGLRenderTarget; }
    const texel = size / res;
    const cx = Math.round((minX + maxX) / 2 / texel) * texel, cy = Math.round((minY + maxY) / 2 / texel) * texel;
    sc.left = cx - size / 2; sc.right = cx + size / 2;
    sc.bottom = cy - size / 2; sc.top = cy + size / 2;
    // Depth: everything in the scene between the sun and the far side of the view (camera looks down -Z).
    sc.near = -scn.max.z - 1;
    sc.far = -Math.min(scn.min.z, view.min.z) + 1;
    sc.updateProjectionMatrix();
    // Bias in world units grows with texel size; normal bias stops acne on large flat floors.
    sh.bias = -0.0002;
    sh.normalBias = Math.min(0.2, texel * 1.5);
  }
}
