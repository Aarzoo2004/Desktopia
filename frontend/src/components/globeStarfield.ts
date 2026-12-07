import { AdditiveBlending, BufferAttribute, BufferGeometry, Euler, Matrix3, Matrix4, Points, ShaderMaterial, Vector3, type Camera, type Scene } from 'three'
import { STAR_LAYERS, generateStars } from '../utils/starfield'

const VERT = /* glsl */ `
attribute float aSize;
attribute float aBright;
attribute float aPhase;
attribute float aSpeed;
attribute vec3 aColor;
uniform mat3 uRot;
uniform vec3 uCenter;
uniform float uTime;
uniform float uTwinkle;
uniform float uPx;
uniform float uScale;
varying float vAlpha;
varying vec3 vColor;
void main() {
  vec3 p = uRot * position + uCenter;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  gl_PointSize = aSize * uPx * uScale;
  float tw = 1.0 - uTwinkle * 0.3 * (0.5 + 0.5 * sin(uTime * aSpeed + aPhase));
  vAlpha = aBright * tw;
  vColor = aColor;
}`

const FRAG = /* glsl */ `
varying float vAlpha;
varying vec3 vColor;
void main() {
  float d = clamp(length(gl_PointCoord - 0.5) * 2.0, 0.0, 1.0);
  float a = pow(1.0 - d, 1.7) * vAlpha;
  gl_FragColor = vec4(vColor, a);
}`

const ORIGIN = new Vector3()

export interface Starfield {
  dispose: () => void
  /** reduced motion: no twinkle, and the layers stay centred on the camera (no zoom parallax) */
  setReducedMotion: (v: boolean) => void
  /** debug: where a star of layer `layer` index `i` lands on screen right now (NDC), using the layer's live matrix */
  project: (layer: number, i: number, camera: Camera) => { x: number; y: number } | null
}

/**
 * The sky: three THREE.Points layers (one draw call each) added to the globe's own scene, so the same camera, the same
 * render pass and the same view offset drive them (no second loop, no React state). Each layer is a sphere centred on the
 * globe's centre. Two things link it to the camera, both evaluated in the vertex shader from values set in onBeforeRender:
 *  - orbit: the layer is turned by a fraction (`follow`) of the camera's yaw/pitch, so the sky drifts slower than the
 *    globe, and near layers drift more than far ones;
 *  - zoom: the layers are centred on the globe, not the camera, so moving the camera in or out gives real perspective
 *    parallax (near layers shift more than far ones).
 * Stars never write depth (the globe hides those behind it), are never pickable (raycast is a no-op) and draw first.
 */
export function addStarfield(scene: Scene, pixelRatio: () => number, reduced: boolean): Starfield {
  let isReduced = reduced
  const layers = STAR_LAYERS.map((spec, li) => {
    const d = generateStars(spec, 1009 + li * 77)
    const geo = new BufferGeometry()
    geo.setAttribute('position', new BufferAttribute(d.positions, 3))
    geo.setAttribute('aSize', new BufferAttribute(d.sizes, 1))
    geo.setAttribute('aBright', new BufferAttribute(d.brightness, 1))
    geo.setAttribute('aColor', new BufferAttribute(d.colors, 3))
    geo.setAttribute('aPhase', new BufferAttribute(d.phases, 1))
    geo.setAttribute('aSpeed', new BufferAttribute(d.speeds, 1))
    const mat = new ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG,
      uniforms: { uRot: { value: new Matrix3() }, uCenter: { value: new Vector3() }, uTime: { value: 0 }, uTwinkle: { value: 1 }, uPx: { value: 1 }, uScale: { value: 1 } },
      transparent: true, depthWrite: false, depthTest: true, blending: AdditiveBlending,
    })
    const pts = new Points(geo, mat)
    pts.frustumCulled = false
    pts.renderOrder = -1000 - (STAR_LAYERS.length - li) // far first
    pts.raycast = () => {}
    pts.name = `sky-${li}`
    scene.add(pts)
    return { spec, geo, mat, pts, data: d }
  })

  const euler = new Euler(0, 0, 0, 'YXZ')
  const m4 = new Matrix4()
  const dist0 = 260 // typical camera distance, the reference for the gentle size change
  for (const L of layers) {
    L.pts.onBeforeRender = (_r, _s, cam) => {
      const p = cam.position
      const len = p.length() || 1
      const yaw = Math.atan2(p.x, p.z)
      const pitch = Math.asin(Math.max(-1, Math.min(1, p.y / len)))
      // the sky turns with the camera except for a bounded, periodic drift: yaw - A*sin(yaw), A = 1 - follow. Locally the sky
      // moves at (1 - follow) of the globe's speed, and it can never wander out of the cap that holds the stars
      euler.set(-pitch * L.spec.follow, yaw - (1 - L.spec.follow) * Math.sin(yaw), 0, 'YXZ')
      m4.makeRotationFromEuler(euler)
      const u = L.mat.uniforms
      ;(u.uRot.value as Matrix3).setFromMatrix4(m4)
      // zoom parallax: centred on the globe (0) or, when reduced, on the camera (no shift when zooming)
      ;(u.uCenter.value as Vector3).copy(isReduced ? p : ORIGIN)
      u.uTime.value = performance.now() / 1000
      u.uTwinkle.value = isReduced ? 0 : 1
      u.uPx.value = pixelRatio()
      // closer camera: stars grow by at most ~10 %, farther: shrink by as much
      u.uScale.value = isReduced ? 1 : 1 + 0.1 * Math.max(-1, Math.min(1, (dist0 - len) / 160))
    }
  }

  const v = new Vector3()
  return {
    dispose() {
      for (const L of layers) { scene.remove(L.pts); L.geo.dispose(); L.mat.dispose() }
    },
    setReducedMotion(r) { isReduced = r },
    project(layer, i, cam) {
      const L = layers[layer]
      if (!L || i >= L.data.count) return null
      const rot = L.mat.uniforms.uRot.value as Matrix3
      v.set(L.data.positions[i * 3], L.data.positions[i * 3 + 1], L.data.positions[i * 3 + 2]).applyMatrix3(rot)
      if (isReduced) v.add(cam.position)
      v.project(cam)
      return { x: v.x, y: v.y }
    },
  }
}
