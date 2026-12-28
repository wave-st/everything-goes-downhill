import * as THREE from 'three';

type Drawn = THREE.Object3D & Partial<Pick<THREE.Mesh, 'geometry' | 'material'>>;

/** Lets one of two equally built trees use the geometry and materials of the other. */
export function shareResources(from: THREE.Object3D, to: THREE.Object3D) {
  const source: Drawn[] = [];
  from.traverse((o) => source.push(o));
  let i = 0;
  to.traverse((o: Drawn) => {
    const { geometry, material } = source[i++];
    if (geometry) o.geometry = geometry;
    if (material) o.material = material;
  });
}

/** Frees everything on the graphics card that belongs to a tree. */
export function disposeTree(root: THREE.Object3D) {
  root.traverse((o: Drawn) => {
    o.geometry?.dispose();
    if (o instanceof THREE.InstancedMesh) o.dispose();
    for (const material of [o.material ?? []].flat()) {
      const uniforms = material instanceof THREE.ShaderMaterial ? material.uniforms : {};
      for (const value of [...Object.values(material), ...Object.values(uniforms).map((u) => u.value)]) {
        if (value instanceof THREE.Texture) value.dispose();
      }
      material.dispose();
    }
  });
}
