import * as THREE from 'three';

type Drawn = THREE.Object3D & Partial<Pick<THREE.Mesh, 'geometry' | 'material'>>;

/** Frees everything on the graphics card that belongs to a tree. */
export function disposeTree(root: THREE.Object3D) {
  root.traverse((o: Drawn) => {
    o.geometry?.dispose();
    // Shapes that a mesh switches between with distance.
    for (const shape of (o.userData.shapes ?? []) as THREE.BufferGeometry[]) shape.dispose();
    if (o instanceof THREE.InstancedMesh) o.dispose();
    if (o instanceof THREE.SkinnedMesh) o.skeleton.dispose();
    for (const material of [o.material ?? []].flat()) {
      const uniforms = material instanceof THREE.ShaderMaterial ? material.uniforms : {};
      for (const value of [...Object.values(material), ...Object.values(uniforms).map((u) => u.value)]) {
        if (value instanceof THREE.Texture) value.dispose();
      }
      material.dispose();
    }
  });
}
