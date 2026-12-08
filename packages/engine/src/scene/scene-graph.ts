/**
 * Scene3D (project data) → live Three.js scene, re-evaluated at any scene
 * time: transforms, visibility, parenting, cameras (35 mm focal length, DOF
 * focus data, look-at), lights, materials overrides, embedded animation with
 * per-bone pose overrides, CAD explode, environment and render settings.
 */
import * as THREE from "three";
import { ScreenMedia, applyScreen } from "./screens";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { prepareCoverings } from "./coverings";
import {
  composePose, evaluate, flicksToSeconds, invertPose, solveAssembly, type CameraObject, type Flicks, type Id, type LightObject, type MediaAsset, type ModelObject,
  type ObjectWorldPose, type Scene3D, type SceneObject, type Transform3D,
} from "@apex/contract";
import type { LoadedModel } from "./model-loader";
import type { PhysicsApplier } from "./physics/bake";
import type { DofInfo } from "./dof";

const DEG = Math.PI / 180;

export interface ModelSource {
  /** Loaded model for a media id, or null while loading / failed. */
  get(mediaId: Id): LoadedModel | null;
  /** Start loading (no-op when loaded or loading). */
  request(asset: MediaAsset): Promise<LoadedModel | null>;
  asset(mediaId: Id): MediaAsset | undefined;
}

interface Live {
  coverKey?: string;
  coverings?: import("./coverings").CoveringReport;
  id: Id;
  data: SceneObject;
  node: THREE.Object3D; // container carrying the object's transform
  model?: THREE.Object3D;
  modelMediaId?: Id;
  mixer?: THREE.AnimationMixer;
  action?: THREE.AnimationAction;
  actionClip?: string;
  camera?: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  light?: THREE.Light;
  materials?: Map<THREE.Material, THREE.Material>; // original → working copy
  explodeBase?: Map<THREE.Object3D, THREE.Vector3>;
  restPose?: Map<THREE.Object3D, { p: THREE.Vector3; q: THREE.Quaternion; s: THREE.Vector3 }>;
  /** Map geometry: node matrices frozen, no per-frame pose work. Shadow flags last applied. */
  frozen?: boolean;
  /** Parts of a map posed last frame (reset when their pose goes away). */
  mapPosed?: Set<string>;
  shadowFlags?: string;
  /** CAD assembly: model node per instance node name (found once per loaded model). */
  asmNodes?: Map<string, THREE.Object3D | null>;
}

/** Vertical FOV (degrees) of a full-frame (36x24 mm) camera at this focal length. */
export const fovFromFocal = (mm: number): number => (2 * Math.atan(24 / (2 * Math.max(1, mm)))) / DEG;
export const focalFromFov = (deg: number): number => 24 / (2 * Math.tan((deg * DEG) / 2));

export class SceneGraph {
  readonly scene = new THREE.Scene();
  private live = new Map<Id, Live>();
  private ambient = new THREE.AmbientLight(0xffffff, 0);
  private ground: THREE.Mesh;
  private readonly groundShadow = new THREE.ShadowMaterial({ opacity: 0.35 });
  private readonly groundSolid = new THREE.MeshStandardMaterial({ color: 0x777777, roughness: 0.9 });
  private data: Scene3D | null = null;
  /** Fallback camera when the scene has none. */
  readonly autoCamera = new THREE.PerspectiveCamera(40, 16 / 9, 0.01, 10000);
  /** Models still loading for the current scene. */
  pending = 0;

  constructor(private readonly models: ModelSource, private readonly onModelLoaded: () => void, private readonly physics: PhysicsApplier | null = null) {
    this.scene.add(this.ambient);
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.35 }));
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.ground.visible = false;
    this.ground.userData.apexHelper = true;
    this.scene.add(this.ground);
  }

  get source(): Scene3D | null { return this.data; }

  objectNode(id: Id): THREE.Object3D | null { return this.live.get(id)?.node ?? null; }
  modelRootOf(id: Id): THREE.Object3D | null { return this.live.get(id)?.model ?? null; }
  objectIdOf(o: THREE.Object3D | null): Id | null {
    for (let n = o; n; n = n.parent) if (typeof n.userData.apexId === "string") return n.userData.apexId;
    return null;
  }
  cameraOf(id: Id | undefined): THREE.Camera | null {
    return id ? this.live.get(id)?.camera ?? null : null;
  }
  lights(): THREE.Light[] { return [...this.live.values()].flatMap((l) => (l.light ? [l.light] : [])); }
  cameras(): { id: Id; camera: THREE.Camera }[] { return [...this.live.values()].flatMap((l) => (l.camera ? [{ id: l.id, camera: l.camera }] : [])); }

  /** Reconcile with new scene data (cheap when unchanged). */
  sync(scene: Scene3D): void {
    if (scene === this.data) return;
    this.data = scene;
    const seen = new Set<Id>();
    for (const o of scene.objects) {
      seen.add(o.id);
      let l = this.live.get(o.id);
      if (l && l.data.kind !== o.kind) { this.remove(l); l = undefined; }
      if (!l) l = this.create(o);
      l.data = o;
    }
    for (const l of [...this.live.values()]) if (!seen.has(l.id)) this.remove(l);
    // Parenting. Bone attachments stay at the root; update() drives their world matrix.
    for (const l of this.live.values()) {
      const boneAttached = !!(l.data.parentBone && l.data.parentId);
      const parent = !boneAttached && l.data.parentId ? this.live.get(l.data.parentId)?.node : undefined;
      const want = parent ?? this.scene;
      if (l.node.parent !== want) want.add(l.node);
      l.node.matrixAutoUpdate = !boneAttached;
    }
  }

  private create(o: SceneObject): Live {
    const node = new THREE.Group();
    node.name = o.name;
    node.userData.apexId = o.id;
    const l: Live = { id: o.id, data: o, node };
    if (o.kind === "camera") {
      l.camera = o.projection === "orthographic" ? new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 1000) : new THREE.PerspectiveCamera(40, 16 / 9, 0.01, 1000);
      node.add(l.camera);
    } else if (o.kind === "light") {
      l.light = makeLight(o);
      node.add(l.light);
      if ((l.light as THREE.DirectionalLight).target) node.add((l.light as THREE.DirectionalLight).target);
    }
    this.live.set(o.id, l);
    this.scene.add(node);
    return l;
  }

  private remove(l: Live): void {
    l.node.removeFromParent();
    l.mixer?.stopAllAction();
    for (const m of l.materials?.values() ?? []) m.dispose();
    this.live.delete(l.id);
  }

  /** Evaluate everything at scene time t. */
  update(t: Flicks): void {
    const s = this.data;
    if (!s) return;
    this.pending = 0;
    for (const l of this.live.values()) {
      const o = l.data;
      applyTransform(l.node, o.transform, t);
      l.node.visible = !!evaluate(o.visible, t);
      if (o.kind === "model") this.updateModel(l, o, t);
      else if (o.kind === "camera") this.updateCamera(l, o, t);
      else if (o.kind === "light") {
        updateLight(l.light!, o, t);
        const sh = (l.light as THREE.DirectionalLight).shadow;
        if (sh) { sh.radius = s.render.shadows === "soft" ? 6 : 1; sh.blurSamples = s.render.shadows === "soft" ? 16 : 8; }
      }
    }
    // Look-at needs world matrices of targets.
    this.scene.updateMatrixWorld(true);
    // Baked physics (ragdolls, rigid bodies) overrides the animation from its start time.
    if (this.physics?.apply(s, t, (id) => { const l = this.live.get(id); return l ? { node: l.node, model: l.model ?? null } : null; })) this.scene.updateMatrixWorld(true);
    if (this.attachToBones()) this.scene.updateMatrixWorld(true);
    for (const l of this.live.values()) {
      if (l.data.kind !== "camera" || !l.data.lookAtId || !l.camera) continue;
      const p = this.aimPoint(l.data.lookAtId);
      if (p) l.camera.lookAt(p);
    }
    // Autofocus: keep the focus plane on the focus target.
    for (const l of this.live.values()) {
      const o = l.data;
      const dof = l.camera?.userData.dof as DofInfo | null | undefined;
      if (o.kind !== "camera" || !dof || !o.depthOfField.focusTargetId || !l.camera) continue;
      const p = this.aimPoint(o.depthOfField.focusTargetId, true);
      if (!p) continue;
      l.camera.updateMatrixWorld(true);
      const depth = -p.applyMatrix4(l.camera.matrixWorldInverse).z;
      if (depth > 0) dof.focus = depth;
    }
    // Environment.
    const env = s.environment;
    const bg = env.background;
    this.scene.background = bg.type === "color" ? new THREE.Color().setRGB(bg.color[0], bg.color[1], bg.color[2], THREE.LinearSRGBColorSpace) : null;
    const amb = evaluate(env.ambient, t);
    this.ambient.color.setRGB(amb[0], amb[1], amb[2], THREE.LinearSRGBColorSpace);
    this.ambient.intensity = amb[3] ?? 1;
    if (!env.fog) this.scene.fog = null;
    else if (!(this.scene.fog instanceof THREE.Fog)) this.scene.fog = new THREE.Fog(0, 1, 2);
    if (env.fog && this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.setRGB(env.fog.color[0], env.fog.color[1], env.fog.color[2], THREE.LinearSRGBColorSpace);
      this.scene.fog.near = env.fog.near; this.scene.fog.far = env.fog.far;
    }
    const gp = env.groundPlane;
    this.ground.visible = gp.enabled;
    this.ground.position.y = gp.height;
    const ext = this.extent() * 20 || 100;
    this.ground.scale.set(ext, ext, 1);
    this.ground.material = gp.shadowOnly ? this.groundShadow : this.groundSolid;
    this.ground.receiveShadow = s.render.shadows !== "off";
  }

  /**
   * Objects attached to a bone follow it rigidly: world = bone (position +
   * rotation, scale ignored) * own transform. Parents are resolved first so
   * chains (camera on a rifle held by a character) work.
   */
  private attachToBones(): boolean {
    let any = false;
    const done = new Set<Id>();
    const visit = (l: Live, depth: number): void => {
      if (done.has(l.id) || depth > 16) return;
      done.add(l.id);
      const o = l.data;
      if (!o.parentBone || !o.parentId) return;
      const parent = this.live.get(o.parentId);
      if (!parent) return;
      visit(parent, depth + 1);
      parent.node.updateMatrixWorld(true);
      const root = parent.model ?? parent.node;
      const bone = root.getObjectByName(o.parentBone) ?? findBone(root, o.parentBone);
      const src = bone ?? parent.node;
      const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scl = new THREE.Vector3();
      src.matrixWorld.decompose(pos, quat, scl);
      if (o.groundTrack) {
        // Ground-plane movement only: height and heading from the parent object.
        const np = new THREE.Vector3(), nq = new THREE.Quaternion(), ns = new THREE.Vector3();
        parent.node.matrixWorld.decompose(np, nq, ns);
        pos.y = np.y;
        quat.copy(nq);
      } else if (o.keepLevel) {
        const e = new THREE.Euler().setFromQuaternion(quat, "YXZ");
        quat.setFromEuler(new THREE.Euler(e.x, e.y, 0, "YXZ"));
      }
      l.node.updateMatrix(); // own transform = offset from the bone
      l.node.matrix.premultiply(new THREE.Matrix4().compose(pos, quat, new THREE.Vector3(1, 1, 1)));
      l.node.matrixWorldNeedsUpdate = true;
      any = true;
    };
    for (const l of this.live.values()) visit(l, 0);
    return any;
  }

  /**
   * World point a camera aims or focuses at. Models use the centre of their
   * current (posed) bounds, so a running character stays framed and sharp
   * even when the motion lives in its hip bone; other objects use their origin.
   */
  private aimPoint(id: Id, forFocus = false): THREE.Vector3 | null {
    const l = this.live.get(id);
    if (!l) return null;
    if (l.model && l.node.visible) {
      const box = boundsOf(l.model);
      if (!box.isEmpty()) {
        const c = box.getCenter(new THREE.Vector3());
        // Focus on the upper body (the face, for characters) rather than the belly.
        if (forFocus) c.y = box.min.y + (box.max.y - box.min.y) * 0.8;
        return c;
      }
    }
    return l.node.getWorldPosition(new THREE.Vector3());
  }

  /** World pose of an object or one of its bones/parts (see SceneViewport.getWorldPose). */
  worldPose(id: Id, bone?: string): ObjectWorldPose | null {
    const l = this.live.get(id);
    if (!l) return null;
    let src: THREE.Object3D = l.node;
    if (bone) {
      const root = l.model;
      const b = root ? root.getObjectByName(bone) ?? findBone(root, bone) : undefined;
      if (!b) return null;
      src = b;
    }
    src.updateWorldMatrix(true, false);
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    src.matrixWorld.decompose(p, q, sc);
    const out: ObjectWorldPose = { position: [p.x, p.y, p.z], quaternion: [q.x, q.y, q.z, q.w], scale: [sc.x, sc.y, sc.z] };
    if (l.model) {
      const box = boundsOf(l.model);
      if (!box.isEmpty()) out.bounds = { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] };
    }
    return out;
  }

  /** A named bone/part node of a model object (posing gizmo, joint markers). */
  boneNode(id: Id, name: string): THREE.Object3D | null {
    const m = this.live.get(id)?.model;
    return m ? m.getObjectByName(name) ?? null : null;
  }

  /** Bone names this object's model exposes (for the attach picker). */
  boneNames(id: Id): string[] {
    const m = this.live.get(id)?.model;
    if (!m) return [];
    const out: string[] = [];
    m.traverse((c) => { if (c.name && c !== m) out.push(c.name); });
    return out;
  }

  private updateModel(l: Live, o: ModelObject, t: Flicks): void {
    const asset = this.models.asset(o.mediaId);
    const coverKey = JSON.stringify(o.coverings ?? {}) + JSON.stringify(o.deletedBones ?? []);
    if (l.modelMediaId !== o.mediaId || (l.model && l.coverKey !== coverKey)) {
      l.model?.removeFromParent();
      delete l.model; delete l.mixer; delete l.action; delete l.actionClip; delete l.materials; delete l.explodeBase; delete l.restPose; delete l.frozen; delete l.mapPosed; delete l.shadowFlags; delete l.asmNodes;
      l.modelMediaId = o.mediaId;
    }
    if (!l.model) {
      const m = this.models.get(o.mediaId);
      if (!m) {
        if (asset) { this.pending++; void this.models.request(asset).then((r) => { if (r) this.onModelLoaded(); }); }
        return;
      }
      const inst = cloneSkinned(m.root);
      dropBrokenHelpers(inst);
      // Helmets stay rigid; balaclavas and masks take the face's blend shapes.
      if (!o.isMap) { l.coverings = prepareCoverings(inst, o.coverings); l.coverKey = coverKey; }
      if (o.deletedBones?.length) removeBones(inst, o.deletedBones);
      inst.traverse((c) => {
        const mesh = c as THREE.Mesh;
        if (mesh.isMesh) { mesh.castShadow = true; mesh.receiveShadow = true; }
      });
      l.model = inst;
      l.node.add(inst);
      if (m.animations.length) l.mixer = new THREE.AnimationMixer(inst);
      l.restPose = new Map();
      inst.traverse((c) => l.restPose!.set(c, { p: c.position.clone(), q: c.quaternion.clone(), s: c.scale.clone() }));
    }
    const model = l.model;
    const flags = `${o.castShadow}/${o.receiveShadow}`;
    if (l.shadowFlags !== flags) {
      model.traverse((c) => { const mesh = c as THREE.Mesh; if (mesh.isMesh) { mesh.castShadow = o.castShadow; mesh.receiveShadow = o.receiveShadow; } });
      l.shadowFlags = flags;
    }
    // Map geometry is static: freeze its node matrices once and skip the pose work below, so a
    // map with thousands of nodes costs nothing per frame.
    if (o.isMap) {
      if (!l.frozen) {
        model.updateMatrixWorld(true);
        model.traverse((c) => { if (c !== model) { c.updateMatrix(); c.matrixAutoUpdate = false; } });
        l.frozen = true;
      }
      // Posed parts (a door swinging open) move on top of the frozen map: reset each part touched
      // last frame, apply this frame's pose, and update only that part's matrices.
      const posed = new Set(Object.keys(o.poses));
      for (const name of new Set([...(l.mapPosed ?? []), ...posed])) {
        const target = model.getObjectByName(name);
        const rest = target && l.restPose?.get(target);
        if (!target || !rest) continue;
        target.position.copy(rest.p); target.quaternion.copy(rest.q); target.scale.copy(rest.s);
        const tr = o.poses[name];
        if (tr) {
          const p = evaluate(tr.position, t), r = evaluate(tr.rotation, t), sc = evaluate(tr.scale, t);
          target.position.add(new THREE.Vector3(p[0], p[1], p[2]));
          target.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(r[0] * DEG, r[1] * DEG, r[2] * DEG, "XYZ")));
          target.scale.multiply(new THREE.Vector3(sc[0], sc[1], sc[2]));
        }
        target.updateMatrix();
        target.updateMatrixWorld(true);
      }
      l.mapPosed = posed;
      this.applyMaterialOverrides(l, o, model, t);
      this.applyScreenContent(o, model, t);
      return;
    }
    if (l.frozen) {
      model.traverse((c) => { c.matrixAutoUpdate = true; });
      l.frozen = false;
    }
    // Reset to rest pose so pose overrides and explode don't accumulate.
    for (const [c, r] of l.restPose ?? []) { c.position.copy(r.p); c.quaternion.copy(r.q); c.scale.copy(r.s); }
    // Embedded animation.
    const loaded = this.models.get(o.mediaId);
    if (l.mixer && o.animation && loaded) {
      const clip = loaded.animations.find((a) => a.name === o.animation!.clipName) ?? loaded.animations[0];
      if (clip && l.actionClip !== clip.name) {
        l.mixer.stopAllAction();
        l.action = l.mixer.clipAction(clip);
        l.action.play();
        l.actionClip = clip.name;
      }
      if (l.action && clip) {
        const speed = evaluate(o.animation.speed, t);
        let at = flicksToSeconds(t - o.animation.offset) * speed;
        if (o.animation.loop && clip.duration > 0) at = ((at % clip.duration) + clip.duration) % clip.duration;
        else at = Math.max(0, Math.min(clip.duration, at));
        // Hold the last frame instead of snapping back to the rest pose at the end.
        l.action.setLoop(o.animation.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
        l.action.clampWhenFinished = true;
        l.action.enabled = true;
        l.action.paused = false;
        l.action.setEffectiveWeight(Math.max(0, Math.min(1, evaluate(o.animation.weight, t))));
        // The bones were just reset to the rest pose; make the mixer write every bone even when the
        // value equals its previous update (same time twice, a held last frame).
        forceMixerWrite(l.mixer);
        l.mixer.setTime(o.animation.loop ? at : Math.min(at, clip.duration - 1e-4));
      }
    } else if (l.mixer && !o.animation) {
      l.mixer.stopAllAction();
      delete l.action; delete l.actionClip;
    }
    // CAD assembly: move each part where the mates put it at this time (pose overrides add on top).
    if (o.assembly) this.applyAssembly(l, o.assembly, model, t);
    // Pose overrides (bones or parts by name), applied on top of the animation.
    for (const [name, tr] of Object.entries(o.poses)) {
      const target = model.getObjectByName(name);
      if (!target) continue;
      const p = evaluate(tr.position, t), r = evaluate(tr.rotation, t), sc = evaluate(tr.scale, t);
      target.position.add(new THREE.Vector3(p[0], p[1], p[2]));
      target.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(r[0] * DEG, r[1] * DEG, r[2] * DEG, "XYZ")));
      target.scale.multiply(new THREE.Vector3(sc[0], sc[1], sc[2]));
    }
    // Blend shapes (face expressions, visemes, lip-sync).
    model.traverse((c) => {
      const mesh = c as THREE.Mesh;
      const dict = mesh.morphTargetDictionary, inf = mesh.morphTargetInfluences;
      if (!dict || !inf) return;
      inf.fill(0);
      if (!o.morphs || mesh.userData.apexRigid) return;
      for (const [name, a] of Object.entries(o.morphs)) {
        const i = dict[name];
        if (i !== undefined) inf[i] = Math.max(-1, Math.min(2, evaluate(a, t)));
      }
    });
    // CAD explode: push parts away from the assembly centre.
    const explode = o.explode ? evaluate(o.explode, t) : 0;
    if (explode > 0) {
      if (!l.explodeBase) {
        l.explodeBase = new Map();
        const centre = new THREE.Box3().setFromObject(model).getCenter(new THREE.Vector3());
        model.traverse((c) => {
          if (!(c as THREE.Mesh).isMesh) return;
          const cc = new THREE.Box3().setFromObject(c).getCenter(new THREE.Vector3());
          l.explodeBase!.set(c, cc.sub(centre));
        });
      }
      for (const [c, dir] of l.explodeBase) c.position.addScaledVector(dir, explode);
    }
    this.applyMaterialOverrides(l, o, model, t);
    this.applyScreenContent(o, model, t);
  }

  /**
   * Each instance node was baked into the file at `rest`; its parent is the model root (file
   * space), so moving it to the solved placement is a premultiply by solved · rest⁻¹.
   */
  private applyAssembly(l: Live, a: NonNullable<ModelObject["assembly"]>, model: THREE.Object3D, t: Flicks): void {
    const sol = solveAssembly(a, t);
    l.asmNodes ??= new Map();
    const q = new THREE.Quaternion(), p = new THREE.Vector3();
    for (const inst of a.instances) {
      const name = a.nodes[inst.id], rest = a.rest[inst.id], at = sol.poses[inst.id];
      if (!name || !rest || !at) continue;
      let node = l.asmNodes.get(name);
      if (node === undefined) {
        node = null;
        // Children first, so an instance that shares the root's name still finds its own node.
        for (const c of model.children) { const hit = c.name === name ? c : c.getObjectByName(name); if (hit) { node = hit; break; } }
        l.asmNodes.set(name, node);
      }
      if (!node) continue;
      const d = composePose(at, invertPose(rest));
      q.set(d.q[0], d.q[1], d.q[2], d.q[3]); p.set(d.p[0], d.p[1], d.p[2]);
      node.position.applyQuaternion(q).add(p);
      node.quaternion.premultiply(q);
      node.visible = !inst.hidden;
    }
  }

  /** Pictures and clips on screen faces (TVs, monitors, phones…). */
  readonly screens = new ScreenMedia(() => this.onModelLoaded());
  private applyScreenContent(o: ModelObject, model: THREE.Object3D, t: Flicks): void {
    const sc = o.screen;
    if (!sc?.mediaId && !model.userData.apexHasScreen) return;
    const asset = sc?.mediaId ? this.models.asset(sc.mediaId) : undefined;
    const media = asset ? this.screens.get(asset) : null;
    if (media && sc) this.screens.sync(media, sc, t);
    model.userData.apexHasScreen = applyScreen(model, sc, media) > 0;
  }

  private applyMaterialOverrides(l: Live, o: ModelObject, model: THREE.Object3D, t: Flicks): void {
    if (o.materials.length) {
      l.materials ??= new Map();
      model.traverse((c) => {
        const mesh = c as THREE.Mesh;
        if (!mesh.isMesh || mesh.userData.apexPaintOverlay) return; // the property brush's heat map is showing
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        const next = mats.map((m) => {
          const orig = (m.userData.apexOriginal as THREE.Material | undefined) ?? m;
          const ov = o.materials.find((x) => x.target === "*" || x.target === orig.name);
          if (!ov) return orig;
          let w = l.materials!.get(orig);
          if (!w) { w = orig.clone(); w.userData.apexOriginal = orig; l.materials!.set(orig, w); }
          const sm = w as THREE.MeshStandardMaterial;
          if (ov.baseColor && sm.color) { const c4 = evaluate(ov.baseColor, t); sm.color.setRGB(c4[0], c4[1], c4[2], THREE.LinearSRGBColorSpace); }
          if (ov.metalness && "metalness" in sm) sm.metalness = evaluate(ov.metalness, t);
          if (ov.roughness && "roughness" in sm) sm.roughness = evaluate(ov.roughness, t);
          if (ov.emissive && sm.emissive) { const e = evaluate(ov.emissive, t); sm.emissive.setRGB(e[0], e[1], e[2], THREE.LinearSRGBColorSpace); }
          if (ov.emissiveIntensity && "emissiveIntensity" in sm) sm.emissiveIntensity = evaluate(ov.emissiveIntensity, t);
          if (ov.opacity) { const op = evaluate(ov.opacity, t); sm.opacity = op; sm.transparent = op < 1; }
          if (ov.wireframe !== undefined && "wireframe" in sm) sm.wireframe = ov.wireframe;
          return w;
        });
        mesh.material = Array.isArray(mesh.material) ? next : next[0]!;
      });
    }
  }

  private updateCamera(l: Live, o: CameraObject, t: Flicks): void {
    const cam = l.camera!;
    if ((o.projection === "orthographic") !== (cam as THREE.OrthographicCamera).isOrthographicCamera) {
      cam.removeFromParent();
      l.camera = o.projection === "orthographic" ? new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 1000) : new THREE.PerspectiveCamera(40, 16 / 9, 0.01, 1000);
      l.node.add(l.camera);
    }
    const c = l.camera!;
    c.near = Math.max(1e-4, o.near);
    c.far = Math.max(c.near * 2, o.far);
    if ((c as THREE.PerspectiveCamera).isPerspectiveCamera) (c as THREE.PerspectiveCamera).fov = fovFromFocal(evaluate(o.focalLengthMm, t));
    else c.userData.orthoHeight = evaluate(o.orthoHeight, t);
    const dof: DofInfo | null = o.depthOfField.enabled
      ? { focus: evaluate(o.depthOfField.focusDistance, t), fStop: evaluate(o.depthOfField.fStop, t), focalMm: evaluate(o.focalLengthMm, t), unitScale: this.data?.unitScale || 1 }
      : null;
    c.userData.dof = dof;
  }

  /** Rough scene size (for ground plane, auto camera, grid). */
  extent(): number {
    const box = new THREE.Box3();
    for (const l of this.live.values()) if (l.model) box.expandByObject(l.model);
    return box.isEmpty() ? 0 : box.getSize(new THREE.Vector3()).length();
  }

  /** Frame all models with the auto camera. */
  frameAuto(aspect: number): THREE.PerspectiveCamera {
    const cam = this.autoCamera;
    cam.aspect = aspect;
    const box = new THREE.Box3();
    for (const l of this.live.values()) if (l.model && l.node.visible) box.expandByObject(l.model);
    fitCamera(cam, box.isEmpty() ? new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1)) : box);
    return cam;
  }

  dispose(): void {
    for (const l of [...this.live.values()]) this.remove(l);
    this.screens.dispose();
  }
}

export function applyTransform(node: THREE.Object3D, tr: Transform3D, t: Flicks): void {
  const p = evaluate(tr.position, t), r = evaluate(tr.rotation, t), s = evaluate(tr.scale, t);
  node.position.set(p[0], p[1], p[2]);
  node.rotation.set(r[0] * DEG, r[1] * DEG, r[2] * DEG, "XYZ");
  node.scale.set(s[0], s[1], s[2]);
}

function makeLight(o: LightObject): THREE.Light {
  switch (o.lightType) {
    case "directional": { const d = new THREE.DirectionalLight(); d.position.set(0, 0, 0); d.target.position.set(0, 0, -1); return d; }
    case "point": return new THREE.PointLight();
    case "spot": { const s = new THREE.SpotLight(); s.target.position.set(0, 0, -1); return s; }
    case "area": return new THREE.RectAreaLight(0xffffff, 1, o.areaSize?.[0] ?? 1, o.areaSize?.[1] ?? 1);
    default: return new THREE.HemisphereLight(0xffffff, 0x444444);
  }
}

function updateLight(light: THREE.Light, o: LightObject, t: Flicks): void {
  const c = evaluate(o.color, t);
  light.color.setRGB(c[0], c[1], c[2], THREE.LinearSRGBColorSpace);
  light.intensity = evaluate(o.intensity, t);
  light.castShadow = o.castShadow && !(light as THREE.RectAreaLight).isRectAreaLight && !(light as THREE.HemisphereLight).isHemisphereLight;
  if ((light as THREE.PointLight).isPointLight || (light as THREE.SpotLight).isSpotLight) {
    const pl = light as THREE.PointLight;
    pl.distance = o.range ? evaluate(o.range, t) : 0;
  }
  if ((light as THREE.SpotLight).isSpotLight) {
    const sl = light as THREE.SpotLight;
    sl.angle = (o.spotAngle ? evaluate(o.spotAngle, t) : 30) * DEG;
    sl.penumbra = o.spotPenumbra ? evaluate(o.spotPenumbra, t) : 0.2;
  }
  if (light.castShadow && (light as THREE.DirectionalLight).shadow) {
    const sh = (light as THREE.DirectionalLight).shadow;
    // Directional shadows are sized and fitted per view (shadow-fit.ts); others use 2048.
    if (!(light as THREE.DirectionalLight).isDirectionalLight) sh.mapSize.set(2048, 2048);
    sh.bias = -0.0005;
  }
}

/**
 * three.js's PropertyMixer only writes a property when the mixed value differs
 * from the previous update's. We reset bones to the rest pose every update
 * (so pose overrides and explode don't accumulate), so the mixer must always
 * write: overwrite both cached results with a sentinel so the comparison
 * never matches. The sentinel is finite so a zero-weight blend (x * 0) stays exact.
 */
function forceMixerWrite(mixer: THREE.AnimationMixer): void {
  const bindings = (mixer as unknown as { _bindings?: { buffer: ArrayLike<number> & { fill(v: number, start: number, end: number): unknown }; valueSize: number }[] })._bindings;
  if (!Array.isArray(bindings)) return;
  for (const b of bindings) b.buffer.fill(1e30, b.valueSize, 3 * b.valueSize);
}

/** World bounds that follow skinned poses (bones), not just the bind pose. */
function boundsOf(root: THREE.Object3D): THREE.Box3 {
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  root.traverse((c) => {
    const sk = c as THREE.SkinnedMesh;
    if (sk.isSkinnedMesh) {
      // Sample up to ~256 vertices of the posed mesh: cheap and close enough for framing.
      const pos = sk.geometry.getAttribute("position");
      if (!pos) return;
      const step = Math.max(1, Math.floor(pos.count / 256));
      for (let i = 0; i < pos.count; i += step) {
        sk.getVertexPosition(i, v);
        box.expandByPoint(v.applyMatrix4(sk.matrixWorld));
      }
    } else if ((c as THREE.Mesh).isMesh) {
      box.expandByObject(c, false);
    }
  });
  return box;
}

/** Point a perspective camera so `box` fills the view. */
export function fitCamera(cam: THREE.PerspectiveCamera, box: THREE.Box3, dir = new THREE.Vector3(1, 0.7, 1.4)): void {
  const size = box.getSize(new THREE.Vector3()).length() || 1;
  const centre = box.getCenter(new THREE.Vector3());
  const dist = (size / 2) / Math.tan((cam.fov * DEG) / 2) * 1.15;
  cam.position.copy(centre).addScaledVector(dir.normalize(), dist);
  cam.near = Math.max(1e-4, dist / 1000);
  cam.far = dist * 100 + size * 10;
  cam.lookAt(centre);
  cam.updateProjectionMatrix();
}

/** Apply a Scene3D's render settings to a renderer. */
export function applyRenderSettings(r: THREE.WebGLRenderer, s: Scene3D, t: Flicks): void {
  const map = { aces: THREE.ACESFilmicToneMapping, agx: THREE.AgXToneMapping, neutral: THREE.NeutralToneMapping, none: THREE.NoToneMapping } as const;
  r.toneMapping = map[s.render.toneMapping] ?? THREE.ACESFilmicToneMapping;
  r.toneMappingExposure = Math.pow(2, evaluate(s.render.exposure, t));
  r.shadowMap.enabled = s.render.shadows !== "off";
  r.shadowMap.type = THREE.PCFShadowMap; // soft vs basic is the per-light shadow radius (see SceneGraph.update)
}

/** Make an aspect-correct camera from a scene camera for a w×h render. */
export function prepareCamera(cam: THREE.Camera, w: number, h: number): void {
  const aspect = w / Math.max(1, h);
  if ((cam as THREE.PerspectiveCamera).isPerspectiveCamera) {
    const p = cam as THREE.PerspectiveCamera;
    p.aspect = aspect;
    p.updateProjectionMatrix();
  } else if ((cam as THREE.OrthographicCamera).isOrthographicCamera) {
    const o = cam as THREE.OrthographicCamera;
    const hh = (Number(o.userData.orthoHeight) || 10) / 2;
    o.top = hh; o.bottom = -hh; o.left = -hh * aspect; o.right = hh * aspect;
    o.updateProjectionMatrix();
  }
}


/** Case-insensitive bone lookup that also ignores common rig prefixes ("mixamorig:", "Bip01 "). */
function findBone(root: THREE.Object3D, name: string): THREE.Object3D | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/^(mixamorig\d*:?|bip0?1[ _]|armature[|:])/, "").replace(/[\s_.:-]/g, "");
  const want = norm(name);
  let hit: THREE.Object3D | undefined;
  root.traverse((c) => { if (!hit && c.name && norm(c.name) === want) hit = c; });
  return hit;
}

/**
 * Cloning copies helper objects through their no-argument constructors. VRM spring-bone colliders
 * then have no shape and throw from updateWorldMatrix (any bounding-box or framing call). They
 * only matter to the VRM runtime, which the clone doesn't use, so drop them.
 */
function dropBrokenHelpers(root: THREE.Object3D): void {
  const dead: THREE.Object3D[] = [];
  root.traverse((o) => { const x = o as THREE.Object3D & { colliderMatrix?: unknown; shape?: unknown }; if (x.colliderMatrix !== undefined && !x.shape) dead.push(o); });
  for (const o of dead) o.parent?.remove(o);
}

/**
 * "Delete joint": the mesh a deleted bone moved now follows its nearest kept parent (its skin
 * weights move there), and the bone is marked so posing skips it. Its child bones keep hanging
 * off it, so animations and the rest of the skeleton are untouched.
 */
export function removeBones(root: THREE.Object3D, names: string[]): void {
  const gone = new Set(names);
  root.traverse((o) => { if ((o as THREE.Bone).isBone && gone.has(o.name)) o.userData.apexDeleted = true; });
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh; if (!m.isSkinnedMesh || !m.skeleton) return;
    const bones = m.skeleton.bones; const target = bones.map((b, i) => {
      if (!gone.has(b.name)) return i;
      let x: THREE.Object3D | null = b.parent; while (x && (x as THREE.Bone).isBone && gone.has(x.name)) x = x.parent;
      const j = x ? bones.indexOf(x as THREE.Bone) : -1; return j >= 0 ? j : i;
    });
    if (target.every((t, i) => t === i)) return;
    const geo = m.geometry.clone(); const si = geo.getAttribute("skinIndex") as THREE.BufferAttribute, sw = geo.getAttribute("skinWeight") as THREE.BufferAttribute;
    if (!si || !sw) return;
    for (let v = 0; v < si.count; v++) {
      const acc = new Map<number, number>();
      for (let k = 0; k < si.itemSize; k++) { const w = sw.getComponent(v, k); if (w > 0) { const t = target[si.getComponent(v, k)] ?? 0; acc.set(t, (acc.get(t) ?? 0) + w); } }
      const e = [...acc.entries()].sort((a, b) => b[1] - a[1]);
      for (let k = 0; k < si.itemSize; k++) { si.setComponent(v, k, e[k]?.[0] ?? 0); sw.setComponent(v, k, e[k]?.[1] ?? 0); }
    }
    si.needsUpdate = true; sw.needsUpdate = true; m.geometry = geo;
  });
}
