import { Euler, Matrix4, Vector3, MathUtils } from 'three'

// Instance positions are expressed in the frame of the parent assembly or
// sibling anchor. World = anchor × local, even with several nested rotations.
export function localPose(i) {
  return new Matrix4()
    .makeRotationFromEuler(
      new Euler(...['rx', 'ry', 'rz'].map((k) => MathUtils.degToRad(i[k] ?? 0)), 'XYZ'),
    )
    .setPosition(i.x ?? 0, i.y ?? 0, i.z ?? 0)
}
export function dragFrame(product, assemblyId, path, matrix) {
  let owner = product.assemblies.find((a) => a.id === assemblyId)
  const ids = path.split('/')
  for (const id of ids.slice(0, -1)) {
    const child = owner?.instances.find((i) => i.id === id)?.definitionId
    owner = product.assemblies.find((a) => a.id === child)
  }
  const instance = owner?.instances.find((i) => i.id === ids.at(-1))
  if (!instance) return
  const anchor = matrix.clone().multiply(localPose(instance).invert())
  const inverse = anchor.clone().invert()
  const targets = new Set([instance.id])
  const prefix = path.slice(0, path.lastIndexOf('/') + 1)
  for (let length = 0; length !== targets.size;) {
    length = targets.size
    for (const sibling of owner.instances) if (targets.has(sibling.relativeTo)) targets.add(sibling.id)
  }
  return {
    instance,
    anchor,
    affected: (path) => path.startsWith(prefix) && targets.has(path.slice(prefix.length).split('/')[0]),
    translation(worldDelta) {
      const delta = worldDelta.clone().applyMatrix4(inverse).sub(new Vector3().applyMatrix4(inverse))
      return Object.fromEntries(['x', 'y', 'z'].map((k) => [k, +(instance[k] + delta[k]).toFixed(4)]))
    },
    change(patch) {
      return anchor
        .clone()
        .multiply(localPose({ ...instance, ...patch }))
        .multiply(matrix.clone().invert())
    },
  }
}
