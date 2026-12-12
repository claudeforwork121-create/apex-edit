/**
 * The built-in mannequin as a skinned three.js model, ready to export as .glb. The shape comes
 * from `buildMannequin` in the contract (pure data); this turns it into a SkinnedMesh with a
 * Mixamo-named skeleton, smooth-shaded shells, and the jawOpen / eyeBlink shape keys.
 */
import * as THREE from "three";
import { buildMannequin, mannequinKey, type MannequinParams } from "@apex/contract";

/** Bump when the generator changes so installed copies are rebuilt. */
export const MANNEQUIN_VERSION = 1;

/** File name in the asset library's "Built-in props" folder, e.g. "mannequin-h180-b50-v1.glb". */
export const mannequinFileName = (p: MannequinParams) => `mannequin-${mannequinKey(p)}-v${MANNEQUIN_VERSION}.glb`;

export function buildMannequinModel(p: MannequinParams = {}): THREE.Group {
  const m = buildMannequin(p);
  const bones = new Map<string, THREE.Bone>();
  for (const b of m.bones) {
    const bone = new THREE.Bone(); bone.name = b.name;
    if (b.pos) bone.position.set(...b.pos);
    bones.set(b.name, bone);
    if (b.parent) bones.get(b.parent)!.add(bone);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(m.positions, 3));
  g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(m.skinIndex, 4));
  g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(m.skinWeight, 4));
  g.setIndex(m.indices);
  for (const gr of m.groups) g.addGroup(gr.start, gr.count, gr.material);
  g.computeVertexNormals();
  g.morphAttributes.position = m.morphs.map((s) => { const a = new THREE.Float32BufferAttribute(s.deltas, 3); a.name = s.name; return a; });
  g.morphTargetsRelative = true;
  g.computeBoundingBox(); g.computeBoundingSphere();
  const materials = [
    new THREE.MeshStandardMaterial({ name: "Mannequin body", color: 0xd9c2a3, roughness: 0.55 }),
    new THREE.MeshStandardMaterial({ name: "Mannequin joints", color: 0xa8875f, roughness: 0.5 }),
    new THREE.MeshStandardMaterial({ name: "Mannequin eyes", color: 0x2a2622, roughness: 0.3 }),
  ];
  const mesh = new THREE.SkinnedMesh(g, materials); mesh.name = "Mannequin";
  mesh.morphTargetDictionary = Object.fromEntries(m.morphs.map((s, i) => [s.name, i]));
  mesh.morphTargetInfluences = m.morphs.map(() => 0);
  const root = bones.get(m.bones[0]!.name)!;
  const armature = new THREE.Group(); armature.name = "Armature"; armature.add(root);
  const group = new THREE.Group(); group.name = "Mannequin";
  group.add(armature); group.add(mesh);
  group.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(m.bones.map((b) => bones.get(b.name)!)));
  return group;
}
